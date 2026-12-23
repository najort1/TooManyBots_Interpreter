import { sanitizeAuditEntry } from '../../fun/auditSanitization.js';

const sanitizedAuditEntries = new WeakMap();

export const appState = {
  bootInfo: null,
  activeView: 'overview',
  supervisorState: null,
  qr: { available: false, reason: 'not-started' },
  auditEntries: [],
  auditTotalDropped: 0,
  configView: null,
  presetsData: { presets: [], providers: [], secretKeys: [] },
  diagnosticsLocal: null,
  diagnosticsLlm: null,
  diagnosticsLoadingLocal: false,
  diagnosticsLoadingLlm: false,

  // Estado da aba Atividade
  activity: {
    search: '',
    level: 'all',
    category: 'all',
    sanitize: false,
    paused: false,
    frozenEntries: [],
    pendingCount: 0,
    autoFollow: true,
    expandedIds: new Set(),
  },

  // Estado da aba Configuração
  configUi: {
    mode: 'auto', // 'auto' | 'wizard' | 'settings'
    wizardStep: 1,
    settingsTab: 'general', // 'general' | 'ai' | 'groups' | 'economy'
    draft: null,
    dirtyFields: new Set(),
    fieldErrors: {},
    saveStatus: 'idle', // 'idle' | 'saving' | 'saved' | 'conflict' | 'error'
    saveMessage: '',
    savedAt: null,
    restartRequiredFields: [],
    conflictRevision: null,
    groupsList: [],
    groupsLoadState: 'idle', // 'idle' | 'loading' | 'loaded' | 'empty' | 'error'
    groupsError: '',
    groupSearch: '',
    wizardSelection: {
      presetId: 'friends_chaos',
      prefix: '/',
      aiMode: 'economic', // 'economic' | 'local' | 'cloud'
      providerId: 'zen',
      zenBaseUrl: 'http://localhost:20128/v1',
      zenModel: 'bot-zap',
      zenSendSamplingParams: false,
      apiKeyInput: '',
      dashboardEnabled: true,
    },
  },
};

export function getVisibleAuditEntry(entry) {
  if (!appState.activity.sanitize || !entry) return entry;
  if (!sanitizedAuditEntries.has(entry)) {
    sanitizedAuditEntries.set(entry, sanitizeAuditEntry(entry));
  }
  return sanitizedAuditEntries.get(entry);
}

export function formatTimeShort(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('pt-BR', { hour12: false });
}

export function formatDuration(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '—';
  const totalSec = Math.floor(num / 1000);
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatMs(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return '—';
  const n = Math.max(0, Math.round(Number(ms)));
  if (n < 1000) return `${n} ms`;
  return `${(n / 1000).toFixed(1)} s`;
}

export function getProcessStateMeta(processState) {
  switch (processState) {
    case 'running':
      return { label: 'Rodando', tone: 'status-ok', badge: 'badge-ok' };
    case 'starting':
      return { label: 'Iniciando', tone: 'status-info', badge: 'badge-info' };
    case 'stopping':
      return { label: 'Parando', tone: 'status-warn', badge: 'badge-amber' };
    case 'blocked-lock':
      return { label: 'Bloqueado (Lock)', tone: 'status-error', badge: 'badge-error' };
    case 'force-stopped':
      return { label: 'Encerrado à força', tone: 'status-warn', badge: 'badge-amber' };
    case 'crashed':
    case 'failed':
      return { label: 'Falhou', tone: 'status-error', badge: 'badge-error' };
    default:
      return { label: 'Parado', tone: 'status-neutral', badge: 'badge-neutral' };
  }
}

export function getWaStateMeta(waState) {
  switch (waState) {
    case 'online':
      return { label: 'Conectado', tone: 'status-ok', badge: 'badge-ok' };
    case 'qr-required':
      return { label: 'Aguardando QR', tone: 'status-info', badge: 'badge-info' };
    case 'auth-loaded-waiting-open':
      return { label: 'Autenticando…', tone: 'status-info', badge: 'badge-info' };
    case 'connecting':
      return { label: 'Conectando', tone: 'status-info', badge: 'badge-info' };
    case 'reconnecting':
      return { label: 'Reconectando', tone: 'status-warn', badge: 'badge-amber' };
    case 'logged-out':
      return { label: 'Desvinculado', tone: 'status-error', badge: 'badge-error' };
    case 'offline':
    case 'idle':
    default:
      return { label: 'Desconectado', tone: 'status-neutral', badge: 'badge-neutral' };
  }
}

export function clearChildren(el) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

export function createEl(tag, options = {}, children = []) {
  const el = document.createElement(tag);
  if (options.className) el.className = options.className;
  if (options.id) el.id = options.id;
  if (options.text !== undefined) el.textContent = String(options.text);
  if (options.type) el.type = options.type;
  if (options.title) el.title = options.title;
  if (options.attrs) {
    for (const [k, v] of Object.entries(options.attrs)) {
      if (v !== undefined && v !== null) el.setAttribute(k, String(v));
    }
  }
  const childList = Array.isArray(children) ? children : [children];
  for (const ch of childList) {
    if (ch == null) continue;
    if (typeof ch === 'string' || typeof ch === 'number') {
      el.appendChild(document.createTextNode(String(ch)));
    } else {
      el.appendChild(ch);
    }
  }
  return el;
}
