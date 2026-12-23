/**
 * Pauta conversacional do Jornal das 23:59.
 *
 * A edição lê mensagens elegíveis do próprio grupo, em ordem cronológica. A
 * seleção garante cobertura do dia inteiro mesmo em grupos muito ativos: cada
 * faixa temporal conserva abertura, desenvolvimento e encerramento em vez de
 * despejar apenas as mensagens mais recentes no contexto da LLM.
 */

import { ACHIEVEMENTS, ACHIEVEMENT_RARITIES } from '../../constants.js';
import { jidLocalPart } from '../../utils/identity.js';
import { looksSensitiveJournalText } from './journalMessagePolicy.js';

const DAY_MS = 24 * 60 * 60_000;
const QUOTE_MAX = 3;
const ACHIEVEMENT_HIGHLIGHTS_MAX = 5;

/** Pool editorial (quadro de citações + prompt): curadoria pequena e determinística. */
const EDITORIAL_QUOTE_MAX = 3;
const EDITORIAL_MIN_CHARS = 8;
const EDITORIAL_MAX_CHARS = 220;
/** Teto de linhas completas de lore no prompt do jornal (nunca corta um fato no meio). */
const EDITORIAL_LORE_MAX_CHARS = 1400;

function safeArray(value) {
  return Array.isArray(value) ? value : [];
}

function safeCall(fn, ...args) {
  try {
    return typeof fn === 'function' ? fn(...args) : null;
  } catch {
    return null;
  }
}

function cleanText(value, maxChars = 400) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, maxChars);
}

function firstName(value) {
  const raw = String(value || '').trim();
  return raw.split(/\s+/)[0] || '?';
}

function nameFor(message, getContactDisplayName) {
  if (message.source === 'bot') return 'Bot';
  try {
    const name = getContactDisplayName?.(message.authorJid);
    if (name) return firstName(name);
  } catch {
    // fallback below
  }
  return firstName(String(message.authorJid || '').split('@')[0]);
}

function makeDayFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function makePartsFormatter(timeZone) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

function offsetMsAtSec(sec, partsFormatter) {
  const parts = partsFormatter.formatToParts(new Date(sec * 1000));
  const y = Number(parts.find((p) => p.type === 'year')?.value);
  const m = Number(parts.find((p) => p.type === 'month')?.value);
  const d = Number(parts.find((p) => p.type === 'day')?.value);
  const h = (Number(parts.find((p) => p.type === 'hour')?.value) || 0) % 24;
  const min = Number(parts.find((p) => p.type === 'minute')?.value) || 0;
  const s = Number(parts.find((p) => p.type === 'second')?.value) || 0;
  return Date.UTC(y, m - 1, d, h, min, s) - sec * 1000;
}

export function previousDayCutoffInTimeZone(now = Date.now(), timeZone = 'America/Sao_Paulo') {
  const nowMs = Number(now) || Date.now();
  const segments = daySegmentsInTimeZone(nowMs, timeZone);
  const current = segments.find((seg) => seg.since <= nowMs && nowMs < seg.until) || segments[0];
  return Math.min(nowMs, current.since - 1);
}

export function daySegmentsInTimeZone(now = Date.now(), timeZone = 'America/Sao_Paulo') {
  const nowMs = Number(now) || Date.now();
  const date = new Date(nowMs);
  try {
    const dayFormatter = makeDayFormatter(timeZone);
    const partsFormatter = makePartsFormatter(timeZone);
    const dayStr = dayFormatter.format(date);
    const [year, month, day] = dayStr.split('-').map(Number);
    const utcMidnightMs = Date.UTC(year, month - 1, day);
    const utcNextMidnightMs = Date.UTC(year, month - 1, day + 1);
    const minSec = Math.floor(utcMidnightMs / 1000) - 18 * 3600;
    const maxSec = Math.floor(utcNextMidnightMs / 1000) + 18 * 3600;

    // 5 âncoras espaçadas de 15h cobrem [utcMidnight - 18h, utcNextMidnight + 18h] (60h)
    const anchors = [0, 1, 2, 3, 4].map((i) => minSec + i * 15 * 3600);
    const anchorOffsets = anchors.map((sec) => offsetMsAtSec(sec, partsFormatter));
    const transitionsMs = [];
    for (let i = 0; i < 4; i += 1) {
      if (anchorOffsets[i] === anchorOffsets[i + 1]) continue;
      let lo = anchors[i];
      let hi = anchors[i + 1];
      const offLo = anchorOffsets[i];
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (offsetMsAtSec(mid, partsFormatter) !== offLo) {
          hi = mid;
        } else {
          lo = mid + 1;
        }
      }
      transitionsMs.push(lo * 1000);
    }

    const boundaries = [minSec * 1000, ...transitionsMs, maxSec * 1000];
    const segments = [];
    for (let i = 0; i < boundaries.length - 1; i += 1) {
      const a = boundaries[i];
      const b = boundaries[i + 1];
      const off = offsetMsAtSec(Math.floor(a / 1000), partsFormatter);
      const s = Math.max(a, utcMidnightMs - off);
      const u = Math.min(b, utcNextMidnightMs - off);
      if (s < u) {
        if (segments.length > 0 && segments[segments.length - 1].until === s) {
          segments[segments.length - 1].until = u;
        } else {
          segments.push({ since: s, until: u });
        }
      }
    }

    return segments;
  } catch {
    const start = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    return [{ since: start, until: start + DAY_MS }];
  }
}

