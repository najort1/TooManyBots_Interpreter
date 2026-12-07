import { normalizeKey } from '../utils/textSimilarity.js';
import { hasDirectRemovalIntent, isLoreRemovalConfirmation } from '../utils/retractionIntent.js';

const DEFAULT_TTL_MS = 30 * 60_000;
const MESSAGE_ID_RE = /^\S{1,128}$/u;
const CANCELLATION_RE = /^(?:n[aã]o(?:\s*[,]?\s+(?:obrigad[oa]|apague|pode apagar|quero))?|cancela|cancele|deixa pra l[aá])[.!]*$/iu;
const REMOVAL_VERB_RE = /\b(?:esque[cç](?:a|er?)|apague|apagar?|delet[ae](?:r)?|exclu[ai](?:r)?|remov[ae](?:r)?|tir[ae](?:r)?|limp[ae](?:r)?|arranc[ae](?:r)?|some\s+com|sumir\s+com)\b/iu;
const REQUEST_START_RE = /^(?:(?:por favor|por gentileza|pfv)\s*[,!:]?\s*)?(?:(n[aã]o|nunca)\s+)?(?:voc[eê]\s+)?(?:(?:pode(?:ria)?|consegue|conseguiria|quero que(?:\s+voc[eê])?|precisa)\s+)?(?:(n[aã]o|nunca)\s+)?/iu;
const BULK_TARGET_RE = /^(?:tudo|tod[ao]s(?:\s+[ao]s)?\s+(?:fatos|mem[oó]rias|hist[oó]rias|registros|entradas))(?=\s|[.!?]|$)/iu;
const LORE_PREFIX_RE = /^(?:da\s+lore|das?\s+mem[oó]rias?)(?:\s+(?:do|deste)\s+grupo)?(?=\s|[.!?]|$)/iu;
const LORE_SUFFIX_RE = /\s+(?:da\s+lore|das?\s+mem[oó]rias?)(?:\s+(?:do|deste)\s+grupo)?$/iu;
const LORE_MENTION_RE = /\b(?:lore|mem[oó]rias?)\b/iu;
const TOPIC_INTRO_RE = /^(?:(?:o que (?:for|estiver)\s+)?relacionad[oa]s?\s+(?:[aà]|aos?|com)|sobre|referentes?\s+(?:[aà]|aos?)|a\s+respeito\s+d[eo])\s+/iu;
const GENERIC_TOPICS = new Set([
  'tudo', 'todos', 'todas', 'qualquer coisa', 'todo mundo', 'nada', 'coisa', 'coisas', 'assunto', 'tema',
  'lore', 'lore toda', 'memoria', 'memoria toda', 'memorias', 'fato', 'fatos', 'historias', 'historico', 'grupo', 'chat',
  'isso', 'isto', 'aquilo', 'disso', 'disto', 'daquilo', 'isso ai', 'esse assunto', 'essa historia', 'aquele assunto',
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function addressedText(text, addresses, addressedByReply) {
  const body = String(text || '').trim();
  const aliases = addresses.map((value) => String(value || '').trim()).filter(Boolean)
    .sort((a, b) => b.length - a.length).map(escapeRegExp).join('|');
  if (!aliases) return addressedByReply ? body : '';
  const vocative = new RegExp(`^(?:(?:ei|oi|ol[aá]|opa|por favor|por gentileza|pfv)\\s*,?\\s*)?@?(?:${aliases})(?=[\\s,!:.-]|$)[\\s,!:.-]*`, 'iu');
  const call = body.match(vocative);
  if (call && !/^\d/u.test(body)) return body.slice(call[0].length);
  const suffix = body.match(new RegExp(`(?:,\\s*@?|\\s+@)(?:${aliases})[.!?]*$`, 'iu'));
  if (suffix) return body.slice(0, suffix.index).trim();
  return addressedByReply ? body : '';
}

function hasLoreRemoval(body) {
  return (REMOVAL_VERB_RE.test(body) || hasDirectRemovalIntent(body)) && (LORE_MENTION_RE.test(body)
    || /\b(?:tudo|todos|todas)\s+(?:sobre|relacionad[oa]s?)\b/iu.test(body));
}

function clarifyUnparsedRequest(body) {
  if (!hasLoreRemoval(body) || /^(?:["“'‘]|como\b|por que\b|quando\b|quem\b|onde\b)/iu.test(body)) return null;
  const verb = body.match(REMOVAL_VERB_RE);
  const beforeVerb = verb ? body.slice(0, verb.index) : body;
  return /\b(?:n[aã]o|nunca|nem)\b/iu.test(beforeVerb)
    ? { type: 'ignored' }
    : { type: 'need-topic' };
}

function parseRequest(body) {
  const [lead, negation, nestedNegation] = body.match(REQUEST_START_RE);
  const action = body.slice(lead.length).match(REMOVAL_VERB_RE);
  if (action?.index !== 0) return clarifyUnparsedRequest(body);
  if (negation || nestedNegation) return { type: 'ignored' };

  const target = body.slice(lead.length + action[0].length).trim().replace(/[.!?]+$/u, '').trim();
  const explicitLore = LORE_PREFIX_RE.test(target) || LORE_SUFFIX_RE.test(target);
  const withoutLore = target.replace(LORE_PREFIX_RE, '').replace(LORE_SUFFIX_RE, '').trim();
  const bulk = BULK_TARGET_RE.test(withoutLore);
  const topicBody = withoutLore.replace(BULK_TARGET_RE, '').trim().replace(LORE_PREFIX_RE, '').trim();
  const introduced = TOPIC_INTRO_RE.test(topicBody);
  const quoted = /^[“"'‘]/u.test(topicBody);
  const generic = GENERIC_TOPICS.has(normalizeKey(topicBody).replace(/^(?:o|a|os|as)\s+/u, ''));
  if (!explicitLore && !bulk && !introduced && !quoted && !generic) return clarifyUnparsedRequest(body);

  const topicText = topicBody.replace(TOPIC_INTRO_RE, '').replace(/[.!?]+$/u, '').trim();
  const quotedTopic = topicText.match(/^(?:“([^”]+)”|"([^"]+)"|‘([^’]+)’|'([^']+)')$/u);
  const topic = quotedTopic?.slice(1).find(Boolean) || topicText;
  const normalized = normalizeKey(topic);
  const bareTopic = normalized.replace(/^(?:o|a|os|as|um|uma|umas|uns)\s+/u, '');
  if (topic.length > 120 || bareTopic.length < 3 || GENERIC_TOPICS.has(bareTopic)
      || /["“”‘’]/u.test(topic) || (!quotedTopic && (/[,;!?]/u.test(topic)
        || /\b(?:mas|ou|exceto|menos|nao|nunca|e depois)\b/u.test(normalized)))) {
    return { type: 'need-topic' };
  }
  return { type: 'request', topic, normalized };
}

function isPreviewText(text) {
  const value = String(text || '');
  if (value.startsWith('Encontrei ') && value.endsWith('cite esta mensagem e responda “sim”.')) return true;
  if (!/\b(?:lore|memorias? do grupo)\b/u.test(normalizeKey(value))) return false;
  const questions = value.match(/[^.!?\r\n]+\?/gu) || [];
  return questions.some((question) => /^(?:voce\s+)?(?:quer|posso|devo|confirma|autoriza|prefere)\b/u.test(normalizeKey(question))
    && (REMOVAL_VERB_RE.test(question) || hasDirectRemovalIntent(question)));
}

function matchesTopic(summary, keywords, topic) {
  return ` ${normalizeKey(summary)} `.includes(` ${topic} `)
    || keywords.some((keyword) => normalizeKey(keyword) === topic);
}

export function createPersonaLoreTaskService({
  repository, groupMemoryService, getPersonaIdentity = () => null, getLogger = () => null,
} = {}) {
  const sendingReceipts = new Set();

  function classify({ scopeKey, text, quotedMessageId, quotedText, quotedIsBot, addresses = ['bot'] }) {
    const body = String(text || '').normalize('NFC').trim();
    const hasQuoteId = typeof quotedMessageId === 'string' && MESSAGE_ID_RE.test(quotedMessageId);
    const affirmative = isLoreRemovalConfirmation(body);
    if (hasQuoteId && (quotedIsBot || affirmative)) {
      try {
        if (repository.hasAnchor(scopeKey, quotedMessageId)) {
          if (affirmative && quotedIsBot) return { type: 'confirmation', anchorMessageId: quotedMessageId };
          if (quotedIsBot && CANCELLATION_RE.test(body)) return { type: 'cancellation', anchorMessageId: quotedMessageId };
          return { type: 'ignored' };
        }
      } catch (error) {
        getLogger()?.warn?.('[personaLoreTask] falha ao verificar âncora: %s', String(error?.name || 'error'));
        return { type: 'ignored' };
      }
    }
    if (quotedIsBot && isPreviewText(quotedText)) {
      return isLoreRemovalConfirmation(body, { includeAcknowledgments: true })
        ? { type: 'unverified-quote' }
        : { type: 'ignored' };
    }

    const addressed = addressedText(body, addresses, quotedIsBot && hasQuoteId);
    if (addressed || (!body.startsWith('@') && !hasLoreRemoval(body))) return parseRequest(addressed);
    const identity = getPersonaIdentity(scopeKey);
    const configuredAddresses = [identity?.botName, ...(identity?.botAliases || [])].filter(Boolean);
    return configuredAddresses.length ? parseRequest(addressedText(body, configuredAddresses, false)) : null;
  }

  async function respond(route, { scopeKey, authorJid, requestMessageId, sock, quoteSource, ttlMs, now }) {
    if (route.type === 'ignored') return { responded: false, reason: 'lore-request-ignored' };
    if (typeof sock?.sendMessage !== 'function') return { responded: false, reason: 'sender-unavailable' };

    async function send(text) {
      const confirmation = await sock.sendMessage(scopeKey, { text }, quoteSource ? { quoted: quoteSource } : undefined);
      const key = confirmation?.key;
      const id = key?.id;
      return typeof id === 'string' && MESSAGE_ID_RE.test(id)
        && (!key.remoteJid || key.remoteJid === scopeKey) && key.fromMe !== false ? id : '';
    }

    async function reply(text) {
      const id = await send(text);
      return { responded: Boolean(id), trigger: 'lore-task', responseMessageIds: id ? [id] : [] };
    }

    if (route.type === 'need-topic') {
      return reply('Qual assunto específico você quer apagar da lore? Inclua o tema no pedido.');
    }
    if (route.type === 'unverified-quote') {
      return reply('Não consegui verificar a confirmação. Faça um novo pedido e cite a mensagem que eu enviar.');
    }
    if (typeof requestMessageId !== 'string' || !MESSAGE_ID_RE.test(requestMessageId)) {
      return { responded: false, reason: 'lore-message-id-unavailable' };
    }

    if (route.type === 'request') {
      const { created, count } = repository.createDraft({
        scopeKey,
        requestMessageId,
        authorJid,
        expiresAt: now + (ttlMs > 0 ? ttlMs : DEFAULT_TTL_MS),
        matchesFact: (summary, keywords) => matchesTopic(summary, keywords, route.normalized),
      });
      if (!created) return { responded: false, reason: 'lore-request-already-seen' };
      if (!count) return reply(`Não encontrei registros na lore sobre “${route.topic}”.`);

      const records = count === 1 ? '1 registro' : `${count} registros`;
      const id = await send(`Encontrei ${records} na lore sobre “${route.topic}”. Quer apagar ${count === 1 ? 'esse registro' : 'esses registros'}? Para confirmar, cite esta mensagem e responda “sim”.`);
      if (!id || id === requestMessageId || !repository.markPreviewSent(scopeKey, requestMessageId, id)) {
        getLogger()?.warn?.('[personaLoreTask] prévia sem confirmação de envio');
        return { responded: false, reason: 'lore-preview-unverified' };
      }
      return { responded: true, trigger: 'lore-task', responseMessageIds: [id] };
    }

    const { anchorMessageId } = route;
    if (route.type === 'cancellation') {
      return repository.cancel({ scopeKey, anchorMessageId, authorJid, now })
        ? reply('Pedido cancelado. Mantive os registros da lore.')
        : { responded: false, reason: 'lore-task-not-cancelled' };
    }
    const sendKey = `${scopeKey}/${anchorMessageId}`;
    const outcome = repository.confirm({ scopeKey, anchorMessageId, authorJid, now });
    if (outcome.reason === 'expired') {
      return reply('A confirmação expirou. Faça um novo pedido para eu buscar os registros de novo.');
    }
    if (!outcome.receipt || outcome.receiptSent || sendingReceipts.has(sendKey)) {
      return { responded: false, reason: outcome.reason || 'lore-receipt-already-handled' };
    }
    if (outcome.removedFacts.length) {
      groupMemoryService?.invalidatePersonaCache?.(scopeKey);
      for (const fact of outcome.removedFacts) groupMemoryService?.recordRecentRemoval?.(scopeKey, fact);
    }

    sendingReceipts.add(sendKey);
    try {
      const { removed, absent, pending } = outcome.receipt;
      const result = await reply([
        `Na lore, removi ${removed}.`,
        `Já ausentes: ${absent}.`,
        `Pendentes: ${pending}.`,
        pending ? 'Os pendentes mudaram desde a prévia. Faça um novo pedido para revisar esses registros.' : '',
      ].filter(Boolean).join(' '));
      if (result.responded) repository.markReceiptSent(scopeKey, anchorMessageId, now);
      return result;
    } finally {
      sendingReceipts.delete(sendKey);
    }
  }

  return { classify, respond };
}
