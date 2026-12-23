import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { normalizeFunConfig } from '../fun/config.js';
import {
  getConsoleConfigView,
  patchFunUserConfigAtomic,
  SECRET_ENV_ALLOWLIST,
  writeEnvSecretAtomic,
} from '../fun/configStore.js';
import { listProviders } from '../fun/llm/providers.js';
import { getFunPreset, listFunPresets } from '../fun/presets.js';
import { createDemoStore } from './demoStore.mjs';
import {
  buildFallbackSanitizedReport,
  sanitizeAuditEntryForExport,
  scrubSensitiveText,
} from './sanitize.mjs';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const NODE_BIN = process.env.FUN_NODE_BIN || 'node';
const IS_DEMO = process.argv.includes('--demo') || process.env.FUN_DEMO === '1';

const KNOWN_CONFIG_KEYS = new Set([
  ...Object.keys(normalizeFunConfig({ preset: 'custom' })),
  'disabledCommands',
  'dataDir',
]);
for (const secretField of ['zenApiKey', 'geminiApiKey', 'imageGenApiKey', 'meteredApiKey', 'youtubeApiKey', 'tenorApiKey', 'jobTokenSecret', 'dashboardApiKey']) {
  KNOWN_CONFIG_KEYS.delete(secretField);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

let mainWindow = null;
let supervisorMod = null;
let supervisor = null;
let supervisorError = null;
let lastLocalDiagnostics = null;
let lastLlmDiagnostics = null;
let allowClose = false;
let closePromptOpen = false;
let closingInProgress = false;
let closingCompleted = false;
let closingPromise = null;
let quittingAfterStop = false;

const demoStore = IS_DEMO ? createDemoStore() : null;

const SUPERVISOR_EVENTS = [
  'state',
  'phase',
  'wa',
  'qr-updated',
  'qr-cleared',
  'snapshot',
  'audit',
  'error',
];

function sendToRenderer(channel, payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const wc = mainWindow.webContents;
  if (!wc || wc.isDestroyed()) return;
  wc.send(channel, payload);
}

async function initSupervisor() {
  const supervisorPath = path.join(PROJECT_ROOT, 'fun', 'console', 'supervisor.js');
  if (!fs.existsSync(supervisorPath)) {
    supervisorError = 'Módulo fun/console/supervisor.js não encontrado no projeto.';
    return;
  }

  try {
    supervisorMod = await import(pathToFileURL(supervisorPath).href);
    if (typeof supervisorMod.createBotSupervisor !== 'function') {
      supervisorError = 'fun/console/supervisor.js não exporta createBotSupervisor.';
      return;
    }

    supervisor = supervisorMod.createBotSupervisor({
      projectRoot: PROJECT_ROOT,
      nodeBin: NODE_BIN,
      env: process.env,
      demo: IS_DEMO,
      stopGraceMs: 6000,
    });

    for (const evt of SUPERVISOR_EVENTS) {
      supervisor.on(evt, (payload) => {
        sendToRenderer('supervisor:event', { type: evt, payload });
      });
    }
    supervisorError = null;
  } catch (err) {
    supervisorError = err?.message || String(err);
  }
}

function sanitizeTextWithSupervisor(text) {
  let out = String(text ?? '');
  if (supervisorMod && typeof supervisorMod.sanitizeExportText === 'function') {
    try {
      out = supervisorMod.sanitizeExportText(out);
    } catch {
      // mantém fallback local abaixo
    }
  }
  return scrubSensitiveText(out);
}

function getEffectiveState() {
  if (!supervisor) {
    return {
      processState: 'stopped',
      waState: 'offline',
      phase: 'idle',
      pid: null,
      bootId: null,
      startedAt: null,
      lastUpdatedAt: Date.now(),
      exitCode: null,
      exitOutcome: null,
      error: supervisorError ? { message: supervisorError } : null,
      hasSavedAuth: false,
      qrAvailable: false,
      qrMeta: null,
      dashboard: { enabled: false, started: false, url: null },
      snapshot: null,
      reconnect: null,
      demo: IS_DEMO,
      auditCount: 0,
      auditGap: 0,
    };
  }
  return supervisor.getState();
}

function parseJsonFromStdout(stdout) {
  const raw = String(stdout || '').trim();
  if (!raw) throw new Error('Saída vazia do executor de diagnóstico.');
  try {
    return JSON.parse(raw);
  } catch {
    const firstBrace = raw.indexOf('{');
    const lastBrace = raw.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(raw.slice(firstBrace, lastBrace + 1));
    }
    throw new Error('Saída inválida (não JSON) do executor de diagnóstico.');
  }
}

