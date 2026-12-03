import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { ensureFunSchema } from '../fun/schema.js';
import {
  TxRollback,
  txRollback,
  resolveDb,
  runInTransaction,
  runIdempotent,
} from '../fun/db/transaction.js';
import {
  createFunStatsRepository,
  LEDGER_FLOW_TYPES,
  classifyLedgerRow,
  walletDeltaForUser,
  _resetDefaultFunStatsRepository,
} from '../fun/db/funStatsRepository.js';
import { createFunActionRepository } from '../fun/db/funActionRepository.js';
import { createFunCasinoRepository } from '../fun/db/funCasinoRepository.js';
import { createCasinoService } from '../fun/services/casinoService.js';
import { handleBingoCommand } from '../fun/commands/handlers/casino.js';
import { createFunBountyRepository } from '../fun/db/funBountyRepository.js';
import { createBountyService } from '../fun/services/bountyService.js';

await initDb();
_resetDefaultFunStatsRepository();

function uniqueScope() {
  return `120363${Date.now()}${Math.floor(Math.random() * 900 + 100)}@g.us`;
}

function createIsolatedMemoryDb() {
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS analytics`);
  return db;
}

// ─── 1. fun/db/transaction.js ───────────────────────────────

test('transaction: resolveDb aceita db direto, getter, repositório e fallback null', () => {
  const db = getDb();
  assert.equal(resolveDb(db), db);
  assert.equal(resolveDb(() => db), db);
  assert.equal(resolveDb({ getDatabase: () => db }), db);
  assert.equal(resolveDb([null, {}, { getDatabase: () => db }]), db);
  assert.equal(resolveDb([null, {}]), null);
});

test('transaction: runInTransaction, txRollback, SAVEPOINT aninhado e rollback em erro', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const scope = uniqueScope();

  // Outer tx commits, inner txRollback rolls back only inner SAVEPOINT
  const res = runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO analytics.fun_user_stats (user_jid, scope_key, coins, created_at, updated_at)
       VALUES (?, ?, 100, 1, 1)`
    ).run('u1@lid', scope);

    const inner = runInTransaction(db, () => {
      db.prepare(
        `UPDATE analytics.fun_user_stats SET coins = 999 WHERE user_jid = ? AND scope_key = ?`
      ).run('u1@lid', scope);
      return txRollback({ aborted: true });
    });
    assert.deepEqual(inner, { aborted: true });

    const row = db
      .prepare(`SELECT coins FROM analytics.fun_user_stats WHERE user_jid = ? AND scope_key = ?`)
      .get('u1@lid', scope);
    assert.equal(row.coins, 100);
    return { ok: true };
  });
  assert.deepEqual(res, { ok: true });

  // Throw inside runInTransaction rolls back all changes
  assert.throws(() => {
    runInTransaction(db, () => {
      db.prepare(
        `UPDATE analytics.fun_user_stats SET coins = 500 WHERE user_jid = ? AND scope_key = ?`
      ).run('u1@lid', scope);
      throw new Error('boom');
    });
  }, /boom/);

  const afterThrow = db
    .prepare(`SELECT coins FROM analytics.fun_user_stats WHERE user_jid = ? AND scope_key = ?`)
    .get('u1@lid', scope);
  assert.equal(afterThrow.coins, 100);

  // Stub fallback without db
  const stubRes = runInTransaction(null, () => txRollback({ ok: false, reason: 'stub' }));
  assert.deepEqual(stubRes, { ok: false, reason: 'stub' });
  assert.equal(new TxRollback('x').name, 'TxRollback');
  db.close();
});

test('transaction: runIdempotent replaya resultado sem reexecutar e não grava em rollback', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const scope = uniqueScope();
  let calls = 0;

  const r1 = runIdempotent(
    { sources: db, scopeKey: scope, operation: 'test-op', idempotencyKey: 'k-1', now: 1000 },
    () => {
      calls += 1;
      return { ok: true, count: calls };
    }
  );
  assert.deepEqual(r1, { ok: true, count: 1, replayed: false });

  const r2 = runIdempotent(
    { sources: db, scopeKey: scope, operation: 'test-op', idempotencyKey: 'k-1', now: 2000 },
    () => {
      calls += 1;
      return { ok: true, count: calls };
    }
  );
  assert.deepEqual(r2, { ok: true, count: 1, replayed: true });
  assert.equal(calls, 1);

  // Rollback via txRollback does not persist idempotency record
  const rAbort = runIdempotent(
    { sources: db, scopeKey: scope, operation: 'test-op', idempotencyKey: 'k-abort', now: 3000 },
    () => txRollback({ ok: false, reason: 'rolled-back' })
  );
  assert.deepEqual(rAbort, { ok: false, reason: 'rolled-back' });

  const row = db
    .prepare(
      `SELECT * FROM analytics.fun_economy_idempotency
       WHERE scope_key = ? AND operation = ? AND idempotency_key = ?`
    )
    .get(scope, 'test-op', 'k-abort');
  assert.equal(row, undefined);
  db.close();
});

// ─── 2. fun/schema.js migração aditiva + INSERT legado ──────