export function dayBoundsInTimeZone(now = Date.now(), timeZone = 'America/Sao_Paulo') {
  const segments = daySegmentsInTimeZone(now, timeZone);
  return { since: segments[0].since, until: segments[segments.length - 1].until };
}

function sampleChronologically(messages, maxMessages) {
  if (messages.length <= maxMessages) return messages;
  const selected = [];
  const segmentCount = Math.min(12, maxMessages);
  const perSegment = Math.max(1, Math.floor(maxMessages / segmentCount));

  for (let segment = 0; segment < segmentCount; segment += 1) {
    const start = Math.floor((segment * messages.length) / segmentCount);
    const end = Math.floor(((segment + 1) * messages.length) / segmentCount);
    const segmentMessages = messages.slice(start, end);
    if (!segmentMessages.length) continue;
    const step = Math.max(1, Math.floor(segmentMessages.length / perSegment));
    for (let index = 0; index < segmentMessages.length && selected.length < maxMessages; index += step) {
      selected.push(segmentMessages[index]);
    }
  }

  return [...new Map(selected.map((message) => [message.messageId, message])).values()]
    .sort((a, b) => a.occurredAt - b.occurredAt)
    .slice(0, maxMessages);
}

function capConversation(messages, maxChars) {
  const lines = [];
  let used = 0;
  for (const message of messages) {
    const line = `[${message.hour}] ${message.name}: ${message.text}`;
    if (used + line.length + 1 > maxChars && lines.length) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * Normalização EXATA da fala-fonte: NFC, caixa e espaços, preservando a
 * pontuação interna E final. "Não espera." NÃO casa "Não, espera.".
 * Wrappers externos (aspas, marcadores de lista) são removidos na borda do
 * parser (`stripExternalQuoteWrappers`), nunca aqui.
 */
export function normalizeEditorialText(value) {
  return String(value || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripExternalQuoteWrappers(value) {
  return String(value || '')
    .trim()
    .replace(/^[“”„«»"'`]+/, '')
    .replace(/[“”„«»"'`]+$/, '')
    .trim();
}

export function normalizeEditorialName(value) {
  return String(value || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Nome exibível do autor. `nameFor` cai no local part do JID quando não existe
 * nome de contato — assinatura puramente numérica/JID cru nunca vira autor no
 * quadro (vetado antes do ranking, na validação e no fallback).
 */
export function isSafeEditorialName(value) {
  const name = String(value || '').trim();
  if (!name || name === '?' || name === 'Bot') return false;
  if (name.includes('@')) return false;
  if (/^\+?\d[\d\s.-]*$/.test(name)) return false;
  if (/\d{6,}/.test(name)) return false;
  const letters = name.match(/\p{L}/gu) || [];
  return letters.length >= 2;
}

/**
 * Pool de citações do quadro editorial. Campo ausente (chamadas diretas e
 * fixtures anteriores à separação dos pools) cai nas `quotes` legadas por
 * compatibilidade defensiva; campo PRESENTE e vazio nunca reintroduz o legado.
 */
export function resolveEditorialQuotes(conversation) {
  if (Array.isArray(conversation?.editorialQuotes)) return conversation.editorialQuotes;
  if (Array.isArray(conversation?.quotes)) return conversation.quotes;
  return [];
}

// Blocos separados por espaço evitam que a regex reparticione a mesma sequência de k's.
const TRIVIAL_EDITORIAL_TEXT = /^(?:k{2,}(?:\s+k+)*|(?:sim|não|nao|ok|okay|blz|beleza|vlw|valeu|oi+|ol[aá]|bom dia|boa tarde|boa noite|boa|top|show|kkj?|rs+|ha(?:ha)+|he(?:he)+|e+|ah+|uh+)[.!?…\s]*)$/i;
const LINK_PATTERN = /\bhttps?:\/\/[^\s]+/gi;
const RAW_NUMBER_JID = /@\d{8,20}\b/;
const RAW_JID_TEXT = /\b\d{8,20}@(?:s\.whatsapp\.net|lid|g\.us|c\.us)\b/i;
const JUNK_LINK_HOSTS = /(?:^|\.)(?:wa\.me|chat\.whatsapp\.com|bit\.ly|t\.co|tinyurl\.com|linktr\.ee|cutt\.ly|encurtador\.com)$/i;

const CONTENT_STOPWORDS = new Set([
  'aqui', 'ainda', 'algum', 'alguma', 'antes', 'aquilo', 'assim', 'até', 'ate', 'bem', 'cada',
  'com', 'como', 'daqui', 'dela', 'dele', 'depois', 'essa', 'esse', 'esta', 'este', 'eu', 'foi',
  'isso', 'isto', 'já', 'ja', 'mais', 'mas', 'mesmo', 'muito', 'nada', 'não', 'nao', 'nem',
  'num', 'numa', 'onde', 'outra', 'outro', 'para', 'pela', 'pelo', 'por', 'porque', 'qual',
  'quando', 'que', 'quem', 'se', 'sem', 'ser', 'seu', 'sua', 'são', 'sao', 'só', 'so', 'também',
  'tambem', 'tem', 'tipo', 'todo', 'toda', 'um', 'uma', 'vai', 'vou', 'você', 'voce',
  'vocês', 'voces', 'então', 'entao', 'coisa', 'hoje', 'agora', 'cara', 'gente',
  // saudações/despedidas e vocativos: presença não é conteúdo editorial
  'noite', 'tarde', 'pessoal', 'galera', 'amigos', 'mundo', 'povo', 'todos', 'todas',
]);

function contentWordCount(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const unique = new Set();
  for (const word of words) {
    if (word.length < 3) continue;
    if (CONTENT_STOPWORDS.has(word)) continue;
    unique.add(word);
  }
  return unique.size;
}

function linkLooksIdentifierBearing(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl));
    if (JUNK_LINK_HOSTS.test(parsed.hostname.toLowerCase())) return true;
    const query = parsed.search.toLowerCase();
    if (/(?:^|[?&])(?:si|igshid|fbclid|gclid|token|utm_[a-z]+)=/.test(query)) return true;
    for (const value of parsed.searchParams.values()) {
      if (/^[A-Za-z0-9_-]{16,}$/.test(value)) return true;
    }
    if (/(?:^|\/)[A-Za-z0-9_-]{20,}(?:\/|$)/.test(parsed.pathname)) return true;
    return false;
  } catch {
    // URL malformada: não arrisca vazar identificador.
    return true;
  }
}

function safeNameForJid(jid, getContactDisplayName) {
  const display = String(safeCall(getContactDisplayName, jid) || '').trim();
  return isSafeEditorialName(display) ? display : '';
}

/**
 * Troca `@<digitos>` pelo nome legível SÓ quando a menção está atestada pela
 * metadata da própria mensagem (`mentionedJids`). A tabela de aliases é montada
 * exclusivamente no loop de `mentionedJids` — local do JID original, JID
 * canônico (`resolve`) e PN (`getPn`) saem dessa MESMA entrada. Não há resolução
 * de identidade/contato dentro do `replace`: dígito livre que não esteja na
 * tabela continua cru e a fala é rejeitada.
 *
 * A troca é uma REPRESENTAÇÃO EDITORIAL da fonte (não finge raw literal); o
 * restante do texto fica intacto.
 */
function materializeMentionText(message, { getContactDisplayName = null, identityMap = null } = {}) {
  const rawText = String(message?.text || '');
  if (!rawText) return null;

  const attested = new Map();
  for (const rawJid of Array.isArray(message?.mentionedJids) ? message.mentionedJids : []) {
    const jid = String(rawJid || '').trim();
    if (!jid) continue;
    const canonical = identityMap?.resolve?.(jid) || '';
    const pn = identityMap?.getPn?.(jid) || (canonical ? identityMap?.getPn?.(canonical) : '') || '';
    const locals = [...new Set([jidLocalPart(jid), jidLocalPart(canonical), jidLocalPart(pn)].filter(Boolean))];
    if (!locals.length) continue;
    const name =
      safeNameForJid(jid, getContactDisplayName) ||
      safeNameForJid(canonical, getContactDisplayName) ||
      safeNameForJid(pn, getContactDisplayName) ||
      '';
    if (!name) continue;
    for (const local of locals) attested.set(local, name);
  }

  if (!attested.size) {
    // Sem alias atestado: só passa texto que não carrega identificador cru.
    return RAW_NUMBER_JID.test(rawText) || RAW_JID_TEXT.test(rawText)
      ? null
      : { text: rawText, redactedMentions: false };
  }
  let redactedMentions = false;
  const materialized = rawText.replace(/@(\d{8,20})\b/g, (full, digits) => {
    const name = attested.get(digits);
    if (!name) return full;
    redactedMentions = true;
    return name;
  });
  if (RAW_NUMBER_JID.test(materialized) || RAW_JID_TEXT.test(materialized)) return null;
  return { text: materialized, redactedMentions };
}

function isEditorialQuoteCandidate(text) {
  const body = String(text || '').replace(/\s+/g, ' ').trim();
  if (body.length < EDITORIAL_MIN_CHARS || body.length > EDITORIAL_MAX_CHARS) return false;
  if (!/\p{L}/u.test(body)) return false;
  if (TRIVIAL_EDITORIAL_TEXT.test(body)) return false;
  if (looksSensitiveJournalText(body)) return false;
  if (RAW_NUMBER_JID.test(body) || RAW_JID_TEXT.test(body)) return false;

  const links = body.match(LINK_PATTERN) || [];
  if (links.length) {
    const withoutLinks = body.replace(LINK_PATTERN, ' ').replace(/\s+/g, ' ').trim();
    // link solto (sem texto próprio) não vira citação
    if (contentWordCount(withoutLinks) < 2) return false;
    if (links.some((link) => linkLooksIdentifierBearing(link))) return false;
  }

  // Frase curta passa; frase vazia de conteúdo não. O sinal é lexical, não
  // "pontuação + comprimento".
  return contentWordCount(body) >= 2;
}

function editorialScore(text) {
  const body = String(text || '');
  let score = contentWordCount(body) * 10;
  if (/\?/.test(body)) score += 2;
  if (/!/.test(body)) score += 1;
  score += Math.min(body.length, 200) / 400;
  return score;
}

/**
 * Pool editorial do dia: frases humanas curtas e não triviais, uma por autor,
 * em curadoria determinística. Não usa RNG nem classificador semântico.
 *
 * - Autor é canonicalizado SÓ neste pool (metadata `identityMap`), antes do
 *   dedupe 1-por-autor e da detecção de ambiguidade.
 * - Nome puramente numérico/JID cru nunca entra (veto antes do ranking).
 * - A mesma dupla canônica nome+frase dita por JIDs distintos é ambígua e sai
 *   ANTES do top-N, para o quadro não escolher um dos dois no escuro.
 */
export function selectEditorialQuotes(
  messages,
  { getContactDisplayName = null, identityMap = null } = {}
) {
  const candidates = [];
  for (const message of safeArray(messages)) {
    if (String(message?.source || '') !== 'human') continue;
    const materialized = materializeMentionText(message, { getContactDisplayName, identityMap });
    if (!materialized || !isEditorialQuoteCandidate(materialized.text)) continue;
    const canonicalAuthor = identityMap?.resolve?.(message.authorJid) || message.authorJid;
    const name =
      (isSafeEditorialName(message.name) ? String(message.name).trim() : '') ||
      safeNameForJid(canonicalAuthor, getContactDisplayName) ||
      safeNameForJid(message.authorJid, getContactDisplayName) ||
      '';
    if (!name) continue; // assinatura numérica/JID cru não vira autor do quadro
    candidates.push({
      ...message,
      name,
      authorJid: canonicalAuthor,
      text: materialized.text,
      redactedMentions: materialized.redactedMentions,
      score: editorialScore(materialized.text),
    });
  }

  const pairKeyOf = (candidate) =>
    `${normalizeEditorialName(candidate.name)}|${normalizeEditorialText(candidate.text)}`;
  const authorsByPair = new Map();
  for (const candidate of candidates) {
    const key = pairKeyOf(candidate);
    const authors = authorsByPair.get(key) || new Set();
    authors.add(String(candidate.authorJid || ''));
    authorsByPair.set(key, authors);
  }
  const unambiguous = candidates.filter(
    (candidate) => (authorsByPair.get(pairKeyOf(candidate))?.size || 0) <= 1
  );

  unambiguous.sort((left, right) => {
    if (right.score !== left.score) return right.score - left.score;
    const leftAt = Number(left.occurredAt) || 0;
    const rightAt = Number(right.occurredAt) || 0;
    if (leftAt !== rightAt) return leftAt - rightAt;
    return String(left.messageId || '').localeCompare(String(right.messageId || ''));
  });

  const authors = new Set();
  const quotes = [];
  for (const candidate of unambiguous) {
    if (authors.has(candidate.authorJid)) continue;
    authors.add(candidate.authorJid);
    quotes.push({
      name: candidate.name,
      authorJid: candidate.authorJid,
      text: candidate.text,
      messageId: candidate.messageId,
      mentionedJids: Array.isArray(candidate.mentionedJids) ? candidate.mentionedJids : [],
      redactedMentions: candidate.redactedMentions,
      score: candidate.score,
    });
    if (quotes.length >= EDITORIAL_QUOTE_MAX) break;
  }
  return quotes;
}

const DATED_FACT_LINE = /^-\s*\[data_do_fato=(\d{4}-\d{2}-\d{2})\]\s*(.+)$/;

/**
 * Lore compartilhada chega com regras imperativas ("Use a Lore ativamente")
 * pensadas para flavor/persona. No jornal ela é DADO opcional: remove
 * imperativos, wrappers e a interpretação de datas (que vira instrução do
 * jornal), preserva os fatos datados no formato real do produtor
 * (`- [data_do_fato=YYYY-MM-DD] ...`) e o `data_atual` como contexto.
 * Trabalha só com linhas inteiras: nunca corta um fato nem o clima no meio.
 */
export function sanitizeJournalLore(raw, maxChars = EDITORIAL_LORE_MAX_CHARS) {
  const lines = String(raw || '')
    .replace(/\r/g, '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  let dataAtual = '';
  const climate = [];
  const facts = [];
  let skippingRules = false;
  for (const line of lines) {
    if (/^<\/?group_lore>$/i.test(line)) continue;
    if (/^<\/?contexto_temporal_dos_fatos>$/i.test(line)) continue;
    const dataMatch = line.match(/^data_atual=(\d{4}-\d{2}-\d{2})$/i);
    if (dataMatch) {
      dataAtual = `data_atual=${dataMatch[1]}`;
      continue;
    }
    if (/^fuso=/i.test(line)) continue;
    // Interpretação de datas é instrução do jornal, não ordem herdada da lore.
    if (/^Interprete\s/i.test(line)) continue;
    if (/^Regras de uso da Lore:?$/i.test(line)) {
      skippingRules = true;
      continue;
    }
    if (skippingRules) {
      if (line.startsWith('-')) continue;
      skippingRules = false;
    }
    if (DATED_FACT_LINE.test(line)) {
      facts.push(line);
      continue;
    }
    if (/^Clima:/i.test(line)) {
      // Clima é contexto: entra inteiro ou fica de fora — nunca truncado.
      climate.push(line.replace(/^Clima:/i, 'Contexto (não é pauta):'));
      continue;
    }
    // Ordem/ruído sem data reconhecida não entra no prompt do jornal.
  }

  const limit = Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : Infinity;
  const selected = [];
  let used = 0;
  const pushWholeLine = (line) => {
    const cost = line.length + 1;
    if (used + cost > limit) return false;
    selected.push(line);
    used += cost;
    return true;
  };

  if (dataAtual) pushWholeLine(dataAtual);
  for (const line of climate) pushWholeLine(line);
  for (const fact of facts) {
    // Sob teto curto, fatos que não couberem são omitidos INTEIROS.
    if (!pushWholeLine(fact)) break;
  }
  return selected.join('\n').trim();
}

function selectQuotes(messages) {
  const scoreOf = (message) =>
    Number(/[!?]|kkk|rsrs|😂|🤣/i.test(message.text)) + Math.min(message.text.length / 120, 1);

  const candidates = messages
    .filter((message) => message.source === 'human')
    .filter((message) => message.text.length >= 18 && message.text.length <= 220)
    .filter((message) => !/^k{2,}|^(sim|não|nao|ok|blz|bom dia)$/i.test(message.text))
    .map((message) => ({ ...message, score: scoreOf(message) }))
    .sort((left, right) => right.score - left.score);

  const authors = new Set();
  const quotes = [];
  for (const candidate of candidates) {
    if (authors.has(candidate.authorJid)) continue;
    authors.add(candidate.authorJid);
    quotes.push({
      name: candidate.name,
      authorJid: candidate.authorJid,
      text: candidate.text,
      messageId: candidate.messageId,
      mentionedJids: Array.isArray(candidate.mentionedJids) ? candidate.mentionedJids : [],
      score: candidate.score,
    });
    if (quotes.length >= QUOTE_MAX) break;
  }
  return quotes;
}

function deriveMood(messages) {
  if (messages.length === 0) return 'silencioso';
  const text = messages.map((message) => message.text).join(' ').toLowerCase();
  const laughCount = (text.match(/\b(k{2,}|rsrs|haha|kkkkk?)\b|😂|🤣/g) || []).length;
  const tensionCount = (text.match(/\b(briga|treta|raiva|ódio|odio|mentira|absurdo|discussão|discussao)\b/g) || []).length;
  if (tensionCount >= 6) return 'movimentado';
  if (laughCount >= 8) return 'zoeiro';
  if (messages.length >= 90) return 'movimentado';
  return 'conversado';
}

function buildTimeline(messages) {
  if (!messages.length) return [];
  const blockCount = Math.min(4, Math.max(1, Math.ceil(messages.length / 25)));
  const blocks = [];
  for (let index = 0; index < blockCount; index += 1) {
    const start = Math.floor((index * messages.length) / blockCount);
    const end = Math.floor(((index + 1) * messages.length) / blockCount);
    const block = messages.slice(start, end);
    if (!block.length) continue;
    const names = [...new Set(block.map((message) => message.name).filter((name) => name !== 'Bot'))].slice(0, 4);
    blocks.push({
      hour: `${block[0].hour}–${block.at(-1).hour}`,
      messageCount: block.length,
      participants: names,
      sample: block.slice(0, 4).map((message) => ({ name: message.name, text: message.text })),
    });
  }
  return blocks;
}

function compactHistoricalThemes(snapshotRepository, scopeKey, now) {
  const previous = safeArray(
    safeCall(snapshotRepository?.listSnapshotsSince?.bind(snapshotRepository), scopeKey, now - 7 * DAY_MS, 7)
  );
  return previous
    .map((snapshot) => String(snapshot.payload?.mood || '').trim())
    .filter(Boolean)
    .slice(0, 3);
}

const HIGHLIGHT_RARITY_BOOST = Object.freeze({
  lendario: 5,
  epico: 4,
  raro: 3,
  incomum: 2,
  comum: 1,
});

function collectAchievementHighlights(
  achievementRepository,
  scopeKey,
  sinceMs,
  getContactDisplayName = null
) {
  if (
    !achievementRepository ||
    typeof achievementRepository.listUnlockedSince !== 'function' ||
    !scopeKey
  ) {
    return { totalUnlocked: 0, items: [], summary: '' };
  }

  const rows = safeArray(
    safeCall(
      achievementRepository.listUnlockedSince.bind(achievementRepository),
      String(scopeKey),
      Number(sinceMs) || 0,
      30
    )
  );
  if (!rows.length) {
    return { totalUnlocked: 0, items: [], summary: '' };
  }

  const enriched = [];
  for (const row of rows) {
    const def = ACHIEVEMENTS?.[row?.achievementId];
    if (!def || !row?.userJid) continue;
    const rarityKey = String(def.rarity || 'comum');
    const rarityMeta = ACHIEVEMENT_RARITIES?.[rarityKey] || { label: rarityKey, order: 1 };
    const rarityPriority =
      HIGHLIGHT_RARITY_BOOST[rarityKey] || Number(rarityMeta.order) || 1;
    const userName = nameFor(
      { source: 'human', authorJid: row.userJid },
      getContactDisplayName
    );
    enriched.push({
      userJid: String(row.userJid),
      userName,
      achievementId: def.id,
      name: def.name,
      icon: def.icon || '🏆',
      rarity: rarityKey,
      rarityLabel: rarityMeta.label || rarityKey,
      points: Number(def.points) || 0,
      isPioneer: Boolean(row.isPioneer),
      unlockedAt: Number(row.unlockedAt) || 0,
      _rarityPriority: rarityPriority,
    });
  }

  if (!enriched.length) {
    return { totalUnlocked: rows.length, items: [], summary: '' };
  }

  enriched.sort((a, b) => {
    if (b.isPioneer !== a.isPioneer) return b.isPioneer ? 1 : -1;
    if (b._rarityPriority !== a._rarityPriority) return b._rarityPriority - a._rarityPriority;
    if (b.points !== a.points) return b.points - a.points;
    return b.unlockedAt - a.unlockedAt;
  });

  const top = enriched.slice(0, ACHIEVEMENT_HIGHLIGHTS_MAX).map(({ _rarityPriority, ...rest }) => rest);
  const parts = top.map((item) => {
    const pioneerTag = item.isPioneer ? ' · Pioneiro' : '';
    return `${item.userName}: ${item.icon} ${item.name} (${item.rarityLabel}${pioneerTag})`;
  });
  const summary = `Conquistas de destaque do dia (${enriched.length}): ${parts.join(' | ')}`;

  return {
    totalUnlocked: enriched.length,
    items: top,
    summary,
  };
}

export function collectDayConversation({
  scopeKey,
  now = Date.now(),
  deps = {},
  timeZone = 'America/Sao_Paulo',
  getContactDisplayName = null,
  identityMap = null,
  readLimit = 1200,
  conversationMaxChars = 28_000,
}) {
  const nowMs = Number(now) || Date.now();
  const segments = daySegmentsInTimeZone(nowMs, timeZone);
  const bounds = { since: segments[0].since, until: segments[segments.length - 1].until };
  const scope = String(scopeKey || '');
  const cutoff = nowMs + 1;
  const activeSegments = segments
    .map((seg) => ({ since: seg.since, until: Math.min(seg.until, cutoff) }))
    .filter((seg) => seg.since < seg.until);

  let rawMessages = [];
  let totalMessageCount = 0;

  if (activeSegments.length <= 1) {
    const seg = activeSegments[0] || { since: bounds.since, until: Math.min(bounds.until, cutoff) };
    const query = {
      since: seg.since,
      until: seg.until,
      limit: readLimit,
    };
    const sampledResult = safeCall(
      deps.journalMessageRepository?.listSampledBetween?.bind(deps.journalMessageRepository),
      scope,
      query
    );
    rawMessages = safeArray(
      sampledResult?.messages ||
        safeCall(deps.journalMessageRepository?.listBetween?.bind(deps.journalMessageRepository), scope, query)
    );
    totalMessageCount =
      Number(
        sampledResult?.total ||
          safeCall(deps.journalMessageRepository?.countBetween?.bind(deps.journalMessageRepository), scope, query)
      ) || rawMessages.length;
  } else {
    const countFn = deps.journalMessageRepository?.countBetween?.bind(deps.journalMessageRepository);
    const listSampledFn = deps.journalMessageRepository?.listSampledBetween?.bind(deps.journalMessageRepository);
    const listFn = deps.journalMessageRepository?.listBetween?.bind(deps.journalMessageRepository);
    const safeReadLimit = Math.max(1, Math.floor(Number(readLimit) || 1200));

    if (typeof countFn === 'function') {
      const counts = activeSegments.map((seg) => Number(safeCall(countFn, scope, seg)) || 0);
      totalMessageCount = counts.reduce((sum, n) => sum + n, 0);
      const nonEmpty = counts.map((count, idx) => ({ idx, count })).filter((item) => item.count > 0);
      const quotas = new Array(activeSegments.length).fill(0);
      if (nonEmpty.length > 0) {
        let remaining = safeReadLimit;
        for (const item of nonEmpty) {
          if (remaining <= 0) break;
          quotas[item.idx] = 1;
          remaining -= 1;
        }
        if (remaining > 0) {
          const extraNeed = nonEmpty.reduce((sum, item) => sum + Math.max(0, item.count - 1), 0);
          if (extraNeed > 0) {
            let distributed = 0;
            for (const item of nonEmpty) {
              const share = Math.floor((remaining * Math.max(0, item.count - 1)) / extraNeed);
              quotas[item.idx] += share;
              distributed += share;
            }
            const leftover = remaining - distributed;
            if (leftover > 0) {
              const largest = nonEmpty.reduce((best, item) => (item.count > best.count ? item : best), nonEmpty[0]);
              quotas[largest.idx] += leftover;
            }
          }
        }
      }

      for (let i = 0; i < activeSegments.length; i += 1) {
        if (quotas[i] <= 0) continue;
        const query = { since: activeSegments[i].since, until: activeSegments[i].until, limit: quotas[i] };
        const sampledResult = safeCall(listSampledFn, scope, query);
        const segMsgs = safeArray(sampledResult?.messages || safeCall(listFn, scope, query));
        rawMessages.push(...segMsgs);
      }
    } else {
      const perSegLimit = Math.max(1, Math.floor(safeReadLimit / activeSegments.length));
      for (const seg of activeSegments) {
        const query = { since: seg.since, until: seg.until, limit: perSegLimit };
        const sampledResult = safeCall(listSampledFn, scope, query);
        const segMsgs = safeArray(sampledResult?.messages || safeCall(listFn, scope, query));
        rawMessages.push(...segMsgs);
        totalMessageCount += Number(sampledResult?.total ?? segMsgs.length) || 0;
      }
    }

    rawMessages = [...new Map(rawMessages.map((m) => [m.messageId, m])).values()].sort(
      (a, b) => (Number(a.occurredAt) || 0) - (Number(b.occurredAt) || 0) || String(a.messageId).localeCompare(String(b.messageId))
    );
  }
  const sampled = sampleChronologically(rawMessages, Math.max(20, Math.min(320, readLimit)));
  const messages = sampled.map((message) => ({
    ...message,
    name: nameFor(message, getContactDisplayName),
    hour: new Date(message.occurredAt).toLocaleTimeString('pt-BR', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }),
    text: cleanText(message.text, 400),
  })).filter((message) => message.text);

  const participants = [...new Set(messages.filter((message) => message.source === 'human').map((message) => message.authorJid))];
  const mood = deriveMood(messages);
  const quiet = totalMessageCount < 4;
  const quotes = selectQuotes(messages);
  // Pool editorial separado: o quadro de citações usa este; Destaque/coins/quiz
  // continuam lendo `quotes` (mesmos dados e ordem de antes).
  const editorialQuotes = selectEditorialQuotes(messages, { getContactDisplayName, identityMap });
  const achievements = collectAchievementHighlights(
    deps.achievementRepository,
    scope,
    bounds.since,
    getContactDisplayName
  );
  let conversationText = capConversation(messages, conversationMaxChars);
  if (achievements.summary) {
    const joined = conversationText
      ? `${conversationText}\n\n${achievements.summary}`
      : achievements.summary;
    conversationText =
      Number.isFinite(conversationMaxChars) && conversationMaxChars > 0
        ? joined.slice(0, conversationMaxChars)
        : joined;
  }

  return {
    scopeKey: scope,
    now: nowMs,
    timeZone,
    since: bounds.since,
    until: Math.min(bounds.until, nowMs + 1),
    mood,
    quiet,
    totalMessageCount,
    sampledMessageCount: messages.length,
    participantCount: participants.length,
    messages,
    conversation: conversationText,
    timeline: buildTimeline(messages),
    quotes,
    editorialQuotes,
    historicalMoods: compactHistoricalThemes(deps.snapshotRepository, scope, nowMs),
    achievementHighlights: achievements.items,
    achievementsSummary: achievements.summary,
  };
}

export function conversationToSnapshotPayload(conversation) {
  return {
    mood: conversation.mood,
    totalMessageCount: conversation.totalMessageCount,
    participantCount: conversation.participantCount,
    timeline: conversation.timeline.map((block) => ({
      hour: block.hour,
      messageCount: block.messageCount,
      participantCount: block.participants.length,
    })),
  };
}

// Compatibilidade para consumidores históricos de eventos. O jornal atual não
// usa esses helpers, mas eles continuam servindo testes/relatórios legados.
export function bucketEvents(events) {
  const buckets = {};
  for (const event of safeArray(events)) {
    const type = String(event?.eventType || '');
    if (type) (buckets[type] ||= []).push(event);
  }
  return buckets;
}

export function collectDayFacts({ scopeKey, now = Date.now(), deps = {}, timeZone = 'America/Sao_Paulo' } = {}) {
  const since = (Number(now) || Date.now()) - DAY_MS;
  const events = safeArray(safeCall(deps.newsRepository?.listSince?.bind(deps.newsRepository), scopeKey, since));
  const buckets = bucketEvents(events);
  const total = events.length;
  const farewellByUser = new Map();
  for (const event of safeArray(buckets.despedir)) {
    const jid = String(event?.userJid || '');
    if (!jid) continue;
    const current = farewellByUser.get(jid) || { jid, count: 0, lastAt: 0 };
    current.count += 1;
    current.lastAt = Math.max(current.lastAt, Number(event.createdAt) || 0);
    farewellByUser.set(jid, current);
  }
  const topFarewellUsers = [...farewellByUser.values()]
    .sort((left, right) => right.count - left.count || left.lastAt - right.lastAt)
    .slice(0, 3);
  const despedidas = safeArray(buckets.despedir).length;
  const achievements = collectAchievementHighlights(
    deps.achievementRepository,
    scopeKey,
    since,
    deps.getContactDisplayName || null
  );
  return {
    scopeKey: String(scopeKey || ''),
    now: Number(now) || Date.now(),
    since,
    timeZone,
    eventsCount: total,
    buckets,
    mood: total ? 'medio' : 'calmo',
    totals: { events: total, despedidas },
    economy: { casinoVolume: 0, assaultsTotal: 0, rentCollected: 0, moneyDestroyed: 0, circulating: 0, gini: 0 },
    society: {
      marriages: safeArray(buckets.marry).length,
      divorces: safeArray(buckets.divorce).length,
      couplesActive: 0,
      achievementsUnlocked: achievements.totalUnlocked,
      despedidas,
      topFarewellUsers,
    },
    police: { assaultsTotal: 0, assaultsCount: safeArray(buckets.assault_win).length, propertyRobs: safeArray(buckets.property_rob).length },
    casino: { volume: 0, lost: 0 },
    rankings: { topCoins: [] },
    achievementHighlights: achievements.items,
    achievementsSummary: achievements.summary,
  };
}

export function factsToSnapshotPayload(facts) {
  return {
    mood: facts?.mood || 'calmo',
    totals: facts?.totals || {},
    economy: facts?.economy || {},
    society: facts?.society || {},
    police: facts?.police || {},
    casino: facts?.casino || {},
    rankings: facts?.rankings || {},
  };
}
