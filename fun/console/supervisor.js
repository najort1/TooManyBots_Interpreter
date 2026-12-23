import { execFile, fork } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { isPidAlive } from '../../runtime/instanceLock.js';
import {
  createSupervisorCommand,
  normalizeAuditEntry,
  sanitizeAuditEntry,
  sanitizeText,
  serializeSnapshot,
  validateChildMessage,
} from '../runtimeControl.js';
import { resolveEffectiveDataDir } from '../config.js';
import { hasSavedWhatsAppAuth, readRawFunConfigStrict, SECRET_ENV_ALLOWLIST } from '../configStore.js';
import { createIllustrativeDemoQrMatrix, encodeQrMatrix } from './qrMatrix.js';

const SECRET_ENV_ALLOWLIST_SET = new Set(SECRET_ENV_ALLOWLIST);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PROJECT_ROOT = path.resolve(__dirname, '..', '..');

export const VALID_PROCESS_STATES = Object.freeze([
  'stopped',
  'starting',
  'running',
  'stopping',
  'crashed',
  'force-stopped',
  'stop-unconfirmed',
  'blocked-lock',
]);

export const VALID_WA_STATES = Object.freeze([
  'idle',
  'connecting',
  'qr-required',
  'auth-loaded-waiting-open',
  'online',
  'reconnecting',
  'logged-out',
  'offline',
]);

const WA_STATE_SET = new Set(VALID_WA_STATES);
const SUPERVISOR_EVENTS = new Set([
  'state',
  'phase',
  'wa',
  'qr-updated',
  'qr-cleared',
  'snapshot',
  'audit',
  'error',
]);

