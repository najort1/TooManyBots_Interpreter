/**
 * Capa visual do The Group Times — ilustração do dia gerada por IA no publish.
 *
 * Reaproveita EXATAMENTE o motor de imagem do /gerar e /imaginar
 * (imageGenerationService.generateImage — mesma quota global de 25/dia,
 * mesmo registro de telemetria, agora com command='news-cover').
 *
 * Regras da casa:
 * - Prompt aberto e criativo: baseado nos acontecimentos reais do dia e contexto do grupo.
 * - Total liberdade artística para a IA: estética, composição, ambientação e metáforas visuais.
 * - Personagens com identidades autênticas (nome, título, bio, frases) sem prescrição rígida de adereços ou roupas.
 * - A arte NÃO depende de blocos longos de texto (modelos erram pt-BR na imagem).
 * - Qualquer falha (quota, timeout, provider) é silenciosa: a capa é enfeite,
 *   nunca bloqueia a edição.
 */

import { resolveFestiveSeason } from '../../formatters/festivePalette.js';

/** Comando de telemetria no repositório de gerações (fun_image_generations.command). */
export const NEWS_COVER_COMMAND = 'news-cover';

/** Tema festivo por temporada (festivePalette.resolveFestiveSeason). */
export const FESTIVE_COVER_THEMES = {
  carnaval: 'clima de carnaval: confetes, purpurina, blocos animados e serpentina',
  sao_joao: 'clima junino: bandeirinhas, fogueira acolhedora, chapéus de palha e milho assando',
  natal: 'clima natalino: neve caindo, luzes e enfeites de Natal, gorros de Papai Noel',
  ano_novo: 'réveillon: fogos de artifício no céu, brilhos dourados e brindes erguidos',
};

/** Caption de fallback por mood quando o texto da edição ainda não decolou. */
export const MOOD_COVER_CAPTIONS = {
  zoeiro: '📰 The Group Times — Plantão do Deboche',
  movimentado: '📰 The Group Times — Caos Generalizado na Redação',
  conversado: '📰 The Group Times — A Prosa do Dia',
  silencioso: '📰 The Group Times — Plantão do Silêncio',
};

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
}

/** Piso do deadline total (proteção contra config zerada; testes podem baixar). */
const COVER_DEADLINE_FLOOR_MS = 50;

/** Limite máximo de caracteres para o bloco de contexto do dia (garante total < 3500 chars). */
export const MAX_DAY_CONTEXT_CHARS = 2500;

/**
 * Sanitiza textos fornecidos por usuários para inclusão segura no prompt da capa.
 * Substitui quebras de linha por espaço único, neutraliza aspas duplas convertendo para aspas simples,
 * e remove espaços excedentes nas extremidades.
 */
export function sanitizePromptText(text, maxLen = 0) {
  if (text == null) return '';
  let cleaned = String(text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, "'")
    .trim();
  if (maxLen > 0 && cleaned.length > maxLen) {
    cleaned = cleaned.slice(0, maxLen).trim();
  }
  return cleaned;
}

/**
 * Prazo TOTAL da capa: o backend de imagem pode tentar vários modelos com
 * timeout próprio (até ~14 min em cascata), o que estouraria a janela
 * 23:59–00:04. Envolve a promise num Promise.race com timer único; o timer
 * é sempre limpo (clearTimeout) pra não vazar handle. generateNewsCover
 * nunca rejeita, então o race é seguro — estourou o prazo, a capa é
 * descartada com { ok:false, reason:'cover-timeout' } e a edição segue.
 */
export function withCoverDeadline(coverPromise, timeoutMs = 90_000) {
  const total = Math.max(COVER_DEADLINE_FLOOR_MS, Math.floor(Number(timeoutMs) || 90_000));
  let timer = null;
  try {
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => {
        resolve({ ok: false, reason: 'cover-timeout', timedOut: true });
      }, total);
    });
    return Promise.race([Promise.resolve(coverPromise), deadline]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  } catch (error) {
    if (timer) clearTimeout(timer);
    return Promise.resolve({ ok: false, reason: error?.message || 'cover-deadline-error' });
  }
}

