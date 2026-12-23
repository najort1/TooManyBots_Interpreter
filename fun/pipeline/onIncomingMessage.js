import { getTransportGroupActor } from '../utils/groupMembership.js';
import { isFunCommandText, parseFunCommand, routeFunCommand } from '../commands/router.js';
import { checkCommandAccess } from '../commands/catalog.js';
import { readSocialAlbumReply } from '../services/socialAlbumService.js';
import { readFunAction } from '../services/interactionService.js';
import { formatLevelUp } from '../formatters/rankCard.js';
import { isUserJid } from '../../runtime/contactUtils.js';
import { getFunGroupWhitelistSet } from '../config.js';
import { FUN_COMMANDS, FUN_PUBLIC_GROUP_COMMANDS, FUN_SOCIAL_MEDIA_COMMANDS } from '../constants.js';
import { isWorldQuietHours } from '../utils/worldQuietHours.js';
import {
  createUserFormatter,
  runWithUserLabels,
  nameOf as labelUser,
  displayNameOnly,
  ensureActorMention,
} from '../utils/userLabel.js';
import { tryPassiveQmpVote } from '../commands/handlers/qmp.js';
import { listCanonicalGroupParticipantJids } from '../utils/identity.js';
import {
  collectBotJids,
  detectTrigger,
  normalizeJid,
  resolveJid,
} from '../services/personaTriggerDetector.js';
import {
  announceAchievements,
  checkAndAnnounce,
} from '../commands/helpers/announceAchievements.js';
import { checkPurgaAssaultWin } from '../services/chaosEventService.js';

/**
 * Comandos que podem ser atendidos no privado (DM) e que, por isso, exigem
 * membership verificado AO VIVO (`forceRefresh: true`) antes de qualquer
 * mutação ou de qualquer link pessoal ser gerado.
 *
 * Critério de entrada — qualquer comando admitido em DM que:
 *   1. altere moedas (ganho, gasto, aposta, prêmio, multa, taxa);
 *   2. grave/invalide cooldown, efeito, cargo, emprego ou inventário/ativo;
 *   3. emita link pessoal/sensível;
 *   4. consuma/quente estado econômico compartilhado do escopo.
 *
 * Regra de manutenção: se o comando NÃO está em `FUN_PUBLIC_GROUP_COMMANDS`,
 * ele roda no privado e DEVE constar aqui quando satisfizer algum critério.
 * `getDmSensitiveCommandIds()` + o teste de cobertura em
 * `tests/fun-dm.test.js` impedem que um comando econômico novo entre na fila
 * de DM sem essa verificação.
 */
export const DM_SENSITIVE_COMMANDS = new Set(
  [
    FUN_COMMANDS.PAY,
    FUN_COMMANDS.DAILY,
    FUN_COMMANDS.COINS,
    FUN_COMMANDS.SHOP,
    FUN_COMMANDS.BUY,
    FUN_COMMANDS.TITLE,
    FUN_COMMANDS.BAZAAR,
    FUN_COMMANDS.SELL_ITEM,
    FUN_COMMANDS.BUY_COLLECTIBLE,
    FUN_COMMANDS.REPAIR_ITEM,
    FUN_COMMANDS.MARKET_EVENT,
    FUN_COMMANDS.BOLSA,
    FUN_COMMANDS.CARTEIRA,
    FUN_COMMANDS.PROPERTY,
    FUN_COMMANDS.COLLECT,
    FUN_COMMANDS.ROULETTE,
    FUN_COMMANDS.SLOT,
    FUN_COMMANDS.JACKPOT,
    FUN_COMMANDS.DICE_DUEL,
    FUN_COMMANDS.CRASH,
    FUN_COMMANDS.CASHOUT,
    FUN_COMMANDS.BLACKJACK,
    FUN_COMMANDS.HIT,
    FUN_COMMANDS.STAND,
    FUN_COMMANDS.TOURNAMENT,
    FUN_COMMANDS.BINGO,
    FUN_COMMANDS.FLIP,
    FUN_COMMANDS.BET,
    FUN_COMMANDS.LUCKY,
    FUN_COMMANDS.BOUNTY,
    FUN_COMMANDS.ASSAULT,
    FUN_COMMANDS.FACTION,
    FUN_COMMANDS.CARTAS,
    FUN_COMMANDS.RESIGN,
    FUN_COMMANDS.JOB,
    FUN_COMMANDS.HOUSE,
    FUN_COMMANDS.AVATAR,
    FUN_COMMANDS.CAR,
    FUN_COMMANDS.MY_CAR,
  ].filter(Boolean)
);

/** Ids ordenados — auditoria/testes do conjunto de comandos sensíveis em DM. */
export function getDmSensitiveCommandIds() {
  return [...DM_SENSITIVE_COMMANDS].sort();
}

/**
 * Comandos que o pipeline admite no privado: qualquer comando conhecido fora de
 * `FUN_PUBLIC_GROUP_COMMANDS` (os de grupo são recusados em DM) mais o próprio
 * `/grupo`, que existe para escolher o escopo do privado.
 */
export function getDmAdmittedCommandIds() {
  return Object.values(FUN_COMMANDS)
    .filter((id) => id && (id === FUN_COMMANDS.GROUP_SCOPE || !FUN_PUBLIC_GROUP_COMMANDS.has(id)))
    .sort();
}

/**
 * Comandos admitidos em DM que alteram economia/emprego/ativos e por isso não
 * podem ficar fora de `DM_SENSITIVE_COMMANDS`.
 */
export function getDmEconomicCommandIds() {
  return [
    FUN_COMMANDS.PAY,
    FUN_COMMANDS.DAILY,
    FUN_COMMANDS.COINS,
    FUN_COMMANDS.SHOP,
    FUN_COMMANDS.BUY,
    FUN_COMMANDS.TITLE,
    FUN_COMMANDS.BAZAAR,
    FUN_COMMANDS.SELL_ITEM,
    FUN_COMMANDS.BUY_COLLECTIBLE,
    FUN_COMMANDS.REPAIR_ITEM,
    FUN_COMMANDS.MARKET_EVENT,
    FUN_COMMANDS.BOLSA,
    FUN_COMMANDS.CARTEIRA,
    FUN_COMMANDS.PROPERTY,
    FUN_COMMANDS.COLLECT,
    FUN_COMMANDS.ROULETTE,
    FUN_COMMANDS.SLOT,
    FUN_COMMANDS.JACKPOT,
    FUN_COMMANDS.DICE_DUEL,
    FUN_COMMANDS.CRASH,
    FUN_COMMANDS.CASHOUT,
    FUN_COMMANDS.BLACKJACK,
    FUN_COMMANDS.HIT,
    FUN_COMMANDS.STAND,
    FUN_COMMANDS.TOURNAMENT,
    FUN_COMMANDS.BINGO,
    FUN_COMMANDS.FLIP,
    FUN_COMMANDS.BET,
    FUN_COMMANDS.LUCKY,
    FUN_COMMANDS.BOUNTY,
    FUN_COMMANDS.ASSAULT,
    FUN_COMMANDS.FACTION,
    FUN_COMMANDS.CARTAS,
    FUN_COMMANDS.RESIGN,
    FUN_COMMANDS.JOB,
    FUN_COMMANDS.HOUSE,
    FUN_COMMANDS.AVATAR,
    FUN_COMMANDS.CAR,
    FUN_COMMANDS.MY_CAR,
  ]
    .filter(Boolean)
    .sort();
}

function redactScopeForLog(scopeKey = '') {
  const s = String(scopeKey || '').trim();
  if (!s) return 'none';
  const at = s.indexOf('@');
  if (at <= 4) return at > 0 ? `***${s.slice(at)}` : '***';
  return `${s.slice(0, 4)}***${s.slice(at)}`;
}