test('schema: migra flow_type em tabela legada sem a coluna e aceita INSERT de 6 colunas', () => {
  const db = createIsolatedMemoryDb();
  db.exec(`
    CREATE TABLE analytics.fun_coin_ledger (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      scope_key   TEXT    NOT NULL,
      from_jid    TEXT,
      to_jid      TEXT    NOT NULL,
      amount      INTEGER NOT NULL,
      reason      TEXT    NOT NULL DEFAULT '',
      created_at  INTEGER NOT NULL
    );
  `);
  const scope = uniqueScope();
  db.prepare(
    `INSERT INTO analytics.fun_coin_ledger (scope_key, from_jid, to_jid, amount, reason, created_at)
     VALUES (?, NULL, ?, 40, 'legacy-mint', 100)`
  ).run(scope, 'u1@lid');

  ensureFunSchema(db);

  const cols = db.prepare(`PRAGMA analytics.table_info(fun_coin_ledger)`).all();
  assert.ok(cols.some((c) => c.name === 'flow_type'));

  // Legacy 6-column INSERT still works via DEFAULT ''
  db.prepare(
    `INSERT INTO analytics.fun_coin_ledger (scope_key, from_jid, to_jid, amount, reason, created_at)
     VALUES (?, 'u1@lid', 'u2@lid', 15, 'pay', 200)`
  ).run(scope);

  const rows = db
    .prepare(`SELECT * FROM analytics.fun_coin_ledger WHERE scope_key = ? ORDER BY id ASC`)
    .all(scope);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].flow_type, '');
  assert.equal(classifyLedgerRow(rows[0]), LEDGER_FLOW_TYPES.EMISSION);
  assert.equal(classifyLedgerRow(rows[1]), LEDGER_FLOW_TYPES.TRANSFER);
  db.close();
});

// ─── 3. M1: claimDaily grava emission ──

test('M1: claimDaily grava linha daily/emission no ledger na mesma tx', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const scope = uniqueScope();
  const user = 'daily-u1@lid';
  const t0 = 1_700_000_000_000;

  const first = repo.claimDaily({
    userJid: user,
    scopeKey: scope,
    now: t0,
    rewardXp: 150,
    rewardCoins: 75,
  });
  assert.equal(first.claimed, true);
  assert.equal(first.coins, 75);

  const ledgerRows = db
    .prepare(`SELECT * FROM analytics.fun_coin_ledger WHERE scope_key = ?`)
    .all(scope);
  assert.equal(ledgerRows.length, 1);
  assert.equal(ledgerRows[0].reason, 'daily');
  assert.equal(ledgerRows[0].flow_type, LEDGER_FLOW_TYPES.EMISSION);
  assert.equal(ledgerRows[0].amount, 75);
  assert.equal(ledgerRows[0].to_jid, user);
  assert.equal(ledgerRows[0].from_jid, null);

  // Segundo claim após a janela de 24h
  const t1 = t0 + 25 * 60 * 60 * 1000;
  const second = repo.claimDaily({
    userJid: user,
    scopeKey: scope,
    now: t1,
    rewardXp: 150,
    rewardCoins: 75,
  });
  assert.equal(second.claimed, true);
  assert.equal(second.coins, 150);

  db.close();
  _resetDefaultFunStatsRepository();
});

// ─── 4. F04: agregadores semânticos (transfer, escrow, byUser, byFlow) ─

test('F04: transferência de 30 não infla emission/sink e calcula delta por usuário corretamente', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const scope = uniqueScope();
  const userA = 'a@lid';
  const userB = 'b@lid';

  // Seed balance directly without polluting ledger for isolated transfer assertion
  repo.ensureUserRow(userA, scope, 100);
  repo.ensureUserRow(userB, scope, 100);
  db.prepare(
    `UPDATE analytics.fun_user_stats SET coins = 100 WHERE user_jid = ? AND scope_key = ?`
  ).run(userA, scope);

  const tx = repo.transferCoins({
    fromJid: userA,
    toJid: userB,
    scopeKey: scope,
    amount: 30,
    now: 1000,
    reason: 'pay',
  });
  assert.equal(tx.ok, true);

  const sumA = repo.sumLedgerForUser({ userJid: userA, scopeKey: scope, since: 0 });
  assert.equal(sumA.gained, 0);
  assert.equal(sumA.lost, 30);
  assert.equal(sumA.rows[0].amount, -30);
  assert.equal(sumA.rows[0].rawAmount, 30);
  assert.equal(sumA.rows[0].flowType, LEDGER_FLOW_TYPES.TRANSFER);

  const sumB = repo.sumLedgerForUser({ userJid: userB, scopeKey: scope, since: 0 });
  assert.equal(sumB.gained, 30);
  assert.equal(sumB.lost, 0);
  assert.equal(sumB.rows[0].amount, 30);
  assert.equal(sumB.rows[0].flowType, LEDGER_FLOW_TYPES.TRANSFER);

  assert.equal(repo.biggestLossSince({ userJid: userA, scopeKey: scope, since: 0 })?.amount, 30);
  assert.equal(repo.biggestLossSince({ userJid: userB, scopeKey: scope, since: 0 }), null);

  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 0, until: 5000 });
  assert.equal(flow.minted, 0);
  assert.equal(flow.sunk, 0);
  assert.equal(flow.net, 0);
  assert.equal(flow.transfers, 30);

  assert.equal(walletDeltaForUser({ from_jid: userA, to_jid: userB, amount: 30 }, userA), -30);
  assert.equal(walletDeltaForUser({ from_jid: userA, to_jid: userB, amount: 30 }, userB), 30);

  db.close();
  _resetDefaultFunStatsRepository();
});

