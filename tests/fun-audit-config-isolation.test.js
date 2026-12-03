import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  FUN_USER_CONFIG_PATH,
  getFunUserConfigPath,
  loadFunUserConfig,
  normalizeFunConfig,
  saveFunUserConfig,
} from '../fun/config.js';
import {
  FUN_PUBLIC_CONFIG_PATH,
  clearPublicUrlCache,
  getFunPublicConfigPath,
  getPublicBaseUrl,
  writePublicBaseUrl,
} from '../fun/utils/publicUrl.js';
import { clearLlmDebugConfigCache, isLlmDebugActive } from '../fun/llm/llmLogger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');
const REAL_USER_CONFIG = path.join(REPO_ROOT, 'fun', 'config.user.json');
const REAL_PUBLIC_CONFIG = path.join(REPO_ROOT, 'fun', 'config.public.json');

function snapshotFile(filePath) {
  if (!fs.existsSync(filePath)) return null;
  const stat = fs.statSync(filePath);
  return {
    mtimeMs: stat.mtimeMs,
    content: fs.readFileSync(filePath, 'utf8'),
  };
}

test('isolamento de config: saveFunUserConfig e writePublicBaseUrl gravam em TMB_DATA_DIR sem tocar arquivos reais', () => {
  const dataDir = path.resolve(String(process.env.TMB_DATA_DIR || ''));
  assert.ok(dataDir, 'TMB_DATA_DIR deve estar definido pelo test-env-setup.js');

  const resolvedUserPath = getFunUserConfigPath();
  const resolvedPublicPath = getFunPublicConfigPath();

  assert.equal(FUN_USER_CONFIG_PATH, resolvedUserPath);
  assert.equal(FUN_PUBLIC_CONFIG_PATH, resolvedPublicPath);
  assert.ok(
    resolvedUserPath.startsWith(dataDir + path.sep),
    `FUN_USER_CONFIG_PATH deve ficar dentro de TMB_DATA_DIR (${resolvedUserPath})`
  );
  assert.ok(
    resolvedPublicPath.startsWith(dataDir + path.sep),
    `FUN_PUBLIC_CONFIG_PATH deve ficar dentro de TMB_DATA_DIR (${resolvedPublicPath})`
  );
  assert.notEqual(resolvedUserPath, REAL_USER_CONFIG);
  assert.notEqual(resolvedPublicPath, REAL_PUBLIC_CONFIG);

  const beforeUser = snapshotFile(REAL_USER_CONFIG);
  const beforePublic = snapshotFile(REAL_PUBLIC_CONFIG);

  const saved = saveFunUserConfig({ prefix: '!t', jackpotRate: 0, gameMaxPrize: 1234 });
  assert.equal(saved.prefix, '!t');
  assert.equal(saved.jackpotRate, 0);
  assert.equal(saved.gameMaxPrize, 1234);
  assert.ok(fs.existsSync(resolvedUserPath));

  const loaded = loadFunUserConfig();
  assert.equal(loaded.prefix, '!t');
  assert.equal(loaded.jackpotRate, 0);
  assert.equal(loaded.gameMaxPrize, 1234);

  clearPublicUrlCache();
  const writtenUrl = writePublicBaseUrl('https://isolated-test.example.com/');
  assert.equal(writtenUrl, 'https://isolated-test.example.com');
  assert.ok(fs.existsSync(resolvedPublicPath));
  assert.equal(getPublicBaseUrl({}, { force: true }), 'https://isolated-test.example.com');

  const afterUser = snapshotFile(REAL_USER_CONFIG);
  const afterPublic = snapshotFile(REAL_PUBLIC_CONFIG);

  assert.deepEqual(afterUser, beforeUser, 'fun/config.user.json real não deve ser modificado');
  assert.deepEqual(afterPublic, beforePublic, 'fun/config.public.json real não deve ser modificado');
});

test('publicUrl: cache invalida quando FUN_PUBLIC_CONFIG_PATH muda dinamicamente', () => {
  const prevEnv = process.env.FUN_PUBLIC_CONFIG_PATH;
  const altPath = path.join(process.env.TMB_DATA_DIR, 'nested', 'alt.public.json');
  try {
    clearPublicUrlCache();
    writePublicBaseUrl('https://first.example.com');
    assert.equal(getPublicBaseUrl({}, { force: true }), 'https://first.example.com');

    process.env.FUN_PUBLIC_CONFIG_PATH = altPath;
    writePublicBaseUrl('https://second.example.com');
    assert.equal(getPublicBaseUrl({}), 'https://second.example.com');
  } finally {
    process.env.FUN_PUBLIC_CONFIG_PATH = prevEnv;
    clearPublicUrlCache();
  }
});

