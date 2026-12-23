import os from 'node:os';
import {
  normalizeAuditEntry,
  sanitizeAuditEntry as maskAuditEntry,
  sanitizeMetaValue,
  sanitizeScope as maskScope,
  sanitizeText as maskText,
} from './auditSanitization.js';

export { normalizeAuditEntry, truncateJid } from './auditSanitization.js';

/**
 * Contrato IPC v1 entre Supervisor (Console) e Runtime Fun.
 *
 * Módulo 100% puro: sem SQLite, sem acesso a process.env.
 *
 * Envelope padrão:
 *   { v: 1, type: '<event|cmd>', ts: <epochMs>, payload: <object> }
 */

export const IPC_PROTOCOL_VERSION = 1;

export const CHILD_EVENT_TYPES = Object.freeze([
  'child:hello',
  'child:phase',
  'child:wa',
  'child:qr',
  'child:qr-clear',
  'child:snapshot',
  'child:audit',
  'child:groups-list',
  'child:shutdown-ack',
  'child:error',
]);

export const SUPERVISOR_CMD_TYPES = Object.freeze([
  'cmd:shutdown',
  'cmd:reconnect',
  'cmd:list-groups',
  'cmd:reload-config',
]);

export const AUDIT_ENTRY_ALLOWLIST = Object.freeze([
  'id',
  'ts',
  'category',
  'level',
  'kind',
  'scope',
  'ok',
  'code',
  'meta',
]);

const CHILD_EVENT_SET = new Set(CHILD_EVENT_TYPES);
const SUPERVISOR_CMD_SET = new Set(SUPERVISOR_CMD_TYPES);
const AUDIT_ALLOWLIST_SET = new Set(AUDIT_ENTRY_ALLOWLIST);

const VALID_QR_CLEAR_REASONS = new Set(['open', 'close', 'rotated', 'stopping', 'logged-out']);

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

export function sanitizeText(value, { maxLength = 500 } = {}) {
  return maskText(value, { maxLength, redactHome: redactExactOsHomeDir });
}

export function sanitizeScope(scope) {
  return maskScope(scope, { redactHome: redactExactOsHomeDir });
}

export function sanitizeAuditEntry(entry) {
  return maskAuditEntry(entry, { redactHome: redactExactOsHomeDir });
}

function mapToPlainObject(value) {
  if (!value) return {};
  if (value instanceof Map) return Object.fromEntries(value.entries());
  if (typeof value === 'object' && !Array.isArray(value)) return { ...value };
  return {};
}

/**
 * Converte um AuditSnapshot (possivelmente com Maps e detalhes) para payload JSON via IPC.
 * Preserva `null` em campos sem dado (ex.: `world.lastTick`, `groups[].memberCount`).
 *
 * @param {object} snapshot
 * @returns {object}
 */
export function serializeSnapshot(snapshot = {}) {
  const src = snapshot && typeof snapshot === 'object' ? snapshot : {};
  const worldSrc = src.world && typeof src.world === 'object' ? src.world : {};
  const countersSrc = src.counters && typeof src.counters === 'object' ? src.counters : {};
  const groupsSrc = Array.isArray(src.groups) ? src.groups : [];
  const historySrc = Array.isArray(src.history) ? src.history : [];

  return {
    meta: src.meta ? { ...src.meta } : null,
    connection: src.connection ? {
      state: String(src.connection.state || 'offline'),
      lastReason: src.connection.lastReason != null ? sanitizeText(src.connection.lastReason, { maxLength: 120 }) : null,
      lastStatusCode: src.connection.lastStatusCode ?? null,
      reconnect: src.connection.reconnect ? { ...src.connection.reconnect } : null,
    } : null,
    world: {
      enabled: Boolean(worldSrc.enabled),
      tickMs: Number.isFinite(Number(worldSrc.tickMs)) ? Number(worldSrc.tickMs) : null,
      lastTick: worldSrc.lastTick ?? null,
      resultsByKind: mapToPlainObject(worldSrc.resultsByKind),
    },
    queues: src.queues ? { ...src.queues } : null,
    llm: src.llm ? { ...src.llm } : null,
    selfHeal: src.selfHeal ? { ...src.selfHeal } : null,
    dashboard: src.dashboard ? { ...src.dashboard } : null,
    groups: groupsSrc.map((g) => ({
      jid: sanitizeScope(g?.jid) || String(g?.jid || ''),
      name: g?.name != null ? sanitizeText(g.name, { maxLength: 120 }) : null,
      memberCount: Number.isFinite(Number(g?.memberCount)) && g?.memberCount !== null ? Number(g.memberCount) : null,
      topCommands: Array.isArray(g?.topCommands) ? g.topCommands.slice(0, 5) : [],
    })),
    config: src.config ? { ...src.config } : null,
    history: historySrc.map(normalizeAuditEntry).filter(Boolean),
    counters: {
      byCategory: mapToPlainObject(countersSrc.byCategory),
      byKind: mapToPlainObject(countersSrc.byKind),
    },
    discardedCount: Number(src.discardedCount) || 0,
  };
}