/**
 * Temporada festiva do dia do jornal (null quando não há estação).
 * Fuso vem do config do jornal (worldTimezone).
 */
export function resolveNewsCoverFestiveSeason(now = Date.now(), timeZone = 'America/Sao_Paulo') {
  try {
    return resolveFestiveSeason(Number(now) || Date.now(), timeZone) || null;
  } catch {
    return null;
  }
}

/**
 * Resolve e caracteriza os personagens centrais da imagem com base em identidades reais
 * (nome, título oficial, bio e frases marcantes), sem prescrever roupas ou adereços fixos.
 */
export function resolveCoverParticipants(options = {}) {
  const {
    conversation = {},
    dailyEvents = [],
    scopeKey = '',
    profileService = null,
    profileRepository = null,
    statsRepository = null,
    groupMemoryService = null,
    characterProfiles = null,
  } = options || {};
  if (Array.isArray(characterProfiles) && characterProfiles.length) {
    return characterProfiles.map((p) => sanitizePromptText(p)).filter(Boolean);
  }

  const messages = Array.isArray(conversation?.messages) ? conversation.messages : [];
  const quotes = Array.isArray(conversation?.quotes) ? conversation.quotes : [];

  const candidates = new Map();

  // 1. Autores das citações têm alta prioridade (frases marcantes do dia)
  for (const quote of quotes) {
    const key = String(quote?.authorJid || quote?.name || '').trim();
    if (!key || key === 'Bot') continue;
    if (!candidates.has(key)) {
      candidates.set(key, {
        authorJid: String(quote.authorJid || ''),
        name: sanitizePromptText(quote.name || ''),
        quoteText: sanitizePromptText(quote.text || quote.quote || ''),
        score: Number(quote.score || 10) + 10,
        eventCount: 0,
        messageCount: 0,
      });
    }
  }

  // 2. Usuários envolvidos em eventos do dia
  for (const event of (Array.isArray(dailyEvents) ? dailyEvents : [])) {
    const jid = String(event?.userJid || '').trim();
    if (!jid) continue;
    const existing = candidates.get(jid) || {
      authorJid: jid,
      name: '',
      quoteText: '',
      score: 5,
      eventCount: 0,
      messageCount: 0,
    };
    existing.eventCount += 1;
    existing.score += 5;
    candidates.set(jid, existing);
  }

  // 3. Participantes humanos mais ativos nas mensagens
  for (const msg of messages) {
    if (msg?.source === 'bot' || !msg?.name || msg?.name === 'Bot') continue;
    const key = String(msg.authorJid || msg.name).trim();
    const existing = candidates.get(key) || {
      authorJid: String(msg.authorJid || ''),
      name: sanitizePromptText(msg.name || ''),
      quoteText: '',
      score: 0,
      eventCount: 0,
      messageCount: 0,
    };
    if (!existing.name && msg.name) existing.name = sanitizePromptText(msg.name);
    if (!existing.quoteText && msg.text && msg.text.length >= 15) {
      existing.quoteText = sanitizePromptText(msg.text);
    }
    existing.messageCount += 1;
    existing.score += 1;
    candidates.set(key, existing);
  }

  // Ordena por relevância e seleciona os 2 a 3 protagonistas (AR-002: candidatos de eventos sem mensagem não são descartados)
  const sorted = [...candidates.values()]
    .filter((c) => (c.name || c.authorJid) && c.name !== 'Bot' && c.authorJid !== 'Bot')
    .sort((a, b) => b.score - a.score);

  const selected = sorted.slice(0, 3);
  if (!selected.length) {
    const fallbackNames = [
      ...new Set(
        messages
          .filter((m) => m?.source === 'human' && m?.name && m.name !== 'Bot')
          .map((m) => sanitizePromptText(m.name))
      ),
    ].slice(0, 3);
    for (const name of fallbackNames) {
      selected.push({ name, authorJid: '', quoteText: '', score: 1 });
    }
  }

  return selected.map((char, index) => {
    const jid = char.authorJid;

    let profile = null;
    try {
      if (jid && scopeKey) {
        profile = profileService?.getProfile?.(jid, scopeKey) ||
          profileRepository?.getProfile?.(jid, scopeKey) || null;
      }
    } catch {
      profile = null;
    }

    let stats = null;
    try {
      if (jid && scopeKey && statsRepository?.getUserStats) {
        stats = statsRepository.getUserStats(jid, scopeKey);
      }
    } catch {
      stats = null;
    }

    const nickname = profile?.nickname ? sanitizePromptText(profile.nickname) : '';
    const rawDisplayName = nickname || char.name || (jid ? jid.split('@')[0] : `Personagem ${index + 1}`);
    const displayName = sanitizePromptText(rawDisplayName, 60);
    const title = sanitizePromptText(profile?.title || stats?.title, 60);
    const bio = sanitizePromptText(profile?.bio, 80);
    const quote = sanitizePromptText(char.quoteText, 100);

    const parts = [displayName];
    if (title) parts.push(`(título oficial: "${title}")`);
    if (bio) parts.push(`— bio: ${bio}`);
    if (quote) parts.push(`— frase marcante: "${quote}"`);

    return parts.join(' ');
  });
}