test('llmLogger: isLlmDebugActive usa apenas FUN_USER_CONFIG_PATH quando definido', () => {
  const prevDebug = process.env.LLM_DEBUG;
  const prevUserCfg = process.env.FUN_USER_CONFIG_PATH;
  try {
    delete process.env.LLM_DEBUG;
    clearLlmDebugConfigCache();

    const cleanPath = path.join(process.env.TMB_DATA_DIR, 'llm-clean.user.json');
    fs.writeFileSync(cleanPath, JSON.stringify({ debugMode: false }), 'utf8');
    process.env.FUN_USER_CONFIG_PATH = cleanPath;
    assert.equal(isLlmDebugActive(), false);

    const debugPath = path.join(process.env.TMB_DATA_DIR, 'llm-debug.user.json');
    fs.writeFileSync(debugPath, JSON.stringify({ debugMode: true }), 'utf8');
    process.env.FUN_USER_CONFIG_PATH = debugPath;
    assert.equal(isLlmDebugActive(), true);
  } finally {
    if (prevDebug !== undefined) process.env.LLM_DEBUG = prevDebug;
    if (prevUserCfg !== undefined) process.env.FUN_USER_CONFIG_PATH = prevUserCfg;
    clearLlmDebugConfigCache();
  }
});

test('M3: jackpotRate preserva 0 e usa default 0.01 para null/vazio/undefined', () => {
  assert.equal(normalizeFunConfig({ jackpotRate: 0 }).jackpotRate, 0);
  assert.equal(normalizeFunConfig({ jackpotRate: '0' }).jackpotRate, 0);
  assert.equal(normalizeFunConfig({ jackpotRate: 0.03 }).jackpotRate, 0.03);
  assert.equal(normalizeFunConfig({ jackpotRate: null }).jackpotRate, 0.01);
  assert.equal(normalizeFunConfig({ jackpotRate: '' }).jackpotRate, 0.01);
  assert.equal(normalizeFunConfig({ jackpotRate: '   ' }).jackpotRate, 0.01);
  assert.equal(normalizeFunConfig({}).jackpotRate, 0.01);
});

test('M4: propertyMinHealthToEarn preserva 0 e usa default 15 para null/vazio/undefined', () => {
  assert.equal(normalizeFunConfig({ propertyMinHealthToEarn: 0 }).propertyMinHealthToEarn, 0);
  assert.equal(normalizeFunConfig({ propertyMinHealthToEarn: '0' }).propertyMinHealthToEarn, 0);
  assert.equal(normalizeFunConfig({ propertyMinHealthToEarn: 40 }).propertyMinHealthToEarn, 40);
  assert.equal(normalizeFunConfig({ propertyMinHealthToEarn: null }).propertyMinHealthToEarn, 15);
  assert.equal(normalizeFunConfig({ propertyMinHealthToEarn: '' }).propertyMinHealthToEarn, 15);
  assert.equal(normalizeFunConfig({}).propertyMinHealthToEarn, 15);
});

test('F43: worldQuietHours preserva hora 0 (meia-noite) e usa defaults para null/vazio/undefined', () => {
  const zeroStartEnd = normalizeFunConfig({ worldQuietHourStart: 0, worldQuietHourEnd: 0 });
  assert.equal(zeroStartEnd.worldQuietHourStart, 0);
  assert.equal(zeroStartEnd.worldQuietHourEnd, 0);

  const strZero = normalizeFunConfig({ worldQuietHourStart: '0', worldQuietHourEnd: '0' });
  assert.equal(strZero.worldQuietHourStart, 0);
  assert.equal(strZero.worldQuietHourEnd, 0);

  const nullish = normalizeFunConfig({ worldQuietHourStart: null, worldQuietHourEnd: '' });
  assert.equal(nullish.worldQuietHourStart, 1);
  assert.equal(nullish.worldQuietHourEnd, 6);

  const defaults = normalizeFunConfig({});
  assert.equal(defaults.worldQuietHourStart, 1);
  assert.equal(defaults.worldQuietHourEnd, 6);
});

