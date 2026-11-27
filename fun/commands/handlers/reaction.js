import { resolveUserTarget } from '../../utils/mentions.js';
import { isCanonicalUserJid } from '../../utils/identity.js';
import { nameOf } from '../../utils/userLabel.js';
import {
  createReactionMediaService,
  getReactionKind,
  normalizeReactionAction,
} from '../../services/reactionMediaService.js';
import { announceAchievements, checkAndAnnounce } from '../helpers/announceAchievements.js';

const ACTION_LABELS = Object.freeze({
  kiss: 'beijou',
  hug: 'abracou',
  pat: 'fez carinho em',
  slap: 'deu um tapa em',
  cuddle: 'ficou de chamego com',
  bite: 'mordeu',
  lick: 'lambeu',
  poke: 'cutucou',
  handhold: 'segurou a mao de',
  highfive: 'bateu aqui com',
  wave: 'acenou para',
  nom: 'deu um nom em',
});

const NSFW_LABELS = Object.freeze({
  anal: 'anal',
  blowjob: 'boquete',
  cum: 'gozo',
  fuck: 'transa',
  neko: 'neko NSFW',
  pussylick: 'pussylick',
  solo: 'solo',
  solo_male: 'solo masculino',
  threesome_fff: 'trisal FFF',
  threesome_ffm: 'trisal FFM',
  threesome_mmf: 'trisal MMF',
  yaoi: 'yaoi',
  yuri: 'yuri',
});

const MEME_LABELS = Object.freeze({
  happy: 'feliz',
  cry: 'chorando',
  laugh: 'rindo',
  bruh: 'bruh',
  sus: 'sus',
});

function parseCommandHead(text, prefix) {
  const p = String(prefix || '/');
  const raw = String(text || '').trim();
  if (!raw.startsWith(p)) return '';
  return String(raw.slice(p.length).trim().split(/\s+/)[0] || '');
}

function reactionCaption({ action, kind, userJid, targetJid, getContactDisplayName }) {
  const actor = nameOf(getContactDisplayName, userJid);

  if (kind === 'nsfw') {
    return `*${actor}* enviou *${NSFW_LABELS[action] || action}*.`;
  }

  if (kind === 'meme') {
    const label = MEME_LABELS[action] || action;
    return `*${actor}* mandou um *${label}*.`;
  }

  const verb = ACTION_LABELS[action] || action;
  if (targetJid && isCanonicalUserJid(targetJid)) {
    return `*${actor}* ${verb} *${nameOf(getContactDisplayName, targetJid)}*.`;
  }
  return `*${actor}* usou *${action}*.`;
}

