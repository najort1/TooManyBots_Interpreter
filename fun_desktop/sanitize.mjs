/**
 * Sanitização defensiva para exportação/cópia no processo principal (Main Process).
 * Remove segredos, tokens Bearer/JWT, JIDs, telefones, caminhos com nome de usuário
 * do Windows/Linux/macOS e payloads de QR antes de gravar na área de transferência.
 */

import os from 'node:os';
import { sanitizeAuditEntry } from '../fun/runtimeControl.js';

const SECRET_ENV_NAMES = [
  'ZEN_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'OLLAMA_API_KEY',
  'LMSTUDIO_API_KEY',
  'GEMINI_API_KEY',
  'FUN_DASHBOARD_API_KEY',
  'JOB_TOKEN_SECRET',
  'METERED_API_KEY',
  'YOUTUBE_API_KEY',
  'TENOR_API_KEY',
];

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildHomeDirPatterns() {
  const rawHome = typeof os.homedir === 'function' ? String(os.homedir() || '').trim() : '';
  if (!rawHome || rawHome.length <= 1) return [];
  const variants = new Set([
    rawHome,
    rawHome.replace(/\\/g, '/'),
    rawHome.replace(/\\/g, '\\\\'),
  ]);
  const sorted = Array.from(variants)
    .filter((v) => v && v.length > 1)
    .sort((a, b) => b.length - a.length);
  const flags = process.platform === 'win32' ? 'gi' : 'g';
  return sorted.map((v) => new RegExp(escapeRegExp(v), flags));
}

const HOME_DIR_PATTERNS = buildHomeDirPatterns();

