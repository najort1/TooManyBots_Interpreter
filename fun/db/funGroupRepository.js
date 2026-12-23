import { getDb } from '../../db/context.js';
import { ensureFunSchema as applyFunSchema } from '../schema.js';
import { getDefaultDisabledCommandIds } from '../commands/catalog.js';

const ANALYTICS_SCHEMA = 'analytics';

// Relógio do mundo: quando o grupo desliga worldEventsEnabled, estas colunas
// também herdam o desligamento (comportamento histórico).
const GRANULAR_EVENTS_WORLD = [
  'journal_auto_enabled',
  'market_auto_enabled',
  'happy_hour_auto_enabled',
  'chaos_auto_enabled',
  'weekly_restock_auto_enabled',
];

// Automações de engajamento: NÃO herdam worldEventsEnabled — desligar
// mercado/trégua não deve silenciar aniversários, lembretes ou desafios.
// O default é sempre ligado.
const GRANULAR_EVENTS_ENGAGE = [
  'birthday_auto_enabled',
  'daily_challenge_auto_enabled',
  'crime_challenge_expiry_auto_enabled',
  'event_reminder_auto_enabled',
  'persona_followup_auto_enabled',
];

const GRANULAR_SETTINGS = ['xp_enabled', ...GRANULAR_EVENTS_WORLD, ...GRANULAR_EVENTS_ENGAGE];

const GRANULAR_INHERITS_WORLD = new Set(GRANULAR_EVENTS_WORLD);

