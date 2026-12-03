const ANALYTICS_SCHEMA = 'analytics';

export class TxRollback extends Error {
  constructor(result) {
    super('TX_ROLLBACK');
    this.name = 'TxRollback';
    this.result = result;
  }
}

export function txRollback(result) {
  throw new TxRollback(result);
}

export function resolveDb(sources) {
  const list = Array.isArray(sources) ? sources : [sources];
  for (const src of list) {
    if (!src) continue;
    let candidate = src;
    if (typeof src === 'function') {
      candidate = src();
    } else if (typeof src.getDatabase === 'function') {
      candidate = src.getDatabase();
    }
    if (candidate && typeof candidate.transaction === 'function') {
      return candidate;
    }
  }
  return null;
}

export function runInTransaction(sources, fn) {
  const db = resolveDb(sources);
  if (db && typeof db.transaction === 'function') {
    try {
      return db.transaction(fn)();
    } catch (err) {
      if (err instanceof TxRollback) {
        return err.result;
      }
      throw err;
    }
  }
  try {
    return fn();
  } catch (err) {
    if (err instanceof TxRollback) {
      return err.result;
    }
    throw err;
  }
}

export function runIdempotent(
  { sources, scopeKey, operation, idempotencyKey, now = Date.now() },
  fn
) {
  const key = String(idempotencyKey || '').trim();
  if (!key) {
    return runInTransaction(sources, fn);
  }

  return runInTransaction(sources, () => {
    const db = resolveDb(sources);
    const s = String(scopeKey || '').trim();
    const op = String(operation || '').trim();
    const ts = Number(now) || Date.now();

    if (db) {
      const existing = db
        .prepare(
          `SELECT result_json FROM ${ANALYTICS_SCHEMA}.fun_economy_idempotency
           WHERE scope_key = ? AND operation = ? AND idempotency_key = ?`
        )
        .get(s, op, key);
      if (existing) {
        let parsed = {};
        try {
          parsed = JSON.parse(existing.result_json || '{}');
        } catch {
          parsed = {};
        }
        return parsed && typeof parsed === 'object' ? { ...parsed, replayed: true } : parsed;
      }
    }

    const result = fn();

    if (db) {
      const payload =
        result && typeof result === 'object' ? JSON.stringify(result) : JSON.stringify({});
      db.prepare(
        `INSERT INTO ${ANALYTICS_SCHEMA}.fun_economy_idempotency
         (scope_key, operation, idempotency_key, result_json, created_at)
         VALUES (?, ?, ?, ?, ?)`
      ).run(s, op, key, payload, ts);
    }

    return result && typeof result === 'object' ? { ...result, replayed: false } : result;
  });
}
