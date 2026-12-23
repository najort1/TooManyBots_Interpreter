import { STICKER_SLUGS } from './personaStickerCatalog.js';
import { containsPrivateDecision, DECISION_TOOLS, parseDecision } from './personaDecisionMemory.js';

export const EMOJI_RE = /^\p{Extended_Pictographic}(?:️|‍\p{Extended_Pictographic})*$/u;
const TARGETS = ['author', 'mentioned', 'quoted'];
const REACTION_ACTIONS = ['hug', 'kiss', 'pat', 'slap', 'cuddle', 'bite', 'lick', 'poke', 'handhold', 'highfive', 'wave', 'nom', 'happy', 'cry', 'laugh', 'bruh', 'sus'];

const TOOL_INVITATION_PATTERNS = Object.freeze({
  start_russian: [/roleta\s*russa|roletarussa|gatilho|coragem|duelo|desafio|jogar/i],
  pull_russian: [/puxa(?:r)?|sua\s+vez|vai\s+bot|atira|gatilho|roleta\s*russa/i],
  oracle: [/or[aá]culo|previs[aã]o|destino|pergunta|vou\s+.*namorar/i],
  illuminati: [/illuminati|iluminat|conspira|teoria/i],
  gossip: [/g+o+s+i+p|fofoca|boato|rumor/i],
  tarot: [/tar[oô]|cartas|arcano|tiragem|leitura|futuro|destino/i],
  ship: [/ship|casal|combin|qu[ií]mica|namor|romance/i],
  cancel: [/cancel|cancelamento/i],
  reaction: [/reaction|reag|rea[cç]|abra[cç]|hug|beij|kiss|tapa|slap|carinho|pat|cuddle|cafun[eé]|mord|bite|lamb|lick|cutuc|poke|high.?five|toca\s*aqui|acena|wave|rir|laugh|chora|cry|bruh|sus/i],
  send_sticker: [/figurinha|sticker|fig\b/i],
  send_voice: [/([aá]udio|voz|grava|canta)/i],
  daily_challenge_status: [/desafio|challenge|enigma|adivinh/i],
  daily_challenge_hint: [/dica|pista|desafio|challenge|enigma|adivinh/i],
});

