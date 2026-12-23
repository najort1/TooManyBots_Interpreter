import { FUN_COMMAND_ALIASES, FUN_COMMANDS, FUN_SOCIAL_MEDIA_COMMANDS } from '../constants.js';
import { checkCommandAccess, COMMAND_DISABLED_MESSAGE } from './catalog.js';
import { getReactionKind, normalizeReactionAction } from '../services/reactionMediaService.js';
import { handleXpCommand } from './handlers/xp.js';
import { handleRankCommand } from './handlers/rank.js';
import { handleRankCoinsCommand } from './handlers/rankCoins.js';
import { handleRankMessagesCommand } from './handlers/rankMessages.js';
import { handleAtualizacaoCommand } from './handlers/atualizacao.js';
import { handleInativosCommand } from './handlers/inativos.js';
import { handleDailyCommand } from './handlers/daily.js';
import { handleHelpCommand } from './handlers/help.js';
import { handlePayCommand } from './handlers/pay.js';
import { handleCoinsCommand } from './handlers/coins.js';
import { handleMarryCommand, handleDivorceCommand } from './handlers/marry.js';
import { handleShipCommand } from './handlers/ship.js';
import { handleAcceptCommand, handleDeclineCommand } from './handlers/accept.js';
import {
  handleFlipCommand,
  handleJobCommand,
  handleLuckyCommand,
  handleBetCommand,
} from './handlers/games.js';
import {
  handleShopCommand,
  handleBuyCommand,
  handleTitleCommand,
} from './handlers/shop.js';
import {
  handleFactionCommand,
  handlePanelinhaCommand,
  handlePanelinhaGuideCommand,
  handlePonteCommand,
} from './handlers/faction.js';
import {
  handleMissionCommand,
  handleSquadCommand,
  handleEventCommand,
} from './handlers/mission.js';
import {
  handleRouletteCommand,
  handleSlotCommand,
  handleJackpotCommand,
  handleDiceDuelCommand,
  handleCrashCommand,
  handleCashoutCommand,
  handleBlackjackCommand,
  handleHitCommand,
  handleStandCommand,
  handleTournamentCommand,
  handleRankCasinoCommand,
  handleBingoCommand,
} from './handlers/casino.js';
import { handleGroupScopeCommand } from './handlers/groupScope.js';
import { handleStickerCommand } from './handlers/sticker.js';
import { handleFigAudioCommand } from './handlers/figAudio.js';
import { handleStickerPackCommand } from './handlers/stickerPack.js';
import { handleSocialMediaCommand } from './handlers/socialMedia.js';
import { handleReactionCommand } from './handlers/reaction.js';
import { handleTarotCommand } from './handlers/tarot.js';
import {
  handleGalleryCommand,
  handleWeaponsCommand,
  handleInventoryCommand,
  handleBazaarCommand,
  handleSellItemCommand,
  handleBuyCollectibleCommand,
  handleRepairItemCommand,
  handleMarketEventCommand,
  handleAssaultCommand,
} from './handlers/market.js';
import { handleBolsaCommand, handleCarteiraCommand } from './handlers/stock.js';
import {
  handleEmploymentCommand,
  handleResignCommand,
} from './handlers/employment.js';
import {
  handleRussianCommand,
  handlePullCommand,
  handleCancelCommand,
  handleGossipCommand,
  handleOracleCommand,
  handleIlluminatiCommand,
  handleRoastCommand,
} from './handlers/chaos.js';
import {
  handleLoreCommand,
  handleForgetLoreCommand,
} from './handlers/memory.js';
import {
  handlePropertyCommand,
  handleCollectCommand,
} from './handlers/property.js';
import { handleHouseCommand } from './handlers/house.js';
import { handleAvatarCommand } from './handlers/avatar.js';
import { handleCarCommand, handleMyCarCommand } from './handlers/car.js';
import {
  handleAchievementsCommand,
  handleRankAchievementsCommand,
} from './handlers/achievements.js';
import { handleCartasCommand } from './handlers/cartas.js';
import { handleQmpCommand } from './handlers/qmp.js';
import { handleCartaCommand } from './handlers/letter.js';
import { handleNsfwEnableCommand, handleNsfwRejectCommand } from './handlers/nsfwVote.js';
import { handleNsfwForceCommand } from './handlers/nsfwForce.js';
import {
  handleResponderCommand,
  handleDicaCommand,
  handleTrocarDesafioCommand,
  handleDesafioCommand,
} from './handlers/dailyChallenge.js';
import { handleGerarCommand, handleImaginarCommand } from './handlers/image.js';
import { handleDespedirCommand } from './handlers/despedir.js';
import { handleDespedidaRankCommand } from './handlers/despedidaRank.js';
import { handleRolesCommand, handleRemoveRoleCommand } from './handlers/roles.js';
import {
  handleGroupBanCommand,
  handleGroupPromoteCommand,
  handleGroupDemoteCommand,
  handleGroupAddCommand,
  handleGroupCloseCommand,
  handleGroupOpenCommand,
  handleGroupLockCommand,
  handleGroupUnlockCommand,
} from './handlers/groupAdmin.js';
import { handleCadastrarCommand } from './handlers/cadastrar.js';
import { handleGameEventCommand } from './handlers/gameEvent.js';
import { handleRelacaoCommand } from './handlers/relacao.js';
import { handleBountyCommand } from './handlers/bounty.js';
import { handleTrialCommand, handleVoteCommand } from './handlers/trial.js';