function granularKey(col) {
  return col.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function resolveGranular(value, fallback) {
  return value === undefined || value === null ? fallback : Number(value) !== 0;
}

function mapGroupRow(row) {
  if (!row) return null;
  const worldEventsEnabled =
    row.world_events_enabled === undefined || row.world_events_enabled === null
      ? true
      : Number(row.world_events_enabled) !== 0;

  let disabledCommands = null;
  if (row.disabled_commands !== null && row.disabled_commands !== undefined) {
    try {
      const parsed = typeof row.disabled_commands === 'string'
        ? JSON.parse(row.disabled_commands)
        : row.disabled_commands;
      if (Array.isArray(parsed)) {
        disabledCommands = parsed.map((c) => String(c || '').trim()).filter(Boolean);
      }
    } catch {
      disabledCommands = null;
    }
  }

  const base = {
    groupJid: String(row.group_jid || ''),
    enabled: Number(row.enabled) !== 0,
    xpMin: Number(row.xp_min) || 15,
    xpMax: Number(row.xp_max) || 25,
    cooldownMs: Number(row.cooldown_ms) || 60_000,
    levelUpAnnounce: Number(row.level_up_announce) !== 0,
    dailyXp: Number(row.daily_xp) || 150,
    dailyCoins: Number(row.daily_coins) || 50,
    rankLimit: Number(row.rank_limit) || 10,
    worldEventsEnabled,
    personaEnabled:
      row.persona_enabled === undefined || row.persona_enabled === null
        ? true
        : Number(row.persona_enabled) !== 0,
    permitirNsfw: Number(row.permitir_nsfw ?? 0) !== 0,
    disabledCommands: Array.isArray(disabledCommands) ? disabledCommands : null,
    updatedAt: Number(row.updated_at) || 0,
  };
  for (const col of GRANULAR_SETTINGS) {
    const fallback = GRANULAR_INHERITS_WORLD.has(col) ? worldEventsEnabled : true;
    base[granularKey(col)] = resolveGranular(row[col], fallback);
  }
  return base;
}

export function createFunGroupRepository({ getDatabase = getDb } = {}) {
  function ensureSchema() {
    applyFunSchema(getDatabase());
  }

  function getGroupSettings(groupJid) {
    ensureSchema();
    const db = getDatabase();
    const row = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_group_settings WHERE group_jid = ?`
      )
      .get(String(groupJid || ''));
    return mapGroupRow(row);
  }

  function listGroupSettings() {
    ensureSchema();
    const db = getDatabase();
    const rows = db
      .prepare(
        `SELECT * FROM ${ANALYTICS_SCHEMA}.fun_group_settings ORDER BY group_jid ASC`
      )
      .all();
    return rows.map(mapGroupRow);
  }

  function upsertGroupSettings(input = {}) {
    ensureSchema();
    const db = getDatabase();
    const groupJid = String(input.groupJid || '').trim();
    if (!groupJid.endsWith('@g.us')) {
      throw new Error('groupJid invalido');
    }

    const existing = getGroupSettings(groupJid);

    let xpMin = Math.max(1, Math.floor(Number(input.xpMin) || existing?.xpMin || 15));
    let xpMax = Math.max(1, Math.floor(Number(input.xpMax) || existing?.xpMax || 25));
    if (xpMax < xpMin) {
      const t = xpMin;
      xpMin = xpMax;
      xpMax = t;
    }

    const enabled =
      input.enabled === false || input.enabled === 0
        ? 0
        : input.enabled === true || input.enabled === 1
          ? 1
          : existing
            ? existing.enabled
              ? 1
              : 0
            : 1;

    const cooldownMs = Math.max(
      0,
      Math.floor(Number(input.cooldownMs ?? existing?.cooldownMs ?? 60_000) || 0)
    );
    const levelUpAnnounce =
      input.levelUpAnnounce === false || input.levelUpAnnounce === 0
        ? 0
        : input.levelUpAnnounce === true || input.levelUpAnnounce === 1
          ? 1
          : existing
            ? existing.levelUpAnnounce
              ? 1
              : 0
            : 1;
    const dailyXp = Math.max(
      0,
      Math.floor(Number(input.dailyXp ?? existing?.dailyXp ?? 150) || 0)
    );
    const dailyCoins = Math.max(
      0,
      Math.floor(Number(input.dailyCoins ?? existing?.dailyCoins ?? 50) || 0)
    );
    const rankLimit = Math.min(
      50,
      Math.max(1, Math.floor(Number(input.rankLimit ?? existing?.rankLimit ?? 10) || 10))
    );

    // Default ligado; só desliga se explícito false/0
    let worldEventsEnabled = 1;
    if (input.worldEventsEnabled === false || input.worldEventsEnabled === 0) {
      worldEventsEnabled = 0;
    } else if (input.worldEventsEnabled === true || input.worldEventsEnabled === 1) {
      worldEventsEnabled = 1;
    } else if (existing) {
      worldEventsEnabled = existing.worldEventsEnabled ? 1 : 0;
    }

    // Default ligado (FR-012); só desliga se explícito false/0
    let personaEnabled = 1;
    if (input.personaEnabled === false || input.personaEnabled === 0) {
      personaEnabled = 0;
    } else if (input.personaEnabled === true || input.personaEnabled === 1) {
      personaEnabled = 1;
    } else if (existing) {
      personaEnabled = existing.personaEnabled ? 1 : 0;
    }

    let permitirNsfw = 0;
    if (input.permitirNsfw === true || input.permitirNsfw === 1) {
      permitirNsfw = 1;
    } else if (existing) {
      permitirNsfw = existing.permitirNsfw ? 1 : 0;
    }

    let disabledCommandsJson = '[]';
    if (input.disabledCommands !== undefined) {
      if (Array.isArray(input.disabledCommands)) {
        const cleaned = input.disabledCommands
          .map((c) => String(c || '').trim())
          .filter(Boolean);
        disabledCommandsJson = JSON.stringify(cleaned);
      } else if (typeof input.disabledCommands === 'string') {
        try {
          const parsed = JSON.parse(input.disabledCommands);
          disabledCommandsJson = JSON.stringify(
            Array.isArray(parsed)
              ? parsed.map((c) => String(c || '').trim()).filter(Boolean)
              : []
          );
        } catch {
          disabledCommandsJson = '[]';
        }
      }
    } else if (existing && Array.isArray(existing.disabledCommands)) {
      disabledCommandsJson = JSON.stringify(existing.disabledCommands);
    }

    const granularCols = {};
    for (const col of GRANULAR_SETTINGS) {
      const key = granularKey(col);
      const fallback = GRANULAR_INHERITS_WORLD.has(col) ? worldEventsEnabled : 1;
      let val = fallback;
      if (input[key] === false || input[key] === 0) {
        val = 0;
      } else if (input[key] === true || input[key] === 1) {
        val = 1;
      } else if (existing && existing[key] !== undefined) {
        val = existing[key] ? 1 : 0;
      }
      granularCols[col] = val;
    }

    const updatedAt = Date.now();

    const columns = [
      'group_jid', 'enabled', 'xp_min', 'xp_max', 'cooldown_ms', 'level_up_announce',
      'daily_xp', 'daily_coins', 'rank_limit', 'world_events_enabled', 'persona_enabled',
      'permitir_nsfw', 'disabled_commands',
      ...GRANULAR_SETTINGS,
      'updated_at',
    ];
    const placeholders = columns.map(() => '?').join(', ');
    const setClauses = columns.map((c) => `${c} = excluded.${c}`).join(',\n        ');

    db.prepare(
      `INSERT INTO ${ANALYTICS_SCHEMA}.fun_group_settings (
        ${columns.join(', ')}
      ) VALUES (${placeholders})
      ON CONFLICT(group_jid) DO UPDATE SET
        ${setClauses}`
    ).run(
      groupJid,
      enabled,
      xpMin,
      xpMax,
      cooldownMs,
      levelUpAnnounce,
      dailyXp,
      dailyCoins,
      rankLimit,
      worldEventsEnabled,
      personaEnabled,
      permitirNsfw,
      disabledCommandsJson,
      ...GRANULAR_SETTINGS.map((col) => granularCols[col]),
      updatedAt
    );

    return getGroupSettings(groupJid);
  }

  function deleteGroupSettings(groupJid) {
    ensureSchema();
    const db = getDatabase();
    db.prepare(
      `DELETE FROM ${ANALYTICS_SCHEMA}.fun_group_settings WHERE group_jid = ?`
    ).run(String(groupJid || ''));
  }

  /**
   * Resolve taxas efetivas: override por grupo, senão defaults da config global.
   */
  function resolveEffectiveRates(groupJid, funConfig = {}) {
    const saved = getGroupSettings(groupJid);
    if (!saved) {
      return {
        enabled: true,
        xpEnabled: true,
        xpMin: funConfig.xpMin ?? 15,
        xpMax: funConfig.xpMax ?? 25,
        cooldownMs: funConfig.cooldownMs ?? 60_000,
        levelUpAnnounce: funConfig.announceLevelUp !== false,
        dailyXp: funConfig.dailyXp ?? 150,
        dailyCoins: funConfig.dailyCoins ?? 50,
        rankLimit: funConfig.rankLimit ?? 10,
        worldEventsEnabled: true,
        personaEnabled: true,
        permitirNsfw: false,
        disabledCommands: Array.isArray(funConfig.disabledCommands)
          ? funConfig.disabledCommands
          : getDefaultDisabledCommandIds(),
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
        source: 'global',
      };
    }
    return {
      enabled: saved.enabled,
      xpEnabled: saved.xpEnabled,
      xpMin: saved.xpMin,
      xpMax: saved.xpMax,
      cooldownMs: saved.cooldownMs,
      levelUpAnnounce: saved.levelUpAnnounce,
      dailyXp: saved.dailyXp,
      dailyCoins: saved.dailyCoins,
      rankLimit: saved.rankLimit,
      worldEventsEnabled: saved.worldEventsEnabled !== false,
      personaEnabled: saved.personaEnabled !== false,
      permitirNsfw: saved.permitirNsfw === true,
      disabledCommands: Array.isArray(saved.disabledCommands)
        ? saved.disabledCommands
        : Array.isArray(funConfig.disabledCommands)
          ? funConfig.disabledCommands
          : getDefaultDisabledCommandIds(),
      journalAutoEnabled: saved.journalAutoEnabled !== false,
      marketAutoEnabled: saved.marketAutoEnabled !== false,
      happyHourAutoEnabled: saved.happyHourAutoEnabled !== false,
      chaosAutoEnabled: saved.chaosAutoEnabled !== false,
      weeklyRestockAutoEnabled: saved.weeklyRestockAutoEnabled !== false,
      birthdayAutoEnabled: saved.birthdayAutoEnabled !== false,
      dailyChallengeAutoEnabled: saved.dailyChallengeAutoEnabled !== false,
      crimeChallengeExpiryAutoEnabled: saved.crimeChallengeExpiryAutoEnabled !== false,
      eventReminderAutoEnabled: saved.eventReminderAutoEnabled !== false,
      personaFollowupAutoEnabled: saved.personaFollowupAutoEnabled !== false,
      source: 'group',
    };
  }

  /** true se o grupo pode receber eventos aleatórios do mundo. */
  function isWorldEventsEnabled(groupJid, funConfig = {}) {
    const rates = resolveEffectiveRates(groupJid, funConfig);
    return rates.worldEventsEnabled !== false;
  }

  /**
   * Retorna o estado de cada evento autônomo granular para o grupo.
   * @returns {{ journalAutoEnabled, marketAutoEnabled, happyHourAutoEnabled, chaosAutoEnabled, weeklyRestockAutoEnabled, birthdayAutoEnabled, dailyChallengeAutoEnabled, crimeChallengeExpiryAutoEnabled, eventReminderAutoEnabled, personaFollowupAutoEnabled }}
   */
  function getGranularWorldEvents(groupJid, funConfig = {}) {
    const rates = resolveEffectiveRates(groupJid, funConfig);
    return {
      journalAutoEnabled: rates.journalAutoEnabled !== false,
      marketAutoEnabled: rates.marketAutoEnabled !== false,
      happyHourAutoEnabled: rates.happyHourAutoEnabled !== false,
      chaosAutoEnabled: rates.chaosAutoEnabled !== false,
      weeklyRestockAutoEnabled: rates.weeklyRestockAutoEnabled !== false,
      birthdayAutoEnabled: rates.birthdayAutoEnabled !== false,
      dailyChallengeAutoEnabled: rates.dailyChallengeAutoEnabled !== false,
      crimeChallengeExpiryAutoEnabled: rates.crimeChallengeExpiryAutoEnabled !== false,
      eventReminderAutoEnabled: rates.eventReminderAutoEnabled !== false,
      personaFollowupAutoEnabled: rates.personaFollowupAutoEnabled !== false,
    };
  }

  /**
   * Verifica se um tipo específico de evento autônomo está habilitado no grupo.
   * @param {string} groupJid
   * @param {'journal'|'market'|'happyHour'|'chaos'|'weeklyRestock'|'birthday'|'dailyChallenge'|'crimeChallengeExpiry'|'eventReminder'|'personaFollowup'} eventType
   * @param {object} [funConfig={}]
   * @returns {boolean}
   */
  function isGranularEventEnabled(groupJid, eventType, funConfig = {}) {
    const granular = getGranularWorldEvents(groupJid, funConfig);
    const keyMap = {
      journal: 'journalAutoEnabled',
      market: 'marketAutoEnabled',
      happyHour: 'happyHourAutoEnabled',
      chaos: 'chaosAutoEnabled',
      weeklyRestock: 'weeklyRestockAutoEnabled',
      birthday: 'birthdayAutoEnabled',
      dailyChallenge: 'dailyChallengeAutoEnabled',
      crimeChallengeExpiry: 'crimeChallengeExpiryAutoEnabled',
      eventReminder: 'eventReminderAutoEnabled',
      personaFollowup: 'personaFollowupAutoEnabled',
    };
    const key = keyMap[eventType];
    if (!key) return true;
    return granular[key] !== false;
  }

  return {
    getGroupSettings,
    listGroupSettings,
    upsertGroupSettings,
    deleteGroupSettings,
    resolveEffectiveRates,
    isWorldEventsEnabled,
    getGranularWorldEvents,
    isGranularEventEnabled,
  };
}
