/**
 * Remove contas de fixture de teste em um grupo específico.
 * Seguro por padrão: executa em modo preview (dry-run) e exige --group e --apply para deletar.
 * Nunca usa heurística de saldo/atividade (ex.: coins=5000, xp=0, msgs=0).
 *
 * Seleção de alvos: SOMENTE `--jids` explícito do operador ou marcas do
 * subsistema de fixtures no ledger de moedas (`reason = <marker>` /
 * `reason = 'fixture:<marker>'`). `fun_user_profiles.raw_note` é escrito pelo
 * próprio usuário via `/perfil set` e por isso NUNCA é usado como seletor.
 *
 * Uso:
 *   node fun/scripts/cleanup-test-coins.mjs --group 120363390006674987@g.us
 *   node fun/scripts/cleanup-test-coins.mjs --group 120363390006674987@g.us --apply
 *   node fun/scripts/cleanup-test-coins.mjs --group 120363390006674987@g.us --jids 123@s.whatsapp.net --apply
 */

import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

export const DEFAULT_FIXTURE_MARKER = 'seed-test';

export function normalizeGroupScope(rawGroup) {
  const trimmed = String(rawGroup || '').trim();
  if (!trimmed) return '';
  return trimmed.includes('@') ? trimmed : `${trimmed}@g.us`;
}

export function parseTestCoinsArgs(argv = []) {
  const args = {
    group: '',
    apply: false,
    fixtureMarker: DEFAULT_FIXTURE_MARKER,
    jids: [],
    dbPath: path.join(root, 'data', 'fun', 'analytics.db'),
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '--apply' || token === '--execute') {
      args.apply = true;
    } else if (token === '--dry-run' || token === '--preview') {
      args.apply = false;
    } else if (token === '--group' && argv[i + 1]) {
      args.group = normalizeGroupScope(argv[++i]);
    } else if (token.startsWith('--group=')) {
      args.group = normalizeGroupScope(token.slice('--group='.length));
    } else if (token === '--fixture-marker' && argv[i + 1]) {
      args.fixtureMarker = String(argv[++i]).trim();
    } else if (token.startsWith('--fixture-marker=')) {
      args.fixtureMarker = String(token.slice('--fixture-marker='.length)).trim();
    } else if (token === '--jids' && argv[i + 1]) {
      args.jids.push(
        ...String(argv[++i])
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    } else if (token.startsWith('--jids=')) {
      args.jids.push(
        ...String(token.slice('--jids='.length))
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      );
    } else if (token === '--db' && argv[i + 1]) {
      args.dbPath = path.resolve(String(argv[++i]).trim());
    } else if (token.startsWith('--db=')) {
      args.dbPath = path.resolve(String(token.slice('--db='.length)).trim());
    } else if (!token.startsWith('--') && !args.group) {
      args.group = normalizeGroupScope(token);
    }
  }

  args.jids = [...new Set(args.jids)];
  return args;
}

function tableExists(db, tableName) {
  try {
    return Boolean(
      db.prepare(`SELECT 1 FROM sqlite_master WHERE type='table' AND name=?`).get(tableName)
    );
  } catch {
    return false;
  }
}

/**
 * JIDs alvo da limpeza (somente fontes não controláveis pelo usuário final):
 * `--jids` do operador ou `fun_coin_ledger.reason` escrito pelo fixture.
 */
export function findCoinFixtureJids(db, { scopeKey, fixtureMarker = DEFAULT_FIXTURE_MARKER, jids = [] }) {
  const found = new Set(jids.map((j) => String(j).trim()).filter(Boolean));
  const marker = String(fixtureMarker || '').trim();

  if (marker && tableExists(db, 'fun_coin_ledger')) {
    const rows = db
      .prepare(
        `SELECT DISTINCT to_jid AS jid
         FROM fun_coin_ledger
         WHERE scope_key = ? AND (reason = ? OR reason = ?)
           AND to_jid IS NOT NULL AND to_jid != ''`
      )
      .all(scopeKey, marker, `fixture:${marker}`);
    for (const r of rows) found.add(r.jid);
  }

  return [...found].sort();
}