async function runDiagnosticsViaNode(modeFlag) {
  const runnerPath = path.join(PROJECT_ROOT, 'fun', 'console', 'diagnosticsRunner.js');
  if (!fs.existsSync(runnerPath)) {
    return {
      ok: false,
      error: 'Módulo fun/console/diagnosticsRunner.js não encontrado no projeto.',
    };
  }

  try {
    const { stdout } = await execFileAsync(NODE_BIN, [runnerPath, modeFlag], {
      cwd: PROJECT_ROOT,
      timeout: modeFlag === '--llm' ? 35_000 : 20_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      env: { ...process.env },
    });
    const parsed = parseJsonFromStdout(stdout);
    return parsed;
  } catch (err) {
    const stdout = err?.stdout ? String(err.stdout).trim() : '';
    if (stdout) {
      try {
        return parseJsonFromStdout(stdout);
      } catch {
        // segue para erro padronizado
      }
    }
    return {
      ok: false,
      status: 'fail',
      summary: scrubSensitiveText(err?.message || 'Falha ao executar diagnóstico via Node do sistema.'),
    };
  }
}

function buildPresetPatch({ presetId, prefix, dashboardEnabled, aiMode, zenBaseUrl, zenModel, zenSendSamplingParams }) {
  const preset = getFunPreset(presetId);

  let zenEnabled;
  if (preset.id === 'offline_essential') {
    zenEnabled = false;
  } else if (preset.id === 'full_ai_living_member') {
    zenEnabled = true;
  } else if (aiMode === 'economic') {
    zenEnabled = false;
  } else if (aiMode === 'local' || aiMode === 'cloud') {
    zenEnabled = true;
  } else {
    zenEnabled = preset.defaultAiMode === 'ai';
  }

  const aiModules = zenEnabled
    ? {
        imageGenEnabled: true,
        ollamaEnabled: false,
        selfHealEnabled: true,
        personaSocialHintsEnabled: false,
        personaChemistryEnabled: true,
        groupEventsEnabled: true,
      }
    : {
        imageGenEnabled: false,
        ollamaEnabled: false,
        selfHealEnabled: false,
        personaSocialHintsEnabled: false,
        personaChemistryEnabled: false,
        groupEventsEnabled: false,
      };

  const merged = {
    prefix: String(prefix || '/').trim() || '/',
    dashboardEnabled: Boolean(dashboardEnabled),
    zenEnabled,
    ...aiModules,
    ...preset.configOverrides,
    preset: preset.id,
  };

  if (zenEnabled) {
    if (zenBaseUrl && String(zenBaseUrl).trim()) {
      merged.zenBaseUrl = String(zenBaseUrl).trim();
    }
    if (zenModel && String(zenModel).trim()) {
      merged.zenModel = String(zenModel).trim();
    }
    if (typeof zenSendSamplingParams === 'boolean') {
      merged.zenSendSamplingParams = zenSendSamplingParams;
    }
  }

  const safePatch = {};
  for (const [k, v] of Object.entries(merged)) {
    if (KNOWN_CONFIG_KEYS.has(k)) {
      safePatch[k] = v;
    }
  }
  return safePatch;
}

