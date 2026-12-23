import {
  formatXpProfile,
  formatProfileIdentityMessage,
  formatPoliceProfileLines,
} from '../../formatters/rankCard.js';
import {
  renderProfileCardPng,
  renderCollectibleCardPng,
} from '../../formatters/rankCardImage.js';
import { resolveUserTarget } from '../../utils/mentions.js';
import { isCanonicalUserJid } from '../../utils/identity.js';
import { nameOf, displayNameOnly } from '../../utils/userLabel.js';
import { isGroupAdmin } from '../../utils/groupMembership.js';
import { formatBirthdayDisplay } from '../../services/profileService.js';
import { tierLabel } from '../../shop/cards.js';
import { announceAchievements } from '../helpers/announceAchievements.js';

function normSub(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function formatSetConfirm(profile, changed = []) {
  const lines = ['✅ *Perfil atualizado*'];
  if (changed.includes('nickname') || profile.nickname) {
    lines.push(`• Apelido: *${profile.nickname || '—'}*`);
  }
  if (changed.includes('bio') || profile.bio) {
    lines.push(`• Conhecido por: ${profile.bio || '—'}`);
  }
  if (changed.includes('birthday') || profile.birthdayMd) {
    lines.push(
      `• Aniversário: *${formatBirthdayDisplay(profile.birthdayMd) || '—'}*`
    );
  }
  if (changed.includes('title') || profile.title) {
    lines.push(`• Título: _${profile.title || '—'}_`);
  }
  if (changed.includes('extras') || profile.extras) {
    lines.push(`• Extras: ${profile.extras || '—'}`);
  }
  if (changed.length) {
    lines.push('', `_Campos: ${changed.join(', ')}_`);
  }
  return lines.join('\n');
}

/**
 * /xp · /perfil [@pessoa | set | limpar | reset]
 * Perfil próprio ou de outro no mesmo grupo (scope).
 */
export async function handleXpCommand({
  userJid,
  adminActor,
  scopeKey,
  isGroup = true,
  rankService,
  relationshipService,
  effectsRepository,
  casinoService,
  factionService,
  jobService,
  profileService,
  marketService = null,
  cardService = null,
  achievementService = null,
  getContactDisplayName,
  listContacts,
  reply,
  replyImage,
  funConfig = {},
  args = [],
  mentionedJids = [],
  quotedParticipant = '',
  sock,
  identityMap,
}) {
  const p = funConfig.prefix || '/';
  const contacts = typeof listContacts === 'function' ? listContacts() : [];
  const sub = normSub(args[0]);
  const restArgs = args.slice(1);

  // ── /perfil set|setar|editar|configurar <texto livre> ──
  if (
    sub === 'set' ||
    sub === 'setar' ||
    sub === 'editar' ||
    sub === 'configurar' ||
    sub === 'definir'
  ) {
    if (!isGroup) {
      await reply('Perfil customizado é *por grupo*. Use no chat do grupo.');
      return { handled: true, reason: 'dm' };
    }
    if (funConfig.profileEnabled === false) {
      await reply('Perfil customizado desligado neste bot.');
      return { handled: true };
    }
    if (!profileService) {
      await reply('Perfil offline.');
      return { handled: true };
    }
    const freeText = restArgs.join(' ').trim();
    if (!freeText) {
      await reply(
        [
          '📝 *Montar perfil*',
          `Manda tudo de uma vez: \`${p}perfil set me chamam de Nina, sou a das figurinhas, niver 12/08\``,
          '',
          'Campos: *apelido* · *conhecido por* · *aniversário* · *extras* (resto da fofoca)',
          `Ver: \`${p}perfil\` · limpar: \`${p}perfil limpar\``,
        ].join('\n')
      );
      return { handled: true, reason: 'usage' };
    }

    await reply('_Anotando seu perfil…_');
    const result = await profileService.applyFreeText({
      userJid,
      scopeKey,
      text: freeText,
      funConfig,
    });
    if (!result.ok) {
      await reply(
        [
          'Não entendi o que salvar.',
          result.hint || `Tenta: \`${p}perfil set apelido Nina, niver 15/03, conhecido por chegar atrasado\``,
          result.errors?.length ? `Detalhe: ${result.errors.join(', ')}` : null,
        ]
          .filter(Boolean)
          .join('\n')
      );
      return { handled: true, reason: result.reason };
    }
    await reply(formatSetConfirm(result.profile, result.changed));
    return { handled: true, result };
  }

  // ── /perfil limpar|clear ──
  if (sub === 'limpar' || sub === 'clear' || sub === 'apagar') {
    if (!isGroup) {
      await reply('Limpar perfil só no *grupo*.');
      return { handled: true };
    }
    if (!profileService) {
      await reply('Perfil offline.');
      return { handled: true };
    }
    profileService.clearOwn({ userJid, scopeKey });
    await reply('🧹 Perfil customizado *zerado* neste grupo (apelido, bio, niver, título, extras).');
    return { handled: true, cleared: true };
  }

  // ── /perfil reset @user (admin) ──
  if (sub === 'reset' || sub === 'resetar') {
    if (!isGroup) {
      await reply('Reset de perfil só no *grupo*.');
      return { handled: true };
    }
    if (!profileService) {
      await reply('Perfil offline.');
      return { handled: true };
    }
    const admin = await isGroupAdmin(sock, scopeKey, userJid, adminActor);
    if (!admin) {
      await reply('Só *admin do grupo* pode resetar perfil de outra pessoa.');
      return { handled: true, reason: 'not-admin' };
    }
    const resolved = await resolveUserTarget({
      args: restArgs,
      mentionedJids,
      quotedParticipant,
      excludeJid: '',
      identityMap,
      sock,
      groupJid: scopeKey,
      contacts,
    });
    if (!resolved?.jid || !isCanonicalUserJid(resolved.jid)) {
      await reply(`Uso: \`${p}perfil reset @pessoa\``);
      return { handled: true, reason: 'target-unresolved' };
    }
    profileService.adminReset({ userJid: resolved.jid, scopeKey });
    const who = nameOf(getContactDisplayName, resolved.jid);
    await reply(`🧹 Perfil de ${who} foi *limpo* por um admin.`);
    return { handled: true, reset: resolved.jid };
  }

  // ── Ver perfil (próprio ou outro) ──
  // Se o 1º arg é subcomando desconhecido e não parece target, ajuda
  const PROFILE_SUBS = new Set([
    'set',
    'setar',
    'editar',
    'configurar',
    'definir',
    'limpar',
    'clear',
    'apagar',
    'reset',
    'resetar',
    'ajuda',
    'help',
  ]);
  if (sub === 'ajuda' || sub === 'help') {
    await reply(
      [
        '👤 *Perfil*',
        `\`${p}perfil\` — ver o seu`,
        `\`${p}perfil @user\` — ver o de alguém`,
        `\`${p}perfil set <texto livre>\` — IA extrai apelido/bio/niver/extras`,
        `\`${p}perfil limpar\` — zera o seu`,
        `\`${p}perfil reset @user\` — admin limpa ofensivo`,
      ].join('\n')
    );
    return { handled: true };
  }

  let targetJid = userJid;
  const wantsOther =
    (Array.isArray(mentionedJids) && mentionedJids.length > 0) ||
    Boolean(String(quotedParticipant || '').trim()) ||
    (Array.isArray(args) &&
      args.some((a) => {
        const t = String(a || '').trim();
        if (!t) return false;
        return !PROFILE_SUBS.has(normSub(t));
      }));

  if (wantsOther) {
    const resolved = await resolveUserTarget({
      args,
      mentionedJids,
      quotedParticipant,
      excludeJid: '',
      identityMap,
      sock,
      groupJid: scopeKey,
      contacts,
    });
    if (resolved?.jid && isCanonicalUserJid(resolved.jid)) {
      targetJid = resolved.jid;
    } else {
      await reply(
        [
          'Não achei essa pessoa.',
          'Use `/perfil @pessoa`, responda a mensagem dela + `/perfil`, ou o nome/número.',
        ].join('\n')
      );
      return { handled: true, reason: 'target-unresolved' };
    }
  }

  const isSelf = targetJid === userJid;
  const listActiveEffects = effectsRepository
    ? (u, s) => effectsRepository.listActiveEffects(u, s)
    : null;

  const profile = rankService.getProfile(targetJid, scopeKey);
  const name = nameOf(getContactDisplayName, targetJid);
  const viewerName = isSelf ? '' : nameOf(getContactDisplayName, userJid);

  let partnerName = '';
  let partnerNamePlain = '';
  if (relationshipService) {
    const marriage = relationshipService.getMarriage(targetJid, scopeKey);
    if (marriage?.partnerJid) {
      partnerName = nameOf(getContactDisplayName, marriage.partnerJid);
      partnerNamePlain = displayNameOnly(getContactDisplayName, marriage.partnerJid);
    }
  }

  let factionLabel = '';
  if (factionService?.getUserFaction) {
    try {
      const uf = factionService.getUserFaction(scopeKey, targetJid);
      const fac = uf?.faction || uf;
      if (fac?.name) {
        factionLabel = `${fac.emoji || '🏴‍☠️'} ${fac.name}`;
      }
    } catch {
      // ignore
    }
  }

  let casino = null;
  if (casinoService?.getUserCasinoStats) {
    try {
      const c = casinoService.getUserCasinoStats(targetJid, scopeKey);
      if (c && (c.games > 0 || c.wagered > 0 || c.won > 0 || c.lost > 0)) {
        casino = {
          profit: Number(c.profit) || 0,
          wagered: Number(c.wagered) || 0,
          won: Number(c.won) || 0,
          lost: Number(c.lost) || 0,
          games: Number(c.games) || 0,
        };
      }
    } catch {
      // ignore
    }
  }

  const stats = { ...(profile.stats || {
    xp: 0,
    level: 1,
    dailyStreak: 0,
    coins: 0,
    title: '',
    messageCount: 0,
    xpAwardedCount: 0,
  }) };

  let customProfile = null;
  if (profileService?.getProfile) {
    try {
      customProfile = profileService.getProfile(targetJid, scopeKey);
      if (customProfile?.title) stats.title = customProfile.title;
      else if (!stats.title && customProfile?.title === '') {
        // keep stats title as fallback already in getProfile
      }
    } catch {
      customProfile = null;
    }
  }

  let activeBuffs = [];
  if (typeof listActiveEffects === 'function') {
    activeBuffs = listActiveEffects(targetJid, scopeKey) || [];
  }

  let employment = null;
  try {
    if (jobService?.getEmployment) {
      employment = jobService.getEmployment(targetJid, scopeKey);
    }
  } catch {
    employment = null;
  }

  let favoriteCard = null;
  try {
    if (cardService?.getFavorite) {
      favoriteCard = cardService.getFavorite(targetJid, scopeKey);
    }
  } catch {
    favoriteCard = null;
  }

  // Ficha policial (Wanted / Heat / imunidade) — mesmo scope do grupo
  let police = null;
  try {
    const now = Date.now();
    const heat =
      typeof marketService?.getAssaultHeat === 'function'
        ? marketService.getAssaultHeat(targetJid, scopeKey, now)
        : 0;
    const wantedPoints =
      typeof marketService?.getWantedPoints === 'function'
        ? marketService.getWantedPoints(targetJid, scopeKey, now)
        : 0;
    const wantedLevel =
      typeof marketService?.getWantedLevel === 'function'
        ? marketService.getWantedLevel(targetJid, scopeKey, now)
        : 0;
    let suspicion = 0;
    let immune = false;
    let immunityUsesLeft = 0;
    let immunityExpiresAt = 0;
    if (typeof marketService?.evaluatePolice === 'function') {
      const ev = marketService.evaluatePolice({
        userJid: targetJid,
        scopeKey,
        heat,
        now,
      });
      suspicion = Number(ev?.suspicion) || 0;
      immune = Boolean(ev?.immune);
      immunityUsesLeft = Number(ev?.immunity?.remainingUses) || 0;
      immunityExpiresAt = Number(ev?.immunity?.expiresAt) || 0;
    } else if (typeof marketService?.getPoliceImmunity === 'function') {
      const imm = marketService.getPoliceImmunity(targetJid, scopeKey, now);
      immune = Boolean(imm?.active);
      immunityUsesLeft = Number(imm?.remainingUses) || 0;
      immunityExpiresAt = Number(imm?.expiresAt) || 0;
    }
    police = {
      heat,
      wantedPoints,
      wantedLevel,
      suspicion,
      immune,
      immunityUsesLeft,
      immunityExpiresAt,
    };
  } catch {
    police = null;
  }

  const newlyUnlocked = [];
  if (
    isSelf &&
    achievementService &&
    (typeof achievementService.enabled !== 'function' || achievementService.enabled(funConfig))
  ) {
    try {
      const msgCount = Number(stats.messageCount) || 0;
      if (msgCount >= 1000) {
        newlyUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'message_milestone',
            { messageCount: msgCount },
            funConfig
          ) || [])
        );
      }
      const myLevel = Number(stats.level) || 1;
      if (profile.rank === 1 && (Number(profile.total) || 0) >= 5 && myLevel >= 5) {
        newlyUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'rank_check',
            {
              kind: 'xp',
              rank: profile.rank,
              level: myLevel,
              totalUsers: profile.total,
            },
            funConfig
          ) || [])
        );
      }
      const coinsTotal = Number(profile.coinsTotal ?? profile.total) || 0;
      const myCoins = Number(stats.coins) || 0;
      if (profile.coinsRank === 1 && coinsTotal >= 5 && myCoins >= 1000) {
        newlyUnlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'rank_check',
            {
              kind: 'coins',
              rank: profile.coinsRank,
              coins: myCoins,
              totalUsers: coinsTotal,
            },
            funConfig
          ) || [])
        );
      }
    } catch {
      // conquistas nunca derrubam o /perfil
    }
  }

  let achievementSummary = null;
  try {
    if (
      achievementService &&
      (typeof achievementService.enabled !== 'function' || achievementService.enabled(funConfig)) &&
      typeof achievementService.getUserSummary === 'function'
    ) {
      const rawSum = achievementService.getUserSummary(scopeKey, targetJid);
      if (rawSum) {
        achievementSummary = {
          ...rawSum,
          totalCatalog: rawSum.totalCatalog ?? rawSum.totalCount ?? 75,
          totalPoints: rawSum.totalPoints ?? rawSum.points ?? 0,
        };
      }
    }
  } catch {
    achievementSummary = null;
  }

  const plainName = displayNameOnly(getContactDisplayName, targetJid);
  const profileOpts = {
    displayName: name,
    plainDisplayName: plainName,
    userJid: targetJid,
    stats,
    rank: profile.rank,
    total: profile.total,
    coinsRank: profile.coinsRank,
    coinsTotal: profile.coinsTotal,
    messagesRank: profile.messagesRank,
    messagesTotal: profile.messagesTotal,
    partnerName,
    activeBuffs,
    isSelf,
    viewerName,
    casino,
    factionLabel,
    employment,
    customProfile,
    favoriteCard,
    police,
    achievementSummary,
  };

  if (funConfig.rankCardImage !== false && typeof replyImage === 'function') {
    try {
      const png = renderProfileCardPng({
        displayName: plainName,
        userJid: targetJid,
        stats,
        rank: profile.rank,
        total: profile.total,
        coinsRank: profile.coinsRank,
        messagesRank: profile.messagesRank,
        partnerName: partnerNamePlain || '',
        factionLabel: factionLabel
          ? String(factionLabel)
              .replace(/^[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\s]+/u, '')
              .trim() || factionLabel
          : '',
        casino,
        employment,
        isSelf,
        customProfile,
        favoriteCard,
        police,
        achievementSummary,
      });
      await replyImage(png, isSelf ? '📊 Seu perfil' : '📊 Perfil');
      // Foto trunca bio/extras — manda identidade completa em texto
      // + ficha policial (Wanted/Heat) que não cabe no card sozinho
      const identityMsg = formatProfileIdentityMessage({
        customProfile,
        isSelf,
        displayName: name,
        userJid: targetJid,
        partnerName,
        factionLabel,
        favoriteCard,
      });
      const policeLines = formatPoliceProfileLines(police);
      const showPolice =
        policeLines.length > 0 &&
        (isSelf ||
          (Number(police?.wantedLevel) || 0) > 0 ||
          (Number(police?.heat) || 0) > 0 ||
          Boolean(police?.immune));
      const policeBlock = showPolice
        ? ['', '*Polícia / ficha*', ...policeLines].join('\n')
        : '';
      await reply([identityMsg, policeBlock].filter(Boolean).join('\n'));
      // Carta favorita em imagem dedicada (Skia + arte original)
      if (favoriteCard) {
        try {
          const imagePath = cardService?.resolveCardImagePath?.(favoriteCard) || '';
          if (imagePath) {
            const cardPng = await renderCollectibleCardPng({
              imagePath,
              displayName: favoriteCard.displayName || favoriteCard.cardName,
              tier: favoriteCard.tier,
              favorite: true,
            });
            if (cardPng) {
              await replyImage(
                cardPng,
                `⭐ Favorita · ${favoriteCard.displayName || favoriteCard.cardName} · ${tierLabel(favoriteCard.tier)}`
              );
            }
          }
        } catch {
          /* ignore card render fail */
        }
      }
      if (newlyUnlocked.length) {
        await announceAchievements({
          achievementService,
          unlocked: newlyUnlocked,
          userJid,
          getContactDisplayName,
          reply,
          funConfig,
        });
      }
      return { handled: true, targetJid, isSelf, image: true };
    } catch {
      // fallback texto
    }
  }

  await reply(formatXpProfile(profileOpts));
  if (newlyUnlocked.length) {
    await announceAchievements({
      achievementService,
      unlocked: newlyUnlocked,
      userJid,
      getContactDisplayName,
      reply,
      funConfig,
    });
  }
  return { handled: true, targetJid, isSelf };
}
