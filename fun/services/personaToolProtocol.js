import { STICKER_SLUGS } from './personaStickerCatalog.js';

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

const CLAIM_PATTERNS = Object.freeze({
  sticker: [/(?:mandei|enviei|soltei|já\s+foi).{0,24}(?:figurinha|sticker)/i, /(?:figurinha|sticker).{0,24}(?:enviad|entregue)/i],
  audio: [/(?:mandei|enviei|gravei|t[oô] mandando|vai|foi|cantad[oa] na|agora vai).{0,24}(?:[aá]udio|voz|grava[cç][aã]o)/i, /(?:[aá]udio|voz).{0,24}(?:gravad[oa]|enviad[oa]|entregue|de verdade)/i],
  russian_pull: [/(?:puxei|apertei|disparei|atirei).{0,28}(?:gatilho|roleta)/i, /(?:gatilho|roleta).{0,24}(?:puxad|disparad)/i],
  emoji_reaction: [/(?:reagi|deixei).{0,24}(?:emoji|rea[cç][aã]o)/i],
  'reaction:hug': [/\babracei\b/i, /(?:abra[cç]o).{0,24}(?:enviad|entregue|feito|dado)/i],
  'reaction:kiss': [/\bbeijei\b/i, /(?:beijo).{0,24}(?:enviad|entregue|feito|dado)/i],
  'reaction:pat': [/(?:fiz|mandei|dei).{0,24}(?:carinho|cafun[eé]|pat)/i, /(?:carinho|cafun[eé]|pat).{0,24}(?:enviad|entregue|feito|dado)/i],
  'reaction:slap': [/(?:dei|mandei|enviei).{0,24}(?:tapa|slap)/i, /(?:tapa|slap).{0,24}(?:enviad|entregue|feito|dado)/i],
  'reaction:wave': [/(?:acenei|mandei|enviei).{0,24}(?:aceno|wave)/i, /(?:aceno|wave).{0,24}(?:enviad|entregue|feito)/i],
  reaction: [/(?:mandei|enviei|fiz).{0,32}(?:rea[cç][aã]o|gif)/i],
});

