/**
 * Remove usuários/attempts de fixture de teste em um grupo específico.
 * Seguro por padrão: executa em modo preview (dry-run) e exige --group e --apply para deletar.
 * Nunca usa heurística por prefixo de JID.
 *
 * Seleção de alvos: SOMENTE `--jids` explícito do operador ou marcas do
 * subsistema de fixtures no ledger de moedas (`reason = <marker>` /
 * `reason = 'fixture:<marker>'`). Campos editáveis pelo usuário (como
 * `fun_user_profiles.raw_note`, escrito por `/perfil set`) NUNCA selecionam.
 *
 * Uso:
 *   node fun/scripts/cleanup-job-test-data.mjs --group 120363390006674987@g.us
 *   node fun/scripts/cleanup-job-test-data.mjs --group 120363390006674987@g.us --apply
 *   node fun/scripts/cleanup-job-test-data.mjs --group 120363390006674987@g.us --jids 123@s.whatsapp.net --apply
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Database from 'better-sqlite3';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUN_DIR = path.resolve(__dirname, '..');
const FUN_USER_CONFIG_PATH = path.join(FUN_DIR, 'config.user.json');
const FUN_DEFAULT_DATA_DIR = path.resolve(FUN_DIR, '..', 'data', 'fun');

export const DEFAULT_FIXTURE_MARKER = 'seed-test';

export function normalizeGroupScope(rawGroup) {
  const trimmed = String(rawGroup || '').trim();
  if (!trimmed) return '';
  return trimmed.includes('@') ? trimmed : `${trimmed}@g.us`;
}

export function parseCleanupArgs(argv = []) {
  const args = {
    group: '',
    apply: false,
    fixtureMarker: DEFAULT_FIXTURE_MARKER,
    jids: [],
    dbPath: '',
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
    }
  }

  args.jids = [...new Set(args.jids)];
  return args;
}

function resolveTablePrefix(db) {
  try {
    const dbs = db.prepare('PRAGMA database_list').all();
    return dbs.some((d) => d.name === 'analytics') ? 'analytics.' : '';
  } catch {
    return '';
  }
}

function tableExists(db, prefix, tableName) {
  try {
    const schema = prefix ? prefix.replace(/\.$/, '') : 'main';
    const row = db
      .prepare(`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`)
      .get(tableName);
    return Boolean(row);
  } catch {
    return false;
  }
}

/**
 * JIDs alvo da limpeza de fixtures.
 *
 * Somente duas fontes, ambas não controláveis pelo usuário final:
 *   1. `--jids` explícito do operador;
 *   2. marcas do subsistema de fixtures no ledger de moedas
 *      (`fun_coin_ledger.reason`), que só o seed/fixture escreve.
 *
 * `fun_user_profiles.raw_note` NÃO é mais seletor: a coluna é escrita pelo
 * usuário via `/perfil set`, então um usuário real poderia se auto-marcar com o
 * texto do fixture e ser apagado pelo `--apply`.
 */
export function findFixtureTargetJids(db, { scopeKey, fixtureMarker = DEFAULT_FIXTURE_MARKER, jids = [] }) {
  const prefix = resolveTablePrefix(db);
  const found = new Set(jids.map((j) => String(j).trim()).filter(Boolean));
  const marker = String(fixtureMarker || '').trim();

  if (marker && tableExists(db, prefix, 'fun_coin_ledger')) {
    const rows = db
      .prepare(
        `SELECT DISTINCT to_jid AS jid
         FROM ${prefix}fun_coin_ledger
         WHERE scope_key = ? AND (reason = ? OR reason = ?)
           AND to_jid IS NOT NULL AND to_jid != ''`
      )
      .all(scopeKey, marker, `fixture:${marker}`);
    for (const r of rows) found.add(r.jid);
  }

  return [...found].sort();
}