async function attemptStopWithTimeout(timeoutMs = 15000) {
  let safetyTimer = null;
  let pollTimer = null;
  let offState = null;

  try {
    const stopFlow = (async () => {
      let res = await supervisor.stop({ reason: 'app-close', graceMs: 5000 });
      if (res?.code !== 'TRANSITION_IN_PROGRESS') {
        return { timedOut: false, result: res };
      }

      res = await new Promise((resolve) => {
        let doneFlag = false;
        let inspectInFlight = false;
        const finish = (finalResult) => {
          if (doneFlag) return;
          doneFlag = true;
          resolve(finalResult);
        };
        const inspect = async (st) => {
          if (doneFlag || inspectInFlight) return;
          inspectInFlight = true;
          try {
            const cur = st || getEffectiveState();
            if (!cur) return finish({ ok: true, outcome: 'already-stopped' });
            if (cur.processState === 'running' || cur.processState === 'stop-unconfirmed') {
              const retry = await supervisor.stop({ reason: 'app-close', graceMs: 5000 });
              if (retry?.code !== 'TRANSITION_IN_PROGRESS') finish(retry);
              return;
            }
            if (!['starting', 'stopping'].includes(cur.processState)) {
              finish({
                ok: cur.processState === 'stopped',
                outcome: cur.exitOutcome || cur.processState,
                pid: cur.pid ?? null,
              });
            }
          } finally {
            inspectInFlight = false;
          }
        };
        if (typeof supervisor.on === 'function') {
          offState = supervisor.on('state', (st) => { void inspect(st); });
        }
        pollTimer = setInterval(() => { void inspect(); }, 150);
        void inspect();
      });

      return { timedOut: false, result: res };
    })();

    const timeoutPromise = new Promise((resolve) => {
      safetyTimer = setTimeout(() => {
        resolve({ timedOut: true, result: null });
      }, timeoutMs);
    });

    return await Promise.race([stopFlow, timeoutPromise]);
  } finally {
    if (safetyTimer) clearTimeout(safetyTimer);
    if (pollTimer) clearInterval(pollTimer);
    if (typeof offState === 'function') offState();
  }
}

async function safeStopAndClose() {
  if (closingPromise) return closingPromise;
  closingInProgress = true;

  const currentPromise = (async () => {
    try {
      if (!supervisor) {
        closingCompleted = true;
        allowClose = true;
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.close();
        }
        return { closed: true, outcome: 'no-supervisor' };
      }

      let lastKnownPid = getEffectiveState()?.pid ?? null;

      while (true) {
        const preState = getEffectiveState();
        if (preState?.pid) lastKnownPid = preState.pid;

        let attempt;
        try {
          attempt = await attemptStopWithTimeout(15000);
        } catch (err) {
          attempt = {
            timedOut: false,
            error: err,
            result: { ok: false, outcome: 'unconfirmed-exit', pid: lastKnownPid },
          };
        }

        const postState = getEffectiveState();
        const effectivePid = attempt?.result?.pid ?? postState?.pid ?? lastKnownPid ?? null;
        const isUnconfirmed =
          Boolean(attempt?.timedOut) ||
          Boolean(attempt?.error) ||
          attempt?.result?.outcome === 'unconfirmed-exit' ||
          postState?.processState === 'stop-unconfirmed';

        if (!isUnconfirmed) {
          closingCompleted = true;
          allowClose = true;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
          return {
            closed: true,
            outcome: attempt?.result?.outcome || postState?.exitOutcome || 'stopped',
            pid: effectivePid,
          };
        }

        const pidLabel = effectivePid ? `PID ${effectivePid}` : 'PID desconhecido';
        const reasonDetail = attempt?.timedOut
          ? 'O tempo limite de espera expirou antes da confirmação de saída do processo.'
          : 'Não foi possível confirmar se o processo filho encerrou completamente.';
        const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;

        const { response } = await dialog.showMessageBox(parentWin, {
          type: 'warning',
          buttons: [
            'Tentar encerrar novamente',
            'Fechar janela mesmo assim',
            'Cancelar',
          ],
          defaultId: 0,
          cancelId: 2,
          noLink: true,
          title: 'Parada do bot não confirmada',
          message: `Não foi possível confirmar o encerramento do Fun Bot (${pidLabel}).`,
          detail: `${reasonDetail}\n\nSe fechar agora sem confirmação, o processo em segundo plano pode continuar ativo. O que deseja fazer?`,
        });

        if (response === 0) {
          continue;
        }

        if (response === 1) {
          closingCompleted = true;
          allowClose = true;
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.close();
          }
          return {
            closed: true,
            outcome: 'unconfirmed-exit-forced-close',
            pid: effectivePid,
          };
        }

        closingCompleted = false;
        allowClose = false;
        return {
          closed: false,
          cancelled: true,
          outcome: 'unconfirmed-exit',
          pid: effectivePid,
        };
      }
    } finally {
      if (closingPromise === currentPromise) {
        closingPromise = null;
      }
      closingInProgress = false;
    }
  })();

  closingPromise = currentPromise;
  return currentPromise;
}