/**
 * Respostas no privado desabilitadas por padrão (ban/spam do WhatsApp).
 * Mesmo com replyCommandsInPrivate=true no config, o pipeline NÃO envia DM —
 * tudo cai no chat atual (grupo). Flag mantida só por compat de testes legados.
 *
 * @param {string|null|undefined} command
 * @param {object} funConfig
 * @param {boolean} isGroup
 */
export function shouldReplyCommandInPrivate(command, funConfig, isGroup) {
  void command;
  void funConfig;
  void isGroup;
  // Hard-off: DM do bot = risco alto de restrição WhatsApp
  return false;
}

/**
 * Elegibilidade de escopo.
 * - Grupo: whitelist.
 * - DM: allowDm; scope real resolvido depois (membership + preferred group).
 */
export function resolveFunScope({
  chatJid,
  isGroup,
  funConfig,
  groupWhitelist,
}) {
  if (!funConfig?.enabled) {
    return { eligible: false, reason: 'disabled' };
  }

  if (!isGroup) {
    if (funConfig.allowDm === false) {
      return { eligible: false, reason: 'dm-disabled' };
    }
    // scopeKey preenchido após validar membership
    return { eligible: true, scopeKey: '', reason: 'dm-pending', isDm: true };
  }

  const jid = String(chatJid || '');
  if (!jid.endsWith('@g.us')) {
    return { eligible: false, reason: 'not-group' };
  }

  if (funConfig.requireGroupWhitelist) {
    const set =
      groupWhitelist instanceof Set
        ? groupWhitelist
        : getFunGroupWhitelistSet({ groupWhitelistJids: groupWhitelist || [] });
    if (set.size === 0 || !set.has(jid)) {
      return { eligible: false, reason: 'not-whitelisted' };
    }
  }

  return { eligible: true, scopeKey: jid, reason: 'group', isDm: false };
}

function isCountableMessage({ text, messageType }) {
  const t = String(text ?? '').trim();
  if (t) return true;
  const type = String(messageType || '').toLowerCase();
  if (!type || type === 'unknown' || type === 'text') return false;
  return ['image', 'video', 'audio', 'document', 'sticker', 'ptt', 'album'].includes(type);
}

function extractPreferenceMemory(text) {
  const body = String(text || '').trim();
  if (!body) return null;

  const m = body.match(/\beu\s+(?:adoro|gosto\s+de|curto)\s+(.+?)\??$/iu);
  if (!m) return null;

  const subject = String(m[1] || '')
    .trim()
    .replace(/[.!?]+$/g, '')
    .replace(/^o\s+/iu, 'o ')
    .slice(0, 120);

  if (!subject || subject.length < 3) return null;

  return {
    extras: `adora ${subject}`,
    lore: `curte ${subject}`,
    keywords: ['gosto', 'preferencia', ...subject.toLowerCase().split(/\s+/).slice(0, 4)],
  };
}

/**
 * @returns {Promise<{ handled: boolean, skipFlows: boolean, passiveXp?: object|null }>}
 */