test('F04: aposta PvP 10+10 com payout 20 fecha escrowDelta=0 e sumLedgerByUser omite escrow', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const scope = uniqueScope();
  const userA = 'pvp-a@lid';
  const userB = 'pvp-b@lid';

  repo.ensureUserRow(userA, scope, 100);
  repo.ensureUserRow(userB, scope, 100);
  db.prepare(
    `UPDATE analytics.fun_user_stats SET coins = 50 WHERE scope_key = ?`
  ).run(scope);

  const locked = repo.escrowBet({ scopeKey: scope, aJid: userA, bJid: userB, amount: 10, now: 1000 });
  assert.equal(locked.ok, true);
  assert.equal(locked.pot, 20);

  const paid = repo.payoutBetWinner({
    scopeKey: scope,
    winnerJid: userA,
    pot: 20,
    now: 1100,
    idempotencyKey: 'bet-win-1',
  });
  assert.equal(paid.ok, true);
  assert.equal(paid.replayed, false);
  assert.equal(paid.coins, 60);

  const byUser = repo.sumLedgerByUser({ scopeKey: scope, since: 0, until: 5000 });
  assert.equal(byUser.some((u) => u.jid === 'escrow'), false);
  const recA = byUser.find((u) => u.jid === userA);
  const recB = byUser.find((u) => u.jid === userB);
  assert.equal(recA.net, 10);
  assert.equal(recB.net, -10);

  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 0, until: 5000 });
  assert.equal(flow.minted, 0);
  assert.equal(flow.sunk, 0);
  assert.equal(flow.net, 0);
  assert.equal(flow.escrowLocked, 20);
  assert.equal(flow.escrowReleased, 20);
  assert.equal(flow.escrowDelta, 0);

  const byReason = repo.sumLedgerByReason({ scopeKey: scope, since: 0, until: 5000 });
  for (const row of byReason) {
    assert.equal(row.gained, 0);
    assert.equal(row.lost, 0);
    assert.equal(row.net, 0);
    assert.equal(row.volume, 20);
  }

  db.close();
  _resetDefaultFunStatsRepository();
});

// ─── 5. F03: idempotência payoutBetWinner, refundEscrow e deleteAction ─

test('F03: payoutBetWinner e refundEscrow com idempotencyKey evitam crédito duplo', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const scope = uniqueScope();
  const userA = 'idem-a@lid';
  const userB = 'idem-b@lid';

  repo.ensureUserRow(userA, scope, 100);
  repo.ensureUserRow(userB, scope, 100);

  const p1 = repo.payoutBetWinner({
    scopeKey: scope,
    winnerJid: userA,
    pot: 50,
    now: 1000,
    idempotencyKey: 'duel-42',
  });
  const p2 = repo.payoutBetWinner({
    scopeKey: scope,
    winnerJid: userA,
    pot: 50,
    now: 1005,
    idempotencyKey: 'duel-42',
  });
  assert.equal(p1.ok, true);
  assert.equal(p1.replayed, false);
  assert.equal(p1.coins, 50);
  assert.equal(p2.ok, true);
  assert.equal(p2.replayed, true);
  assert.equal(p2.coins, 50);
  assert.equal(repo.getUserStats(userA, scope).coins, 50);

  const ref1 = repo.refundEscrow({
    scopeKey: scope,
    aJid: userA,
    bJid: userB,
    amount: 15,
    now: 2000,
    reason: 'dice-tie',
    idempotencyKey: 'tie-42',
  });
  const ref2 = repo.refundEscrow({
    scopeKey: scope,
    aJid: userA,
    bJid: userB,
    amount: 15,
    now: 2005,
    reason: 'dice-tie',
    idempotencyKey: 'tie-42',
  });
  assert.equal(ref1.ok, true);
  assert.equal(ref1.replayed, false);
  assert.equal(ref2.ok, true);
  assert.equal(ref2.replayed, true);
  assert.equal(repo.getUserStats(userA, scope).coins, 65);
  assert.equal(repo.getUserStats(userB, scope).coins, 15);

  const refundRows = db
    .prepare(
      `SELECT * FROM analytics.fun_coin_ledger
       WHERE scope_key = ? AND flow_type = ?`
    )
    .all(scope, LEDGER_FLOW_TYPES.ESCROW_REFUND);
  assert.equal(refundRows.length, 2);
  assert.equal(refundRows[0].reason, 'dice-tie');

  db.close();
  _resetDefaultFunStatsRepository();
});

test('F03: funActionRepository.deleteAction retorna boolean atômico e expõe getDatabase', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const actionRepo = createFunActionRepository({ getDatabase: () => db });
  assert.equal(typeof actionRepo.getDatabase, 'function');
  assert.equal(actionRepo.getDatabase(), db);

  const scope = uniqueScope();
  const created = actionRepo.createAction({
    scopeKey: scope,
    actionType: 'bet',
    fromJid: 'a@lid',
    toJid: 'b@lid',
    payload: { amount: 25 },
    now: 1000,
  });

  assert.equal(actionRepo.deleteAction(created.id), true);
  assert.equal(actionRepo.deleteAction(created.id), false);

  db.close();
});

// ─── 6. F04/ECON-AR-03: custódia de torneio e bingo no ledger ─────

