import test from 'node:test';
import assert from 'node:assert/strict';
import childProcess, { execFile, fork } from 'node:child_process';
import { once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { createInstanceLock } from '../runtime/instanceLock.js';
import { updateEnvFile } from '../fun/env.js';
import { createChildMessage, sanitizeText, validateChildMessage } from '../fun/runtimeControl.js';
import { encodeQrMatrix } from '../fun/console/qrMatrix.js';
import { subscribeLlmCalls } from '../fun/llm/llmMetrics.js';
import { openaiChatComplete } from '../fun/llm/openaiClient.js';
import { createAuditBus } from '../fun/tui/auditBus.js';
import { createDemoStore } from '../fun_desktop/demoStore.mjs';
import { appState } from '../fun_desktop/renderer/state.js';
import { getFilteredActivityEntries } from '../fun_desktop/renderer/components/activityView.js';
import { scrubSensitiveText, sanitizeAuditEntryForExport } from '../fun_desktop/sanitize.mjs';
import {
  getConsoleConfigView,
  patchFunUserConfigAtomic,
  readRawFunConfigStrict,
  writeEnvSecretAtomic,
} from '../fun/configStore.js';
import {
  buildSanitizedReport,
  createBotSupervisor,
  sanitizeExportText,
} from '../fun/console/supervisor.js';

const execFileAsync = promisify(execFile);
const realFork = fork;
const realExecFile = execFile;
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNNER_PATH = path.join(PROJECT_ROOT, 'fun', 'console', 'diagnosticsRunner.js');
const START_PATH = path.join(PROJECT_ROOT, 'fun', 'start.js');

const CANARY = Object.freeze({
  jid: '5511999990541@s.whatsapp.net',
  apiKey: 'sk-canary-999999',
  bearer: 'Bearer qa-canary-token-88888888',
  jwt: 'eyJqaWFudWFyeSIsImNhbmFyeSIsInZhbHVlIjoiOTk5OTk5In0.eyJzdWIiOiJxYS1jYW5hcnkifQ.c2lnbmF0dXJlLWNhbmFyeQ',
  windowsPath: 'C:\\Users\\SecretUser\\file.txt',
  qrA: '2@QRCANARYAAAAAAAAAAAAAAAAAAAAAA,BBBBBBBBBBBBBBBBBBBB,CCCCCCCCCCCCCCCCCCCC',
  qrB: '2@QRCANARYDDDDDDDDDDDDDDDDDDDDDD,EEEEEEEEEEEEEEEEEEEE,FFFFFFFFFFFFFFFFFFFF',
  qrLegacy: '1@QRCANARYLEGACYAAAAAAAAAAAAAA,BBBBBBBBBBBBBBBBBBBB,CCCCCCCCCCCCCCCCCCCC',
  message: 'MENSAGEM_PRIVADA_CANARY_771',
  stdout: 'RAW_STDOUT_CANARY_662',
  stderr: 'RAW_STDERR_CANARY_663',
});

function makeTempDir(t, prefix = 'fun-desktop-qa-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function safeChildEnv(overrides = {}) {
  const names = [
    'PATH', 'Path', 'PATHEXT', 'COMSPEC', 'SystemRoot', 'SystemDrive',
    'TEMP', 'TMP', 'LOCALAPPDATA', 'PROGRAMDATA', 'PROCESSOR_ARCHITECTURE',
  ];
  const env = {};
  for (const name of names) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  return {
    ...env,
    FUN_DISABLE_LIVE_LLM: '1',
    ...overrides,
  };
}

async function waitFor(predicate, { timeoutMs = 5000, intervalMs = 20, label = 'condição' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastValue;
  while (Date.now() < deadline) {
    lastValue = await predicate();
    if (lastValue) return lastValue;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Timeout aguardando ${label} (${timeoutMs}ms); último valor=${JSON.stringify(lastValue)}`);
}

function assertNoCanary(text, canaries = Object.values(CANARY)) {
  const serialized = String(text || '');
  const leaked = canaries.filter((value) => value && serialized.includes(value));
  assert.deepEqual(leaked, [], `canários vazados: ${leaked.join(', ')}`);
}

// Ambos os processos carregam seus módulos antes de receber a ordem de disputa.
function raceWorker(t, dir, script, args = []) {
  const child = fork(script, args, {
    cwd: dir, env: supervisorEnv(dir), execArgv: [],
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
  });
  const exited = once(child, 'exit');
  // Evita rejeição não observada caso spawn falhe antes de aguardarmos a saída.
  exited.catch(() => {});
  const messages = new Map();
  child.on('message', (message) => messages.set(message.type, message));
  t.after(async () => {
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
    await exited.catch(() => {});
  });
  return {
    pid: child.pid,
    send: (message) => child.send(message),
    message: (type) => waitFor(() => {
      if (messages.has(type)) return messages.get(type);
      assert.equal(child.exitCode, null, `worker saiu antes de ${type}`);
      return null;
    }, { label: type }),
    exited,
  };
}

async function runRace(workers) {
  await Promise.all(workers.map((worker) => worker.message('ready')));
  workers.forEach((worker) => worker.send('go'));
  return Promise.all(workers.map((worker) => worker.message('result')));
}

async function finishRace(workers) {
  workers.forEach((worker) => worker.send('finish'));
  for (const [code, signal] of await Promise.all(workers.map((worker) => worker.exited))) {
    assert.equal(code, 0);
    assert.equal(signal, null);
  }
}

test('instanceLock: exclusão com PID vivo e recuperação de lock morto/corrompido', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-lock-');
  const lockPath = path.join(dir, 'runtime.lock');
  const holderPath = path.join(dir, 'lock-holder.mjs');
  const lockModuleUrl = pathToFileURL(path.join(PROJECT_ROOT, 'runtime', 'instanceLock.js')).href;
  fs.writeFileSync(holderPath, `
    import { createInstanceLock } from ${JSON.stringify(lockModuleUrl)};
    const lock = createInstanceLock(process.argv[2]);
    lock.acquire();
    process.send({ type: 'ready', pid: process.pid });
    process.on('message', (msg) => {
      if (msg?.type === 'exit-stale') process.exit(0);
    });
    setInterval(() => {}, 1000);
  `, 'utf8');

  const holder = fork(holderPath, [lockPath], {
    cwd: dir,
    execPath: process.execPath,
    execArgv: [],
    env: safeChildEnv(),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  });
  let holderExited = false;
  let readyMessage = null;
  holder.once('message', (message) => {
    readyMessage = message;
  });
  t.after(async () => {
    if (!holderExited && holder.exitCode === null && holder.signalCode === null) {
      holder.kill();
      await Promise.race([once(holder, 'exit'), new Promise((resolve) => setTimeout(resolve, 1000))]);
    }
  });

  const ready = await waitFor(async () => {
    if (holder.exitCode !== null) throw new Error(`holder saiu antes de adquirir o lock: ${holder.exitCode}`);
    return readyMessage;
  }, { label: 'holder vivo com lock' });
  assert.equal(ready.type, 'ready');

  const contender = createInstanceLock(lockPath);
  assert.throws(
    () => contender.acquire(),
    (err) => err?.code === 'INSTANCE_LOCK_HELD' && err?.pid === holder.pid
  );
  assert.equal(contender.isHeld(), false);
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, holder.pid);

  holder.send({ type: 'exit-stale' });
  await once(holder, 'exit');
  holderExited = true;
  assert.equal(fs.existsSync(lockPath), true, 'holder deve deixar lock órfão para o teste de recuperação');

  const recovered = createInstanceLock(lockPath);
  recovered.acquire();
  assert.equal(recovered.isHeld(), true);
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, process.pid);
  recovered.release();
  assert.equal(fs.existsSync(lockPath), false);

  fs.writeFileSync(lockPath, '{json-corrompido', 'utf8');
  const recoveredCorrupt = createInstanceLock(lockPath);
  recoveredCorrupt.acquire();
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, process.pid);
  recoveredCorrupt.release();
});

test('AR-007: dois processos recuperam o mesmo lock órfão; o perdedor aponta o PID vencedor', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-lock-race-');
  const lockPath = path.join(dir, 'runtime.lock');
  const workerPath = path.join(dir, 'lock-worker.mjs');
  fs.writeFileSync(workerPath, `
    import fs from 'node:fs';
    import { createInstanceLock } from ${JSON.stringify(pathToFileURL(path.join(PROJECT_ROOT, 'runtime/instanceLock.js')).href)};
    const [lockPath, slot, otherSlot] = process.argv.slice(2);
    const lock = createInstanceLock(lockPath);
    const readFileSync = fs.readFileSync;
    process.on('message', (msg) => {
      if (msg === 'seed') {
        lock.acquire();
        process.exit(0); // simula queda sem release
      } else if (msg === 'go') {
        // Garante que ambos leram o MESMO lock stale antes de deixá-los prosseguir.
        fs.readFileSync = function(file, ...args) {
          const bytes = readFileSync.call(this, file, ...args);
          if (file === lockPath) {
            fs.readFileSync = readFileSync;
            fs.writeFileSync(slot, bytes);
            const deadline = Date.now() + 3000;
            while (!fs.existsSync(otherSlot)) {
              if (Date.now() > deadline) throw new Error('timeout na barreira stale');
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
            }
          }
          return bytes;
        };
        try {
          lock.acquire();
          process.send({ type: 'result', pid: process.pid, held: lock.isHeld() });
        } catch (err) {
          process.send({ type: 'result', pid: process.pid, held: lock.isHeld(), code: err.code, owner: err.pid });
        } finally {
          fs.readFileSync = readFileSync;
        }
      } else if (msg === 'finish') {
        lock.release();
        process.disconnect();
      }
    });
    process.send({ type: 'ready' });
  `);
  const seed = raceWorker(t, dir, workerPath, [lockPath]);
  await seed.message('ready');
  seed.send('seed');
  assert.deepEqual(await seed.exited, [0, null]);
  const stale = fs.readFileSync(lockPath, 'utf8');
  assert.equal(JSON.parse(stale).pid, seed.pid);

  const slots = ['read-a', 'read-b'].map((name) => path.join(dir, name));
  const workers = slots.map((slot, index) => raceWorker(t, dir, workerPath, [lockPath, slot, slots[1 - index]]));
  const results = await runRace(workers);
  for (const slot of slots) assert.equal(fs.readFileSync(slot, 'utf8'), stale);
  const winners = results.filter((result) => result.held);
  assert.equal(winners.length, 1, JSON.stringify(results));
  const loser = results.find((result) => !result.held);
  assert.equal(loser.code, 'INSTANCE_LOCK_HELD');
  assert.equal(loser.owner, winners[0].pid);
  assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, winners[0].pid);
  await finishRace(workers);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['lock-worker.mjs', 'read-a', 'read-b']);
});

test('configStore strict: ausente/válido/malformado e JSON inválido nunca é sobrescrito', (t) => {
  const dir = makeTempDir(t, 'fun-desktop-config-strict-');
  const configPath = path.join(dir, 'config.user.json');

  const missing = readRawFunConfigStrict(configPath);
  assert.deepEqual(missing, {
    ok: true,
    exists: false,
    raw: {},
    revision: 'missing',
    configPath,
  });

  const malformedBytes = Buffer.from('{"prefix":"/",broken', 'utf8');
  fs.writeFileSync(configPath, malformedBytes);
  const malformed = readRawFunConfigStrict(configPath);
  assert.equal(malformed.ok, false);
  assert.equal(malformed.reason, 'malformed-json');
  const rejected = patchFunUserConfigAtomic({ configPath, patch: { prefix: '!' } });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.reason, 'MALFORMED_CONFIG');
  assert.deepEqual(fs.readFileSync(configPath), malformedBytes);

  const raw = { prefix: '/', unknownLegacy: { keep: true }, zenApiKey: CANARY.apiKey };
  fs.writeFileSync(configPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
  const valid = readRawFunConfigStrict(configPath);
  assert.equal(valid.ok, true);
  assert.equal(valid.exists, true);
  assert.deepEqual(valid.raw, raw);
  assert.match(valid.revision, /^sha256:[a-f0-9]{64}$/);
});

test('getConsoleConfigView: somente status booleano, sem valores ou sufixos de segredos', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-config-view-');
  const configPath = path.join(dir, 'config.user.json');
  const envPath = path.join(dir, '.env');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({
    prefix: '/',
    dataDir,
    zenApiKey: CANARY.apiKey,
    geminiApiKey: CANARY.apiKey,
    imageGenApiKey: CANARY.apiKey,
    meteredApiKey: CANARY.apiKey,
    youtubeApiKey: CANARY.apiKey,
    tenorApiKey: CANARY.apiKey,
    jobTokenSecret: CANARY.apiKey,
    dashboardApiKey: CANARY.apiKey,
  }), 'utf8');
  fs.writeFileSync(envPath, `OPENAI_API_KEY=${CANARY.apiKey}\n`, 'utf8');

  const view = await getConsoleConfigView({
    configPath,
    envPath,
    env: safeChildEnv({
      TMB_DATA_DIR: dataDir,
      FUN_USER_CONFIG_PATH: configPath,
      FUN_ENV_PATH: envPath,
      ZEN_API_KEY: CANARY.apiKey,
      GEMINI_API_KEY: CANARY.apiKey,
    }),
  });
  assert.equal(view.ok, true);
  assert.equal(view.dataDir, dataDir);
  assert.equal(view.secrets.ZEN_API_KEY.configured, true);
  assert.equal(view.secrets.OPENAI_API_KEY.configured, true);
  assert.equal(view.secrets.OPENAI_API_KEY.source, 'env');
  assertNoCanary(JSON.stringify(view), [CANARY.apiKey]);
  const publicSurface = JSON.stringify({ values: view.values, secrets: view.secrets });
  assert.equal(publicSurface.includes('999999'), false, 'nem sufixo da chave pode ser exposto');
  for (const secretField of ['zenApiKey', 'geminiApiKey', 'imageGenApiKey', 'meteredApiKey', 'youtubeApiKey', 'tenorApiKey', 'jobTokenSecret', 'dashboardApiKey']) {
    assert.equal(Object.hasOwn(view.values, secretField), false, secretField);
  }
});

test('FUN-DESKTOP-AUTH-DETECT-FIX: Electron usa node:sqlite e separa onboarding de pareamento', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-electron-auth-');
  const configPath = path.join(dir, 'config.user.json');
  const missingConfigPath = path.join(dir, 'missing.user.json');
  const envPath = path.join(dir, '.env');
  const runtimeDbPath = path.join(dir, 'runtime.db');
  const probePath = path.join(dir, 'electron-auth-probe.mjs');
  const electronPath = path.join(PROJECT_ROOT, 'fun_desktop', 'node_modules', 'electron', 'dist', 'electron.exe');
  fs.writeFileSync(configPath, JSON.stringify({
    prefix: '/',
    dataDir: dir,
    requireGroupWhitelist: true,
    groupWhitelistJids: ['120363000000000001@g.us'],
  }), 'utf8');
  fs.writeFileSync(envPath, '', 'utf8');

  const { DatabaseSync } = await import('node:sqlite');
  const fixtureDb = new DatabaseSync(runtimeDbPath);
  try {
    fixtureDb.exec('CREATE TABLE auth_state (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    fixtureDb.prepare('INSERT INTO auth_state (key, value) VALUES (?, ?)').run('creds', '{}');
  } finally {
    fixtureDb.close();
  }

  fs.writeFileSync(probePath, `
    import fs from 'node:fs';
    import path from 'node:path';
    import {
      getConsoleConfigView,
      hasSavedWhatsAppAuth,
    } from ${JSON.stringify(pathToFileURL(path.join(PROJECT_ROOT, 'fun/configStore.js')).href)};
    const [dataDir, configPath, missingConfigPath, envPath] = process.argv.slice(2);
    const runtimeDbPath = path.join(dataDir, 'runtime.db');
    const makeEnv = () => ({
      FUN_DISABLE_LIVE_LLM: '1',
      TMB_DATA_DIR: dataDir,
      FUN_USER_CONFIG_PATH: configPath,
      FUN_ENV_PATH: envPath,
    });
    let betterSqliteAbiError = null;
    try {
      const Database = (await import(${JSON.stringify(pathToFileURL(path.join(PROJECT_ROOT, 'node_modules/better-sqlite3/lib/index.js')).href)})).default;
      const db = new Database(runtimeDbPath, { readonly: true, fileMustExist: true });
      db.close();
    } catch (err) {
      betterSqliteAbiError = String(err?.message || err);
    }
    const hasSavedAuth = await hasSavedWhatsAppAuth(dataDir);
    const paired = await getConsoleConfigView({ configPath, envPath, env: makeEnv() });
    fs.rmSync(runtimeDbPath);
    const withoutAuth = await getConsoleConfigView({ configPath, envPath, env: makeEnv() });
    const withoutConfig = await getConsoleConfigView({ configPath: missingConfigPath, envPath, env: makeEnv() });
    console.log(JSON.stringify({
      betterSqliteAbiError,
      hasSavedAuth,
      paired: paired.onboarding,
      withoutAuth: withoutAuth.onboarding,
      withoutConfig: withoutConfig.onboarding,
    }));
  `, 'utf8');

  const { stdout } = await execFileAsync(electronPath, [probePath, dir, configPath, missingConfigPath, envPath], {
    cwd: dir,
    env: safeChildEnv({ ELECTRON_RUN_AS_NODE: '1' }),
    timeout: 30000,
    maxBuffer: 1024 * 1024,
    windowsHide: true,
  });
  const result = JSON.parse(stdout);
  assert.match(
    result.betterSqliteAbiError || '',
    /NODE_MODULE_VERSION|ERR_DLOPEN_FAILED|was compiled against a different Node\.js version/i,
    'o fixture precisa exercitar o fallback após falha real de ABI do better-sqlite3'
  );
  assert.equal(result.hasSavedAuth, true);
  assert.deepEqual({
    needed: result.paired.needed,
    pairingNeeded: result.paired.pairingNeeded,
    hasSavedAuth: result.paired.hasSavedAuth,
  }, { needed: false, pairingNeeded: false, hasSavedAuth: true });
  assert.deepEqual({
    needed: result.withoutAuth.needed,
    pairingNeeded: result.withoutAuth.pairingNeeded,
    missing: result.withoutAuth.missing,
  }, { needed: false, pairingNeeded: true, missing: ['whatsapp_auth'] });
  assert.equal(result.withoutConfig.needed, true);
});

test('patchFunUserConfigAtomic: conflito, preservação, segredo imutável e guarda de whitelist', (t) => {
  const dir = makeTempDir(t, 'fun-desktop-config-patch-');
  const configPath = path.join(dir, 'config.user.json');
  const original = {
    prefix: '/',
    groupWhitelistJids: ['120363000000000001@g.us'],
    unknownFutureKey: { nested: ['preserve', 42] },
    zenApiKey: CANARY.apiKey,
    geminiApiKey: 'gemini-canary-preexistente',
  };
  fs.writeFileSync(configPath, `${JSON.stringify(original, null, 2)}\n`, 'utf8');
  const initialBytes = fs.readFileSync(configPath);
  const initial = readRawFunConfigStrict(configPath);

  const conflict = patchFunUserConfigAtomic({
    configPath,
    patch: { prefix: '!' },
    expectedRevision: 'sha256:stale-revision',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'CONFIG_CONFLICT', 'o dashboard mapeia este contrato para HTTP 409');
  assert.equal(conflict.currentRevision, initial.revision);
  assert.deepEqual(fs.readFileSync(configPath), initialBytes);

  const secretPatch = patchFunUserConfigAtomic({
    configPath,
    patch: { zenApiKey: 'nova-chave-proibida' },
    expectedRevision: initial.revision,
  });
  assert.equal(secretPatch.ok, false);
  assert.equal(secretPatch.reason, 'VALIDATION_ERROR');
  assert.deepEqual(fs.readFileSync(configPath), initialBytes);

  const emptyGuard = patchFunUserConfigAtomic({
    configPath,
    patch: { groupWhitelistJids: [] },
    expectedRevision: initial.revision,
  });
  assert.equal(emptyGuard.ok, false);
  assert.equal(emptyGuard.reason, 'WHITELIST_EMPTY_CONFIRM_REQUIRED');
  assert.deepEqual(fs.readFileSync(configPath), initialBytes);

  const saved = patchFunUserConfigAtomic({
    configPath,
    patch: { prefix: '!' },
    expectedRevision: initial.revision,
    allowAllKnown: true,
  });
  assert.equal(saved.ok, true);
  assert.notEqual(saved.revision, initial.revision);
  const afterSave = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.equal(afterSave.prefix, '!');
  assert.deepEqual(afterSave.unknownFutureKey, original.unknownFutureKey);
  assert.equal(afterSave.zenApiKey, original.zenApiKey);
  assert.equal(afterSave.geminiApiKey, original.geminiApiKey);

  const confirmed = patchFunUserConfigAtomic({
    configPath,
    patch: { groupWhitelistJids: [] },
    expectedRevision: saved.revision,
    confirmEmptyWhitelist: true,
  });
  assert.equal(confirmed.ok, true);
  const afterConfirmed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  assert.deepEqual(afterConfirmed.groupWhitelistJids, []);
  assert.deepEqual(afterConfirmed.unknownFutureKey, original.unknownFutureKey);
  assert.equal(afterConfirmed.zenApiKey, original.zenApiKey);
});

for (const mixedWriters of [false, true]) test(`AR-004: ${mixedWriters ? 'save legado e patch' : 'dois patches'} disputam o mesmo lock sem perder a revisão vencedora`, async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-config-race-');
  const configPath = path.join(dir, 'config.user.json');
  const original = { prefix: '/', unknownLegacy: { keep: true } };
  fs.writeFileSync(configPath, JSON.stringify(original));
  const { revision } = readRawFunConfigStrict(configPath);
  const workerPath = path.join(dir, 'config-worker.mjs');
  fs.writeFileSync(workerPath, `
    import fs from 'node:fs';
    import { patchFunUserConfigAtomic } from ${JSON.stringify(pathToFileURL(path.join(PROJECT_ROOT, 'fun/configStore.js')).href)};
    import { saveFunUserConfig } from ${JSON.stringify(pathToFileURL(path.join(PROJECT_ROOT, 'fun/config.js')).href)};
    const [configPath, expectedRevision, prefix, slot, otherSlot, writer] = process.argv.slice(2);
    process.env.FUN_USER_CONFIG_PATH = configPath;
    const { mkdirSync, renameSync } = fs;
    process.on('message', (msg) => {
      if (msg === 'finish') process.disconnect();
      if (msg !== 'go') return;
      fs.mkdirSync = function(file, ...args) {
        try {
          return mkdirSync.call(this, file, ...args);
        } catch (err) {
          if (file === configPath + '.lockdir' && err.code === 'EEXIST') fs.writeFileSync(slot, 'contender');
          throw err;
        }
      };
      fs.renameSync = function(from, to) {
        if (to === configPath) {
          // Retém o commit real até o outro processo disputar o lock ou tentar gravar sem ele.
          fs.writeFileSync(slot, 'commit');
          const deadline = Date.now() + 3000;
          while (!fs.existsSync(otherSlot)) {
            if (Date.now() > deadline) throw new Error('timeout na barreira de escrita');
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
          }
        }
        return renameSync.call(this, from, to);
      };
      try {
        let result;
        if (writer === 'legacy') {
          saveFunUserConfig({ prefix });
          result = { ok: true };
        } else {
          result = patchFunUserConfigAtomic({ configPath, expectedRevision, patch: { prefix } });
        }
        process.send({ type: 'result', prefix, result });
      } catch (err) {
        process.send({ type: 'result', prefix, result: { ok: false, error: err.message, reason: err.code } });
      } finally {
        fs.mkdirSync = mkdirSync;
        fs.renameSync = renameSync;
      }
    });
    process.send({ type: 'ready' });
  `);
  const slots = ['write-a', 'write-b'].map((name) => path.join(dir, name));
  const workers = ['!', '?'].map((prefix, index) => raceWorker(t, dir, workerPath, [
    configPath, revision, prefix, slots[index], slots[1 - index], mixedWriters && index === 0 ? 'legacy' : 'patch',
  ]));
  let results;
  if (mixedWriters) {
    await Promise.all(workers.map((worker) => worker.message('ready')));
    workers[0].send('go');
    await waitFor(() => fs.existsSync(slots[0]), { label: 'commit legado retido' });
    workers[1].send('go');
    results = await Promise.all(workers.map((worker) => worker.message('result')));
  } else {
    results = await runRace(workers);
  }
  await finishRace(workers);
  assert.deepEqual(slots.map((slot) => fs.readFileSync(slot, 'utf8')).sort(), ['commit', 'contender']);
  const winners = results.filter(({ result }) => result.ok);
  assert.equal(winners.length, 1, JSON.stringify(results));
  const [winner] = winners;
  const { result: conflict } = results.find(({ result }) => !result.ok);
  assert.equal(conflict.reason, 'CONFIG_CONFLICT');
  assert.equal(conflict.expectedRevision, revision);
  const persisted = readRawFunConfigStrict(configPath);
  assert.equal(conflict.currentRevision, persisted.revision);
  if (mixedWriters) {
    assert.equal(winner, results[0]);
    assert.equal(persisted.raw.prefix, '!');
  } else {
    assert.equal(persisted.revision, winner.result.revision);
    assert.deepEqual(persisted.raw, { ...original, prefix: winner.prefix });
  }
  assert.deepEqual(fs.readdirSync(dir).sort(), ['config-worker.mjs', 'config.user.json', 'write-a', 'write-b']);
});

test('AR-006: updateEnvFile falha fechado quando o .env existente não pode ser lido', (t) => {
  const dir = makeTempDir(t);
  const envPath = path.join(dir, '.env');
  const original = Buffer.from('# preservar\nOPENAI_API_KEY=canary-nao-sobrescrever\n');
  fs.writeFileSync(envPath, original);
  const readFileSync = fs.readFileSync;
  const denied = Object.assign(new Error('fixture: acesso negado'), { code: 'EACCES' });
  let deniedReads = 0;
  // Injeta só a falha de leitura (chmod não é confiável no Windows).
  fs.readFileSync = function(file, ...args) {
    if (file === envPath) {
      deniedReads++;
      throw denied;
    }
    return readFileSync.call(this, file, ...args);
  };
  try {
    assert.throws(() => updateEnvFile(envPath, { ZEN_API_KEY: CANARY.apiKey }), { code: 'EACCES' });
  } finally {
    fs.readFileSync = readFileSync;
  }
  assert.ok(deniedReads > 0);
  assert.deepEqual(fs.readFileSync(envPath), original);
  assert.deepEqual(fs.readdirSync(dir), ['.env']);
});

test('writeEnvSecretAtomic: retorno write-only, grava apenas no .env isolado e preserva demais linhas', (t) => {
  const dir = makeTempDir(t, 'fun-desktop-env-write-');
  const envPath = path.join(dir, '.env');
  const configPath = path.join(dir, 'config.user.json');
  fs.writeFileSync(envPath, '# comentário preservado\nOPENAI_API_KEY=valor-anterior\n\n', 'utf8');
  const configBytes = Buffer.from(`${JSON.stringify({ prefix: '/', zenApiKey: 'segredo-config-original' })}\n`, 'utf8');
  fs.writeFileSync(configPath, configBytes);

  const env = safeChildEnv({ FUN_ENV_PATH: envPath, FUN_USER_CONFIG_PATH: configPath });
  const result = writeEnvSecretAtomic({ key: 'ZEN_API_KEY', value: CANARY.apiKey, env });
  assert.deepEqual(result, {
    ok: true, key: 'ZEN_API_KEY', configured: true, envPath,
    stillActiveSources: ['config.zenApiKey'],
    warning: 'Chave ZEN_API_KEY salva no arquivo alvo, mas outras fontes ainda estão definidas: config.zenApiKey.',
  });
  assertNoCanary(JSON.stringify(result), ['segredo-config-original']);
  assert.equal(JSON.stringify(result).includes(CANARY.apiKey), false);
  const envText = fs.readFileSync(envPath, 'utf8');
  assert.match(envText, /# comentário preservado/);
  assert.match(envText, /OPENAI_API_KEY=valor-anterior/);
  assert.match(envText, /ZEN_API_KEY=sk-canary-999999/);
  assert.deepEqual(fs.readFileSync(configPath), configBytes);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.env', 'config.user.json']);

  const cleared = writeEnvSecretAtomic({ key: 'ZEN_API_KEY', clear: true, env });
  assert.deepEqual(cleared, {
    ok: true, key: 'ZEN_API_KEY', configured: true, envPath,
    stillActiveSources: ['config.zenApiKey'],
    warning: 'Chave ZEN_API_KEY removida do arquivo alvo, mas ainda está ativa em: config.zenApiKey.',
  });
  assertNoCanary(JSON.stringify(cleared), ['segredo-config-original', CANARY.apiKey]);
  const clearedText = fs.readFileSync(envPath, 'utf8');
  assert.equal(clearedText.includes(CANARY.apiKey), false);
  assert.match(clearedText, /OPENAI_API_KEY=valor-anterior/);
  assert.deepEqual(fs.readFileSync(configPath), configBytes);
});

test('AR-006: clear do segredo é idempotente em ENOENT e falha fechado em EACCES', (t) => {
  const dir = makeTempDir(t);
  const env = supervisorEnv(dir);
  const envPath = env.FUN_ENV_PATH;
  const clear = () => writeEnvSecretAtomic({ env, key: 'ZEN_API_KEY', clear: true });
  assert.deepEqual(clear(), {
    ok: true, key: 'ZEN_API_KEY', configured: false, envPath, stillActiveSources: [], warning: null,
  });
  assert.deepEqual(fs.readdirSync(dir), []);

  const original = Buffer.from(`ZEN_API_KEY=${CANARY.apiKey}\n# preservar\n`);
  fs.writeFileSync(envPath, original);
  const readFileSync = fs.readFileSync;
  fs.readFileSync = function(file, ...args) {
    if (file === envPath) throw Object.assign(new Error('fixture: acesso negado'), { code: 'EACCES' });
    return readFileSync.call(this, file, ...args);
  };
  try {
    assert.throws(clear, { code: 'EACCES' });
  } finally {
    fs.readFileSync = readFileSync;
  }
  assert.deepEqual(fs.readFileSync(envPath), original);
  assert.deepEqual(fs.readdirSync(dir), ['.env']);
});

test('diagnosticsRunner: --local JSON offline e --llm fail-closed com FUN_DISABLE_LIVE_LLM=1', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-doctor-');
  const dataDir = path.join(dir, 'data');
  const configPath = path.join(dir, 'config.user.json');
  const envPath = path.join(dir, '.env');
  const guardPath = path.join(dir, 'network-guard.mjs');
  const markerPath = path.join(dir, 'network-attempt.marker');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify({
    zenEnabled: true,
    zenBaseUrl: 'https://example.invalid/v1',
    zenModel: 'qa-offline-model',
    zenApiKey: CANARY.apiKey,
    dataDir: path.join(dir, 'config-data-deve-perder-para-env'),
  }), 'utf8');
  fs.writeFileSync(envPath, `OPENAI_API_KEY=${CANARY.apiKey}\n`, 'utf8');
  fs.writeFileSync(guardPath, `
    import fs from 'node:fs';
    import http from 'node:http';
    import https from 'node:https';
    import net from 'node:net';
    import tls from 'node:tls';
    const trip = () => {
      fs.writeFileSync(process.env.QA_NETWORK_MARKER, 'network attempted', 'utf8');
      throw new Error('QA_NETWORK_BLOCKED');
    };
    globalThis.fetch = trip;
    http.request = trip;
    http.get = trip;
    https.request = trip;
    https.get = trip;
    net.connect = trip;
    net.createConnection = trip;
    net.Socket.prototype.connect = trip;
    tls.connect = trip;
  `, 'utf8');

  const env = safeChildEnv({
    TMB_DATA_DIR: dataDir,
    FUN_USER_CONFIG_PATH: configPath,
    FUN_ENV_PATH: envPath,
    FUN_DISABLE_LIVE_LLM: '1',
    QA_NETWORK_MARKER: markerPath,
    ZEN_API_KEY: CANARY.apiKey,
  });
  const run = async (flag) => {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      ['--import', pathToFileURL(guardPath).href, RUNNER_PATH, flag],
      { cwd: PROJECT_ROOT, env, timeout: 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }
    );
    assert.equal(stderr, '', `${flag}: stderr inesperado`);
    const parsed = JSON.parse(stdout);
    assertNoCanary(`${stdout}\n${stderr}`, [CANARY.apiKey]);
    assert.equal(stdout.includes('999999'), false, `${flag}: sufixo da chave vazou`);
    assert.equal(fs.existsSync(markerPath), false, `${flag}: tentativa de rede detectada`);
    return parsed;
  };

  const local = await run('--local');
  assert.equal(local.dataDir, dataDir);
  assert.equal(local.dataDirSource, 'env');
  assert.equal(local.configPath, configPath);
  assert.equal(local.summary.total, local.items.length);
  assert.equal(local.items.some((item) => item.id === 'data_dir'), true);
  assert.equal(local.items.some((item) => item.id === 'llm_config'), true);

  const llm = await run('--llm');
  assert.equal(llm.ok, false);
  assert.equal(llm.status, 'unverified');
  assert.equal(llm.reason, 'live-llm-disabled');
  assert.equal(llm.statusClass, 'disabled');
  assert.equal(llm.latencyMs, 0);
});

