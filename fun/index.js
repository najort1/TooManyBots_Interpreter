import { resolveFunConfig, getFunGroupWhitelistSet, isLlmFeatureEnabled } from './config.js';
import { resolveZenEndpoint } from './llm/zenEndpoint.js';
import { createFunStatsRepository } from './db/funStatsRepository.js';
import { createFunGroupRepository } from './db/funGroupRepository.js';
import { createFunRelationshipRepository } from './db/funRelationshipRepository.js';
import { createFunActionRepository } from './db/funActionRepository.js';
import { createFunEffectsRepository } from './db/funEffectsRepository.js';
import { createFunFactionRepository } from './db/funFactionRepository.js';
import { createFunSocialRepository } from './db/funSocialRepository.js';
import { createFunMissionRepository } from './db/funMissionRepository.js';
import { createFunEventRepository } from './db/funEventRepository.js';
import { createEventRepository } from './db/eventRepository.js';
import { createEventBatchExtractor } from './events/eventBatchExtractor.js';
import { createEventAggregationService } from './events/eventAggregationService.js';
import { createEventReminderService } from './events/eventReminderService.js';
import { createXpService } from './services/xpService.js';
import { createRankService } from './services/rankService.js';
import { createDailyService } from './services/dailyService.js';
import { createCoinsService } from './services/coinsService.js';
import { createRelationshipService } from './services/relationshipService.js';
import { createGameService } from './services/gameService.js';
import { createShopService } from './services/shopService.js';
import { createBridgeService } from './services/bridgeService.js';
import { createFactionService } from './services/factionService.js';
import { createMissionService } from './services/missionService.js';
import { createEventService } from './services/eventService.js';
import { createCasinoService } from './services/casinoService.js';
import { createTarotService } from './services/tarotService.js';
import { createMarketService } from './services/marketService.js';
import { createJobService } from './services/jobService.js';
import { createFunCasinoRepository } from './db/funCasinoRepository.js';
import { createFunMarketRepository } from './db/funMarketRepository.js';
import { createFunStockRepository } from './db/funStockRepository.js';
import { createStockService } from './services/stockService.js';
import { createFunJobRepository } from './db/funJobRepository.js';
import { createFunUserPrefsRepository } from './db/funUserPrefsRepository.js';
import { createFunPropertyRepository } from './db/funPropertyRepository.js';
import { createFunHouseRepository } from './db/funHouseRepository.js';
import { createFunSoundSystemRepository } from './db/funSoundSystemRepository.js';
import { createFunAvatarRepository } from './db/funAvatarRepository.js';
import { createFunAvatarV2Repository } from './db/funAvatarV2Repository.js';
import { createFunNewsRepository } from './db/funNewsRepository.js';
import { createFunJournalMessageRepository } from './db/funJournalMessageRepository.js';
import { createFunAchievementRepository } from './db/funAchievementRepository.js';
import { createFunSnapshotRepository } from './db/funSnapshotRepository.js';
import { createFunLlmRepository } from './db/funLlmRepository.js';
import { createGroupMembershipService } from './utils/groupMembership.js';
import { createSocialHooks } from './services/socialHooks.js';
import { createFlavorService } from './llm/flavorService.js';
import { openaiChatComplete } from './llm/openaiClient.js';
import { setLlmMetricsRepository } from './llm/llmMetrics.js';
import { createReactionMediaService } from './services/reactionMediaService.js';
import { createChaosService } from './services/chaosService.js';
import { createChaosEventService, checkPurgaAssaultWin } from './services/chaosEventService.js';
import { createPropertyService } from './services/propertyService.js';
import { createHouseService } from './services/houseService.js';
import { createHouseLinkService } from './services/houseLinkService.js';
import { createAvatarService } from './services/avatarService.js';
import { createFunCarRepository } from './db/funCarRepository.js';
import { createFunAccountRepository } from './db/funAccountRepository.js';
import { createRegistrationService } from './services/registrationService.js';
import { createGameManager, createGameAuthService } from './games/index.js';
import { resolveLlmModel } from './llm/llmGovernance.js';
import { createCarService } from './services/carService.js';
import { createCarLinkService } from './services/carLinkService.js';
import { createVisitService } from './services/visitService.js';
import { createGiftService } from './services/giftService.js';
import { createRobberyService } from './services/robberyService.js';
import { createSoundSystemService } from './services/soundSystemService.js';
import { createPoliceService } from './services/policeService.js';
import { createRoastService } from './services/roastService.js';
import { createNewsService } from './services/newsService.js';
import { sendNewsAudioWithRetry } from './services/news/newsAudio.js';
import { sendNewsCoverWithRetry, withCoverDeadline } from './services/news/newsCover.js';
import { isCommandEnabledForScope } from './utils/commandGuards.js';
import { createChangelogService } from './services/changelogService.js';
import { createAchievementService } from './services/achievementService.js';
import { createFunNsfwVoteRepository } from './db/funNsfwVoteRepository.js';
import { createFunNsfwService } from './services/funNsfwService.js';
import { createFunMemoryRepository } from './db/funMemoryRepository.js';
import { createFunPersonaLoreTaskRepository } from './db/funPersonaLoreTaskRepository.js';
import { createFunEvidenceRepository } from './db/funEvidenceRepository.js';
import { createFunSelfHealRepository } from './db/funSelfHealRepository.js';
import { createSelfHealingService } from './services/selfHealingService.js';
import { createFunPersonaRepository } from './db/funPersonaRepository.js';
import { createFunPersonaRecentMessageRepository } from './db/funPersonaRecentMessageRepository.js';
import { createFunPersonaFollowupRepository } from './db/funPersonaFollowupRepository.js';
import { createFunPersonaAutonomyRepository } from './db/funPersonaAutonomyRepository.js';
import { createFunPersonaSocialHintRepository } from './db/funPersonaSocialHintRepository.js';
import { createFunProfileRepository } from './db/funProfileRepository.js';
import { createFunCardRepository } from './db/funCardRepository.js';
import { createFunQmpRepository } from './db/funQmpRepository.js';
import { createFunDailyChallengeRepository } from './db/funDailyChallengeRepository.js';
import { createFunNewsQuoteQuizRepository } from './db/funNewsQuoteQuizRepository.js';
import { createFunNewsLettersRepository } from './db/funNewsLettersRepository.js';
import { createDailyChallengeService } from './services/dailyChallengeService.js';
import { createGroupMemoryService } from './services/groupMemoryService.js';
import { createPersonaService } from './services/personaService.js';
import { createPersonaLoreTaskService } from './services/personaLoreTaskService.js';
import { createGeminiTtsService } from './services/geminiTtsService.js';
import { createPersonaToolExecutor } from './services/personaToolExecutor.js';
import { createLoreReconciliationService } from './services/loreReconciliationService.js';
import { createPersonaSocialHintService } from './services/personaSocialHintService.js';
import { createPersonaChemistryService } from './services/personaChemistryService.js';
import { createFunConversationMemoryRepository } from './db/funConversationMemoryRepository.js';
import { createFunThreadContextRepository } from './db/funThreadContextRepository.js';
import { createFunPersonaIdentityRepository } from './db/funPersonaIdentityRepository.js';
import { createThreadContextService } from './services/threadContextService.js';
import { createMemoryRetrievalService } from './services/memoryRetrievalService.js';
import { createMemoryIngestionService } from './services/memoryIngestionService.js';
import { createMemoryDecayService } from './services/memoryDecayService.js';
import { createPersonaIdentityService } from './services/personaIdentityService.js';
import { createSocialMemoryService } from './services/socialMemoryService.js';
import { createPersonaContextService } from './services/personaContextService.js';
import { createPersonaAutonomyPolicy } from './services/personaAutonomyPolicy.js';
import { createPersonaOpportunityDetector } from './services/personaOpportunityDetector.js';
import { createPersonaFollowupService } from './services/personaFollowupService.js';
import { createPersonaReflectionService } from './services/personaReflectionService.js';
import { createFunPersonaDecisionRepository } from './db/funPersonaDecisionRepository.js';
import { createProfileService } from './services/profileService.js';
import { createCardService } from './services/cardService.js';
import { createQmpService } from './services/qmpService.js';
import { createFunImageGenerationRepository } from './db/funImageGenerationRepository.js';
import { createImageGenerationService } from './services/imageGenerationService.js';
import { createSocialMediaService } from './services/socialMediaService.js';
import { createSocialAlbumService, readSocialAlbumReply } from './services/socialAlbumService.js';
import { createInteractionService, readFunAction } from './services/interactionService.js';
import { createStickerSoundCapture } from './services/stickerSoundCapture.js';
import { createFunFarewellRepository } from './db/funFarewellRepository.js';
import { createFarewellService } from './services/farewellService.js';
import { createFunBondRepository } from './db/funBondRepository.js';
import { createFunBountyRepository } from './db/funBountyRepository.js';
import { createFunTrialRepository } from './db/funTrialRepository.js';
import { createBondService } from './services/bondService.js';
import { createBountyService } from './services/bountyService.js';
import { createTrialService } from './services/trialService.js';
import { createExtractionAdapters } from './services/extractionAdapters/index.js';
import { handleFunIncomingMessage } from './pipeline/onIncomingMessage.js';
import { nameOf } from './utils/userLabel.js';
import { getDb } from '../db/context.js';
import {
  sendTextMessage as sendTextMessageOriginal,
  sendImageMessage as sendImageMessageOriginal,
  sendStickerMessage as sendStickerMessageOriginal,
  sendAudioStickerMessage as sendAudioStickerMessageOriginal,
  sendVideoMessage as sendVideoMessageOriginal,
  sendSocialAlbumMenu as sendSocialAlbumMenuOriginal,
  sendSocialPhotos as sendSocialPhotosOriginal,
} from '../engine/sender.js';