function makeCasinoFixture() {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const actionRepo = createFunActionRepository({ getDatabase: () => db });
  const casinoRepo = createFunCasinoRepository({ getDatabase: () => db });
  const casino = createCasinoService({
    repository: repo,
    actionRepository: actionRepo,
    casinoRepository: casinoRepo,
    getDatabase: () => db,
    random: () => 0.5,
  });
  return { db, repo, actionRepo, casinoRepo, casino };
}

test('ECON-AR-03: torneio 4x20 fecha escrowDelta=0 mesmo com entrada e payout em janelas separadas', () => {
  const { db, repo, casino } = makeCasinoFixture();
  const scope = uniqueScope();
  const players = ['tourn-a@lid', 'tourn-b@lid', 'tourn-c@lid', 'tourn-d@lid'];
  for (const p of players) {
    repo.addCoins({ userJid: p, scopeKey: scope, amount: 100, now: 1000, reason: 'seed' });
  }
  const cfg = { tournamentEntryMin: 20, tournamentEntryMax: 20, tournamentSize: 4 };

  let last = null;
  players.forEach((p, i) => {
    last = casino.joinTournament({
      userJid: p,
      scopeKey: scope,
      entryFee: 20,
      funConfig: cfg,
      now: 2000 + i,
    });
    assert.equal(last.ok, true, `join ${i}: ${last.reason}`);
  });
  assert.equal(last.finished, true);
  assert.equal(last.pot, 80);
  assert.equal(last.winnerJid, players[0]);
  assert.equal(repo.getUserStats(players[0], scope).coins, 160);
  assert.equal(repo.getUserStats(players[1], scope).coins, 80);

  // Janela só com as 3 primeiras entradas (seeds fora da janela): nada foi cunhado/drenado.
  const entriesWindow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: 2002 });
  assert.equal(entriesWindow.minted, 0);
  assert.equal(entriesWindow.sunk, 0);
  assert.equal(entriesWindow.escrowLocked, 60);
  assert.equal(entriesWindow.escrowReleased, 0);
  assert.equal(entriesWindow.escrowDelta, 60);

  // Janela completa: 4 entradas travadas + payout integral do pote.
  const full = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: 5000 });
  assert.equal(full.minted, 0);
  assert.equal(full.sunk, 0);
  assert.equal(full.escrowLocked, 80);
  assert.equal(full.escrowReleased, 80);
  assert.equal(full.escrowDelta, 0);

  const entryRows = db
    .prepare(
      `SELECT reason, flow_type, from_jid, to_jid, amount FROM analytics.fun_coin_ledger
       WHERE scope_key = ? AND reason = 'tournament-entry' ORDER BY id ASC`
    )
    .all(scope);
  assert.equal(entryRows.length, 4);
  for (const row of entryRows) {
    assert.equal(row.flow_type, LEDGER_FLOW_TYPES.ESCROW_LOCK);
    assert.equal(row.to_jid, 'escrow');
    assert.equal(row.amount, 20);
    assert.ok(players.includes(String(row.from_jid)));
  }
  const winRow = db
    .prepare(
      `SELECT flow_type, from_jid, amount FROM analytics.fun_coin_ledger
       WHERE scope_key = ? AND reason = 'tournament-win'`
    )
    .get(scope);
  assert.equal(winRow.flow_type, LEDGER_FLOW_TYPES.ESCROW_PAYOUT);
  assert.equal(winRow.from_jid, 'escrow');
  assert.equal(winRow.amount, 80);

  // Resultado líquido do torneio não vira emission/sink: saldo total preservado.
  assert.equal(full.net, 0);
  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-03: bingo expirado devolve entradas como escrow_refund (lock 40 = refund 40)', () => {
  const { db, repo, casino } = makeCasinoFixture();
  const scope = uniqueScope();
  const a = 'bingo-a@lid';
  const b = 'bingo-b@lid';
  repo.addCoins({ userJid: a, scopeKey: scope, amount: 100, now: 1000, reason: 'seed' });
  repo.addCoins({ userJid: b, scopeKey: scope, amount: 100, now: 1000, reason: 'seed' });

  const cfg = {
    bingoMin: 20,
    bingoMax: 20,
    bingoSize: 4,
    bingoMinPlayers: 2,
    bingoLobbyTtlMs: 60_000,
  };
  assert.equal(casino.joinBingo({ userJid: a, scopeKey: scope, entryFee: 20, funConfig: cfg, now: 2000 }).ok, true);
  assert.equal(casino.joinBingo({ userJid: b, scopeKey: scope, entryFee: 20, funConfig: cfg, now: 2100 }).ok, true);
  assert.equal(repo.getUserStats(a, scope).coins, 80);
  assert.equal(repo.getUserStats(b, scope).coins, 80);

  // Lobby expira → refund integral das entradas
  assert.equal(casino.bingoStatus(scope, 300_000), null);
  assert.equal(repo.getUserStats(a, scope).coins, 100);
  assert.equal(repo.getUserStats(b, scope).coins, 100);

  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: 400_000 });
  assert.equal(flow.minted, 0);
  assert.equal(flow.sunk, 0);
  assert.equal(flow.escrowLocked, 40);
  assert.equal(flow.escrowReleased, 40);
  assert.equal(flow.escrowDelta, 0);

  const refundRows = db
    .prepare(
      `SELECT flow_type, from_jid, amount FROM analytics.fun_coin_ledger
       WHERE scope_key = ? AND reason = 'bingo-refund'`
    )
    .all(scope);
  assert.equal(refundRows.length, 2);
  for (const row of refundRows) {
    assert.equal(row.flow_type, LEDGER_FLOW_TYPES.ESCROW_REFUND);
    assert.equal(row.from_jid, 'escrow');
    assert.equal(row.amount, 20);
  }

  // Linhas históricas (flow_type === '') também são reconhecidas pelo reason.
  assert.equal(
    classifyLedgerRow({ from_jid: null, to_jid: a, amount: -20, reason: 'tournament-entry', flow_type: '' }),
    LEDGER_FLOW_TYPES.ESCROW_LOCK
  );
  assert.equal(
    classifyLedgerRow({ from_jid: null, to_jid: a, amount: 80, reason: 'tournament-win', flow_type: '' }),
    LEDGER_FLOW_TYPES.ESCROW_PAYOUT
  );
  assert.equal(
    classifyLedgerRow({ from_jid: null, to_jid: a, amount: 20, reason: 'bingo-refund', flow_type: '' }),
    LEDGER_FLOW_TYPES.ESCROW_REFUND
  );
  assert.equal(
    classifyLedgerRow({ from_jid: null, to_jid: a, amount: 20, reason: 'bingo-leave-refund', flow_type: '' }),
    LEDGER_FLOW_TYPES.ESCROW_REFUND
  );

  db.close();
  _resetDefaultFunStatsRepository();
});