function normalizeChildPayload(type, payload) {
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  switch (type) {
    case 'child:hello':
      return {
        pid: Number(data.pid) || process.pid,
        protocolVersion: IPC_PROTOCOL_VERSION,
        dataDir: data.dataDir ? String(data.dataDir) : null,
        startedAt: Number(data.startedAt) || Date.now(),
        mode: data.mode ? String(data.mode) : 'managed',
      };
    case 'child:phase':
      return {
        phase: String(data.phase || '').trim() || 'unknown',
        detail: data.detail && typeof data.detail === 'object' ? sanitizeMetaValue(data.detail, 0, redactExactOsHomeDir) : null,
      };
    case 'child:wa':
      return {
        state: String(data.state || 'offline'),
        reason: data.reason != null ? sanitizeText(data.reason, { maxLength: 120 }) : null,
        statusCode: data.statusCode == null ? null : Number(data.statusCode),
        reconnect: data.reconnect && typeof data.reconnect === 'object' ? { ...data.reconnect } : null,
      };
    case 'child:qr':
      return {
        qr: String(data.qr || ''),
        generation: Number.isFinite(Number(data.generation)) ? Number(data.generation) : null,
      };
    case 'child:qr-clear': {
      const reason = String(data.reason || 'close');
      return {
        reason: VALID_QR_CLEAR_REASONS.has(reason) ? reason : 'close',
      };
    }
    case 'child:snapshot':
      return serializeSnapshot(data.snapshot ?? data);
    case 'child:audit':
      return normalizeAuditEntry(data);
    case 'child:groups-list':
      return {
        requestId: data.requestId != null ? String(data.requestId) : null,
        ok: Boolean(data.ok),
        groups: Array.isArray(data.groups)
          ? data.groups.map((g) => ({
              jid: String(g?.jid || ''),
              name: g?.name != null ? String(g.name) : null,
              memberCount: Number.isFinite(Number(g?.memberCount)) && g?.memberCount !== null ? Number(g.memberCount) : null,
            }))
          : [],
        error: data.error != null ? sanitizeText(data.error, { maxLength: 200 }) : null,
      };
    case 'child:shutdown-ack':
      return {
        reason: data.reason != null ? sanitizeText(data.reason, { maxLength: 120 }) : 'shutdown',
        elapsedMs: Number.isFinite(Number(data.elapsedMs)) ? Math.max(0, Number(data.elapsedMs)) : 0,
      };
    case 'child:error':
      return {
        code: data.code != null ? sanitizeText(data.code, { maxLength: 80 }) : 'RUNTIME_ERROR',
        message: sanitizeText(data.message ?? data.error ?? 'Unknown error', { maxLength: 400 }),
        fatal: Boolean(data.fatal),
      };
    default:
      return null;
  }
}

export function createChildMessage(type, payload = {}, { ts = Date.now() } = {}) {
  if (!CHILD_EVENT_SET.has(type)) {
    throw new Error(`Invalid child control event type: ${String(type)}`);
  }
  const normalizedPayload = normalizeChildPayload(type, payload);
  if (normalizedPayload === null) {
    return null;
  }
  return {
    v: IPC_PROTOCOL_VERSION,
    type,
    ts: Number.isFinite(Number(ts)) ? Math.trunc(Number(ts)) : Date.now(),
    payload: normalizedPayload,
  };
}

export function createSupervisorCommand(type, payload = {}, { ts = Date.now() } = {}) {
  if (!SUPERVISOR_CMD_SET.has(type)) {
    throw new Error(`Invalid supervisor command type: ${String(type)}`);
  }
  const data = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  let normalizedPayload = {};
  if (type === 'cmd:shutdown') {
    normalizedPayload = {
      reason: data.reason != null ? String(data.reason) : 'supervisor-shutdown',
      timeoutMs: Number.isFinite(Number(data.timeoutMs)) ? Math.max(0, Number(data.timeoutMs)) : null,
    };
  } else if (type === 'cmd:reconnect') {
    normalizedPayload = {
      force: data.force !== false,
    };
  } else if (type === 'cmd:list-groups') {
    normalizedPayload = {
      requestId: data.requestId != null ? String(data.requestId) : null,
    };
  } else if (type === 'cmd:reload-config') {
    normalizedPayload = {};
  }

  return {
    v: IPC_PROTOCOL_VERSION,
    type,
    ts: Number.isFinite(Number(ts)) ? Math.trunc(Number(ts)) : Date.now(),
    payload: normalizedPayload,
  };
}