test('A1: gameMaxPrize normaliza em 100..50000 com default 5000', () => {
  assert.equal(normalizeFunConfig({}).gameMaxPrize, 5000);
  assert.equal(normalizeFunConfig({ gameMaxPrize: null }).gameMaxPrize, 5000);
  assert.equal(normalizeFunConfig({ gameMaxPrize: '' }).gameMaxPrize, 5000);
  assert.equal(normalizeFunConfig({ gameMaxPrize: 10 }).gameMaxPrize, 100);
  assert.equal(normalizeFunConfig({ gameMaxPrize: 999999 }).gameMaxPrize, 50000);
  assert.equal(normalizeFunConfig({ gameMaxPrize: 2500.9 }).gameMaxPrize, 2500);
  assert.equal(normalizeFunConfig({ gameMaxPrize: 100 }).gameMaxPrize, 100);
  assert.equal(normalizeFunConfig({ gameMaxPrize: 50000 }).gameMaxPrize, 50000);
});

// ---------------------------------------------------------------------------
// SEC-AR-05 — o bootstrap do bot Fun precisa derivar o data dir do MESMO
// arquivo de config que o runtime lê (FUN_USER_CONFIG_PATH), senão SQLite, lock
// e side-effects do runtime caem em `data/fun/` enquanto a config vem de outro
// lugar.
// ---------------------------------------------------------------------------

test('SEC-AR-05: resolveFunUserConfigPath respeita FUN_USER_CONFIG_PATH igual a getFunUserConfigPath', async () => {
  const { resolveFunUserConfigPath } = await import('../fun/start.js');

  assert.equal(resolveFunUserConfigPath(process.env), getFunUserConfigPath());

  const override = path.join(process.env.TMB_DATA_DIR, 'nested', 'override.user.json');
  const env = { ...process.env, FUN_USER_CONFIG_PATH: override };
  assert.equal(resolveFunUserConfigPath(env), path.resolve(override));

  const blank = { ...process.env, FUN_USER_CONFIG_PATH: '   ' };
  assert.equal(
    resolveFunUserConfigPath(blank),
    path.join(REPO_ROOT, 'fun', 'config.user.json'),
    'valor em branco cai no default, como em fun/config.js'
  );
});

test('SEC-AR-05: resolveBootstrapDataDir honra TMB_DATA_DIR, FUN_USER_CONFIG_PATH e o default, nessa ordem', async () => {
  const { resolveBootstrapDataDir, FUN_DEFAULT_DATA_DIR } = await import('../fun/start.js');

  const workDir = fs.mkdtempSync(path.join(process.env.TMB_DATA_DIR, 'bootstrap-'));
  const configPath = path.join(workDir, 'config.user.json');
  const configuredDataDir = path.join(workDir, 'dados-do-bot');
  fs.writeFileSync(configPath, JSON.stringify({ dataDir: configuredDataDir }), 'utf8');

  // 1) TMB_DATA_DIR explícito vence tudo.
  const fromEnv = resolveBootstrapDataDir({
    TMB_DATA_DIR: path.join(workDir, 'env-dir'),
    FUN_USER_CONFIG_PATH: configPath,
  });
  assert.equal(fromEnv.source, 'env');
  assert.equal(fromEnv.dataDir, path.resolve(workDir, 'env-dir'));

  // 2) Sem TMB_DATA_DIR: o dataDir vem da config apontada por FUN_USER_CONFIG_PATH.
  //    (Com o caminho fixo `fun/config.user.json` este caso devolveria o default
  //    e o banco cairia num diretório diferente do que a config descreve.)
  const fromConfig = resolveBootstrapDataDir({
    TMB_DATA_DIR: '',
    FUN_USER_CONFIG_PATH: configPath,
  });
  assert.equal(fromConfig.source, 'config');
  assert.equal(fromConfig.configPath, path.resolve(configPath));
  assert.equal(fromConfig.dataDir, path.resolve(configuredDataDir));

  // 3) Nada configurado → data/fun (isolado do TMB).
  const fromDefault = resolveBootstrapDataDir({
    TMB_DATA_DIR: '',
    FUN_USER_CONFIG_PATH: path.join(workDir, 'inexistente.json'),
  });
  assert.equal(fromDefault.source, 'default');
  assert.equal(fromDefault.dataDir, FUN_DEFAULT_DATA_DIR);

  // 4) Config ilegível/JSON inválido não derruba o boot: cai no default.
  const brokenPath = path.join(workDir, 'broken.json');
  fs.writeFileSync(brokenPath, '{ não é json', 'utf8');
  const broken = resolveBootstrapDataDir({ TMB_DATA_DIR: '', FUN_USER_CONFIG_PATH: brokenPath });
  assert.equal(broken.source, 'default');
  assert.equal(broken.dataDir, FUN_DEFAULT_DATA_DIR);

  // 5) Importar o módulo NUNCA inicia o bot (só o entrypoint CLI chama main()).
  const funStart = await import('../fun/start.js');
  assert.equal(typeof funStart.main, 'function');
  assert.equal(typeof funStart.ensureFunAssetDirs, 'function');
});