// Wrappers que desabilitam o rate limit para o bot fun
async function sendTextMessage(sock, jid, text, options = {}) {
  return sendTextMessageOriginal(sock, jid, text, { ...options, skipGuard: true });
}

async function sendImageMessage(sock, jid, payload, options = {}) {
  return sendImageMessageOriginal(sock, jid, payload, { ...options, skipGuard: true });
}

async function sendStickerMessage(sock, jid, buffer, options = {}) {
  return sendStickerMessageOriginal(sock, jid, buffer, { ...options, skipGuard: true });
}

async function sendVideoMessage(sock, jid, buffer, options = {}) {
  return sendVideoMessageOriginal(sock, jid, buffer, { ...options, skipGuard: true });
}

async function sendAudioStickerMessage(sock, jid, payload, options = {}) {
  return sendAudioStickerMessageOriginal(sock, jid, payload, { ...options, skipGuard: true });
}
import { getContactDisplayName, listContactDisplayNames } from '../db/index.js';
import { createIdentityMap } from './utils/identity.js';
import { isWorldQuietHours } from './utils/worldQuietHours.js';
import { createUserFormatter, runWithUserLabels } from './utils/userLabel.js';

/**
 * Facade pública do módulo Fun (lógica de jogo).
 * Runtime standalone: fun/start.js
 */