export function runCleanupTestCoins(
  db,
  { group, apply = false, fixtureMarker = DEFAULT_FIXTURE_MARKER, jids = [] } = {}
) {
  const scopeKey = normalizeGroupScope(group);
  if (!scopeKey) {
    throw new Error('Escopo obrigatório ausente: informe --group <groupJid>.');
  }
  const marker = String(fixtureMarker || '').trim();
  if (!marker && (!jids || jids.length === 0)) {
    throw new Error('Critério de fixture obrigatório: informe --fixture-marker ou --jids.');
  }

  const targetJids = findCoinFixtureJids(db, { scopeKey, fixtureMarker: marker, jids });
  if (targetJids.length === 0) {
    return {
      mode: apply ? 'apply' : 'preview',
      scopeKey,
      targets: [],
      deleted: {},
    };
  }

  const placeholders = targetJids.map(() => '?').join(',');
  const targets = tableExists(db, 'fun_user_stats')
    ? db
        .prepare(
          `SELECT user_jid, coins, xp, level, message_count
           FROM fun_user_stats
           WHERE scope_key = ? AND user_jid IN (${placeholders})
           ORDER BY user_jid`
        )
        .all(scopeKey, ...targetJids)
    : targetJids.map((user_jid) => ({ user_jid }));

  if (!apply) {
    return {
      mode: 'preview',
      scopeKey,
      targetJids,
      targets,
      deleted: {},
    };
  }

  const optional = [
    'fun_coin_ledger',
    'fun_user_effects',
    'fun_inventory',
    'fun_stock_holdings',
    'fun_stock_trade_meta',
    'fun_user_profiles',
    'fun_user_jobs',
    'fun_job_attempts',
    'fun_job_cooldowns',
    'fun_casino_stats',
    'fun_user_prefs',
  ];

  const deleted = db.transaction(() => {
    const out = {};

    if (tableExists(db, 'fun_user_stats')) {
      out.stats = db
        .prepare(
          `DELETE FROM fun_user_stats
           WHERE scope_key = ? AND user_jid IN (${placeholders})`
        )
        .run(scopeKey, ...targetJids).changes;
    }

    for (const table of optional) {
      if (!tableExists(db, table)) continue;
      try {
        const cols = db.prepare(`PRAGMA table_info(${table})`).all();
        const names = new Set(cols.map((c) => c.name));
        if (!names.has('scope_key')) continue;
        if (table === 'fun_coin_ledger' && names.has('from_jid') && names.has('to_jid')) {
          out[table] = db
            .prepare(
              `DELETE FROM fun_coin_ledger
               WHERE scope_key = ?
                 AND (from_jid IN (${placeholders}) OR to_jid IN (${placeholders}))`
            )
            .run(scopeKey, ...targetJids, ...targetJids).changes;
        } else if (names.has('user_jid')) {
          out[table] = db
            .prepare(
              `DELETE FROM ${table}
               WHERE scope_key = ? AND user_jid IN (${placeholders})`
            )
            .run(scopeKey, ...targetJids).changes;
        }
      } catch (e) {
        out[table] = `skip:${e.message}`;
      }
    }

    return out;
  })();

  return {
    mode: 'apply',
    scopeKey,
    targetJids,
    targets,
    deleted,
  };
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseTestCoinsArgs(process.argv.slice(2));
  if (!args.group) {
    console.error('Uso: node fun/scripts/cleanup-test-coins.mjs --group <groupJid> [--apply] [--fixture-marker seed-test] [--jids a,b] [--db path]');
    process.exit(1);
  }
  if (!fs.existsSync(args.dbPath)) {
    console.error('DB não encontrada:', args.dbPath);
    process.exit(1);
  }

  const db = new Database(args.dbPath);
  try {
    const res = runCleanupTestCoins(db, args);
    console.log(`[${res.mode}] Grupo: ${res.scopeKey}`);
    console.log(`Alvos de fixture: ${res.targetJids?.length ?? 0}`);
    for (const t of res.targets) {
      console.log(`  ${t.user_jid}  coins=${t.coins ?? '?'}`);
    }
    if (res.mode === 'preview') {
      console.log('[preview] Nenhuma alteração realizada. Use --apply para remover.');
    } else {
      console.log('Removido:', res.deleted);
    }
  } finally {
    db.close();
  }
}
