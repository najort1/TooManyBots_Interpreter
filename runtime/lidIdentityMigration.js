/**
 * Migração incremental de identidade PN → LID para Baileys v7.
 *
 * O WhatsApp passa a entregar LIDs como identidade principal. Quando o
 * Baileys informa o par LID/PN, movemos os valores legados de PN para LID em
 * uma única transação. A migração é estritamente conservadora: se já houver
 * um registro LID no mesmo campo, ela não escolhe qual dos dois venceria.
 */

import { getDb } from '../db/index.js';

const ALIAS_TABLE = 'lid_identity_aliases';
const HISTORY_TABLE = 'lid_identity_alias_history';

function quoteIdentifier(value) {
  return `"${String(value || '').replace(/"/g, '""')}"`;
}

export function normalizeIdentityJid(value) {
  if (typeof value !== 'string') return '';
  const match = /^(\d{8,20})(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(value.trim());
  return match ? `${match[1]}@${match[2]}` : '';
}

function normalizeLidJid(value) {
  const jid = normalizeIdentityJid(value);
  return jid.endsWith('@lid') ? jid : '';
}

function normalizePnJid(value) {
  const jid = normalizeIdentityJid(value);
  return jid.endsWith('@s.whatsapp.net') ? jid : '';
}

function isMigratableJidColumn(columnName) {
  const name = String(columnName || '').toLowerCase();
  return name === 'jid' || name.endsWith('_jid') || name === 'scope_key' || name === 'preferred_scope_key';
}

function isMigratableJsonColumn(columnName) {
  const name = String(columnName || '').toLowerCase();
  return name.endsWith('_json') || name === 'metadata' || name.endsWith('_metadata');
}

function listTables(db, schema) {
  return db
    .prepare(
      `SELECT name FROM ${schema}.sqlite_master
       WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN (?, 'lid_identity_alias_history')`
    )
    .all(ALIAS_TABLE)
    .map((row) => String(row?.name || ''))
    .filter(Boolean);
}

function listColumns(db, schema, table) {
  const rows = db.prepare(`PRAGMA ${schema}.table_info(${quoteIdentifier(table)})`).all();
  return rows.map((row) => String(row?.name || '')).filter(Boolean);
}

function migrateJidColumn(db, schema, table, column, pnJid, lidJid, conflicts) {
  const target = `${schema}.${quoteIdentifier(table)}`;
  const col = quoteIdentifier(column);
  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN ${col} = ? THEN 1 ELSE 0 END) AS legacy_count,
         SUM(CASE WHEN ${col} = ? THEN 1 ELSE 0 END) AS lid_count
       FROM ${target}`
    )
    .get(pnJid, lidJid);
  const legacyCount = Number(counts?.legacy_count) || 0;
  const lidCount = Number(counts?.lid_count) || 0;
  if (legacyCount === 0) return 0;
  if (lidCount > 0) {
    conflicts.push({ schema, table, column, reason: 'target-already-exists', legacyCount, lidCount });
    return 0;
  }
  const result = db.prepare(`UPDATE ${target} SET ${col} = ? WHERE ${col} = ?`).run(lidJid, pnJid);
  return Number(result?.changes) || 0;
}

function migrateJsonColumn(db, schema, table, column, pnJid, lidJid) {
  const target = `${schema}.${quoteIdentifier(table)}`;
  const col = quoteIdentifier(column);
  // Substitui apenas o JID completo dentro de campos JSON. Como PN e LID são
  // strings, REPLACE preserva a validade do JSON e também cobre arrays/chaves.
  const result = db
    .prepare(`UPDATE ${target} SET ${col} = REPLACE(${col}, ?, ?) WHERE INSTR(${col}, ?) > 0`)
    .run(pnJid, lidJid, pnJid);
  return Number(result?.changes) || 0;
}

function ensureAliasSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ${ALIAS_TABLE} (
      lid_jid TEXT PRIMARY KEY,
      pn_jid TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ${HISTORY_TABLE} (
      lid_jid TEXT NOT NULL, pn_jid TEXT NOT NULL,
      PRIMARY KEY (lid_jid, pn_jid)
    );
  `);
  const columns = new Set(db.prepare(`PRAGMA table_info(${ALIAS_TABLE})`).all().map(row => row.name));
  if (!columns.has('remapped')) db.exec(`ALTER TABLE ${ALIAS_TABLE} ADD COLUMN remapped INTEGER NOT NULL DEFAULT 0`);
  if (!columns.has('blocked')) db.exec(`ALTER TABLE ${ALIAS_TABLE} ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0`);
  const historyColumns = new Set(db.prepare(`PRAGMA table_info(${HISTORY_TABLE})`).all().map(row => row.name));
  if (!historyColumns.has('blocked')) db.exec(`ALTER TABLE ${HISTORY_TABLE} ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0`);
}

/**
 * @param {{ getDatabase?: () => import('better-sqlite3').Database, getLogger?: () => object|null }} deps
 */
