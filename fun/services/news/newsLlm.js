import {
  isSafeEditorialName,
  normalizeEditorialName,
  normalizeEditorialText,
  resolveEditorialQuotes,
  stripExternalQuoteWrappers,
} from './newsFacts.js';

const LABELS = [
  'CAPA',
  'INTRO',
  'EDITORIAL',
  'MANCHETES',
  'COMENTARISTA',
  'DETALHES',
  'CITACOES',
  'CITAÇÕES',
  'FORESHADOW',
  'FECHO',
];

function normalizeSectionHeaders(text) {
  let normalized = String(text || '').replace(/\r/g, '');
  for (const label of LABELS) {
    // Tolera Markdown em negrito/itálico/título: **CAPA:**, *CAPA*:, ### CAPA:, etc.
    const regex = new RegExp(`^[\\s*#_-]*${label}[\\s*#_-]*:\\s*`, 'gim');
    normalized = normalized.replace(regex, `${label}: `);
  }
  return normalized;
}

function extractLabel(text, label) {
  const normalized = normalizeSectionHeaders(text);
  const next = LABELS.filter((item) => item !== label).join('|');
  const expression = new RegExp(`(?:^|\\n)${label}:\\s*([\\s\\S]*?)(?=\\n(?:${next}):|$)`, 'i');
  const value = normalized.match(expression)?.[1]?.trim() || '';
  return value.length >= 3 ? value : '';
}

function allowedNames(conversation) {
  const msgs = Array.isArray(conversation?.messages) ? conversation.messages : [];
  return new Set(msgs.map((message) => String(message.name || '').toLowerCase()).filter(Boolean));
}

/**
 * Sanitiza o texto da seção narrativa eliminando ruídos, metadados e marcadores de bullet.
 * Suporta teto opcional de caracteres cortando de forma limpa na pontuação da última frase.
 */
export function sanitizeNarrativeSection(value, maxChars = Infinity) {
  const sanitized = String(value || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```[\s\S]*?```/g, '')
    .split('\n')
    .map((line) => line.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean)
    .filter((line) => !/^(aqui vai|segue|claro|contexto|regras?|raciocínio|thinking)/i.test(line))
    .join('\n')
    .trim();

  if (!Number.isFinite(maxChars) || maxChars <= 0 || sanitized.length <= maxChars) {
    return sanitized;
  }

  const sliced = sanitized.slice(0, maxChars);
  const lastSentenceBreak = Math.max(
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('.\n'),
    sliced.lastIndexOf('!\n'),
    sliced.lastIndexOf('?\n'),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('? ')
  );
  if (lastSentenceBreak > Math.floor(maxChars * 0.4)) {
    return sliced.slice(0, lastSentenceBreak + 1).trim();
  }
  const lastCommaOrLine = Math.max(sliced.lastIndexOf(', '), sliced.lastIndexOf('\n'));
  if (lastCommaOrLine > Math.floor(maxChars * 0.4)) {
    return `${sliced.slice(0, lastCommaOrLine).trim()}...`;
  }
  const lastSpace = sliced.lastIndexOf(' ');
  return `${(lastSpace > 30 ? sliced.slice(0, lastSpace) : sliced).trim()}…`;
}

/** Wrapper para retrocompatibilidade; sem truncamentos forçados por padrão. */
export function sanitizeLines(value, maxLines = Infinity, maxChars = Infinity) {
  const sanitized = sanitizeNarrativeSection(value, maxChars);
  if (!Number.isFinite(maxLines)) {
    return sanitized;
  }
  const lines = sanitized.split('\n');
  const sliced = Number.isFinite(maxLines) && maxLines > 0 ? lines.slice(0, maxLines) : lines;
  return sliced.join('\n').trim();
}

function normalizeAuthor(value) {
  // Mesma normalização usada na curadoria (NFC/caixa/espaços): parser e seleção
  // não podem divergir sobre quem é o autor.
  return normalizeEditorialName(value);
}

