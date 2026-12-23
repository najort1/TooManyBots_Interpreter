import { createHash, randomUUID } from 'node:crypto';
import { getDb } from '../../db/context.js';
import { extractTokens } from '../services/personaStyleDeriver.js';

const DAY = 86_400_000;
const GLOBAL = '*';
const memberKey = (key, member) => createHash('sha256').update(key + '\0' + member).digest('hex');
const defaults = {
  enabled: true, learningEnabled: true, reflectionEnabled: true,
  maxChars: 800, contextTokens: 32_000, memoryTokens: 6_000,
  retentionDays: [1, 7, 30, 180, 0], reflectionIntervalMs: 3_600_000, dailyLimit: 8,
};

function requireValid(condition, reason = 'invalid-input') {
  if (!condition) throw new Error(reason);
}

function scope(value) {
  requireValid(typeof value === 'string' && /^[^\s@]{1,120}@g\.us$/.test(value), 'invalid-scope');
  return value;
}

function checkedSettings(current, patch) {
  const range = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  requireValid(patch && typeof patch === 'object' && !Array.isArray(patch) &&
    Object.keys(patch).every(key => Object.hasOwn(defaults, key)), 'invalid-settings');
  const s = { ...current, ...patch };
  requireValid([s.enabled, s.learningEnabled, s.reflectionEnabled].every(x => typeof x === 'boolean') &&
    range(s.maxChars, 100, 4000) && range(s.contextTokens, 4096, 32_000) &&
    range(s.memoryTokens, 256, Math.min(16_000, s.contextTokens - 2048)) &&
    range(s.reflectionIntervalMs, 60_000, DAY) && range(s.dailyLimit, 1, 100) &&
    Array.isArray(s.retentionDays) && s.retentionDays.length === 5 &&
    s.retentionDays.every((n, i) => range(n, i === 4 ? 0 : 1, 3650)), 'invalid-settings');
  return s;
}

function emptyState() {
  return {
    lessons: [], profiles: [], intentions: [], meta: { revision: 0 },
    metrics: { inputTokens: 0, outputTokens: 0, estimatedCalls: 0, calls: 0 },
  };
}

// Do not persist arbitrary model fields, tool arguments or provider reasoning.
function normalizeDecision(raw, maxChars) {
  if (!raw || typeof raw.intention !== 'string' || !raw.intention.trim()) return null;
  const decision = {
    importance: Number.isInteger(raw.importance) && raw.importance >= 1 && raw.importance <= 5 ? raw.importance : 2,
    confidence: Number.isFinite(raw.confidence) ? Math.max(0, Math.min(1, raw.confidence)) : 0.5,
  };
  let remaining = maxChars;
  for (const key of ['intention', 'context', 'interpretation', 'emotion', 'expectation', 'pending']) {
    if (typeof raw[key] !== 'string') continue;
    const value = raw[key].trim().slice(0, remaining);
    if (value) decision[key] = value;
    remaining -= value.length;
  }
  if (decision.pending && Number.isSafeInteger(raw.dueAt)) decision.dueAt = raw.dueAt;
  if (typeof raw.fulfilledIntentionId === 'string') decision.fulfilledIntentionId = raw.fulfilledIntentionId.slice(0, 128);
  return decision;
}

const read = row => row ? JSON.parse(row.data) : null;

/**
 * The messaging process and dashboard open independent connections. Keep all
 * read/modify/write cycles synchronous and inside one SQLite transaction.
 * No model call, socket or external I/O belongs inside an atomic callback.
 */