function writeFakeManagedChild(dir) {
  const childPath = path.join(dir, 'fake-managed-child.mjs');
  fs.writeFileSync(childPath, `
    const send = (type, payload = {}) => {
      if (process.connected) process.send({ v: 1, type, ts: Date.now(), payload });
    };
    console.log(process.env.QA_STDOUT_CANARY || '');
    console.error(process.env.QA_STDERR_CANARY || '');
    send('child:hello', { pid: process.pid, protocolVersion: 1, startedAt: Date.now(), mode: 'managed' });
    send('child:phase', { phase: 'ready' });

    if (process.env.QA_IGNORE_SHUTDOWN !== '1') {
      setTimeout(() => send('child:qr', { qr: process.env.QA_QR_A, generation: 1 }), 60);
      setTimeout(() => send('child:qr', { qr: process.env.QA_QR_B, generation: 2 }), 120);
      setTimeout(() => {
        send('child:qr', { qr: process.env.QA_QR_A, generation: 1 });
        send('child:audit', {
          id: 'canary-audit', category: 'system', level: 'info', kind: 'audit-' + process.env.QA_API_KEY,
          scope: process.env.QA_JID, ok: true, code: process.env.QA_BEARER,
          meta: {
            authorization: process.env.QA_JWT,
            note: 'audit-note ' + process.env.QA_WINDOWS_PATH + ' ' + process.env.QA_QR_A,
            legacy: 'legacy-note ' + process.env.QA_QR_LEGACY + ' /home/SecretUser/file.txt',
          },
        });
        send('child:audit', {
          category: 'system', level: 'info', kind: 'deve-ser-descartado', ok: true,
          meta: { messageText: process.env.QA_MESSAGE },
        });
      }, 180);
      setTimeout(() => send('child:audit', {
        category: 'system', level: 'info', kind: 'flow-marker', ok: true, code: 'STALE_SENT', meta: {},
      }), 250);
      setTimeout(() => send('child:wa', { state: 'online', reason: null, statusCode: null, reconnect: null }), 400);
    }

    process.on('message', (msg) => {
      if (msg?.type === 'cmd:list-groups') {
        send('child:groups-list', {
          requestId: msg.payload?.requestId,
          ok: true,
          groups: [{ jid: '120363000000000001@g.us', name: 'Grupo Fake QA', memberCount: 7 }],
        });
      }
      if (msg?.type === 'cmd:shutdown') {
        if (process.env.QA_IGNORE_SHUTDOWN === '1') return;
        send('child:shutdown-ack', { reason: msg.payload?.reason || 'qa', elapsedMs: 1 });
        setTimeout(() => process.exit(0), 20);
      }
    });
    setInterval(() => {}, 1000);
  `, 'utf8');
  return childPath;
}