export async function handleReactionCommand({
  text,
  userJid,
  scopeKey,
  funConfig,
  getContactDisplayName,
  listContacts,
  reply,
  replyImageUrl,
  args = [],
  mentionedJids = [],
  quotedParticipant = '',
  sock,
  identityMap,
  reactionMediaService,
  nsfwVoteRepository,
  bondService,
  socialHooks,
  statsRepository,
  achievementService = null,
}) {
  const action = normalizeReactionAction(parseCommandHead(text, funConfig?.prefix || '/'));
  const kind = getReactionKind(action);
  if (!action || !kind) {
    await reply('Reacao desconhecida.');
    return { handled: true, reason: 'unknown-reaction' };
  }

  if (kind === 'nsfw') {
    const permitido = nsfwVoteRepository?.getPermitirNsfw?.(scopeKey);
    if (!permitido) {
      await reply(
        'Comandos NSFW estão desabilitados neste grupo.\n' +
        'Use `/force_nsfw` para liberar o conteúdo adulto.'
      );
      return { handled: true, reason: 'nsfw-disabled' };
    }
  }

  const contacts = typeof listContacts === 'function' ? listContacts() : [];
  const resolved =
    kind === 'anime' || kind === 'nsfw'
      ? await resolveUserTarget({
          args,
          mentionedJids,
          quotedParticipant,
          excludeJid: '',
          identityMap,
          sock,
          groupJid: scopeKey,
          contacts,
        })
      : null;
  const targetJid = resolved?.jid || '';

  const mediaService =
    reactionMediaService ||
    createReactionMediaService({
      getConfig: () => funConfig || {},
    });

  const media = await mediaService.getReaction(action, { funConfig });
  if (!media?.ok || !media.url) {
    await reply('Nao achei midia agora. Tenta de novo em instantes.');
    return { handled: true, result: media || null };
  }

  let isCounterSlap = false;
  let procResult = null;
  let bondRes = null;
  const actorName = nameOf(getContactDisplayName, userJid);
  const targetName = targetJid && isCanonicalUserJid(targetJid) ? nameOf(getContactDisplayName, targetJid) : '';

  if (targetJid && isCanonicalUserJid(targetJid) && targetJid !== userJid && bondService) {
    // 1. Verifica contra-tapa em janela de revide
    if (action === 'slap') {
      const counterCheck = bondService.getCounterSlapWindow?.(scopeKey, userJid, targetJid);
      if (counterCheck?.active) {
        isCounterSlap = true;
      }
    }

    // 2. Verifica procs dinâmicos (crítico ou esquiva)
    procResult = bondService.checkReactionProc?.({
      scopeKey,
      actorJid: userJid,
      targetJid,
      action,
    });

    // 3. Registra ação no motor de vínculos se não foi esquivado/bloqueado
    if (!procResult?.blocked) {
      bondRes = bondService.recordAction?.({
        scopeKey,
        actorJid: userJid,
        targetJid,
        action,
        now: Date.now(),
      }) || null;
    }

    // 4. Integração com socialHooks para bridgeService, panelinhas e missões mistas
    if (typeof socialHooks?.onSocialPair === 'function') {
      socialHooks.onSocialPair({
        scopeKey,
        fromJid: userJid,
        toJid: targetJid,
        kind: action,
        funConfig,
      });
    }

    // 5. Premia bônus de proc crítico se aplicável
    if (procResult?.procType === 'critical_reaction' && statsRepository) {
      if (procResult.bonusXp) {
        statsRepository.awardXp?.({
          userJid,
          scopeKey,
          amount: procResult.bonusXp,
          cooldownMs: 0,
        });
      }
      if (procResult.bonusCoins) {
        statsRepository.addCoins?.({
          userJid,
          scopeKey,
          amount: procResult.bonusCoins,
          reason: 'critical-reaction-proc',
        });
      }
    }
  }

  let caption = '';
  if (procResult?.blocked && targetName) {
    caption = `*${actorName}* tentou ${ACTION_LABELS[action] || action} *${targetName}*, mas ${procResult.message}`;
  } else if (isCounterSlap && targetName) {
    caption = `⚡ *REVIDE!* *${actorName}* revidou a bofetada em *${targetName}* com estalo em dobro!`;
  } else {
    caption = reactionCaption({
      action,
      kind,
      userJid,
      targetJid,
      getContactDisplayName,
      provider: media.provider,
    });
    if (procResult?.flavor) {
      caption += `\n${procResult.flavor}`;
    }
  }

  if (typeof replyImageUrl === 'function') {
    await replyImageUrl(media.url, caption, media.mimeType || '');
  } else {
    await reply(`${caption}\n${media.url}`);
  }

  if (achievementService && funConfig?.achievementsEnabled !== false) {
    const archetypeKey = bondRes?.archetype?.key || bondRes?.bond?.archetype || '';
    const hasTrackedArchetype =
      archetypeKey === 'soulmates' || archetypeKey === 'archnemesis';

    const actorUnlocked = [];
    try {
      if (isCounterSlap && !procResult?.blocked) {
        actorUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'reaction_counter_slap',
            { isCounterSlap: true },
            funConfig
          ) || [])
        );
      }
      if (procResult?.procType === 'critical_reaction') {
        actorUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'reaction_critical',
            { procType: 'critical_reaction' },
            funConfig
          ) || [])
        );
      }
      if (hasTrackedArchetype) {
        actorUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'bond_archetype',
            { archetypeKey },
            funConfig
          ) || [])
        );
      }
    } catch {
      /* best-effort */
    }

    if (actorUnlocked.length) {
      await announceAchievements({
        achievementService,
        unlocked: actorUnlocked,
        userJid,
        getContactDisplayName,
        reply,
        funConfig,
      });
    }

    if (
      hasTrackedArchetype &&
      targetJid &&
      isCanonicalUserJid(targetJid) &&
      targetJid !== userJid
    ) {
      await checkAndAnnounce({
        achievementService,
        userJid: targetJid,
        scopeKey,
        event: 'bond_archetype',
        ctx: { archetypeKey },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
  }

  return { handled: true, result: media };
}