// ─── 6b. ECON-AR-03 (loop 6): bingo lança house cut (sink) e happy bonus (emission) ───

/**
 * Fixture de bingo com `random` fixo: cartelas previsíveis e sorteio
 * determinístico. `happy` injeta o evento de happy-hour (multiplicador).
 */
function makeBingoFixture({ happy = null, random = () => 0 } = {}) {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const actionRepo = createFunActionRepository({ getDatabase: () => db });
  const casinoRepo = createFunCasinoRepository({ getDatabase: () => db });
  const deps = {
    repository: repo,
    actionRepository: actionRepo,
    casinoRepository: casinoRepo,
    getDatabase: () => db,
    random,
  };
  if (happy) {
    deps.eventRepository = {
      get: () => ({
        eventType: 'casino_happy',
        endsAt: happy.endsAt,
        multiplier: happy.multiplier,
      }),
    };
  }
  const casino = createCasinoService(deps);
  return { db, repo, casino };
}

const BINGO_CFG = {
  bingoMin: 20,
  bingoMax: 20,
  bingoSize: 4,
  bingoMinPlayers: 2,
  bingoHouseEdge: 0.05,
  bingoDrawCount: 12,
  bingoCooldownMs: 0,
};

/** Semeia saldo e coloca 2 jogadores (2x20) na sala — sem iniciar a rodada. */
function seedAndJoinTwoPlayers({ repo, casino }, { scope, players, now, funConfig = BINGO_CFG }) {
  for (const jid of players) {
    repo.addCoins({ userJid: jid, scopeKey: scope, amount: 100, now: 1000, reason: 'seed' });
  }
  const before = players.map((jid) => repo.getUserStats(jid, scope).coins);
  assert.equal(casino.joinBingo({ userJid: players[0], scopeKey: scope, entryFee: 20, funConfig, now }).ok, true);
  assert.equal(
    casino.joinBingo({ userJid: players[1], scopeKey: scope, entryFee: 20, funConfig, now: now + 1 }).ok,
    true
  );
  return { before };
}

/** Joga uma rodada de 2 jogadores (2x20) e devolve saldos e as linhas do ledger. */
function playTwoPlayerBingo({ db, repo, casino }, { scope, players, now, funConfig = BINGO_CFG }) {
  const { before } = seedAndJoinTwoPlayers({ repo, casino }, { scope, players, now, funConfig });
  const started = casino.startBingo({ userJid: players[0], scopeKey: scope, funConfig, now: now + 2 });
  assert.equal(started.ok, true, `start falhou: ${started.reason}`);
  const after = players.map((jid) => repo.getUserStats(jid, scope).coins);
  const walletDelta = after.reduce((acc, coins, i) => acc + (coins - before[i]), 0);
  const rows = db
    .prepare(
      `SELECT reason, flow_type, from_jid, to_jid, amount FROM analytics.fun_coin_ledger
       WHERE scope_key = ? ORDER BY id ASC`
    )
    .all(scope);
  return { started, before, after, walletDelta, rows };
}

