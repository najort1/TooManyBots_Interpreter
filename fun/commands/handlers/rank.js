import { formatLeaderboard } from '../../formatters/rankCard.js';
import { renderLeaderboardPng } from '../../formatters/rankCardImage.js';
import { displayNameOnly } from '../../utils/userLabel.js';
import { checkAndAnnounce } from '../helpers/announceAchievements.js';

export async function handleRankCommand({
  userJid,
  scopeKey,
  rankService,
  achievementService = null,
  funConfig,
  getContactDisplayName,
  reply,
  replyImage,
  effectiveRates,
}) {
  const limit = effectiveRates?.rankLimit || funConfig.rankLimit || 10;
  const entries = rankService.getLeaderboard(scopeKey, limit);
  const position = rankService.getUserRankPosition(userJid, scopeKey);

  const enriched = entries.map((entry) => ({
    ...entry,
    displayName: displayNameOnly(getContactDisplayName, entry.userJid),
  }));

  const text = formatLeaderboard({
    entries: enriched,
    yourRank: position.rank,
    yourTotal: position.total,
    limit,
  });

  const maybeAnnounceRankAchievement = async () => {
    const level = Number(position?.stats?.level) || 1;
    if (
      achievementService &&
      position?.rank === 1 &&
      Number(position?.total) >= 5 &&
      level >= 5
    ) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'rank_check',
        ctx: {
          kind: 'xp',
          rank: position.rank,
          level,
          totalUsers: position.total,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
  };

  if (funConfig.rankCardImage !== false && typeof replyImage === 'function' && enriched.length > 0) {
    try {
      const png = renderLeaderboardPng({
        title: 'RANK XP',
        theme: 'xp',
        entries: enriched,
        yourRank: position.rank,
        yourTotal: position.total,
      });
      await replyImage(png, `🏆 Top ${limit} XP`);
      await maybeAnnounceRankAchievement();
      return { handled: true, image: true };
    } catch {
      // fallback texto
    }
  }

  await reply(text);
  await maybeAnnounceRankAchievement();
  return { handled: true };
}