/**
 * Valida o quadro de citações contra o pool EDITORIAL do dia.
 *
 * - Comparação EXATA do texto-fonte: NFC, caixa e espaços, preservando a
 *   pontuação interna e final ("Não espera." não casa "Não, espera.").
 *   Wrappers externos (aspas, marcadores de lista) são removidos na borda.
 * - Autor casa só pelo nome canônico exibível (sem sobrenome arbitrário por
 *   prefixo nem localPart do JID); alias de autor não verificado não passa.
 * - Nome puramente numérico/JID cru é vetado.
 * - Não inventa nem "corrige" texto: a saída usa a grafia canônica da fonte.
 * - Se a MESMA dupla (autor+frase) aponta para mais de um JID distinto, o par é
 *   ambíguo e é rejeitado — sem descartar a pessoa inteira por colisão de nome.
 * - Saídas LLM: no máximo 2 citações validadas (o prompt pede 2; o fallback
 *   determinístico continua podendo usar até 3).
 */
const MAX_LLM_QUOTES = 2;

function validateQuotedLines(value, conversation) {
  const pool = resolveEditorialQuotes(conversation).filter(
    (quote) => quote && quote.text && isSafeEditorialName(quote.name)
  );
  const byText = new Map();
  for (const quote of pool) {
    const key = normalizeEditorialText(quote.text);
    if (!key) continue;
    const bucket = byText.get(key) || [];
    bucket.push(quote);
    byText.set(key, bucket);
  }
  if (!byText.size) return '';

  const output = [];
  for (const rawLine of String(value || '').split('\n')) {
    const line = rawLine.replace(/^\s*[-•*]+\s*/, '').trim();
    const match = line.match(/^([^:]{1,60}):\s*(.+)$/);
    if (!match) continue;
    const author = normalizeAuthor(match[1]);
    const quote = stripExternalQuoteWrappers(match[2]).replace(/\s+/g, ' ').trim();
    if (!author || !quote) continue;
    if (!isSafeEditorialName(match[1])) continue;

    const sameText = byText.get(normalizeEditorialText(quote)) || [];
    if (!sameText.length) continue;

    const samePair = sameText.filter((entry) => normalizeAuthor(entry.name) === author);
    if (!samePair.length) continue;

    const distinctJids = new Set(samePair.map((entry) => String(entry.authorJid || '')));
    if (distinctJids.size > 1) continue; // dupla ambígua: >1 JID distinto

    const entry = samePair[0];
    const canonicalName = String(entry.name || '').trim();
    const canonicalText = String(entry.text || '').replace(/\s+/g, ' ').trim();
    if (!canonicalName || !canonicalText) continue;

    const dedupeKey = `${normalizeAuthor(canonicalName)}|${normalizeEditorialText(canonicalText)}`;
    if (output.some((item) => item.key === dedupeKey)) continue;
    output.push({ key: dedupeKey, line: `${canonicalName}: “${canonicalText}”` });
    if (output.length >= MAX_LLM_QUOTES) break;
  }
  return output.map((item) => item.line).join('\n');
}

