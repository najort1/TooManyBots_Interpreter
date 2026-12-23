// Normalização dos eventos e sanitização usada nas visualizações e na exportação.

const VALID_AUDIT_CATEGORIES = new Set([
  'connection', 'world', 'market', 'economy', 'chaos',
  'news', 'self-heal', 'memory', 'persona', 'challenge',
  'restock', 'birthday', 'llm', 'queue', 'system',
]);

const VALID_AUDIT_LEVELS = new Set(['ok', 'info', 'warn', 'error']);
const NSFW_CONTENT_RE = /\b(nsfw|porn|xxx|erotic|explicit|nude|hentai|gore)\b/i;
const CONVERSATION_KEYS_RE = /^(messageText|rawMessage|quotedText|conversation|chatHistory|transcript|prompt|completion|replyText|caption|body|creds|authState|privateKey|password|cookie)$/i;
const SENSITIVE_META_KEYS_RE = /^(token|secret|password|apikey|api_key|authorization|bearer|jwt|cookie|creds|authState|privateKey|phone|phoneNumber)$/i;

const PERSONAL_JID_INLINE_RE = /\b([A-Za-z0-9._-]{1,64})(?::\d+)?@(s\.whatsapp\.net|lid|c\.us)\b/gi;
const GROUP_JID_INLINE_RE = /\b([A-Za-z0-9._-]{1,64})@(g\.us)\b/gi;
const JID_RE = /^[A-Za-z0-9._-]+(?::\d+)?@(g\.us|s\.whatsapp\.net|lid|c\.us)$/i;
const BAILEYS_7_QR_URI_RE = /https?:\/\/wa\.me\/settings\/linked_devices#[^\s"'<>]+/gi;
const BAILEYS_QR_RE = /\b[12]@[A-Za-z0-9+/=_-]{8,}(?:,[A-Za-z0-9+/=_-]{4,})+(?![A-Za-z0-9+/=_-])/g;
const BAILEYS_REF_SEGMENTS_RE = /\b[A-Za-z0-9+/=_-]{16,}(?:,[A-Za-z0-9+/=_-]{12,}){2,}(?![A-Za-z0-9+/=_-])/g;
const BAILEYS_PAIR_TWO_SEGMENTS_RE = /\b[A-Za-z0-9+/=_-]{20,},[A-Za-z0-9+/=_-]{20,}(?![A-Za-z0-9+/=_-])/g;
const WIN_USER_HOME_WITH_SEP_RE = /[A-Za-z]:\\+Users\\+[^\\/"'\r\n]+(?=\\)/gi;
const POSIX_SLASH_WIN_USER_HOME_WITH_SEP_RE = /[A-Za-z]:\/+Users\/+[^\\/"'\r\n]+(?=\/)/gi;
const POSIX_USER_HOME_WITH_SEP_RE = /\/(?:Users|home)\/[^\/"'\r\n]+(?=\/)/g;
const WIN_USER_HOME_RE = /[A-Za-z]:\\+Users\\+[^\\/"'\r\n,;()[\]{}]+/gi;
const POSIX_SLASH_WIN_USER_HOME_RE = /[A-Za-z]:\/+Users\/+[^\\/"'\r\n,;()[\]{}]+/gi;
const POSIX_USER_HOME_RE = /\/(?:Users|home)\/[^\/"'\r\n,;()[\]{}]+/g;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}\b/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g;
const API_KEY_PREFIX_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})\b/g;
const SECRET_KV_RE = /\b(api[_-]?key|token|secret|password|authorization)\s*([:=])\s*([^\s,;]+)/gi;
const PHONE_E164_RE = /\+\d[\d\s().-]{7,18}\d\b/g;
const PHONE_BARE_RE = /\b55\d{10,11}\b/g;

let _auditSeq = 0;

function nextAuditId(ts) {
  _auditSeq = (_auditSeq + 1) % 1_000_000;
  return `${ts}-${_auditSeq}`;
}

function redactPersonalLocal(local) {
  const s = String(local || '');
  if (s.length <= 2) return '***';
  if (s.length <= 4) return `…${s.slice(-1)}`;
  const keepTail = Math.min(4, Math.floor(s.length / 2));
  return `…${s.slice(-keepTail)}`;
}

export function truncateJid(jid, head = 4, tail = 8) {
  const s = String(jid || '').trim();
  if (!s) return '';
  const at = s.indexOf('@');
  const domain = at > 0 ? s.slice(at) : '';
  const local = at > 0 ? s.slice(0, at) : s;
  if (/^@(s\.whatsapp\.net|lid|c\.us)$/i.test(domain)) {
    return `${redactPersonalLocal(local)}${domain}`;
  }
  if (local.length <= head + tail) return s;
  return `…${local.slice(-tail)}${domain}`;
}

export function sanitizeText(value, { maxLength = 500, redactHome } = {}) {
  if (value == null) return '';
  let text = String(value);
  text = text.replace(BAILEYS_7_QR_URI_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_QR_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_REF_SEGMENTS_RE, '[QR_REDACTED]');
  text = text.replace(BAILEYS_PAIR_TWO_SEGMENTS_RE, '[QR_REDACTED]');
  text = text.replace(BEARER_RE, 'Bearer [REDACTED]');
  text = text.replace(JWT_RE, '[REDACTED_JWT]');
  text = text.replace(API_KEY_PREFIX_RE, '[REDACTED_KEY]');
  text = text.replace(SECRET_KV_RE, '$1$2[REDACTED]');
  if (redactHome) text = redactHome(text);
  text = text.replace(WIN_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(POSIX_SLASH_WIN_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(POSIX_USER_HOME_WITH_SEP_RE, '<USER_HOME>');
  text = text.replace(WIN_USER_HOME_RE, '<USER_HOME>');
  text = text.replace(POSIX_SLASH_WIN_USER_HOME_RE, '<USER_HOME>');
  text = text.replace(POSIX_USER_HOME_RE, '<USER_HOME>');
  text = text.replace(PERSONAL_JID_INLINE_RE, (full) => truncateJid(full));
  text = text.replace(GROUP_JID_INLINE_RE, (full) => truncateJid(full));
  text = text.replace(PHONE_E164_RE, '[REDACTED_PHONE]');
  text = text.replace(PHONE_BARE_RE, '[REDACTED_PHONE]');
  if (maxLength > 0 && text.length > maxLength) {
    text = `${text.slice(0, maxLength - 1)}…`;
  }
  return text;
}

export function sanitizeScope(scope, { redactHome } = {}) {
  const raw = String(scope ?? '').trim();
  if (!raw) return null;
  if (JID_RE.test(raw)) {
    return truncateJid(raw);
  }
  return sanitizeText(raw, { maxLength: 120, redactHome }) || null;
}

function hasUnsafeAuditPayload(value, depth = 0, seen = new Set()) {
  if (value == null || depth > 5) return false;
  if (typeof value === 'string') {
    return NSFW_CONTENT_RE.test(value);
  }
  if (typeof value !== 'object') return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeAuditPayload(item, depth + 1, seen));
  }

  for (const [key, val] of Object.entries(value)) {
    if (NSFW_CONTENT_RE.test(key)) return true;
    if (CONVERSATION_KEYS_RE.test(key) && val != null && (typeof val !== 'string' || val.trim())) {
      return true;
    }
    if (hasUnsafeAuditPayload(val, depth + 1, seen)) return true;
  }
  return false;
}

export function sanitizeMetaValue(value, depth = 0, redactHome) {
  if (value == null) return null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return sanitizeText(value, { maxLength: 300, redactHome });
  if (depth >= 3) return null;

  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeMetaValue(item, depth + 1, redactHome));
  }

  if (typeof value === 'object') {
    const entries = [];
    for (const [key, val] of Object.entries(value)) {
      if (entries.length >= 20) break;
      const safeKey = String(key || '').trim();
      if (!safeKey) continue;
      const sanitized = SENSITIVE_META_KEYS_RE.test(safeKey)
        ? '[REDACTED]'
        : sanitizeMetaValue(val, depth + 1, redactHome);
      entries.push([sanitizeText(safeKey, { maxLength: 300, redactHome }), sanitized]);
    }
    return entries.length > 0 ? Object.fromEntries(entries) : null;
  }

  return sanitizeText(String(value), { maxLength: 200, redactHome });
}

export function normalizeAuditEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;

  const ts = Number.isFinite(Number(entry.ts)) && Number(entry.ts) > 0
    ? Math.trunc(Number(entry.ts))
    : Date.now();
  const rawCategory = String(entry.category || 'system').trim();
  const rawLevel = String(entry.level || 'info').trim();
  const rawCode = entry.code ?? entry.meta?.code ?? entry.detail?.code ?? entry.detail?.reason;
  const rawMeta = entry.meta !== undefined ? entry.meta : entry.detail;
  const meta = rawMeta != null && typeof rawMeta !== 'object' ? { value: String(rawMeta) } : rawMeta;

  return {
    id: String(entry.id ?? '').trim() || nextAuditId(ts),
    ts,
    category: VALID_AUDIT_CATEGORIES.has(rawCategory) ? rawCategory : 'system',
    level: VALID_AUDIT_LEVELS.has(rawLevel) ? rawLevel : 'info',
    kind: String(entry.kind ?? '').trim(),
    scope: String(entry.scope ?? '').trim() || null,
    ok: entry.ok == null ? null : Boolean(entry.ok),
    code: String(rawCode ?? '').trim() || null,
    meta: meta ?? null,
  };
}

export function sanitizeAuditEntry(entry, { redactHome } = {}) {
  if (hasUnsafeAuditPayload(entry)) return null;
  const normalized = normalizeAuditEntry(entry);
  if (!normalized) return null;
  return {
    ...normalized,
    id: sanitizeText(normalized.id, { maxLength: 80, redactHome }).trim(),
    kind: sanitizeText(normalized.kind, { maxLength: 64, redactHome }).trim(),
    scope: sanitizeScope(normalized.scope, { redactHome }),
    code: sanitizeText(normalized.code, { maxLength: 64, redactHome }).trim() || null,
    meta: sanitizeMetaValue(normalized.meta, 0, redactHome),
  };
}