/**
 * @returns {{ command: string, args: string[] } | null}
 */
export function parseFunCommand(text, prefix = '/') {
  const raw = String(text ?? '').trim();
  const p = String(prefix || '/');

  let body = '';
  if (raw.startsWith(p)) {
    body = raw.slice(p.length).trim();
  } else {
    const lower = raw.toLowerCase().trim();
    if (
      lower === 'meu_carro' ||
      lower === 'meucarro' ||
      lower.startsWith('meu_carro ') ||
      lower.startsWith('meucarro ')
    ) {
      body = raw;
    } else {
      return null;
    }
  }

  if (!body) return null;

  const parts = body.split(/\s+/);
  const head = String(parts[0] || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '');
  if (!head) return null;

  const command = FUN_COMMAND_ALIASES[head];
  if (!command) return null;

  return {
    command,
    args: parts.slice(1),
  };
}

export function isFunCommandText(text, prefix = '/') {
  return parseFunCommand(text, prefix) != null;
}

export const funCommandCounters = new Map();

/**
 * Retorna um snapshot dos top-N comandos por escopo.
 * @returns {Record<string, { command: string, count: number }[]>}
 */
export function getFunCommandCountersByScope() {
  const byScope = {};
  for (const [key, count] of funCommandCounters.entries()) {
    const [scope, command] = String(key).split(':');
    if (!scope || !command) continue;
    (byScope[scope] ||= []).push({ command, count });
  }
  for (const scope of Object.keys(byScope)) {
    byScope[scope].sort((a, b) => b.count - a.count);
  }
  return byScope;
}