function hasUnsupportedParticipantName(value, conversation) {
  const names = allowedNames(conversation);
  if (!names.size) return false;
  const quotedNames = String(value || '').match(/\b([A-ZÀ-Ý][A-Za-zÀ-ÿ'-]{2,})\s+(?:disse|falou|voltou|abriu|confirmou|entrou|respondeu)\b/gi) || [];
  return quotedNames.some((phrase) => {
    const name = phrase.split(/\s+/)[0].toLowerCase();
    return !names.has(name);
  });
}

function stripUnsupportedParticipantAttributions(value, conversation) {
  const names = allowedNames(conversation);
  if (!names.size) return String(value || '').trim();
  return String(value || '')
    .split('\n')
    .filter((line) => {
      const match = line.match(/\b([A-ZÀ-Ý][A-Za-zÀ-ÿ'-]{2,})\s+(?:disse|falou|voltou|abriu|confirmou|entrou|respondeu)\b/i);
      return !match || names.has(match[1].toLowerCase());
    })
    .join('\n')
    .trim();
}

export function parseConversationEdition(raw, conversation) {
  const text = String(raw || '').replace(/\r/g, '').trim();
  if (!text || text.length < 30) return null;

  const quotesRaw = extractLabel(text, 'CITACOES') || extractLabel(text, 'CITAÇÕES');
  const capa = sanitizeNarrativeSection(extractLabel(text, 'CAPA'), 160);
  const intro = sanitizeNarrativeSection(
    extractLabel(text, 'INTRO') || extractLabel(text, 'EDITORIAL') || extractLabel(text, 'MANCHETES'),
    650
  );
  const comentarista = sanitizeNarrativeSection(extractLabel(text, 'COMENTARISTA'), 500);
  const detalhes = sanitizeNarrativeSection(extractLabel(text, 'DETALHES'), 800);
  const citacoes = validateQuotedLines(quotesRaw, conversation);
  const foreshadow = sanitizeNarrativeSection(
    extractLabel(text, 'FORESHADOW') || extractLabel(text, 'FECHO'),
    250
  );

  const edition = {
    capa,
    intro,
    manchetes: intro, // retrocompatibilidade
    comentarista,
    detalhes,
    citacoes,
    foreshadow,
    fecho: foreshadow, // retrocompatibilidade
  };

  if (!edition.capa || (!edition.intro && !edition.detalhes && !edition.comentarista)) return null;

  if (hasUnsupportedParticipantName(`${edition.intro}\n${edition.detalhes}\n${edition.comentarista}`, conversation)) {
    edition.intro = stripUnsupportedParticipantAttributions(edition.intro, conversation);
    edition.manchetes = edition.intro;
    edition.detalhes = stripUnsupportedParticipantAttributions(edition.detalhes, conversation);
    edition.comentarista = stripUnsupportedParticipantAttributions(edition.comentarista, conversation);
  }

  return edition.intro || edition.detalhes || edition.comentarista ? edition : null;
}

export async function composeLlmBits(
  conversation,
  flavorService,
  scopeKey,
  _random = Math.random,
  _groupMemoryService = null,
  funConfig = {},
  extraContext = {}
) {
  if (!flavorService || typeof flavorService.line !== 'function' || conversation.quiet) return null;

  try {
    const timelineFormatted = Array.isArray(conversation.timeline)
      ? conversation.timeline
          .map((block) => `${block.hour}: ${block.messageCount} msgs, participantes ${block.participants.join(', ') || 'não identificados'}`)
          .join('\n')
      : 'sem linha do tempo';

    // Só o pool editorial entra no prompt: são as únicas frases que o parser
    // aceita depois (ver validateQuotedLines) — e nome numérico não vira autor.
    const editorialQuotes = resolveEditorialQuotes(conversation).filter(
      (quote) => quote && quote.text && isSafeEditorialName(quote.name)
    );
    const quotesFormatted = editorialQuotes
      .map((quote) => `${quote.name}: “${quote.text}”`)
      .join('\n');

    const raw = await flavorService.line('group_times', {
      scopeKey: String(scopeKey || ''),
      mood: conversation.mood,
      messageCount: conversation.totalMessageCount,
      participantCount: conversation.participantCount,
      timeline: timelineFormatted,
      conversation: conversation.conversation,
      sourceQuotes: quotesFormatted || 'nenhuma citação segura selecionada',
      historicalMoods: Array.isArray(conversation.historicalMoods)
        ? conversation.historicalMoods.join(', ')
        : 'sem histórico',
      groupNewsConversationMaxChars: funConfig.groupNewsConversationMaxChars,
      commentator: extraContext.commentator || null,
      groupStyle: extraContext.groupStyle || '',
      socialVibe: extraContext.socialVibe || '',
      groupLore: extraContext.groupLore || '',
    });
    const provider = typeof flavorService.lastProvider === 'function' ? flavorService.lastProvider(scopeKey) : '';
    if (String(provider).includes('template')) return null;
    const parsed = parseConversationEdition(typeof raw === 'string' ? raw : raw?.text, conversation);
    if (!parsed) {
      console.warn(
        `[fun/news] parse failed for scope=${String(scopeKey).slice(0, 28)} (raw length=${String(raw || '').length})`
      );
    }
    return parsed;
  } catch (error) {
    console.warn(`[fun/news] llm error scope=${String(scopeKey).slice(0, 28)}: ${error?.message || error}`);
    return null;
  }
}