// A confirmação curta ("figurinha enviada!") e a voz passiva ("o tapa foi dado")
// ligam a conclusão à ação. Em uma definição, o particípio pode pertencer a outro termo.
function passiveClaim(subject, completion) {
  const action = String.raw`(?<![\p{L}\p{N}_])(?:${subject.source})(?![\p{L}\p{N}_])`;
  const completed = String.raw`(?:${completion.source})\b`;
  const auxiliary = /(?:foi|foram|está|tá|ficou)\s+(?:mesmo\s+)?/;
  const qualifier = /(?:\s+[\p{L}\p{N}_@'-]+){0,5}/u;
  const adverbs = /(?:\s+(?:já|agora|mesmo)){0,2}/;
  const end = /(?=\s*(?:$|[.!?,;:]|\p{Extended_Pictographic})|\s+(?:com sucesso|a[ií]|agora|em voc[eê]|pr[ao] voc[eê])(?!\p{L}))/u;
  return new RegExp([
    String.raw`${action}${qualifier.source}\s+${auxiliary.source}${completed}`,
    String.raw`${action}${adverbs.source}\s+${completed}${end.source}`,
    String.raw`\b${auxiliary.source}${completed}\s+(?:(?:o|a|os|as|um|uma)\s+)?${action}`,
  ].join('|'), 'iu');
}

const REACTION_COMPLETED = /enviad[oa]s?|entregues?|feit[oa]s?|dad[oa]s?/;
const CLAIM_PATTERNS = Object.freeze({
  sticker: [/\b(?:mandei|enviei|soltei|já\s+foi).{0,24}(?:figurinha|sticker)\b/i, passiveClaim(/figurinha|sticker/, /enviad[oa]s?|entregues?/)],
  audio: [
    /\b(?:mandei|enviei|gravei|t[oô] mandando|cantad[oa] na).{0,24}(?:[aá]udio|voz|grava[cç][aã]o)\b/i,
    /\b(?:vai\s+(?:(?:o|um|de)\s+)?|foi\s+(?:o|um|meu)\s+)[aá]udio\b/i,
    passiveClaim(/[aá]udio|voz/, /gravad[oa]s?|enviad[oa]s?|entregues?/),
  ],
  russian_pull: [/\b(?:puxei|apertei|disparei|atirei).{0,28}(?:gatilho|roleta)\b/i, passiveClaim(/gatilho|roleta/, /puxad[oa]s?|disparad[oa]s?/)],
  emoji_reaction: [/\b(?:reagi|deixei).{0,24}(?:emoji|rea[cç][aã]o)\b/i],
  'reaction:hug': [/\babracei\b/i, passiveClaim(/abra[cç]o/, REACTION_COMPLETED)],
  'reaction:kiss': [/\bbeijei\b/i, passiveClaim(/beijo/, REACTION_COMPLETED)],
  'reaction:pat': [/\b(?:fiz|mandei|dei).{0,24}(?:carinho|cafun[eé]|pat)(?![\p{L}\p{N}_])/iu, passiveClaim(/carinho|cafun[eé]|pat/, REACTION_COMPLETED)],
  'reaction:slap': [/\b(?:dei|mandei|enviei).{0,24}(?:tapa|slap)\b/i, passiveClaim(/tapa|slap/, REACTION_COMPLETED)],
  'reaction:wave': [/\b(?:acenei|mandei|enviei).{0,24}(?:aceno|wave)\b/i, passiveClaim(/aceno|wave/, /enviad[oa]s?|entregues?|feit[oa]s?/)],
  reaction: [/\b(?:mandei|enviei|fiz).{0,32}(?:rea[cç][aã]o|gif)\b/i],
});

/** A fonte única de verdade para manifesto, parser e políticas de tool. */
export const PERSONA_TOOL_DEFINITIONS = Object.freeze({
  ...DECISION_TOOLS,
  help: { description: 'Mostra ajuda oficial.', schema: { topic: { type: 'string', max: 60 } }, readOnly: true, fullOutput: true },
  group_status: { description: 'Consulta o estado seguro do grupo.', schema: {}, readOnly: true, fullOutput: true },
  lore: { description: 'Consulta ou lista fatos da lore persistida do grupo.', schema: { query: { type: 'string', max: 120 } }, readOnly: true, fullOutput: false },
  lore_add: { description: 'Adiciona um novo fato, piada interna ou momento marcante à lore persistida do grupo.', schema: { summary: { type: 'string', max: 240 }, kind: { type: 'string', max: 40 } }, readOnly: false, sideEffect: true, fullOutput: false },
  lore_update: { description: 'Altera ou corrige um fato existente da lore do grupo por id ou query.', schema: { summary: { type: 'string', max: 240 }, id: { type: 'string', max: 64 }, query: { type: 'string', max: 120 } }, readOnly: false, sideEffect: true, fullOutput: false },
  lore_remove: { description: 'Remove ou apaga um fato da lore do grupo por id ou query.', schema: { id: { type: 'string', max: 64 }, query: { type: 'string', max: 120 } }, readOnly: false, sideEffect: true, fullOutput: false },
  recent_conversation: { description: 'Consulta a conversa recente da persona.', schema: { query: { type: 'string', max: 120 } }, readOnly: true, fullOutput: false },
  search_messages: { description: 'Busca mensagens humanas recentes do grupo (janela do jornal, ~3 dias) por termo ou autor.', schema: { query: { type: 'string', max: 120 }, author: { type: 'enum', values: TARGETS }, limit: { type: 'string', max: 16 } }, readOnly: true, fullOutput: false },
  group_identity: { description: 'Consulta minha identidade e lore ativa neste grupo.', schema: {}, readOnly: true, fullOutput: false },
  daily_challenge_status: { description: 'Consulta o desafio diário ativo no grupo.', schema: {}, readOnly: true, fullOutput: false },
  start_russian: { description: 'Abre uma roleta russa fictícia e faz minha primeira puxada virtual.', schema: {}, sideEffect: true, claimTokens: ['russian_pull'], fullOutput: true },
  pull_russian: { description: 'Puxa virtualmente o gatilho da roleta russa que já está aberta.', schema: {}, sideEffect: true, claimTokens: ['russian_pull'], fullOutput: true },
  daily_challenge_hint: { description: 'Libera a próxima dica real do desafio diário ativo.', schema: {}, sideEffect: true, fullOutput: true },
  oracle: { description: 'Faz uma pergunta ao oráculo.', schema: { question: { type: 'string', max: 180 } }, fullOutput: true },
  illuminati: { description: 'Cria teoria fictícia.', schema: { target: { type: 'enum', values: TARGETS } }, fullOutput: true },
  gossip: { description: 'Cria fofoca fictícia.', schema: { target: { type: 'enum', values: TARGETS } }, fullOutput: true },
  tarot: { description: 'Faz uma tiragem de tarô.', schema: { question: { type: 'string', max: 500 } }, fullOutput: true },
  ship: { description: 'Calcula afinidade.', schema: { mode: { type: 'enum', values: ['auto', 'author_and_mentioned', 'author_and_quoted', 'mentioned_pair'] } }, fullOutput: true },
  cancel: { description: 'Faz um cancelamento de brincadeira.', schema: { target: { type: 'enum', values: TARGETS } }, fullOutput: true },
  reaction: { description: 'Envia GIF de ação anime/meme (hug, kiss, slap, pat, wave, etc.) direcionada a um membro, ou reage com emoji.', schema: { action: { type: 'string', max: 40 }, target: { type: 'enum', values: TARGETS }, emoji: { type: 'string', max: 10 } }, sideEffect: true, fullOutput: false },
  send_sticker: { description: 'Envia figurinha exclusiva.', schema: { slug: { type: 'enum', values: STICKER_SLUGS } }, sideEffect: true, claimTokens: ['sticker'], fullOutput: false },
  send_voice: { description: 'Grava e envia um áudio real de WhatsApp com a sua voz falando ou cantando o texto fornecido (suporta falas, raps e músicas completas de vários minutos). Use quando pedirem áudio, música ou para respostas expressivas faladas.', schema: { text: { type: 'string', max: 3000 } }, sideEffect: true, claimTokens: ['audio'], fullOutput: false },
});

export const PERSONA_TOOL_NAMES = Object.freeze(Object.keys(PERSONA_TOOL_DEFINITIONS));

export function isPersonaSideEffectTool(name) {
  const def = PERSONA_TOOL_DEFINITIONS[String(name || '')];
  return Boolean(def?.sideEffect || def?.readOnly === false);
}

export function shouldDisplayPersonaToolOutput(name) {
  const toolName = String(name || '').trim().toLowerCase();
  const def = PERSONA_TOOL_DEFINITIONS[toolName];
  if (!def) return false;
  return Boolean(def.fullOutput);
}

export function hasPersonaToolInvitation(name, text) {
  const patterns = TOOL_INVITATION_PATTERNS[String(name || '')];
  if (!patterns?.length) return true;
  const source = String(text || '');
  return patterns.some((pattern) => pattern.test(source));
}

export function claimTokensForPersonaTool(name, args = {}) {
  const toolName = String(name || '');
  const definitionTokens = PERSONA_TOOL_DEFINITIONS[toolName]?.claimTokens || [];
  if (toolName === 'reaction') {
    const action = String(args.action || '').trim().toLowerCase();
    return action && EMOJI_RE.test(action) ? ['emoji_reaction'] : [`reaction:${action || 'reaction'}`];
  }
  return [...definitionTokens];
}

export function findPersonaActionClaims(text, verifiedTokens = []) {
  const source = String(text || '');
  const verified = new Set((verifiedTokens || []).map(String));
  const claims = [];
  for (const [token, patterns] of Object.entries(CLAIM_PATTERNS)) {
    if (!patterns.some((pattern) => pattern.test(source))) continue;
    if (verified.has(token) || (token.startsWith('reaction:') && verified.has('reaction'))) continue;
    claims.push(token);
  }
  return claims;
}

export function looksLikeRawJson(text) {
  const value = String(text || '').trim();
  if (!value || (!value.startsWith('{') && !value.startsWith('['))) return false;
  try { JSON.parse(value); return true; } catch { return false; }
}

function parseJsonPayload(raw) {
  const text = String(raw || '').trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const source = (fenced?.[1] || text).trim();
  if (!source || (!source.startsWith('{') && !source.startsWith('['))) return null;
  try { return JSON.parse(source); } catch {
    // Recupera apenas o objeto público completo antes de uma justificativa truncada.
    // Nunca repara nem executa chamadas de ferramentas com JSON inválido.
    if (!containsPrivateDecision(source)) return null;
    const match = source.match(/,\s*"decision"\s*:/);
    if (!match) return null;
    try {
      const partial = JSON.parse(source.slice(0, match.index) + '}');
      return ['reply', 'text', 'actions', 'follow_up'].includes(partial.type) ? partial : null;
    } catch { return null; }
  }
}

function attachDecision(result, value) {
  if (!result.ok || result.envelope.type === 'ignore') return result;
  const { actions = [], text, arguments: args = {} } = result.envelope;
  const visible = [text, ...actions.map((action) => action.text), ...Object.values(args)];
  if (visible.some(containsPrivateDecision)) return { ok: false, reason: 'private-metadata' };
  if (result.envelope.type === 'tool_call') return result;
  const decision = parseDecision(value);
  if (!decision) return result;
  return { ...result, decision, ...(decision.fulfilledIntentionId ? { fulfilledIntentionId: decision.fulfilledIntentionId } : {}) };
}

function validateArguments(name, rawArguments) {
  const definition = PERSONA_TOOL_DEFINITIONS[name];
  const args = rawArguments == null ? {} : rawArguments;
  if (!definition || !args || typeof args !== 'object' || Array.isArray(args)) return { ok: false, reason: 'invalid-arguments' };
  const schema = definition.schema || {};
  for (const key of Object.keys(args)) if (!Object.hasOwn(schema, key)) return { ok: false, reason: 'unknown-argument' };
  const sanitized = {};
  for (const [key, rule] of Object.entries(schema)) {
    let value = args[key];
    if (value == null) continue;
    if (rule.type === 'string') {
      if (key === 'limit' && typeof value === 'number') {
        value = String(value);
      }
      if (typeof value !== 'string') return { ok: false, reason: `invalid-${key}` };
      sanitized[key] = value.trim().slice(0, rule.max || 500);
    } else if (rule.type === 'enum') {
      if (typeof value !== 'string' || !rule.values.includes(value)) return { ok: false, reason: `invalid-${key}` };
      sanitized[key] = value;
    }
  }
  return { ok: true, arguments: sanitized };
}

export function parseFollowupEnvelope(raw, options = {}) {
  const value = parseJsonPayload(raw);
  return attachDecision(parseFollowupValue(value, options), value);
}

function parseFollowupValue(value, { maxChars = Infinity, maxActions = 4, allowedReplyMessageIds = [] }) {
  if (!value || Array.isArray(value)) return { ok: false, reason: 'invalid-json' };
  const type = String(value.type || '').toLowerCase();
  if (type === 'ignore') return { ok: true, envelope: { type: 'ignore' } };
  if (type !== 'follow_up') return { ok: false, reason: 'invalid-type' };

  if (typeof value.replyToMessageId !== 'string') return { ok: false, reason: 'invalid-reply-target' };
  const targetId = value.replyToMessageId.trim();
  const allowedIds = new Set(Array.isArray(allowedReplyMessageIds) ? allowedReplyMessageIds.map(String) : []);
  if (!targetId || !allowedIds.has(targetId)) return { ok: false, reason: 'invalid-reply-target' };

  if (typeof value.text === 'string' && value.text.trim()) {
    return {
      ok: true,
      envelope: { type: 'follow_up', replyToMessageId: targetId, text: value.text.trim().slice(0, maxChars) },
    };
  }
  if (Array.isArray(value.actions)) {
    const actions = sanitizeActions(value.actions, maxChars, maxActions);
    if (!actions.ok) return actions;
    return {
      ok: true,
      envelope: { type: 'follow_up', replyToMessageId: targetId, actions: actions.envelope.actions },
    };
  }
  return { ok: false, reason: 'empty-follow-up' };
}

export function parsePersonaEnvelope(raw, options = {}) {
  const value = parseJsonPayload(raw);
  return attachDecision(parsePersonaValue(value, options), value);
}

function parsePersonaValue(value, { maxChars = Infinity, maxActions = 4 }) {
  if (!value) return { ok: false, reason: 'invalid-json' };
  if (Array.isArray(value)) return sanitizeActions(value, maxChars, maxActions);
  const type = String(value.type || '').toLowerCase();
  if (type === 'audio') {
    const text = String(value.text || '').trim();
    return text ? { ok: true, envelope: { type: 'actions', actions: [{ type: 'audio', text: text.slice(0, maxChars) }] } } : { ok: false, reason: 'empty-audio' };
  }
  if (type === 'reply' || type === 'text') {
    const text = String(value.text || '').trim();
    return text ? { ok: true, envelope: { type: 'reply', text: text.slice(0, maxChars) } } : { ok: false, reason: 'empty-reply' };
  }
  if (type === 'actions' || Array.isArray(value.actions)) return sanitizeActions(Array.isArray(value.actions) ? value.actions : [], maxChars, maxActions);
  if (type === 'sticker' || type === 'send_sticker') return sanitizeActions([{ type: 'sticker', slug: value.slug || value.name }], maxChars, maxActions);
  if (type === 'react' || type === 'reaction_emoji') return sanitizeActions([{ type: 'react', emoji: value.emoji }], maxChars, maxActions);
  if (type === 'tool_call') {
    const name = String(value.name || '').trim().toLowerCase();
    if (!Object.hasOwn(PERSONA_TOOL_DEFINITIONS, name)) return { ok: false, reason: 'unknown-tool' };
    const args = validateArguments(name, value.arguments);
    if (!args.ok) return args;
    return { ok: true, envelope: { type: 'tool_call', name, arguments: args.arguments, callId: String(value.callId || '').trim().slice(0, 80) } };
  }
  return { ok: false, reason: 'invalid-type' };
}

function sanitizeActions(rawActions, maxChars, maxActions) {
  const actions = [];
  for (const item of rawActions.slice(0, maxActions)) {
    if (!item || typeof item !== 'object') continue;
    const type = String(item.type || '').toLowerCase();
    if (type === 'text' || type === 'reply') {
      const text = String(item.text || '').trim();
      if (text) actions.push({ type: 'text', text: text.slice(0, maxChars) });
    } else if ((type === 'sticker' || type === 'send_sticker') && STICKER_SLUGS.includes(String(item.slug || item.name || '').trim())) {
      actions.push({ type: 'sticker', slug: String(item.slug || item.name).trim() });
    } else if (type === 'audio' && String(item.text || '').trim()) {
      actions.push({ type: 'audio', text: String(item.text).trim().slice(0, maxChars) });
    } else if ((type === 'react' || type === 'reaction_emoji') && EMOJI_RE.test(String(item.emoji || '').trim())) {
      actions.push({ type: 'react', emoji: String(item.emoji).trim() });
    }
  }
  return actions.length ? { ok: true, envelope: { type: 'actions', actions } } : { ok: false, reason: 'empty-actions' };
}

export function buildPersonaToolManifest({ audioEnabled = false, decisionEnabled = true } = {}) {
  const actionExamples = [
    '{"type":"text","text":"..."}',
    ...(audioEnabled ? ['{"type":"audio","text":"Eu avisei... <short pause> ninguém acreditou. <chuckle>"}'] : []),
    '{"type":"sticker","slug":"..."}',
    '{"type":"react","emoji":"..."}',
  ].join(',');
  const lines = [
    'Responda somente com um objeto JSON. Use reply para responder em texto.',
    `Formatos de resposta disponíveis. {"type":"reply","text":"..."} ou {"type":"actions","actions":[${actionExamples}]}`,
    'Use actions se uma reação, figurinha ou outro formato fizer sentido para o pedido e para o tom da conversa.',
    audioEnabled
      ? [
        'Se pedirem áudio (inclusive música ou rap falado), envie a fala com uma ação audio ou com send_voice. Áudio também pode acompanhar um turno em que a pessoa já falou por voz.',
        'Ao gravar, escreva em português falado e use pontuação para dar ritmo. Se a interpretação ajudar, insira uma ou duas marcas em inglês no ponto exato da fala.',
        'Use <chuckle> ou <laugh> numa zoeira, <cackle> para uma gargalhada exagerada de brincadeira, <short pause> antes da piada ou revelação, <whispers> para um segredo, <gasp> para surpresa, <cheer> para comemorar ou <sigh> para alívio ou cansaço.',
        'Coloque as marcas só no campo text do áudio ou em arguments.text de send_voice. Em assuntos sérios, priorize uma fala natural e deixe os efeitos de fora quando não acrescentarem nada.',
      ].join('\n')
      : '',
    'Use uma tool para executar a ação claramente solicitada ou consultar a informação necessária para responder.',
    '{"type":"tool_call","name":"...","arguments":{},"callId":"opcional"}. Você pode encadear tools quando um resultado for necessário para decidir a próxima. Use no máximo uma tool com efeito externo por turno e faça cada chamada distinta uma vez.',
    'Nunca diga que vai usar, tentar ou chamar uma tool no futuro: chame-a agora com tool_call ou responda sem mencioná-la.',
    'Confirme uma ação somente depois do sucesso. Se uma mídia estiver preparada para envio, deixe o envio falar por si. Se a ação falhar, informe a falha de forma breve.',
    'Explicar uma ação é um pedido de texto. Para executar uma ação, identifique primeiro a pessoa a quem ela se destina.',
    'Quando pedirem uma demonstração genérica de tool, chame group_status. Reserve oracle e tarot para pedidos de leitura e use ship quando houver duas pessoas identificáveis.',
    'start_russian abre a roleta e eu puxo virtualmente primeiro. pull_russian só deve ser usada quando já houver roleta aberta e alguém pedir claramente minha vez. A persona nunca pune pessoas nem ganha/perde XP.',
    'A tool reaction prepara um GIF direcionado ao autor, à pessoa mencionada ou à pessoa citada. Abraço usa hug, beijo usa kiss, tapa usa slap, carinho usa pat e aceno usa wave. Para reagir com emoji use react.',
    `Ações de GIF/mídia SFW da tool reaction: ${REACTION_ACTIONS.join(', ')}.`,
    `Stickers: ${STICKER_SLUGS.join(', ')}.`,
    'Para responder sobre a história do grupo, use os fatos confirmados e consulte lore pelo assunto e pela pessoa certa quando faltar contexto.',
    'Em um pedido atual e explícito de guardar, corrigir ou esquecer lore, use lore_add, lore_update ou lore_remove conforme o caso. Confirme a pessoa, o fato e a permissão antes de gravar algo pessoal. Se o item estiver ambíguo, consulte a lore ou faça uma pergunta curta. Preserve a privacidade de dados sensíveis.',
    'Tools disponíveis:',
  ].filter(Boolean);
  for (const [name, definition] of Object.entries(PERSONA_TOOL_DEFINITIONS)) {
    if (definition.privateMemory && !decisionEnabled) continue;
    if (name === 'send_voice' && !audioEnabled) continue;
    const args = Object.entries(definition.schema || {}).map(([key, rule]) => `${key}:${rule.type === 'enum' ? rule.values.join('|') : 'texto'}`).join(', ');
    lines.push(`- ${name} {${args}}: ${definition.description}`);
  }
  return lines.join('\n');
}