const BAILEYS_7_QR_URI_RE = /https?:\/\/wa\.me\/settings\/linked_devices#[^\s"'<>]+/gi;
const BAILEYS_QR_INLINE_RE = /\b\d+@[A-Za-z0-9+/=_-]{8,}(?:,[A-Za-z0-9+/=_-]{4,})+(?![A-Za-z0-9+/=_-])/g;
const BAILEYS_REF_SEGMENTS_RE = /\b[A-Za-z0-9+/=_-]{16,}(?:,[A-Za-z0-9+/=_-]{12,}){2,}(?![A-Za-z0-9+/=_-])/g;
const BAILEYS_PAIR_TWO_SEGMENTS_RE = /\b[A-Za-z0-9+/=_-]{20,},[A-Za-z0-9+/=_-]{20,}(?![A-Za-z0-9+/=_-])/g;
const QR_BINARY_MATRIX_RE = /\b[01]{100,}\b/g;
const QR_JSON_FIELD_RE = /"(?:qr|qrRaw|qrString|modules)"\s*:\s*"[^"]*"/gi;
const CONVERSATION_JSON_FIELD_RE = /"(?:messageText|rawMessage|quotedText|conversation|chatHistory|transcript|prompt|completion|replyText|caption|body|creds|authState|privateKey|password|cookie)"\s*:\s*(?:"(?:[^"\\]|\\.)*"|\{[^}]*\}|\[[^\]]*\])/gi;
const WIN_USER_HOME_WITH_SEP_RE = /[A-Za-z]:\\+Users\\+[^\\/"'\r\n]+(?=\\)/gi;
const POSIX_SLASH_WIN_USER_HOME_WITH_SEP_RE = /[A-Za-z]:\/+Users\/+[^\\/"'\r\n]+(?=\/)/gi;
const POSIX_USER_HOME_WITH_SEP_RE = /\/(?:Users|home)\/[^\/"'\r\n]+(?=\/)/g;
const WIN_USER_HOME_RE = /[A-Za-z]:\\+Users\\+[^\\/"'\r\n,;()[\]{}]+/gi;
const POSIX_SLASH_WIN_USER_HOME_RE = /[A-Za-z]:\/+Users\/+[^\\/"'\r\n,;()[\]{}]+/gi;
const POSIX_USER_HOME_RE = /\/(?:Users|home)\/[^\/"'\r\n,;()[\]{}]+/g;
const EXTRA_API_KEY_RE = /\b(?:sk-or-[A-Za-z0-9_-]{8,}|sk-proj-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{16,}|xox[baprs]-[A-Za-z0-9-]{8,}|AKIA[0-9A-Z]{16})\b/g;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function redactExactOsHomeDir(text) {
  let home = '';
  try {
    home = String(os.homedir() || '').trim();
  } catch {
    home = '';
  }
  if (!home || home === '/' || home === '\\') return text;

  const variants = [...new Set([
    home,
    home.replace(/\\/g, '\\\\'),
    home.replace(/\\/g, '/'),
  ])].filter((v) => v && v.length > 1).sort((a, b) => b.length - a.length);

  let out = text;
  const flags = process.platform === 'win32' ? 'gi' : 'g';
  for (const variant of variants) {
    out = out.replace(new RegExp(escapeRegExp(variant), flags), '<USER_HOME>');
  }
  return out;
}

const DEMO_GROUPS = Object.freeze([
  { jid: '120363000000000001@g.us', name: '[Demo] Taverna dos Dados', memberCount: 42 },
  { jid: '120363000000000002@g.us', name: '[Demo] Arena Caos & Apostas', memberCount: 28 },
  { jid: '120363000000000003@g.us', name: '[Demo] Clube Notícias & Memes', memberCount: 19 },
]);

/**
 * Sanitiza texto livre para exportação/cópia na interface desktop.
 * Remove payloads de QR, matrizes binárias, chaves/tokens/Bearer/JWT,
 * JIDs, telefones, caminhos de perfil de usuário (`C:\Users\<nome>`) e
 * campos de conteúdo conversacional.
 *
 * @param {unknown} input
 * @returns {string}
 */
export function sanitizeExportText(input) {
  if (input == null) return '';
  let text = typeof input === 'string' ? input : JSON.stringify(input, null, 2);
  if (!text) return '';

  text = text.replace(QR_JSON_FIELD_RE, '"qrField":"[QR_REDACTED]"');
  text = text.replace(CONVERSATION_JSON_FIELD_RE, '"conversationField":"[REDACTED_CONTENT]"');
  text = text.replace(BAILEYS_7_QR_URI_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_QR_INLINE_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_REF_SEGMENTS_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_PAIR_TWO_SEGMENTS_RE, '[QR_REDACTED]');
  text = text.replace(QR_BINARY_MATRIX_RE, '[REDACTED_QR_MATRIX]');
  text = text.replace(EXTRA_API_KEY_RE, '[REDACTED_KEY]');
  text = redactExactOsHomeDir(text);
  text = text.replace(WIN_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(POSIX_SLASH_WIN_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(POSIX_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(WIN_USER_HOME_RE, '<USER_HOME>');
  text = text.replace(POSIX_SLASH_WIN_USER_HOME_RE, '<USER_HOME>');
  text = text.replace(POSIX_USER_HOME_RE, '<USER_HOME>');
  text = sanitizeText(text, { maxLength: 0 });
  return text;
}

function sanitizeExportObject(value, depth = 0, seen = new Set()) {
  if (value == null) return null;
  if (typeof value === 'boolean' || typeof value === 'number') {
    return typeof value === 'number' && !Number.isFinite(value) ? null : value;
  }
  if (typeof value === 'string') {
    return sanitizeExportText(value);
  }
  if (depth >= 6 || seen.has(value)) return null;
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return value.slice(0, 200).map((item) => sanitizeExportObject(item, depth + 1, seen));
    }

    if (typeof value === 'object') {
      const out = {};
      for (const [key, val] of Object.entries(value)) {
        if (/^(qr|qrRaw|qrString|matrix|modules|messageText|rawMessage|quotedText|conversation|chatHistory|transcript|prompt|completion|replyText|caption|body|creds|authState|privateKey|password|cookie|apiKey|zenApiKey|token|secret)$/i.test(key)) {
          out[key] = '[REDACTED]';
          continue;
        }
        out[key] = sanitizeExportObject(val, depth + 1, seen);
      }
      return out;
    }

    return sanitizeExportText(String(value));
  } finally {
    seen.delete(value);
  }
}

/**
 * Monta um relatório textual garantidamente sanitizado com estado, eventos de auditoria e diagnóstico.
 *
 * @param {{ state?: object | null, entries?: Array<object>, diagnostics?: object | null }} [params]
 * @returns {string}
 */
export function buildSanitizedReport({ state = null, entries = [], diagnostics = null } = {}) {
  const safeState = state ? sanitizeExportObject({
    processState: state.processState,
    waState: state.waState,
    phase: state.phase,
    pid: state.pid,
    bootId: state.bootId,
    startedAt: state.startedAt,
    lastUpdatedAt: state.lastUpdatedAt,
    exitCode: state.exitCode,
    exitOutcome: state.exitOutcome,
    error: state.error,
    hasSavedAuth: Boolean(state.hasSavedAuth),
    qrAvailable: Boolean(state.qrAvailable),
    dashboard: state.dashboard,
    reconnect: state.reconnect,
    demo: Boolean(state.demo),
    auditCount: Number(state.auditCount) || 0,
    auditGap: Number(state.auditGap) || 0,
  }) : null;

  const safeEntries = Array.isArray(entries)
    ? entries
        .map((e) => sanitizeAuditEntry(e))
        .filter(Boolean)
        .map((e) => sanitizeExportObject(e))
    : [];

  const safeDiagnostics = diagnostics ? sanitizeExportObject(diagnostics) : null;

  const sections = [
    '=== TooManyBots Fun — Relatório Sanitizado ===',
    `Gerado em: ${new Date().toISOString()}`,
    '',
    '--- Estado do Supervisor ---',
    JSON.stringify(safeState, null, 2),
    '',
    `--- Eventos de Atividade (${safeEntries.length}) ---`,
    JSON.stringify(safeEntries, null, 2),
  ];

  if (safeDiagnostics) {
    sections.push('', '--- Diagnóstico ---', JSON.stringify(safeDiagnostics, null, 2));
  }

  return sanitizeExportText(sections.join('\n'));
}

function resolveUserConfigPathFromEnv(envObj) {
  const override = String(envObj?.FUN_USER_CONFIG_PATH || '').trim();
  return override
    ? path.resolve(override)
    : path.join(DEFAULT_PROJECT_ROOT, 'fun', 'config.user.json');
}

function buildCleanChildEnv(baseEnv, projectRoot, secretEnvOverrides = null) {
  const merged = {
    ...process.env,
    ...(baseEnv && typeof baseEnv === 'object' ? baseEnv : {}),
  };

  delete merged.ELECTRON_RUN_AS_NODE;
  delete merged.ELECTRON_NO_ATTACH_CONSOLE;

  if (secretEnvOverrides instanceof Map) {
    for (const [key, entry] of secretEnvOverrides.entries()) {
      if (!SECRET_ENV_ALLOWLIST_SET.has(key)) continue;
      if (entry?.clear) {
        delete merged[key];
      } else if (typeof entry?.value === 'string') {
        merged[key] = entry.value;
      }
    }
  }

  merged.FUN_MANAGED = '1';
  merged.FUN_LAUNCH_MODE = 'managed';
  if (!merged.FUN_PROJECT_ROOT) {
    merged.FUN_PROJECT_ROOT = projectRoot;
  }

  // Preserva explicitamente variáveis de isolamento se presentes no caller
  for (const key of ['TMB_DATA_DIR', 'FUN_USER_CONFIG_PATH', 'FUN_PUBLIC_CONFIG_PATH', 'FUN_ENV_PATH']) {
    if (baseEnv && Object.prototype.hasOwnProperty.call(baseEnv, key)) {
      if (baseEnv[key] === undefined) {
        delete merged[key];
      } else {
        merged[key] = String(baseEnv[key]);
      }
    }
  }

  return merged;
}

function runWindowsTaskkill(pid, { timeoutMs = 3000 } = {}) {
  return new Promise((resolve) => {
    const safePid = Number(pid);
    if (!Number.isInteger(safePid) || safePid <= 0) {
      resolve({ ok: false, reason: 'invalid-pid' });
      return;
    }
    execFile(
      'taskkill',
      ['/PID', String(safePid), '/T', '/F'],
      { windowsHide: true, timeout: timeoutMs },
      (err) => {
        resolve({ ok: !err, error: err ? String(err.message || err) : null });
      }
    );
  });
}

/**
 * Cria o Supervisor do processo filho do Fun Bot.
 *
 * @param {object} [options]
 */
export function createBotSupervisor(options = {}) {
  const projectRoot = path.resolve(options.projectRoot || DEFAULT_PROJECT_ROOT);
  const demo = Boolean(options.demo);
  const childScriptPath = path.resolve(
    options.childScriptPath || path.join(projectRoot, 'fun', 'start.js')
  );
  const customEnv = options.env && typeof options.env === 'object' ? { ...options.env } : {};
  const nodeBin = options.nodeBin || customEnv.FUN_NODE_BIN || process.env.FUN_NODE_BIN || process.execPath;
  const stopGraceMs = Number.isFinite(Number(options.stopGraceMs)) && Number(options.stopGraceMs) >= 50
    ? Math.floor(Number(options.stopGraceMs))
    : 5000;
  const maxAuditEntries = Number.isFinite(Number(options.maxAuditEntries)) && Number(options.maxAuditEntries) >= 1
    ? Math.floor(Number(options.maxAuditEntries))
    : 400;
  const qrMatrixFn = typeof options.qrMatrixFn === 'function' ? options.qrMatrixFn : encodeQrMatrix;

  const listeners = new Map();
  let disposed = false;
  let bootSeq = 0;
  let bootGeneration = 0;
  let startCancelRequested = false;
  let activeStartPromise = null;
  let activeStopPromise = null;
  let qrSeq = 0;
  let requestSeq = 0;

  let pendingTransition = null; // null | 'starting' | 'stopping'
  let child = null;
  let activeStopContext = null;
  let activeQr = null;
  let lastQrClearReason = 'no-qr';
  let latestQrGeneration = null;
  let auditGap = 0;
  const auditEntries = [];
  const pendingGroupRequests = new Map();
  const activeTimers = new Set();
  const stopTimers = new Set();
  const secretEnvOverrides = new Map();

  const state = {
    processState: 'stopped',
    waState: 'idle',
    phase: 'idle',
    pid: null,
    bootId: null,
    startedAt: null,
    lastUpdatedAt: Date.now(),
    exitCode: null,
    exitOutcome: null,
    error: null,
    hasSavedAuth: false,
    qrAvailable: false,
    qrMeta: null,
    dashboard: {
      enabled: true,
      started: false,
      url: null,
    },
    snapshot: null,
    reconnect: null,
    demo,
    auditCount: 0,
    auditGap: 0,
  };

  function trackTimeout(fn, ms) {
    const timer = setTimeout(() => {
      activeTimers.delete(timer);
      fn();
    }, ms);
    timer.unref?.();
    activeTimers.add(timer);
    return timer;
  }

  function clearTrackedTimeout(timer) {
    if (!timer) return;
    clearTimeout(timer);
    activeTimers.delete(timer);
  }

  function trackStopTimeout(fn, ms) {
    const timer = setTimeout(() => {
      stopTimers.delete(timer);
      fn();
    }, ms);
    timer.unref?.();
    stopTimers.add(timer);
    return timer;
  }

  function clearStopTimeout(timer) {
    if (!timer) return;
    clearTimeout(timer);
    stopTimers.delete(timer);
  }

  function syncSecretEnv(key, { value, clear = false } = {}) {
    const normalizedKey = String(key || '').trim();
    if (!SECRET_ENV_ALLOWLIST_SET.has(normalizedKey)) {
      return { ok: false, reason: 'SECRET_KEY_NOT_ALLOWED', key: normalizedKey };
    }
    if (clear === true) {
      delete customEnv[normalizedKey];
      secretEnvOverrides.set(normalizedKey, { clear: true });
      return { ok: true, key: normalizedKey, configured: false };
    }
    if (typeof value !== 'string' || /[\r\n\0]/.test(value) || !value.trim()) {
      return { ok: false, reason: 'INVALID_SECRET_VALUE', key: normalizedKey };
    }
    const trimmed = value.trim();
    customEnv[normalizedKey] = trimmed;
    secretEnvOverrides.set(normalizedKey, { clear: false, value: trimmed });
    return { ok: true, key: normalizedKey, configured: true };
  }

  function touchState() {
    state.lastUpdatedAt = Date.now();
    state.auditCount = auditEntries.length;
    state.auditGap = auditGap;
  }

  function cloneState() {
    return {
      processState: state.processState,
      waState: state.waState,
      phase: state.phase,
      pid: state.pid,
      bootId: state.bootId,
      startedAt: state.startedAt,
      lastUpdatedAt: state.lastUpdatedAt,
      exitCode: state.exitCode,
      exitOutcome: state.exitOutcome,
      error: state.error ? { ...state.error } : null,
      hasSavedAuth: Boolean(state.hasSavedAuth),
      qrAvailable: Boolean(state.qrAvailable),
      qrMeta: state.qrMeta ? { ...state.qrMeta } : null,
      dashboard: {
        enabled: Boolean(state.dashboard.enabled),
        started: Boolean(state.dashboard.started),
        url: state.dashboard.url || null,
      },
      snapshot: state.snapshot ? structuredCloneSafe(state.snapshot) : null,
      reconnect: state.reconnect ? { ...state.reconnect } : null,
      demo: Boolean(state.demo),
      auditCount: auditEntries.length,
      auditGap,
    };
  }

  function structuredCloneSafe(obj) {
    try {
      return structuredClone(obj);
    } catch {
      return JSON.parse(JSON.stringify(obj));
    }
  }

  function emitEvent(eventName, payload) {
    if (disposed) return;
    const set = listeners.get(eventName);
    if (!set || set.size === 0) return;
    for (const fn of [...set]) {
      fn(payload);
    }
  }

  function emitState() {
    touchState();
    emitEvent('state', cloneState());
  }

  function clearQr(reason = 'close', { emit = true } = {}) {
    const hadQr = Boolean(activeQr || state.qrAvailable);
    activeQr = null;
    lastQrClearReason = String(reason || 'close');
    state.qrAvailable = false;
    state.qrMeta = null;
    if (hadQr && emit) {
      touchState();
      emitEvent('qr-cleared', { reason: lastQrClearReason, at: Date.now() });
    }
    return hadQr;
  }

  function pushAuditEntry(rawEntry) {
    const entry = normalizeAuditEntry(rawEntry);
    if (!entry) return null;

    auditEntries.push(entry);
    if (auditEntries.length > maxAuditEntries) {
      const overflow = auditEntries.length - maxAuditEntries;
      auditEntries.splice(0, overflow);
      auditGap += overflow;
    }

    touchState();
    emitEvent('audit', { ...entry });
    return entry;
  }

  function rejectAllPendingGroupRequests(reason) {
    for (const [reqId, pending] of pendingGroupRequests.entries()) {
      clearTrackedTimeout(pending.timer);
      pendingGroupRequests.delete(reqId);
      pending.resolve({ ok: false, groups: [], reason });
    }
  }

  function buildDemoSnapshot() {
    const now = Date.now();
    return serializeSnapshot({
      meta: {
        startedAt: state.startedAt || now,
        uptimeMs: state.startedAt ? Math.max(0, now - state.startedAt) : 0,
        demo: true,
      },
      connection: {
        state: state.waState,
        lastReason: state.waState === 'reconnecting' ? 'demo-disconnect' : null,
        lastStatusCode: null,
        reconnect: state.reconnect,
      },
      world: {
        enabled: true,
        tickMs: 45_000,
        lastTick: { at: now - 12_000, fired: 1, tookMs: 18, skipped: false },
        resultsByKind: { market: { ok: true, at: now - 12_000 } },
      },
      queues: {
        command: { totalQueued: 0, totalRunning: 0, totalAccepted: 12, totalRejected: 0, totalCompleted: 12, totalFailed: 0 },
        output: { queued: 0, running: 0, accepted: 8, sent: 8, coalesced: 0, failed: 0, avgWaitMs: 12, p95WaitMs: 25, acceptedPerSecond: 0.2 },
      },
      llm: {
        byTask: { flavor: { demo: 4 } },
        invent: { total: 4, templates: 1 },
        alert: null,
        lastByTask: {},
      },
      dashboard: {
        enabled: true,
        started: false,
        url: null,
      },
      groups: DEMO_GROUPS.map((g) => ({
        jid: g.jid,
        name: g.name,
        memberCount: g.memberCount,
        topCommands: [{ cmd: '/cf', count: 5 }, { cmd: '/loja', count: 3 }],
      })),
      history: auditEntries.slice(-20),
    });
  }

  function applyQrPayload(rawQr, generation, { isDemo = false } = {}) {
    if (
      state.processState === 'stopping' ||
      state.processState === 'stopped' ||
      state.processState === 'crashed' ||
      state.processState === 'force-stopped' ||
      state.processState === 'stop-unconfirmed'
    ) {
      return false;
    }

    const genNum = generation != null && Number.isFinite(Number(generation))
      ? Number(generation)
      : null;

    if (genNum !== null && latestQrGeneration !== null && genNum < latestQrGeneration) {
      return false;
    }

    let matrix;
    try {
      matrix = isDemo
        ? createIllustrativeDemoQrMatrix(rawQr)
        : qrMatrixFn(rawQr);
    } catch (err) {
      clearQr('close', { emit: true });
      const errObj = {
        code: 'QR_ENCODE_FAILED',
        message: sanitizeText(err?.message || 'Falha ao gerar matriz do QR Code', { maxLength: 240 }),
        fatal: false,
      };
      state.error = errObj;
      emitEvent('error', errObj);
      emitState();
      return false;
    }

    if (genNum !== null) {
      latestQrGeneration = genNum;
    }

    const updatedAt = Date.now();
    qrSeq += 1;
    const qrId = `qr-${state.bootId || 'boot'}-${qrSeq}`;

    activeQr = {
      qrId,
      generation: genNum,
      matrix: {
        size: Number(matrix.size),
        modules: String(matrix.modules),
      },
      updatedAt,
      demo: Boolean(isDemo),
    };
    state.qrAvailable = true;
    state.qrMeta = {
      qrId,
      generation: genNum,
      size: activeQr.matrix.size,
      updatedAt,
      demo: Boolean(isDemo),
    };
    state.waState = 'qr-required';

    touchState();
    emitEvent('wa', {
      state: state.waState,
      reason: null,
      statusCode: null,
      reconnect: state.reconnect,
    });
    emitEvent('qr-updated', getQr());
    emitState();
    return true;
  }

  async function detectSavedAuthPassive() {
    if (demo) return false;
    try {
      const effectiveEnv = { ...process.env, ...customEnv };
      const configPath = resolveUserConfigPathFromEnv(effectiveEnv);
      const strict = readRawFunConfigStrict(configPath);
      const rawCfg = strict.ok ? strict.raw : null;
      const { dataDir } = resolveEffectiveDataDir(effectiveEnv, { config: rawCfg });
      return await hasSavedWhatsAppAuth(dataDir);
    } catch {
      return false;
    }
  }

  function handleChildMessage(rawMsg) {
    const validation = validateChildMessage(rawMsg);
    if (!validation.ok) return;

    const { type, payload } = validation.value;

    switch (type) {
      case 'child:hello': {
        if (state.processState === 'starting') {
          state.processState = 'running';
        }
        if (Number.isInteger(Number(payload.pid)) && Number(payload.pid) > 0) {
          state.pid = Number(payload.pid);
        }
        emitState();
        break;
      }

      case 'child:phase': {
        state.phase = String(payload.phase || 'unknown');
        touchState();
        emitEvent('phase', {
          phase: state.phase,
          detail: payload.detail || null,
        });
        emitState();
        break;
      }

      case 'child:wa': {
        const nextWa = WA_STATE_SET.has(payload.state) ? payload.state : 'offline';
        state.waState = nextWa;
        state.reconnect = payload.reconnect ? { ...payload.reconnect } : null;

        if (nextWa === 'online' || nextWa === 'logged-out' || nextWa === 'offline') {
          const reason = nextWa === 'online' ? 'open' : (nextWa === 'logged-out' ? 'logged-out' : 'close');
          clearQr(reason, { emit: true });
        }

        if (nextWa === 'online') {
          state.hasSavedAuth = true;
        }

        touchState();
        emitEvent('wa', {
          state: state.waState,
          reason: payload.reason || null,
          statusCode: payload.statusCode ?? null,
          reconnect: state.reconnect,
        });
        emitState();
        break;
      }

      case 'child:qr': {
        applyQrPayload(payload.qr, payload.generation, { isDemo: false });
        break;
      }

      case 'child:qr-clear': {
        clearQr(payload.reason || 'close', { emit: true });
        emitState();
        break;
      }

      case 'child:snapshot': {
        const snap = serializeSnapshot(payload);
        state.snapshot = snap;
        if (snap.dashboard && typeof snap.dashboard === 'object') {
          state.dashboard = {
            enabled: Boolean(snap.dashboard.enabled),
            started: Boolean(snap.dashboard.started),
            url: snap.dashboard.url ? String(snap.dashboard.url) : null,
          };
        }
        if (snap.connection?.reconnect) {
          state.reconnect = { ...snap.connection.reconnect };
        }
        touchState();
        emitEvent('snapshot', structuredCloneSafe(snap));
        emitState();
        break;
      }

      case 'child:audit': {
        pushAuditEntry(payload);
        break;
      }

      case 'child:groups-list': {
        const reqId = payload.requestId != null ? String(payload.requestId) : null;
        let pending = reqId ? pendingGroupRequests.get(reqId) : null;
        let matchedKey = reqId;
        if (!pending && pendingGroupRequests.size > 0) {
          const firstEntry = pendingGroupRequests.entries().next().value;
          if (firstEntry) {
            matchedKey = firstEntry[0];
            pending = firstEntry[1];
          }
        }
        if (pending) {
          clearTrackedTimeout(pending.timer);
          pendingGroupRequests.delete(matchedKey);
          const groups = Array.isArray(payload.groups)
            ? payload.groups.map((g) => ({
                jid: String(g?.jid || ''),
                name: g?.name != null ? sanitizeText(String(g.name), { maxLength: 120 }) : null,
                memberCount: Number.isFinite(Number(g?.memberCount)) && g?.memberCount !== null
                  ? Number(g.memberCount)
                  : null,
              }))
            : [];
          pending.resolve({
            ok: Boolean(payload.ok),
            groups,
            reason: payload.ok ? null : (payload.error || 'groups-list-failed'),
          });
        }
        break;
      }

      case 'child:shutdown-ack': {
        if (activeStopContext) {
          activeStopContext.shutdownAck = {
            reason: payload.reason || 'shutdown',
            elapsedMs: Number(payload.elapsedMs) || 0,
          };
        }
        break;
      }

      case 'child:error': {
        const errObj = {
          code: sanitizeText(payload.code || 'RUNTIME_ERROR', { maxLength: 80 }),
          message: sanitizeText(payload.message || 'Erro no processo filho', { maxLength: 400 }),
          fatal: Boolean(payload.fatal),
        };
        if (
          errObj.code === 'INSTANCE_LOCK_HELD' ||
          /INSTANCE_LOCK_HELD|Outra instancia do runtime esta ativa/i.test(errObj.message)
        ) {
          if (activeBootContext) activeBootContext.sawLockHeld = true;
        }
        state.error = errObj;
        touchState();
        emitEvent('error', { ...errObj });
        emitState();
        break;
      }

      default:
        break;
    }
  }

  let activeBootContext = null;

  function start() {
    if (disposed) {
      return Promise.resolve({ ok: false, code: 'DISPOSED', state: cloneState() });
    }
    if (pendingTransition) {
      return Promise.resolve({ ok: false, code: 'TRANSITION_IN_PROGRESS', state: cloneState() });
    }
    if (state.processState === 'stop-unconfirmed' || child) {
      return Promise.resolve({ ok: false, code: 'STOP_UNCONFIRMED', state: cloneState() });
    }
    if (state.processState === 'running' || state.processState === 'starting') {
      return Promise.resolve({ ok: false, code: 'ALREADY_RUNNING', state: cloneState() });
    }

    pendingTransition = 'starting';
    startCancelRequested = false;
    bootGeneration += 1;
    const myGen = bootGeneration;
    bootSeq += 1;
    const bootId = `boot-${bootSeq}-${Date.now()}`;
    latestQrGeneration = null;
    clearQr('close', { emit: false });

    state.processState = 'starting';
    state.waState = 'connecting';
    state.phase = 'booting';
    state.pid = null;
    state.bootId = bootId;
    state.startedAt = Date.now();
    state.exitCode = null;
    state.exitOutcome = null;
    state.error = null;
    state.reconnect = null;
    state.snapshot = null;
    state.dashboard = { enabled: true, started: false, url: null };

    emitEvent('phase', { phase: 'booting', detail: null });
    emitEvent('wa', { state: 'connecting', reason: null, statusCode: null, reconnect: null });
    emitState();

    const startPromise = (async () => {
      const abortBeforeFork = () => {
        if (pendingTransition === 'starting') {
          pendingTransition = null;
        }
        state.processState = 'stopped';
        state.waState = 'offline';
        state.phase = 'stopped';
        state.pid = null;
        state.exitCode = 0;
        state.exitOutcome = 'graceful';
        state.reconnect = null;
        if (!disposed) {
          emitEvent('phase', { phase: 'stopped', detail: { reason: 'cancelled-before-fork' } });
          emitEvent('wa', { state: 'offline', reason: 'cancelled-before-fork', statusCode: null, reconnect: null });
          emitState();
        }
        return {
          ok: false,
          code: disposed ? 'DISPOSED' : 'CANCELLED_DURING_START',
          cancelledBeforeFork: true,
          state: cloneState(),
        };
      };

      if (demo) {
        // Cede uma microtarefa para que chamadas concorrentes imediatas observem o mutex
        await Promise.resolve();
        if (disposed || startCancelRequested || myGen !== bootGeneration) {
          return abortBeforeFork();
        }
        state.hasSavedAuth = false;
        state.processState = 'running';
        state.phase = 'ready';
        state.dashboard = { enabled: true, started: false, url: null };
        pendingTransition = null;

        pushAuditEntry({
          category: 'system',
          level: 'info',
          kind: 'demo-boot',
          scope: null,
          ok: true,
          code: 'DEMO_MODE',
          meta: { bootId },
        });

        emitEvent('phase', { phase: 'ready', detail: { demo: true } });
        applyQrPayload('DEMO-A', 1, { isDemo: true });
        state.snapshot = buildDemoSnapshot();
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        emitState();

        return { ok: true, bootId, pid: null, demo: true, state: cloneState() };
      }

      const detectedAuth = await detectSavedAuthPassive();
      if (disposed || startCancelRequested || myGen !== bootGeneration) {
        return abortBeforeFork();
      }
      state.hasSavedAuth = detectedAuth;

      const childEnv = buildCleanChildEnv(customEnv, projectRoot, secretEnvOverrides);
      const bootCtx = {
        bootId,
        sawLockHeld: false,
        lastStderrHint: null,
        errorEmitted: false,
        settled: false,
        hasSpawned: false,
        cancelWait: null,
      };
      activeBootContext = bootCtx;

      return new Promise((resolve) => {
        let bootTimer = null;
        let spawned = false;

        const finishStart = (result) => {
          if (bootCtx.settled) return;
          bootCtx.settled = true;
          clearTrackedTimeout(bootTimer);
          if (activeBootContext === bootCtx) {
            activeBootContext = null;
          }
          if (pendingTransition === 'starting') {
            pendingTransition = null;
          }
          resolve(result);
        };

        let forked;
        try {
          forked = fork(childScriptPath, ['--managed'], {
            cwd: projectRoot,
            execPath: nodeBin,
            execArgv: [],
            env: childEnv,
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            windowsHide: true,
          });
        } catch (err) {
          const errObj = {
            code: err?.code || 'SPAWN_FAILED',
            message: sanitizeText(err?.message || 'Falha ao iniciar processo filho', { maxLength: 300 }),
            fatal: true,
          };
          state.processState = 'crashed';
          state.waState = 'offline';
          state.phase = 'stopped';
          state.exitCode = 1;
          state.exitOutcome = 'spawn-error';
          state.error = errObj;
          emitEvent('error', errObj);
          emitState();
          finishStart({ ok: false, code: errObj.code, error: errObj, state: cloneState() });
          return;
        }

        bootCtx.hasSpawned = true;
        bootCtx.cancelWait = () => {
          finishStart({
            ok: false,
            code: disposed ? 'DISPOSED' : 'STOPPED_DURING_START',
            cancelledBeforeFork: false,
            state: cloneState(),
          });
        };

        child = forked;
        state.pid = forked.pid ?? null;
        emitState();

        const scanStreamChunk = (streamBufferObj, chunk) => {
          const combined = streamBufferObj.buf + chunk.toString('utf8');
          const lines = combined.split(/\r?\n/);
          streamBufferObj.buf = lines.pop() || '';
          if (streamBufferObj.buf.length > 2048) {
            streamBufferObj.buf = streamBufferObj.buf.slice(-1024);
          }
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            if (/INSTANCE_LOCK_HELD|Outra instancia do runtime esta ativa/i.test(trimmed)) {
              bootCtx.sawLockHeld = true;
            }
            if (/error|erro|exception|throw|lock|failed|falhou/i.test(trimmed)) {
              bootCtx.lastStderrHint = sanitizeText(trimmed, { maxLength: 240 });
            }
          }
        };

        const stdoutAcc = { buf: '' };
        const stderrAcc = { buf: '' };
        forked.stdout?.on('data', (chunk) => scanStreamChunk(stdoutAcc, chunk));
        forked.stderr?.on('data', (chunk) => scanStreamChunk(stderrAcc, chunk));

        forked.on('spawn', () => {
          spawned = true;
        });

        forked.on('message', (msg) => {
          handleChildMessage(msg);
          if (msg?.type === 'child:hello' && !bootCtx.settled) {
            finishStart({ ok: true, bootId, pid: state.pid, demo: false, state: cloneState() });
          }
        });

        forked.on('error', (err) => {
          const errObj = {
            code: err?.code || 'CHILD_SPAWN_ERROR',
            message: sanitizeText(err?.message || 'Erro ao iniciar processo filho', { maxLength: 300 }),
            fatal: true,
          };
          state.error = errObj;
          if (!spawned) {
            state.processState = 'crashed';
            state.waState = 'offline';
            state.phase = 'stopped';
            state.pid = null;
            state.exitCode = 1;
            state.exitOutcome = 'spawn-error';
            child = null;
            bootCtx.errorEmitted = true;
            emitEvent('error', errObj);
            emitState();
            finishStart({ ok: false, code: errObj.code, error: errObj, state: cloneState() });
          } else {
            emitEvent('error', errObj);
            emitState();
          }
        });

        forked.on('exit', (code, signal) => {
          // Flush de restos de linha nos buffers internos apenas para detecção de lock
          if (stdoutAcc.buf) scanStreamChunk(stdoutAcc, Buffer.from('\n'));
          if (stderrAcc.buf) scanStreamChunk(stderrAcc, Buffer.from('\n'));

          if (child === forked) {
            child = null;
          }

          rejectAllPendingGroupRequests('child-exited');
          clearQr('exit', { emit: true });
          state.pid = null;
          state.exitCode = code ?? (signal ? 1 : 0);

          if (activeStopContext && activeStopContext.child === forked) {
            activeStopContext.onChildExit(code, signal);
            finishStart({ ok: false, code: 'STOPPED_DURING_START', cancelledBeforeFork: false, state: cloneState() });
            return;
          }

          if (bootCtx.sawLockHeld || state.error?.code === 'INSTANCE_LOCK_HELD') {
            state.processState = 'blocked-lock';
            state.exitOutcome = 'blocked-lock';
            if (!state.error || state.error.code !== 'INSTANCE_LOCK_HELD') {
              state.error = {
                code: 'INSTANCE_LOCK_HELD',
                message: 'Outra instância do Fun Bot já está em execução no mesmo diretório de dados.',
                fatal: true,
              };
            }
          } else if (state.processState === 'stop-unconfirmed') {
            state.processState = 'force-stopped';
            state.exitOutcome = 'forced-timeout';
          } else if (code === 0 && !signal) {
            state.processState = 'stopped';
            state.exitOutcome = 'graceful';
          } else {
            state.processState = 'crashed';
            state.exitOutcome = signal ? 'signal' : 'crashed';
            if (!state.error) {
              state.error = {
                code: signal ? 'CHILD_SIGNAL' : 'CHILD_CRASHED',
                message: bootCtx.lastStderrHint || `Processo filho encerrado inesperadamente (código ${state.exitCode}).`,
                fatal: true,
              };
            }
          }

          state.waState = 'offline';
          state.phase = 'stopped';
          emitEvent('phase', { phase: 'stopped', detail: null });
          emitEvent('wa', { state: 'offline', reason: state.exitOutcome, statusCode: null, reconnect: null });
          if ((state.processState === 'crashed' || state.processState === 'blocked-lock') && state.error && !bootCtx.errorEmitted) {
            bootCtx.errorEmitted = true;
            emitEvent('error', { ...state.error });
          }
          emitState();

          if (!bootCtx.settled) {
            finishStart({
              ok: false,
              code: state.error?.code || state.processState.toUpperCase(),
              error: state.error,
              state: cloneState(),
            });
          }
        });

        if (disposed || startCancelRequested || myGen !== bootGeneration) {
          try {
            forked.kill();
          } catch {
            // ignore
          }
          if (process.platform === 'win32' && forked.pid) {
            runWindowsTaskkill(forked.pid, { timeoutMs: 3000 }).catch(() => {});
          }
          bootCtx.cancelWait();
          return;
        }

        // Fallback caso o processo tenha subido mas não envie child:hello rapidamente
        bootTimer = trackTimeout(() => {
          if (!bootCtx.settled && child === forked) {
            if (state.processState === 'starting') {
              state.processState = 'running';
              emitState();
            }
            finishStart({ ok: true, bootId, pid: state.pid, demo: false, state: cloneState() });
          }
        }, 5000);
      });
    })().finally(() => {
      if (activeStartPromise === startPromise) {
        activeStartPromise = null;
      }
    });

    activeStartPromise = startPromise;
    return startPromise;
  }

  function stopInternal({ reason = 'user-stop', graceMs, allowWhenDisposed = false } = {}) {
    if (activeStopPromise) {
      return activeStopPromise;
    }
    if (disposed && !allowWhenDisposed) {
      return Promise.resolve({ ok: false, code: 'DISPOSED', outcome: 'disposed', exitCode: state.exitCode });
    }

    const runStop = async () => {
      if (pendingTransition === 'starting' || activeStartPromise) {
        startCancelRequested = true;
        if (activeBootContext?.hasSpawned && typeof activeBootContext.cancelWait === 'function') {
          activeBootContext.cancelWait();
        }
        const startResult = await (activeStartPromise || Promise.resolve(null)).catch(() => null);
        if (!child && startResult?.cancelledBeforeFork) {
          if (pendingTransition === 'starting') {
            pendingTransition = null;
          }
          state.processState = 'stopped';
          state.waState = 'offline';
          state.phase = 'stopped';
          state.pid = null;
          state.exitCode = 0;
          state.exitOutcome = 'graceful';
          state.reconnect = null;
          if (!disposed) {
            emitEvent('phase', { phase: 'stopped', detail: { reason } });
            emitEvent('wa', { state: 'offline', reason: 'cancelled-before-fork', statusCode: null, reconnect: null });
            emitState();
          }
          return {
            ok: true,
            outcome: 'graceful',
            exitCode: 0,
            forcedSteps: ['cancelled-before-fork'],
          };
        }
      }

      if (
        !child &&
        state.processState !== 'running' &&
        state.processState !== 'starting' &&
        state.processState !== 'stopping' &&
        state.processState !== 'stop-unconfirmed'
      ) {
        return { ok: true, outcome: 'already-stopped', exitCode: state.exitCode };
      }

      pendingTransition = 'stopping';
      clearQr('stopping', { emit: !disposed });
      state.processState = 'stopping';
      state.phase = 'stopping';
      emitEvent('phase', { phase: 'stopping', detail: { reason } });
      emitState();

      if (demo) {
        await Promise.resolve();
        state.processState = 'stopped';
        state.waState = 'offline';
        state.phase = 'stopped';
        state.exitCode = 0;
        state.exitOutcome = 'graceful';
        state.reconnect = null;
        pendingTransition = null;
        pushAuditEntry({
          category: 'system',
          level: 'info',
          kind: 'demo-stop',
          scope: null,
          ok: true,
          code: 'DEMO_STOPPED',
          meta: { reason },
        });
        emitEvent('phase', { phase: 'stopped', detail: { reason } });
        emitEvent('wa', { state: 'offline', reason: 'stopping', statusCode: null, reconnect: null });
        emitState();
        return { ok: true, outcome: 'graceful', exitCode: 0 };
      }

      const targetChild = child;
      if (!targetChild) {
        state.processState = 'stopped';
        state.waState = 'offline';
        state.phase = 'stopped';
        state.exitOutcome = 'graceful';
        pendingTransition = null;
        emitState();
        return { ok: true, outcome: 'graceful', exitCode: state.exitCode };
      }

      const effectiveGraceMs = Number.isFinite(Number(graceMs)) && Number(graceMs) >= 50
        ? Math.floor(Number(graceMs))
        : stopGraceMs;

      rejectAllPendingGroupRequests('stopping');

      return new Promise((resolve) => {
        const forcedSteps = [];
        let timedOut = false;
        let settled = false;
        let graceTimer = null;
        let killWaitTimer = null;
        let finalExitWaitTimer = null;

        const stopCtx = {
          child: targetChild,
          shutdownAck: null,
          onChildExit: (code) => {
            finalize(code, { exitConfirmed: true });
          },
        };
        activeStopContext = stopCtx;

        const finalize = (exitCode, { exitConfirmed = false } = {}) => {
          if (settled) return;
          settled = true;
          clearStopTimeout(graceTimer);
          clearStopTimeout(killWaitTimer);
          clearStopTimeout(finalExitWaitTimer);
          if (activeStopContext === stopCtx) {
            activeStopContext = null;
          }
          pendingTransition = null;

          if (!timedOut) {
            if (child === targetChild) {
              child = null;
            }
            const resolvedCode = exitCode ?? state.exitCode ?? 0;
            state.pid = null;
            state.exitCode = resolvedCode;
            state.waState = 'offline';
            state.phase = 'stopped';
            state.reconnect = null;
            state.processState = 'stopped';
            state.exitOutcome = 'graceful';
            emitEvent('phase', { phase: 'stopped', detail: { reason } });
            emitEvent('wa', { state: 'offline', reason: 'stopping', statusCode: null, reconnect: null });
            emitState();
            resolve({
              ok: true,
              outcome: 'graceful',
              exitCode: resolvedCode,
              shutdownAck: stopCtx.shutdownAck,
            });
            return;
          }

          const targetPid = targetChild.pid ?? state.pid;
          const pidConfirmedDead = exitConfirmed || (Boolean(targetPid) && !isPidAlive(targetPid));

          if (!pidConfirmedDead) {
            state.processState = 'stop-unconfirmed';
            state.exitOutcome = 'unconfirmed-exit';
            state.exitCode = null;
            state.phase = 'stop-unconfirmed';
            state.pid = targetPid ?? state.pid ?? null;
            emitEvent('phase', { phase: 'stop-unconfirmed', detail: { reason: 'unconfirmed-exit', pid: state.pid } });
            emitState();
            resolve({
              ok: false,
              outcome: 'unconfirmed-exit',
              pid: state.pid,
              exitCode: null,
              forcedSteps,
            });
            return;
          }

          if (child === targetChild) {
            child = null;
          }
          const resolvedCode = exitCode ?? state.exitCode ?? 1;
          state.pid = null;
          state.exitCode = resolvedCode;
          state.waState = 'offline';
          state.phase = 'stopped';
          state.reconnect = null;
          state.processState = 'force-stopped';
          state.exitOutcome = 'forced-timeout';
          emitEvent('phase', { phase: 'stopped', detail: { reason: 'forced-timeout' } });
          emitEvent('wa', { state: 'offline', reason: 'forced-timeout', statusCode: null, reconnect: null });
          emitState();
          resolve({
            ok: false,
            outcome: 'forced-timeout',
            exitCode: resolvedCode,
            forcedSteps,
          });
        };

        const cmd = createSupervisorCommand('cmd:shutdown', {
          reason: String(reason || 'user-stop'),
          timeoutMs: Math.min(2000, effectiveGraceMs),
        });

        if (targetChild.connected) {
          try {
            targetChild.send(cmd);
          } catch {
            // Segue para timeout/escalation se IPC já caiu
          }
        }

        // Orçamento determinístico: graceMs (default 5000ms) + killWait (1000ms)
        // + taskkill (timeout 3000ms) + finalExitWait (1000ms) = graceMs + 5000ms
        graceTimer = trackStopTimeout(() => {
          if (settled) return;
          timedOut = true;

          try {
            targetChild.kill();
            forcedSteps.push('child.kill');
          } catch {
            // ignore
          }

          const pidToKill = targetChild.pid;
          killWaitTimer = trackStopTimeout(async () => {
            if (settled) return;
            if (process.platform === 'win32' && pidToKill) {
              forcedSteps.push('taskkill');
              await runWindowsTaskkill(pidToKill, { timeoutMs: 3000 });
            } else {
              try {
                targetChild.kill('SIGKILL');
                forcedSteps.push('SIGKILL');
              } catch {
                // ignore
              }
            }

            if (settled) return;
            finalExitWaitTimer = trackStopTimeout(() => {
              if (!settled) {
                finalize(state.exitCode, { exitConfirmed: false });
              }
            }, 1000);
          }, 1000);
        }, effectiveGraceMs);
      });
    };

    const stopPromise = runStop().finally(() => {
      if (activeStopPromise === stopPromise) {
        activeStopPromise = null;
      }
    });
    activeStopPromise = stopPromise;
    return stopPromise;
  }

  async function stop({ reason = 'user-stop', graceMs } = {}) {
    if (activeStopPromise) {
      return activeStopPromise;
    }
    if (disposed) {
      return { ok: false, code: 'DISPOSED', outcome: 'disposed', exitCode: state.exitCode };
    }
    return stopInternal({ reason, graceMs, allowWhenDisposed: false });
  }

  function reconnect() {
    if (disposed) {
      return { ok: false, reason: 'disposed' };
    }
    if (state.processState !== 'running') {
      return { ok: false, reason: 'not-running' };
    }
    if (state.waState === 'logged-out') {
      return { ok: false, reason: 'logged-out' };
    }
    if (state.waState !== 'reconnecting' && state.waState !== 'offline') {
      return { ok: false, reason: 'invalid-wa-state', waState: state.waState };
    }

    if (demo) {
      state.waState = 'connecting';
      state.reconnect = null;
      emitEvent('wa', { state: 'connecting', reason: 'manual-reconnect', statusCode: null, reconnect: null });
      emitState();
      state.waState = 'online';
      state.snapshot = buildDemoSnapshot();
      pushAuditEntry({
        category: 'connection',
        level: 'ok',
        kind: 'demo-reconnect',
        scope: null,
        ok: true,
        code: 'ONLINE',
      });
      emitEvent('wa', { state: 'online', reason: null, statusCode: null, reconnect: null });
      emitEvent('snapshot', structuredCloneSafe(state.snapshot));
      emitState();
      return { ok: true };
    }

    if (!child || !child.connected) {
      return { ok: false, reason: 'ipc-disconnected' };
    }

    try {
      child.send(createSupervisorCommand('cmd:reconnect', { force: true }));
      return { ok: true };
    } catch (err) {
      return { ok: false, reason: sanitizeText(err?.message || 'ipc-send-failed', { maxLength: 160 }) };
    }
  }

  async function listGroups({ timeoutMs = 10_000 } = {}) {
    if (disposed) {
      return { ok: false, groups: [], reason: 'disposed' };
    }
    if (state.processState !== 'running') {
      return { ok: false, groups: [], reason: 'not-running' };
    }

    if (demo) {
      return {
        ok: true,
        groups: DEMO_GROUPS.map((g) => ({ ...g })),
        reason: null,
      };
    }

    if (!child || !child.connected) {
      return { ok: false, groups: [], reason: 'ipc-disconnected' };
    }

    requestSeq += 1;
    const requestId = `grp-${Date.now()}-${requestSeq}`;
    const effectiveTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Math.floor(Number(timeoutMs))
      : 10_000;

    return new Promise((resolve) => {
      const timer = trackTimeout(() => {
        pendingGroupRequests.delete(requestId);
        resolve({ ok: false, groups: [], reason: 'timeout' });
      }, effectiveTimeout);

      pendingGroupRequests.set(requestId, { resolve, timer });

      try {
        child.send(createSupervisorCommand('cmd:list-groups', { requestId }));
      } catch (err) {
        clearTrackedTimeout(timer);
        pendingGroupRequests.delete(requestId);
        resolve({
          ok: false,
          groups: [],
          reason: sanitizeText(err?.message || 'ipc-send-failed', { maxLength: 160 }),
        });
      }
    });
  }

  function reloadConfig(revision = null) {
    if (disposed) {
      return { ok: false, reason: 'disposed' };
    }
    if (state.processState !== 'running') {
      return { ok: false, reason: 'not-running' };
    }

    if (demo) {
      pushAuditEntry({
        category: 'system',
        level: 'info',
        kind: 'demo-reload-config',
        scope: null,
        ok: true,
        meta: { revision: revision ?? null },
      });
      return { ok: true, revision: revision ?? null };
    }

    if (!child || !child.connected) {
      return { ok: false, reason: 'ipc-disconnected' };
    }

    try {
      const cmd = createSupervisorCommand('cmd:reload-config', { revision });
      child.send(cmd);
      return { ok: true, revision: revision ?? null };
    } catch (err) {
      return { ok: false, reason: sanitizeText(err?.message || 'ipc-send-failed', { maxLength: 160 }) };
    }
  }

  function triggerDemoScenario(scenario) {
    if (!demo) {
      return { ok: false, reason: 'not-in-demo-mode' };
    }
    if (disposed) {
      return { ok: false, reason: 'disposed' };
    }

    switch (scenario) {
      case 'qr-a': {
        if (state.processState !== 'running') {
          state.processState = 'running';
          state.phase = 'ready';
        }
        const gen = (latestQrGeneration ?? 0) + 1;
        applyQrPayload('DEMO-A', gen, { isDemo: true });
        pushAuditEntry({
          category: 'connection',
          level: 'info',
          kind: 'demo-qr',
          scope: null,
          ok: true,
          code: 'QR_A',
          meta: { generation: gen },
        });
        state.snapshot = buildDemoSnapshot();
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        return { ok: true, scenario };
      }

      case 'qr-b': {
        if (state.processState !== 'running') {
          state.processState = 'running';
          state.phase = 'ready';
        }
        clearQr('rotated', { emit: true });
        const gen = (latestQrGeneration ?? 1) + 1;
        applyQrPayload('DEMO-B', gen, { isDemo: true });
        pushAuditEntry({
          category: 'connection',
          level: 'info',
          kind: 'demo-qr-rotated',
          scope: null,
          ok: true,
          code: 'QR_B',
          meta: { generation: gen },
        });
        state.snapshot = buildDemoSnapshot();
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        return { ok: true, scenario };
      }

      case 'online': {
        if (state.processState !== 'running') {
          state.processState = 'running';
        }
        clearQr('open', { emit: true });
        state.phase = 'ready';
        state.waState = 'online';
        state.hasSavedAuth = true;
        state.reconnect = null;
        pushAuditEntry({
          category: 'connection',
          level: 'ok',
          kind: 'open',
          scope: null,
          ok: true,
          code: 'ONLINE',
        });
        state.snapshot = buildDemoSnapshot();
        emitEvent('phase', { phase: 'ready', detail: { demo: true } });
        emitEvent('wa', { state: 'online', reason: null, statusCode: null, reconnect: null });
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        emitState();
        return { ok: true, scenario };
      }

      case 'reconnecting': {
        clearQr('close', { emit: true });
        state.waState = 'reconnecting';
        state.reconnect = {
          pending: true,
          nextReconnectAt: Date.now() + 5000,
          currentAttempt: 1,
          lastDelayMs: 5000,
        };
        pushAuditEntry({
          category: 'connection',
          level: 'warn',
          kind: 'reconnect',
          scope: null,
          ok: false,
          code: 'CONNECTION_LOST',
          meta: { delayMs: 5000 },
        });
        state.snapshot = buildDemoSnapshot();
        emitEvent('wa', {
          state: 'reconnecting',
          reason: 'demo-disconnect',
          statusCode: 428,
          reconnect: state.reconnect,
        });
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        emitState();
        return { ok: true, scenario };
      }

      case 'logged-out': {
        clearQr('logged-out', { emit: true });
        state.waState = 'logged-out';
        state.hasSavedAuth = false;
        state.reconnect = {
          pending: false,
          nextReconnectAt: null,
          currentAttempt: 0,
          lastDelayMs: null,
        };
        pushAuditEntry({
          category: 'connection',
          level: 'error',
          kind: 'logged-out',
          scope: null,
          ok: false,
          code: 'LOGGED_OUT',
        });
        state.snapshot = buildDemoSnapshot();
        emitEvent('wa', {
          state: 'logged-out',
          reason: 'logged-out',
          statusCode: 401,
          reconnect: state.reconnect,
        });
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        emitState();
        return { ok: true, scenario };
      }

      case 'activity-burst': {
        const samples = [
          { category: 'world', level: 'info', kind: 'world-tick', scope: null, ok: true, code: 'TICK_OK', meta: { fired: 2 } },
          { category: 'market', level: 'ok', kind: 'market-shift', scope: '120363000000000001@g.us', ok: true, code: 'BULL_MARKET', meta: { asset: 'CAPY' } },
          { category: 'economy', level: 'info', kind: 'economy-tick', scope: '120363000000000002@g.us', ok: true, code: 'TAX_COLLECTED', meta: { count: 4 } },
          { category: 'news', level: 'info', kind: 'group-news', scope: '120363000000000003@g.us', ok: true, code: 'EDITION_SENT' },
          { category: 'llm', level: 'ok', kind: 'flavor', scope: null, ok: true, code: 'ZEN_OK', meta: { latencyMs: 420 } },
        ];
        for (const sample of samples) {
          pushAuditEntry(sample);
        }
        state.snapshot = buildDemoSnapshot();
        emitEvent('snapshot', structuredCloneSafe(state.snapshot));
        emitState();
        return { ok: true, scenario, count: samples.length };
      }

      case 'crash': {
        clearQr('close', { emit: true });
        state.processState = 'crashed';
        state.waState = 'offline';
        state.phase = 'stopped';
        state.exitCode = 1;
        state.exitOutcome = 'crashed';
        state.reconnect = null;
        state.error = {
          code: 'DEMO_CRASH',
          message: 'Simulação de encerramento inesperado do processo filho.',
          fatal: true,
        };
        pushAuditEntry({
          category: 'system',
          level: 'error',
          kind: 'demo-crash',
          scope: null,
          ok: false,
          code: 'DEMO_CRASH',
        });
        emitEvent('phase', { phase: 'stopped', detail: { reason: 'crash' } });
        emitEvent('wa', { state: 'offline', reason: 'crashed', statusCode: null, reconnect: null });
        emitEvent('error', { ...state.error });
        emitState();
        return { ok: true, scenario };
      }

      case 'stop': {
        return stop({ reason: 'demo-scenario' });
      }

      default:
        return { ok: false, reason: `unknown-demo-scenario: ${String(scenario || '')}` };
    }
  }

  function getState() {
    return cloneState();
  }

  function getQr() {
    if (!activeQr) {
      return {
        available: false,
        reason: lastQrClearReason || 'no-qr',
      };
    }
    return {
      available: true,
      qrId: activeQr.qrId,
      generation: activeQr.generation,
      matrix: {
        size: activeQr.matrix.size,
        modules: activeQr.matrix.modules,
      },
      updatedAt: activeQr.updatedAt,
      demo: activeQr.demo,
    };
  }

  function getAuditEntries({ limit } = {}) {
    const n = Number(limit);
    if (Number.isFinite(n) && n > 0) {
      return auditEntries.slice(-Math.floor(n)).map((e) => ({ ...e }));
    }
    return auditEntries.map((e) => ({ ...e }));
  }

  function on(event, listener) {
    if (!SUPERVISOR_EVENTS.has(event)) {
      throw new Error(`Unsupported supervisor event: ${String(event)}`);
    }
    if (typeof listener !== 'function') {
      throw new TypeError('Supervisor listener must be a function');
    }
    let set = listeners.get(event);
    if (!set) {
      set = new Set();
      listeners.set(event, set);
    }
    set.add(listener);
    return () => off(event, listener);
  }

  function off(event, listener) {
    const set = listeners.get(event);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      listeners.delete(event);
    }
  }

  function dispose() {
    if (disposed) {
      return activeStopPromise || Promise.resolve({ ok: true, outcome: 'already-stopped' });
    }
    disposed = true;
    startCancelRequested = true;
    for (const timer of activeTimers) {
      clearTimeout(timer);
    }
    activeTimers.clear();
    rejectAllPendingGroupRequests('disposed');
    clearQr('stopping', { emit: false });

    let cleanupPromise;
    if (activeStopPromise) {
      cleanupPromise = activeStopPromise;
    } else if (
      child ||
      activeStartPromise ||
      pendingTransition === 'starting' ||
      state.processState === 'running' ||
      state.processState === 'starting' ||
      state.processState === 'stop-unconfirmed'
    ) {
      if (activeBootContext?.hasSpawned && typeof activeBootContext.cancelWait === 'function') {
        activeBootContext.cancelWait();
      }
      cleanupPromise = stopInternal({ reason: 'dispose', graceMs: 1500, allowWhenDisposed: true });
    } else {
      cleanupPromise = Promise.resolve({ ok: true, outcome: 'already-stopped' });
    }

    listeners.clear();
    return cleanupPromise;
  }

  return {
    start,
    stop,
    reconnect,
    listGroups,
    reloadConfig,
    syncSecretEnv,
    triggerDemoScenario,
    getState,
    getQr,
    getAuditEntries,
    on,
    off,
    dispose,
    sanitizeExportText,
    buildSanitizedReport,
  };
}

export default {
  createBotSupervisor,
  sanitizeExportText,
  buildSanitizedReport,
  VALID_PROCESS_STATES,
  VALID_WA_STATES,
};