function registerIpcHandlers() {
  ipcMain.handle('app:get-boot-info', () => ({
    isDemo: IS_DEMO,
    platform: process.platform,
    arch: process.arch,
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    nodeBin: NODE_BIN,
    projectRoot: PROJECT_ROOT,
    supervisorAvailable: Boolean(supervisor),
    supervisorError,
  }));

  ipcMain.handle('app:confirm-close-response', async (_event, payload = {}) => {
    closePromptOpen = false;
    if (payload?.confirm === true) {
      const res = await safeStopAndClose();
      return {
        ok: true,
        closing: Boolean(res?.closed),
        cancelled: Boolean(res?.cancelled),
        outcome: res?.outcome || null,
        pid: res?.pid ?? null,
      };
    }
    return { ok: true, closing: false };
  });

  ipcMain.handle('supervisor:get-state', () => getEffectiveState());

  ipcMain.handle('supervisor:get-qr', () => {
    if (!supervisor) return { available: false, reason: 'supervisor-unavailable' };
    return supervisor.getQr();
  });

  ipcMain.handle('supervisor:get-audit', (_event, opts = {}) => {
    if (!supervisor) return { entries: [], totalDropped: 0 };
    const limit = Math.max(1, Math.min(2000, Number(opts?.limit) || 300));
    const raw = supervisor.getAuditEntries({ limit });
    const entries = Array.isArray(raw) ? raw : (Array.isArray(raw?.entries) ? raw.entries : []);
    const state = getEffectiveState();
    return {
      entries,
      totalDropped: Number(raw?.totalDropped ?? state?.auditGap ?? 0),
    };
  });

  ipcMain.handle('supervisor:start', async () => {
    if (!supervisor) return { ok: false, reason: 'supervisor-unavailable', message: supervisorError };
    return supervisor.start();
  });

  ipcMain.handle('supervisor:stop', async (_event, opts = {}) => {
    if (!supervisor) return { ok: false, reason: 'supervisor-unavailable' };
    return supervisor.stop({ reason: String(opts?.reason || 'user-stop') });
  });

  ipcMain.handle('supervisor:reconnect', async () => {
    if (!supervisor) return { ok: false, reason: 'supervisor-unavailable' };
    return supervisor.reconnect();
  });

  ipcMain.handle('supervisor:list-groups', async () => {
    if (!supervisor) return { ok: false, reason: 'supervisor-unavailable', groups: [] };
    return supervisor.listGroups();
  });

  ipcMain.handle('supervisor:trigger-demo', async (_event, payload = {}) => {
    if (!IS_DEMO || !supervisor) {
      return { ok: false, reason: 'not-in-demo-mode' };
    }
    if (typeof supervisor.triggerDemoScenario !== 'function') {
      return { ok: false, reason: 'demo-trigger-unavailable' };
    }
    return supervisor.triggerDemoScenario(String(payload?.scenario || ''));
  });

  ipcMain.handle('config:get', async () => {
    try {
      if (IS_DEMO) {
        const state = getEffectiveState();
        return demoStore.getConfigView({
          hasSavedAuth: Boolean(state?.hasSavedAuth || state?.waState === 'online'),
        });
      }
      return await getConsoleConfigView({ env: process.env });
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(err?.message || 'Falha ao carregar configuração.'),
      };
    }
  });

  ipcMain.handle('config:patch', async (_event, payload = {}) => {
    try {
      const rawPatch = payload?.patch && typeof payload.patch === 'object' ? payload.patch : {};
      const sanitizedPatch = {};
      for (const [k, v] of Object.entries(rawPatch)) {
        if (KNOWN_CONFIG_KEYS.has(k)) {
          sanitizedPatch[k] = v;
        }
      }

      if (IS_DEMO) {
        const res = demoStore.patchConfig({
          patch: sanitizedPatch,
          expectedRevision: payload?.expectedRevision,
          confirmEmptyWhitelist: Boolean(payload?.confirmEmptyWhitelist),
        });
        if (res.ok && supervisor && typeof supervisor.reloadConfig === 'function' && res.restartRequiredFields?.length === 0) {
          try {
            await supervisor.reloadConfig(res.revision);
          } catch {
            // ignore
          }
        }
        return res;
      }

      const res = patchFunUserConfigAtomic({
        patch: sanitizedPatch,
        expectedRevision: payload?.expectedRevision,
        allowAllKnown: true,
        confirmEmptyWhitelist: Boolean(payload?.confirmEmptyWhitelist),
      });

      if (res.ok && supervisor && typeof supervisor.reloadConfig === 'function' && res.restartRequiredFields?.length === 0) {
        try {
          await supervisor.reloadConfig(res.revision);
        } catch {
          // ignore reload error when stopped
        }
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(err?.message || 'Falha ao salvar alterações.'),
      };
    }
  });

  ipcMain.handle('config:apply-preset', async (_event, payload = {}) => {
    try {
      if (IS_DEMO) {
        return demoStore.applyPreset(payload);
      }

      const patch = buildPresetPatch(payload || {});
      const res = patchFunUserConfigAtomic({
        patch,
        expectedRevision: payload?.expectedRevision,
        allowAllKnown: true,
      });

      if (res.ok && supervisor && typeof supervisor.reloadConfig === 'function' && res.restartRequiredFields?.length === 0) {
        try {
          await supervisor.reloadConfig(res.revision);
        } catch {
          // ignore
        }
      }
      return res;
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(err?.message || 'Falha ao salvar alterações.'),
      };
    }
  });

  ipcMain.handle('secrets:save', async (_event, payload = {}) => {
    const key = String(payload?.key || '').trim();
    const clear = Boolean(payload?.clear);
    const value = typeof payload?.value === 'string' ? payload.value : undefined;

    try {
      if (!SECRET_ENV_ALLOWLIST.includes(key)) {
        return { ok: false, reason: 'SECRET_KEY_NOT_ALLOWED', key };
      }

      if (IS_DEMO) {
        return demoStore.saveSecret({ key, value, clear });
      }

      const envForWrite = clear
        ? (() => {
            const copy = { ...process.env };
            delete copy[key];
            return copy;
          })()
        : process.env;

      const res = writeEnvSecretAtomic({
        envPath: process.env.FUN_ENV_PATH || undefined,
        env: envForWrite,
        key,
        value,
        clear,
      });
      if (res?.ok) {
        if (clear) {
          delete process.env[key];
          supervisor?.syncSecretEnv?.(key, { clear: true });
        } else {
          const trimmedValue = String(value).trim();
          process.env[key] = trimmedValue;
          supervisor?.syncSecretEnv?.(key, { value: trimmedValue });
        }
      }
      if (!res?.ok) {
        return {
          ok: false,
          reason: res?.reason || 'SECRET_SAVE_FAILED',
          key: res?.key || key,
          ...(res?.message ? { message: scrubSensitiveText(res.message) } : {}),
        };
      }
      const ipcResponse = {
        ok: true,
        key: res.key || key,
        configured: Boolean(res.configured),
      };
      if (Array.isArray(res.stillActiveSources) && res.stillActiveSources.length > 0) {
        ipcResponse.stillActiveSources = res.stillActiveSources.map((src) => scrubSensitiveText(String(src)));
      }
      if (res.warning) {
        ipcResponse.warning = scrubSensitiveText(String(res.warning));
      }
      return ipcResponse;
    } catch (err) {
      let msg = String(err?.message || 'Falha ao salvar alterações.');
      if (value && value.trim()) {
        msg = msg.split(value.trim()).join('[REDACTED]');
      }
      return {
        ok: false,
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(msg),
      };
    }
  });

  ipcMain.handle('presets:list', () => ({
    presets: listFunPresets().map((p) => ({
      id: p.id,
      name: p.name,
      shortName: p.shortName,
      badge: p.badge,
      description: p.description,
      highlights: [...p.highlights],
      requiresAi: p.requiresAi,
      defaultAiMode: p.defaultAiMode,
    })),
    providers: listProviders().map((prov) => ({
      id: prov.id,
      name: prov.name,
      description: prov.description,
      defaultBaseUrl: prov.defaultBaseUrl,
      envKey: prov.envKey,
      requiresApiKey: prov.requiresApiKey,
      defaultModel: prov.defaultModel,
      curatedModels: prov.curatedModels,
      sendSamplingParams: prov.sendSamplingParams,
    })),
    secretKeys: [...SECRET_ENV_ALLOWLIST],
  }));

  ipcMain.handle('diagnostics:run-local', async () => {
    try {
      if (IS_DEMO) {
        const state = getEffectiveState();
        lastLocalDiagnostics = demoStore.runLocalDiagnostics({
          hasSavedAuth: Boolean(state?.hasSavedAuth || state?.waState === 'online'),
        });
        return lastLocalDiagnostics;
      }
      lastLocalDiagnostics = await runDiagnosticsViaNode('--local');
      return lastLocalDiagnostics;
    } catch (err) {
      return {
        ok: false,
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(err?.message || 'Falha ao executar diagnóstico local.'),
      };
    }
  });

  ipcMain.handle('diagnostics:run-llm', async () => {
    try {
      if (IS_DEMO) {
        lastLlmDiagnostics = demoStore.runLlmDiagnostics();
        return lastLlmDiagnostics;
      }
      lastLlmDiagnostics = await runDiagnosticsViaNode('--llm');
      return lastLlmDiagnostics;
    } catch (err) {
      return {
        ok: false,
        status: 'fail',
        code: err?.code || 'IO_ERROR',
        reason: err?.code || 'IO_ERROR',
        message: scrubSensitiveText(err?.message || 'Falha ao testar conexão com IA.'),
      };
    }
  });

  ipcMain.handle('dashboard:open', async () => {
    const state = getEffectiveState();
    if (!state?.dashboard?.started || typeof state?.dashboard?.url !== 'string') {
      return { ok: false, reason: 'dashboard-not-started' };
    }

    let parsed;
    try {
      parsed = new URL(state.dashboard.url);
    } catch {
      return { ok: false, reason: 'invalid-dashboard-url' };
    }

    if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
      return { ok: false, reason: 'disallowed-dashboard-origin' };
    }

    await shell.openExternal(parsed.toString());
    return { ok: true, url: parsed.toString() };
  });

  ipcMain.handle('clipboard:copy-sanitized', (_event, payload = {}) => {
    const kind = String(payload?.kind || 'report');
    const state = getEffectiveState();
    const auditResult = supervisor ? supervisor.getAuditEntries({ limit: 300 }) : [];
    const entries = Array.isArray(auditResult)
      ? auditResult
      : (Array.isArray(auditResult?.entries) ? auditResult.entries : []);

    let textToCopy = '';
    let copiedCount;
    if (kind === 'audit') {
      const selectedEntries = Array.isArray(payload?.entries) ? payload.entries : entries;
      const lines = selectedEntries.map((entry) => sanitizeAuditEntryForExport(entry)).filter(Boolean);
      copiedCount = lines.length;
      const header = `=== Central Fun — Eventos Sanitizados (${lines.length}) ===`;
      textToCopy = `${header}\n${lines.join('\n')}`;
    } else if (kind === 'text') {
      textToCopy = String(payload?.text || '');
    } else {
      const diagnostics = {
        local: lastLocalDiagnostics,
        llm: lastLlmDiagnostics,
      };
      if (supervisorMod && typeof supervisorMod.buildSanitizedReport === 'function') {
        try {
          textToCopy = supervisorMod.buildSanitizedReport({ state, entries, diagnostics });
        } catch {
          textToCopy = buildFallbackSanitizedReport({ state, entries, diagnostics });
        }
      } else {
        textToCopy = buildFallbackSanitizedReport({ state, entries, diagnostics });
      }
    }

    const finalSanitized = sanitizeTextWithSupervisor(textToCopy);
    clipboard.writeText(finalSanitized);
    return { ok: true, length: finalSanitized.length, copiedCount };
  });
}