test('ECON-AR-03: bingo 2x20 pagando 19 lança a casa como sink e fecha escrowDelta=0', () => {
  const fixture = makeBingoFixture();
  const { db, repo } = fixture;
  const scope = uniqueScope();
  const players = ['bingo-cut-a@lid', 'bingo-cut-b@lid'];
  const now = 2000;
  const { started, walletDelta, rows } = playTwoPlayerBingo(fixture, { scope, players, now });

  // Regra de jogo inalterada: pot 40, house edge 5% → 38 pagos (19 cada).
  assert.equal(started.refund, false);
  assert.deepEqual(started.winners.map((w) => w.payout).sort((x, y) => x - y), [19, 19]);

  // Ledger: 40 travados, 40 liberados (38 prêmio + 2 da casa) e 2 destruídos.
  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: now + 10 });
  assert.equal(flow.escrowLocked, 40);
  assert.equal(flow.escrowReleased, 40);
  assert.equal(flow.escrowDelta, 0, 'custódia fecha: nada fica preso');
  assert.equal(flow.sunk, 2, 'taxa da casa retida é sink real, não escrow preso');
  assert.equal(flow.minted, 0, 'nada foi cunhado');
  assert.equal(flow.net, -2);

  // Invariante: soma dos deltas de carteira == minted − sunk − escrowDelta.
  assert.equal(walletDelta, -2);
  assert.equal(walletDelta, flow.minted - flow.sunk - flow.escrowDelta);
  // `houseCut` do retorno é a retenção CONTABILIZADA (não o corte teórico).
  assert.equal(started.houseCut, 2);
  assert.equal(started.houseCut, flow.sunk);

  const cutRows = rows.filter((r) => r.reason === 'bingo-house-cut');
  assert.equal(cutRows.length, 1, 'exatamente uma baixa de taxa da casa');
  assert.equal(cutRows[0].flow_type, LEDGER_FLOW_TYPES.SINK);
  assert.equal(cutRows[0].from_jid, 'escrow');
  assert.equal(cutRows[0].amount, -2);

  const byReason = repo.sumLedgerByReason({ scopeKey: scope, since: 1999, until: now + 10 });
  const cut = byReason.find((r) => r.reason === 'bingo-house-cut');
  assert.equal(cut.flowType, LEDGER_FLOW_TYPES.SINK);
  assert.equal(cut.lost, 2);
  assert.equal(cut.escrowFromVolume, 2, 'baixa da custódia conta como liberação');

  // Linhas legadas (flow_type === '') reconhecidas pelo reason.
  assert.equal(
    classifyLedgerRow({ from_jid: 'escrow', to_jid: 'escrow', amount: -2, reason: 'bingo-house-cut', flow_type: '' }),
    LEDGER_FLOW_TYPES.SINK
  );
  assert.equal(
    classifyLedgerRow({ from_jid: null, to_jid: 'u@lid', amount: 2, reason: 'bingo-happy-bonus', flow_type: '' }),
    LEDGER_FLOW_TYPES.EMISSION
  );

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-03: happy-hour 1,12 (21 cada) lança o excedente como emission e não inventa sink', () => {
  const fixture = makeBingoFixture({ happy: { endsAt: 1_000_000, multiplier: 1.12 } });
  const { db, repo } = fixture;
  const scope = uniqueScope();
  const players = ['bingo-happy-a@lid', 'bingo-happy-b@lid'];
  const now = 2000;
  const { started, walletDelta, rows } = playTwoPlayerBingo(fixture, { scope, players, now });

  assert.equal(started.refund, false);
  assert.equal(started.happy, 1.12);
  assert.deepEqual(started.winners.map((w) => w.payout).sort((x, y) => x - y), [21, 21]);

  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: now + 10 });
  assert.equal(flow.escrowLocked, 40);
  assert.equal(flow.escrowReleased, 40, 'só o pote travado sai da custódia');
  assert.equal(flow.escrowDelta, 0);
  assert.equal(flow.minted, 2, 'pagamento acima do pote é moeda nova');
  assert.equal(flow.sunk, 0, 'sem retenção da casa não existe sink');

  // Carteiras: 100 − 20 + 21 = 101 em cada uma → +2 no total.
  assert.deepEqual(
    players.map((jid) => repo.getUserStats(jid, scope).coins),
    [101, 101]
  );
  assert.equal(walletDelta, 2);
  assert.equal(walletDelta, flow.minted - flow.sunk - flow.escrowDelta);
  // Happy-hour pagou o pote inteiro e mais 2 → retenção da casa é zero.
  assert.equal(started.houseCut, 0);
  assert.equal(started.houseCut, flow.sunk);

  const bonusRows = rows.filter((r) => r.reason === 'bingo-happy-bonus');
  assert.equal(bonusRows.length, 1);
  assert.equal(bonusRows[0].flow_type, LEDGER_FLOW_TYPES.EMISSION);
  assert.equal(bonusRows[0].from_jid, null);
  assert.equal(bonusRows[0].amount, 2);
  assert.equal(rows.filter((r) => r.reason === 'bingo-house-cut').length, 0);

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-03: rodada sem vencedor reembolsa sem criar sink/emission', () => {
  // Cartelas [1..9] nos dois jogadores; sorteados 10..14 → ninguém fecha linha.
  let calls = 0;
  const drawnSeq = [0.3, 0.32, 0.33, 0.34, 0.35];
  const random = () => {
    calls += 1;
    return calls <= 18 ? 0 : drawnSeq[(calls - 19) % drawnSeq.length];
  };
  const fixture = makeBingoFixture({ random });
  const { db, repo } = fixture;
  const scope = uniqueScope();
  const players = ['bingo-none-a@lid', 'bingo-none-b@lid'];
  const now = 2000;
  const { started, walletDelta, rows } = playTwoPlayerBingo(fixture, {
    scope,
    players,
    now,
    funConfig: { ...BINGO_CFG, bingoDrawCount: 5 },
  });

  assert.equal(started.refund, true, 'sem vencedor → reembolso');
  assert.deepEqual(started.drawn, [10, 11, 12, 13, 14]);
  assert.deepEqual(
    players.map((jid) => repo.getUserStats(jid, scope).coins),
    [100, 100],
    'entrada devolvida integralmente'
  );

  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: now + 10 });
  assert.equal(flow.escrowLocked, 40);
  assert.equal(flow.escrowReleased, 40);
  assert.equal(flow.escrowDelta, 0);
  assert.equal(flow.minted, 0);
  assert.equal(flow.sunk, 0);
  assert.equal(walletDelta, 0);
  assert.equal(walletDelta, flow.minted - flow.sunk - flow.escrowDelta);
  assert.equal(started.houseCut, 0, 'reembolso integral não retém nada');
  assert.equal(started.houseCut, flow.sunk);
  assert.equal(rows.filter((r) => r.reason === 'bingo-house-cut').length, 0);
  assert.equal(rows.filter((r) => r.reason === 'bingo-happy-bonus').length, 0);

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-03: pote pago integralmente (house edge 0) não gera lançamento de corte', () => {
  const fixture = makeBingoFixture();
  const { db, repo } = fixture;
  const scope = uniqueScope();
  const players = ['bingo-nocut-a@lid', 'bingo-nocut-b@lid'];
  const now = 2000;
  const { started, walletDelta, rows } = playTwoPlayerBingo(fixture, {
    scope,
    players,
    now,
    funConfig: { ...BINGO_CFG, bingoHouseEdge: 0 },
  });

  assert.equal(started.refund, false);
  assert.deepEqual(started.winners.map((w) => w.payout).sort((x, y) => x - y), [20, 20]);
  const flow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 1999, until: now + 10 });
  assert.equal(flow.escrowLocked, 40);
  assert.equal(flow.escrowReleased, 40);
  assert.equal(flow.escrowDelta, 0);
  assert.equal(flow.minted, 0);
  assert.equal(flow.sunk, 0, 'sem sobra não pode existir baixa de corte');
  assert.equal(walletDelta, 0);
  assert.equal(started.houseCut, 0, 'pote pago integralmente não retém nada');
  assert.equal(started.houseCut, flow.sunk);
  assert.equal(rows.filter((r) => r.reason === 'bingo-house-cut').length, 0);

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-03: anúncio do /bingo mostra só a retenção efetiva da casa', async () => {
  // O handler inicia a sala com `Date.now()`: o lobby precisa estar vigente.
  const baseNow = Date.now();
  const play = async (fixture, { players, now, funConfig = BINGO_CFG }) => {
    const scope = uniqueScope();
    seedAndJoinTwoPlayers(fixture, { scope, players, now, funConfig });
    const replies = [];
    await handleBingoCommand({
      userJid: players[0],
      scopeKey: scope,
      casinoService: fixture.casino,
      achievementService: null,
      funConfig: { ...funConfig, prefix: '/', achievementsEnabled: false },
      getContactDisplayName: () => '',
      reply: async (text) => replies.push(text),
      args: ['start'],
    });
    return { scope, text: replies.at(-1) || '' };
  };

  // 1) 2x20 pagando 19 → casa fica com 2 (corte efetivo) e o texto anuncia.
  const normal = await play(makeBingoFixture(), {
    players: ['bingo-msg-a@lid', 'bingo-msg-b@lid'],
    now: baseNow,
  });
  assert.ok(normal.text.includes('Pot *40*'), normal.text);
  assert.ok(normal.text.includes('casa *2*'), 'corte efetivo de 2 aparece no anúncio');
  assert.equal(normal.text.includes('happy'), false);

  // 2) happy 1,12 pagando 21+21 → casa não retém nada: sem "casa" no anúncio.
  const happy = await play(makeBingoFixture({ happy: { endsAt: baseNow + 60_000, multiplier: 1.12 } }), {
    players: ['bingo-msg-c@lid', 'bingo-msg-d@lid'],
    now: baseNow,
  });
  assert.ok(happy.text.includes('Pot *40*'), happy.text);
  assert.ok(happy.text.includes('happy ×1.12'));
  assert.equal(happy.text.includes('casa'), false, 'corte teórico não pode ser anunciado');

  // 3) Reembolso integral → retenção zero e nenhuma menção a casa.
  let calls = 0;
  const drawnSeq = [0.3, 0.32, 0.33, 0.34, 0.35];
  const refundRandom = () => {
    calls += 1;
    return calls <= 18 ? 0 : drawnSeq[(calls - 19) % drawnSeq.length];
  };
  const refund = await play(makeBingoFixture({ random: refundRandom }), {
    players: ['bingo-msg-e@lid', 'bingo-msg-f@lid'],
    now: baseNow,
    funConfig: { ...BINGO_CFG, bingoDrawCount: 5 },
  });
  assert.ok(refund.text.includes('entrada devolvida'), refund.text);
  assert.equal(refund.text.includes('casa'), false);

  _resetDefaultFunStatsRepository();
});