export function runCleanupJobTestData(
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
  const prefix = resolveTablePrefix(db);
  const targetJids = findFixtureTargetJids(db, { scopeKey, fixtureMarker: marker, jids });

  if (targetJids.length === 0) {
    return {
      mode: apply ? 'apply' : 'preview',
      scopeKey,
      targetJids: [],
      counts: {},
      deleted: {},
    };
  }

  const placeholders = targetJids.map(() => '?').join(',');
  const tables = [
    'fun_job_attempts',
    'fun_job_cooldowns',
    'fun_user_jobs',
    'fun_inventory',
    'fun_user_effects',
    'fun_user_actions',
    'fun_user_stats',
  ];

  const counts = {};
  for (const tbl of tables) {
    if (!tableExists(db, prefix, tbl)) continue;
    try {
      const cols = db.prepare(`PRAGMA ${prefix ? 'analytics.' : ''}table_info(${tbl})`).all();
      const hasScope = cols.some((c) => c.name === 'scope_key');
      const sql = hasScope
        ? `SELECT COUNT(*) AS c FROM ${prefix}${tbl} WHERE scope_key = ? AND user_jid IN (${placeholders})`
        : `SELECT COUNT(*) AS c FROM ${prefix}${tbl} WHERE user_jid IN (${placeholders})`;
      const params = hasScope ? [scopeKey, ...targetJids] : [...targetJids];
      counts[tbl] = Number(db.prepare(sql).get(...params)?.c) || 0;
    } catch {
      counts[tbl] = 0;
    }
  }

  if (!apply) {
    return {
      mode: 'preview',
      scopeKey,
      targetJids,
      counts,
      deleted: {},
    };
  }

  const deleted = db.transaction(() => {
    const out = {};
    for (const tbl of tables) {
      if (!tableExists(db, prefix, tbl)) continue;
      try {
        const cols = db.prepare(`PRAGMA ${prefix ? 'analytics.' : ''}table_info(${tbl})`).all();
        const hasScope = cols.some((c) => c.name === 'scope_key');
        const sql = hasScope
          ? `DELETE FROM ${prefix}${tbl} WHERE scope_key = ? AND user_jid IN (${placeholders})`
          : `DELETE FROM ${prefix}${tbl} WHERE user_jid IN (${placeholders})`;
        const params = hasScope ? [scopeKey, ...targetJids] : [...targetJids];
        out[tbl] = db.prepare(sql).run(...params).changes;
      } catch (e) {
        out[tbl] = `skip:${e.message}`;
      }
    }
    return out;
  })();

  return {
    mode: 'apply',
    scopeKey,
    targetJids,
    counts,
    deleted,
  };
}

function resolveDataDir() {
  if (process.env.TMB_DATA_DIR) {
    return path.resolve(String(process.env.TMB_DATA_DIR).trim());
  }
  // Mesmo override de config usado pelo runtime (`fun/config.js`): ler sempre
  // `fun/config.user.json` faria a limpeza operar num diretório diferente do que
  // o processo do bot usa.
  const configPath = String(process.env.FUN_USER_CONFIG_PATH || '').trim()
    ? path.resolve(String(process.env.FUN_USER_CONFIG_PATH).trim())
    : FUN_USER_CONFIG_PATH;
  if (fs.existsSync(configPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
      const custom = String(parsed?.dataDir ?? '').trim();
      if (custom) return path.resolve(custom);
    } catch {
      // ignore
    }
  }
  return FUN_DEFAULT_DATA_DIR;
}

const isMain =
  Boolean(process.argv[1]) && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const args = parseCleanupArgs(process.argv.slice(2));
  if (!args.group) {
    console.error('Uso: node fun/scripts/cleanup-job-test-data.mjs --group <groupJid> [--apply] [--fixture-marker seed-test] [--jids a,b] [--db path]');
    process.exit(1);
  }

  let db;
  let shouldClose = false;
  if (args.dbPath) {
    if (!fs.existsSync(args.dbPath)) {
      console.error('DB não encontrada:', args.dbPath);
      process.exit(1);
    }
    db = new Database(args.dbPath);
    shouldClose = true;
  } else {
    const dataDir = resolveDataDir();
    process.env.TMB_DATA_DIR = dataDir;
    fs.mkdirSync(dataDir, { recursive: true });
    const { initDb } = await import('../../db/index.js');
    const { getDb } = await import('../../db/context.js');
    await initDb();
    db = getDb();
  }

  try {
    const res = runCleanupJobTestData(db, args);
    console.log(`[${res.mode}] Grupo: ${res.scopeKey}`);
    console.log(`Alvos de fixture (${res.targetJids.length}):`, res.targetJids);
    console.log('Contagem:', res.counts);
    if (res.mode === 'preview') {
      console.log('[preview] Nenhuma alteração realizada. Use --apply para remover.');
    } else {
      console.log('Removido:', res.deleted);
    }
  } finally {
    if (shouldClose) db.close();
  }
}
