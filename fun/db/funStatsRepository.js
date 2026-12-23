import { getDb } from '../../db/context.js';
import { ensureFunSchema as applyFunSchema } from '../schema.js';
import { levelFromTotalXp } from '../services/levelCurve.js';
import { DAY_MS } from '../constants.js';
import { runIdempotent } from './transaction.js';

const ANALYTICS_SCHEMA = 'analytics';

export const LEDGER_FLOW_TYPES = Object.freeze({
  EMISSION: 'emission',
  SINK: 'sink',
  TRANSFER: 'transfer',
  ESCROW_LOCK: 'escrow_lock',
  ESCROW_PAYOUT: 'escrow_payout',
  ESCROW_REFUND: 'escrow_refund',
});

const VALID_LEDGER_FLOW_TYPES = new Set(Object.values(LEDGER_FLOW_TYPES));

/**
 * Reasons de custódia (torneio/bingo): o dinheiro sai da carteira para um pote
 * e volta como prêmio/reembolso. Usado para classificar linhas históricas
 * (`flow_type === ''`) gravadas antes do ledger semântico.
 */
const ESCROW_LOCK_REASONS = new Set([
  'bet-lock',
  'tournament-entry',
  'bingo-entry',
  'bounty-collateral',
]);
const ESCROW_PAYOUT_REASONS = new Set([
  'bet-win',
  'tournament-win',
  'bingo-win',
  'bounty-reward',
]);
const ESCROW_REFUND_REASONS = new Set([
  'bet-refund',
  'dice-tie',
  'tournament-refund',
  'bingo-refund',
  'bingo-leave-refund',
  'bounty-refund',
]);

/**
 * Reasons de receita da casa (ECON-AR-03): a custódia libera o valor retido e
 * ele sai da economia — sem carteira de destino, é sink puro.
 * Ficam ANTES do teste de `from === 'escrow'` para que linhas legadas
 * (`flow_type === ''`) não sejam lidas como payout de custódia.
 */
const HOUSE_CUT_REASONS = new Set(['bingo-house-cut']);
/** Reasons de prêmio pago acima do pote travado — moeda nova, não custódia. */
const POT_BONUS_REASONS = new Set(['bingo-happy-bonus']);

export function classifyLedgerRow({ from_jid, to_jid, amount, reason, flow_type } = {}) {
  const explicit = String(flow_type || '').trim();
  if (VALID_LEDGER_FLOW_TYPES.has(explicit)) {
    return explicit;
  }
  const from = String(from_jid || '').trim();
  const to = String(to_jid || '').trim();
  const r = String(reason || '').trim();
  if (HOUSE_CUT_REASONS.has(r)) {
    return LEDGER_FLOW_TYPES.SINK;
  }
  if (POT_BONUS_REASONS.has(r)) {
    return LEDGER_FLOW_TYPES.EMISSION;
  }
  if (to === 'escrow' || ESCROW_LOCK_REASONS.has(r)) {
    return LEDGER_FLOW_TYPES.ESCROW_LOCK;
  }
  if (from === 'escrow' && ESCROW_REFUND_REASONS.has(r)) {
    return LEDGER_FLOW_TYPES.ESCROW_REFUND;
  }
  if (ESCROW_REFUND_REASONS.has(r) && !(from && to)) {
    return LEDGER_FLOW_TYPES.ESCROW_REFUND;
  }
  if (from === 'escrow' || ESCROW_PAYOUT_REASONS.has(r)) {
    return LEDGER_FLOW_TYPES.ESCROW_PAYOUT;
  }
  if (from && to && from !== 'escrow' && to !== 'escrow') {
    return LEDGER_FLOW_TYPES.TRANSFER;
  }
  return Number(amount) >= 0 ? LEDGER_FLOW_TYPES.EMISSION : LEDGER_FLOW_TYPES.SINK;
}

export function walletDeltaForUser(row, userJid) {
  const u = String(userJid || '').trim();
  const from = String(row?.from_jid || '').trim();
  const to = String(row?.to_jid || '').trim();
  const amt = Number(row?.amount) || 0;
  if (from && from === u && to !== u) {
    return -Math.abs(amt);
  }
  if (to && to === u && from && from !== u) {
    return Math.abs(amt);
  }
  return amt;
}

let schemaReady = false;

function mapStatsRow(row) {
  if (!row) return null;
  return {
    userJid: String(row.user_jid || ''),
    scopeKey: String(row.scope_key || ''),
    xp: Number(row.xp) || 0,
    level: Number(row.level) || 1,
    messageCount: Number(row.message_count) || 0,
    xpAwardedCount: Number(row.xp_awarded_count) || 0,
    coins: Number(row.coins) || 0,
    lastXpAt: Number(row.last_xp_at) || 0,
    lastDailyAt: Number(row.last_daily_at) || 0,
    dailyStreak: Number(row.daily_streak) || 0,
    lastFlipAt: Number(row.last_flip_at) || 0,
    lastJobAt: Number(row.last_job_at) || 0,
    lastLuckyAt: Number(row.last_lucky_at) || 0,
    title: String(row.title || '').trim(),
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
  };
}