// ─── 7. M1/ECON-AR-10: dailyLedgerSince em summarizeLedgerByFlow ───

test('ECON-AR-10: summarizeLedgerByFlow expõe dailyLedgerSince fora da janela consultada', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const scope = uniqueScope();
  const user = 'daily-since@lid';
  const t0 = 1_700_000_000_000;
  const t1 = t0 + 25 * 60 * 60 * 1000;

  repo.claimDaily({ userJid: user, scopeKey: scope, now: t0, rewardXp: 10, rewardCoins: 75 });
  repo.claimDaily({ userJid: user, scopeKey: scope, now: t1, rewardXp: 10, rewardCoins: 75 });

  // Janela que não contém nenhuma linha 'daily', mas o ledger do escopo contém.
  const emptyWindow = repo.summarizeLedgerByFlow({ scopeKey: scope, since: t1 + 1, until: t1 + 2 });
  assert.equal(emptyWindow.minted, 0);
  assert.equal(emptyWindow.dailyLedgerSince, t0);

  const full = repo.summarizeLedgerByFlow({ scopeKey: scope, since: 0, until: t1 + 1 });
  assert.equal(full.minted, 150);
  assert.equal(full.dailyLedgerSince, t0);

  // Escopo sem ledger de daily → null (não 0/undefined).
  const otherScope = uniqueScope();
  assert.equal(repo.summarizeLedgerByFlow({ scopeKey: otherScope }).dailyLedgerSince, null);
  assert.equal(repo.summarizeLedgerByFlow({}).dailyLedgerSince, null);

  db.close();
  _resetDefaultFunStatsRepository();
});