export async function handleFunIncomingMessage(deps, ctx) {
  const {
    funConfig,
    xpService,
    rankService,
    dailyService,
    coinsService,
    relationshipService,
    gameService,
    shopService,
    effectsRepository,
    repository,
    groupRepository,
    factionService,
    bridgeService,
    missionService,
    eventAggregationService,
    groupEventRepository,
    eventService,
    casinoService,
    tarotService,
    marketService,
    stockService,
    jobService,
    chaosService,
    chaosEventService,
    propertyService,
    houseService,
    houseLinkService,
    avatarService,
    carService,
    carLinkService,
    visitService,
    giftService,
    robberyService,
    roastService,
    newsService,
    changelogService,
    journalMessageRepository,
    personaRecentMessageRepository,
    personaFollowupService,
    personaReflectionService,
    achievementService,
    cardService,
    qmpService,
    casinoRepository,
    groupMemoryService,
    personaSocialHintService,
    personaChemistryService,
    personaService,
    personaContextService,
    dispatchPersonaAutonomousAction,
    loreReconciliationService,
    threadContextService,
    memoryIngestionService,
    memoryDecayService,
    personaIdentityService,
    socialMemoryService,
    profileService,
    socialHooks,
    flavorService,
    reactionMediaService,
    getContactDisplayName,
    listContacts,
    sendText,
    sendImage,
    sendSticker,
    sendVideo,
    sendAudioSticker,
    socialMediaService,
    socialAlbumService,
    interactionService,
    stickerSoundCapture,
    sendAlbumMenu,
    sendSocialPhotos,
    getGroupWhitelistJids,
    getLogger,
    identityMap,
    membershipService,
    prefsRepository,
    nsfwVoteRepository,
    nsfwService,
    dailyChallengeService,
    imageGenerationService,
    farewellService,
    registrationService,
    bondService,
    bountyService,
    trialService,
    gameManager = null,
  } = deps;

  const {
    sock,
    chatJid,
    actorJid,
    isGroup,
    text: incomingText,
    messageType,
    mediaMimeType = '',
    appConfig,
    mentionedJids = [],
    rawMentionedJids = [],
    quotedParticipant = '',
    quotedMessageId = '',
    quotedText = '',
    messageId = '',
    messageKey,
    rawMessage = null,
  } = ctx;

  // Timestamp real da mensagem (enviada pelo usuário, não processada pelo bot)
  const rawTs = rawMessage?.messageTimestamp;
  const msgTimeMs = rawTs
    ? (typeof rawTs === 'number' ? rawTs : Number(rawTs)) * 1000
    : Date.now();

  if (!funConfig?.enabled) {
    return { handled: false, skipFlows: false };
  }

  const groupWhitelist =
    typeof getGroupWhitelistJids === 'function'
      ? getGroupWhitelistJids(appConfig || funConfig)
      : getFunGroupWhitelistSet(funConfig);

  const scope = resolveFunScope({
    chatJid,
    isGroup,
    funConfig,
    groupWhitelist,
  });

  const socialTransport = () => {
    const options = funConfig.replyQuoted !== false && rawMessage?.key ? { quoted: rawMessage } : undefined;
    return {
      canUsePrivately: (command) => isGroup && funConfig.allowDm !== false &&
        !checkCommandAccess({ command, disabledCommands: funConfig.disabledCommands }).disabled,
      sendMenu: (payload) => sendAlbumMenu(sock, chatJid, payload, options),
      sendPhotos: (images) => sendSocialPhotos(sock, chatJid, images, options),
      sendSticker: (buffer) => sendSticker(sock, chatJid, buffer, options),
      sendVideo: (buffer) => sendVideo(sock, chatJid, buffer, options),
      sendAudioSticker: (payload) => sendAudioSticker(sock, chatJid, payload, options),
      sendText: (body) => sendText(sock, chatJid, body, options),
      async fetchLinkedVideo(video, asSticker, allowAudio, sendVideoFile) {
        const requestAudio = asSticker && allowAudio;
        const result = await socialMediaService.fetchMedia({
          ...video, asSticker, videoOnly: true, ffmpegPath: funConfig.stickerFfmpegPath,
          ...(requestAudio ? { offerAudio: true } : {}),
          ...(requestAudio && funConfig.stickerStrategy === 'adaptive-cbr' ? { stickerStrategy: funConfig.stickerStrategy } : {}),
        }, sendVideoFile);
        if (!result.ok) throw new Error('social-album-video-unavailable');
        return result;
      },
    };
  };
  const albumReply = socialAlbumService && readSocialAlbumReply(rawMessage);
  if (albumReply) {
    const handled = await socialAlbumService.handle({
      reply: albumReply,
      chatJid,
      messageKey: rawMessage.key,
      transport: socialTransport(),
      async authorize(command) {
        if (!scope.eligible) return { allowed: false };
        const rates = isGroup ? groupRepository?.resolveEffectiveRates?.(scope.scopeKey, funConfig) : null;
        const disabledCommands = rates?.disabledCommands || funConfig.disabledCommands;
        if (rates?.enabled === false || checkCommandAccess({ command, disabledCommands }).disabled) return { allowed: false };
        if (!isGroup) {
          const check = await membershipService?.verifySharedGroupMember?.({ sock, chatJid, messageKey: rawMessage.key });
          if (check?.ok !== true || check.isMember !== true) return { allowed: false };
        }
        return {
          allowed: true,
          allowAudio: typeof sendAudioSticker === 'function' && !checkCommandAccess({
            command: FUN_COMMANDS.STICKER_AUDIO, disabledCommands,
          }).disabled,
        };
      },
    });
    if (handled) return { handled: true, skipFlows: true, reason: 'social-album-reply' };
  }

  if (!scope.eligible) {
    return { handled: false, skipFlows: false, reason: scope.reason };
  }

  let userJid = String(actorJid || '').trim();
  // Em DM o actor pode ser o remoteJid se actorJid vazio
  if ((!userJid || !isUserJid(userJid)) && !isGroup && isUserJid(chatJid)) {
    userJid = String(chatJid).trim();
  }
  if (!userJid || !isUserJid(userJid)) {
    return { handled: false, skipFlows: false, reason: 'no-actor' };
  }
  // Prefer PN canônico para DM (mapa lid→pn se existir)
  if (identityMap?.resolve) {
    const resolved = String(identityMap.resolve(userJid) || '').trim();
    if (resolved && isUserJid(resolved)) userJid = resolved;
  }

  const prefix = funConfig.prefix || '/';
  const tap = readFunAction(rawMessage);
  const action = tap
    ? tap.ours && !rawMessage.key?.fromMe && interactionService?.consume({
        ...tap, chatJid, actorJid: userJid, resolve: jid => identityMap?.resolve?.(jid) || jid,
      })
    : stickerSoundCapture?.consume(chatJid, userJid, rawMessage, prefix);
  const text = action ? action.command : incomingText;
  const parsedCommand = parseFunCommand(text, prefix);
  if (tap && (!action || !parsedCommand)) {
    return { handled: tap.ours, skipFlows: tap.ours, reason: 'unknown-interaction' };
  }
  const isCommand = parsedCommand != null;
  const isDm = Boolean(scope.isDm);
  const isSocialMediaDm = isDm && (Object.hasOwn(FUN_SOCIAL_MEDIA_COMMANDS, parsedCommand?.command)
    || parsedCommand?.command === FUN_COMMANDS.STICKER_PACK);

  // O jornal mantém sua própria fonte por grupo: texto bruto de retenção curta,
  // escrito de forma observacional para nunca atrasar o caminho crítico.
  if (isGroup && scope.scopeKey && funConfig.groupNewsMessageHistoryEnabled !== false) {
    try {
      journalMessageRepository?.recordMessage?.({
        scopeKey: scope.scopeKey,
        messageId,
        authorJid: userJid,
        source: 'human',
        messageType,
        text,
        quotedText,
        mentionedJids,
        now: msgTimeMs,
        prefix,
      });
    } catch {
      // captura do jornal nunca quebra a mensagem, comando ou persona
    }
  }

  // Intercepta mensagens de cadastro em andamento no privado (usuário, senha, PIN, etc.)
  const nowMs = Date.now();
  if (isDm && registrationService?.hasActiveSession?.(userJid, nowMs)) {
    if (action) return { handled: true, skipFlows: true, reason: 'dm-registration-session' };
    const sessionRes = await registrationService.handleIncomingMessage({
      userJid,
      text,
      isGroup: false,
      now: nowMs,
    });
    if (sessionRes?.handled) {
      if (sessionRes.message && typeof sendText === 'function') {
        await sendText(sock, userJid, sessionRes.message);
      }
      return {
        handled: true,
        skipFlows: true,
        reason: 'dm-registration-session',
        isDm: true,
      };
    }
  }

  // DM: só comandos (jogos com continuidade, saldo, etc.) — sem XP passivo
  if (isDm && funConfig.dmCommandsOnly !== false && !isCommand) {
    return { handled: false, skipFlows: false, reason: 'dm-commands-only' };
  }

  // Resolve escopo real no privado (membership whitelist)
  if (isDm) {
    const replyDmEarly = async (body) => {
      if (typeof sendText !== 'function') return;
      const content = String(body || '').trim();
      if (!content) return;
      await sendText(sock, userJid, content);
    };

    if (isSocialMediaDm) {
      const membership = await membershipService?.verifySharedGroupMember?.({
        sock, chatJid, messageKey: messageKey || rawMessage?.key,
      });
      if (!membership?.ok || !membership.isMember) {
        const reason = membership?.ok ? 'not-member' : 'membership-check-failed';
        const body = membership?.ok
          ? 'Para usar este comando no privado, você precisa estar em um grupo comigo.'
          : 'Não consegui verificar se temos um grupo em comum. Tente novamente em instantes.';
        if (isUserJid(chatJid) && typeof sendText === 'function') await sendText(sock, chatJid, body);
        return { handled: true, skipFlows: true, reason, isDm: true };
      }
    } else if (parsedCommand?.command === 'group_scope' || parsedCommand?.command === 'cadastrar') {
      // /grupo e /cadastrar funcionam sem exigir preferred scope antecipado
      scope.scopeKey = '';
      scope.reason = `dm-${parsedCommand.command}`;
    } else if (membershipService?.resolveDmScope && prefsRepository) {
      const prefs = prefsRepository.get(userJid);
      const isSensitiveDmCommand = Boolean(
        parsedCommand?.command && DM_SENSITIVE_COMMANDS.has(parsedCommand.command)
      );
      const dm = await membershipService.resolveDmScope({
        sock,
        userJid,
        funConfig,
        preferredScopeKey: prefs.preferredScopeKey,
        lastGroupJid: prefs.lastGroupJid,
        forceRefresh: isSensitiveDmCommand,
      });

      if (!dm.ok) {
        if (dm.reason === 'membership-check-failed') {
          await replyDmEarly(
            'Não foi possível validar sua participação no grupo agora. Tente novamente em instantes.'
          );
          return {
            handled: true,
            skipFlows: true,
            reason: 'membership-check-failed',
            isDm: true,
          };
        }
        if (dm.reason === 'need-group-pick') {
          const lines = [
            'Você está em *vários* grupos liberados.',
            'Escolha o escopo pro privado com `/grupo`:',
            '',
          ];
          (dm.groups || []).forEach((g, i) => {
            lines.push(`${i + 1}. *${g.name || 'Grupo'}*`);
          });
          lines.push('', 'Ex.: `/grupo 1`');
          await replyDmEarly(lines.join('\n'));
          return {
            handled: true,
            skipFlows: true,
            reason: 'need-group-pick',
            isDm: true,
          };
        }
        if (dm.reason === 'not-member' || dm.reason === 'no-whitelist' || dm.reason === 'dm-needs-whitelist') {
          await replyDmEarly(
            [
              'Privado só funciona se você for *membro de um grupo liberado* deste bot.',
              'Entre no grupo da whitelist e use os comandos no privado de novo.',
            ].join('\n')
          );
          return {
            handled: true,
            skipFlows: true,
            reason: dm.reason,
            isDm: true,
          };
        }
        return { handled: false, skipFlows: false, reason: dm.reason || 'dm-scope-fail' };
      }

      scope.scopeKey = dm.scopeKey;
      scope.reason = `dm:${dm.source}`;
      scope.dmGroups = dm.groups;
      // grava preferred se veio de single/last
      if (dm.source === 'single' || dm.source === 'last-group') {
        prefsRepository.setPreferredScope?.(userJid, dm.scopeKey);
      }
    } else {
      // fallback sem membership service (testes legados): não aceita DM
      return { handled: false, skipFlows: false, reason: 'dm-membership-unavailable' };
    }
  }

  if (!scope.scopeKey && !isSocialMediaDm && parsedCommand?.command !== 'group_scope' && parsedCommand?.command !== 'cadastrar') {
    return { handled: false, skipFlows: false, reason: 'no-scope' };
  }

  // Purga: registra atividade de chat do jogador no escopo.
  // Fonte canônica do chaosEventService — independe do TMB.
  // Cobertura: toda mensagem recebida (comando ou não), em grupo ou DM com scope.
  if (scope.scopeKey && userJid) {
    try {
      chaosEventService?.registerActivity?.(scope.scopeKey, userJid, msgTimeMs);
    } catch {
      // tracker nunca pode derrubar o pipeline
    }
  }

  // Em grupo: memoriza last group pro DM
  if (!isDm && scope.scopeKey?.endsWith?.('@g.us') && prefsRepository?.touchLastGroup) {
    try {
      prefsRepository.touchLastGroup(userJid, scope.scopeKey);
    } catch {
      // ignore
    }
  }

  const effectiveRates =
    typeof groupRepository?.resolveEffectiveRates === 'function' && scope.scopeKey
      ? groupRepository.resolveEffectiveRates(scope.scopeKey, funConfig)
      : {
          enabled: true,
          xpMin: funConfig.xpMin,
          xpMax: funConfig.xpMax,
          cooldownMs: funConfig.cooldownMs,
          levelUpAnnounce: funConfig.announceLevelUp !== false,
          dailyXp: funConfig.dailyXp,
          dailyCoins: funConfig.dailyCoins,
          rankLimit: funConfig.rankLimit,
          worldEventsEnabled: true,
          permitirNsfw: false,
          disabledCommands: Array.isArray(funConfig.disabledCommands) ? funConfig.disabledCommands : [],
          source: 'global',
        };

  if (effectiveRates.enabled === false) {
    return { handled: false, skipFlows: false, reason: 'group-disabled' };
  }

  // No DM a resposta já é privada (chatJid = user)
  const preferPrivate = shouldReplyCommandInPrivate(
    parsedCommand?.command,
    funConfig,
    isGroup
  );

  const userFmt = createUserFormatter({
    getContactDisplayName,
    mentionUsers: funConfig.mentionUsers !== false,
    resolveNickname: (jid) => {
      if (!profileService?.getNickname || !scope?.scopeKey) return '';
      try {
        return profileService.getNickname(jid, scope.scopeKey) || '';
      } catch {
        return '';
      }
    },
  });
  const formatUser = (jid) => userFmt.formatUser(jid);

  // Mensagem original (WAMessage) para reply/citação no WhatsApp
  const quoteSource =
    rawMessage && typeof rawMessage === 'object' && rawMessage.key ? rawMessage : null;
  const useQuoted = funConfig.replyQuoted !== false && Boolean(quoteSource);

  /**
   * Toda resposta em grupo marca o autor do comando (quem disparou),
   * para não se perder com várias pessoas jogando ao mesmo tempo.
   */
  const withActorTag = (body) =>
    ensureActorMention(body, userJid, {
      mentionUsers: funConfig.mentionUsers !== false,
      isGroup,
      track: (j) => userFmt.trackMention(j),
    });

  const buildSendOpts = (mentions = []) => {
    const opts = {};
    if (mentions.length) opts.mentions = mentions;
    if (useQuoted) opts.quoted = quoteSource;
    return Object.keys(opts).length ? opts : undefined;
  };

  const recordJournalBotMessage = (sent, content) => {
    if (!isGroup || funConfig.groupNewsMessageHistoryEnabled === false) return;
    const messageId = String(sent?.key?.id || '').trim();
    if (!messageId) return;
    try {
      journalMessageRepository?.recordMessage?.({
        scopeKey: scope.scopeKey,
        messageId,
        source: 'bot',
        messageType: 'text',
        text: content,
        now: Date.now(),
        prefix,
      });
    } catch {
      // registro conversacional não pode afetar a resposta já entregue
    }
  };

  const replyToChat = async (body) => {
    if (typeof sendText !== 'function') return;
    const content = withActorTag(String(body || '').trim());
    if (!content) return;
    const mentions = userFmt.takeMentions();
    const sent = await sendText(sock, chatJid, content, buildSendOpts(mentions));
    recordJournalBotMessage(sent, content);
  };

  /**
   * Legado: handlers que pediam “privado” agora vão pro MESMO chat (grupo).
   * Nunca envia 1:1 — evita ban por spam do WhatsApp.
   */
  const replyPrivate = async (body) => {
    await replyToChat(body);
  };

  /** Sempre no chat atual (grupo ou DM se o user escreveu no PV). */
  const reply = async (body) => {
    await replyToChat(body);
  };

  // O transporte dos menus de álbum aceita payloads Baileys e já passa
  // pela fila de saída do Fun, inclusive para envio de pacotes.
  const replyActions = interactionService && (async ({
    text: body, mentions = [], buttons, ttlMs, quoted = quoteSource,
  }) => {
    const content = isCommand ? withActorTag(body) : body;
    // O corpo do cartão não renderiza @LID como o WhatsApp faz no texto
    // comum. Mude só o prefixo automático, mantendo o texto nativo no fallback.
    const plainBody = String(body || '').trim();
    let menuBody = content;
    if (isCommand && content !== plainBody) {
      const label = [userFmt.resolveNickname(userJid), getContactDisplayName?.(userJid), rawMessage?.pushName]
        .map(value => String(value || '').replace(/\s+/g, ' ').trim().replace(/^@+/, ''))
        .find(value => /\p{L}/u.test(value) && !value.includes('@'));
      menuBody = label ? `@${label}\n${plainBody}` : plainBody;
    }
    const tags = funConfig.mentionUsers === false
      ? []
      : [...new Set([...mentions, ...(isCommand ? userFmt.takeMentions() : [])])];
    const options = funConfig.replyQuoted !== false && quoted?.key ? { quoted } : {};
    const choices = buttons.map(button => {
      const parsed = parseFunCommand(button.command, prefix);
      if (!parsed) throw new Error('invalid-fun-action-command');
      return { ...button, media: parsed.command === FUN_COMMANDS.STICKER_PACK };
    });
    const sent = await interactionService.send({
      chatJid, actorJid: userJid, text: content, mentions: tags, buttons: choices, ttlMs,
      sendMenu: payload => sendAlbumMenu(sock, chatJid, {
        ...payload, interactive: { ...payload.interactive, body: menuBody },
      }, options),
      sendFallback: fallback => sendText(sock, chatJid, fallback, { ...options, mentions: tags }),
    });
    if (!sent?.skipped) recordJournalBotMessage(sent, content);
    return sent;
  });

  const replyImage = async (imageBuffer, caption = '') => {
    if (typeof sendImage !== 'function') return;
    // caption também identifica o autor no grupo
    const cap = withActorTag(String(caption || '').trim());
    const mentions = userFmt.takeMentions();
    const sendOpts = buildSendOpts(mentions);
    await sendImage(
      sock,
      chatJid,
      {
        imageBuffer,
        caption: cap,
        mimeType: 'image/png',
        mentions,
      },
      sendOpts
    );
  };

  const replyImageUrl = async (imageUrl, caption = '', mimeType = '') => {
    if (typeof sendImage !== 'function') return;
    const url = String(imageUrl || '').trim();
    if (!url) return;
    const cap = withActorTag(String(caption || '').trim());
    const mentions = userFmt.takeMentions();
    const sendOpts = buildSendOpts(mentions);

    const ua = 'TooManyBots-Fun/1.0 (https://github.com/anomalyco/TooManyBots_Interpreter)';

    let imageBuffer;
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': ua },
      });
      if (!response.ok) throw new Error(`fetch-${response.status}`);
      imageBuffer = Buffer.from(await response.arrayBuffer());
    } catch {
      return sendImage(sock, chatJid, { imageUrl: url, caption: cap, mimeType, mentions }, sendOpts);
    }

    return sendImage(
      sock,
      chatJid,
      { imageBuffer, caption: cap, mimeType, mentions },
      sendOpts
    );
  };

  /** Figurinha sempre no chat atual (grupo ou DM), não no “modo privado de rank”. */
  const replySticker = async (stickerBuffer) => {
    if (typeof sendSticker !== 'function') {
      throw new Error('sticker-sender-unavailable');
    }
    return sendSticker(sock, chatJid, stickerBuffer, useQuoted ? { quoted: quoteSource } : undefined);
  };

  const replyVideo = async (videoBuffer) => {
    if (typeof sendVideo !== 'function') throw new Error('video-sender-unavailable');
    return sendVideo(sock, chatJid, videoBuffer, useQuoted ? { quoted: quoteSource } : undefined);
  };

  const worldEventsOn = effectiveRates?.worldEventsEnabled !== false;

  const isDirectBotMessage = () => {
    try {
      const botJids = collectBotJids(sock, identityMap);
      if (!botJids.size) return false;
      const { mention, atMention } = detectTrigger({
        text,
        mentionedJids,
        botJids: [...botJids],
        identityMap,
        customAliases: funConfig?.customAliases,
        allowNaturalMentions: funConfig?.allowNaturalMentions,
      });
      if (mention || atMention) return true;
      const quotedRaw = normalizeJid(quotedParticipant);
      if (quotedRaw && (botJids.has(quotedRaw) || botJids.has(resolveJid(quotedRaw, identityMap)))) {
        return true;
      }
    } catch {
      // fallback gracioso
    }
    return false;
  };

  /** Sorteio de evento pelo bot — anúncio sempre no grupo.
   *  world events off → só happy hour (trégua e mercado auto ficam off).
   *  happyHourAutoEnabled=false no grupo → happy hour nunca dispara
   *  (mesma semântica granular do relógio do mundo, fun/index.js).
   */
  async function maybeAutoEvent(now = Date.now()) {
    if (!isGroup || !eventService?.tryAutoSpawn) return null;
    if (isWorldQuietHours(funConfig, now)) return null;
    if (isDirectBotMessage()) return null;
    if (
      typeof groupRepository?.isGranularEventEnabled === 'function' &&
      groupRepository.isGranularEventEnabled(scope.scopeKey, 'happyHour', funConfig) === false
    ) {
      return null; // grupo desativou happy hour — não sorteia
    }
    try {
      const spawned = eventService.tryAutoSpawn({
        scopeKey: scope.scopeKey,
        funConfig,
        now,
        happyOnly: !worldEventsOn,
      });
      if (!spawned?.ok) return null;
      const msg =
        typeof eventService.formatAnnouncement === 'function'
          ? eventService.formatAnnouncement(spawned)
          : '';
      if (msg) await replyToChat(msg);
      return spawned;
    } catch (err) {
      getLogger?.()?.debug?.(
        { err: { message: err?.message || 'auto-event' } },
        'Fun auto-event failed'
      );
      return null;
    }
  }

  /** Evento de mercado de arte (preços da galeria). */
  async function maybeAutoMarket(now = Date.now()) {
    if (!isGroup || !marketService?.tryAutoMarketEvent) return null;
    if (!worldEventsOn) return null;
    if (isWorldQuietHours(funConfig, now)) return null;
    if (isDirectBotMessage()) return null;
    if (
      typeof groupRepository?.isGranularEventEnabled === 'function' &&
      groupRepository.isGranularEventEnabled(scope.scopeKey, 'market', funConfig) === false
    ) {
      return null; // grupo desativou mercado auto — não anuncia
    }
    try {
      const hit = await marketService.tryAutoMarketEvent({
        scopeKey: scope.scopeKey,
        funConfig,
        now,
      });
      if (!hit?.ok || !hit.announce) return hit;
      const msg = marketService.formatEventAnnouncement(hit, getContactDisplayName);
      if (msg) await replyToChat(msg);
      // se quebrou item, tenta avisar o dono no PV
      if (hit.broken?.userJid && typeof sendText === 'function') {
        try {
          await sendText(
            sock,
            hit.broken.userJid,
            [
              '💥 *Sua peça quebrou no ateliê!*',
              `*${hit.broken.itemName}* precisa de conserto (*${hit.broken.repairCost}* coins).`,
              `\`/consertar ${String(hit.broken.inventoryId).slice(0, 8)}\` · \`/inventario\``,
            ].join('\n')
          );
        } catch {
          // ignore DM fail
        }
      }
      return hit;
    } catch (err) {
      getLogger?.()?.debug?.(
        { err: { message: err?.message || 'auto-market' } },
        'Fun auto-market failed'
      );
      return null;
    }
  }

  /** Quem é Mais Provável? — chance pequena por mensagem normal do grupo. */
  async function maybeAutoQmp(now = Date.now()) {
    if (!isGroup || !qmpService?.tryAutoTrigger) return null;
    if (funConfig.qmpEnabled === false) return null;
    if (isWorldQuietHours(funConfig, now)) return null;
    if (isDirectBotMessage()) return null;
    try {
      const hit = await qmpService.tryAutoTrigger({
        scopeKey: scope.scopeKey,
        funConfig,
        now,
        getParticipantJids: async () => {
          const members = await listCanonicalGroupParticipantJids(
            sock,
            scope.scopeKey,
            identityMap
          );
          return [...new Set([...members, userJid])];
        },
      });
      if (!hit?.ok || !hit.question) return hit;
      const msg = qmpService.formatQuestionAnnouncement(hit.question, {
        voteCount: 0,
        auto: true,
      });
      if (msg) await replyToChat(msg);
      return hit;
    } catch (err) {
      getLogger?.()?.debug?.(
        { err: { message: err?.message || 'auto-qmp' } },
        'Fun auto-QMP failed'
      );
      return null;
    }
  }

  let loreTaskRoute;
  if (isGroup && !isCommand && scope.scopeKey && personaService?.classifyLoreTask) {
    try {
      loreTaskRoute = personaService.classifyLoreTask({
        scopeKey: scope.scopeKey, authorJid: userJid, text, messageType, quotedParticipant,
        quotedMessageId, quotedText, rawMessage, sock, identityMap, funConfig,
      });
    } catch (err) {
      loreTaskRoute = { type: 'ignored' };
      getLogger?.()?.warn?.('[persona] falha ao classificar pedido de lore: %s', String(err?.name || 'error'));
    }
  }

  // Apenas respostas a envios confirmados da própria persona contam como evidência.
  if (isGroup && !isCommand && !loreTaskRoute && quotedMessageId && !rawMessage?.key?.fromMe) {
    personaReflectionService?.observeOutcome({
      scopeKey: scope.scopeKey, quotedMessageId, messageId, memberJid: userJid, text,
      funConfig, now: Date.now(),
    });
  }
  if (isGroup && funConfig.worldAutonomous === false && scope.scopeKey) {
    personaReflectionService?.schedule({ groups: [scope.scopeKey], funConfig, now: Date.now() });
  }

  // Buffer próprio da persona: contexto conversacional curto e persistente.
  // Não é o jornal diário e nunca afeta o fluxo principal se a gravação falhar.
  if (isGroup && !loreTaskRoute && scope.scopeKey && funConfig.personaImmediateContextEnabled !== false) {
    try {
      personaRecentMessageRepository?.recordMessage?.({
        scopeKey: scope.scopeKey,
        messageId,
        authorJid: userJid,
        authorLabel: displayNameOnly(getContactDisplayName, userJid),
        source: 'human',
        messageType,
        text,
        quotedText,
        mentionedJids,
        now: msgTimeMs,
      });
      personaFollowupService?.observeHumanMessage?.({
        scopeKey: scope.scopeKey,
        messageId,
        now: Date.now(),
      });
      if (Math.random() < 0.01) {
        personaRecentMessageRepository?.pruneOlderThan?.(
          scope.scopeKey,
          msgTimeMs - (Number(funConfig.personaImmediateContextRetentionMs) || 24 * 60 * 60_000)
        );
      }
    } catch {
      // contexto imediato nunca quebra comando, XP ou persona
    }
  }

  // Lore seletiva: observa chat do grupo (async extract em batch; ignora comandos)
  if (isGroup && !loreTaskRoute && groupMemoryService?.observeMessage && scope.scopeKey) {
    try {
      groupMemoryService.observeMessage({
        scopeKey: scope.scopeKey,
        userJid,
        text,
        messageType,
        messageId,
        quotedText,
        quotedParticipant,
        quotedParticipantName: quotedParticipant && typeof getContactDisplayName === 'function'
          ? getContactDisplayName(quotedParticipant)
          : '',
        mentionedJids: Array.isArray(mentionedJids) ? mentionedJids : [],
        funConfig,
        now: Date.now(),
        isGroup: true,
      });
    } catch {
      // memória nunca quebra o fluxo
    }
  }

  const preferenceMemory = isGroup && !loreTaskRoute && scope.scopeKey ? extractPreferenceMemory(text) : null;
  if (preferenceMemory) {
    try {
      profileService?.appendPreference?.({
        userJid,
        scopeKey: scope.scopeKey,
        preference: preferenceMemory.extras,
        funConfig,
        now: Date.now(),
      });
    } catch {
      // perfil nunca quebra o fluxo
    }
    try {
      groupMemoryService?._pushRaw?.(scope.scopeKey, {
        userJid,
        name: displayNameOnly(getContactDisplayName, userJid),
        text: preferenceMemory.lore,
        at: Date.now(),
      });
    } catch {
      // lore nunca quebra o fluxo
    }
  }

  // Eventos de grupo são observacionais: a extração pode usar LLM, mas nunca atrasa
  // comandos, XP ou a persona. `msgTimeMs` mantém "amanhã" ancorado no envio real.
  if (isGroup && eventAggregationService?.observeMessage && scope.scopeKey) {
    void eventAggregationService.observeMessage({
      scopeKey: scope.scopeKey,
      userJid,
      text,
      messageId,
      quotedText,
      mentionedJids,
      msgTimeMs,
      funConfig,
      getContactDisplayName,
      isGroup: true,
    }).catch((err) => {
      getLogger?.()?.debug?.('[fun/events] observação falhou: %s', String(err?.message || err));
    });
  }

  // Inferência social roda em lote e nunca aguarda o LLM no caminho da mensagem.
  if (isGroup && personaSocialHintService?.observeMessage && scope.scopeKey) {
    try {
      personaSocialHintService.observeMessage({
        scopeKey: scope.scopeKey, userJid, text, messageType, funConfig, now: Date.now(), isGroup: true,
      });
    } catch {
      // pistas sociais nunca quebram o fluxo
    }
  }

  // Química social roda em lote (só contagem, sem timer) e nunca aguarda o LLM no caminho da mensagem.
  if (isGroup && personaChemistryService?.observeMessage && scope.scopeKey) {
    try {
      personaChemistryService.observeMessage({
        scopeKey: scope.scopeKey, userJid, text, messageType, funConfig, now: Date.now(), isGroup: true,
      });
    } catch {
      // química social nunca quebra o fluxo
    }
  }

  // Persona (Bot Membro Vivo): observa estilo do grupo e tenta responder passivamente
  // após o roteamento de comandos. Nunca quebra o pipeline.
  if (isGroup && personaService && scope.scopeKey) {
    try {
      // Pedido explícito para esquecer/corrigir lore é reconciliado fora do
      // caminho crítico da mensagem. A LLM só escolhe IDs da lore deste grupo.
      if (!isCommand && !loreTaskRoute && loreReconciliationService?.observe) {
        void loreReconciliationService.observe({
          scopeKey: scope.scopeKey,
          text,
          quotedText,
          quotedParticipant,
          quotedParticipantName: quotedParticipant && typeof getContactDisplayName === 'function'
            ? getContactDisplayName(quotedParticipant)
            : '',
          authorJid: userJid,
          authorName: typeof getContactDisplayName === 'function'
            ? getContactDisplayName(userJid)
            : '',
          mentionedJids: Array.isArray(mentionedJids) ? mentionedJids : [],
          messageKey: rawMessage?.key || (messageId ? { remoteJid: scope.scopeKey, id: messageId } : null),
          sock,
          sendText,
          funConfig,
          now: msgTimeMs,
        }).catch(() => {});
      }
      if (!loreTaskRoute && personaService.observeMessage) {
        personaService.observeMessage({
          scopeKey: scope.scopeKey,
          userJid,
          text,
          messageType,
          funConfig,
          now: Date.now(),
        });
        // Deriva/persiste o perfil de voz do grupo com debounce interno (não grava a cada msg).
        personaService.maybeDeriveProfile?.(scope.scopeKey, funConfig, Date.now());
      }
      const quotedRaw = normalizeJid(quotedParticipant);
      const quotedJid = resolveJid(quotedRaw, identityMap) || quotedRaw;
      const botJids = quotedJid ? collectBotJids(sock, identityMap) : new Set();
      const quotedParticipantIsBot = botJids.has(quotedJid) || botJids.has(quotedRaw);
      const memoryEvent = {
        scopeKey: scope.scopeKey, authorJid: userJid, text, messageId, quotedMessageId,
        quotedText, quotedParticipant: quotedJid, quotedParticipantIsBot,
        mentionedJids, occurredAt: msgTimeMs, threadTtlMs: funConfig.personaThreadTtlMs,
        maxContextItems: funConfig.personaMemoryMaxContextItems, funConfig,
      };
      const resolvedThread = !loreTaskRoute && funConfig.personaMemoryEnabled !== false && threadContextService
        ? threadContextService.resolve(memoryEvent).thread
        : null;
      if (!loreTaskRoute && funConfig.personaMemoryEnabled !== false) {
        try {
          const ingestion = memoryIngestionService?.observe?.({ ...memoryEvent, threadKey: resolvedThread?.threadKey || '' });
          const memory = ingestion?.ok !== false ? ingestion?.memory : null;
          if (memory?.factKey && memory?.subjectUserJid) {
            memoryDecayService?.reconcile?.({
              scopeKey: memory.scopeKey,
              subjectUserJid: memory.subjectUserJid,
              factKey: memory.factKey,
              now: msgTimeMs,
            });
          }
          threadContextService?.observe?.(memoryEvent, resolvedThread);
          memoryDecayService?.expireScope?.(scope.scopeKey, msgTimeMs);
          const socialSignal = socialMemoryService?.observe?.(memoryEvent);
          personaIdentityService?.refresh?.({
            scopeKey: scope.scopeKey,
            ...socialMemoryService?.toIdentityInput?.(socialSignal),
            now: msgTimeMs,
          });
        } catch { /* memória observacional não interrompe o pipeline */ }
      }
      if (personaService.tryRespond && !isCommand) {
        const responseContextPack = !loreTaskRoute && funConfig.personaMemoryEnabled !== false && personaContextService
          ? personaContextService.build(memoryEvent)
          : null;
        const groupSettings = groupRepository?.getGroupSettings
          ? groupRepository.getGroupSettings(scope.scopeKey)
          : null;
        if (process.env.FUN_PERSONA_DEBUG_LOG === '1') {
          getLogger?.()?.info?.(
            '[persona-debug] tryRespond chamado scope=%s text=%j mentionedJids=%j quoted=%j msgType=%s settingsPersona=%s',
            scope.scopeKey, String(text || '').slice(0, 80), mentionedJids, quotedParticipant, messageType, groupSettings?.personaEnabled
          );
        } else {
          getLogger?.()?.info?.(
            '[persona] tryRespond scope=%s textLength=%d mentionCount=%d hasQuote=%s msgType=%s settingsPersona=%s',
            redactScopeForLog(scope.scopeKey),
            String(text || '').length,
            Array.isArray(mentionedJids) ? mentionedJids.length : 0,
            Boolean(quotedParticipant),
            messageType,
            groupSettings?.personaEnabled
          );
        }
        void personaService.tryRespond({
          replyActions,
          scopeKey: scope.scopeKey,
          text,
          mentionedJids,
          rawMentionedJids,
          quotedParticipant,
          quotedMessageId,
          quotedText,
          messageId: String(messageId || '').trim(),
          loreTaskRoute,
          quoteSource,
          rawMessage: rawMessage || ctx.rawMessage || quoteSource,
          responseContextPack,
          authorJid: userJid,
          messageType,
          sock,
          identityMap,
          groupSettings,
          funConfig,
          replyImageUrl,
          replySticker,
          dispatchAutonomousAction: dispatchPersonaAutonomousAction
            ? (action, targetMeta) => dispatchPersonaAutonomousAction({
                sock,
                mentionUsers: funConfig.mentionUsers,
                scopeKey: scope.scopeKey,
                action,
                quoteSource: targetMeta?.targetQuoteSource || action?.targetQuoteSource || quoteSource,
                messageKey: targetMeta?.targetKey || targetMeta?.targetMessageKey || action?.targetKey || action?.targetMessageKey || rawMessage?.key || null,
              })
            : null,
          now: Date.now(),
        }).then((r) => {
          if (r?.responded && r?.trigger !== 'lore-task') {
            if (r?.trigger === 'autonomous') {
              console.log(`[fun/autonomy] 🎉 Resposta autônoma concluída no grupo ${scope.scopeKey}! MsgIds: ${JSON.stringify(r.responseMessageIds)}`);
            }
            personaFollowupService?.observePersonaResponse?.({
              scopeKey: scope.scopeKey,
              responseMessageIds: r.responseMessageIds,
              trigger: r.trigger,
              now: Date.now(),
            });
          }
          getLogger?.()?.info?.(
            '[persona-debug] tryRespond resultado responded=%s reason=%s usedFallback=%s',
            r?.responded, r?.reason, r?.usedFallback
          );
        }).catch((err) => {
          getLogger?.()?.warn?.('[persona-debug] tryRespond erro: %s', String(err?.message || err));
          // persona nunca quebra o pipeline
        });
      }
    } catch {
      // persona nunca quebra o pipeline
    }
  } else {
    getLogger?.()?.debug?.(
      '[persona-debug] skip isGroup=%s personaService=%s scopeKey=%s',
      isGroup, Boolean(personaService), scope.scopeKey
    );
  }

  // Purga: resposta de defesa — usa msgTimeMs (hora enviada no WhatsApp), não Date.now().
  // Baileys pode entregar com atraso; o prazo é justo com o timestamp da mensagem.
  if (chaosEventService?.checkMessageForChallenge) {
    try {
      const challengeText = String(text || '').replace(/^[/\\]/, '').trim();
      const challengeResult = chaosEventService.checkMessageForChallenge(
        scope.scopeKey,
        userJid,
        challengeText,
        msgTimeMs || Date.now(),
        funConfig
      );
      if (challengeResult?.matched) {
        const r = challengeResult.result;
        if (r?.attackerJid && r.attackerJid !== userJid) {
          userFmt.trackMention(r.attackerJid);
        }
        if (r?.defended) {
          await reply('🧮 *Conta certa!* Você se defendeu e o assalto foi bloqueado.');
          if (achievementService) {
            await runWithUserLabels(userFmt, () =>
              checkAndAnnounce({
                achievementService,
                userJid,
                scopeKey: scope.scopeKey,
                event: 'purga_defend',
                ctx: { defended: true },
                funConfig,
                getContactDisplayName,
                reply,
              })
            );
          }
        } else if (r?.timedOut) {
          await reply(
            `⏰ *Tempo esgotou!* Perdeu *${r.stolen ?? 0}* coins.` +
            (r.expression != null ? ` (A conta era: ${r.expression} = ${r.correctAnswer})` : '')
          );
        } else if (r?.defended === false) {
          await reply(
            `❌ *Conta errada.* Perdeu *${r.stolen ?? 0}* coins.` +
            (r.expression != null ? ` (A conta era: ${r.expression} = ${r.correctAnswer})` : '')
          );
        }
        if (
          achievementService &&
          r?.ok !== false &&
          r?.defended === false &&
          r?.attackerJid
        ) {
          const unlocked = Array.isArray(r.unlockedAchievements)
            ? r.unlockedAchievements
            : r.unlockedAchievements === undefined &&
                !r?.error &&
                Number(r.stolen) > 0
              ? checkPurgaAssaultWin({
                  achievementService,
                  attackerJid: r.attackerJid,
                  scopeKey: r.scopeKey || scope.scopeKey,
                  stolen: r.stolen ?? 0,
                  targetIsTop1Coins: Boolean(r.targetIsTop1Coins),
                  scopeUsersCount: Number(r.scopeUsersCount) || 0,
                  coins: r.attackerCoins,
                  funConfig,
                })
              : [];
          if (unlocked.length) {
            await runWithUserLabels(userFmt, () =>
              announceAchievements({
                achievementService,
                unlocked,
                userJid: r.attackerJid,
                getContactDisplayName,
                reply,
                funConfig,
              })
            );
          }
        }
        return { handled: true, skipFlows: true, reason: 'challenge-answered' };
      }
    } catch {
      // Defesa nunca pode derrubar o pipeline sob carga
    }
  }

  if (isCommand) {
    try {
      return await runWithUserLabels(userFmt, async () => {
        // Comandos de mesa/social só no grupo
        if (
          isDm &&
          parsedCommand?.command &&
          FUN_PUBLIC_GROUP_COMMANDS.has(parsedCommand.command) &&
          parsedCommand.command !== 'group_scope'
        ) {
          await reply(
            [
              'Esse comando é *só no grupo* (duelo, panelinha, social…).',
              'No privado: jogos solo (`/bj`, `/crash`, `/roleta`, `/slot`), saldo, daily, rank…',
              'Escolher grupo: `/grupo`',
            ].join('\n')
          );
          return { handled: true, skipFlows: true, reason: 'dm-group-only-command' };
        }

        const result = await routeFunCommand({
          text,
          replyActions,
          replyStickerPack: payload => sendAlbumMenu(sock, chatJid, payload, buildSendOpts()),
          armStickerSound: target => stickerSoundCapture?.arm(chatJid, userJid, target) ?? false,
          cancelStickerSound: () => stickerSoundCapture?.cancel(chatJid, userJid) ?? false,
          replyAudioSticker: typeof sendAudioSticker === 'function'
            ? payload => sendAudioSticker(sock, chatJid, payload, buildSendOpts())
            : undefined,
          challengeId: action?.challengeId,
          funConfig,
          userJid,
          adminActor: isGroup ? getTransportGroupActor(rawMessage?.key || messageKey, chatJid, actorJid) : undefined,
          chatJid,
          isGroup,
          scopeKey: scope.scopeKey,
          rankService,
          dailyService,
          coinsService,
          relationshipService,
          gameService,
          shopService,
          effectsRepository,
          repository,
          factionService,
          bridgeService,
          missionService,
          eventService,
          groupEventRepository,
          casinoService,
          tarotService,
          marketService,
          stockService,
          jobService,
          chaosService,
          chaosEventService,
          propertyService,
          houseService,
          houseLinkService,
          avatarService,
          carService,
          carLinkService,
          visitService,
          giftService,
          robberyService,
          roastService,
          newsService,
          changelogService,
          achievementService,
          cardService,
          qmpService,
          casinoRepository,
          groupMemoryService,
          profileService,
          socialHooks,
          flavorService,
          reactionMediaService,
          getContactDisplayName,
          formatUser,
          listContacts,
          reply,
          replyPrivate,
          replyToChat,
          replyImage,
          replyImageUrl,
          replySticker,
          replyVideo,
          socialMediaService,
          openSocialAlbum: socialAlbumService ? (params) => socialAlbumService.open({
            ...params, chatJid, messageKey: rawMessage?.key || messageKey, transport: socialTransport(),
          }) : null,
          sendAudioSticker,
          mentionedJids: action ? [] : mentionedJids,
          quotedParticipant: action ? '' : quotedParticipant,
          effectiveRates,
          sock,
          identityMap,
          preferPrivate,
          membershipService,
          prefsRepository,
          nsfwVoteRepository,
          nsfwService,
          dailyChallengeService,
          imageGenerationService,
          farewellService,
          registrationService,
          bondService,
          bountyService,
          trialService,
          gameManager: deps.gameManager || gameManager,
          dmGroups: scope.dmGroups || null,
          rawMessage,
          messageType,
          mediaMimeType: mediaMimeType || ctx.mediaMimeType || '',
          getLogger,
          msgTimeMs,
          messageId,
          messageKey: rawMessage?.key || null,
        });

        // evento surpresa + mercado de arte só em grupo
        if (!isDm) {
          await maybeAutoEvent(Date.now());
          await maybeAutoMarket(Date.now());
        }

        const skipFlows = Boolean(funConfig.commandExclusive && result?.handled);
        return {
          handled: Boolean(result?.handled),
          skipFlows,
          isCommand: true,
        };
      });
    } catch (error) {
      getLogger?.()?.error?.(
        {
          err: {
            name: error?.name || 'Error',
            message: error?.message || 'fun-command-failed',
          },
          chatJid,
          userJid,
        },
        'Fun command failed'
      );
      return { handled: false, skipFlows: false, isCommand: true, error: true };
    }
  }

  if (!isCountableMessage({ text, messageType })) {
    return { handled: false, skipFlows: false, reason: 'not-countable' };
  }

  // QMP: menção em mensagem normal conta como voto se houver rodada ativa
  if (isGroup && mentionedJids?.length && qmpService) {
    try {
      const passiveVote = await runWithUserLabels(userFmt, async () =>
        tryPassiveQmpVote({
          userJid,
          scopeKey: scope.scopeKey,
          isGroup,
          funConfig,
          qmpService,
          text,
          mentionedJids,
          getContactDisplayName,
          listContacts,
          reply,
          sock,
          identityMap,
        })
      );
      if (passiveVote?.voted) {
        // ainda deixa XP passivo seguir; voto não engole a mensagem
      }
    } catch {
      // voto passivo nunca quebra o pipeline
    }
  }

  try {
    const now = Date.now();
    // Roleta russa: morto virtualmente não ganha XP passivo
    const xpEnabled = effectiveRates.xpEnabled !== false;
    if (xpEnabled && effectsRepository?.isXpBlocked) {
      const dead = effectsRepository.isXpBlocked(userJid, scope.scopeKey, now);
      if (dead.blocked) {
        return {
          handled: false,
          skipFlows: false,
          reason: 'xp-morto',
          xpBlockedUntil: dead.expiresAt,
        };
      }
    }

    let xpMin = effectiveRates.xpMin;
    let xpMax = effectiveRates.xpMax;
    if (xpEnabled && effectsRepository) {
      const boost = effectsRepository.isXpBoostActive(userJid, scope.scopeKey, now);
      if (boost.active) {
        const m = Number(boost.multiplier) || 2;
        xpMin = Math.floor(xpMin * m);
        xpMax = Math.floor(xpMax * m);
      }
    }

    const message = { userJid, scopeKey: scope.scopeKey, now };
    const award = xpEnabled
      ? xpService.awardXp({ ...message, cooldownMs: effectiveRates.cooldownMs, xpMin, xpMax })
      : xpService.countMessage(message);

    if (award.applied && award.leveledUp && effectiveRates.levelUpAnnounce) {
      await runWithUserLabels(userFmt, async () => {
        const name = labelUser(getContactDisplayName, userJid);
        let text = formatLevelUp({
          displayName: name,
          userJid,
          previousLevel: award.previousLevel,
          level: award.level,
          xp: award.xp,
          mentionUsers: funConfig.mentionUsers !== false,
        });
        if (flavorService?.italicLine) {
          try {
            let groupLore = '';
            if (groupMemoryService?.buildLoreContext) {
              try {
                groupLore = groupMemoryService.buildLoreContext(scope.scopeKey, {
                  userJids: [userJid],
                  limit: Infinity,
                  funConfig,
                });
              } catch {
                groupLore = '';
              }
            }
            if (profileService?.buildIdentityBlock) {
              try {
                const idBlock = profileService.buildIdentityBlock(
                  scope.scopeKey,
                  [userJid],
                  funConfig
                );
                if (idBlock) {
                  groupLore = groupLore ? `${groupLore}\n${idBlock}` : idBlock;
                }
              } catch {
                // ignore
              }
            }
            // LLM: nome legível / nick, sem @ (evita ruído no prompt)
            const plain = displayNameOnly(getContactDisplayName, userJid);
            const fl = await flavorService.italicLine('level_up', {
              level: award.level,
              user: plain || userJid?.split?.('@')?.[0] || '',
              groupLore,
            });
            if (fl) text = `${text}\n${fl}`;
          } catch {
            // flavor opcional
          }
        }
        await reply(text);
      });
    }

    const msgCountIncremented =
      award?.reason !== 'xp-morto' &&
      award?.xpBlocked !== true &&
      award?.blocked !== true &&
      !award?.xpBlockedUntil;
    const hitMsg1000 = msgCountIncremented && award?.messageCount === 1000;

    if (
      achievementService &&
      funConfig?.achievementsEnabled !== false &&
      (award?.leveledUp === true || hitMsg1000)
    ) {
      const awardUnlocked = [];
      try {
        if (award?.leveledUp === true) {
          awardUnlocked.push(
            ...(achievementService.check(
              userJid,
              scope.scopeKey,
              'level_up',
              { level: award.level },
              funConfig
            ) || [])
          );
          if (Number(award.level) >= 5 && rankService?.getUserRankPosition) {
            const pos = rankService.getUserRankPosition(userJid, scope.scopeKey);
            if (pos && Number(pos.rank) === 1 && Number(pos.total) >= 5) {
              awardUnlocked.push(
                ...(achievementService.check(
                  userJid,
                  scope.scopeKey,
                  'rank_check',
                  {
                    kind: 'xp',
                    rank: pos.rank,
                    level: award.level,
                    totalUsers: pos.total,
                  },
                  funConfig
                ) || [])
              );
            }
          }
        }
        if (hitMsg1000) {
          awardUnlocked.push(
            ...(achievementService.check(
              userJid,
              scope.scopeKey,
              'message_milestone',
              { messageCount: award.messageCount },
              funConfig
            ) || [])
          );
        }
      } catch {
        /* conquistas best-effort nunca quebram o pipeline */
      }
      if (awardUnlocked.length) {
        await runWithUserLabels(userFmt, () =>
          announceAchievements({
            achievementService,
            unlocked: awardUnlocked,
            userJid,
            getContactDisplayName,
            reply,
            funConfig,
          })
        );
      }
    }

    // evento surpresa + mercado + QMP em mensagem normal do grupo
    if (award.applied || award.reason === 'xp-disabled') {
      await runWithUserLabels(userFmt, async () => {
        await maybeAutoEvent(now);
        await maybeAutoMarket(now);
        await maybeAutoQmp(now);
      });
    }

    return {
      handled: false,
      skipFlows: false,
      passiveXp: award,
    };
  } catch (error) {
    getLogger?.()?.error?.(
      {
        err: {
          name: error?.name || 'Error',
          message: error?.message || 'fun-xp-failed',
        },
        chatJid,
        userJid,
      },
      'Fun passive XP failed'
    );
    return { handled: false, skipFlows: false, error: true };
  }
}