export function scrubSensitiveText(input) {
  let text = String(input ?? '');
  if (!text) return '';

  // Remove URI de pareamento Baileys 7.0.2 e payloads 1@/2@ ou blocos/linhas de QR code
  text = text.replace(/https?:\/\/wa\.me\/settings\/linked_devices#[^\s"'<>]+/gi, '[QR_REDACTED]');
  text = text.replace(/\b[12]@[A-Za-z0-9+/=,_.-]{20,}/g, '[QR-OCULTADO]');
  text = text.replace(/\b[12]@[A-Za-z0-9+/=_-]{3,}(?:,[A-Za-z0-9+/=_-]{3,})+/g, '[QR-OCULTADO]');
  text = text.replace(/"qr"\s*:\s*"[^"]*"/gi, '"qr":"[OCULTADO]"');
  text = text.replace(/"modules"\s*:\s*"[01]{40,}"/gi, '"modules":"[OCULTADO]"');

  // Bearer e JWT
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [REDACTED]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[JWT-REDACTED]');

  // Chaves de API comuns (sk-..., AIza..., ghp_..., or-..., etc.)
  text = text.replace(/\b(sk-[A-Za-z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9]{16,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/g, '[API-KEY-REDACTED]');

  // Atribuições de variáveis secretas (.env / logs)
  const envPattern = new RegExp(`(${SECRET_ENV_NAMES.join('|')})\\s*[:=]\\s*[^\\s\\r\\n"']+`, 'gi');
  text = text.replace(envPattern, '$1=[REDACTED]');

  // JIDs pessoais (@s.whatsapp.net, @lid, @c.us)
  text = text.replace(/\b[\w.+-]+@(s\.whatsapp\.net|lid|c\.us)\b/gi, '[CONTATO-OCULTADO]');

  // JIDs de grupo (@g.us) — preserva apenas últimos 4 dígitos antes de @g.us
  text = text.replace(/\b([A-Za-z0-9_-]{5,})@g\.us\b/gi, (_m, local) => `…${local.slice(-4)}@g.us`);

  // Telefones prováveis (+E.164, formatos com separadores/DDD ou 55 + DDD + número)
  text = text.replace(/(?<!\w)\+\d{1,3}[\s.-]?\(?\d{2,3}\)?[\s.-]?\d{4,5}[\s.-]?\d{4}(?!\w)/g, '[TEL-OCULTADO]');
  text = text.replace(/(?<!\w)\(?\d{2,3}\)?[\s.-]\d{4,5}[\s.-]\d{4}(?!\w)/g, '[TEL-OCULTADO]');
  text = text.replace(/\b55\d{10,11}\b/g, '[TEL-OCULTADO]');

  // Caminhos com nome de usuário (os.homedir exato + Windows bruto/escapado/POSIX incluindo espaços)
  for (const homeRe of HOME_DIR_PATTERNS) {
    text = text.replace(homeRe, '<USER_HOME>');
  }
  text = text.replace(/[A-Za-z]:\\+Users\\+[^\\/"'\r\n]+/gi, '<USER_HOME>');
  text = text.replace(/[A-Za-z]:\/+Users\/+[^\\/"'\r\n]+/gi, '<USER_HOME>');
  text = text.replace(/\/(?:Users|home)\/[^\/"'\r\n]+/g, '<USER_HOME>');

  return text;
}

export function sanitizeAuditEntryForExport(rawEntry) {
  const entry = sanitizeAuditEntry(rawEntry);
  if (!entry) return null;
  const ts = entry.ts ? new Date(Number(entry.ts)).toISOString() : new Date().toISOString();
  const level = String(entry.level || 'info').toUpperCase();
  const category = String(entry.category || 'system');
  const kind = scrubSensitiveText(entry.kind);
  const code = entry.code ? scrubSensitiveText(String(entry.code)) : '';
  const scope = entry.scope ? scrubSensitiveText(String(entry.scope)) : '';
  const summary = rawEntry.summary ? scrubSensitiveText(String(rawEntry.summary)) : '';
  const metaSource = entry.meta;
  let detailStr = '';
  if (metaSource != null) {
    try {
      const raw = typeof metaSource === 'string' ? metaSource : JSON.stringify(metaSource);
      detailStr = scrubSensitiveText(raw);
    } catch {
      detailStr = '';
    }
  }
  return `[${ts}] [${level}] [${category}] ${kind}${code ? ` [${code}]` : ''}${scope ? ` (${scope})` : ''}${summary ? ` - ${summary}` : ''}${detailStr ? ` | ${detailStr}` : ''}`;
}

export function buildFallbackSanitizedReport({ state, entries = [], diagnostics = null } = {}) {
  const lines = [];
  lines.push('=== Central Fun — Relatório Operacional Sanitizado ===');
  lines.push(`Gerado em: ${new Date().toISOString()}`);
  lines.push(`Modo Demonstração: ${state?.demo ? 'Sim' : 'Não'}`);
  lines.push('');

  lines.push('--- Estado do Processo & WhatsApp ---');
  lines.push(`Processo: ${state?.processState || 'desconhecido'} (fase: ${state?.phase || '—'})`);
  lines.push(`WhatsApp: ${state?.waState || 'desconhecido'} | Auth salva: ${state?.hasSavedAuth ? 'Sim' : 'Não'}`);
  lines.push(`Dashboard 3D: ${state?.dashboard?.started ? 'Ativo' : 'Inativo'}`);
  if (state?.exitCode !== null && state?.exitCode !== undefined) {
    lines.push(`Última saída: código ${state.exitCode} (${state.exitOutcome || '—'})`);
  }
  if (state?.error) {
    lines.push(`Erro recente: ${scrubSensitiveText(String(state.error?.message || state.error))}`);
  }

  if (state?.snapshot) {
    const snap = state.snapshot;
    lines.push('');
    lines.push('--- Telemetria ---');
    const cmdQ = snap.queues?.command || {};
    const outQ = snap.queues?.output || {};
    lines.push(`Fila de comandos: ${cmdQ.totalQueued || 0} na fila, ${cmdQ.totalRunning || 0} em execução, ${cmdQ.totalCompleted || 0} concluídos, ${cmdQ.totalFailed || 0} falhas`);
    lines.push(`Fila de saída: ${outQ.queued || 0} na fila, ${outQ.sent || 0} enviadas, ${outQ.failed || 0} falhas`);
    if (snap.llm?.invent) {
      lines.push(`IA (invent): total ${snap.llm.invent.total || 0}, zen ${snap.llm.invent.zen || 0}, template ${snap.llm.invent.template || 0}`);
    }
    if (Array.isArray(snap.groups)) {
      lines.push(`Grupos monitorados: ${snap.groups.length}`);
    }
  }

  if (diagnostics) {
    lines.push('');
    lines.push('--- Diagnóstico ---');
    if (diagnostics.local?.summary) {
      const s = diagnostics.local.summary;
      lines.push(`Local: ${s.ok || 0} OK, ${s.warn || 0} Avisos, ${s.fail || 0} Falhas`);
    }
    if (Array.isArray(diagnostics.local?.items)) {
      for (const item of diagnostics.local.items) {
        lines.push(`- [${String(item.status || 'info').toUpperCase()}] ${item.title}: ${scrubSensitiveText(item.summary || '')}`);
      }
    }
    if (diagnostics.llm) {
      lines.push(`Teste IA ao vivo: [${String(diagnostics.llm.status || 'unverified').toUpperCase()}] ${scrubSensitiveText(diagnostics.llm.summary || '')}`);
    }
  }

  if (Array.isArray(entries) && entries.length > 0) {
    lines.push('');
    lines.push(`--- Atividade Recente (${entries.length} eventos) ---`);
    for (const entry of entries.slice(-60)) {
      const formatted = sanitizeAuditEntryForExport(entry);
      if (formatted) lines.push(formatted);
    }
  }

  return scrubSensitiveText(lines.join('\n'));
}