// ---------------------------------------------------------------------------
// Isolamento do PRELOAD: `tests/test-env-setup.js` precisa redefinir os três
// caminhos por processo. Se ele apenas respeitasse (`||`) uma variável herdada,
// um `npm test` rodado em shell com FUN_USER_CONFIG_PATH/FUN_PUBLIC_CONFIG_PATH
// válidos regravaria a config real do operador.
// ---------------------------------------------------------------------------

test('preload: subprocesso com configs sentinela herdadas escreve só no diretório efêmero', () => {
  const preloadUrl = pathToFileURL(path.join(REPO_ROOT, 'tests', 'test-env-setup.js')).href;
  const configUrl = pathToFileURL(path.join(REPO_ROOT, 'fun', 'config.js')).href;
  const publicUrlUrl = pathToFileURL(path.join(REPO_ROOT, 'fun', 'utils', 'publicUrl.js')).href;

  const sentinelDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-config-sentinel-'));
  const inheritedUser = path.join(sentinelDir, 'config.user.json');
  const inheritedPublic = path.join(sentinelDir, 'config.public.json');
  fs.writeFileSync(inheritedUser, JSON.stringify({ prefix: '!sentinel', jackpotRate: 0.42 }), 'utf8');
  fs.writeFileSync(
    inheritedPublic,
    JSON.stringify({ publicBaseUrl: 'https://sentinel.invalid' }),
    'utf8'
  );
  const beforeUser = fs.readFileSync(inheritedUser, 'utf8');
  const beforePublic = fs.readFileSync(inheritedPublic, 'utf8');

  const childScript = `
const { saveFunUserConfig, loadFunUserConfig, getFunUserConfigPath } = await import(${JSON.stringify(configUrl)});
const { writePublicBaseUrl, getFunPublicConfigPath, getPublicBaseUrl, clearPublicUrlCache } = await import(${JSON.stringify(publicUrlUrl)});

saveFunUserConfig({ prefix: '!is', jackpotRate: 0 });
writePublicBaseUrl('https://isolated-sentinel-check.example.com');
clearPublicUrlCache();

process.stdout.write(JSON.stringify({
  dataDir: process.env.TMB_DATA_DIR,
  userEnv: process.env.FUN_USER_CONFIG_PATH,
  publicEnv: process.env.FUN_PUBLIC_CONFIG_PATH,
  userPath: getFunUserConfigPath(),
  publicPath: getFunPublicConfigPath(),
  loadedPrefix: loadFunUserConfig().prefix,
  publicUrl: getPublicBaseUrl({}, { force: true }),
}));
`;

  const stdout = execFileSync(
    process.execPath,
    ['--input-type=module', '--import', preloadUrl, '--eval', childScript],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
      env: {
        ...process.env,
        // Herança maliciosa/acidental: os três apontam para fora do isolamento.
        TMB_DATA_DIR: path.join(sentinelDir, 'data-dir-herdado'),
        FUN_USER_CONFIG_PATH: inheritedUser,
        FUN_PUBLIC_CONFIG_PATH: inheritedPublic,
      },
    }
  );

  const child = JSON.parse(stdout.trim());

  // 1) O preload sobrescreveu tudo: nenhum caminho herdado sobreviveu.
  assert.notEqual(child.dataDir, path.join(sentinelDir, 'data-dir-herdado'));
  assert.equal(child.userEnv, path.join(child.dataDir, 'config.user.json'));
  assert.equal(child.publicEnv, path.join(child.dataDir, 'config.public.json'));
  assert.notEqual(child.userEnv, inheritedUser);
  assert.notEqual(child.publicEnv, inheritedPublic);
  assert.equal(child.userPath, child.userEnv);
  assert.equal(child.publicPath, child.publicEnv);

  // 2) As gravações do subprocesso caíram no diretório efêmero do próprio run.
  assert.equal(child.loadedPrefix, '!is');
  assert.equal(child.publicUrl, 'https://isolated-sentinel-check.example.com');
  assert.ok(fs.existsSync(child.userEnv), 'config do usuário deve existir no diretório isolado');
  assert.ok(fs.existsSync(child.publicEnv), 'config pública deve existir no diretório isolado');

  // 3) Nenhum dos sentinelas herdados foi aberto para escrita (byte a byte).
  assert.equal(fs.readFileSync(inheritedUser, 'utf8'), beforeUser, 'config.user.json herdado é intocável');
  assert.equal(
    fs.readFileSync(inheritedPublic, 'utf8'),
    beforePublic,
    'config.public.json herdado é intocável'
  );
  assert.deepEqual(
    fs.readdirSync(sentinelDir).sort(),
    ['config.public.json', 'config.user.json'],
    'nada novo pode ser escrito ao lado dos sentinelas herdados'
  );
});