export async function routeFunCommand(ctx) {
  const {
    text,
    funConfig,
    userJid,
    scopeKey,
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
    listContacts,
    reply,
    replyPrivate,
    replyToChat,
    replyImage,
    replyImageUrl,
    mentionedJids,
    quotedParticipant,
    effectiveRates,
    sock,
    identityMap,
    chatJid,
    isGroup,
    preferPrivate,
    membershipService,
    prefsRepository,
    dmGroups,
    rawMessage,
    messageType,
    mediaMimeType,
    replySticker,
    sendAudioSticker,
    getLogger,
    nsfwVoteRepository,
    nsfwService,
    dailyChallengeService,
    imageGenerationService,
    msgTimeMs,
    farewellService,
    registrationService,
    bondService,
    bountyService,
    trialService,
    messageId,
    messageKey,
  } = ctx;

  const parsed = parseFunCommand(text, funConfig.prefix);
  if (!parsed) return { handled: false };

  // Verifica permissões de comandos habilitados/desabilitados por grupo e regras NSFW
  const disabledCommands = [...(effectiveRates?.disabledCommands || funConfig?.disabledCommands || [])];
  if (effectiveRates?.xpEnabled === false) {
    disabledCommands.push(FUN_COMMANDS.XP, FUN_COMMANDS.PERFIL, FUN_COMMANDS.RANK);
  }
  const permitirNsfw = Boolean(
    effectiveRates?.permitirNsfw ?? nsfwVoteRepository?.getPermitirNsfw?.(scopeKey)
  );

  let isNsfwAction = false;
  let reactionAction = '';
  if (parsed.command === FUN_COMMANDS.REACTION) {
    const rawHead = String(text || '').trim();
    const p = String(funConfig?.prefix || '/');
    if (rawHead.startsWith(p)) {
      const head = String(rawHead.slice(p.length).trim().split(/\s+/)[0] || '');
      reactionAction = normalizeReactionAction(head);
      isNsfwAction = getReactionKind(reactionAction) === 'nsfw';
    }
  }

  const access = checkCommandAccess({
    command: parsed.command,
    action: reactionAction,
    isNsfwAction,
    disabledCommands,
    permitirNsfw,
  });

  const allowStickerAudio = !checkCommandAccess({
    command: FUN_COMMANDS.STICKER_AUDIO, disabledCommands,
  }).disabled;
  const playPackSound = parsed.command === FUN_COMMANDS.STICKER_PACK && parsed.args[0]?.toLowerCase() === 'tocar';
  if (access.disabled || (playPackSound && !allowStickerAudio)) {
    if (access.reason === 'nsfw-not-forced') {
      await reply(
        'Comandos NSFW estão desabilitados neste grupo.\n' +
        'Use `/force_nsfw` para liberar o conteúdo adulto.'
      );
    } else {
      const privateMedia = !isGroup && Object.hasOwn(FUN_SOCIAL_MEDIA_COMMANDS, parsed.command);
      await reply(privateMedia ? 'Este comando está desabilitado no privado.' : COMMAND_DISABLED_MESSAGE);
    }
    return {
      handled: true,
      reason: access.reason || 'command-disabled',
      command: parsed.command,
    };
  }

  // Contador por (scope, command) — Observabilidade p/ painel Grupos (FR-017 US5)
  try {
    const key = `${scopeKey || 'dm'}:${parsed.command}`;
    funCommandCounters.set(key, (funCommandCounters.get(key) || 0) + 1);
  } catch {
    // contador nunca pode derrubar o roteamento
  }

  if (Object.hasOwn(FUN_SOCIAL_MEDIA_COMMANDS, parsed.command)) {
    return handleSocialMediaCommand({
      ...FUN_SOCIAL_MEDIA_COMMANDS[parsed.command],
      command: parsed.command,
      args: parsed.args,
      funConfig,
      socialMediaService: ctx.socialMediaService,
      offerAudio: typeof sendAudioSticker === 'function' && allowStickerAudio,
      openSocialAlbum: ctx.openSocialAlbum,
      reply,
      replySticker,
      replyVideo: ctx.replyVideo,
    });
  }

  const base = {
    adminActor: ctx.adminActor,
    replyActions: ctx.replyActions,
    replyStickerPack: ctx.replyStickerPack,
    armStickerSound: ctx.armStickerSound,
    cancelStickerSound: ctx.cancelStickerSound,
    replyAudioSticker: ctx.replyAudioSticker,
    allowStickerAudio,
    challengeId: ctx.challengeId,
    text,
    userJid,
    chatJid,
    isGroup,
    scopeKey,
    funConfig,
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
    listContacts,
    reply,
    replyPrivate: replyPrivate || reply,
    replyToChat: replyToChat || reply,
    replyImage,
    replyImageUrl,
    args: parsed.args,
    mentionedJids: mentionedJids || [],
    quotedParticipant: quotedParticipant || '',
    effectiveRates,
    sock,
    identityMap,
    preferPrivate: Boolean(preferPrivate),
    membershipService,
    prefsRepository,
    groups: dmGroups || null,
    rawMessage: rawMessage || null,
    messageType: messageType || '',
    mediaMimeType: mediaMimeType || '',
    replySticker,
    sendAudioSticker,
    getLogger,
    nsfwVoteRepository,
    nsfwService,
    dailyChallengeService,
    imageGenerationService,
    farewellService,
    registrationService,
    bondService,
    bountyService,
    trialService,
    gameManager: ctx.gameManager,
    msgTimeMs,
    messageId,
    messageKey,
  };

  switch (parsed.command) {
    case FUN_COMMANDS.XP:
    case FUN_COMMANDS.PERFIL:
      return handleXpCommand(base);
    case FUN_COMMANDS.RANK:
      return handleRankCommand(base);
    case FUN_COMMANDS.RANK_COINS:
      return handleRankCoinsCommand(base);
    case FUN_COMMANDS.RANK_MESSAGES:
      return handleRankMessagesCommand(base);
    case FUN_COMMANDS.ATUALIZACAO:
      return handleAtualizacaoCommand(base);
    case FUN_COMMANDS.INATIVOS:
      return handleInativosCommand(base);
    case FUN_COMMANDS.DAILY:
      return handleDailyCommand(base);
    case FUN_COMMANDS.HELP:
      return handleHelpCommand(base);
    case FUN_COMMANDS.PAY:
      return handlePayCommand(base);
    case FUN_COMMANDS.COINS:
      return handleCoinsCommand(base);
    case FUN_COMMANDS.MARRY:
      return handleMarryCommand(base);
    case FUN_COMMANDS.DIVORCE:
      return handleDivorceCommand(base);
    case FUN_COMMANDS.SHIP:
      return handleShipCommand(base);
    case FUN_COMMANDS.RELACAO:
      return handleRelacaoCommand(base);
    case FUN_COMMANDS.BOUNTY:
      return handleBountyCommand(base);
    case FUN_COMMANDS.TRIBUNAL:
      return handleTrialCommand(base);
    case FUN_COMMANDS.VOTO:
      return handleVoteCommand(base);
    case FUN_COMMANDS.ACCEPT:
      return handleAcceptCommand(base);
    case FUN_COMMANDS.DECLINE:
      return handleDeclineCommand(base);
    case FUN_COMMANDS.FLIP:
      return handleFlipCommand(base);
    case FUN_COMMANDS.JOB:
      return handleJobCommand(base);
    case FUN_COMMANDS.LUCKY:
      return handleLuckyCommand(base);
    case FUN_COMMANDS.BET:
      return handleBetCommand(base);
    case FUN_COMMANDS.SHOP:
      return handleShopCommand(base);
    case FUN_COMMANDS.BUY:
      return handleBuyCommand(base);
    case FUN_COMMANDS.TITLE:
      return handleTitleCommand(base);
    case FUN_COMMANDS.FACTION:
      return handleFactionCommand(base);
    case FUN_COMMANDS.PANELINHA:
      // legado: /panelinha sem sub ia pro relatório; agora é o mesmo comando
      return handleFactionCommand(base);
    case FUN_COMMANDS.PANELINHA_GUIDE:
      return handlePanelinhaGuideCommand(base);
    case FUN_COMMANDS.PONTE:
      return handlePonteCommand(base);
    case FUN_COMMANDS.MISSION:
      return handleMissionCommand(base);
    case FUN_COMMANDS.SQUAD:
      return handleSquadCommand(base);
    case FUN_COMMANDS.EVENT:
      return handleEventCommand(base);
    case FUN_COMMANDS.ROULETTE:
      return handleRouletteCommand(base);
    case FUN_COMMANDS.SLOT:
      return handleSlotCommand(base);
    case FUN_COMMANDS.JACKPOT:
      return handleJackpotCommand(base);
    case FUN_COMMANDS.DICE_DUEL:
      return handleDiceDuelCommand(base);
    case FUN_COMMANDS.CRASH:
      return handleCrashCommand(base);
    case FUN_COMMANDS.CASHOUT:
      return handleCashoutCommand(base);
    case FUN_COMMANDS.BLACKJACK:
      return handleBlackjackCommand(base);
    case FUN_COMMANDS.HIT:
      return handleHitCommand(base);
    case FUN_COMMANDS.STAND:
      return handleStandCommand(base);
    case FUN_COMMANDS.TOURNAMENT:
      return handleTournamentCommand(base);
    case FUN_COMMANDS.BINGO:
      return handleBingoCommand(base);
    case FUN_COMMANDS.TAROT:
      return handleTarotCommand(base);
    case FUN_COMMANDS.GALLERY:
      return handleGalleryCommand(base);
    case FUN_COMMANDS.WEAPONS:
      return handleWeaponsCommand(base);
    case FUN_COMMANDS.INVENTORY:
      return handleInventoryCommand(base);
    case FUN_COMMANDS.BAZAAR:
      return handleBazaarCommand(base);
    case FUN_COMMANDS.SELL_ITEM:
      return handleSellItemCommand(base);
    case FUN_COMMANDS.BUY_COLLECTIBLE:
      return handleBuyCollectibleCommand(base);
    case FUN_COMMANDS.REPAIR_ITEM:
      return handleRepairItemCommand(base);
    case FUN_COMMANDS.MARKET_EVENT:
      return handleMarketEventCommand(base);
    case FUN_COMMANDS.ASSAULT:
      return handleAssaultCommand(base);
    case FUN_COMMANDS.BOLSA:
      return handleBolsaCommand(base);
    case FUN_COMMANDS.CARTEIRA:
      return handleCarteiraCommand(base);
    case FUN_COMMANDS.EMPLOYMENT:
      return handleEmploymentCommand(base);
    case FUN_COMMANDS.RESIGN:
      return handleResignCommand(base);
    case FUN_COMMANDS.RANK_CASINO:
      return handleRankCasinoCommand(base);
    case FUN_COMMANDS.GROUP_SCOPE:
      return handleGroupScopeCommand(base);
    case FUN_COMMANDS.STICKER_PACK:
      return handleStickerPackCommand(base);
    case FUN_COMMANDS.STICKER:
      return handleStickerCommand(base);
    case FUN_COMMANDS.STICKER_AUDIO:
      return handleFigAudioCommand(base);
    case FUN_COMMANDS.REACTION:
      return handleReactionCommand(base);
    case FUN_COMMANDS.RUSSIAN:
      return handleRussianCommand(base);
    case FUN_COMMANDS.PULL:
      return handlePullCommand(base);
    case FUN_COMMANDS.CANCEL:
      return handleCancelCommand(base);
    case FUN_COMMANDS.GOSSIP:
      return handleGossipCommand(base);
    case FUN_COMMANDS.ORACLE:
      return handleOracleCommand(base);
    case FUN_COMMANDS.ILLUMINATI:
      return handleIlluminatiCommand(base);
    case FUN_COMMANDS.LORE:
      return handleLoreCommand(base);
    case FUN_COMMANDS.FORGET_LORE:
      return handleForgetLoreCommand(base);
    case FUN_COMMANDS.ROAST:
      return handleRoastCommand(base);
    case FUN_COMMANDS.PROPERTY:
      return handlePropertyCommand(base);
    case FUN_COMMANDS.COLLECT:
      return handleCollectCommand(base);
    case FUN_COMMANDS.HOUSE:
      return handleHouseCommand(base);
    case FUN_COMMANDS.AVATAR:
      return handleAvatarCommand(base);
    case FUN_COMMANDS.CAR:
      return handleCarCommand(base);
    case FUN_COMMANDS.MY_CAR:
      return handleMyCarCommand(base);
    case FUN_COMMANDS.ACHIEVEMENTS:
      return handleAchievementsCommand(base);
    case FUN_COMMANDS.RANK_ACHIEVEMENTS:
      return handleRankAchievementsCommand(base);
    case FUN_COMMANDS.CARTAS:
      return handleCartasCommand(base);
    case FUN_COMMANDS.QMP:
      return handleQmpCommand(base);
    case FUN_COMMANDS.CARTA:
      return handleCartaCommand(base);
    case FUN_COMMANDS.NSFW_ENABLE:
      return handleNsfwEnableCommand(base);
    case FUN_COMMANDS.NSFW_REJECT:
      return handleNsfwRejectCommand(base);
    case FUN_COMMANDS.NSFW_FORCE:
      return handleNsfwForceCommand(base);
    case FUN_COMMANDS.RESPONDER:
      return handleResponderCommand(base);
    case FUN_COMMANDS.DICA:
      return handleDicaCommand(base);
    case FUN_COMMANDS.TROCAR_DESAFIO:
      return handleTrocarDesafioCommand(base);
    case FUN_COMMANDS.DESAFIO:
      return handleDesafioCommand(base);
    case FUN_COMMANDS.GERAR:
      return handleGerarCommand(base);
    case FUN_COMMANDS.IMAGINAR:
      return handleImaginarCommand(base);
    case FUN_COMMANDS.DESPEDIR:
      return handleDespedirCommand(base);
    case FUN_COMMANDS.DESPEDIDA_RANK:
      return handleDespedidaRankCommand(base);
    case FUN_COMMANDS.ROLES:
      return handleRolesCommand(base);
    case FUN_COMMANDS.REMOVE_ROLE:
      return handleRemoveRoleCommand(base);
    case FUN_COMMANDS.GROUP_BAN:
      return handleGroupBanCommand(base);
    case FUN_COMMANDS.GROUP_PROMOTE:
      return handleGroupPromoteCommand(base);
    case FUN_COMMANDS.GROUP_DEMOTE:
      return handleGroupDemoteCommand(base);
    case FUN_COMMANDS.GROUP_ADD:
      return handleGroupAddCommand(base);
    case FUN_COMMANDS.GROUP_CLOSE:
      return handleGroupCloseCommand(base);
    case FUN_COMMANDS.GROUP_OPEN:
      return handleGroupOpenCommand(base);
    case FUN_COMMANDS.GROUP_LOCK:
      return handleGroupLockCommand(base);
    case FUN_COMMANDS.GROUP_UNLOCK:
      return handleGroupUnlockCommand(base);
    case FUN_COMMANDS.CADASTRAR:
      return handleCadastrarCommand(base);
    case FUN_COMMANDS.JOGO_DIARIO:
      return handleGameEventCommand(base);
    default:
      return { handled: false };
  }
}