function createMainWindow() {
  Menu.setApplicationMenu(null);

  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#0d1117',
    title: IS_DEMO ? 'Central Fun — Modo Demonstração' : 'Central Fun',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#0d1117',
      symbolColor: '#e6edf3',
      height: 44,
    },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.show();
    }
  });

  // Bloqueio estrito de navegação externa e popups
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    const allowedPrefix = pathToFileURL(path.join(__dirname, 'renderer', 'index.html')).href;
    if (!targetUrl.startsWith(allowedPrefix)) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.on('close', async (event) => {
    if (allowClose) return;
    const state = getEffectiveState();
    if (state && ['starting', 'running', 'stopping', 'stop-unconfirmed'].includes(state.processState)) {
      event.preventDefault();
      if (closePromptOpen || closingInProgress) return;
      closePromptOpen = true;

      if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed() && !mainWindow.webContents.isCrashed()) {
        sendToRenderer('app:confirm-close-request', {
          processState: state.processState,
          waState: state.waState,
          pid: state.pid ?? null,
        });
      } else {
        const isUnconfirmed = state.processState === 'stop-unconfirmed';
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'warning',
          buttons: [
            isUnconfirmed ? 'Tentar encerrar e fechar' : 'Parar o bot com segurança e fechar',
            'Cancelar',
          ],
          defaultId: 0,
          cancelId: 1,
          title: isUnconfirmed ? 'Parada não confirmada' : 'Bot em execução',
          message: isUnconfirmed
            ? `O encerramento do Fun Bot${state.pid ? ` (PID ${state.pid})` : ''} ainda não foi confirmado. Deseja tentar encerrar antes de fechar?`
            : 'O Fun Bot ainda está em execução. Deseja encerrá-lo com segurança antes de fechar?',
        });
        closePromptOpen = false;
        if (response === 0) {
          await safeStopAndClose();
        }
      }
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });

  await initSupervisor();
  registerIpcHandlers();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on('before-quit', (event) => {
  if (quittingAfterStop) {
    event.preventDefault();
    return;
  }

  const state = getEffectiveState();
  const isBotActive = Boolean(
    state && ['starting', 'running', 'stopping', 'stop-unconfirmed'].includes(state.processState)
  );

  if (closingInProgress || (!closingCompleted && isBotActive) || supervisor) {
    event.preventDefault();
    quittingAfterStop = true;

    (async () => {
      let closeResult = null;
      if (closingInProgress && closingPromise) {
        closeResult = await closingPromise.catch(() => null);
      } else if (!closingCompleted && isBotActive) {
        closeResult = await safeStopAndClose().catch(() => null);
      }

      if (closeResult?.cancelled) {
        quittingAfterStop = false;
        return;
      }

      try {
        await supervisor?.dispose?.();
      } catch {
        // ignore dispose errors on exit
      }
      app.exit(0);
    })();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