// ---------------------------------------------------------------------------
// SEC-AR-05 (M8): bootstrap, LOCK e SQLite precisam cair no MESMO diretório
// efetivo. O runtime lia `config.dataDir` primeiro: com TMB_DATA_DIR apontando
// para outro lugar, o lock e o banco ficavam em pastas diferentes e dois
// processos podiam "deter" a instância enquanto escreviam o mesmo SQLite.
// Prova em subprocesso com caminhos temporários, sem conectar WhatsApp.
// ---------------------------------------------------------------------------

function makeAlignmentFixture() {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tmb-data-alignment-'));
  const envDir = path.join(workDir, 'env-dir');
  const configDir = path.join(workDir, 'config-dir');
  const configPath = path.join(workDir, 'config.user.json');
  fs.writeFileSync(configPath, JSON.stringify({ dataDir: configDir }), 'utf8');
  return { workDir, envDir, configDir, configPath };
}

function runAlignmentChild(script, fixtureEnv) {
  const stdout = execFileSync(
    process.execPath,
    ['--input-type=module', '--import', pathToFileURL(path.join(REPO_ROOT, 'tests', 'test-env-setup.js')).href, '--eval', script],
    {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 180_000,
      env: { ...process.env, ...fixtureEnv },
    }
  );
  return JSON.parse(stdout.trim());
}

function alignmentUrls() {
  return {
    startUrl: pathToFileURL(path.join(REPO_ROOT, 'fun', 'start.js')).href,
    runtimeUrl: pathToFileURL(path.join(REPO_ROOT, 'fun', 'runtime.js')).href,
    dbUrl: pathToFileURL(path.join(REPO_ROOT, 'db', 'index.js')).href,
  };
}

test('SEC-AR-05 (M8): TMB_DATA_DIR vence a config e lock+SQLite ficam no MESMO diretório', () => {
  const { envDir, configDir, configPath } = makeAlignmentFixture();
  const { startUrl, runtimeUrl, dbUrl } = alignmentUrls();

  const child = runAlignmentChild(
    `
// O preload isola o processo; aqui apontamos para os fixtures TEMPORÁRIOS antes
// de importar quem congela caminho no load (db/index.js e fun/runtime.js).
process.env.TMB_DATA_DIR = process.env.TMB_FIXTURE_DATA_DIR;
process.env.FUN_USER_CONFIG_PATH = process.env.TMB_FIXTURE_CONFIG_PATH;

const start = await import(${JSON.stringify(startUrl)});
const runtime = await import(${JSON.stringify(runtimeUrl)});
const db = await import(${JSON.stringify(dbUrl)});

const bootstrap = start.resolveBootstrapDataDir(process.env);
const paths = runtime.resolveRuntimeDataPaths({
  config: { dataDir: process.env.TMB_FIXTURE_CONFIG_DATA_DIR },
});
await db.initDb();
const info = db.getDatabaseInfo();

process.stdout.write(JSON.stringify({
  bootstrapPath: bootstrap.dataDir,
  bootstrapSource: bootstrap.source,
  runtimePath: paths.dataDir,
  runtimeSource: paths.source,
  lockPath: paths.lockPath,
  dbDataDir: db.getDbDataDir(),
  sqlitePath: info.path,
  analyticsPath: info.files.analytics.path,
}));
`,
    {
      TMB_FIXTURE_DATA_DIR: envDir,
      TMB_FIXTURE_CONFIG_PATH: configPath,
      TMB_FIXTURE_CONFIG_DATA_DIR: configDir,
    }
  );

  // Bootstrap: TMB_DATA_DIR primeiro.
  assert.equal(child.bootstrapSource, 'env');
  assert.equal(child.bootstrapPath, path.resolve(envDir));

  // Runtime (lock) usa o MESMO caminho — antes preferia a config.
  assert.equal(child.runtimeSource, 'env');
  assert.equal(child.runtimePath, path.resolve(envDir), 'runtime deve honrar TMB_DATA_DIR acima da config');
  assert.equal(child.lockPath, path.join(path.resolve(envDir), 'fun-runtime.lock'));

  // SQLite real, aberto no subprocesso.
  assert.equal(child.dbDataDir, path.resolve(envDir));
  assert.equal(child.sqlitePath, path.join(path.resolve(envDir), 'runtime.db'));
  assert.equal(child.analyticsPath, path.join(path.resolve(envDir), 'analytics.db'));

  // O invariante que estava quebrado: lock e SQLite na MESMA pasta.
  assert.equal(
    path.dirname(child.lockPath),
    path.dirname(child.sqlitePath),
    'lock e SQLite precisam viver no mesmo diretório'
  );
  // A config divergente não foi usada para nada.
  assert.equal(fs.existsSync(path.join(configDir, 'fun-runtime.lock')), false);
  assert.equal(fs.existsSync(path.join(configDir, 'runtime.db')), false);
});