export function createFunModule(deps = {}) {
  const getConfig = deps.getConfig || (() => ({}));
  const getLogger = deps.getLogger || (() => null);
  const getDatabase = deps.getDatabase || getDb;
  const sendText = deps.sendText || sendTextMessage;
  const sendImage = deps.sendImage || sendImageMessage;
  const sendSticker = deps.sendSticker || sendStickerMessage;
  const sendVideo = deps.sendVideo || sendVideoMessage;
  const sendAudioSticker = deps.sendAudioSticker || sendAudioStickerMessage;
  const socialMediaService = deps.socialMediaService || createSocialMediaService();
  const socialAlbumService = deps.socialAlbumService || createSocialAlbumService();
  const interactionService = deps.interactionService || createInteractionService();
  const stickerSoundCapture = createStickerSoundCapture();
  const sendAlbumMenu = deps.sendAlbumMenu || ((sock, jid, payload, options) =>
    sendSocialAlbumMenuOriginal(sock, jid, payload, { ...options, skipGuard: true }));
  const sendSocialPhotos = deps.sendSocialPhotos || ((sock, jid, photos, options) =>
    sendSocialPhotosOriginal(sock, jid, photos, { ...options, skipGuard: true }));
  const getSock = typeof deps.getSock === 'function' ? deps.getSock : () => null;
  const dispatchPersonaAutonomousAction = typeof deps.dispatchPersonaAutonomousAction === 'function'
    ? deps.dispatchPersonaAutonomousAction
    : null;
  const identityMap = deps.identityMap || createIdentityMap({ confirmPair: deps.confirmIdentityPair });
  const getStoredContactName = deps.getContactDisplayName || getContactDisplayName;
  // Dados novos ficam sob LID. Enquanto uma sessão ainda tem um nome legado
  // sob PN, usa o alias somente para leitura até a migração idempotente rodar.
  const resolveContactName = (jid) => {
    const direct = String(getStoredContactName(jid) || '').trim();
    if (direct) return direct;
    const pn = identityMap.getPn?.(jid);
    return pn ? String(getStoredContactName(pn) || '').trim() : '';
  };
  const resolveContactList = deps.listContacts || (() => listContactDisplayNames(5000));
  const resolveWhitelist =
    deps.getGroupWhitelistJids ||
    ((cfg) => getFunGroupWhitelistSet(cfg));

  const repository = createFunStatsRepository({ getDatabase });
  const groupRepository = createFunGroupRepository({ getDatabase });
  const relationshipRepository = createFunRelationshipRepository({ getDatabase });
  const actionRepository = createFunActionRepository({ getDatabase });
  const effectsRepository = createFunEffectsRepository({ getDatabase });
  const factionRepository = createFunFactionRepository({ getDatabase });
  const socialRepository = createFunSocialRepository({ getDatabase });
  const missionRepository = createFunMissionRepository({ getDatabase });
  const eventRepository = createFunEventRepository({ getDatabase });
  const groupEventRepository = deps.groupEventRepository || createEventRepository({ getDatabase });
  const casinoRepository = createFunCasinoRepository({ getDatabase });
  const marketRepository =
    deps.marketRepository || createFunMarketRepository({ getDatabase });
  const stockRepository =
    deps.stockRepository || createFunStockRepository({ getDatabase });
  const jobRepository =
    deps.jobRepository || createFunJobRepository({ getDatabase });
  const prefsRepository = deps.prefsRepository || createFunUserPrefsRepository({ getDatabase });
  const membershipService =
    deps.membershipService ||
    createGroupMembershipService({
      ttlMs: 5 * 60_000,
    });

  const xpService = createXpService({ repository, effectsRepository });
  const rankService = createRankService({ repository });
  const dailyService = createDailyService({ repository });
  const coinsService = createCoinsService({ repository });
  const stockService =
    deps.stockService ||
    createStockService({
      repository,
      stockRepository,
    });
  const propertyRepository =
    deps.propertyRepository || createFunPropertyRepository({ getDatabase });
  const houseRepository = deps.houseRepository || createFunHouseRepository({ getDatabase });
  const soundSystemRepository = deps.soundSystemRepository || createFunSoundSystemRepository({ getDatabase });
  const avatarRepository = deps.avatarRepository || createFunAvatarRepository({ getDatabase });
  const avatarV2Repository = deps.avatarV2Repository || createFunAvatarV2Repository({ getDatabase });
  const newsRepository =
    deps.newsRepository || createFunNewsRepository({ getDatabase });
  const journalMessageRepository =
    deps.journalMessageRepository || createFunJournalMessageRepository({ getDatabase });
  const achievementRepository =
    deps.achievementRepository || createFunAchievementRepository({ getDatabase });
  const snapshotRepository =
    deps.snapshotRepository || createFunSnapshotRepository({ getDatabase });
  const llmRepository =
    deps.llmRepository || createFunLlmRepository({ getDatabase });
  setLlmMetricsRepository(llmRepository);
  const relationshipService = createRelationshipService({
    relationshipRepository,
    actionRepository,
  });
  const gameService = createGameService({
    repository,
    actionRepository,
    effectsRepository,
  });
  const casinoService = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    effectsRepository,
    eventRepository,
    getDatabase,
  });
  let profileService = null;
  let groupMemoryService = null;
  const effectiveGenerateZen = deps.openaiChatComplete || deps.zenGenerate || openaiChatComplete;
  const tarotService =
    deps.tarotService ||
    createTarotService({
      casinoRepository,
      getLogger,
      getProfileService: () => profileService,
      getGroupMemoryService: () => groupMemoryService,
      generateZen: effectiveGenerateZen,
    });
  const profileRepository =
    deps.profileRepository || createFunProfileRepository({ getDatabase });
  profileService =
    deps.profileService ||
    createProfileService({
      profileRepository,
      statsRepository: repository,
      getContactDisplayName: resolveContactName,
      getLogger,
      generateZen: effectiveGenerateZen,
    });
  const cardRepository =
    deps.cardRepository || createFunCardRepository({ getDatabase });
  const cardService =
    deps.cardService ||
    createCardService({
      repository,
      cardRepository,
      actionRepository,
    });
  const achievementService =
    deps.achievementService ||
    createAchievementService({
      achievementRepository,
      repository,
    });
  const qmpRepository =
    deps.qmpRepository || createFunQmpRepository({ getDatabase });
  const qmpService =
    deps.qmpService ||
    createQmpService({
      qmpRepository,
      profileService,
      getLogger,
      generateZen: effectiveGenerateZen,
      achievementService,
      getConfig: () => resolveFunConfig(getConfig() || {}),
      onAchievementsUnlocked: async ({ scopeKey, unlockedAchievements }) => {
        if (!achievementService || !scopeKey || !Array.isArray(unlockedAchievements)) return;
        const sock = getSock?.();
        if (!sock || typeof sendText !== 'function') return;
        const funConfig = resolveFunConfig(getConfig() || {});
        if (funConfig.achievementsEnabled === false) return;
        const userFmt = createUserFormatter({
          getContactDisplayName: resolveContactName,
          mentionUsers: funConfig.mentionUsers !== false,
          resolveNickname: (jid) => profileService?.getNickname?.(jid, scopeKey) || '',
        });
        await runWithUserLabels(userFmt, async () => {
          for (const item of unlockedAchievements) {
            if (!item?.userJid || !Array.isArray(item.unlocked) || !item.unlocked.length) continue;
            try {
              const label = nameOf(resolveContactName, item.userJid);
              const text = achievementService.formatAnnounce(item.unlocked, label);
              if (!text) continue;
              const mentions = userFmt?.takeMentions?.() || [];
              await sendText(sock, scopeKey, text, mentions.length ? { mentions } : undefined);
            } catch {
              // best-effort por ganhador
            }
          }
        });
      },
    });
  const shopService = createShopService({
    repository,
    effectsRepository,
    profileService,
  });
  const bridgeService = createBridgeService({
    socialRepository,
    factionRepository,
    effectsRepository,
  });
  const factionService = createFactionService({
    factionRepository,
    repository,
    bridgeService,
  });
  const bondRepository =
    deps.bondRepository || createFunBondRepository({ getDatabase });
  const bondService =
    deps.bondService ||
    createBondService({
      bondRepository,
      relationshipRepository,
    });
  const bountyRepository =
    deps.bountyRepository || createFunBountyRepository({ getDatabase });
  const bountyService =
    deps.bountyService ||
    createBountyService({
      bountyRepository,
      statsRepository: repository,
      relationshipRepository,
      factionRepository,
    });
  const trialRepository =
    deps.trialRepository || createFunTrialRepository({ getDatabase });
  const trialService =
    deps.trialService ||
    createTrialService({
      trialRepository,
      statsRepository: repository,
      effectsRepository,
      relationshipRepository,
      factionRepository,
    });
  const propertyService =
    deps.propertyService ||
    createPropertyService({
      repository,
      propertyRepository,
      effectsRepository,
    });
  const policeService = deps.policeService || createPoliceService({ getDatabase, repository, effectsRepository });
  const houseService = deps.houseService || createHouseService({ repository, houseRepository });
  const houseLinkService = deps.houseLinkService || createHouseLinkService({ houseRepository });
  const avatarService = deps.avatarService || createAvatarService({
    repository,
    avatarRepository,
    avatarV2Repository,
    getDatabase,
  });
  const carRepository = deps.carRepository || createFunCarRepository({ getDatabase });
  const carLinkService = deps.carLinkService || createCarLinkService({ carRepository });
  const carService = deps.carService || createCarService({
    repository,
    carRepository,
    marketRepository,
    getDatabase,
  });
  const visitService = deps.visitService || createVisitService({ houseRepository });
  const giftService = deps.giftService || createGiftService({ repository, houseRepository });
  const robberyService = deps.robberyService || createRobberyService({ repository, houseRepository, policeService });
  const soundSystemService = deps.soundSystemService || createSoundSystemService({
    repository: soundSystemRepository,
    getYouTubeApiKey: () => resolveFunConfig(getConfig() || {}).youtubeApiKey,
  });
  const marketService =
    deps.marketService ||
    createMarketService({
      repository,
      marketRepository,
      effectsRepository,
      factionService,
      casinoRepository,
      stockService,
      propertyService,
      achievementRepository,
      profileService,
      getGroupMemoryService: () => groupMemoryService,
      getLogger,
      generateZen: effectiveGenerateZen,
    });
  const missionService = createMissionService({
    missionRepository,
    factionRepository,
    repository,
    bridgeService,
    achievementService,
  });
  const jobService =
    deps.jobService ||
    createJobService({
      repository,
      jobRepository,
    });
  const eventService = createEventService({ eventRepository });
  const chaosEventService =
    deps.chaosEventService ||
    createChaosEventService({
      repository,
      eventRepository,
      getMarketService: () => marketService,
      random: Math.random,
      getNewsService: () => newsService,
      achievementService,
      getConfig: () => resolveFunConfig(getConfig() || {}),
    });
  const socialHooks = createSocialHooks({ bridgeService, missionService });
  const chaosService =
    deps.chaosService ||
    createChaosService({
      repository,
      effectsRepository,
    });
  const memoryRepository =
    deps.memoryRepository || createFunMemoryRepository({ getDatabase });
  const evidenceRepository =
    deps.evidenceRepository || createFunEvidenceRepository({ getDatabase });
  const selfHealRepository =
    deps.selfHealRepository || createFunSelfHealRepository({ getDatabase });
  const generateSelfHealingZen =
    deps.openaiChatComplete ||
    deps.zenGenerate ||
    (async (params) => {
      const config = resolveFunConfig(getConfig() || {});
      if (!isLlmFeatureEnabled(config, 'selfHeal') || process.env.FUN_DISABLE_LIVE_LLM === '1') {
        throw new Error('llm-disabled');
      }
      const endpoint = resolveZenEndpoint(config);
      return openaiChatComplete({
        ...params,
        debugMode: config.debugMode,
        logger: getLogger?.(),
        baseUrl: endpoint.baseUrl,
        model: params?.model || resolveLlmModel(config, 'selfHeal'),
        apiKey: endpoint.apiKey,
        sendSamplingParams: config.zenSendSamplingParams,
      });
    });
  const selfHealingService =
    deps.selfHealingService ||
    createSelfHealingService({
      selfHealRepository,
      evidenceRepository,
      memoryRepository,
      getLogger,
      generateZen: generateSelfHealingZen,
      getConfig: () => resolveFunConfig(getConfig() || {}),
    });
  const personaRepository =
    deps.personaRepository || createFunPersonaRepository({ getDatabase });
  const extractionAdapters =
    deps.extractionAdapters ||
    createExtractionAdapters({
      funConfig: resolveFunConfig(getConfig() || {}),
      logger: getLogger?.(),
    });
  groupMemoryService =
    deps.groupMemoryService ||
    createGroupMemoryService({
      memoryRepository,
      profileService,
      getContactDisplayName: resolveContactName,
      getLogger,
      generateZen: effectiveGenerateZen,
      getNewsService: () => newsService,
      evidenceRepository,
      adapters: extractionAdapters,
    });
  const personaSocialHintRepository = deps.personaSocialHintRepository || createFunPersonaSocialHintRepository({ getDatabase });
  const personaSocialHintService = deps.personaSocialHintService || createPersonaSocialHintService({
    repository: personaSocialHintRepository,
    getContactDisplayName: resolveContactName,
    getLogger,
    generateZen: effectiveGenerateZen,
  });
  const personaChemistryService = deps.personaChemistryService || createPersonaChemistryService({
    bondService,
    getContactDisplayName: resolveContactName,
    getLogger,
    generateZen: effectiveGenerateZen,
  });
  const conversationMemoryRepository = deps.conversationMemoryRepository || createFunConversationMemoryRepository({ getDatabase });
  const personaRecentMessageRepository = deps.personaRecentMessageRepository || createFunPersonaRecentMessageRepository({ getDatabase });
  const personaFollowupRepository = deps.personaFollowupRepository || createFunPersonaFollowupRepository({ getDatabase });
  const personaAutonomyRepository = deps.personaAutonomyRepository || createFunPersonaAutonomyRepository({ getDatabase });
  const threadContextRepository = deps.threadContextRepository || createFunThreadContextRepository({ getDatabase });
  const personaIdentityRepository = deps.personaIdentityRepository || createFunPersonaIdentityRepository({ getDatabase });
  const threadContextService = deps.threadContextService || createThreadContextService({ threadContextRepository });
  const memoryRetrievalService = deps.memoryRetrievalService || createMemoryRetrievalService({ conversationMemoryRepository, getLogger });
  const memoryIngestionService = deps.memoryIngestionService || createMemoryIngestionService({ conversationMemoryRepository, getLogger });
  const memoryDecayService = deps.memoryDecayService || createMemoryDecayService({ conversationMemoryRepository });
  const personaIdentityService = deps.personaIdentityService || createPersonaIdentityService({ personaIdentityRepository });
  const personaAutonomyPolicy = deps.personaAutonomyPolicy || createPersonaAutonomyPolicy({ autonomyRepository: personaAutonomyRepository });
  const personaOpportunityDetector = deps.personaOpportunityDetector || createPersonaOpportunityDetector({
    autonomyPolicy: personaAutonomyPolicy,
    generateZen: effectiveGenerateZen,
    personaSocialHintService,
    getLogger,
  });
  const socialMemoryService = deps.socialMemoryService || createSocialMemoryService();
  const personaContextService = deps.personaContextService || createPersonaContextService({
    threadContextService,
    memoryRetrievalService,
    personaIdentityService,
    personaRecentMessageRepository,
    groupMemoryService,
    memoryRepository,
    getLogger,
  });
  let personaService = deps.personaService || null;
  const flavorService =
    deps.flavorService ||
    createFlavorService({
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getLogger,
      zenGenerate: effectiveGenerateZen,
    });
  const reactionMediaService =
    deps.reactionMediaService ||
    createReactionMediaService({
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getLogger,
    });
  const roastService =
    deps.roastService ||
    createRoastService({
      repository,
      jobService,
      relationshipService,
      factionService,
      casinoRepository,
      flavorService,
      groupMemoryService,
      profileService,
    });
  const nsfwVoteRepository =
    deps.nsfwVoteRepository || createFunNsfwVoteRepository({ getDatabase });
  const nsfwService =
    deps.nsfwService || createFunNsfwService({ nsfwVoteRepository, groupRepository });

  // Desafio Diário
  const dailyChallengeRepository =
    deps.dailyChallengeRepository ||
    createFunDailyChallengeRepository({ getDatabase });
  // Quote vencedora do jornal (fonte do quiz "Quem disse essa frase?")
  const quoteQuizRepository =
    deps.quoteQuizRepository || createFunNewsQuoteQuizRepository({ getDatabase });
  // Correio dos leitores (/carta — seção CARTAS DOS LEITORES do jornal)
  const lettersRepository =
    deps.lettersRepository || createFunNewsLettersRepository({ getDatabase });
  const dailyChallengeService =
    deps.dailyChallengeService ||
    createDailyChallengeService({
      repository: dailyChallengeRepository,
      statsRepository: repository,
      effectsRepository,
      quoteQuizRepository,
      flavorService,
      groupMemoryService,
      getContactDisplayName: resolveContactName,
      identityMap,
      generateZen: effectiveGenerateZen,
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getLogger,
      achievementService,
    });

  const accountRepository =
    deps.accountRepository || createFunAccountRepository({ getDatabase });
  const registrationService =
    deps.registrationService ||
    createRegistrationService({ accountRepository });
  const gameAuthService =
    deps.gameAuthService ||
    createGameAuthService({
      accountRepository,
      factionRepository,
    });
  const gameManager =
    deps.gameManager ||
    createGameManager({
      factionRepository,
      accountRepository,
      achievementService,
      funConfig: resolveFunConfig(getConfig() || {}),
      sendGroupMessage: async (toJid, msg) => {
        const s = getSock?.();
        if (s && typeof sendText === 'function') {
          return sendText(s, toJid, msg);
        }
      },
      now: Date.now,
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getContactDisplayName: resolveContactName,
    });

  const imageGenerationRepository =
    deps.imageGenerationRepository ||
    createFunImageGenerationRepository({ getDatabase });
  const imageGenerationService =
    deps.imageGenerationService ||
    createImageGenerationService({
      repository: imageGenerationRepository,
      groupMemoryService,
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getLogger,
    });

  const newsService =
    deps.newsService ||
    createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      statsRepository: repository,
      achievementRepository,
      relationshipRepository,
      casinoRepository,
      marketRepository,
      stockRepository,
      rouletteHistory: casinoRepository?.rouletteHistory || null,
      marketService,
      flavorService,
      dailyChallengeService,
      groupMemoryService,
      getPersonaService: () => personaService,
      getTtsService: () => personaTtsService,
      socialMemoryService,
      getContactDisplayName: resolveContactName,
      identityMap,
      qmpRepository,
      quoteQuizRepository,
      lettersRepository,
      imageGenerationService,
      profileService,
      profileRepository,
    });

  const personaDecisionRepository = deps.personaDecisionRepository || createFunPersonaDecisionRepository({ getDatabase });
  const personaToolExecutor =
    deps.personaToolExecutor ||
    createPersonaToolExecutor({
      decisionRepository: personaDecisionRepository,
      chaosService,
      newsService,
      groupMemoryService,
      memoryRepository,
      tarotService,
      relationshipService,
      dailyChallengeService,
      reactionMediaService,
      personaRecentMessageRepository,
      personaIdentityService,
      journalMessageRepository,
      getContactDisplayName: resolveContactName,
    });
  const personaTtsService =
    deps.personaTtsService ||
    createGeminiTtsService({
      apiKey: resolveFunConfig(getConfig() || {}).geminiApiKey,
      logger: getLogger?.(),
    });
  if (!personaService) {
    const personaLoreTaskService = createPersonaLoreTaskService({
      repository: createFunPersonaLoreTaskRepository({ getDatabase }),
      groupMemoryService,
      getPersonaIdentity: personaIdentityService.get,
      getLogger,
    });
    personaService = createPersonaService({
      personaDecisionRepository,
      personaRepository,
      groupRepository,
      threadContextService,
      personaSocialHintService,
      profileService,
      personaToolExecutor,
      personaLoreTaskService,
      personaTtsService,
      getLogger,
      generateZen: effectiveGenerateZen,
      adapters: extractionAdapters,
      personaRecentMessageRepository,
      personaAutonomyPolicy,
      personaOpportunityDetector,
    });
  }
  const personaReflectionService = deps.personaReflectionService || createPersonaReflectionService({
    repo: personaDecisionRepository,
    getDatabase,
    groupRepository,
    generateZen: effectiveGenerateZen,
    getLogger,
  });
  const personaFollowupService = deps.personaFollowupService || createPersonaFollowupService({
    followupRepository: personaFollowupRepository,
    personaReflectionService,
    personaRecentMessageRepository,
    personaService,
    personaContextService,
    groupRepository,
    getLogger,
  });
  const eventBatchExtractor =
    deps.eventBatchExtractor ||
    createEventBatchExtractor({
      getLogger,
      generateZen: effectiveGenerateZen,
    });
  const eventAggregationService =
    deps.eventAggregationService ||
    createEventAggregationService({
      eventRepository: groupEventRepository,
      eventBatchExtractor,
      getLogger,
    });
  const eventReminderService =
    deps.eventReminderService ||
    createEventReminderService({
      eventRepository: groupEventRepository,
      personaService,
      getLogger,
    });
  const loreReconciliationService =
    deps.loreReconciliationService ||
    createLoreReconciliationService({
      memoryRepository,
      groupMemoryService,
      getLogger,
      generateZen: effectiveGenerateZen,
    });

  const farewellRepository =
    deps.farewellRepository || createFunFarewellRepository({ getDatabase });
  const farewellService =
    deps.farewellService ||
    createFarewellService({
      farewellRepository,
      newsService,
      getContactDisplayName: resolveContactName,
    });

  const changelogService =
    deps.changelogService ||
    createChangelogService({
      getDatabase,
      getConfig: () => resolveFunConfig(getConfig() || {}),
      getSock,
      sendText,
      getContactDisplayName: resolveContactName,
      getLogger,
    });

  let initialized = false;
  let lastSelfHealAt = 0;
  let selfHealCursor = 0;

  let lastLlmPruneAt = 0;

  function init() {
    repository.ensureFunSchema();
    try {
      llmRepository.pruneOldCalls(90);
      lastLlmPruneAt = Date.now();
    } catch {
      // ignore
    }
    initialized = true;
    return { ok: true };
  }

  function ensureInit() {
    if (!initialized) init();
  }

  async function onIncomingMessage(ctx = {}) {
    const funRuntimeConfig = getConfig() || {};
    const funConfig = resolveFunConfig(funRuntimeConfig);

    if (!funConfig.enabled) {
      if (readSocialAlbumReply(ctx.rawMessage || ctx.msg)?.id || readFunAction(ctx.rawMessage || ctx.msg)?.ours) {
        return { handled: true, skipFlows: true, reason: 'disabled' };
      }
      return { handled: false, skipFlows: false, reason: 'disabled' };
    }

    ensureInit();

    if (ctx.messageKey || ctx.parsed?.messageKey) {
      identityMap.learnFromMessageKey(
        ctx.messageKey || ctx.parsed?.messageKey,
        ctx.actorJid || ''
      );
    }

    return handleFunIncomingMessage(
      {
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
        groupEventRepository,
        eventAggregationService,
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
        getContactDisplayName: resolveContactName,
        listContacts: resolveContactList,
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
        getGroupWhitelistJids: resolveWhitelist,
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
        gameManager,
      },
      {
        sock: ctx.sock,
        chatJid: ctx.chatJid || ctx.parsed?.jid || '',
        actorJid: ctx.actorJid || '',
        isGroup: Boolean(ctx.isGroup ?? ctx.parsed?.isGroup),
        text: ctx.text ?? ctx.parsed?.text ?? '',
        messageType: ctx.messageType ?? ctx.parsed?.messageType ?? '',
        mediaMimeType: ctx.mediaMimeType ?? ctx.parsed?.mediaMimeType ?? '',
        messageId: ctx.messageId ?? ctx.parsed?.id ?? '',
        messageKey: ctx.messageKey ?? ctx.parsed?.messageKey,
        quotedMessageId: ctx.quotedMessageId ?? '',
        quotedText: ctx.quotedText ?? '',
        mentionedJids: ctx.mentionedJids || ctx.parsed?.mentionedJids || [],
        rawMentionedJids: ctx.rawMentionedJids || [],
        quotedParticipant: ctx.quotedParticipant || '',
        rawMessage: ctx.rawMessage || ctx.msg || null,
        appConfig: funConfig,
      }
    );
  }

  /**
   * DEPRECATED — Ollama fallback foi descontinuado. warmupLlm agora é noop.
   * Mantido como stub p/ compat de callers; Zen não exige warmup (proxy stateless).
   */
  async function warmupLlm() {
    return { ok: false, reason: 'deprecated' };
  }

  function stopLlmKeepAlive() {
    flavorService.stopKeepAliveLoop?.();
  }

  /**
   * Relógio do mundo — timer no runtime (não depende de msg de usuário).
   * Dispara mercado, eventos surpresa e restock nos grupos whitelist.
   */
  async function tickWorldEvents({
    sock = null,
    sendText: sendFn = null,
    now = Date.now(),
    getContactDisplayName: nameFn = null,
  } = {}) {
    ensureInit();
    if (now - lastLlmPruneAt > 86_400_000) {
      try {
        llmRepository.pruneOldCalls(90);
        lastLlmPruneAt = now;
      } catch {
        // ignore
      }
    }
    const funConfig = resolveFunConfig(getConfig() || {});
    if (funConfig.enabled === false) {
      return { ok: false, reason: 'disabled' };
    }
    if (funConfig.worldAutonomous === false) {
      return { ok: false, reason: 'world-autonomous-off' };
    }

    const groups = [...getFunGroupWhitelistSet(funConfig)];
    personaReflectionService.schedule({ groups, funConfig, now });
    if (!groups.length) {
      return { ok: false, reason: 'no-whitelist', results: [] };
    }

    const rawPost = sendFn || sendText;
    const post =
      typeof rawPost === 'function'
        ? async (socket, toJid, body, options) => {
            const sent = await rawPost(socket, toJid, body, options);
            const messageId = String(sent?.key?.id || '').trim();
            if (
              funConfig.groupNewsMessageHistoryEnabled !== false &&
              String(toJid || '').endsWith('@g.us') &&
              messageId &&
              String(body || '').trim()
            ) {
              try {
                journalMessageRepository.recordMessage({
                  scopeKey: toJid,
                  messageId,
                  source: 'bot',
                  messageType: 'text',
                  text: String(body),
                  now,
                  prefix: funConfig.prefix,
                });
              } catch {
                // registro observacional: falha nunca impede uma publicação
              }
            }
            return sent;
          }
        : null;
    const nameResolver = nameFn || resolveContactName;
    const results = [];
    const quiet = isWorldQuietHours(funConfig, now);

    if (funConfig.selfHealEnabled && funConfig.zenEnabled !== false && !quiet && now - lastSelfHealAt >= funConfig.selfHealIntervalMs) {
      lastSelfHealAt = now;
      const { selected: selfHealTargets, nextCursor } = selectRotatedSlice(
        groups,
        funConfig.selfHealMaxCallsPerRun,
        selfHealCursor
      );
      selfHealCursor = nextCursor;
      for (const scopeKey of selfHealTargets) {
        try {
          const result = await selfHealingService.runSweep({ scopeKey, now });
          results.push({ ...result, scopeKey, kind: 'self-heal' });
        } catch (error) {
          results.push({ scopeKey, kind: 'self-heal', ok: false, reason: error?.message || 'self-heal-error' });
        }
      }
    }

    // Memória seletiva: varredura de segurança do world tick. O trigger de extração
    // é SOMENTE contagem de msgs (memoryFlushMinMessages) — este sweep só flusa
    // buffers que bateram o limite sem extrair no observe (ex.: flushing ocupado).
    if (groupMemoryService?.flushDueScopes) {
      try {
        const mem = await groupMemoryService.flushDueScopes(funConfig, now);
        if (mem?.results?.length) {
          for (const r of mem.results) results.push(r);
          if (mem.flushed > 0) {
            console.log(
              `[fun/memory] extract tick: ${mem.flushed} grupo(s) · ` +
                mem.results
                  .filter((r) => r.ok)
                  .map(
                    (r) =>
                      `${String(r.scopeKey).slice(0, 18)} +${r.inserted || 0}/~${r.reinforced || 0} (n=${r.batchSize || 0})`
                  )
                  .join(' · ')
            );
          }
        }
      } catch (err) {
        results.push({
          kind: 'memory-extract',
          ok: false,
          reason: err?.message || 'memory-tick-error',
        });
      }
    }

    // Pistas sociais e química: varreduras de segurança do world tick.
    // O trigger é SOMENTE lote de mensagens (40 msgs). Na madrugada (quiet hours),
    // nenhuma varredura de LLM social roda no relógio autônomo.
    if (!quiet && personaSocialHintService?.flushDueScopes) {
      try {
        const socialHints = await personaSocialHintService.flushDueScopes(funConfig, now);
        if (socialHints?.results?.length) results.push(...socialHints.results);
      } catch (err) {
        results.push({ kind: 'persona-social-hints', ok: false, reason: err?.message || 'persona-social-hints-tick-error' });
      }
    }

    if (!quiet && personaChemistryService?.flushDueScopes) {
      try {
        const chemistry = await personaChemistryService.flushDueScopes(funConfig, now);
        if (chemistry?.results?.length) results.push(...chemistry.results);
      } catch (err) {
        results.push({ kind: 'persona-chemistry', ok: false, reason: err?.message || 'persona-chemistry-tick-error' });
      }
    }

    if (eventAggregationService?.flushDueScopes) {
      try {
        const eventBatches = await eventAggregationService.flushDueScopes(funConfig, now);
        if (eventBatches?.results?.length) results.push(...eventBatches.results);
      } catch (err) {
        results.push({ kind: 'group-event-batch', ok: false, reason: err?.message || 'group-event-batch-tick-error' });
      }
    }

    const postWithMentions = async (toJid, msg, userFmt) => {
      if (!msg || !post || !sock) return;
      const mentions = userFmt?.takeMentions?.() || [];
      await post(sock, toJid, msg, mentions.length ? { mentions } : undefined);
    };

    // Envio descartável: usado quando o grupo desligou um evento autônomo
    // específico. O serviço continua processando/marcando estado, só não fala.
    const silentSend = async () => undefined;

    // The Group Times: 23:59 — mesmo em quiet hours (exceção do relógio)
    // Concorrência controlada (padrão 2 grupos por vez) para não sobrecarregar o backend LLM nem a rede
    if (newsService?.tryPublish && funConfig.groupNewsEnabled !== false) {
      const newsScopes = groups.filter((s) => s && String(s).endsWith('@g.us'));
      const concurrency = Math.max(1, Math.min(5, Number(funConfig.groupNewsConcurrency) || 2));
      const processNewsScope = async (scopeKey) => {
        // Verifica flag granular por grupo
        const journalOn =
          typeof groupRepository?.isGranularEventEnabled === 'function'
            ? groupRepository.isGranularEventEnabled(scopeKey, 'journal', funConfig)
            : true;
        if (!journalOn) {
          return { scopeKey, kind: 'group-news', ok: false, reason: 'journal-auto-disabled' };
        }
        try {
          const edition = await newsService.tryPublish(scopeKey, funConfig, now);
          if (edition?.ok && edition.text) {
            // Capa visual do jornal (IA): enviada ANTES do texto (capa → texto → áudio).
            // Quota global compartilhada com /gerar e /imaginar; qualquer falha
            // (quota, timeout, provider, guard skipped) é silenciosa e NUNCA
            // bloqueia a edição — o resultado vai no retorno do tick.
            let coverResult = null;
            if (edition.cover && (edition.cover.buffer || edition.cover.url)) {
              try {
                // Deadline TOTAL também no ENVIO (sendImage pode pendurar no
                // socket igual ao backend de geração): estourou, capa pulada
                // e o texto segue na mesma janela.
                const coverDeadlineMs = Math.max(
                  50,
                  Math.floor(Number(funConfig.groupNewsCoverTimeoutMs) || 90_000)
                );
                coverResult = await withCoverDeadline(
                  sendNewsCoverWithRetry(
                    sock,
                    scopeKey,
                    {
                      coverBuffer: edition.cover.buffer,
                      coverUrl: edition.cover.url,
                      caption: edition.coverCaption || '',
                      mentions: edition.mentions || [],
                    },
                    { sendImage, logger: console }
                  ),
                  coverDeadlineMs
                );
              } catch (coverErr) {
                coverResult = { ok: false, reason: coverErr?.message || 'cover-send-error', skipped: false };
                console.warn(
                  `[fun/news] cover send fail ${String(scopeKey).slice(0, 28)}: ${coverErr?.message || coverErr}`
                );
              }
            }
            const sendOptions = edition.mentions?.length ? { mentions: edition.mentions } : undefined;
            await post(sock, scopeKey, edition.text, sendOptions);
            // COMMIT dos efeitos colaterais SÓ depois do post bem-sucedido:
            // crédito do Destaque, quote do quiz, snapshot/prunes e o gate do
            // dia. Post falho deixa o dia livre pro tick seguinte recompor;
            // commit falhando NUNCA invalida a edição já publicada.
            let commitResult = null;
            try {
              commitResult = newsService.commitEdition?.(scopeKey, edition, funConfig) || null;
              if (commitResult && commitResult.ok === false && commitResult.reason !== 'already-committed') {
                console.warn(
                  `[fun/news] commit fail ${String(scopeKey).slice(0, 28)}: ${commitResult.reason}`
                );
              }
            } catch (commitErr) {
              console.warn(
                `[fun/news] commit error ${String(scopeKey).slice(0, 28)}: ${commitErr?.message || commitErr}`
              );
            }
            // Enquete da redação (QMP do comentarista): abre ao fim da edição,
            // só depois do TEXTO enviado com sucesso. Nunca quebra a publicação.
            // Guarda na MESMA fonte do router (resolveEffectiveRates), que
            // respeita override por grupo, funConfig.disabledCommands e defaults.
            try {
              const qmpCommandOn = isCommandEnabledForScope('qmp', groupRepository, scopeKey, funConfig);
              const qmpRound = newsService.openCommentatorQmpRound?.(scopeKey, {
                funConfig,
                now,
                commentator: edition.commentator,
                conversation: edition.facts,
                isCommandEnabled: () => qmpCommandOn,
              });
              if (qmpRound?.ok && qmpRound.announcement) {
                await post(sock, scopeKey, qmpRound.announcement);
              }
            } catch (qmpErr) {
              console.warn(
                `[fun/news] qmp trigger fail ${String(scopeKey).slice(0, 28)}: ${qmpErr?.message || qmpErr}`
              );
            }
            if (edition.audioBuffer && typeof sock?.sendMessage === 'function') {
              await sendNewsAudioWithRetry(sock, scopeKey, {
                audioBuffer: edition.audioBuffer,
                audioMimeType: edition.audioMimeType,
              });
            }
            return {
              scopeKey,
              kind: 'group-news',
              ok: true,
              newsDay: edition.newsDay,
              provider: edition.provider || null,
              eventCount: edition.eventCount ?? null,
              messageCount: edition.messageCount ?? null,
              committed:
                Boolean(commitResult?.ok) &&
                (commitResult?.spotlight ? commitResult.spotlight.settled !== false : true),
              cover: coverResult
                ? {
                    sent: Boolean(coverResult.ok),
                    skipped: Boolean(coverResult.skipped),
                    reason: coverResult.ok ? null : String(coverResult.reason || 'cover-failed'),
                  }
                : null,
            };
          }
          return {
            scopeKey,
            kind: 'group-news',
            ok: false,
            reason: edition?.reason || 'skip',
          };
        } catch (err) {
          return {
            scopeKey,
            kind: 'group-news',
            ok: false,
            reason: err?.message || 'news-error',
          };
        }
      };

      for (let i = 0; i < newsScopes.length; i += concurrency) {
        const chunk = newsScopes.slice(i, i + concurrency);
        const chunkResults = await Promise.all(chunk.map((scopeKey) => processNewsScope(scopeKey)));
        for (const r of chunkResults) {
          results.push(r);
          if (r.ok) {
            console.log(
              `[fun/news] published ${String(r.scopeKey).slice(0, 28)} provider=${r.provider} messages=${r.messageCount ?? 0}`
            );
          }
        }
      }
    }

    // 01:00–05:59: sem mercado/eventos aleatórios (jornal já rodou acima se aplicável)
    if (quiet) {
      return {
        ok: true,
        reason: 'quiet-hours',
        results,
        fired: results.filter((r) => r.ok).length,
      };
    }

    if (personaFollowupService?.tick) {
      try {
        const followups = await personaFollowupService.tick({
          sock,
          funConfig,
          now,
          // Follow-up proativo é por grupo: desligado → a pendência é encerrada
          // sem postar (não acumula backlog para quando religar).
          isFollowupAllowed:
            typeof groupRepository?.isGranularEventEnabled === 'function'
              ? (scopeJid) =>
                  groupRepository.isGranularEventEnabled(
                    scopeJid,
                    'personaFollowup',
                    funConfig
                  )
              : undefined,
        });
        if (followups.length) results.push(...followups);
      } catch (err) {
        results.push({ kind: 'persona-followup', ok: false, reason: err?.message || 'persona-followup-tick-error' });
      }
    }

    for (const scopeKey of groups) {
      if (!scopeKey || !String(scopeKey).endsWith('@g.us')) continue;

      // Snapshot único das flags autônomas do grupo (relógio do mundo + engajamento).
      const granularEvents =
        typeof groupRepository?.getGranularWorldEvents === 'function'
          ? groupRepository.getGranularWorldEvents(scopeKey, funConfig)
          : {
              journalAutoEnabled: true,
              marketAutoEnabled: true,
              happyHourAutoEnabled: true,
              chaosAutoEnabled: true,
              weeklyRestockAutoEnabled: true,
              birthdayAutoEnabled: true,
              dailyChallengeAutoEnabled: true,
              crimeChallengeExpiryAutoEnabled: true,
              eventReminderAutoEnabled: true,
              personaFollowupAutoEnabled: true,
            };

      // Lembretes de eventos reais: o gate de quiet hours acima garante que a
      // pendência continue no banco até o primeiro tick permitido.
      // Silenciado por grupo: o claim segue (não acumula backlog), só não posta.
      if (eventReminderService?.tick) {
        try {
          const reminders = await eventReminderService.tick({
            scopeKey,
            sock,
            sendText:
              granularEvents.eventReminderAutoEnabled !== false ? post : silentSend,
            funConfig,
            now,
          });
          if (reminders?.length) results.push(...reminders);
        } catch (err) {
          results.push({
            scopeKey,
            kind: 'event-reminder',
            ok: false,
            reason: err?.message || 'event-reminder-tick-error',
          });
        }
      }

      const userFmt = createUserFormatter({
        getContactDisplayName: nameResolver,
        mentionUsers: funConfig.mentionUsers !== false,
        resolveNickname: (jid) =>
          profileService?.getNickname?.(jid, scopeKey) || '',
      });

      await runWithUserLabels(userFmt, async () => {
        // Desafio diário: processa expirados antes de tudo.
        // Desligado no grupo → continua processando/pontuando, mas com envio mudo.
        const dailyChallengeOn = granularEvents.dailyChallengeAutoEnabled !== false;
        const challengeSendText = dailyChallengeOn
          ? async (to, msg) => postWithMentions(to, msg, userFmt)
          : silentSend;
        const challengeSendImage = dailyChallengeOn
          ? async (to, image, opts) =>
              sendImage(sock, to, {
                imageBuffer: image,
                caption: opts?.caption || '',
              })
          : silentSend;

        if (
          dailyChallengeService?.processExpired &&
          funConfig.dailyChallengeEnabled !== false
        ) {
          try {
            const exp = await dailyChallengeService.processExpired({
              scopeKey,
              now,
              sendText: challengeSendText,
              sendImage: challengeSendImage,
              sharp: await import('sharp').then((m) => m.default || m).catch(() => null),
            });
            if (exp?.ok) {
              results.push({
                scopeKey,
                kind: 'challenge-expired',
                ok: true,
                announced: dailyChallengeOn && Boolean(exp.announced),
              });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'challenge-expired',
              ok: false,
              reason: err?.message || 'challenge-expired-error',
            });
          }
        }

        // Aniversários do dia (1x/ano/user) — independente de world events de mercado
        if (
          profileService?.listBirthdayAnnouncements &&
          funConfig.profileBirthdayAnnounce !== false &&
          funConfig.profileEnabled !== false
        ) {
          try {
            const bdays = profileService.listBirthdayAnnouncements(
              scopeKey,
              funConfig,
              now
            );
            for (const b of bdays) {
              const nick = b.nickname || nameResolver?.(b.userJid) || '';
              const tag = nameOf(nameResolver, b.userJid);
              const msg = [
                '🎂 *Aniversário no grupo!*',
                nick
                  ? `Hoje é aniversário de ${tag} (*${nick}*)!`
                  : `Hoje é aniversário de ${tag}!`,
                '_Parabéns da galera do bot._',
              ].join('\n');
              // Desligado no grupo: marca como anunciado do mesmo jeito (1x/ano)
              // para não criar backlog — apenas não posta.
              const announced = granularEvents.birthdayAutoEnabled !== false;
              if (announced) await postWithMentions(scopeKey, msg, userFmt);
              profileService.markBirthdayAnnounced(
                scopeKey,
                b.userJid,
                b.year,
                now
              );
              results.push({
                scopeKey,
                kind: 'birthday',
                ok: true,
                announced,
                userJid: b.userJid,
              });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'birthday',
              ok: false,
              reason: err?.message || 'birthday-error',
            });
          }
        }

        // tick de preços / regulador (silencioso) — independente de anúncios
        if (marketService?.tickEconomy && funConfig.economyEnabled !== false) {
          try {
            const econTick = marketService.tickEconomy(scopeKey, funConfig, now);
            // Captura resultado do tick de economia para a TUI (FR-017 US3)
            if (econTick && typeof econTick === 'object') {
              results.push({
                scopeKey,
                kind: 'economy-tick',
                ok: econTick.ok !== false,
                reason: econTick.ok === false ? econTick.reason : null,
                changed: Array.isArray(econTick.changed) ? econTick.changed.length : 0,
                stockChanged: Array.isArray(econTick.stockChanged) ? econTick.stockChanged.length : 0,
                scheduledApplied: Number(econTick.scheduledApplied) || 0,
                nextInMs: econTick.nextInMs || null,
                propertyTick: econTick.propertyTick || null,
              });
            }
          } catch {
            /* ignore tick errors */
          }
        }

        // Mercado auto + trégua: só se marketAutoEnabled
        if (granularEvents.marketAutoEnabled && marketService?.tryAutoMarketEvent) {
          try {
            const hit = await marketService.tryAutoMarketEvent({
              scopeKey,
              funConfig,
              now,
              autonomous: true,
            });
            if (hit?.ok && hit.announce !== false) {
              const msg =
                typeof marketService.formatEventAnnouncement === 'function'
                  ? marketService.formatEventAnnouncement(hit, nameResolver)
                  : '';
              const text = String(msg || '').trim();
              if (text) {
                await postWithMentions(scopeKey, text, userFmt);
                results.push({
                  scopeKey,
                  kind: 'market',
                  ok: true,
                  sent: true,
                  source: hit.source || hit.event?.source || null,
                });
              } else {
                console.warn(
                  `[fun/market] evento ok em ${scopeKey} mas anúncio vazio (source=${hit.source || hit.event?.source || '?'}) — não enviou`
                );
                results.push({
                  scopeKey,
                  kind: 'market',
                  ok: false,
                  reason: 'empty-announce',
                  source: hit.source || hit.event?.source || null,
                });
              }
            } else if (hit && !hit.ok) {
              results.push({ scopeKey, kind: 'market', ok: false, reason: hit.reason });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'market',
              ok: false,
              reason: err?.message || 'market-error',
            });
          }
        } else if (!granularEvents.marketAutoEnabled) {
          results.push({ scopeKey, kind: 'market', ok: false, reason: 'market-auto-disabled' });
        }

        // Happy hour: só se happyHourAutoEnabled
        if (granularEvents.happyHourAutoEnabled && eventService?.tryAutoSpawn) {
          try {
            const spawned = eventService.tryAutoSpawn({
              scopeKey,
              funConfig,
              now,
              tick: true,
              happyOnly: !granularEvents.marketAutoEnabled,
            });
            if (spawned?.ok) {
              const msg =
                typeof eventService.formatAnnouncement === 'function'
                  ? eventService.formatAnnouncement(spawned)
                  : '';
              await postWithMentions(scopeKey, msg, userFmt);
              results.push({
                scopeKey,
                kind: 'event',
                ok: true,
                eventType: spawned.eventType,
              });
            } else if (spawned && !spawned.ok) {
              results.push({
                scopeKey,
                kind: 'event',
                ok: false,
                reason: spawned.reason,
              });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'event',
              ok: false,
              reason: err?.message || 'event-error',
            });
          }
        }

        // Chaos/PURGA: só se chaosAutoEnabled
        if (granularEvents.chaosAutoEnabled && chaosEventService?.tryStartEvent) {
          try {
            const chaosNow = Date.now();
            if (chaosEventService.shouldSendWarning?.(scopeKey, chaosNow)) {
              const rem = chaosEventService.getTimeRemaining(scopeKey, chaosNow);
              const warn = chaosEventService.formatWarningAnnouncement(rem);
              if (warn) {
                await postWithMentions(scopeKey, warn, userFmt);
                results.push({ scopeKey, kind: 'chaos-event-warning', ok: true });
              }
            }

            if (chaosEventService.shouldSendEnd?.(scopeKey, chaosNow)) {
              const endMsg = chaosEventService.formatEndAnnouncement(scopeKey, nameResolver);
              if (endMsg) {
                await postWithMentions(scopeKey, endMsg, userFmt);
                chaosEventService.resetWarning(scopeKey);
                results.push({ scopeKey, kind: 'chaos-event-end', ok: true });
              }
            }

            const started = chaosEventService.tryStartEvent(scopeKey, funConfig, chaosNow);
            if (started?.ok) {
              const msg = chaosEventService.formatStartAnnouncement(started, funConfig);
              if (msg) {
                await postWithMentions(scopeKey, msg, userFmt);
                results.push({
                  scopeKey,
                  kind: 'chaos-event',
                  ok: true,
                  eventType: 'crime_chaos',
                });
              }
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'chaos-event',
              ok: false,
              reason: err?.message || 'chaos-event-error',
            });
          }
        }

        // Limpa desafios expirados do /crime (executa transferências pendentes).
        // A transferência acontece sempre; o anúncio respeita a flag do grupo.
        if (chaosEventService?.processExpiredChallenges) {
          try {
            const expired = chaosEventService.processExpiredChallenges(scopeKey, now, funConfig);
            const announced = granularEvents.crimeChallengeExpiryAutoEnabled !== false;
            for (const exp of expired) {
              // Liquidação falhou (rollback SQLite): o desafio segue pendente e
              // será liquidado no próximo tick. NÃO anuncia roubo nem conta sucesso.
              if (exp?.error) {
                results.push({
                  scopeKey,
                  kind: 'challenge-expired',
                  ok: false,
                  error: true,
                  retryable: exp.retryable === true,
                  reason: exp.reason || 'transfer-error',
                  targetJid: exp.targetJid,
                  attackerJid: exp.attackerJid,
                });
                continue;
              }
              if (announced) {
                try {
                  const vTag = nameOf(nameResolver, exp.targetJid);
                  const aTag = nameOf(nameResolver, exp.attackerJid);
                  const msg = [
                    `⏰ *Tempo esgotou!* ${vTag} não respondeu ao desafio.`,
                    `${aTag} levou *${exp.stolen}* coins. (Conta: ${exp.expression} = ${exp.correctAnswer})`,
                  ].join('\n');
                  await postWithMentions(scopeKey, msg, userFmt);
                } catch {
                  // falha de envio não interrompe próximos itens do tick
                }
              }
              if (
                achievementService &&
                funConfig?.achievementsEnabled !== false &&
                exp?.attackerJid
              ) {
                try {
                  const unlocked = Array.isArray(exp.unlockedAchievements)
                    ? exp.unlockedAchievements
                    : exp.unlockedAchievements === undefined &&
                        !exp.error &&
                        Number(exp.stolen) > 0
                      ? checkPurgaAssaultWin({
                          achievementService,
                          attackerJid: exp.attackerJid,
                          scopeKey: exp.scopeKey || scopeKey,
                          stolen: exp.stolen,
                          targetIsTop1Coins: Boolean(exp.targetIsTop1Coins),
                          scopeUsersCount: Number(exp.scopeUsersCount) || 0,
                          coins: exp.attackerCoins,
                          funConfig,
                          now,
                        })
                      : [];
                  if (unlocked.length) {
                    const aLabel = nameOf(nameResolver, exp.attackerJid);
                    const achText = achievementService.formatAnnounce(unlocked, aLabel);
                    if (achText) {
                      await postWithMentions(scopeKey, achText, userFmt);
                    }
                  }
                } catch {
                  // falha de envio de conquista não interrompe próximos itens do tick
                }
              }
              results.push({
                scopeKey,
                kind: 'challenge-expired',
                ok: true,
                announced,
                stolen: exp.stolen,
              });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'challenge-expired',
              ok: false,
              reason: err?.message || 'challenge-timeout-error',
            });
          }
        }

        // Restock semanal: só se weeklyRestockAutoEnabled
        if (granularEvents.weeklyRestockAutoEnabled && marketService?.maybeWeeklyRestock) {
          try {
            const restock = marketService.maybeWeeklyRestock(scopeKey, funConfig, now);
            if (restock?.restocked) {
              const msg = [
                '📦 *Reposição no mercado de rua*',
                'Estoque da loja voltou ao máximo.',
                '_/mercado · /armas · /bazar_',
              ].join('\n');
              await postWithMentions(scopeKey, msg, userFmt);
              results.push({ scopeKey, kind: 'restock', ok: true });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'restock',
              ok: false,
              reason: err?.message || 'restock-error',
            });
          }
        }

        // Desafio diário: tenta lançar o desafio de hoje se for a hora certa.
        // Desligado no grupo → o desafio é criado igual (fica respondível por comando),
        // mas o anúncio automático não vai para o grupo.
        if (
          dailyChallengeService?.tryLaunchToday &&
          funConfig.dailyChallengeEnabled !== false
        ) {
          try {
            let sharpFn = null;
            try {
              const m = await import('sharp');
              sharpFn = m.default || m;
            } catch {
              // sharp indisponível — pokémon será pulado, mas guess_game/riddle funcionam
            }
            const sendTextFn = challengeSendText;
            const sendImageFn = challengeSendImage;
            const launched = await dailyChallengeService.tryLaunchToday({
              scopeKey,
              now,
              sendText: sendTextFn,
              sendImage: sendImageFn,
              sharp: sharpFn,
            });
            if (launched?.ok) {
              results.push({
                scopeKey,
                kind: 'challenge-launched',
                ok: true,
                announced: dailyChallengeOn,
                challengeType: launched.challenge?.challengeType || null,
              });
            } else if (launched && !launched.ok && launched.reason !== 'not-window' && launched.reason !== 'already-launched' && launched.reason !== 'exists' && launched.reason !== 'disabled') {
              results.push({
                scopeKey,
                kind: 'challenge-launched',
                ok: false,
                reason: launched.reason || 'skip',
              });
            }
          } catch (err) {
            results.push({
              scopeKey,
              kind: 'challenge-launched',
              ok: false,
              reason: err?.message || 'challenge-launch-error',
            });
          }
        }
      });
    }

    return {
      ok: true,
      results,
      fired: results.filter((r) => r.ok).length,
    };
  }

  /**
   * Admin: lança changelog nos grupos da whitelist (via dashboard).
   */
  async function broadcastChangelog(opts = {}) {
    ensureInit();
    return changelogService.broadcast({
      ...opts,
      funConfig: resolveFunConfig(getConfig() || {}),
      sock: opts.sock || getSock?.(),
      sendText: opts.sendText || sendText,
    });
  }

  function listChangelogHistory(opts = {}) {
    ensureInit();
    return changelogService.listHistory(opts);
  }

  function listLastChangelogBroadcast() {
    ensureInit();
    return changelogService.getLastBroadcast();
  }

  async function launchDailyChallengeForWhitelist(opts = {}) {
    const type = String(opts.type || '').trim();
    const validTypes = [
      'guess_game',
      'riddle',
      'pokemon',
      'guess_movie_emoji',
      'who_am_i',
      'math_puzzle',
      'word_scramble',
      'who_said_it',
    ];
    if (!validTypes.includes(type)) {
      return { ok: false, reason: 'invalid-type' };
    }

    const funConfig = resolveFunConfig(getConfig() || {});
    const targets = [...getFunGroupWhitelistSet(funConfig)].filter((jid) => jid.endsWith('@g.us'));
    if (targets.length === 0) return { ok: false, reason: 'no-groups' };
    if (funConfig.dailyChallengeEnabled === false) {
      return { ok: false, reason: 'daily-challenge-disabled' };
    }
    if (!dailyChallengeService?.launchChallenge || !dailyChallengeService?.processExpired) {
      return { ok: false, reason: 'daily-challenge-unavailable' };
    }

    const sock = opts.sock || getSock?.();
    const sendTextFn = opts.sendText || sendText;
    const sendImageFn = opts.sendImage || sendImage;
    if (!sock || typeof sendTextFn !== 'function' || typeof sendImageFn !== 'function') {
      return { ok: false, reason: 'whatsapp-offline' };
    }

    ensureInit();
    const now = Number(opts.now) || Date.now();
    let sharpFn = opts.sharp || null;
    if (type === 'pokemon' && !sharpFn) {
      try {
        const sharpModule = await import('sharp');
        sharpFn = sharpModule.default || sharpModule;
      } catch {
        sharpFn = null;
      }
    }

    const results = [];
    for (const jid of targets) {
      try {
        const active = dailyChallengeRepository.getActiveChallenge(jid);
        await dailyChallengeService.forceExpireChallenge?.({
          scopeKey: jid,
          now,
          reason: 'admin-launch',
        });
        const challenge = await dailyChallengeService.launchChallenge({
          scopeKey: jid,
          type,
          now,
          sendText: async (to, message) => sendTextFn(sock, to, message),
          sendImage: async (to, image, imageOpts) =>
            sendImageFn(sock, to, {
              imageBuffer: image,
              caption: imageOpts?.caption || '',
            }),
          sharp: sharpFn,
        });
        if (challenge?.ok) {
          results.push({
            jid,
            ok: true,
            ...(active?.id ? { replacedChallengeId: active.id } : {}),
            challenge: challenge.challenge,
          });
        } else {
          results.push({ jid, ok: false, ...(active?.id ? { replacedChallengeId: active.id } : {}), reason: challenge?.reason || 'launch-failed' });
        }
      } catch (err) {
        results.push({ jid, ok: false, reason: err?.message || 'launch-failed' });
      }
    }
    const okCount = results.filter((result) => result.ok).length;
    return {
      ok: okCount === results.length,
      type,
      targetCount: targets.length,
      okCount,
      failCount: targets.length - okCount,
      results,
    };
  }

  function invalidateGroupMembership(groupJid = null) {
    membershipService?.invalidate?.(groupJid);
  }

  function onGroupParticipantsUpdate(event = {}) {
    const groupJid = String(event?.id || '').trim();
    if (!groupJid.endsWith('@g.us')) {
      return { ok: false, reason: 'not-group', clearedCount: 0 };
    }
    membershipService?.invalidate?.(groupJid);
    const action = String(event?.action || '').trim().toLowerCase();
    let clearedCount = 0;
    if (action === 'remove' || action === 'leave') {
      const participants = Array.isArray(event?.participants) ? event.participants : [];
      const jidCandidates = new Set();
      for (const p of participants) {
        if (!p) continue;
        if (typeof p === 'string') {
          const v = p.trim();
          if (v) jidCandidates.add(v);
          continue;
        }
        for (const key of [
          'id',
          'jid',
          'phoneNumber',
          'participant',
          'participantPn',
          'participant_pn',
          'senderPn',
        ]) {
          const v = String(p[key] || '').trim();
          if (v) jidCandidates.add(v);
        }
      }
      const allJids = new Set(jidCandidates);
      for (const candidate of jidCandidates) {
        const resolved = identityMap?.resolve?.(candidate);
        if (resolved) allJids.add(resolved);
        const pn = identityMap?.getPn?.(candidate);
        if (pn) allJids.add(pn);
      }
      for (const userJid of allJids) {
        prefsRepository?.clearPreferredScope?.(userJid, groupJid);
        clearedCount += 1;
      }
    }
    return { ok: true, groupJid, action, clearedCount };
  }

  return {
    init,
    onIncomingMessage,
    tickWorldEvents,
    broadcastChangelog,
    listChangelogHistory,
    listLastChangelogBroadcast,
    launchDailyChallengeForWhitelist,
    warmupLlm,
    stopLlmKeepAlive,
    invalidateGroupMembership,
    onGroupParticipantsUpdate,
    identityMap,
    _services: {
      repository,
      groupRepository,
      llmRepository,
      relationshipRepository,
      actionRepository,
      xpService,
      rankService,
      dailyService,
      coinsService,
      relationshipService,
      gameService,
      shopService,
      effectsRepository,
      factionService,
      bridgeService,
      missionService,
      eventService,
      casinoService,
      tarotService,
      marketService,
      marketRepository,
      stockService,
      propertyService,
      houseRepository,
      soundSystemRepository,
      avatarRepository,
      avatarV2Repository,
      policeService,
      houseService,
      houseLinkService,
      avatarService,
      carRepository,
      carService,
      carLinkService,
      visitService,
      giftService,
      robberyService,
      soundSystemService,
      roastService,
      newsService,
      snapshotRepository,
      journalMessageRepository,
      changelogService,
      achievementService,
      getSock,
      sendText,
      cardService,
      cardRepository,
      qmpService,
      qmpRepository,
      casinoRepository,
      stockRepository,
      jobService,
      jobRepository,
      casinoRepository,
      chaosService,
      chaosEventService,
      groupEventRepository,
      eventBatchExtractor,
      eventAggregationService,
      eventReminderService,
      groupMemoryService,
      memoryRepository,
      evidenceRepository,
      selfHealRepository,
      selfHealingService,
      profileService,
      profileRepository,
      socialHooks,
      flavorService,
      reactionMediaService,
      identityMap,
      membershipService,
      prefsRepository,
      accountRepository,
      registrationService,
      bondRepository,
      bondService,
      bountyRepository,
      bountyService,
      trialRepository,
      trialService,
      gameManager,
      gameAuthService,
      nsfwVoteRepository,
      nsfwService,
      dailyChallengeService,
      dailyChallengeRepository,
      imageGenerationService,
      imageGenerationRepository,
      farewellRepository,
      farewellService,
      personaRecentMessageRepository,
      personaFollowupRepository,
      personaAutonomyRepository,
      personaDecisionRepository,
      personaFollowupService,
      personaReflectionService,
      personaService,
      personaIdentityRepository,
      personaIdentityService,
      personaAutonomyPolicy,
      personaOpportunityDetector,
      personaContextService,
      threadContextService,
      personaToolExecutor,
    },
  };
}