function supervisorEnv(dir) {
  return safeChildEnv({
    TMB_DATA_DIR: path.join(dir, 'data'),
    FUN_USER_CONFIG_PATH: path.join(dir, 'config.user.json'),
    FUN_PUBLIC_CONFIG_PATH: path.join(dir, 'config.public.json'),
    FUN_ENV_PATH: path.join(dir, '.env'),
    QA_API_KEY: CANARY.apiKey,
    QA_JID: CANARY.jid,
    QA_BEARER: CANARY.bearer,
    QA_JWT: CANARY.jwt,
    QA_WINDOWS_PATH: CANARY.windowsPath,
    QA_QR_A: CANARY.qrA,
    QA_QR_B: CANARY.qrB,
    QA_QR_LEGACY: CANARY.qrLegacy,
    QA_MESSAGE: CANARY.message,
    QA_STDOUT_CANARY: CANARY.stdout,
    QA_STDERR_CANARY: CANARY.stderr,
  });
}

test('AR-001: importar fun/start.js não lê .env nem injeta segredo no processo pai', async (t) => {
  const dir = makeTempDir(t);
  const env = supervisorEnv(dir);
  fs.writeFileSync(env.FUN_ENV_PATH, 'ZEN_API_KEY=canario-import-start\n');
  const probe = path.join(dir, 'import-only.mjs');
  fs.writeFileSync(probe, `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    const candidates = ${JSON.stringify(['.env', '.env.local', 'fun/.env'].map((file) => path.join(PROJECT_ROOT, file)))};
    const fixture = process.env.FUN_ENV_PATH;
    const remap = (file) => typeof file === 'string' && candidates.includes(path.resolve(file)) ? fixture : file;
    const { existsSync, readFileSync } = fs;
    let envReads = 0;
    fs.existsSync = (file) => existsSync(remap(file));
    fs.readFileSync = (file, ...args) => {
      if (remap(file) === fixture) envReads++;
      return readFileSync(remap(file), ...args);
    };
    try {
      const { resolveLaunchMode } = await import(${JSON.stringify(pathToFileURL(START_PATH).href)});
      assert.equal(typeof resolveLaunchMode, 'function');
      assert.equal(envReads, 0);
      assert.equal(process.env.ZEN_API_KEY, undefined);
    } finally {
      fs.existsSync = existsSync;
      fs.readFileSync = readFileSync;
    }
  `);
  await execFileAsync(process.execPath, [probe], { cwd: dir, env, timeout: 10000 });
});