export function createFunPersonaDecisionRepository({ getDatabase = getDb } = {}) {
  let initialized;
  function database() {
    const db = getDatabase();
    if (initialized === db) return db;
    db.exec(`
      CREATE TABLE IF NOT EXISTS analytics.fun_decision_groups (
        scope TEXT PRIMARY KEY, settings TEXT NOT NULL DEFAULT '{}', state TEXT, audit TEXT NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS analytics.fun_decision_usage (
        scope TEXT PRIMARY KEY, inputTokens INTEGER NOT NULL, outputTokens INTEGER NOT NULL,
        calls INTEGER NOT NULL, estimatedCalls INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS analytics.fun_decisions (
        scope TEXT NOT NULL, id TEXT NOT NULL, member TEXT NOT NULL, created INTEGER NOT NULL,
        importance INTEGER NOT NULL, expires INTEGER NOT NULL, data TEXT NOT NULL,
        reflection_at INTEGER, feedback INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(scope, id)
      );
      CREATE INDEX IF NOT EXISTS analytics.fun_decision_time ON fun_decisions(scope, created DESC, id DESC);
      CREATE INDEX IF NOT EXISTS analytics.fun_decision_expiry ON fun_decisions(expires);
      CREATE TABLE IF NOT EXISTS analytics.fun_decision_messages (
        scope TEXT NOT NULL, message TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(scope, message),
        FOREIGN KEY(scope, id) REFERENCES fun_decisions(scope, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS analytics.fun_decision_parent ON fun_decision_messages(scope, id);
      CREATE TABLE IF NOT EXISTS analytics.fun_decision_terms (
        scope TEXT NOT NULL, term TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(scope, term, id),
        FOREIGN KEY(scope, id) REFERENCES fun_decisions(scope, id) ON DELETE CASCADE
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS analytics.fun_decision_terms_parent ON fun_decision_terms(scope, id);
      CREATE TRIGGER IF NOT EXISTS analytics.fun_decision_cleanup AFTER DELETE ON fun_decisions
      BEGIN
        DELETE FROM fun_decision_messages WHERE scope=OLD.scope AND id=OLD.id;
        DELETE FROM fun_decision_terms WHERE scope=OLD.scope AND id=OLD.id;
      END;
    `);
    // Recheck under the write lock if another process migrates the same analytics database.
    const needsMigration = () => !db.pragma('analytics.table_info(fun_decisions)').some(c => c.name === 'reflection_at');
    if (needsMigration()) db.transaction(() => {
      if (!needsMigration()) return;
      db.exec(`
        ALTER TABLE analytics.fun_decisions ADD COLUMN reflection_at INTEGER;
        ALTER TABLE analytics.fun_decisions ADD COLUMN feedback INTEGER NOT NULL DEFAULT 0;
        UPDATE analytics.fun_decisions SET reflection_at=MAX(created,
          COALESCE(json_extract(data,'$.outcomes[#-1].now'),0),
          COALESCE(json_extract(data,'$.reviews[#-1].now'),0)),
          feedback=(json_array_length(data,'$.reviews')>0 OR json_array_length(data,'$.outcomes')>0);
        UPDATE analytics.fun_decisions SET reflection_at=NULL WHERE reflection_at<=(
          SELECT json_extract(state,'$.meta.reflectedThrough') FROM analytics.fun_decision_groups
          WHERE scope=fun_decisions.scope
        );
      `);
    }).immediate();
    db.exec(`CREATE INDEX IF NOT EXISTS analytics.fun_decision_pending
      ON fun_decisions(scope,feedback DESC,reflection_at DESC,id DESC) WHERE reflection_at IS NOT NULL`);
    if (!db.inTransaction) initialized = db;
    return db;
  }

  const sql = query => database().prepare(query);
  const atomic = fn => database().transaction(fn).immediate();
  const scopes = () => sql("SELECT scope FROM analytics.fun_decision_groups WHERE scope <> '*'").all().map(r => r.scope);
  const local = key => checkedSettings({ ...defaults, retentionDays: [...defaults.retentionDays] },
    JSON.parse(sql('SELECT settings FROM analytics.fun_decision_groups WHERE scope=?').get(key)?.settings || '{}'));

  function getSettings(key) {
    const settings = local(scope(key));
    settings.enabled = settings.enabled && local(GLOBAL).enabled;
    return settings;
  }

  function getState(key) {
    const value = sql('SELECT state FROM analytics.fun_decision_groups WHERE scope=?').get(scope(key))?.state;
    const state = value ? JSON.parse(value) : emptyState();
    state.metrics = sql('SELECT inputTokens, outputTokens, calls, estimatedCalls FROM analytics.fun_decision_usage WHERE scope=?')
      .get(key) || emptyState().metrics;
    return state;
  }

  function putState(key, { metrics, ...state }) {
    sql(`INSERT INTO analytics.fun_decision_groups(scope,state) VALUES(?,?)
         ON CONFLICT(scope) DO UPDATE SET state=excluded.state`).run(scope(key), JSON.stringify(state));
  }

  function updateState(key, mutate) {
    return atomic(() => {
      const state = getState(key);
      requireValid(!mutate(state)?.then, 'invalid-async-update');
      putState(key, state);
      return state;
    });
  }

  // Increment telemetry without rewriting the full profile history per call.
  function recordUsage(key, { inputTokens, outputTokens, estimated = true }) {
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
    if (!getSettings(key).enabled) return;
    sql(`INSERT INTO analytics.fun_decision_usage(scope,inputTokens,outputTokens,calls,estimatedCalls)
         VALUES(?,?,?,?,?) ON CONFLICT(scope) DO UPDATE SET
           inputTokens=inputTokens+excluded.inputTokens, outputTokens=outputTokens+excluded.outputTokens,
           calls=calls+excluded.calls, estimatedCalls=estimatedCalls+excluded.estimatedCalls`)
      .run(key, count(inputTokens), count(outputTokens), inputTokens != null ? 1 : 0, inputTokens != null && estimated ? 1 : 0);
  }

  function list(key, { limit = 100, memberJid, now = Date.now(), offset = 0 } = {}) {
    const count = Math.max(1, Math.min(500, Math.trunc(Number(limit)) || 100));
    return sql(`SELECT data FROM analytics.fun_decisions WHERE scope=? AND expires>?
      AND (? IS NULL OR member=?) ORDER BY created DESC, id DESC LIMIT ? OFFSET ?`)
      .all(scope(key), now, memberJid ?? null, memberJid ?? null, count, Math.max(0, Math.trunc(Number(offset)) || 0)).map(read);
  }

  function get(key, id, now = Date.now()) {
    return read(sql('SELECT data FROM analytics.fun_decisions WHERE scope=? AND id=? AND expires>?')
      .get(scope(key), id, now));
  }

  function reflectionCandidates(key, now) {
    // Feedback on an old turn precedes ordinary new turns even in very busy groups.
    return sql(`SELECT data FROM analytics.fun_decisions WHERE scope=? AND expires>? AND reflection_at IS NOT NULL
      ORDER BY feedback DESC,reflection_at DESC,id DESC LIMIT 100`).all(scope(key), now).map(read);
  }

  function acknowledgeReflection(key, rows) {
    // A second reply can arrive while the model runs, even at the same millisecond.
    const ack = sql('UPDATE analytics.fun_decisions SET reflection_at=NULL WHERE scope=? AND id=? AND data=?');
    for (const row of rows) if (!row.historical) ack.run(scope(key), row.id, JSON.stringify(row));
  }

  // Keep recall of older decisions independent of the recent chat window.
  function indexTerms(row) {
    const { context, intention, interpretation, expectation, pending } = row.decision;
    const terms = extractTokens([context, intention, interpretation, expectation, pending,
      row.reviews.at(-1)?.text, row.outcomes.at(-1)?.text, row.text].join(' '));
    sql('DELETE FROM analytics.fun_decision_terms WHERE scope=? AND id=?').run(row.scopeKey, row.id);
    sql(`INSERT INTO analytics.fun_decision_terms(scope,term,id)
         SELECT ?,value,? FROM json_each(?)`).run(row.scopeKey, row.id, JSON.stringify([...new Set(terms)]));
  }

  function search(key, { terms = [], limit = 100, now = Date.now() } = {}) {
    const count = Math.max(1, Math.min(200, Math.trunc(Number(limit)) || 100));
    const words = [...new Set(extractTokens(terms.join(' ')))].slice(0, 12);
    if (!words.length) return list(key, { limit: count, now });
    return sql(`SELECT d.data FROM analytics.fun_decision_terms t
      JOIN analytics.fun_decisions d ON d.scope=t.scope AND d.id=t.id
      WHERE t.scope=? AND t.term IN (SELECT value FROM json_each(?)) AND d.expires>?
      GROUP BY d.id ORDER BY COUNT(*) DESC, d.created DESC, d.id DESC LIMIT ?`)
      .all(scope(key), JSON.stringify(words), now, count).map(read);
  }

  function byMessages(key, ids, now = Date.now()) {
    if (!ids.length) return [];
    return sql(`SELECT data FROM analytics.fun_decisions WHERE scope=? AND expires>? AND id IN
      (SELECT id FROM analytics.fun_decision_messages WHERE scope=? AND message IN (SELECT value FROM json_each(?)))`)
      .all(scope(key), now, key, JSON.stringify(ids.slice(0, 500))).map(read);
  }

  const byMessage = (key, id, now) => byMessages(key, [id], now)[0] || null;
  const prune = (now = Date.now()) => sql('DELETE FROM analytics.fun_decisions WHERE expires<=?').run(now).changes;
  function replace(row) {
    sql('UPDATE analytics.fun_decisions SET data=? WHERE scope=? AND id=?')
      .run(JSON.stringify(row), row.scopeKey, row.id);
    indexTerms(row);
  }

  function append(key, id, field, entry) {
    requireValid(['outcomes', 'reviews'].includes(field) && typeof entry?.text === 'string' && entry.text.trim());
    return atomic(() => {
      const row = get(key, id, entry.now ?? Date.now());
      if (!row) return null;
      if (entry.messageId && row[field].some(item => item.messageId === entry.messageId)) return row;
      const now = entry.now ?? Date.now();
      row[field].push({ ...entry, now, text: entry.text.trim().slice(0, 1600) });
      replace(row);
      if (entry.kind !== 'reflection') {
        sql('UPDATE analytics.fun_decisions SET reflection_at=?,feedback=1 WHERE scope=? AND id=?').run(now, key, id);
      }
      return row;
    });
  }

  function saveDecision({ scopeKey: key, memberJid = '', messageIds, decision: raw, text, now = Date.now(), kind = 'direct' }) {
    requireValid(Array.isArray(messageIds) && Number.isSafeInteger(now) && typeof memberJid === 'string');
    const ids = [...new Set(messageIds.filter(id => typeof id === 'string' && id.trim()))];
    if (!ids.length || !['direct', 'autonomous', 'followup'].includes(kind)) return null;
    return atomic(() => {
      const settings = getSettings(key);
      const decision = normalizeDecision(raw, settings.maxChars);
      if (!settings.enabled || !decision) return null;
      // Reject in-flight responses that began before the administrator erased their memory.
      const cutoff = sql(`SELECT MAX(COALESCE(json_extract(state,'$.meta.resetAt'),-1),
        COALESCE(json_extract(state,?),-1)) AS ts FROM analytics.fun_decision_groups WHERE scope=?`)
        .get('$.meta.memberResetAt.' + memberKey(key, memberJid), key);
      if (cutoff && now <= cutoff.ts) return null;
      if (!settings.learningEnabled) {
        delete decision.pending;
        delete decision.dueAt;
        delete decision.fulfilledIntentionId;
      }
      const existing = byMessages(key, ids, now);
      if (existing.length) return existing[0];
      const row = {
        scopeKey: key, id: randomUUID(), memberJid, messageIds: ids, decision, kind,
        text: String(text || '').slice(0, 8000), now, outcomes: [], reviews: [],
      };
      const days = settings.retentionDays[decision.importance - 1];
      sql(`INSERT INTO analytics.fun_decisions(scope,id,member,created,importance,expires,data,reflection_at)
           VALUES (?,?,?,?,?,?,?,?)`).run(key, row.id, memberJid, now, decision.importance,
        days ? now + days * DAY : Number.MAX_SAFE_INTEGER, JSON.stringify(row), settings.learningEnabled ? now : null);
      const link = sql('INSERT INTO analytics.fun_decision_messages(scope,message,id) VALUES(?,?,?)');
      for (const id of ids) link.run(key, id, row.id);
      indexTerms(row);
      sql('INSERT OR IGNORE INTO analytics.fun_decision_groups(scope) VALUES (?)').run(key);
      if (decision.pending || decision.fulfilledIntentionId) {
        updateState(key, state => {
          const done = state.intentions.find(x => x.id === decision.fulfilledIntentionId &&
            x.memberJid === memberJid && !x.done && x.dueAt <= now && x.expiresAt > now);
          if (done) done.done = true;
          if (decision.pending) {
            const dueAt = decision.dueAt > now && decision.dueAt < Number.MAX_SAFE_INTEGER - DAY ? decision.dueAt : now + DAY;
            state.intentions.push({ id: randomUUID(), sourceId: row.id, memberJid, text: decision.pending,
              now, dueAt, expiresAt: dueAt + DAY });
          }
        });
      }
      return row;
    });
  }

  function configure(key, patch, now) {
    const settings = checkedSettings(local(key), patch);
    sql(`INSERT INTO analytics.fun_decision_groups(scope,settings) VALUES(?,?)
         ON CONFLICT(scope) DO UPDATE SET settings=excluded.settings`).run(key, JSON.stringify(settings));
    if (patch.retentionDays) {
      // Never revive entries whose old deadline elapsed before the settings edit.
      const purge = sql('DELETE FROM analytics.fun_decisions WHERE scope=? AND expires<=?');
      purge.run(key, now);
      const update = sql(`UPDATE analytics.fun_decisions SET expires=CASE WHEN ?=0 THEN ? ELSE created+? END
                          WHERE scope=? AND importance=?`);
      settings.retentionDays.forEach((days, i) => update.run(days, Number.MAX_SAFE_INTEGER, DAY * days, key, i + 1));
      purge.run(key, now);
    }
  }

  function forgetSources(state, ids, member) {
    const related = x => (member && (x.memberJid === member || x.memberJids?.includes(member))) ||
      x.sources?.some(id => ids.has(id)) || ids.has(x.sourceId);
    state.lessons = state.lessons.filter(x => !related(x));
    state.intentions = state.intentions.filter(x => !related(x));
    // Each autobiography inherits the prior version. Discard descendants too.
    const first = state.profiles.findIndex(related);
    if (first >= 0) state.profiles.splice(first);
  }

  function resetMember(key, state, member) {
    requireValid(typeof member === 'string' && member.trim() && member.length <= 160, 'invalid-member');
    // Remove replies the member made on other interactions without erasing the
    // original sender's decision. Read in pages so a large group stays bounded.
    const ids = new Set();
    let cursor = '';
    const page = sql('SELECT data FROM analytics.fun_decisions WHERE scope=? AND id>? ORDER BY id LIMIT 100');
    while (true) {
      const rows = page.all(key, cursor).map(read);
      for (const row of rows) {
        cursor = row.id;
        if (row.memberJid === member) {
          ids.add(row.id);
          continue;
        }
        if ([...row.outcomes, ...row.reviews].some(x => x.memberJid === member)) {
          ids.add(row.id);
          row.outcomes = row.outcomes.filter(x => x.memberJid !== member);
          row.reviews = row.reviews.filter(x => x.memberJid !== member);
          replace(row);
        }
      }
      if (rows.length < 100) break;
    }
    sql('DELETE FROM analytics.fun_decisions WHERE scope=? AND member=?').run(key, member);
    forgetSources(state, ids, member);
    state.meta.bootstrapped = true;
  }

  function auditTrail(key) {
    return JSON.parse(sql('SELECT audit FROM analytics.fun_decision_groups WHERE scope=?').get(key)?.audit || '[]');
  }

  // Caller must authenticate the administrator. This surface is deliberately
  // separate from the model tools, which cannot reset or change configuration.
  function admin(key, op, payload = {}) {
    scope(key);
    requireValid(payload && typeof payload === 'object' && !Array.isArray(payload));
    const now = Date.now();
    const readOnly = op === 'list' || op === 'export';
    const { limit = 100, offset = 0 } = payload;
    requireValid(Number.isSafeInteger(limit) && limit >= 1 && limit <= 500 &&
      Number.isSafeInteger(offset) && offset >= 0, 'invalid-page');
    const run = () => {
      let state = getState(key);
      const revision = state.meta.revision || 0;
      const audit = auditTrail(key);
      const id = payload.id;
      if (['correct', 'delete', 'restore', 'invalidate'].includes(op)) {
        requireValid(typeof id === 'string' && id.length > 0 && id.length <= 128, 'invalid-id');
      }
      switch (op) {
        case 'list': case 'export': break;
        case 'settings': configure(key, payload.settings, now); break;
        case 'global': configure(GLOBAL, { enabled: payload.enabled }, now); break;
        case 'correct':
          requireValid(typeof payload.text === 'string' && payload.text.trim() && payload.text.length <= 1600, 'invalid-text');
          requireValid(append(key, id, 'reviews', { text: payload.text.trim(), now, kind: 'admin', confidence: 1 }), 'not-found');
          break;
        case 'delete':
          requireValid(sql('DELETE FROM analytics.fun_decisions WHERE scope=? AND id=?').run(key, id).changes, 'not-found');
          forgetSources(state, new Set([id]));
          break;
        case 'invalidate': {
          const lesson = state.lessons.find(x => x.id === id);
          requireValid(lesson, 'not-found');
          lesson.invalidated = true;
          lesson.invalidatedAt = now;
          break;
        }
        case 'restore': {
          const version = state.profiles.find(x => x.id === id);
          requireValid(version, 'not-found');
          state.profiles.push({ ...version, id: randomUUID(), now, restoredFrom: id });
          break;
        }
        case 'resetMember':
          resetMember(key, state, payload.memberJid);
          state.meta.memberResetAt ??= {};
          state.meta.memberResetAt[memberKey(key, payload.memberJid)] = now;
          break;
        case 'resetGroup':
          requireValid(payload.confirm === key, 'invalid-confirmation');
          sql('DELETE FROM analytics.fun_decisions WHERE scope=?').run(key);
          sql('DELETE FROM analytics.fun_decision_usage WHERE scope=?').run(key);
          state = emptyState();
          state.meta.resetAt = now;
          state.meta.bootstrapped = true;
          break;
        default: throw new Error('invalid-operation');
      }
      if (!readOnly) {
        // Invalidate asynchronous reflection results computed before this edit.
        state.meta.revision = revision + 1;
        state.meta.reflectionLeaseUntil = 0;
        putState(key, state);
        audit.unshift({ op, now, ...(['correct', 'delete', 'invalidate', 'restore'].includes(op) ? { id } : {}) });
        audit.length = Math.min(audit.length, 500);
        sql('UPDATE analytics.fun_decision_groups SET audit=? WHERE scope=?').run(JSON.stringify(audit), key);
      }
      const decisions = list(key, { limit, offset, now });
      return { settings: local(key), globalEnabled: local(GLOBAL).enabled, decisions, state, audit,
        nextOffset: decisions.length === limit ? offset + limit : null };
    };
    return readOnly ? database().transaction(run)() : atomic(run);
  }

  return { getSettings, getState, updateState, recordUsage, list, search, get, byMessages, byMessage, prune, append,
    saveDecision, scopes, atomic, admin, reflectionCandidates, acknowledgeReflection };
}

export const decisionRepo = createFunPersonaDecisionRepository();