export {
  resolveFunConfig,
  normalizeFunConfig,
  loadFunUserConfig,
  saveFunUserConfig,
  getFunGroupWhitelistSet,
  FUN_USER_CONFIG_PATH,
  FUN_DEFAULT_DATA_DIR,
} from './config.js';
export { parseFunCommand, isFunCommandText } from './commands/router.js';
export {
  xpToNext,
  totalXpForLevel,
  levelFromTotalXp,
  progressInLevel,
} from './services/levelCurve.js';
export { createFlavorService } from './llm/flavorService.js';
export { ollamaGenerate, ollamaPing, ollamaWarmup, ollamaTouch } from './llm/ollamaClient.js';
export { openaiChatComplete, openaiPing } from './llm/openaiClient.js';
export {
  isLlmDebugActive,
  logLlmCallStart,
  logLlmCallSuccess,
  logLlmCallError,
} from './llm/llmLogger.js';
export { resolveZenTaskParams, ZEN_TASK_DEFAULTS } from './llm/zenTaskParams.js';
export {
  DEFAULT_LLM_MODELS,
  DEFAULT_LLM_FEATURES,
  LLM_FEATURE_METADATA,
  normalizeLlmModels,
  resolveLlmModel,
} from './llm/llmGovernance.js';
export {
  recordLlmHit,
  recordLlmCall,
  getLlmMetrics,
  resetLlmMetrics,
  inventTemplateAlert,
  setLlmMetricsRepository,
  getLlmMetricsRepository,
} from './llm/llmMetrics.js';
export { createFunLlmRepository } from './db/funLlmRepository.js';
export function selectRotatedSlice(items = [], maxCount = 0, cursor = 0) {
  const list = Array.isArray(items) ? items : [];
  const total = list.length;
  const count = Math.min(total, Math.max(0, Math.floor(Number(maxCount) || 0)));
  if (total === 0 || count === 0) {
    return { selected: [], nextCursor: 0 };
  }
  const start = ((Math.floor(Number(cursor) || 0) % total) + total) % total;
  const selected = [];
  for (let i = 0; i < count; i += 1) {
    selected.push(list[(start + i) % total]);
  }
  const nextCursor = (start + count) % total;
  return { selected, nextCursor };
}

export * as firefighters from './firefighters/index.js';
