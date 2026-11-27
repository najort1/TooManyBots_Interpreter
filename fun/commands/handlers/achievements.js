import { renderLeaderboardPng } from '../../formatters/rankCardImage.js';
import { resolveUserTarget, isCanonicalUserJid } from '../../utils/mentions.js';
import { nameOf, displayNameOnly } from '../../utils/userLabel.js';
import { FUN_COMMANDS } from '../../constants.js';
import { checkCommandAccess, COMMAND_DISABLED_MESSAGE } from '../catalog.js';

function normSub(s) {
  return String(s || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function isAchievementsEnabled(achievementService, funConfig = {}) {
  if (!achievementService) return false;
  if (typeof achievementService.enabled === 'function') {
    return achievementService.enabled(funConfig);
  }
  return funConfig?.achievementsEnabled !== false;
}

export async function handleRankAchievementsCommand({
  userJid,
  scopeKey,
  achievementService,
  funConfig = {},
  getContactDisplayName,
  reply,
  replyImage,
  effectiveRates,
}) {
  if (!isAchievementsEnabled(achievementService, funConfig)) {
    await reply('Conquistas desligadas.');
    return { handled: true };
  }

  const limit = effectiveRates?.rankLimit || funConfig.rankLimit || 10;
  const entries = achievementService.getLeaderboard(scopeKey, limit) || [];
  const totalCatalog = achievementService.catalog?.()?.length || 75;

  if (
    funConfig.rankCardImage !== false &&
    typeof replyImage === 'function' &&
    entries.length > 0
  ) {
    try {
      const full = entries.some((e) => e.userJid === userJid)
        ? entries
        : achievementService.getLeaderboard(scopeKey, 50) || [];
      const mine = full.find((e) => e.userJid === userJid) || null;
      const enriched = entries.map((e) => ({
        ...e,
        totalCatalog,
        displayName: displayNameOnly(getContactDisplayName, e.userJid),
      }));
      const yourExtra = mine
        ? `${mine.points} pts · ${mine.unlockedCount}/${totalCatalog}${mine.pioneerCount > 0 ? ` · 👑 ${mine.pioneerCount}` : ''}`
        : '';
      const png = renderLeaderboardPng({
        title: 'RANK CONQUISTAS',
        theme: 'achievements',
        entries: enriched,
        yourRank: mine?.rank ?? null,
        yourTotal: full.length || entries.length,
        yourExtra,
      });
      await replyImage(png, `🏆 Top ${limit} conquistas`);
      return { handled: true, image: true };
    } catch {
      // fallback texto
    }
  }

  const text = achievementService.formatLeaderboardText(scopeKey, userJid, {
    limit,
    resolveName: (jid) => nameOf(getContactDisplayName, jid),
  });
  await reply(text);
  return { handled: true };
}

export async function handleAchievementsCommand({
  userJid,
  scopeKey,
  args = [],
  mentionedJids = [],
  quotedParticipant = '',
  replyImage,
  getContactDisplayName,
  listContacts,
  sock,
  identityMap,
  achievementService,
  funConfig = {},
  reply,
  effectiveRates,
}) {
  if (!isAchievementsEnabled(achievementService, funConfig)) {
    await reply('Conquistas desligadas.');
    return { handled: true };
  }

  const contacts = typeof listContacts === 'function' ? listContacts() : [];
  const cleanArgs = Array.isArray(args) ? args.filter((a) => String(a || '').trim()) : [];
  const sub = normSub(cleanArgs[0]);

  if (!cleanArgs.length) {
    let targetJid = userJid;
    const hasMentionOrReply =
      (Array.isArray(mentionedJids) && mentionedJids.length > 0) ||
      Boolean(String(quotedParticipant || '').trim());

    if (hasMentionOrReply) {
      const resolved = await resolveUserTarget({
        args: [],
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
      }
    }

    const isSelf = targetJid === userJid;
    const displayName = displayNameOnly(getContactDisplayName, targetJid);
    await reply(
      achievementService.formatSummary(scopeKey, targetJid, {
        displayName,
        isSelf,
        viewerJid: userJid,
      })
    );
    return { handled: true, targetJid, isSelf };
  }

  if (sub === 'rank' || sub === 'ranking' || sub === 'top') {
    const disabledCommands = effectiveRates?.disabledCommands || funConfig?.disabledCommands || [];
    const access = checkCommandAccess({
      command: FUN_COMMANDS.RANK_ACHIEVEMENTS,
      disabledCommands,
    });
    if (access.disabled) {
      await reply(COMMAND_DISABLED_MESSAGE);
      return {
        handled: true,
        reason: access.reason || 'command-disabled',
        command: FUN_COMMANDS.RANK_ACHIEVEMENTS,
      };
    }
    return handleRankAchievementsCommand({
      userJid,
      scopeKey,
      achievementService,
      funConfig,
      getContactDisplayName,
      reply,
      replyImage,
      effectiveRates,
    });
  }

  if (
    sub === 'faltam' ||
    sub === 'falta' ||
    sub === 'progresso' ||
    sub === 'abertas' ||
    sub === 'proximas'
  ) {
    await reply(achievementService.formatMissing(scopeKey, userJid, 10));
    return { handled: true };
  }

  if (
    sub === 'secretas' ||
    sub === 'secreta' ||
    sub === 'segredos' ||
    sub === 'segredo' ||
    sub === 'ocultas' ||
    sub === 'oculta'
  ) {
    await reply(achievementService.formatSecrets(scopeKey, userJid));
    return { handled: true };
  }

  if (sub === 'info' || sub === 'detalhe' || sub === 'detalhes' || sub === 'ver') {
    const query = cleanArgs.slice(1).join(' ').trim();
    const p = funConfig.prefix || '/';
    if (!query) {
      await reply(
        `Use \`${p}conquistas info <nome ou id>\` para ver detalhes de uma conquista.\nEx.: \`${p}conquistas info bolso gordo\``
      );
      return { handled: true, reason: 'usage' };
    }
    await reply(
      achievementService.formatDetail(scopeKey, userJid, query, {
        resolveName: (jid) => nameOf(getContactDisplayName, jid),
      })
    );
    return { handled: true };
  }

  const fullQuery = cleanArgs.join(' ').trim();
  const cat =
    achievementService.resolveCategory?.(fullQuery) ||
    achievementService.resolveCategory?.(sub);
  if (cat) {
    await reply(achievementService.formatCategory(scopeKey, userJid, cat.key));
    return { handled: true, category: cat.key };
  }

  const looksLikeTarget =
    (Array.isArray(mentionedJids) && mentionedJids.length > 0) ||
    String(cleanArgs[0] || '').trim().startsWith('@');
  if (looksLikeTarget) {
    const resolved = await resolveUserTarget({
      args: cleanArgs,
      mentionedJids,
      quotedParticipant,
      excludeJid: '',
      identityMap,
      sock,
      groupJid: scopeKey,
      contacts,
    });
    if (resolved?.jid && isCanonicalUserJid(resolved.jid)) {
      const targetJid = resolved.jid;
      const isSelf = targetJid === userJid;
      const displayName = displayNameOnly(getContactDisplayName, targetJid);
      await reply(
        achievementService.formatSummary(scopeKey, targetJid, {
          displayName,
          isSelf,
          viewerJid: userJid,
        })
      );
      return { handled: true, targetJid, isSelf };
    }
  }

  const def = achievementService.findDefByQuery?.(fullQuery);
  if (def) {
    await reply(
      achievementService.formatDetail(scopeKey, userJid, def.id, {
        resolveName: (jid) => nameOf(getContactDisplayName, jid),
      })
    );
    return { handled: true, achievementId: def.id };
  }

  const p = funConfig.prefix || '/';
  await reply(
    [
      `Não encontrei conquista ou categoria para *${fullQuery}*.`,
      '',
      '*Como usar:*',
      `• \`${p}conquistas\` — seu resumo`,
      `• \`${p}conquistas @pessoa\` — vitrine de alguém`,
      `• \`${p}conquistas faltam\` — próximas por progresso`,
      `• \`${p}conquistas secretas\` — pistas e segredos`,
      `• \`${p}conquistas <categoria>\` — economia, cassino, crime, social, caos, jogos, colecao, prestigio`,
      `• \`${p}conquistas info <nome>\` — detalhes e pioneiro`,
      `• \`${p}conquistas rank\` ou \`${p}rankconquistas\` — placar do grupo`,
    ].join('\n')
  );
  return { handled: true, reason: 'usage' };
}