function defaultStats(userJid, scopeKey, now = Date.now()) {
  return {
    userJid: String(userJid || ''),
    scopeKey: String(scopeKey || ''),
    xp: 0,
    level: 1,
    messageCount: 0,
    xpAwardedCount: 0,
    coins: 0,
    lastXpAt: 0,
    lastDailyAt: 0,
    dailyStreak: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Cria o repositório de stats do módulo Fun.
 * Usa getDb() do core; schema auto-criado no init (decisão A).
 */
export function createFunStatsRepository({ getDatabase = getDb } = {}) {
  function ensureFunSchema() {
    if (schemaReady) return;
    const db = getDatabase();
    applyFunSchema(db);
    schemaReady = true;
  }

  /** @internal — apenas testes */
  function _resetSchemaFlag() {
    schemaReady = false;
  }

  function getUserStats(userJid, scopeKey) {
    ensureFunSchema();
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE user_jid = ? AND scope_key = ?`
      )
      .get(String(userJid || ''), String(scopeKey || ''));
    return mapStatsRow(row);
  }

  function ensureUserRow(userJid, scopeKey, now = Date.now()) {
    const existing = getUserStats(userJid, scopeKey);
    if (existing) return existing;

    const db = getDatabase();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const ts = Number(now) || Date.now();
    db.prepare(
      `INSERT OR IGNORE INTO ${ANALYTICS_SCHEMA}.fun_user_stats (
        user_jid, scope_key, xp, level, message_count, xp_awarded_count,
        coins, last_xp_at, last_daily_at, daily_streak, created_at, updated_at
      ) VALUES (?, ?, 0, 1, 0, 0, 0, 0, 0, 0, ?, ?)`
    ).run(u, s, ts, ts);

    return getUserStats(u, s) || defaultStats(u, s, ts);
  }

  /**
   * Award transacional de XP com cooldown.
   * @returns {{ applied: boolean, gained: number, xp: number, level: number, leveledUp: boolean, previousLevel: number, reason: string, messageCount: number, coins: number }}
   */
  function isXpEnabled(scopeKey) {
    ensureFunSchema();
    return getDatabase().prepare(
      `SELECT xp_enabled FROM ${ANALYTICS_SCHEMA}.fun_group_settings WHERE group_jid = ?`
    ).get(scopeKey)?.xp_enabled !== 0;
  }

  function awardXp({ userJid, scopeKey, amount, countOnly = false, now = Date.now(), cooldownMs = 60_000 }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const gain = Math.max(0, Math.floor(Number(amount) || 0));
    const ts = Number(now) || Date.now();
    const cooldown = Math.max(0, Math.floor(Number(cooldownMs) || 0));

    if (!u || !s) {
      return {
        applied: false,
        gained: 0,
        xp: 0,
        level: 1,
        leveledUp: false,
        previousLevel: 1,
        reason: 'invalid-identity',
        messageCount: 0,
        coins: 0,
      };
    }

    const xpDisabled = countOnly || !isXpEnabled(s);
    if (!countOnly && (xpDisabled || gain <= 0)) {
      const stats = ensureUserRow(u, s, ts);
      return {
        applied: false,
        gained: 0,
        xp: stats.xp,
        level: stats.level,
        leveledUp: false,
        previousLevel: stats.level,
        reason: xpDisabled ? 'xp-disabled' : 'zero-amount',
        messageCount: stats.messageCount,
        coins: stats.coins,
      };
    }

    const run = db.transaction(() => {
      const select = db.prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE user_jid = ? AND scope_key = ?`
      );
      let row = select.get(u, s);

      if (!row) {
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_user_stats (
            user_jid, scope_key, xp, level, message_count, xp_awarded_count,
            coins, last_xp_at, last_daily_at, daily_streak, created_at, updated_at
          ) VALUES (?, ?, 0, 1, 0, 0, 0, 0, 0, 0, ?, ?)`
        ).run(u, s, ts, ts);
        row = select.get(u, s);
      }

      const lastXpAt = Number(row.last_xp_at) || 0;
      if (xpDisabled || (cooldown > 0 && lastXpAt > 0 && ts - lastXpAt < cooldown)) {
        // conta mensagem mesmo no cooldown de XP (rank de atividade)
        const nextMsg = (Number(row.message_count) || 0) + 1;
        db.prepare(
          `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
           SET message_count = ?, updated_at = ?
           WHERE user_jid = ? AND scope_key = ?`
        ).run(nextMsg, ts, u, s);
        const stats = mapStatsRow(row);
        return {
          applied: false,
          gained: 0,
          xp: stats.xp,
          level: stats.level,
          leveledUp: false,
          previousLevel: stats.level,
          reason: xpDisabled ? 'xp-disabled' : 'cooldown',
          messageCount: nextMsg,
          coins: stats.coins,
        };
      }

      const previousLevel = Number(row.level) || 1;
      const nextXp = (Number(row.xp) || 0) + gain;
      const nextLevel = levelFromTotalXp(nextXp);
      const nextMessageCount = (Number(row.message_count) || 0) + 1;
      const nextAwarded = (Number(row.xp_awarded_count) || 0) + 1;

      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET xp = ?, level = ?, message_count = ?, xp_awarded_count = ?,
             last_xp_at = ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(nextXp, nextLevel, nextMessageCount, nextAwarded, ts, ts, u, s);

      return {
        applied: true,
        gained: gain,
        xp: nextXp,
        level: nextLevel,
        leveledUp: nextLevel > previousLevel,
        previousLevel,
        reason: 'ok',
        messageCount: nextMessageCount,
        coins: Number(row.coins) || 0,
      };
    });

    return run();
  }

  /**
   * Claim daily 1x/24h com streak.
   * @returns {{ claimed: boolean, reason: string, xpGained: number, coinsGained: number, xp: number, level: number, leveledUp: boolean, previousLevel: number, dailyStreak: number, nextClaimAt: number, coins: number }}
   */
  function claimDaily({
    userJid,
    scopeKey,
    now = Date.now(),
    rewardXp = 150,
    rewardCoins = 50,
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const ts = Number(now) || Date.now();
    const xpReward = isXpEnabled(s) ? Math.max(0, Math.floor(Number(rewardXp) || 0)) : 0;
    const coinsReward = Math.max(0, Math.floor(Number(rewardCoins) || 0));

    if (!u || !s) {
      return {
        claimed: false,
        reason: 'invalid-identity',
        xpGained: 0,
        coinsGained: 0,
        xp: 0,
        level: 1,
        leveledUp: false,
        previousLevel: 1,
        dailyStreak: 0,
        nextClaimAt: 0,
        coins: 0,
      };
    }

    const run = db.transaction(() => {
      const select = db.prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE user_jid = ? AND scope_key = ?`
      );
      let row = select.get(u, s);

      if (!row) {
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_user_stats (
            user_jid, scope_key, xp, level, message_count, xp_awarded_count,
            coins, last_xp_at, last_daily_at, daily_streak, created_at, updated_at
          ) VALUES (?, ?, 0, 1, 0, 0, 0, 0, 0, 0, ?, ?)`
        ).run(u, s, ts, ts);
        row = select.get(u, s);
      }

      const lastDailyAt = Number(row.last_daily_at) || 0;
      if (lastDailyAt > 0 && ts - lastDailyAt < DAY_MS) {
        const stats = mapStatsRow(row);
        return {
          claimed: false,
          reason: 'already-claimed',
          xpGained: 0,
          coinsGained: 0,
          xp: stats.xp,
          level: stats.level,
          leveledUp: false,
          previousLevel: stats.level,
          dailyStreak: stats.dailyStreak,
          nextClaimAt: lastDailyAt + DAY_MS,
          coins: stats.coins,
        };
      }

      const previousStreak = Number(row.daily_streak) || 0;
      let nextStreak = 1;
      if (lastDailyAt > 0 && ts - lastDailyAt < 2 * DAY_MS) {
        nextStreak = previousStreak + 1;
      }

      const previousLevel = Number(row.level) || 1;
      const nextXp = (Number(row.xp) || 0) + xpReward;
      const nextLevel = xpReward ? levelFromTotalXp(nextXp) : previousLevel;
      const nextCoins = (Number(row.coins) || 0) + coinsReward;

      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET xp = ?, level = ?, coins = ?, last_daily_at = ?,
             daily_streak = ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(nextXp, nextLevel, nextCoins, ts, nextStreak, ts, u, s);

      if (coinsReward > 0) {
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, NULL, ?, ?, 'daily', ?, ?)`
        ).run(s, u, coinsReward, LEDGER_FLOW_TYPES.EMISSION, ts);
      }

      return {
        claimed: true,
        reason: 'ok',
        xpGained: xpReward,
        coinsGained: coinsReward,
        xp: nextXp,
        level: nextLevel,
        leveledUp: nextLevel > previousLevel,
        previousLevel,
        dailyStreak: nextStreak,
        nextClaimAt: ts + DAY_MS,
        coins: nextCoins,
      };
    });

    return run();
  }

  function getLeaderboard(scopeKey, limit = 10) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '');
    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));

    const rows = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
         ORDER BY xp DESC, updated_at DESC
         LIMIT ?`
      )
      .all(s, lim);

    return rows.map((row, index) => ({
      rank: index + 1,
      ...mapStatsRow(row),
    }));
  }

  function getCoinsLeaderboard(scopeKey, limit = 10) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '');
    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));

    const rows = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
         ORDER BY coins DESC, updated_at DESC
         LIMIT ?`
      )
      .all(s, lim);

    return rows.map((row, index) => ({
      rank: index + 1,
      ...mapStatsRow(row),
    }));
  }

  /** Saldos do scope (regulador econômico / Gini). */
  function listScopeCoinBalances(scopeKey, limit = 500) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '');
    const lim = Math.max(1, Math.min(2000, Math.floor(Number(limit) || 500)));
    const rows = db
      .prepare(
        `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
         ORDER BY coins DESC
         LIMIT ?`
      )
      .all(s, lim);
    return rows.map((r) => Math.max(0, Number(r.coins) || 0));
  }

  function getUserCoinsRankPosition(userJid, scopeKey) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const stats = getUserStats(u, s);
    if (!stats) {
      const totalRow = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats WHERE scope_key = ?`
        )
        .get(s);
      return { rank: null, total: Number(totalRow?.total) || 0, stats: null };
    }
    const better = db
      .prepare(
        `SELECT COUNT(*) AS better FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
           AND (
             coins > ?
             OR (coins = ? AND updated_at > ?)
             OR (coins = ? AND updated_at = ? AND user_jid < ?)
           )`
      )
      .get(s, stats.coins, stats.coins, stats.updatedAt, stats.coins, stats.updatedAt, u);
    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats WHERE scope_key = ?`
      )
      .get(s);
    return {
      rank: (Number(better?.better) || 0) + 1,
      total: Number(totalRow?.total) || 0,
      stats,
    };
  }

  function getMessagesLeaderboard(scopeKey, limit = 10) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '');
    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));

    const rows = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ? AND message_count > 0
         ORDER BY message_count DESC, updated_at DESC
         LIMIT ?`
      )
      .all(s, lim);

    return rows.map((row, index) => ({
      rank: index + 1,
      ...mapStatsRow(row),
    }));
  }

  /**
   * Ranking de quem MENOS fala no scope, mais-inativo-primeiro.
   * Ordena por message_count ASC (inclui quem nunca falou, message_count = 0);
   * empate resolvido por last_xp_at ASC — quem não dá sinal de vida há mais tempo vem primeiro.
   * @returns {Array<{ rank: number } & ReturnType<mapStatsRow>>}
   */
  function getInactiveMembers(scopeKey, { limit = 10, excludeJids = [] } = {}) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '');
    const lim = Math.max(1, Math.min(50, Math.floor(Number(limit) || 10)));
    const cleanExclude = Array.isArray(excludeJids)
      ? Array.from(new Set(excludeJids.map((j) => String(j || '').trim()).filter(Boolean)))
      : [];

    let excludeClause = '';
    const params = [s];

    if (cleanExclude.length > 0) {
      const placeholders = cleanExclude.map(() => '?').join(', ');
      excludeClause = ` AND user_jid NOT IN (${placeholders})`;
      params.push(...cleanExclude);
    }

    params.push(lim);

    const rows = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
           AND user_jid NOT LIKE '5511999%@s.whatsapp.net'${excludeClause}
         ORDER BY message_count ASC, last_xp_at ASC
         LIMIT ?`
      )
      .all(...params);

    return rows.map((row, index) => ({
      rank: index + 1,
      ...mapStatsRow(row),
    }));
  }

  function getUserMessagesRankPosition(userJid, scopeKey) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const stats = getUserStats(u, s);
    if (!stats || !stats.messageCount) {
      const totalRow = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
           WHERE scope_key = ? AND message_count > 0`
        )
        .get(s);
      return { rank: null, total: Number(totalRow?.total) || 0, stats: stats || null };
    }
    const better = db
      .prepare(
        `SELECT COUNT(*) AS better FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
           AND message_count > 0
           AND (
             message_count > ?
             OR (message_count = ? AND updated_at > ?)
             OR (message_count = ? AND updated_at = ? AND user_jid < ?)
           )`
      )
      .get(
        s,
        stats.messageCount,
        stats.messageCount,
        stats.updatedAt,
        stats.messageCount,
        stats.updatedAt,
        u
      );
    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ? AND message_count > 0`
      )
      .get(s);
    return {
      rank: (Number(better?.better) || 0) + 1,
      total: Number(totalRow?.total) || 0,
      stats,
    };
  }

  /**
   * Ajuste de coins com cooldown de jogo (flip/job/lucky).
   * @param {'flip'|'job'|'lucky'} game
   */
  function applyGameCoinDelta({
    userJid,
    scopeKey,
    delta,
    game,
    cooldownMs = 0,
    now = Date.now(),
    reason = 'game',
    flowType = null,
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const value = Math.floor(Number(delta) || 0);
    const ts = Number(now) || Date.now();
    const cd = Math.max(0, Math.floor(Number(cooldownMs) || 0));
    const col =
      game === 'job' ? 'last_job_at' : game === 'lucky' ? 'last_lucky_at' : 'last_flip_at';

    if (!u || !s) return { ok: false, reason: 'invalid-identity' };

    const run = db.transaction(() => {
      ensureUserRow(u, s, ts);
      const row = db
        .prepare(
          `SELECT coins, last_flip_at, last_job_at, last_lucky_at
           FROM ${ANALYTICS_SCHEMA}.fun_user_stats
           WHERE user_jid = ? AND scope_key = ?`
        )
        .get(u, s);

      const lastAt =
        game === 'job'
          ? Number(row?.last_job_at) || 0
          : game === 'lucky'
            ? Number(row?.last_lucky_at) || 0
            : Number(row?.last_flip_at) || 0;

      if (cd > 0 && lastAt > 0 && ts - lastAt < cd) {
        return {
          ok: false,
          reason: 'cooldown',
          retryInMs: cd - (ts - lastAt),
          coins: Number(row?.coins) || 0,
        };
      }

      const coinsBefore = Number(row?.coins) || 0;
      if (value < 0 && coinsBefore < Math.abs(value)) {
        return {
          ok: false,
          reason: 'insufficient-funds',
          coins: coinsBefore,
        };
      }

      const coinsAfter = Math.max(0, coinsBefore + value);
      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET coins = ?, ${col} = ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(coinsAfter, ts, ts, u, s);

      const resolvedFlowType = VALID_LEDGER_FLOW_TYPES.has(flowType)
        ? flowType
        : value >= 0
          ? LEDGER_FLOW_TYPES.EMISSION
          : LEDGER_FLOW_TYPES.SINK;
      if (resolvedFlowType === LEDGER_FLOW_TYPES.ESCROW_LOCK) {
        // Custódia: a wallet sai do usuário para o pseudo-usuário 'escrow'
        // (espelha escrowBet) — mantém o delta por usuário e o volume coerentes.
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, ?, 'escrow', ?, ?, ?, ?)`
        ).run(s, u, Math.abs(value), String(reason || game || 'game'), resolvedFlowType, ts);
      } else {
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, NULL, ?, ?, ?, ?, ?)`
        ).run(s, u, value, String(reason || game || 'game'), resolvedFlowType, ts);
      }

      return {
        ok: true,
        reason: 'ok',
        coinsBefore,
        coinsAfter,
        delta: value,
      };
    });

    return run();
  }

  /**
   * Escrow: trava coins de 2 players para aposta (debita ambos).
   */
  function escrowBet({ scopeKey, aJid, bJid, amount, now = Date.now() }) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '').trim();
    const a = String(aJid || '').trim();
    const b = String(bJid || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    if (!s || !a || !b || value <= 0) return { ok: false, reason: 'invalid' };

    const run = db.transaction(() => {
      ensureUserRow(a, s, ts);
      ensureUserRow(b, s, ts);
      const select = db.prepare(
        `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats WHERE user_jid = ? AND scope_key = ?`
      );
      const aCoins = Number(select.get(a, s)?.coins) || 0;
      const bCoins = Number(select.get(b, s)?.coins) || 0;
      if (aCoins < value) return { ok: false, reason: 'a-insufficient', aCoins, bCoins };
      if (bCoins < value) return { ok: false, reason: 'b-insufficient', aCoins, bCoins };

      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats SET coins = coins - ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, ts, a, s);
      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats SET coins = coins - ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, ts, b, s);

      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
         (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
         VALUES (?, ?, 'escrow', ?, 'bet-lock', ?, ?)`
      ).run(s, a, value, LEDGER_FLOW_TYPES.ESCROW_LOCK, ts);
      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
         (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
         VALUES (?, ?, 'escrow', ?, 'bet-lock', ?, ?)`
      ).run(s, b, value, LEDGER_FLOW_TYPES.ESCROW_LOCK, ts);

      return {
        ok: true,
        pot: value * 2,
        aCoins: aCoins - value,
        bCoins: bCoins - value,
      };
    });
    return run();
  }

  function payoutBetWinner({
    scopeKey,
    winnerJid,
    pot,
    now = Date.now(),
    idempotencyKey = '',
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '').trim();
    const w = String(winnerJid || '').trim();
    const value = Math.floor(Number(pot) || 0);
    const ts = Number(now) || Date.now();
    if (!s || !w || value <= 0) return { ok: false };

    return runIdempotent(
      { sources: db, scopeKey: s, operation: 'payoutBetWinner', idempotencyKey, now: ts },
      () => {
        ensureUserRow(w, s, ts);
        db.prepare(
          `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
           SET coins = coins + ?, updated_at = ?
           WHERE user_jid = ? AND scope_key = ?`
        ).run(value, ts, w, s);
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, 'escrow', ?, ?, 'bet-win', ?, ?)`
        ).run(s, w, value, LEDGER_FLOW_TYPES.ESCROW_PAYOUT, ts);

        const coins =
          Number(
            db
              .prepare(
                `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats WHERE user_jid = ? AND scope_key = ?`
              )
              .get(w, s)?.coins
          ) || 0;
        return { ok: true, coins };
      }
    );
  }

  function setTitle({ userJid, scopeKey, title = '', now = Date.now() }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const ts = Number(now) || Date.now();
    const t = String(title || '').trim().slice(0, 32);
    if (!u || !s) return { ok: false };
    ensureUserRow(u, s, ts);
    db.prepare(
      `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
       SET title = ?, updated_at = ?
       WHERE user_jid = ? AND scope_key = ?`
    ).run(t, ts, u, s);
    return { ok: true, title: t };
  }

  function refundEscrow({
    scopeKey,
    aJid,
    bJid,
    amount,
    now = Date.now(),
    reason = 'bet-refund',
    idempotencyKey = '',
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const s = String(scopeKey || '').trim();
    const a = String(aJid || '').trim();
    const b = String(bJid || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    const r = String(reason || 'bet-refund');
    if (!s || !a || !b || value <= 0) return { ok: false };

    return runIdempotent(
      { sources: db, scopeKey: s, operation: 'refundEscrow', idempotencyKey, now: ts },
      () => {
        ensureUserRow(a, s, ts);
        ensureUserRow(b, s, ts);
        db.prepare(
          `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats SET coins = coins + ?, updated_at = ?
           WHERE user_jid = ? AND scope_key = ?`
        ).run(value, ts, a, s);
        db.prepare(
          `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats SET coins = coins + ?, updated_at = ?
           WHERE user_jid = ? AND scope_key = ?`
        ).run(value, ts, b, s);
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, 'escrow', ?, ?, ?, ?, ?)`
        ).run(s, a, value, r, LEDGER_FLOW_TYPES.ESCROW_REFUND, ts);
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, 'escrow', ?, ?, ?, ?, ?)`
        ).run(s, b, value, r, LEDGER_FLOW_TYPES.ESCROW_REFUND, ts);
        return { ok: true };
      }
    );
  }

  function getUserRankPosition(userJid, scopeKey) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '');
    const s = String(scopeKey || '');

    const stats = getUserStats(u, s);
    if (!stats) {
      const totalRow = db
        .prepare(
          `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
           WHERE scope_key = ?`
        )
        .get(s);
      return { rank: null, total: Number(totalRow?.total) || 0, stats: null };
    }

    const better = db
      .prepare(
        `SELECT COUNT(*) AS better FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?
           AND (
             xp > ?
             OR (xp = ? AND updated_at > ?)
             OR (xp = ? AND updated_at = ? AND user_jid < ?)
           )`
      )
      .get(s, stats.xp, stats.xp, stats.updatedAt, stats.xp, stats.updatedAt, u);

    const totalRow = db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?`
      )
      .get(s);

    return {
      rank: (Number(better?.better) || 0) + 1,
      total: Number(totalRow?.total) || 0,
      stats,
    };
  }

  /**
   * Transfere coins entre usuários no mesmo scope (transacional + ledger).
   */
  function transferCoins({
    fromJid,
    toJid,
    scopeKey,
    amount,
    idempotencyKey = '',
    now = Date.now(),
    reason = 'pay',
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const from = String(fromJid || '').trim();
    const to = String(toJid || '').trim();
    const s = String(scopeKey || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    const rawIdemKey = String(idempotencyKey || '').trim();

    if (!from || !to || !s) {
      return { ok: false, reason: 'invalid-identity' };
    }
    if (from === to) {
      return { ok: false, reason: 'self-transfer' };
    }
    if (value <= 0) {
      return { ok: false, reason: 'invalid-amount' };
    }

    const run = db.transaction(() => {
      if (rawIdemKey) {
        const existing = db
          .prepare(
            `SELECT from_jid, to_jid, amount, from_coins, to_coins
             FROM ${ANALYTICS_SCHEMA}.fun_transfer_idempotency
             WHERE scope_key = ? AND idempotency_key = ?`
          )
          .get(s, rawIdemKey);

        if (existing) {
          return {
            ok: true,
            replayed: true,
            reason: 'ok',
            amount: Number(existing.amount) || value,
            fromCoins: Number(existing.from_coins) || 0,
            toCoins: Number(existing.to_coins) || 0,
            fromJid: String(existing.from_jid || from),
            toJid: String(existing.to_jid || to),
          };
        }
      }

      ensureUserRow(from, s, ts);
      ensureUserRow(to, s, ts);

      const select = db.prepare(
        `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE user_jid = ? AND scope_key = ?`
      );
      const fromRow = select.get(from, s);
      const fromCoins = Number(fromRow?.coins) || 0;
      if (fromCoins < value) {
        return {
          ok: false,
          reason: 'insufficient-funds',
          fromCoins,
          toCoins: Number(select.get(to, s)?.coins) || 0,
        };
      }

      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET coins = coins - ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, ts, from, s);

      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET coins = coins + ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, ts, to, s);

      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
         (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(s, from, to, value, String(reason || 'pay'), LEDGER_FLOW_TYPES.TRANSFER, ts);

      const remainingFromCoins = fromCoins - value;
      const finalToCoins = Number(select.get(to, s)?.coins) || 0;

      if (rawIdemKey) {
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_transfer_idempotency
           (scope_key, idempotency_key, from_jid, to_jid, amount, from_coins, to_coins, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(s, rawIdemKey, from, to, value, remainingFromCoins, finalToCoins, ts);
      }

      return {
        ok: true,
        replayed: false,
        reason: 'ok',
        amount: value,
        fromCoins: remainingFromCoins,
        toCoins: finalToCoins,
      };
    });

    return run();
  }

  /**
   * Igual addCoins, mas permite saldo negativo (sem floor a 0).
   * Usado exclusivamente pelo evento "10 Minutos de Crime".
   * Aceita `counterpartyJid`/`skipLedger` com a mesma semântica de addCoins
   * (dívida da vítima é a perna de transferência que fecha o valor do atacante).
   */
  function addCoinsAllowNegative({
    userJid,
    scopeKey,
    amount,
    now = Date.now(),
    reason = 'system',
    flowType = null,
    counterpartyJid = null,
    skipLedger = false,
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const cp = String(counterpartyJid || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    if (!u || !s || value === 0) {
      return { ok: false, reason: 'invalid', coins: 0 };
    }

    const run = db.transaction(() => {
      ensureUserRow(u, s, ts);
      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET coins = coins + ?, updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, ts, u, s);

      if (!skipLedger) {
        const ledgerFrom = cp && value < 0 ? u : cp || null;
        const ledgerTo = cp ? (value < 0 ? cp : u) : u;
        const ledgerAmount = cp ? Math.abs(value) : value;
        const resolvedFlowType = VALID_LEDGER_FLOW_TYPES.has(flowType)
          ? flowType
          : cp
            ? LEDGER_FLOW_TYPES.TRANSFER
            : value >= 0
              ? LEDGER_FLOW_TYPES.EMISSION
              : LEDGER_FLOW_TYPES.SINK;
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(s, ledgerFrom, ledgerTo, ledgerAmount, String(reason || 'system'), resolvedFlowType, ts);
      }

      const row = db
        .prepare(
          `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats
           WHERE user_jid = ? AND scope_key = ?`
        )
        .get(u, s);
      return { ok: true, coins: row ? Number(row.coins) : 0 };
    });

    return run();
  }

  /**
   * Ajusta coins e grava a linha correspondente no fun_coin_ledger.
   *
   * @param {object} opts
   * @param {string|null} [opts.fromJid] — contraparte explícita de ORIGEM
   * @param {string|null} [opts.counterpartyJid] — par de uma transferência: o
   *   débito é gravado como `from=usuário → to=contraparte` e o crédito como
   *   `from=contraparte → to=usuário`, ambos flow_type `transfer` (sem
   *   contraparte, o par fica incompleto e a linha não pode ser transferência).
   * @param {boolean} [opts.skipLedger] — muta a wallet sem gravar linha (usado
   *   quando a linha de transferência já foi gravada pelo outro lado).
   */
  function addCoins({
    userJid,
    scopeKey,
    amount,
    now = Date.now(),
    reason = 'system',
    flowType = null,
    fromJid = null,
    counterpartyJid = null,
    skipLedger = false,
  }) {
    ensureFunSchema();
    const db = getDatabase();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    const f = String(fromJid || '').trim();
    const cp = String(counterpartyJid || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    if (!u || !s || value === 0) {
      return { ok: false, reason: 'invalid', coins: 0 };
    }

    const run = db.transaction(() => {
      ensureUserRow(u, s, ts);
      db.prepare(
        `UPDATE ${ANALYTICS_SCHEMA}.fun_user_stats
         SET coins = CASE WHEN coins + ? < 0 THEN 0 ELSE coins + ? END,
             updated_at = ?
         WHERE user_jid = ? AND scope_key = ?`
      ).run(value, value, ts, u, s);

      if (!skipLedger) {
        const ledgerFrom = cp && value < 0 ? u : cp || f || null;
        const ledgerTo = cp ? (value < 0 ? cp : u) : u;
        const ledgerAmount = cp ? Math.abs(value) : value;
        const resolvedFlowType = VALID_LEDGER_FLOW_TYPES.has(flowType)
          ? flowType
          : cp
            ? LEDGER_FLOW_TYPES.TRANSFER
            : value >= 0
              ? LEDGER_FLOW_TYPES.EMISSION
              : LEDGER_FLOW_TYPES.SINK;
        db.prepare(
          `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
           (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(s, ledgerFrom, ledgerTo, ledgerAmount, String(reason || 'system'), resolvedFlowType, ts);
      }

      const row = db
        .prepare(
          `SELECT coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats
           WHERE user_jid = ? AND scope_key = ?`
        )
        .get(u, s);
      return { ok: true, coins: Number(row?.coins) || 0 };
    });

    return run();
  }

  /**
   * Baixa contábil na custódia SEM mutar carteira (ECON-AR-03).
   *
   * Usado quando a moeda já saiu das carteiras no lock (custódia) e o valor
   * retido não volta para ninguém: a casa fica com ele. A linha registra as
   * duas pernas de uma vez — `from_jid = 'escrow'` com amount negativo, então
   * `summarizeLedgerByFlow` conta o volume como liberação de custódia E como
   * sink. Sem essa baixa o ciclo fecharia com `escrowDelta > 0` e o lucro da
   * casa ficaria invisível no ledger.
   *
   * @param {object} opts
   * @param {string} opts.scopeKey
   * @param {number} opts.amount — valor retido (> 0); gravado como negativo
   * @param {string} [opts.reason] — reason já classificado como sink
   */
  function recordEscrowSink({
    scopeKey,
    amount,
    reason = 'house-cut',
    now = Date.now(),
  }) {
    ensureFunSchema();
    const s = String(scopeKey || '').trim();
    const value = Math.floor(Number(amount) || 0);
    const ts = Number(now) || Date.now();
    if (!s || value <= 0) return { ok: false, reason: 'invalid' };
    getDatabase()
      .prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_coin_ledger
         (scope_key, from_jid, to_jid, amount, reason, flow_type, created_at)
         VALUES (?, 'escrow', 'escrow', ?, ?, ?, ?)`
      )
      .run(s, -value, String(reason || 'house-cut'), LEDGER_FLOW_TYPES.SINK, ts);
    return { ok: true, amount: value };
  }

  function countUsersInScope(scopeKey) {
    ensureFunSchema();
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ?`
      )
      .get(String(scopeKey || ''));
    return Number(row?.total) || 0;
  }

  function countActiveUsersInScope(scopeKey, since = Date.now() - 24 * 60 * 60 * 1000) {
    ensureFunSchema();
    const db = getDatabase();
    const sinceTs = Number(since) || (Date.now() - 24 * 60 * 60 * 1000);
    const row = db
      .prepare(
        `SELECT COUNT(*) AS total FROM ${ANALYTICS_SCHEMA}.fun_user_stats
         WHERE scope_key = ? AND (updated_at >= ? OR last_xp_at >= ?)`
      )
      .get(String(scopeKey || ''), sinceTs, sinceTs);
    return Number(row?.total) || 0;
  }

  /**
   * Soma abs(amount) no ledger para to_jid/from_jid no período.
   * amount negativo no to_jid = perda do user; positivo = ganho.
   */
  function sumLedgerForUser({
    userJid,
    scopeKey,
    since = 0,
    reasonPrefix = null,
    reasons = null,
  } = {}) {
    ensureFunSchema();
    const u = String(userJid || '').trim();
    const s = String(scopeKey || '').trim();
    if (!u || !s) return { gained: 0, lost: 0, rows: [] };
    const sinceTs = Number(since) || 0;
    let sql = `
      SELECT from_jid, to_jid, reason, amount, flow_type, created_at FROM ${ANALYTICS_SCHEMA}.fun_coin_ledger
      WHERE scope_key = ? AND created_at >= ?
        AND (to_jid = ? OR from_jid = ?)
    `;
    const params = [s, sinceTs, u, u];
    if (Array.isArray(reasons) && reasons.length) {
      sql += ` AND reason IN (${reasons.map(() => '?').join(',')})`;
      params.push(...reasons.map(String));
    } else if (reasonPrefix) {
      sql += ` AND reason LIKE ?`;
      params.push(`${String(reasonPrefix)}%`);
    }
    sql += ` ORDER BY created_at DESC LIMIT 200`;
    const rows = getDatabase()
      .prepare(sql)
      .all(...params)
      .map((r) => {
        const rawAmount = Number(r.amount) || 0;
        const walletDelta = walletDeltaForUser(r, u);
        const flowType = classifyLedgerRow(r);
        return {
          reason: String(r.reason || ''),
          amount: walletDelta,
          rawAmount,
          flowType,
          createdAt: Number(r.created_at) || 0,
        };
      });
    let gained = 0;
    let lost = 0;
    for (const r of rows) {
      if (r.amount > 0) gained += r.amount;
      else if (r.amount < 0) lost += Math.abs(r.amount);
    }
    return { gained, lost, rows };
  }

  function biggestLossSince({ userJid, scopeKey, since = 0 } = {}) {
    const { rows } = sumLedgerForUser({ userJid, scopeKey, since });
    let best = null;
    for (const r of rows) {
      if (r.amount >= 0) continue;
      const abs = Math.abs(r.amount);
      if (!best || abs > best.amount) {
        best = { amount: abs, reason: r.reason, createdAt: r.createdAt };
      }
    }
    return best;
  }

  /**
   * Agrega o ledger por reason (normalizado — prefix antes do ":") e flowType para um escopo/janela.
   * Para transfer e escrow_*, gained/lost/net permanecem 0 e volume acumula |amount|.
   * `escrowFromVolume` acumula o |amount| de sinks lançados a partir da custódia
   * (`from_jid = 'escrow'`), que contam simultaneamente como liberação de escrow.
   *
   * @returns {Array<{ reason, flowType, gained, lost, net, volume, count, escrowFromVolume }>}
   */
  function sumLedgerByReason({ scopeKey, since = 0, until = Date.now() } = {}) {
    ensureFunSchema();
    const s = String(scopeKey || '').trim();
    if (!s) return [];
    const sinceTs = Number(since) || 0;
    const untilTs = Number(until) || Date.now();
    const rows = getDatabase()
      .prepare(
        `SELECT from_jid, to_jid, reason, amount, flow_type FROM ${ANALYTICS_SCHEMA}.fun_coin_ledger
         WHERE scope_key = ? AND created_at >= ? AND created_at <= ?`
      )
      .all(s, sinceTs, untilTs);
    const byReason = new Map();
    for (const r of rows) {
      const raw = String(r.reason || '');
      const reason = raw.includes(':') ? raw.slice(0, raw.indexOf(':')) : raw;
      const flowType = classifyLedgerRow(r);
      const amount = Number(r.amount) || 0;
      const abs = Math.abs(amount);
      const key = `${reason}::${flowType}`;
      const entry = byReason.get(key) || {
        reason,
        flowType,
        gained: 0,
        lost: 0,
        net: 0,
        volume: 0,
        count: 0,
        escrowFromVolume: 0,
      };
      if (flowType === LEDGER_FLOW_TYPES.EMISSION || flowType === LEDGER_FLOW_TYPES.SINK) {
        if (amount >= 0) entry.gained += amount;
        else entry.lost += abs;
        entry.net += amount;
        // Sink que sai da custódia (ex.: `bingo-house-cut`): a custódia libera
        // o valor retido e ele é destruído. Conta nas duas pontas do resumo.
        if (flowType === LEDGER_FLOW_TYPES.SINK && String(r.from_jid || '').trim() === 'escrow') {
          entry.escrowFromVolume += abs;
        }
      }
      entry.volume += abs;
      entry.count += 1;
      byReason.set(key, entry);
    }
    return [...byReason.values()].sort((a, b) => b.volume - a.volume);
  }

  /**
   * Agrega o ledger por usuário real (ignora pseudo-usuário 'escrow') num escopo/janela.
   *
   * @param {object} opts
   * @param {string[]} [opts.reasons]
   * @param {string} [opts.direction] — 'credit' soma só ganhos, 'debit' soma só perdas, default ambos
   * @returns {Array<{ jid, gained, lost, net, count }>}
   */
  function sumLedgerByUser({ scopeKey, since = 0, until = Date.now(), reasons = null, direction = null } = {}) {
    ensureFunSchema();
    const s = String(scopeKey || '').trim();
    if (!s) return [];
    const sinceTs = Number(since) || 0;
    const untilTs = Number(until) || Date.now();
    let sql = `
      SELECT to_jid, from_jid, reason, amount, flow_type FROM ${ANALYTICS_SCHEMA}.fun_coin_ledger
      WHERE scope_key = ? AND created_at >= ? AND created_at <= ?
    `;
    const params = [s, sinceTs, untilTs];
    if (Array.isArray(reasons) && reasons.length) {
      sql += ` AND reason IN (${reasons.map(() => '?').join(',')})`;
      params.push(...reasons.map(String));
    }
    const rows = getDatabase().prepare(sql).all(...params);
    const byUser = new Map();
    const bump = (jid, delta) => {
      const j = String(jid || '').trim();
      if (!j || j === 'escrow') return;
      const entry = byUser.get(j) || { jid: j, gained: 0, lost: 0, net: 0, count: 0 };
      if (delta >= 0) entry.gained += delta;
      else entry.lost += Math.abs(delta);
      entry.net += delta;
      entry.count += 1;
      byUser.set(j, entry);
    };
    for (const r of rows) {
      const amount = Number(r.amount) || 0;
      const abs = Math.abs(amount);
      const flowType = classifyLedgerRow(r);
      if (flowType === LEDGER_FLOW_TYPES.TRANSFER) {
        if (direction !== 'credit') bump(r.from_jid, -abs);
        if (direction !== 'debit') bump(r.to_jid, abs);
      } else if (flowType === LEDGER_FLOW_TYPES.ESCROW_LOCK) {
        if (direction !== 'credit') bump(r.from_jid, -abs);
      } else if (
        flowType === LEDGER_FLOW_TYPES.ESCROW_PAYOUT ||
        flowType === LEDGER_FLOW_TYPES.ESCROW_REFUND
      ) {
        if (direction !== 'debit') bump(r.to_jid, abs);
      } else {
        const target = r.to_jid || r.from_jid;
        if (amount >= 0) {
          if (direction !== 'debit') bump(target, amount);
        } else {
          if (direction !== 'credit') bump(target, amount);
        }
      }
    }
    return [...byUser.values()];
  }

  function summarizeLedgerByFlow({ scopeKey, since = 0, until = Date.now() } = {}) {
    ensureFunSchema();
    const s = String(scopeKey || '').trim();
    if (!s) {
      return {
        minted: 0,
        sunk: 0,
        net: 0,
        transfers: 0,
        escrowLocked: 0,
        escrowReleased: 0,
        escrowDelta: 0,
        dailyLedgerSince: null,
        byReason: [],
      };
    }
    const byReason = sumLedgerByReason({ scopeKey: s, since, until });
    // Primeira linha 'daily' do ledger do escopo (fora da janela): permite
    // distinguir "sem daily no período" de "ledger de daily nem existe ainda".
    const dailyRow = getDatabase()
      .prepare(
        `SELECT MIN(created_at) AS first_daily_at FROM ${ANALYTICS_SCHEMA}.fun_coin_ledger
         WHERE scope_key = ? AND reason = 'daily'`
      )
      .get(s);
    const dailyLedgerSince = Number(dailyRow?.first_daily_at) > 0
      ? Number(dailyRow.first_daily_at)
      : null;
    let minted = 0;
    let sunk = 0;
    let transfers = 0;
    let escrowLocked = 0;
    let escrowReleased = 0;
    for (const entry of byReason) {
      if (entry.flowType === LEDGER_FLOW_TYPES.EMISSION) {
        minted += entry.gained;
      } else if (entry.flowType === LEDGER_FLOW_TYPES.SINK) {
        sunk += entry.lost;
        // Receita da casa lançada a partir da custódia: o valor retido saiu do
        // escrow (fecha o ciclo lock → release) e foi destruído (sink).
        escrowReleased += Number(entry.escrowFromVolume) || 0;
      } else if (entry.flowType === LEDGER_FLOW_TYPES.TRANSFER) {
        transfers += entry.volume;
      } else if (entry.flowType === LEDGER_FLOW_TYPES.ESCROW_LOCK) {
        escrowLocked += entry.volume;
      } else if (
        entry.flowType === LEDGER_FLOW_TYPES.ESCROW_PAYOUT ||
        entry.flowType === LEDGER_FLOW_TYPES.ESCROW_REFUND
      ) {
        escrowReleased += entry.volume;
      }
    }
    return {
      minted,
      sunk,
      net: minted - sunk,
      transfers,
      escrowLocked,
      escrowReleased,
      escrowDelta: escrowLocked - escrowReleased,
      dailyLedgerSince,
      byReason,
    };
  }

  function listBalanceInvariants(scopeKey, limit = 100) {
    ensureFunSchema();
    return getDatabase().prepare(
      `SELECT user_jid, coins FROM ${ANALYTICS_SCHEMA}.fun_user_stats
       WHERE scope_key = ? AND coins < 0 LIMIT ?`
    ).all(String(scopeKey || ''), Math.max(1, Math.min(500, Number(limit) || 100))).map((row) => ({
      id: String(row.user_jid), reason: 'negative-balance', coins: Number(row.coins),
    }));
  }

  function listProfileOrphans(scopeKey, limit = 100) {
    ensureFunSchema();
    return getDatabase().prepare(
      `SELECT p.user_jid FROM ${ANALYTICS_SCHEMA}.fun_user_profiles p
       LEFT JOIN ${ANALYTICS_SCHEMA}.fun_user_stats s
         ON s.scope_key = p.scope_key AND s.user_jid = p.user_jid
       WHERE p.scope_key = ? AND s.user_jid IS NULL LIMIT ?`
    ).all(String(scopeKey || ''), Math.max(1, Math.min(500, Number(limit) || 100))).map((row) => ({
      id: String(row.user_jid), reason: 'orphan-profile',
    }));
  }

  return {
    listBalanceInvariants,
    listProfileOrphans,
    ensureFunSchema,
    getUserStats,
    ensureUserRow,
    isXpEnabled,
    awardXp,
    claimDaily,
    getLeaderboard,
    getCoinsLeaderboard,
    listScopeCoinBalances,
    getMessagesLeaderboard,
    getUserRankPosition,
    getUserCoinsRankPosition,
    getUserMessagesRankPosition,
    getInactiveMembers,
    transferCoins,
    addCoins,
    addCoinsAllowNegative,
    recordEscrowSink,
    applyGameCoinDelta,
    escrowBet,
    payoutBetWinner,
    refundEscrow,
    setTitle,
    countUsersInScope,
    countActiveUsersInScope,
    getDatabase,
    sumLedgerForUser,
    biggestLossSince,
    sumLedgerByReason,
    sumLedgerByUser,
    summarizeLedgerByFlow,
    LEDGER_FLOW_TYPES,
    classifyLedgerRow,
    walletDeltaForUser,
    _resetSchemaFlag,
  };
}

/** Singleton lazy para uso padrão no runtime. */
let defaultRepo = null;

export function getFunStatsRepository() {
  if (!defaultRepo) {
    defaultRepo = createFunStatsRepository();
  }
  return defaultRepo;
}

/** @internal — testes */
export function _resetDefaultFunStatsRepository() {
  defaultRepo = null;
  schemaReady = false;
}