/**
 * Formata os acontecimentos e o contexto real do dia (mood, temporada festiva, pico de horário,
 * eventos diários, citações, trechos de mensagens, participantes e comentarista) de forma limpa,
 * com corte estrito de tamanho máximo (~2500 caracteres).
 */
export function buildDayContext(options = {}) {
  const {
    conversation = {},
    commentator = null,
    festiveSeason = null,
    dailyEvents = [],
    characterProfiles = null,
    profileService = null,
    profileRepository = null,
    statsRepository = null,
    groupMemoryService = null,
    scopeKey = '',
  } = options || {};

  const sections = [];

  // 1. Mood
  const mood = sanitizePromptText(conversation?.mood, 40);
  if (mood) {
    sections.push(`- Clima geral do grupo: ${mood}`);
  }

  // 2. Temporada festiva
  const festiveRaw = String(festiveSeason || '').trim();
  if (festiveRaw) {
    const festiveDesc = FESTIVE_COVER_THEMES[festiveRaw] || festiveRaw;
    sections.push(`- Temporada festiva: ${sanitizePromptText(festiveDesc, 80)}`);
  }

  // 3. Pico da timeline
  const timeline = Array.isArray(conversation?.timeline) ? conversation.timeline : [];
  const peak = timeline.reduce(
    (best, block) => (Number(block?.messageCount || 0) > Number(best?.messageCount || 0) ? block : best),
    null
  );
  if (peak?.hour) {
    const cleanHour = sanitizePromptText(peak.hour, 20);
    const countInfo = peak.messageCount ? ` (${peak.messageCount} mensagens)` : '';
    sections.push(`- Horário de pico de atividade: ${cleanHour}${countInfo}`);
  }

  // 4. Personagens centrais
  const participants = resolveCoverParticipants({
    conversation,
    dailyEvents,
    scopeKey,
    profileService,
    profileRepository,
    statsRepository,
    groupMemoryService,
    characterProfiles,
  });
  if (participants.length) {
    sections.push(
      `- Personagens centrais do dia:\n${participants.map((p) => `  * ${p}`).join('\n')}`
    );
  }

  // 5. Comentarista oficial
  if (commentator?.name) {
    const cleanName = sanitizePromptText(commentator.name, 60);
    const cleanTitle = sanitizePromptText(commentator.title, 60);
    const title = cleanTitle ? ` (${cleanTitle})` : '';
    sections.push(`- Comentarista oficial da redação: "${cleanName}"${title}`);
  }

  // 6. Eventos marcantes do dia
  const safeEvents = Array.isArray(dailyEvents) ? dailyEvents : [];
  if (safeEvents.length) {
    const eventItems = safeEvents.slice(0, 6).map((evt) => {
      const type = sanitizePromptText(evt?.eventType || 'evento', 40);
      const user = evt?.userJid ? ` [${sanitizePromptText(String(evt.userJid).split('@')[0], 30)}]` : '';
      let payloadStr = '';
      if (evt?.payload && typeof evt.payload === 'object') {
        const entries = Object.entries(evt.payload)
          .map(([k, v]) => `${sanitizePromptText(k, 30)}: ${sanitizePromptText(typeof v === 'object' ? JSON.stringify(v) : v, 60)}`)
          .join(', ');
        if (entries) payloadStr = ` (${entries})`;
      }
      return `${type}${user}${payloadStr}`;
    });
    sections.push(
      `- Acontecimentos e eventos marcantes:\n${eventItems.map((e) => `  * ${e}`).join('\n')}`
    );
  }

  // 7. Frases e citações marcantes
  const quotes = (Array.isArray(conversation?.quotes) ? conversation.quotes : [])
    .filter((q) => q && (q.text || q.quote))
    .slice(0, 5)
    .map((q) => {
      const text = sanitizePromptText(q.text || q.quote, 120);
      const author = sanitizePromptText(q.name || (q.authorJid ? String(q.authorJid).split('@')[0] : 'Participante'), 60);
      return `"${text}" — por ${author}`;
    })
    .filter(Boolean);
  if (quotes.length) {
    sections.push(
      `- Frases e declarações marcantes:\n${quotes.map((q) => `  * ${q}`).join('\n')}`
    );
  }

  // 8. Mensagens humanas representativas
  const messages = (Array.isArray(conversation?.messages) ? conversation.messages : [])
    .filter((m) => m && m.source === 'human' && m.text)
    .slice(0, 8)
    .map((m) => {
      const author = sanitizePromptText(m.name || (m.authorJid ? String(m.authorJid).split('@')[0] : 'Participante'), 60);
      const snippet = sanitizePromptText(m.text, 120);
      return `${author}: "${snippet}"`;
    })
    .filter(Boolean);
  if (messages.length) {
    sections.push(
      `- Trechos representativos das conversas:\n${messages.map((m) => `  * ${m}`).join('\n')}`
    );
  }

  let result = sections.join('\n\n').trim();
  if (!result) {
    result = 'Dia calmo, sem eventos de destaque no grupo.';
  }

  if (result.length > MAX_DAY_CONTEXT_CHARS) {
    result = result.slice(0, MAX_DAY_CONTEXT_CHARS - 3) + '...';
  }

  return result;
}

