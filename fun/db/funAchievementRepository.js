import { getDb } from '../../db/context.js';
import { ensureFunSchema as applyFunSchema } from '../schema.js';

const ANALYTICS_SCHEMA = 'analytics';

export function createFunAchievementRepository({ getDatabase = getDb } = {}) {
  function ensureSchema() {
    applyFunSchema(getDatabase());
  }

  function listUnlocked(scopeKey, userJid) {
    ensureSchema();
    const rows = getDatabase()
      .prepare(
        `SELECT achievement_id, unlocked_at, unlock_order, is_pioneer
         FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ? AND user_jid = ?
         ORDER BY unlocked_at ASC`
      )
      .all(String(scopeKey || ''), String(userJid || ''));
    return rows.map((r) => ({
      achievementId: String(r.achievement_id || ''),
      unlockedAt: Number(r.unlocked_at) || 0,
      unlockOrder: Number(r.unlock_order) || 0,
      isPioneer: Boolean(r.is_pioneer),
    }));
  }

  function listUnlockedIds(scopeKey, userJid) {
    ensureSchema();
    const rows = getDatabase()
      .prepare(
        `SELECT achievement_id
         FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ? AND user_jid = ?`
      )
      .all(String(scopeKey || ''), String(userJid || ''));
    return new Set(rows.map((r) => String(r.achievement_id || '')).filter(Boolean));
  }

  /**
   * Conquistas desbloqueadas no escopo desde um timestamp (ms).
   * Útil para o jornal: "conquistas raras de hoje".
   * @returns {Array<{ userJid: string, achievementId: string, unlockedAt: number, unlockOrder: number, isPioneer: boolean }>}
   */
  function listUnlockedSince(scopeKey, sinceMs, limit = 50) {
    ensureSchema();
    const lim = Math.max(1, Math.min(200, Math.floor(Number(limit) || 50)));
    const rows = getDatabase()
      .prepare(
        `SELECT user_jid, achievement_id, unlocked_at, unlock_order, is_pioneer
         FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ? AND unlocked_at >= ?
         ORDER BY unlocked_at DESC
         LIMIT ?`
      )
      .all(String(scopeKey || ''), Number(sinceMs) || 0, lim);
    return rows.map((r) => ({
      userJid: String(r.user_jid || ''),
      achievementId: String(r.achievement_id || ''),
      unlockedAt: Number(r.unlocked_at) || 0,
      unlockOrder: Number(r.unlock_order) || 0,
      isPioneer: Boolean(r.is_pioneer),
    }));
  }

  function has(scopeKey, userJid, achievementId) {
    ensureSchema();
    const row = getDatabase()
      .prepare(
        `SELECT 1 AS ok FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ? AND user_jid = ? AND achievement_id = ?`
      )
      .get(String(scopeKey || ''), String(userJid || ''), String(achievementId || ''));
    return Boolean(row);
  }

  function unlock({
    userJid,
    scopeKey,
    achievementId,
    pioneerEligible = false,
    now = Date.now(),
  }) {
    ensureSchema();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const id = String(achievementId || '');
    const ts = Number(now) || Date.now();
    if (!u || !s || !id) {
      return { ok: false, unlocked: false, reason: 'invalid', achievementId: id };
    }

    const db = getDatabase();
    const run = db.transaction(() => {
      const existing = db
        .prepare(
          `SELECT 1 AS ok FROM ${ANALYTICS_SCHEMA}.fun_achievements
           WHERE scope_key = ? AND user_jid = ? AND achievement_id = ?`
        )
        .get(s, u, id);
      if (existing) {
        return { ok: false, unlocked: false, reason: 'already', achievementId: id };
      }

      const countRow = db
        .prepare(
          `SELECT COUNT(*) AS n FROM ${ANALYTICS_SCHEMA}.fun_achievements
           WHERE scope_key = ? AND achievement_id = ?`
        )
        .get(s, id);
      const unlockOrder = (Number(countRow?.n) || 0) + 1;
      const isPioneer = unlockOrder === 1 && Boolean(pioneerEligible) ? 1 : 0;

      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_achievements
         (user_jid, scope_key, achievement_id, unlocked_at, unlock_order, is_pioneer)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(u, s, id, ts, unlockOrder, isPioneer);

      return {
        ok: true,
        unlocked: true,
        achievementId: id,
        unlockedAt: ts,
        unlockOrder,
        isPioneer: Boolean(isPioneer),
      };
    });

    return run.immediate();
  }

  function getProgress(scopeKey, userJid, counterKey) {
    ensureSchema();
    const row = getDatabase()
      .prepare(
        `SELECT value FROM ${ANALYTICS_SCHEMA}.fun_achievement_progress
         WHERE scope_key = ? AND user_jid = ? AND counter_key = ?`
      )
      .get(String(scopeKey || ''), String(userJid || ''), String(counterKey || ''));
    return Number(row?.value) || 0;
  }

  function getProgressEntry(scopeKey, userJid, counterKey) {
    ensureSchema();
    const row = getDatabase()
      .prepare(
        `SELECT value, updated_at FROM ${ANALYTICS_SCHEMA}.fun_achievement_progress
         WHERE scope_key = ? AND user_jid = ? AND counter_key = ?`
      )
      .get(String(scopeKey || ''), String(userJid || ''), String(counterKey || ''));
    if (!row) return null;
    return {
      value: Number(row.value) || 0,
      updatedAt: Number(row.updated_at) || 0,
    };
  }

  function listAllProgress(scopeKey, userJid) {
    ensureSchema();
    const rows = getDatabase()
      .prepare(
        `SELECT counter_key, value FROM ${ANALYTICS_SCHEMA}.fun_achievement_progress
         WHERE scope_key = ? AND user_jid = ?`
      )
      .all(String(scopeKey || ''), String(userJid || ''));
    const out = {};
    for (const r of rows) {
      const key = String(r.counter_key || '');
      if (key) out[key] = Number(r.value) || 0;
    }
    return out;
  }

  function addProgress({ userJid, scopeKey, counterKey, delta = 1, now = Date.now() }) {
    ensureSchema();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const k = String(counterKey || '');
    const d = Math.floor(Number(delta) || 0);
    const ts = Number(now) || Date.now();
    if (!u || !s || !k || d === 0) return getProgress(s, u, k);
    getDatabase()
      .prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_achievement_progress
         (user_jid, scope_key, counter_key, value, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_jid, scope_key, counter_key) DO UPDATE SET
           value = value + excluded.value,
           updated_at = excluded.updated_at`
      )
      .run(u, s, k, d, ts);
    return getProgress(s, u, k);
  }

  function setProgress({ userJid, scopeKey, counterKey, value, now = Date.now() }) {
    ensureSchema();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const k = String(counterKey || '');
    const v = Math.max(0, Math.floor(Number(value) || 0));
    const ts = Number(now) || Date.now();
    if (!u || !s || !k) return 0;
    getDatabase()
      .prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_achievement_progress
         (user_jid, scope_key, counter_key, value, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_jid, scope_key, counter_key) DO UPDATE SET
           value = excluded.value,
           updated_at = excluded.updated_at`
      )
      .run(u, s, k, v, ts);
    return v;
  }

  function setMaxProgress({ userJid, scopeKey, counterKey, value, now = Date.now() }) {
    ensureSchema();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const k = String(counterKey || '');
    const v = Math.max(0, Math.floor(Number(value) || 0));
    const ts = Number(now) || Date.now();
    if (!u || !s || !k) return 0;
    getDatabase()
      .prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_achievement_progress
         (user_jid, scope_key, counter_key, value, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_jid, scope_key, counter_key) DO UPDATE SET
           value = MAX(value, excluded.value),
           updated_at = CASE
             WHEN excluded.value > value THEN excluded.updated_at
             ELSE updated_at
           END`
      )
      .run(u, s, k, v, ts);
    return getProgress(s, u, k);
  }

  function addProgressWithCooldown({
    userJid,
    scopeKey,
    counterKey,
    delta = 1,
    cooldownMs = 0,
    now = Date.now(),
  }) {
    ensureSchema();
    const u = String(userJid || '');
    const s = String(scopeKey || '');
    const k = String(counterKey || '');
    const d = Math.floor(Number(delta) || 0);
    const cd = Math.max(0, Math.floor(Number(cooldownMs) || 0));
    const ts = Number(now) || Date.now();
    if (!u || !s || !k || d === 0) {
      return { value: getProgress(s, u, k), incremented: false };
    }

    const db = getDatabase();
    const run = db.transaction(() => {
      const existing = db
        .prepare(
          `SELECT value, updated_at FROM ${ANALYTICS_SCHEMA}.fun_achievement_progress
           WHERE scope_key = ? AND user_jid = ? AND counter_key = ?`
        )
        .get(s, u, k);
      if (existing && cd > 0 && ts - (Number(existing.updated_at) || 0) < cd) {
        return { value: Number(existing.value) || 0, incremented: false };
      }
      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_achievement_progress
         (user_jid, scope_key, counter_key, value, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_jid, scope_key, counter_key) DO UPDATE SET
           value = value + excluded.value,
           updated_at = excluded.updated_at`
      ).run(u, s, k, d, ts);
      const updated = db
        .prepare(
          `SELECT value FROM ${ANALYTICS_SCHEMA}.fun_achievement_progress
           WHERE scope_key = ? AND user_jid = ? AND counter_key = ?`
        )
        .get(s, u, k);
      return { value: Number(updated?.value) || 0, incremented: true };
    });

    return run.immediate();
  }

  function countUserPioneers(scopeKey, userJid) {
    ensureSchema();
    const row = getDatabase()
      .prepare(
        `SELECT COUNT(*) AS n FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ? AND user_jid = ? AND is_pioneer = 1`
      )
      .get(String(scopeKey || ''), String(userJid || ''));
    return Number(row?.n) || 0;
  }

  function listScopeRows(scopeKey) {
    ensureSchema();
    const rows = getDatabase()
      .prepare(
        `SELECT user_jid, achievement_id, unlocked_at, unlock_order, is_pioneer
         FROM ${ANALYTICS_SCHEMA}.fun_achievements
         WHERE scope_key = ?
         ORDER BY unlocked_at ASC`
      )
      .all(String(scopeKey || ''));
    return rows.map((r) => ({
      userJid: String(r.user_jid || ''),
      achievementId: String(r.achievement_id || ''),
      unlockedAt: Number(r.unlocked_at) || 0,
      unlockOrder: Number(r.unlock_order) || 0,
      isPioneer: Boolean(r.is_pioneer),
    }));
  }

  function getScopeStats(scopeKey) {
    const rows = listScopeRows(scopeKey);
    const holders = new Set();
    /** @type {Map<string, { count: number, pioneerJid: string | null }>} */
    const byAchievement = new Map();

    for (const r of rows) {
      if (r.userJid) holders.add(r.userJid);
      let entry = byAchievement.get(r.achievementId);
      if (!entry) {
        entry = { count: 0, pioneerJid: null };
        byAchievement.set(r.achievementId, entry);
      }
      entry.count += 1;
      if (r.isPioneer && !entry.pioneerJid) {
        entry.pioneerJid = r.userJid;
      }
    }

    return {
      totalHolders: holders.size,
      byAchievement,
    };
  }

  return {
    listUnlocked,
    listUnlockedIds,
    listUnlockedSince,
    has,
    unlock,
    getProgress,
    getProgressEntry,
    listAllProgress,
    addProgress,
    setProgress,
    setMaxProgress,
    addProgressWithCooldown,
    countUserPioneers,
    getScopeStats,
    listScopeRows,
  };
}