test('SEC-AR-05 (M8): sem TMB_DATA_DIR a config decide, e divergência com o banco falha explícita', () => {
  const { configDir, configPath } = makeAlignmentFixture();
  const { startUrl, runtimeUrl, dbUrl } = alignmentUrls();

  const child = runAlignmentChild(
    `
process.env.FUN_USER_CONFIG_PATH = process.env.TMB_FIXTURE_CONFIG_PATH;
// Sem TMB_DATA_DIR: quem decide é a config. O banco, importado depois, congela
// o default do repositório — o runtime precisa DETECTAR isso e falhar claro em
// vez de criar um lock num diretório e escrever SQLite em outro.
delete process.env.TMB_DATA_DIR;

const start = await import(${JSON.stringify(startUrl)});
const runtime = await import(${JSON.stringify(runtimeUrl)});
const db = await import(${JSON.stringify(dbUrl)});

const bootstrap = start.resolveBootstrapDataDir(process.env);
const paths = runtime.resolveRuntimeDataPaths({
  config: { dataDir: process.env.TMB_FIXTURE_CONFIG_DATA_DIR },
});

let alignedError = null;
try {
  runtime.assertRuntimeDataDirAligned({ dataDir: paths.dataDir });
} catch (err) {
  alignedError = String(err?.message || err);
}

process.stdout.write(JSON.stringify({
  bootstrapPath: bootstrap.dataDir,
  bootstrapSource: bootstrap.source,
  runtimePath: paths.dataDir,
  runtimeSource: paths.source,
  lockPath: paths.lockPath,
  dbDataDir: db.getDbDataDir(),
  alignedError,
}));
`,
    { TMB_FIXTURE_CONFIG_PATH: configPath, TMB_FIXTURE_CONFIG_DATA_DIR: configDir }
  );

  // Precedência preservada: sem env, vale o dataDir da config.
  assert.equal(child.bootstrapSource, 'config');
  assert.equal(child.bootstrapPath, path.resolve(configDir));
  assert.equal(child.runtimeSource, 'config');
  assert.equal(child.runtimePath, path.resolve(configDir));
  assert.equal(child.lockPath, path.join(path.resolve(configDir), 'fun-runtime.lock'));

  // O banco congelou outro diretório: a divergência é detectada, não ignorada.
  assert.notEqual(path.resolve(child.dbDataDir), path.resolve(configDir));
  assert.ok(child.alignedError, 'divergência entre lock e banco precisa falhar explicitamente');
  assert.match(child.alignedError, /Diretório de dados divergente/);
  assert.ok(
    child.alignedError.includes(path.resolve(configDir)),
    'o erro precisa nomear o diretório do runtime'
  );
  assert.ok(
    child.alignedError.includes(path.resolve(child.dbDataDir)),
    'o erro precisa nomear o diretório do banco'
  );
  assert.match(child.alignedError, /TMB_DATA_DIR=/);
  // Nada foi criado no diretório da config antes da checagem.
  assert.equal(fs.existsSync(child.lockPath), false);
});