export function validateChildMessage(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, reason: 'invalid-envelope' };
  }
  if (msg.v !== IPC_PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported-protocol-version' };
  }
  if (!CHILD_EVENT_SET.has(msg.type)) {
    return { ok: false, reason: 'unknown-child-event' };
  }
  if (!Number.isFinite(Number(msg.ts))) {
    return { ok: false, reason: 'invalid-timestamp' };
  }
  if (!msg.payload || typeof msg.payload !== 'object' || Array.isArray(msg.payload)) {
    return { ok: false, reason: 'invalid-payload' };
  }

  if (msg.type === 'child:audit') {
    const keys = Object.keys(msg.payload);
    if (keys.some((k) => !AUDIT_ALLOWLIST_SET.has(k))) {
      return { ok: false, reason: 'audit-payload-non-allowlisted-key' };
    }
    const payload = normalizeAuditEntry(msg.payload);
    return { ok: true, value: { v: IPC_PROTOCOL_VERSION, type: msg.type, ts: Number(msg.ts), payload } };
  }

  if (msg.type === 'child:qr' && !String(msg.payload.qr || '').trim()) {
    return { ok: false, reason: 'empty-qr' };
  }

  if (msg.type === 'child:qr-clear' && !VALID_QR_CLEAR_REASONS.has(String(msg.payload.reason || ''))) {
    return { ok: false, reason: 'invalid-qr-clear-reason' };
  }

  return { ok: true, value: msg };
}

export function validateSupervisorCommand(msg) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
    return { ok: false, reason: 'invalid-envelope' };
  }
  if (msg.v !== IPC_PROTOCOL_VERSION) {
    return { ok: false, reason: 'unsupported-protocol-version' };
  }
  if (!SUPERVISOR_CMD_SET.has(msg.type)) {
    return { ok: false, reason: 'unknown-supervisor-command' };
  }
  if (!Number.isFinite(Number(msg.ts))) {
    return { ok: false, reason: 'invalid-timestamp' };
  }
  if (msg.payload != null && (typeof msg.payload !== 'object' || Array.isArray(msg.payload))) {
    return { ok: false, reason: 'invalid-payload' };
  }
  return {
    ok: true,
    value: {
      v: IPC_PROTOCOL_VERSION,
      type: msg.type,
      ts: Number(msg.ts),
      payload: msg.payload || {},
    },
  };
}

export function isChildMessage(msg) {
  return validateChildMessage(msg).ok;
}

export function isSupervisorCommand(msg) {
  return validateSupervisorCommand(msg).ok;
}

/**
 * Ponte em memória para encaminhar comandos do Supervisor (IPC `process.on('message')`)
 * até o `fun/runtime.js` mesmo antes de `startFunBot()` concluir o boot inicial.
 */
export function createControlBridge({ maxQueued = 32 } = {}) {
  let handler = null;
  const pendingQueue = [];

  function dispatch(rawMsg) {
    const check = validateSupervisorCommand(rawMsg);
    if (!check.ok) {
      return { accepted: false, reason: check.reason };
    }
    if (handler) {
      Promise.resolve(handler(check.value)).catch(() => {});
      return { accepted: true, queued: false };
    }
    if (pendingQueue.length >= maxQueued) {
      return { accepted: false, reason: 'bridge-queue-full' };
    }
    pendingQueue.push(check.value);
    return { accepted: true, queued: true };
  }

  function registerHandler(fn) {
    if (typeof fn !== 'function') {
      throw new TypeError('controlBridge.registerHandler requires a function');
    }
    handler = fn;
    while (pendingQueue.length > 0) {
      const cmd = pendingQueue.shift();
      Promise.resolve(handler(cmd)).catch(() => {});
    }
    return () => {
      if (handler === fn) handler = null;
    };
  }

  function clear() {
    handler = null;
    pendingQueue.length = 0;
  }

  return {
    dispatch,
    registerHandler,
    clear,
  };
}