/**
 * Monta o prompt aberto e criativo da capa do jornal representando o dia do grupo.
 * Combina cabeçalho editorial, contexto real dos acontecimentos e diretriz de liberdade artística.
 */
export function buildNewsCoverPrompt(options = {}) {
  const opts = options || {};
  const dayContext = buildDayContext(opts);

  return [
    'Capa do jornal The Group Times para a edição de hoje.',
    'Com base no que aconteceu hoje no grupo, gere de forma criativa uma imagem que represente este dia.',
    '',
    'Acontecimentos e contexto do dia:',
    dayContext,
    '',
    'Diretriz criativa: você tem total liberdade artística para escolher a estética, estilo visual, composição, ambientação e metáforas visuais que melhor representem o espírito deste dia. Evite apenas renderizar textos longos ou parágrafos legíveis na imagem.',
  ].join('\n');
}

/**
 * Caption da capa: manchete da edição quando o texto já decolou; senão,
 * caption determinística pelo mood do dia.
 */
export function resolveNewsCoverCaption(llmBits = null, conversation = {}) {
  const headline = String(llmBits?.capa || '').trim();
  if (headline) return `📰 ${headline}`;
  const mood = String(conversation?.mood || '');
  return MOOD_COVER_CAPTIONS[mood] || MOOD_COVER_CAPTIONS.conversado;
}

/**
 * Gera a capa via o MESMO caminho do /gerar e /imaginar (imageGenerationService).
 * Quota global compartilhada: se exaurida, devolve ok:false e a capa é pulada.
 * Nunca lança — falha é sempre silenciosa.
 */