test('AR-001: save → rotação → clear chegam ao próximo fork, com execArgv vazio', async (t) => {
  const dir = makeTempDir(t);
  const childScriptPath = path.join(dir, 'inspect-env.mjs');
  const observationPath = path.join(dir, 'observed.json');
  const key = 'ZEN_API_KEY';
  const inherited = 'canario-herdado';
  const env = { ...supervisorEnv(dir), [key]: 'canario-base-env', QA_OBSERVATION: observationPath };
  const parentValue = process.env[key];
  process.env[key] = inherited;
  const supervisor = createBotSupervisor({ projectRoot: dir, childScriptPath, nodeBin: process.execPath, env });
  t.after(async () => {
    await supervisor.dispose();
    if (parentValue === undefined) delete process.env[key];
    else process.env[key] = parentValue;
  });
  fs.writeFileSync(childScriptPath, `
    import fs from 'node:fs';
    fs.writeFileSync(process.env.QA_OBSERVATION, JSON.stringify({
      value: process.env.${key} ?? null, execArgv: process.execArgv,
    }));
    process.on('message', (msg) => {
      if (msg?.type === 'cmd:shutdown') process.exit(0);
    });
    process.send({ v: 1, type: 'child:hello', ts: Date.now(), payload: { pid: process.pid, protocolVersion: 1 } });
  `);
  const forkOptions = [];
  t.mock.method(childProcess, 'fork', (script, args, options) => {
    if (script === childScriptPath) forkOptions.push(options.execArgv);
    return realFork(script, args, options);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  for (const [options, expectedValue] of [
    [{ value: 'canario-save' }, 'canario-save'],
    [{ value: 'canario-rotated' }, 'canario-rotated'],
    [{ clear: true }, null],
  ]) {
    const result = { ok: true, key, configured: expectedValue !== null };
    assert.deepEqual(writeEnvSecretAtomic({ env: supervisorEnv(dir), key, ...options }), {
      ...result, envPath: env.FUN_ENV_PATH, stillActiveSources: [], warning: null,
    });
    assert.deepEqual(supervisor.syncSecretEnv(key, options), result);
    const persisted = fs.readFileSync(env.FUN_ENV_PATH, 'utf8');
    assert.equal(persisted, expectedValue === null ? '' : `${key}=${expectedValue}\n`);
    const started = await supervisor.start();
    assert.equal(started.ok, true, JSON.stringify(started));
    assert.deepEqual(JSON.parse(fs.readFileSync(observationPath, 'utf8')), { value: expectedValue, execArgv: [] });
    assert.equal(process.env[key], inherited, 'a ação do console não deve mutar o pai');
    assert.equal((await supervisor.stop()).outcome, 'graceful');
    fs.unlinkSync(observationPath);
  }
  assert.deepEqual(forkOptions, [[], [], []]);
});

test('AR-002: stop durante o await de starting cancela sem invocar fork', async (t) => {
  const dir = makeTempDir(t);
  const childScriptPath = writeFakeManagedChild(dir);
  const supervisor = createBotSupervisor({ projectRoot: dir, childScriptPath, nodeBin: process.execPath, env: supervisorEnv(dir) });
  let forks = 0;
  t.mock.method(childProcess, 'fork', (script, args, options) => {
    if (script === childScriptPath) forks++;
    return realFork(script, args, options);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    await supervisor.dispose();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  // start() publica starting de forma síncrona; a continuação do await não executa neste turno.
  const starting = supervisor.start();
  assert.equal(supervisor.getState().processState, 'starting');
  assert.equal(supervisor.getState().pid, null);
  assert.equal(forks, 0);
  const [started, stopped] = await Promise.all([starting, supervisor.stop({ reason: 'qa-cancel-boot' })]);
  assert.equal(started.ok, false);
  assert.equal(started.code, 'CANCELLED_DURING_START');
  assert.equal(started.cancelledBeforeFork, true);
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.notEqual(stopped.code, 'TRANSITION_IN_PROGRESS');
  assert.equal(supervisor.getState().processState, 'stopped');
  assert.equal(supervisor.getState().pid, null);
  assert.equal(forks, 0);
});

test('supervisor + fork real: mutex, QR A/B sem retrocesso, grupos, stop gracioso e auditoria original', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-supervisor-flow-');
  const childScriptPath = writeFakeManagedChild(dir);
  const supervisor = createBotSupervisor({
    projectRoot: dir,
    childScriptPath,
    nodeBin: process.execPath,
    env: supervisorEnv(dir),
    stopGraceMs: 500,
  });
  const events = [];
  for (const name of ['state', 'phase', 'wa', 'qr-updated', 'qr-cleared', 'snapshot', 'audit', 'error']) {
    supervisor.on(name, (payload) => events.push({ name, payload }));
  }
  t.after(async () => {
    if (['starting', 'running', 'stopping'].includes(supervisor.getState().processState)) {
      await supervisor.stop({ reason: 'qa-cleanup', graceMs: 100 }).catch(() => {});
    }
    supervisor.dispose();
  });

  const firstStart = supervisor.start();
  const concurrent = await supervisor.start();
  const started = await firstStart;
  assert.equal(concurrent.ok, false);
  assert.equal(concurrent.code, 'TRANSITION_IN_PROGRESS');
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.demo, false);

  const qrA = await waitFor(() => {
    const qr = supervisor.getQr();
    return qr.available && qr.generation === 1 ? qr : null;
  }, { label: 'QR A' });
  const qrB = await waitFor(() => {
    const qr = supervisor.getQr();
    return qr.available && qr.generation === 2 ? qr : null;
  }, { label: 'QR B' });
  assert.equal(qrA.matrix.size > 0, true);
  assert.equal(qrA.matrix.modules.length, qrA.matrix.size ** 2);
  assert.equal(qrB.matrix.modules.length, qrB.matrix.size ** 2);
  assert.notEqual(qrA.matrix.modules, qrB.matrix.modules);

  await waitFor(() => supervisor.getAuditEntries().some((entry) => entry.code === 'STALE_SENT'), {
    label: 'evento atrasado da geração antiga ter sido enviado',
  });
  const afterStale = supervisor.getQr();
  assert.equal(afterStale.generation, 2);
  assert.equal(afterStale.matrix.modules, qrB.matrix.modules, 'QR atrasado não pode substituir QR B');

  await waitFor(() => supervisor.getState().waState === 'online', { label: 'online' });
  assert.equal(supervisor.getQr().available, false);
  assert.equal(supervisor.getState().qrAvailable, false);

  const groups = await supervisor.listGroups({ timeoutMs: 2000 });
  assert.equal(groups.ok, true);
  assert.deepEqual(groups.groups, [{ jid: '120363000000000001@g.us', name: 'Grupo Fake QA', memberCount: 7 }]);

  const stopped = await supervisor.stop({ reason: 'qa-flow' });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.outcome, 'graceful');
  assert.equal(stopped.exitCode, 0);
  assert.equal(stopped.shutdownAck.reason, 'qa-flow');
  assert.equal(supervisor.getState().processState, 'stopped');
  assert.equal(supervisor.getState().exitOutcome, 'graceful');

  await new Promise((resolve) => setTimeout(resolve, 50));
  const audit = supervisor.getAuditEntries();
  for (const entry of [
    audit.find((item) => item.id === 'canary-audit'),
    events.find(({ name, payload }) => name === 'audit' && payload.id === 'canary-audit')?.payload,
  ]) {
    assert.match(entry?.meta?.note ?? '', /^audit-note /);
    assert.match(entry?.meta?.legacy ?? '', /^legacy-note /);
    assert.equal(entry.scope, CANARY.jid);
    assert.equal(entry.code, CANARY.bearer);
    assert.equal(entry.meta.authorization, CANARY.jwt);
    assertNoCanary(sanitizeAuditEntryForExport(entry));
  }
  const conversation = audit.find(({ kind }) => kind === 'deve-ser-descartado');
  assert.equal(conversation?.meta?.messageText, CANARY.message);
  assert.equal(sanitizeAuditEntryForExport(conversation), null);
  const observableSurface = JSON.stringify({ events, audit });
  assert.equal(observableSurface.includes(CANARY.stdout), false, 'stdout cru não pode ser reemitido');
  assert.equal(observableSurface.includes(CANARY.stderr), false, 'stderr cru não pode ser reemitido');
  assertNoCanary(JSON.stringify(events.filter(({ name }) => name !== 'audit')));
});

test('Atividade ao Vivo: filtro llm preserva metadados e permite sanitizar o histórico', async (t) => {
  const messages = [];
  const bus = createAuditBus({
    onEntry: (entry) => messages.push(createChildMessage('child:audit', entry)),
  });
  const unsubscribe = subscribeLlmCalls(bus.recordLlmResult);
  const originalEntries = appState.auditEntries;
  const originalCategory = appState.activity.category;
  const originalSanitize = appState.activity.sanitize;
  t.after(() => {
    unsubscribe();
    appState.auditEntries = originalEntries;
    appState.activity.category = originalCategory;
    appState.activity.sanitize = originalSanitize;
  });

  const groupJid = '120363000000000001@g.us';
  const responseText = 'RESPOSTA_PRIVADA_CANARY_837';
  const opts = {
    baseUrl: 'http://127.0.0.1:20128',
    apiKey: CANARY.apiKey,
    task: 'persona',
    model: 'modelo-teste',
    prompt: CANARY.message,
    userJid: CANARY.jid,
    scopeKey: groupJid,
    debugMode: false,
  };
  const fetchOk = async () => Response.json({
    choices: [{ message: { content: responseText } }],
    usage: { prompt_tokens: 7, completion_tokens: 4, total_tokens: 11 },
  });
  bus.recordWorldTick({});
  assert.equal(await openaiChatComplete({ ...opts, fetchImpl: fetchOk }), responseText);
  await assert.rejects(openaiChatComplete({
    ...opts,
    scopeKey: CANARY.jid,
    fetchImpl: async () => new Response(CANARY.message, { status: 503 }),
  }), /openai-http-503/);
  await assert.rejects(openaiChatComplete({
    ...opts,
    fetchImpl: async () => { throw new DOMException(CANARY.message, 'AbortError'); },
  }), { name: 'AbortError' });
  unsubscribe();
  await openaiChatComplete({ ...opts, fetchImpl: fetchOk });

  assert.equal(messages.length, 4);
  for (const message of messages) {
    assert.equal(validateChildMessage(message).ok, true);
  }
  appState.auditEntries = messages.map(({ payload }) => payload);
  appState.activity.category = 'llm';
  const entries = getFilteredActivityEntries();
  assert.deepEqual(entries.map(({ kind, code, level }) => [kind, code, level]), [
    ['persona', 'LLM_OK', 'ok'],
    ['persona', 'LLM_ERROR', 'error'],
    ['persona', 'LLM_TIMEOUT', 'error'],
  ]);
  assert.equal(entries[0].scope, groupJid);
  assert.equal(entries[1].scope, null);
  assert.equal(entries[0].meta.provider, 'zen');
  assert.equal(entries[0].meta.model, 'modelo-teste');
  assert.equal(entries[0].meta.totalTokens, 11);
  assert.ok(entries[0].meta.durationMs >= 0);
  assertNoCanary(JSON.stringify(messages), [CANARY.message, CANARY.apiKey, CANARY.jid, responseText]);
  appState.activity.sanitize = true;
  assert.equal(getFilteredActivityEntries()[0].scope, '…00000001@g.us');
  appState.activity.sanitize = false;
  assert.equal(getFilteredActivityEntries()[0].scope, groupJid);
});

test('Atividade ao Vivo: o nível emitido prevalece sobre o resultado da operação', (t) => {
  const originalEntries = appState.auditEntries;
  const originalActivity = { ...appState.activity };
  t.after(() => {
    appState.auditEntries = originalEntries;
    Object.assign(appState.activity, originalActivity);
  });

  const warning = { category: 'self-heal', level: 'warn', ok: false };
  const error = { category: 'self-heal', level: 'error', ok: false };
  appState.auditEntries = [warning, error];
  appState.activity.category = 'self-heal';
  appState.activity.level = 'warn';
  assert.deepEqual(getFilteredActivityEntries(), [warning]);
  appState.activity.level = 'error';
  assert.deepEqual(getFilteredActivityEntries(), [error]);
});

test('supervisor: timeout de stop é honesto quando o filho ignora cmd:shutdown', async (t) => {
  const dir = makeTempDir(t, 'fun-desktop-supervisor-forced-');
  const childScriptPath = writeFakeManagedChild(dir);
  const supervisor = createBotSupervisor({
    projectRoot: dir,
    childScriptPath,
    nodeBin: process.execPath,
    env: { ...supervisorEnv(dir), QA_IGNORE_SHUTDOWN: '1' },
    stopGraceMs: 100,
  });
  t.after(() => supervisor.dispose());

  const started = await supervisor.start();
  assert.equal(started.ok, true, JSON.stringify(started));
  const stopped = await supervisor.stop({ reason: 'qa-forced', graceMs: 100 });
  assert.equal(stopped.ok, false);
  assert.equal(stopped.outcome, 'forced-timeout');
  assert.equal(supervisor.getState().processState, 'force-stopped');
  assert.equal(supervisor.getState().exitOutcome, 'forced-timeout');
  assert.equal(Array.isArray(stopped.forcedSteps), true);
  assert.equal(stopped.forcedSteps.includes('child.kill'), true);
});

test('sanitizeExportText/buildSanitizedReport: todos os canários sensíveis são removidos', () => {
  const rawText = [
    CANARY.jid,
    CANARY.apiKey,
    CANARY.bearer,
    CANARY.jwt,
    CANARY.windowsPath,
    CANARY.qrA,
    JSON.stringify({ messageText: CANARY.message, modules: '0'.repeat(120) }),
  ].join('\n');
  const sanitized = sanitizeExportText(rawText);
  assertNoCanary(sanitized);
  assert.equal(sanitized.includes('SecretUser'), false);
  assert.match(sanitized, /REDACTED/);

  const report = buildSanitizedReport({
    state: {
      processState: 'crashed', waState: 'offline', phase: 'stopped',
      error: { code: CANARY.apiKey, message: `${CANARY.windowsPath} ${CANARY.bearer}` },
      reconnect: { reason: JSON.stringify({ detail: `json-home-marker ${CANARY.windowsPath}` }) },
      qrAvailable: true,
      dashboard: { url: CANARY.qrB },
    },
    entries: [{
      ts: Date.now(), category: 'system', level: 'info', kind: CANARY.apiKey,
      scope: CANARY.jid, ok: false, code: CANARY.bearer,
      meta: { qr: CANARY.qrA, note: CANARY.windowsPath, token: CANARY.jwt },
    }, {
      ts: Date.now(), category: 'system', kind: 'drop-message', meta: { messageText: CANARY.message },
    }],
    diagnostics: {
      local: { summary: CANARY.qrA, items: [{ title: CANARY.apiKey, summary: CANARY.windowsPath }] },
      llm: { summary: CANARY.jwt },
    },
  });
  assertNoCanary(report);
  assert.match(report, /json-home-marker/);
  assert.equal(report.includes('SecretUser'), false);
  assert.equal(report.includes(CANARY.message), false);
});

test('QA-001/002: exportações redigem o usuário Windows completo e a URI de pareamento', () => {
  const windowsPath = String.raw`C:\Users\Joao Silva\Documents\file.txt`;
  const pairingUri = 'https://wa.me/settings/linked_devices#2@abc,def,ghi';
  for (const raw of [windowsPath, JSON.stringify({ detail: windowsPath })]) {
    const note = `inicio ${raw} fim ${pairingUri} visivel`;
    const entry = { category: 'system', kind: 'qa-redaction', meta: { note } };
    for (const output of [
      sanitizeText(note),
      buildSanitizedReport({ entries: [entry] }),
      scrubSensitiveText(note),
      sanitizeAuditEntryForExport(entry),
    ]) {
      assert.doesNotMatch(output, /Joao|Silva|wa\.me|linked_devices|#2@|abc,def,ghi/);
      assert.match(output, /inicio .*USER_HOME.*Documents.*file\.txt.* fim .*REDACTED.* visivel/);
    }
  }
});

test('QA-002: child:qr encaminha a URI original ao encoder e getQr retorna a matriz completa', async (t) => {
  const dir = makeTempDir(t);
  const childScriptPath = writeFakeManagedChild(dir);
  const pairingUri = 'https://wa.me/settings/linked_devices#2@abc,def,ghi';
  const expected = encodeQrMatrix(pairingUri);
  const received = [];
  const supervisor = createBotSupervisor({
    projectRoot: dir, childScriptPath, nodeBin: process.execPath,
    env: { ...supervisorEnv(dir), QA_QR_A: pairingUri },
    qrMatrixFn: (value) => {
      received.push(value);
      return encodeQrMatrix(value);
    },
  });
  t.after(() => supervisor.dispose());
  let firstQr;
  supervisor.on('qr-updated', () => {
    firstQr ??= supervisor.getQr();
  });
  assert.equal((await supervisor.start()).ok, true);
  const qr = await waitFor(() => firstQr, { label: 'getQr na primeira geração' });
  assert.equal(qr.available, true);
  assert.equal(qr.generation, 1);
  assert.equal(received[0], pairingUri);
  assert.ok(expected.size > 0);
  assert.deepEqual(qr.matrix, expected);
  assert.equal((await supervisor.stop()).outcome, 'graceful');
});

test('AR-003: stop não confirma saída nem perde PID quando o filho permanece vivo', async (t) => {
  const dir = makeTempDir(t);
  const childScriptPath = writeFakeManagedChild(dir);
  const supervisor = createBotSupervisor({
    projectRoot: dir, childScriptPath, nodeBin: process.execPath,
    env: { ...supervisorEnv(dir), QA_IGNORE_SHUTDOWN: '1' },
    stopGraceMs: 50,
  });
  let child;
  let exited;
  let realKill;
  t.mock.method(childProcess, 'fork', (script, args, options) => {
    const forked = realFork(script, args, options);
    if (script === childScriptPath) {
      child = forked;
      exited = once(child, 'exit');
      exited.catch(() => {});
      realKill = child.kill.bind(child);
      child.kill = () => false;
    }
    return forked;
  });
  t.mock.method(childProcess, 'execFile', (command, args, options, callback) => {
    if (command === 'taskkill' && child && args[1] === String(child.pid)) {
      queueMicrotask(() => callback(new Error('fixture: taskkill não conseguiu encerrar o filho')));
      return;
    }
    return realExecFile(command, args, options, callback);
  });
  syncBuiltinESMExports();
  try {
    assert.equal((await supervisor.start()).ok, true);
    const pid = supervisor.getState().pid;
    assert.equal(pid, child.pid);
    const stopped = await supervisor.stop();
    assert.equal(stopped.ok, false);
    assert.equal(stopped.outcome, 'unconfirmed-exit');
    assert.equal(stopped.exitCode, null);
    assert.equal(stopped.pid, pid);
    assert.equal(supervisor.getState().processState, 'stop-unconfirmed');
    assert.equal(supervisor.getState().pid, pid);
    assert.equal(process.kill(pid, 0), true);
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) realKill('SIGKILL');
    await exited?.catch(() => {});
    await supervisor.dispose();
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('AR-008: dashboard responde 503 sob lock e aplica a revisão persistida, sinalizando restart', async (t) => {
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'config.user.json');
  const lockDir = `${configPath}.lockdir`;
  const apiKey = 'fixture-dashboard-admin';
  const getConfig = () => ({ dashboardHost: '127.0.0.1', prefix: '/', zenModel: 'modelo-em-memoria' });
  const applied = [];
  const previousPath = process.env.FUN_USER_CONFIG_PATH;
  process.env.FUN_USER_CONFIG_PATH = configPath;
  let server;
  try {
    const { startFunDashboardServer } = await import('../fun/dashboard/server.js');
    const original = JSON.stringify({ prefix: '/', zenModel: 'modelo-em-disco' });
    fs.writeFileSync(configPath, original);
    server = await startFunDashboardServer({
      port: 0, host: '127.0.0.1', apiKey, getConfig,
      funModule: { _services: { llmRepository: {} } },
      applyConfig: (next) => applied.push(next),
    });
    const update = async (body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/fun/config`, {
        method: 'PUT', headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
      });
      return { status: res.status, payload: await res.json() };
    };
    const initialRevision = readRawFunConfigStrict(configPath).revision;
    fs.mkdirSync(lockDir);
    fs.writeFileSync(path.join(lockDir, 'owner.json'), JSON.stringify({
      pid: process.pid, token: 'qa-owner', createdAt: Date.now(),
    }));
    const busy = await update({ prefix: '!', expectedRevision: initialRevision });
    assert.equal(busy.status, 503);
    assert.equal(busy.payload.reason, 'CONFIG_LOCK_BUSY');
    assert.equal(fs.readFileSync(configPath, 'utf8'), original);
    assert.deepEqual(applied, []);
    fs.rmSync(lockDir, { recursive: true });

    const immediate = await update({ prefix: '!', expectedRevision: initialRevision });
    const restart = await update({ dashboardPort: 43210, expectedRevision: immediate.payload.revision });
    for (const [index, response] of [immediate, restart].entries()) {
      assert.equal(response.status, 200);
      assert.equal(response.payload.persisted, true);
      assert.equal(response.payload.config.prefix, '!');
      assert.equal(response.payload.config.zenModel, 'modelo-em-disco');
      assert.equal(applied[index].prefix, '!');
      assert.equal(applied[index].zenModel, 'modelo-em-disco');
    }
    assert.notEqual(immediate.payload.revision, initialRevision);
    assert.equal(immediate.payload.restartRequired, false);
    assert.equal(immediate.payload.appliedImmediately, true);
    assert.deepEqual(immediate.payload.restartRequiredFields, []);
    const persisted = readRawFunConfigStrict(configPath);
    assert.notEqual(restart.payload.revision, immediate.payload.revision);
    assert.equal(restart.payload.revision, persisted.revision);
    assert.deepEqual(persisted.raw, { prefix: '!', zenModel: 'modelo-em-disco', dashboardPort: 43210 });
    assert.equal(restart.payload.config.dashboardPort, 43210);
    assert.equal(restart.payload.restartRequired, true);
    assert.equal(restart.payload.appliedImmediately, false);
    assert.deepEqual(restart.payload.restartRequiredFields, ['dashboardPort']);
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (previousPath === undefined) delete process.env.FUN_USER_CONFIG_PATH;
    else process.env.FUN_USER_CONFIG_PATH = previousPath;
  }
});

test('resolveLaunchMode: TTY/console, flags/CI/non-TTY cli e managed com precedência', async () => {
  const realEnvPaths = [
    path.join(PROJECT_ROOT, '.env'),
    path.join(PROJECT_ROOT, '.env.local'),
    path.join(PROJECT_ROOT, 'fun', '.env'),
  ].map((p) => path.resolve(p));
  const originalExistsSync = fs.existsSync;
  const originalReadFileSync = fs.readFileSync;
  const realEnvReads = [];
  const isRealEnv = (file) => {
    if (typeof file !== 'string' && !Buffer.isBuffer(file)) return false;
    try {
      return realEnvPaths.includes(path.resolve(String(file)));
    } catch {
      return false;
    }
  };
  fs.existsSync = function guardedExists(file, ...args) {
    if (isRealEnv(file)) return false;
    return originalExistsSync.call(fs, file, ...args);
  };
  fs.readFileSync = function guardedRead(file, ...args) {
    if (isRealEnv(file)) {
      realEnvReads.push(String(file));
      throw new Error('QA_REAL_ENV_READ_BLOCKED');
    }
    return originalReadFileSync.call(fs, file, ...args);
  };

  try {
    const moduleUrl = `${pathToFileURL(START_PATH).href}?qa-desktop-launch-mode`;
    const { resolveLaunchMode } = await import(moduleUrl);
    assert.equal(resolveLaunchMode([], {}, true), 'console');
    assert.equal(resolveLaunchMode(['node', 'start.js', '--cli'], {}, true), 'cli');
    assert.equal(resolveLaunchMode(['--headless'], {}, true), 'cli');
    assert.equal(resolveLaunchMode([], { CI: 'true' }, true), 'cli');
    assert.equal(resolveLaunchMode([], {}, false), 'cli');
    assert.equal(resolveLaunchMode(['--managed'], {}, true), 'managed');
    assert.equal(resolveLaunchMode(['--managed', '--cli'], {}, true), 'managed');
    assert.equal(resolveLaunchMode([], { FUN_MANAGED: '1' }, true), 'managed');
    assert.equal(resolveLaunchMode([], { FUN_LAUNCH_MODE: 'console' }, false), 'console');
    assert.equal(resolveLaunchMode(['--console'], { CI: 'true' }, true), 'console');
  } finally {
    fs.existsSync = originalExistsSync;
    fs.readFileSync = originalReadFileSync;
  }
  assert.deepEqual(realEnvReads, [], 'o teste não pode ler nenhum .env real');
});

test('AR-008 rev4: PUT de prefix preserva a chave Zen explícita em memória acima do ambiente', async (t) => {
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'config.user.json');
  const memoryKey = 'qa-explicit-memory-zen';
  const environmentKey = 'qa-environment-zen';
  const adminKey = 'qa-dashboard-admin';
  const previous = [process.env.FUN_USER_CONFIG_PATH, process.env.ZEN_API_KEY];
  process.env.FUN_USER_CONFIG_PATH = configPath;
  process.env.ZEN_API_KEY = environmentKey;
  let server;
  try {
    fs.writeFileSync(configPath, JSON.stringify({ prefix: '/' }));
    const { startFunDashboardServer } = await import('../fun/dashboard/server.js');
    let active = { prefix: '/', zenApiKey: memoryKey };
    server = await startFunDashboardServer({
      port: 0, host: '127.0.0.1', apiKey: adminKey,
      getConfig: () => active,
      applyConfig: (next) => { active = next; },
      funModule: { _services: { llmRepository: {} } },
    });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/fun/config`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-api-key': adminKey },
      body: JSON.stringify({ prefix: '!', expectedRevision: readRawFunConfigStrict(configPath).revision }),
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.text();
    assertNoCanary(body, [memoryKey, environmentKey, adminKey]);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse(body).config.prefix, '!');
    assert.equal(active.prefix, '!');
    assert.equal(active.zenApiKey, memoryKey);
    assert.deepEqual(readRawFunConfigStrict(configPath).raw, { prefix: '!' });
  } finally {
    if (server) await new Promise((resolve) => server.close(resolve));
    for (const [i, key] of ['FUN_USER_CONFIG_PATH', 'ZEN_API_KEY'].entries()) {
      if (previous[i] === undefined) delete process.env[key];
      else process.env[key] = previous[i];
    }
  }
});

test('AR-004 rev4: lock ativo não expira pelo createdAt e config não depende de configStore', async (t) => {
  const dir = makeTempDir(t);
  const configPath = path.join(dir, 'config.user.json');
  const ownerPath = `${configPath}.lockdir${path.sep}owner.json`;
  const { withConfigFileLock } = await import('../fun/configLock.js');
  withConfigFileLock(configPath, () => {
    const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
    assert.equal(owner.pid, process.pid);
    const oldOwner = JSON.stringify({ ...owner, createdAt: Date.now() - 60_000 });
    fs.writeFileSync(ownerPath, oldOwner);
    assert.throws(() => withConfigFileLock(configPath, () => assert.fail('exclusão perdida'), {
      timeoutMs: 50,
    }), { code: 'CONFIG_LOCK_BUSY' });
    assert.equal(fs.readFileSync(ownerPath, 'utf8'), oldOwner);
  });
  assert.equal(withConfigFileLock(configPath, () => 'readquirido'), 'readquirido');
  assert.deepEqual(fs.readdirSync(dir), []);
  const configSource = fs.readFileSync(new URL('../fun/config.js', import.meta.url), 'utf8');
  assert.doesNotMatch(configSource, /['"][^'"\r\n]*configStore\.js['"]/);
});

test('AR-007 rev4: recoverDir antigo respeita PID vivo e reivindica atomicamente o owner morto', async (t) => {
  const dir = makeTempDir(t);
  const lockPath = path.join(dir, 'runtime.lock');
  const recoverDir = `${lockPath}.recover.dir`;
  const ownerPath = path.join(recoverDir, 'owner.json');
  const seedPath = path.join(dir, 'seed.mjs');
  fs.writeFileSync(seedPath, 'process.send({ type: "ready" }, () => process.exit(0));');
  const seed = raceWorker(t, dir, seedPath);
  await seed.message('ready');
  assert.deepEqual(await seed.exited, [0, null]);
  assert.throws(() => process.kill(seed.pid, 0), { code: 'ESRCH' });

  const old = Date.now() - 60_000;
  const staleLock = JSON.stringify({ pid: seed.pid, token: 'old-main', startedAt: old });
  fs.writeFileSync(lockPath, staleLock);
  fs.mkdirSync(recoverDir);
  const lock = createInstanceLock(lockPath);
  const setOwner = (pid) => {
    const bytes = JSON.stringify({ pid, token: 'old-recovery', createdAt: old });
    fs.writeFileSync(ownerPath, bytes);
    fs.utimesSync(recoverDir, old / 1000, old / 1000);
    return bytes;
  };
  const liveOwner = setOwner(process.pid);
  assert.throws(() => lock.acquire(), { code: 'INSTANCE_LOCK_HELD' });
  assert.equal(lock.isHeld(), false);
  assert.equal(fs.readFileSync(ownerPath, 'utf8'), liveOwner);
  assert.equal(fs.readFileSync(lockPath, 'utf8'), staleLock);

  const deadOwner = setOwner(seed.pid);
  const renameSync = fs.renameSync;
  const claims = [];
  const spy = t.mock.method(fs, 'renameSync', (from, to, ...args) => {
    const result = renameSync(from, to, ...args);
    if (from === ownerPath) claims.push({ to, contents: fs.readFileSync(to, 'utf8') });
    return result;
  });
  try {
    lock.acquire();
    assert.equal(lock.isHeld(), true);
    assert.equal(JSON.parse(fs.readFileSync(lockPath, 'utf8')).pid, process.pid);
    assert.equal(claims.length, 1);
    assert.equal(path.dirname(claims[0].to), recoverDir);
    assert.match(path.basename(claims[0].to), /^owner\.claimed\..+\.json$/);
    assert.equal(claims[0].contents, deadOwner);
    assert.equal(fs.existsSync(recoverDir), false);
  } finally {
    spy.mock.restore();
    lock.release();
  }
  assert.deepEqual(fs.readdirSync(dir), ['seed.mjs']);
});

test('QA-001 rev4: exportação completa omite cada palavra de perfil Windows longo e mantém o sufixo', () => {
  const profilePath = String.raw`C:\Users\Um Dois Tres Quatro Cinco\docs\a.txt`;
  for (const raw of [profilePath, JSON.stringify({ path: profilePath })]) {
    const report = buildSanitizedReport({ entries: [{
      category: 'system', kind: 'qa-redaction', meta: { note: `inicio ${raw} fim` },
    }] });
    const output = scrubSensitiveText(report);
    assert.doesNotMatch(output, /\b(?:Um|Dois|Tres|Quatro|Cinco)\b/i);
    assert.match(output.replace(/\\+/g, '\\'), /inicio .*<USER_HOME>\\docs\\a\.txt.* fim/);
  }
});

test('AR-006 rev4: clear com FUN_ENV_PATH exclusivo não consulta as fontes .env raiz', (t) => {
  const dir = makeTempDir(t);
  const env = supervisorEnv(dir);
  fs.writeFileSync(env.FUN_ENV_PATH, `ZEN_API_KEY=${CANARY.apiKey}\n# manter\n`);
  const forbidden = ['.env', '.env.local', 'fun/.env'].map((file) => path.resolve(PROJECT_ROOT, file));
  const readFileSync = fs.readFileSync;
  const attempted = [];
  const spy = t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (typeof file === 'string' && forbidden.includes(path.resolve(file))) {
      attempted.push(file);
      return 'ZEN_API_KEY=qa-fixture-root-canary\n'; // nunca usa o arquivo real
    }
    return readFileSync(file, ...args);
  });
  try {
    const result = writeEnvSecretAtomic({ key: 'ZEN_API_KEY', clear: true, env });
    assert.deepEqual(result, {
      ok: true, key: 'ZEN_API_KEY', configured: false, envPath: env.FUN_ENV_PATH,
      stillActiveSources: [], warning: null,
    });
    assert.deepEqual(attempted, []);
    assert.match(fs.readFileSync(env.FUN_ENV_PATH, 'utf8'), /^# manter\s*$/);
  } finally {
    spy.mock.restore();
  }
});

test('FUN-DESKTOP-AUTH-FIX rev2: demoStore alinha onboarding e pairingNeeded sem auth e com auth', () => {
  const store = createDemoStore();

  const initial = store.getConfigView();
  assert.equal(initial.exists, false);
  assert.equal(initial.onboarding.needed, true);
  assert.equal(initial.onboarding.pairingNeeded, true);
  assert.equal(initial.onboarding.missing.includes('config_file'), true);

  const presetRes = store.applyPreset({ presetId: 'friends_chaos' });
  assert.equal(presetRes.ok, true);

  const patchRes = store.patchConfig({
    patch: { requireGroupWhitelist: false },
    expectedRevision: presetRes.revision,
  });
  assert.equal(patchRes.ok, true);

  const withoutAuth = store.getConfigView({ hasSavedAuth: false });
  assert.equal(withoutAuth.onboarding.needed, false);
  assert.equal(withoutAuth.onboarding.pairingNeeded, true);
  assert.deepEqual(withoutAuth.onboarding.missing, ['whatsapp_auth']);

  const withAuth = store.getConfigView({ hasSavedAuth: true });
  assert.equal(withAuth.onboarding.needed, false);
  assert.equal(withAuth.onboarding.pairingNeeded, false);
  assert.deepEqual(withAuth.onboarding.missing, []);
});

test('FUN-DESKTOP-AUTH-FIX rev3: demo supervisor retém hasSavedAuth em reconnecting e stop, limpa em logged-out', async (t) => {
  const supervisor = createBotSupervisor({ demo: true });
  const store = createDemoStore();

  t.after(() => supervisor.dispose());

  // 1. start() — demo boot define hasSavedAuth=false
  const started = await supervisor.start();
  assert.equal(started.ok, true);
  assert.equal(started.demo, true);
  assert.equal(supervisor.getState().hasSavedAuth, false);

  const bootView = store.getConfigView({ hasSavedAuth: supervisor.getState().hasSavedAuth });
  assert.equal(bootView.onboarding.hasSavedAuth, false);
  assert.equal(bootView.onboarding.pairingNeeded, true);
  assert.equal(bootView.onboarding.missing.includes('whatsapp_auth'), true);

  // 2. online — supervisor seta hasSavedAuth=true
  supervisor.triggerDemoScenario('online');
  assert.equal(supervisor.getState().waState, 'online');
  assert.equal(supervisor.getState().hasSavedAuth, true);

  const onlineView = store.getConfigView({ hasSavedAuth: supervisor.getState().hasSavedAuth });
  assert.equal(onlineView.onboarding.hasSavedAuth, true);
  assert.equal(onlineView.onboarding.pairingNeeded, false);
  assert.equal(onlineView.onboarding.missing.includes('whatsapp_auth'), false);

  // 3. reconnecting — hasSavedAuth DEVE ser preservado (true)
  supervisor.triggerDemoScenario('reconnecting');
  assert.equal(supervisor.getState().waState, 'reconnecting');
  assert.equal(supervisor.getState().hasSavedAuth, true, 'reconnecting não pode apagar hasSavedAuth');

  const reconnectingView = store.getConfigView({ hasSavedAuth: supervisor.getState().hasSavedAuth });
  assert.equal(reconnectingView.onboarding.hasSavedAuth, true);
  assert.equal(reconnectingView.onboarding.pairingNeeded, false);
  assert.equal(reconnectingView.onboarding.missing.includes('whatsapp_auth'), false);

  // 4. stop() — demo stop não toca hasSavedAuth (permanece true)
  const stopped = await supervisor.stop();
  assert.equal(stopped.ok, true);
  assert.equal(supervisor.getState().waState, 'offline');
  assert.equal(supervisor.getState().hasSavedAuth, true, 'stop não pode apagar hasSavedAuth');

  const stoppedView = store.getConfigView({ hasSavedAuth: supervisor.getState().hasSavedAuth });
  assert.equal(stoppedView.onboarding.hasSavedAuth, true);
  assert.equal(stoppedView.onboarding.pairingNeeded, false);
  assert.equal(stoppedView.onboarding.missing.includes('whatsapp_auth'), false);

  // 5. logged-out — supervisor limpa hasSavedAuth=false
  // Reinicia para poder disparar logged-out (stop deixa waState=offline, mas triggerDemoScenario não verifica)
  await supervisor.start();
  supervisor.triggerDemoScenario('online'); // restaura hasSavedAuth=true
  supervisor.triggerDemoScenario('logged-out');
  assert.equal(supervisor.getState().waState, 'logged-out');
  assert.equal(supervisor.getState().hasSavedAuth, false, 'logged-out deve limpar hasSavedAuth');

  const loggedOutView = store.getConfigView({ hasSavedAuth: supervisor.getState().hasSavedAuth });
  assert.equal(loggedOutView.onboarding.hasSavedAuth, false);
  assert.equal(loggedOutView.onboarding.pairingNeeded, true);
  assert.equal(loggedOutView.onboarding.missing.includes('whatsapp_auth'), true);
});