export function createLidIdentityMigrationService({ getDatabase = getDb, getLogger = () => null } = {}) {
  function migratePair({ lid, pn, now = Date.now(), confirmedRemap = false } = {}) {
    const lidJid = normalizeLidJid(lid);
    const pnJid = normalizePnJid(pn);
    if (!lidJid || !pnJid) return { ok: false, reason: 'invalid-mapping', migratedRows: 0, conflicts: [] };
    if (lidJid === pnJid) return { ok: true, reason: 'same-identity', migratedRows: 0, conflicts: [] };

    const db = getDatabase();
    ensureAliasSchema(db);
    const timestamp = Number(now) || Date.now();
    const conflicts = [];
    let migratedRows = 0;

    let legacyAllowed = false;
    const conflictRollback = new Error('identity-migration-conflict');
    const migrate = db.transaction(() => {
      const aliases = db.prepare(`SELECT * FROM ${ALIAS_TABLE} WHERE lid_jid = ? OR pn_jid = ?`).all(lidJid, pnJid);
      const same = aliases.find(row => row.lid_jid === lidJid && row.pn_jid === pnJid);
      const history = db.prepare(`SELECT * FROM ${HISTORY_TABLE} WHERE lid_jid = ? OR pn_jid = ?`).all(lidJid, pnJid);
      const different = aliases.some(row => row !== same) || (!same && history.some(row => row.lid_jid !== lidJid || row.pn_jid !== pnJid));
      const ambiguous = different || Boolean(same?.blocked) || (!same && history.length > 0);
      const rememberHistory = db.prepare(`INSERT OR IGNORE INTO ${HISTORY_TABLE}(lid_jid,pn_jid) VALUES (?,?)`);
      if (ambiguous && !confirmedRemap) {
        // Keep the binding and its history, while preventing use until a fresh confirmation.
        for (const row of aliases) {
          rememberHistory.run(row.lid_jid, row.pn_jid);
          db.prepare(`UPDATE ${ALIAS_TABLE} SET blocked = 1 WHERE lid_jid = ?`).run(row.lid_jid);
        }
        rememberHistory.run(lidJid, pnJid);
        db.prepare(`UPDATE ${HISTORY_TABLE} SET blocked = 1 WHERE lid_jid = ? AND pn_jid = ?`).run(lidJid, pnJid);
        conflicts.push({ schema: 'main', table: ALIAS_TABLE, column: 'pn_jid', reason: 'ambiguous-mapping' });
        return;
      }
      if (ambiguous && confirmedRemap) {
        db.prepare(`UPDATE ${HISTORY_TABLE} SET blocked = 0 WHERE lid_jid = ? OR pn_jid = ?`).run(lidJid, pnJid);
        if (same && !different) {
          db.prepare(`UPDATE ${ALIAS_TABLE} SET blocked = 0, updated_at = ? WHERE lid_jid = ?`).run(timestamp, lidJid);
          same.blocked = 0;
          if (same.remapped) return;
        } else {
        for (const row of aliases) rememberHistory.run(row.lid_jid, row.pn_jid);
        db.prepare(`DELETE FROM ${ALIAS_TABLE} WHERE lid_jid = ? OR pn_jid = ?`).run(lidJid, pnJid);
        db.prepare(`INSERT INTO ${ALIAS_TABLE}(lid_jid,pn_jid,created_at,updated_at,remapped,blocked) VALUES (?,?,?,?,1,0)`)
          .run(lidJid, pnJid, timestamp, timestamp);
        rememberHistory.run(lidJid, pnJid);
        return;
        }
      }
      if (same?.remapped) return;

      db.prepare(
        `INSERT INTO ${ALIAS_TABLE}(lid_jid, pn_jid, created_at, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(lid_jid) DO UPDATE SET updated_at = excluded.updated_at`
      ).run(lidJid, pnJid, timestamp, timestamp);
      rememberHistory.run(lidJid, pnJid);
      legacyAllowed = true;

      for (const schema of ['main', 'analytics']) {
        for (const table of listTables(db, schema)) {
          const columns = listColumns(db, schema, table);
          for (const column of columns.filter(isMigratableJidColumn)) {
            migratedRows += migrateJidColumn(db, schema, table, column, pnJid, lidJid, conflicts);
          }
          for (const column of columns.filter(isMigratableJsonColumn)) {
            migratedRows += migrateJsonColumn(db, schema, table, column, pnJid, lidJid);
          }
        }
      }
      if (conflicts.length) throw conflictRollback;
    });

    try {
      migrate();
    } catch (error) {
      if (error === conflictRollback) {
        return { ok: false, reason: 'conflict', lidJid, pnJid, migratedRows: 0, conflicts };
      }
      getLogger?.()?.warn?.(
        { err: String(error?.message || error), lidJid, pnJid },
        'lid identity migration failed'
      );
      return { ok: false, reason: 'migration-failed', migratedRows: 0, conflicts, error: String(error?.message || error) };
    }

    return {
      ok: conflicts.length === 0,
      reason: conflicts.length ? 'conflict' : 'migrated',
      lidJid,
      pnJid,
      migratedRows,
      conflicts,
      legacyAllowed,
    };
  }

  function loadAliases() {
    const db = getDatabase();
    ensureAliasSchema(db);
    return {
      aliases: db.prepare(`SELECT * FROM ${ALIAS_TABLE}`).all(),
      blocked: db.prepare(`SELECT lid_jid, pn_jid FROM ${HISTORY_TABLE} h
        WHERE blocked = 1 OR NOT EXISTS (SELECT 1 FROM ${ALIAS_TABLE} a WHERE a.pn_jid = h.pn_jid)`).all(),
    };
  }
  return { migratePair, loadAliases };
}