// ─── 8. F04: bounty é custódia (escrow) + taxa, não emission de prêmio ───

test('F04: bounty separa taxa (sink) do prêmio em custódia e paga via escrow', () => {
  const db = createIsolatedMemoryDb();
  ensureFunSchema(db);
  const repo = createFunStatsRepository({ getDatabase: () => db });
  repo._resetSchemaFlag();
  const bountyRepo = createFunBountyRepository({ getDatabase: () => db });
  const service = createBountyService({ bountyRepository: bountyRepo, statsRepository: repo });

  const scope = uniqueScope();
  const issuer = 'bounty-issuer@lid';
  const hunter = 'bounty-hunter@lid';
  const target = 'bounty-target@lid';
  const t0 = 1_700_000_000_000;

  repo.addCoins({ userJid: issuer, scopeKey: scope, amount: 100, now: t0 - 10_000, reason: 'seed' });

  const created = service.createBounty({
    scopeKey: scope,
    issuerJid: issuer,
    targetJid: target,
    amount: 100,
    now: t0,
  });
  assert.equal(created.ok, true);
  assert.equal(created.totalCharged, 100);
  assert.equal(created.underworldFee, 20);
  assert.equal(repo.getUserStats(issuer, scope).coins, 0, 'contratante paga o valor cheio');

  const afterCreate = repo.summarizeLedgerByFlow({ scopeKey: scope, since: t0 - 1, until: t0 + 1 });
  assert.equal(afterCreate.minted, 0, 'criar bounty não emite moeda');
  assert.equal(afterCreate.sunk, 20, 'apenas a taxa de 20% é sink real');
  assert.equal(afterCreate.escrowLocked, 80, 'prêmio líquido fica em custódia');
  assert.equal(afterCreate.escrowDelta, 80);

  // Claim do caçador: pagamento libera custódia (não emission).
  const claim = service.claimOnAssault({
    scopeKey: scope,
    hunterJid: hunter,
    targetJid: target,
    stolenCoins: 50,
    now: t0 + 1000,
  });
  assert.equal(claim.claimed, true);
  assert.equal(repo.getUserStats(hunter, scope).coins, claim.rewardAmount);

  const afterClaim = repo.summarizeLedgerByFlow({ scopeKey: scope, since: t0 - 1, until: t0 + 2000 });
  assert.equal(afterClaim.minted, 0, 'prêmio não pode contar como emission');
  assert.equal(afterClaim.sunk, 20);
  assert.equal(afterClaim.escrowReleased, claim.rewardAmount);
  assert.equal(afterClaim.escrowDelta, 80 - claim.rewardAmount);

  // Cancelamento devolve o restante da custódia (sem recriar a taxa).
  const created2 = service.createBounty({
    scopeKey: scope,
    issuerJid: issuer,
    targetJid: target,
    amount: 100,
    now: t0 + 3000,
  });
  // issuer precisa de saldo: recompõe fora do ledger de interesse (janela separada)
  assert.equal(created2.ok, false, 'sem saldo não cria bounty');
  repo.addCoins({ userJid: issuer, scopeKey: scope, amount: 100, now: t0 + 4000, reason: 'seed' });
  const created3 = service.createBounty({
    scopeKey: scope,
    issuerJid: issuer,
    targetJid: target,
    amount: 100,
    now: t0 + 5000,
  });
  assert.equal(created3.ok, true);
  const refund = service.cancelBounty({
    scopeKey: scope,
    bountyId: created3.bounty.id,
    userJid: issuer,
    now: t0 + 6000,
  });
  assert.equal(refund.ok, true);
  assert.equal(refund.refunded, 80, 'reembolso é o líquido (taxa de 20% retida)');
  assert.equal(repo.getUserStats(issuer, scope).coins, 80);

  const afterCancel = repo.summarizeLedgerByFlow({ scopeKey: scope, since: t0 + 4999, until: t0 + 6001 });
  assert.equal(afterCancel.minted, 0);
  assert.equal(afterCancel.sunk, 20);
  assert.equal(afterCancel.escrowLocked, 80);
  assert.equal(afterCancel.escrowReleased, 80);
  assert.equal(afterCancel.escrowDelta, 0, 'custódia fecha após reembolso');

  db.close();
  _resetDefaultFunStatsRepository();
});