export async function generateNewsCover(options = {}) {
  const {
    scopeKey,
    imageGenerationService = null,
    conversation = {},
    commentator = null,
    funConfig = {},
    now = Date.now(),
    command = NEWS_COVER_COMMAND,
    dailyEvents = [],
    characterProfiles = null,
    profileService = null,
    profileRepository = null,
    statsRepository = null,
    groupMemoryService = null,
  } = options || {};
  if (!imageGenerationService?.generateImage) return { ok: false, reason: 'no-service' };
  try {
    const festiveSeason = resolveNewsCoverFestiveSeason(now, funConfig?.worldTimezone);
    const prompt = buildNewsCoverPrompt({
      conversation,
      commentator,
      festiveSeason,
      dailyEvents,
      characterProfiles,
      profileService,
      profileRepository,
      statsRepository,
      groupMemoryService,
      scopeKey,
      now,
    });
    const result = await imageGenerationService.generateImage({
      scopeKey,
      userJid: '',
      prompt,
      command,
      withMemory: false,
      now,
    });
    if (!result?.ok) {
      return { ok: false, reason: result?.reason || 'cover-failed', prompt, festiveSeason };
    }
    return {
      ok: true,
      buffer: result.buffer || null,
      url: String(result.url || '').trim(),
      prompt,
      festiveSeason,
    };
  } catch (error) {
    return { ok: false, reason: error?.message || 'cover-error' };
  }
}

/**
 * Envia a capa no WhatsApp (capa → texto → áudio) com até 2 tentativas.
 * Usa o wrapper sendImage do módulo fun (skipGuard) quando disponível;
 * sem transporte disponível, devolve ok:false sem erro.
 */
export async function sendNewsCoverWithRetry(
  sock,
  scopeKey,
  coverPayload = {},
  options = {}
) {
  const { coverBuffer = null, coverUrl = '', caption = '', mentions = [] } = coverPayload || {};
  const {
    sendImage = null,
    maxAttempts = 2,
    delays = [800],
    sleepFn = defaultSleep,
    logger = console,
  } = options || {};
  if (!coverBuffer && !String(coverUrl || '').trim()) {
    return { ok: false, reason: 'missing-cover' };
  }

  const transport = typeof sendImage === 'function'
    ? async (payload) => sendImage(sock, scopeKey, payload)
    : typeof sock?.sendMessage === 'function'
      ? async (payload) => sock.sendMessage(scopeKey, payload)
      : null;
  if (!transport) return { ok: false, reason: 'no-transport' };

  const payload = {
    imageBuffer: coverBuffer || null,
    imageUrl: String(coverUrl || '').trim(),
    caption: String(caption || '').trim(),
    mentions: Array.isArray(mentions) ? mentions : [],
  };

  const attemptsTotal = Math.max(1, Math.floor(Number(maxAttempts) || 2));
  let lastError = null;
  for (let attempt = 1; attempt <= attemptsTotal; attempt += 1) {
    try {
      const sent = await transport(payload);
      // O guard de envio (rate limit/anti-ban) pode devolver { skipped: true }:
      // não é sucesso e retry não ajuda (guard é persistente) — falha seca.
      if (sent && typeof sent === 'object' && sent.skipped === true) {
        const reason = String(sent.reason || 'skipped');
        logger?.warn?.(`[fun/news] cover send skipped ${String(scopeKey).slice(0, 28)}: ${reason}`);
        return { ok: false, reason, skipped: true, attempts: attempt };
      }
      return { ok: true, attempts: attempt };
    } catch (err) {
      lastError = err;
      logger?.warn?.(
        `[fun/news] cover send attempt ${attempt}/${attemptsTotal} failed ${String(scopeKey).slice(0, 28)}: ${err?.message || err}`
      );
      if (attempt < attemptsTotal) {
        const delayMs = delays[attempt - 1] ?? 800;
        if (delayMs > 0) await sleepFn(delayMs);
      }
    }
  }
  return { ok: false, reason: lastError?.message || 'cover-send-failed', error: lastError };
}
