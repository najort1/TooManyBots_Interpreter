/**
 * Conquistas — motor declarativo, contadores, pioneirismo, ranking e formatação.
 * Prestígio puro: 0 coins / 0 XP.
 */

import {
  ACHIEVEMENTS,
  ACHIEVEMENT_RARITIES,
  ACHIEVEMENT_CATEGORIES,
} from '../achievements/catalog.js';

const CLT_JOB_IDS = Object.freeze(['estagiario', 'bombeiro', 'hacker']);
const RARITY_ORDER = Object.freeze(
  Object.values(ACHIEVEMENT_RARITIES)
    .sort((a, b) => a.order - b.order)
    .map((r) => r.key)
);
const CATEGORY_LIST = Object.freeze(Object.values(ACHIEVEMENT_CATEGORIES));
const ALL_ACHIEVEMENTS = Object.freeze(Object.values(ACHIEVEMENTS));
const MAX_CATALOG_POINTS = ALL_ACHIEVEMENTS.reduce((sum, def) => sum + (def.points || 0), 0);

function normalizeText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function formatDateBr(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  try {
    return new Intl.DateTimeFormat('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(new Date(n));
  } catch {
    return new Date(n).toISOString().slice(0, 10);
  }
}

function formatProgressBar(current, target, width = 8) {
  const t = Math.max(1, Number(target) || 1);
  const c = Math.max(0, Math.min(t, Math.floor(Number(current) || 0)));
  const filled = Math.round((c / t) * width);
  return `${'▓'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))} ${c}/${t}`;
}

export function createAchievementService({
  achievementRepository,
  repository = null,
} = {}) {
  function enabled(funConfig = {}) {
    return funConfig?.achievementsEnabled !== false;
  }

  function catalog() {
    return ALL_ACHIEVEMENTS;
  }

  function getDef(id) {
    return ACHIEVEMENTS[String(id || '')] || null;
  }

  function resolveCategory(raw) {
    const q = normalizeText(raw);
    if (!q) return null;

    for (const cat of CATEGORY_LIST) {
      if (normalizeText(cat.key) === q || normalizeText(cat.label) === q) {
        return cat;
      }
      if (Array.isArray(cat.aliases) && cat.aliases.some((a) => normalizeText(a) === q)) {
        return cat;
      }
    }

    for (const cat of CATEGORY_LIST) {
      if (
        normalizeText(cat.key).startsWith(q) ||
        normalizeText(cat.label).startsWith(q) ||
        (Array.isArray(cat.aliases) && cat.aliases.some((a) => normalizeText(a).startsWith(q)))
      ) {
        return cat;
      }
    }

    return null;
  }

  function findDefByQuery(query) {
    const q = normalizeText(query);
    if (!q) return null;

    for (const def of ALL_ACHIEVEMENTS) {
      if (normalizeText(def.id) === q || normalizeText(def.name) === q) {
        return def;
      }
    }
    for (const def of ALL_ACHIEVEMENTS) {
      if (normalizeText(def.name).includes(q) || normalizeText(def.id).includes(q)) {
        return def;
      }
    }
    return null;
  }

  function listUser(scopeKey, userJid) {
    const unlocked = achievementRepository.listUnlocked(scopeKey, userJid);
    return unlocked
      .map((u) => {
        const def = getDef(u.achievementId);
        if (!def) return null;
        return {
          ...def,
          unlockedAt: u.unlockedAt,
          unlockOrder: Number(u.unlockOrder) || 0,
          isPioneer: Boolean(u.isPioneer),
        };
      })
      .filter(Boolean);
  }

  function tryUnlock(userJid, scopeKey, achievementId, now = Date.now()) {
    const def = getDef(achievementId);
    if (!def) return null;
    const r = achievementRepository.unlock({
      userJid,
      scopeKey,
      achievementId,
      pioneerEligible: Boolean(def.pioneerEligible),
      now,
    });
    if (!r?.ok) return null;
    return {
      ...def,
      unlockedAt: r.unlockedAt,
      unlockOrder: Number(r.unlockOrder) || 1,
      isPioneer: Boolean(r.isPioneer),
    };
  }

  const EVENT_HANDLERS = {
    coins({ userJid, scopeKey, ctx, push }) {
      const coins =
        ctx.coins != null
          ? Number(ctx.coins)
          : Number(repository?.getUserStats?.(userJid, scopeKey)?.coins) || 0;
      if (coins >= 2000) push('coins_2k');
      if (coins >= 50000) push('coins_50k');
    },

    stock_buy({ ctx, push }) {
      const qty = ctx.qty != null ? Number(ctx.qty) : ctx.quantity != null ? Number(ctx.quantity) : 1;
      if (qty >= 1) push('first_share');
    },

    stock_sell({ ctx, push }) {
      const realized = Number(ctx.realized ?? ctx.profit);
      if (!Number.isFinite(realized)) return;
      if (realized >= 500) push('stock_profit_500');
      if (realized <= -200) push('stock_panic_sell');
    },

    property_buy({ push }) {
      push('first_property');
    },

    property_collect({ userJid, scopeKey, ctx, now, push }) {
      const add = Math.max(0, Math.floor(Number(ctx.amount) || 0));
      if (add > 0) {
        const total = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'collect_total',
          delta: add,
          now,
        });
        if (total >= 500) push('collect_500');
      }
    },

    daily_claim({ userJid, scopeKey, ctx, now, push }) {
      const streak = Math.max(0, Math.floor(Number(ctx.streak) || 0));
      if (streak > 0) {
        const maxStreak = achievementRepository.setMaxProgress({
          userJid,
          scopeKey,
          counterKey: 'daily_streak_max',
          value: streak,
          now,
        });
        if (maxStreak >= 7) push('daily_streak_7');
        if (maxStreak >= 30) push('daily_streak_30');
      }
      if (ctx.xpBlocked === true) {
        push('wanted_5_and_dead');
      }
    },

    daily_while_dead({ ctx, push }) {
      if (ctx.xpBlocked === true) {
        push('wanted_5_and_dead');
      }
    },

    shop_buy({ ctx, push }) {
      if (String(ctx.itemId || '') === 'iate_dourado') {
        push('yacht_owner');
      }
    },

    job_passed({ userJid, scopeKey, ctx, now, push }) {
      if (ctx.passed !== true) return;
      const jobId = String(ctx.jobId || '').trim().toLowerCase();
      if (CLT_JOB_IDS.includes(jobId)) {
        achievementRepository.setProgress({
          userJid,
          scopeKey,
          counterKey: `job_passed:${jobId}`,
          value: 1,
          now,
        });
        let count = 0;
        for (const id of CLT_JOB_IDS) {
          if (achievementRepository.getProgress(scopeKey, userJid, `job_passed:${id}`) >= 1) {
            count += 1;
          }
        }
        achievementRepository.setProgress({
          userJid,
          scopeKey,
          counterKey: 'clt_jobs_passed_count',
          value: count,
          now,
        });
        if (count >= 3) push('clt_master');
      }
      if (jobId === 'hacker') {
        push('hacker_job_ace');
      }
    },

    freela_work({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'freela_count',
        delta: 1,
        now,
      });
      if (n >= 10) push('freela_10');
    },

    crash_loss({ userJid, scopeKey, ctx, now, push }) {
      const streak = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'crash_lose_streak',
        delta: 1,
        now,
      });
      if (streak >= 5) push('crash_unlucky_5');
      const crashPoint = Number(ctx.crashPoint ?? ctx.crashAt ?? 0);
      if (crashPoint > 0 && crashPoint <= 1.15) {
        push('crash_greed_101');
      }
    },

    crash_win({ userJid, scopeKey, ctx, now, push }) {
      achievementRepository.setProgress({
        userJid,
        scopeKey,
        counterKey: 'crash_lose_streak',
        value: 0,
        now,
      });
      const mult = Number(ctx.mult ?? ctx.currentMult ?? 0);
      if (mult >= 5) push('longshot_win');
      if (mult >= 10) push('crash_10x');
    },

    roulette_spin({ ctx, push }) {
      const ball = ctx.ball != null ? Number(ctx.ball) : NaN;
      if (ctx.win && ball === 0) push('roulette_zero');
      if (ctx.laPartage === true) push('roulette_lapartage');
    },

    slot_spin({ ctx, push }) {
      if (Number(ctx.mult) >= 20) push('slot_diamond_triple');
    },

    jackpot_hit({ ctx, push }) {
      if (Number(ctx.jackpotHit ?? ctx.amount ?? 0) > 0) {
        push('jackpot_winner');
      }
    },

    bj_finish({ userJid, scopeKey, ctx, now, push }) {
      if (ctx.natural === true && ctx.win === true) {
        push('bj_natural_21');
      }
      if (Number(ctx.playerTotal) > 21) {
        const n = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'bj_bust_count',
          delta: 1,
          now,
        });
        if (n >= 5) push('bj_bust_5');
      }
    },

    dice_duel_win({ userJid, scopeKey, ctx, now, push }) {
      const winnerJid = String(ctx.winnerJid || '');
      const loserJid = String(ctx.loserJid || '');
      if (winnerJid && loserJid && winnerJid !== loserJid) {
        const n = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'dice_duel_wins',
          delta: 1,
          now,
        });
        if (n >= 10) push('dice_duel_10');
      }
    },

    pvp_bet_win({ userJid, scopeKey, ctx, now, push }) {
      const winnerJid = String(ctx.winnerJid || '');
      const loserJid = String(ctx.loserJid || '');
      if (winnerJid && loserJid && winnerJid !== loserJid) {
        const n = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'pvp_bet_wins',
          delta: 1,
          now,
        });
        if (n >= 5) push('pvp_bet_5');
      }
    },

    tournament_win({ push }) {
      push('casino_tournament_champ');
    },

    assault_win({ userJid, scopeKey, ctx, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'assault_win',
        delta: 1,
        now,
      });
      if (n >= 15) push('assault_win_15');
      if (Number(ctx.wantedLevel) >= 5) push('public_enemy_5');
      if (ctx.isNuclear === true) push('nuclear_launch');
      if (ctx.mode === 'bank') {
        const bankWins = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'heist_bank_wins',
          delta: 1,
          now,
        });
        if (bankWins >= 5) push('heist_bank_5');
      }
      if (
        !ctx.isNpc &&
        Number(ctx.stolen) >= 20 &&
        ctx.targetIsTop1Coins === true &&
        Number(ctx.scopeUsersCount) >= 5
      ) {
        push('robin_hood_reverse');
      }
    },

    assault_fail({ userJid, scopeKey, ctx, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'assault_fail',
        delta: 1,
        now,
      });
      if (n >= 10) push('assault_fail_10');
      if (Number(ctx.wantedLevel) >= 5) push('public_enemy_5');
      if (ctx.waivedByLawyer === true) push('supreme_lawyer_save');
    },

    bounty_claimed({ ctx, push }) {
      if (ctx.claimed === true) push('bounty_hunter');
    },

    bounty_placed({ ctx, push }) {
      if (Number(ctx.rawAmount) >= 100) push('bounty_wanted_target');
    },

    purga_defend({ ctx, push }) {
      if (ctx.defended === true) push('purga_survivor');
    },

    purga_assault_win({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'purga_wins',
        delta: 1,
        now,
      });
      if (n >= 3) push('purga_sniper');
    },

    marry({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'marry_count',
        delta: 1,
        now,
      });
      if (n >= 3) push('marry_3');
    },

    divorce({ userJid, scopeKey, ctx, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'divorce_count',
        delta: 1,
        now,
      });
      if (n >= 3) push('divorce_3');
      if (Number(ctx.litigationBonus) > 0) push('divorce_litigation');
    },

    coins_pay({ userJid, scopeKey, ctx, now, push }) {
      const amount = Math.floor(Number(ctx.amount) || 0);
      if (amount >= 20 && !ctx.replayed) {
        const total = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'pay_total_coins',
          delta: amount,
          now,
        });
        if (total >= 1000) push('generous_pix');
      }
    },

    faction_create({ push }) {
      push('faction_founder');
    },

    faction_donate({ ctx, push }) {
      if (Number(ctx.amount) >= 200) push('faction_founder');
    },

    faction_bridge_ok({ ctx, push }) {
      if (ctx.ready === true && !ctx.debuff && Number(ctx.score) >= 0.6) {
        push('faction_bridge_healthy');
      }
    },

    bond_archetype({ ctx, push }) {
      if (ctx.archetypeKey === 'soulmates') push('bond_soulmates');
      if (ctx.archetypeKey === 'archnemesis') push('bond_archnemesis');
    },

    reaction_counter_slap({ ctx, push }) {
      if (ctx.isCounterSlap === true) push('counter_slap');
    },

    reaction_critical({ ctx, push }) {
      if (ctx.procType === 'critical_reaction') push('critical_hug_kiss');
    },

    trial_resolved({ ctx, push }) {
      if (ctx.status === 'convicted') push('trial_convictor');
      if (ctx.status === 'acquitted' && Number(ctx.penaltyCoins) > 0) {
        push('trial_bad_faith');
      }
    },

    cancel({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'cancel_count',
        delta: 1,
        now,
      });
      if (n >= 10) push('cancel_10');
    },

    russian_pull({ userJid, scopeKey, ctx, now, push }) {
      if (!ctx.died) {
        const n = achievementRepository.addProgress({
          userJid,
          scopeKey,
          counterKey: 'russian_survive',
          delta: 1,
          now,
        });
        if (n >= 5) push('russian_survivor_5');
      } else if (Number(ctx.pullsCount) === 1) {
        push('russian_first_bullet');
      }
    },

    oracle({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'oracle_count',
        delta: 1,
        now,
      });
      if (n >= 10) push('oracle_believer');
    },

    tarot({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'tarot_count',
        delta: 1,
        now,
      });
      if (n >= 5) push('tarot_mystic');
    },

    letter_sent({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'letters_sent',
        delta: 1,
        now,
      });
      if (n >= 3) push('news_columnist');
    },

    qmp_win({ ctx, push }) {
      if (Number(ctx.totalVotes) >= 3) push('qmp_winner');
    },

    challenge_win({ userJid, scopeKey, ctx, now, push }) {
      push('daily_challenge_first');
      let fastByTime = false;
      if (ctx.solveTimeMs != null && Number.isFinite(Number(ctx.solveTimeMs))) {
        const ms = Number(ctx.solveTimeMs);
        fastByTime = ms >= 0 && ms <= 30_000;
      } else if (ctx.solveTimeSec != null && Number.isFinite(Number(ctx.solveTimeSec))) {
        const sec = Number(ctx.solveTimeSec);
        fastByTime = sec >= 0 && sec <= 30;
      }
      if (fastByTime) push('daily_challenge_speed');
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'challenge_wins',
        delta: 1,
        now,
      });
      if (n >= 10) push('daily_challenge_10');
    },

    mission_complete({ userJid, scopeKey, now, push }) {
      const n = achievementRepository.addProgress({
        userJid,
        scopeKey,
        counterKey: 'mission_wins',
        delta: 1,
        now,
      });
      if (n >= 3) push('squad_mission_3');
    },

    game_event_win({ ctx, push }) {
      if (Number(ctx.playersCount) >= 2) push('jogododia_winner');
    },

    bingo_win({ ctx, push }) {
      if (ctx.full === true || Number(ctx.playersCount) >= 3) {
        push('bingo_full_card');
      }
    },

    card_open({ ctx, push }) {
      push('cards_first_pack');
      if (Number(ctx.tier) >= 5) push('cards_tier5');
    },

    card_trade({ ctx, push }) {
      push('cards_trade_first');
      if (Number(ctx.tier) >= 5) push('cards_tier5');
    },

    bazaar_trade({ ctx, push }) {
      const seller = String(ctx.sellerJid || '');
      const buyer = String(ctx.buyerJid || '');
      if (Number(ctx.price) >= 10 && seller && buyer && seller !== buyer) {
        push('bazaar_trader');
      }
      if (Number(ctx.tier) >= 5) push('cards_tier5');
    },

    studio_house_decorate({ push }) {
      push('house_decorator');
    },

    studio_car_tune({ ctx, push }) {
      if (Number(ctx.cost) > 0 && !ctx.replayed) push('car_tuner');
    },

    level_up({ userJid, scopeKey, ctx, now, push }) {
      const lvl = Math.max(0, Math.floor(Number(ctx.level) || 0));
      if (lvl <= 0) return;
      const maxLvl = achievementRepository.setMaxProgress({
        userJid,
        scopeKey,
        counterKey: 'level_max',
        value: lvl,
        now,
      });
      if (maxLvl >= 10) push('level_10');
      if (maxLvl >= 25) push('level_25');
    },

    message_milestone({ userJid, scopeKey, ctx, now, push }) {
      const msgCount = Math.max(0, Math.floor(Number(ctx.messageCount) || 0));
      if (msgCount <= 0) return;
      const maxMsgs = achievementRepository.setMaxProgress({
        userJid,
        scopeKey,
        counterKey: 'messages_max',
        value: msgCount,
        now,
      });
      if (maxMsgs >= 1000) push('msgs_1000');
    },

    rank_check({ ctx, push }) {
      if (
        ctx.kind === 'xp' &&
        Number(ctx.rank) === 1 &&
        Number(ctx.level) >= 5 &&
        Number(ctx.totalUsers) >= 5
      ) {
        push('top1_xp_king');
      }
      if (
        ctx.kind === 'coins' &&
        Number(ctx.rank) === 1 &&
        Number(ctx.coins) >= 1000 &&
        Number(ctx.totalUsers) >= 5
      ) {
        push('top1_coins_tycoon');
      }
    },
  };

  /**
   * Avalia evento e desbloqueia conquistas aplicáveis.
   * @param {string} userJid
   * @param {string} scopeKey
   * @param {string} event
   * @param {object} [ctx]
   * @param {object} [funConfig]
   * @param {number} [now]
   * @returns {Array<object>} defs desbloqueadas nesta chamada (com unlockOrder e isPioneer)
   */
  function check(userJid, scopeKey, event, ctx = {}, funConfig = {}, now = Date.now()) {
    if (!enabled(funConfig) || !userJid || !scopeKey) return [];
    const unlocked = [];
    const push = (id) => {
      const def = tryUnlock(userJid, scopeKey, id, now);
      if (def) unlocked.push(def);
    };

    const ev = String(event || '').trim();
    const handler = EVENT_HANDLERS[ev];
    if (handler) {
      handler({ userJid, scopeKey, ctx: ctx || {}, funConfig, now, push });
    }

    if (ev !== 'coins' && ctx?.recheckCoins) {
      unlocked.push(...check(userJid, scopeKey, 'coins', ctx, funConfig, now));
    }

    // Meta-conquista de pioneirismo: protegida contra recursão infinita
    if (
      unlocked.some((d) => d.isPioneer && d.id !== 'pioneer_triple') &&
      !achievementRepository.has(scopeKey, userJid, 'pioneer_triple')
    ) {
      const pioneerCount = achievementRepository.countUserPioneers(scopeKey, userJid);
      if (pioneerCount >= 3) {
        const pioneerDef = tryUnlock(userJid, scopeKey, 'pioneer_triple', now);
        if (pioneerDef) unlocked.push(pioneerDef);
      }
    }

    return unlocked;
  }

  function getUserSummary(scopeKey, userJid) {
    const unlocked = listUser(scopeKey, userJid);
    const unlockedById = new Map(unlocked.map((u) => [u.id, u]));

    let points = 0;
    let pioneerCount = 0;
    let secretUnlockedCount = 0;
    let secretTotalCount = 0;

    const byRarity = {};
    for (const rKey of RARITY_ORDER) {
      byRarity[rKey] = { ...ACHIEVEMENT_RARITIES[rKey], unlocked: 0, total: 0 };
    }

    const byCategory = {};
    for (const cat of CATEGORY_LIST) {
      byCategory[cat.key] = { ...cat, unlocked: 0, total: 0, points: 0 };
    }

    for (const def of ALL_ACHIEVEMENTS) {
      if (def.secret) secretTotalCount += 1;
      if (byRarity[def.rarity]) byRarity[def.rarity].total += 1;
      if (byCategory[def.category]) byCategory[def.category].total += 1;

      const u = unlockedById.get(def.id);
      if (u) {
        points += def.points || 0;
        if (u.isPioneer) pioneerCount += 1;
        if (def.secret) secretUnlockedCount += 1;
        if (byRarity[def.rarity]) byRarity[def.rarity].unlocked += 1;
        if (byCategory[def.category]) {
          byCategory[def.category].unlocked += 1;
          byCategory[def.category].points += def.points || 0;
        }
      }
    }

    const unlockedCount = unlocked.length;
    const totalCount = ALL_ACHIEVEMENTS.length;
    const completionPct = totalCount > 0 ? Math.round((unlockedCount / totalCount) * 100) : 0;

    return {
      userJid,
      scopeKey,
      unlocked,
      unlockedCount,
      totalCount,
      completionPct,
      points,
      maxPoints: MAX_CATALOG_POINTS,
      pioneerCount,
      secretUnlockedCount,
      secretTotalCount,
      byRarity,
      byCategory,
    };
  }

  function getLeaderboard(scopeKey, limit = 10) {
    const rows = achievementRepository.listScopeRows(scopeKey);
    const map = new Map();

    for (const row of rows) {
      const def = getDef(row.achievementId);
      if (!def || !row.userJid) continue;
      let acc = map.get(row.userJid);
      if (!acc) {
        acc = {
          userJid: row.userJid,
          points: 0,
          unlockedCount: 0,
          pioneerCount: 0,
          legendaryCount: 0,
          epicCount: 0,
          lastUnlockedAt: 0,
        };
        map.set(row.userJid, acc);
      }
      acc.points += def.points || 0;
      acc.unlockedCount += 1;
      if (row.isPioneer) acc.pioneerCount += 1;
      if (def.rarity === 'lendario') acc.legendaryCount += 1;
      if (def.rarity === 'epico') acc.epicCount += 1;
      if (row.unlockedAt > acc.lastUnlockedAt) acc.lastUnlockedAt = row.unlockedAt;
    }

    const sorted = Array.from(map.values()).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      if (b.pioneerCount !== a.pioneerCount) return b.pioneerCount - a.pioneerCount;
      if (b.legendaryCount !== a.legendaryCount) return b.legendaryCount - a.legendaryCount;
      if (b.unlockedCount !== a.unlockedCount) return b.unlockedCount - a.unlockedCount;
      return a.lastUnlockedAt - b.lastUnlockedAt;
    });

    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    return sorted.slice(0, lim).map((entry, idx) => ({
      rank: idx + 1,
      ...entry,
    }));
  }

  function formatSummary(scopeKey, userJid, { displayName = '', isSelf = true, viewerJid = null } = {}) {
    const s = getUserSummary(scopeKey, userJid);
    const header = displayName ? `🏆 *Conquistas — ${displayName}*` : '🏆 *Conquistas*';
    const pioneerBit = s.pioneerCount > 0 ? ` · 👑 *${s.pioneerCount}* pioneiro` : '';
    const rarityLine = RARITY_ORDER.map((k) => {
      const r = s.byRarity[k];
      return `${r.emoji} ${r.unlocked}/${r.total}`;
    }).join(' · ');

    const lines = [
      header,
      `📊 *${s.unlockedCount}/${s.totalCount}* (${s.completionPct}%) · ⭐ *${s.points}* pts${pioneerBit}`,
      rarityLine,
      '',
      '*Categorias:*',
    ];

    for (const cat of CATEGORY_LIST) {
      const c = s.byCategory[cat.key];
      lines.push(`${cat.icon} *${cat.label}:* ${c.unlocked}/${c.total}`);
    }

    lines.push(`🕵️ *Secretas:* ${s.secretUnlockedCount}/${s.secretTotalCount}`);

    const viewerUnlockedIds =
      !isSelf && viewerJid && viewerJid !== userJid
        ? achievementRepository.listUnlockedIds(scopeKey, viewerJid)
        : null;

    if (s.unlocked.length) {
      const recent = [...s.unlocked].sort((a, b) => b.unlockedAt - a.unlockedAt).slice(0, 3);
      lines.push('', '*Últimas desbloqueadas:*');
      for (const g of recent) {
        if (viewerUnlockedIds && g.secret && !viewerUnlockedIds.has(g.id)) {
          const pioneerTag = g.isPioneer ? ' · 👑' : '';
          lines.push(`🔒 *???* (Secreta · +${g.points} pts${pioneerTag})`);
        } else {
          const r = ACHIEVEMENT_RARITIES[g.rarity] || ACHIEVEMENT_RARITIES.comum;
          lines.push(`${r.emoji} ${g.icon} *${g.name}*${g.isPioneer ? ' 👑' : ''}`);
        }
      }
    } else {
      lines.push(
        '',
        isSelf
          ? '_Nenhuma ainda. Mexe no bot que aparece!_'
          : '_Nenhuma conquista desbloqueada ainda._'
      );
    }

    lines.push(
      '',
      '_Comandos:_ /conquistas <categoria> · faltam · secretas · info <nome> · rank'
    );
    return lines.join('\n');
  }

  function formatList(scopeKey, userJid) {
    return formatSummary(scopeKey, userJid);
  }

  function formatCategory(scopeKey, userJid, categoryKey) {
    const cat = resolveCategory(categoryKey);
    if (!cat) {
      const valid = CATEGORY_LIST.map((c) => `${c.icon} \`${c.key}\``).join(' · ');
      return `❌ Categoria desconhecida.\nCategorias válidas: ${valid}`;
    }

    const unlockedMap = new Map(listUser(scopeKey, userJid).map((u) => [u.id, u]));
    const progress = achievementRepository.listAllProgress(scopeKey, userJid);
    const defs = ALL_ACHIEVEMENTS.filter((d) => d.category === cat.key);
    const doneCount = defs.filter((d) => unlockedMap.has(d.id)).length;

    const lines = [`${cat.icon} *Conquistas: ${cat.label}* (${doneCount}/${defs.length})`, ''];
    for (const def of defs) {
      const r = ACHIEVEMENT_RARITIES[def.rarity] || ACHIEVEMENT_RARITIES.comum;
      const u = unlockedMap.get(def.id);
      if (u) {
        const pioneer = u.isPioneer ? ' 👑' : '';
        lines.push(
          `✅ ${r.emoji} ${def.icon} *${def.name}* (+${def.points} pts)${pioneer}\n   _${def.description}_`
        );
      } else if (def.secret) {
        lines.push(
          `🔒 ${r.emoji} 🕵️ *Conquista Secreta* (${def.points} pts)\n   _${def.hint || 'Continue explorando o grupo...'}_`
        );
      } else {
        const cur = def.counterKey ? Number(progress[def.counterKey]) || 0 : 0;
        const bar =
          def.counterKey && def.target
            ? `\n   ${formatProgressBar(cur, def.target)}`
            : '';
        lines.push(
          `⬜ ${r.emoji} ${def.icon} *${def.name}* (${def.points} pts)\n   _${def.description}_${bar}`
        );
      }
    }

    return lines.join('\n');
  }

  function formatMissing(scopeKey, userJid, limit = 10) {
    const unlockedIds = achievementRepository.listUnlockedIds(scopeKey, userJid);
    const progress = achievementRepository.listAllProgress(scopeKey, userJid);
    const lim = Math.max(1, Math.min(30, Math.floor(Number(limit) || 10)));

    const missingPublic = [];
    let missingSecretCount = 0;

    for (const def of ALL_ACHIEVEMENTS) {
      if (unlockedIds.has(def.id)) continue;
      if (def.secret) {
        missingSecretCount += 1;
        continue;
      }
      const cur = def.counterKey ? Number(progress[def.counterKey]) || 0 : 0;
      const ratio = def.counterKey && def.target ? Math.min(1, cur / def.target) : 0;
      const rarityOrder = ACHIEVEMENT_RARITIES[def.rarity]?.order || 99;
      missingPublic.push({ def, cur, ratio, rarityOrder });
    }

    if (!missingPublic.length && missingSecretCount === 0) {
      return '🏆 *Platinou!* Você já desbloqueou todas as conquistas do bot!';
    }

    missingPublic.sort((a, b) => {
      if (b.ratio !== a.ratio) return b.ratio - a.ratio;
      if (a.rarityOrder !== b.rarityOrder) return a.rarityOrder - b.rarityOrder;
      return a.def.name.localeCompare(b.def.name, 'pt-BR');
    });

    const lines = [
      `🎯 *Próximas Conquistas* (faltam ${missingPublic.length + missingSecretCount})`,
      '',
    ];

    for (const item of missingPublic.slice(0, lim)) {
      const { def, cur } = item;
      const r = ACHIEVEMENT_RARITIES[def.rarity] || ACHIEVEMENT_RARITIES.comum;
      const bar =
        def.counterKey && def.target ? ` · ${formatProgressBar(cur, def.target)}` : '';
      lines.push(`${r.emoji} ${def.icon} *${def.name}* (${def.points} pts)${bar}\n   _${def.description}_`);
    }

    if (missingSecretCount > 0) {
      lines.push('', `🕵️ _+ ${missingSecretCount} conquistas secretas ocultas (/conquistas secretas)_`);
    }

    return lines.join('\n');
  }

  function formatSecrets(scopeKey, userJid) {
    const unlockedMap = new Map(listUser(scopeKey, userJid).map((u) => [u.id, u]));
    const secrets = ALL_ACHIEVEMENTS.filter((d) => d.secret);
    const done = secrets.filter((d) => unlockedMap.has(d.id)).length;

    const lines = [`🕵️ *Conquistas Secretas* (${done}/${secrets.length})`, ''];
    for (const def of secrets) {
      const r = ACHIEVEMENT_RARITIES[def.rarity] || ACHIEVEMENT_RARITIES.comum;
      const u = unlockedMap.get(def.id);
      if (u) {
        lines.push(
          `✅ ${r.emoji} ${def.icon} *${def.name}* (${def.points} pts)${u.isPioneer ? ' 👑' : ''}\n   _${def.description}_`
        );
      } else {
        lines.push(
          `🔒 ${r.emoji} *???* (${r.label} · ${def.points} pts)\n   _Dica: ${def.hint || 'Segredo do grupo...'}_`
        );
      }
    }
    return lines.join('\n');
  }

  function formatDetail(scopeKey, userJid, query, { resolveName = null } = {}) {
    const def = findDefByQuery(query);
    if (!def) {
      return '❌ Conquista não encontrada. Use `/conquistas <categoria>` ou `/conquistas faltam` para ver os nomes.';
    }

    const unlockedMap = new Map(listUser(scopeKey, userJid).map((u) => [u.id, u]));
    const userUnlock = unlockedMap.get(def.id);
    if (def.secret && !userUnlock) {
      return '🔒 *Conquista Secreta ainda não desbloqueada.*\n_Use /conquistas secretas para ver as dicas._';
    }

    const r = ACHIEVEMENT_RARITIES[def.rarity] || ACHIEVEMENT_RARITIES.comum;
    const cat = ACHIEVEMENT_CATEGORIES[def.category];
    const scopeStats = achievementRepository.getScopeStats(scopeKey);
    const achStats = scopeStats.byAchievement.get(def.id) || { count: 0, pioneerJid: null };

    const lines = [
      `${def.icon} *${def.name}*`,
      `_${def.description}_`,
      '',
      `📂 Categoria: ${cat ? `${cat.icon} ${cat.label}` : def.category}`,
      `✨ Raridade: ${r.emoji} *${r.label}* (+${def.points} pts)`,
    ];

    if (userUnlock) {
      const dateStr = formatDateBr(userUnlock.unlockedAt);
      const orderStr = userUnlock.unlockOrder > 0 ? ` · #${userUnlock.unlockOrder} do grupo` : '';
      const pioneerStr = userUnlock.isPioneer ? ' · 👑 *Pioneiro*' : '';
      lines.push(`✅ Status: Desbloqueada${dateStr ? ` em ${dateStr}` : ''}${orderStr}${pioneerStr}`);
    } else if (def.counterKey && def.target) {
      const cur = achievementRepository.getProgress(scopeKey, userJid, def.counterKey);
      lines.push(`⬜ Status: Bloqueada (${formatProgressBar(cur, def.target)})`);
    } else {
      lines.push('⬜ Status: Bloqueada');
    }

    lines.push(`👥 No grupo: *${achStats.count}* pessoa(s) desbloquearam`);
    if (achStats.pioneerJid) {
      const pioneerLabel =
        typeof resolveName === 'function'
          ? resolveName(achStats.pioneerJid) || achStats.pioneerJid
          : achStats.pioneerJid;
      lines.push(`👑 Pioneiro: ${pioneerLabel}`);
    }

    return lines.join('\n');
  }

  function formatLeaderboardText(scopeKey, userJid, { limit = 10, resolveName = null } = {}) {
    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    const top = getLeaderboard(scopeKey, lim);
    if (!top.length) {
      return '🏆 *Ranking de Conquistas*\n\n_Ninguém desbloqueou conquistas neste grupo ainda._';
    }

    const medals = ['🥇', '🥈', '🥉'];
    const lines = ['🏆 *Ranking de Conquistas*', ''];
    for (const row of top) {
      const badge = medals[row.rank - 1] || `#${row.rank}`;
      const label =
        typeof resolveName === 'function'
          ? resolveName(row.userJid) || row.userJid
          : row.userJid;
      const pioneerBit = row.pioneerCount > 0 ? ` · 👑 ${row.pioneerCount}` : '';
      lines.push(
        `${badge} *${label}* — ⭐ *${row.points}* pts · 🏆 ${row.unlockedCount}/${ALL_ACHIEVEMENTS.length}${pioneerBit}`
      );
    }

    if (userJid && !top.some((r) => r.userJid === userJid)) {
      const full = getLeaderboard(scopeKey, 50);
      const mine = full.find((r) => r.userJid === userJid);
      if (mine) {
        const pioneerBit = mine.pioneerCount > 0 ? ` · 👑 ${mine.pioneerCount}` : '';
        lines.push(
          '',
          `📍 *Sua posição:* #${mine.rank} — ⭐ *${mine.points}* pts · 🏆 ${mine.unlockedCount}/${ALL_ACHIEVEMENTS.length}${pioneerBit}`
        );
      }
    }

    return lines.join('\n');
  }

  function formatAnnounce(defs, userLabel) {
    if (!defs?.length) return '';
    if (defs.length === 1) {
      const d = defs[0];
      const r = ACHIEVEMENT_RARITIES[d.rarity] || ACHIEVEMENT_RARITIES.comum;
      const lines = [];
      if (d.secret) {
        lines.push('🕵️ *CONQUISTA SECRETA DESCOBERTA!*');
      }
      lines.push(`🏆 *CONQUISTA* ${d.icon} *${d.name}* para ${userLabel}!`);
      lines.push(`${r.emoji} *${r.label}* (+${d.points} pts) · _${d.description}_`);
      if (d.isPioneer) {
        lines.push('👑 *PIONEIRO DO GRUPO!* (1º a desbloquear)');
      }
      return lines.join('\n');
    }

    const lines = [`🏆 *${defs.length} CONQUISTAS DESBLOQUEADAS* para ${userLabel}!`];
    let totalPts = 0;
    for (const d of defs) {
      const r = ACHIEVEMENT_RARITIES[d.rarity] || ACHIEVEMENT_RARITIES.comum;
      totalPts += d.points || 0;
      if (d.secret) {
        lines.push('🕵️ *CONQUISTA SECRETA DESCOBERTA!*');
      }
      lines.push(`${d.icon} *${d.name}* (${r.emoji} ${r.label} · +${d.points} pts)`);
      lines.push(`   _${d.description}_`);
      if (d.isPioneer) {
        lines.push('   👑 *PIONEIRO DO GRUPO!*');
      }
    }
    lines.push(`⭐ *+${totalPts} pts de conquista*`);
    return lines.join('\n');
  }

  return {
    enabled,
    catalog,
    getDef,
    findDefByQuery,
    resolveCategory,
    listUser,
    check,
    getUserSummary,
    getLeaderboard,
    formatSummary,
    formatList,
    formatCategory,
    formatMissing,
    formatSecrets,
    formatDetail,
    formatLeaderboardText,
    formatAnnounce,
  };
}