/** A fonte única de verdade para manifesto, parser e políticas de tool. */
export const PERSONA_TOOL_DEFINITIONS = Object.freeze({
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
  try { const value = JSON.parse(source); return value && typeof value === 'object' ? value : null; } catch { return null; }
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

export function parseFollowupEnvelope(raw, { maxChars = Infinity, maxActions = 4, allowedReplyMessageIds = [] } = {}) {
  const value = parseJsonPayload(raw);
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

export function parsePersonaEnvelope(raw, { maxChars = Infinity, maxActions = 4 } = {}) {
  const value = parseJsonPayload(raw);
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

export function buildPersonaToolManifest({ audioEnabled = false } = {}) {
  const actionExamples = [
    '{"type":"text","text":"..."}',
    ...(audioEnabled ? ['{"type":"audio","text":"texto para narrar"}'] : []),
    '{"type":"sticker","slug":"..."}',
    '{"type":"react","emoji":"..."}',
  ].join(',');
  const lines = [
    'Responda SOMENTE JSON.',
    `Resposta: {"type":"reply","text":"..."} ou {"type":"actions","actions":[${actionExamples}]}`,
    audioEnabled
      ? 'ÁUDIO DE VOZ (PTT): Você pode responder por áudio usando a tool send_voice ou via {"type":"audio","text":"fala narrada"} dentro de "actions". Use áudio preferencialmente quando: (1) o usuário falou com você por áudio/voz; (2) pedirem expressamente ("manda áudio", "grava aí", "canta uma música", "faz um rap em áudio", "fala no zap"); (3) você quiser dar uma resposta mais expressiva, zoeira cantada ou desabafo em tom de voz. O sistema suporta áudios longos de vários minutos (músicas, raps e falas completas).'
      : '',
    'Reações com EMOJI: Você pode reagir à mensagem usando QUALQUER emoji disponível (ex: 🔥, 😂, ❤️, 👍, 💀, 👀, 😮, 🎉, 👏, etc.) através de {"type":"actions","actions":[{"type":"react","emoji":"🔥"}]}. Pode enviar só a reação de emoji ou combiná-la com texto.',
    'Tool: {"type":"tool_call","name":"...","arguments":{},"callId":"opcional"}. Você pode encadear tools quando o resultado de uma for necessário para decidir a próxima. Não repita a mesma tool com os mesmos argumentos e não use mais de uma tool com efeito externo no mesmo turno.',
    'Nunca diga que vai usar, tentar ou chamar uma tool no futuro: chame-a agora com tool_call ou responda sem mencioná-la.',
    'PROATIVIDADE COM FERRAMENTAS: Você é um bot interativo com capacidades reais. Quando o usuário fizer uma pergunta sobre o grupo, sugerir uma brincadeira, desafiar ou pedir uma interação física/meme, USE SUAS TOOLS em vez de responder apenas texto monótono.',
    'Quando pedirem para você realizar uma ação suportada por tool (como abraçar, beijar, bater/tapa, fazer carinho, acenar, tirar tarô, fofoca, teoria, ship), VOCÊ DEVE CHAMAR A TOOL com tool_call. NUNCA finja em texto que realizou a ação (por exemplo, nunca responda em texto "pronto, te abracei" ou "já te dei um abraço" — execute a tool reaction com action:"hug").',
    'Depois de um resultado de tool que falhou, nunca diga que a ação aconteceu. Explique a falha de forma natural ou escolha uma alternativa suportada.',
    'Quando pedirem para testar, verificar ou demonstrar uma tool sem indicar uma brincadeira específica, chame group_status. Não use oracle/tarot sem pergunta ou pedido de leitura; não use ship sem duas pessoas; não use stickers ou start_russian apenas como teste.',
    'start_russian abre a roleta e eu puxo virtualmente primeiro. pull_russian só deve ser usada quando já houver roleta aberta e alguém pedir claramente minha vez. A persona nunca pune pessoas nem ganha/perde XP.',
    'A tool "reaction" prepara um GIF animado SFW de ação anime/meme (hug, kiss, pat, slap, wave, etc.) direcionado a um membro. Mapeamento comum: abraçar/abraço -> hug, beijar/beijo -> kiss, bater/tapa -> slap, carinho/cafuné -> pat, acenar/oi -> wave. Para reagir à mensagem com emojis simples, prefira usar diretamente a ação de react no JSON acima.',
    `Ações de GIF/mídia SFW da tool reaction: ${REACTION_ACTIONS.join(', ')}.`,
    `Stickers: ${STICKER_SLUGS.join(', ')}.`,
    'GESTÃO DE LORE E MEMÓRIA DO GRUPO: Você gerencia a lore persistida do grupo de forma autônoma e sob demanda. NUNCA finja apenas em texto que anotou, lembrou, corrigiu ou apagou algo: EXECUTE A TOOL correspondente com tool_call!',
    '- Adicionar à lore (lore_add): use autonomamente ao notar piadas internas memoráveis, apelidos ou fatos marcantes na conversa, OU quando pedirem diretamente para adicionar, anotar, guardar ou lembrar algo.',
    '- Corrigir lore (lore_update): use quando corrigirem um fato ou pedirem para atualizar/alterar algo registrado na lore (informe id ou query).',
    '- Remover da lore (lore_remove): use quando pedirem para apagar, deletar, esquecer algo da lore, ou disserem que um fato é mentira/não aconteceu (informe id ou query).',
    '- Consultar lore (lore): use para listar ou pesquisar fatos existentes antes de atualizar/remover ou ao bater papo sobre a história do grupo.',
    'Guia de Decisão Rápida para Tools:',
    '- Registrar piada interna, apelido ou guardar fato na memória: use lore_add.',
    '- Corrigir ou atualizar um fato existente na história do grupo: use lore_update.',
    '- Apagar, esquecer fato ou desmentir algo da história: use lore_remove.',
    '- Curiosidade sobre membros, apelidos, tretas e passado: use lore ou group_identity.',
    '- Zoeira/afeto físico (abraço, tapa, beijo, carinho, aceno): use reaction com a ação correspondente.',
    '- Futuro, dúvidas da vida, previsão: use tarot ou oracle.',
    '- Casais, química ou combinação entre membros: use ship.',
    '- Intrigas, fofocas ou conspirações bem-humoradas: use gossip, illuminati ou cancel.',
    '- Roleta russa e desafios: use start_russian ou daily_challenge_hint.',
    'Tools disponíveis:',
  ].filter(Boolean);
  for (const [name, definition] of Object.entries(PERSONA_TOOL_DEFINITIONS)) {
    if (name === 'send_voice' && !audioEnabled) continue;
    const args = Object.entries(definition.schema || {}).map(([key, rule]) => `${key}:${rule.type === 'enum' ? rule.values.join('|') : 'texto'}`).join(', ');
    lines.push(`- ${name} {${args}}: ${definition.description}`);
  }
  return lines.join('\n');
}
