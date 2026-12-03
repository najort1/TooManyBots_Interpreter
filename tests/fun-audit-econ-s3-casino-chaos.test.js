import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { ensureFunSchema } from '../fun/schema.js';
import { createFunStatsRepository, _resetDefaultFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunActionRepository } from '../fun/db/funActionRepository.js';
import { createFunEventRepository } from '../fun/db/funEventRepository.js';
import { createFunCasinoRepository } from '../fun/db/funCasinoRepository.js';
import { createCasinoService } from '../fun/services/casinoService.js';
import { createGameService } from '../fun/services/gameService.js';
import { createChaosEventService } from '../fun/services/chaosEventService.js';
import { handleRankCasinoCommand } from '../fun/commands/handlers/casino.js';
import { renderLeaderboardPng } from '../fun/formatters/rankCardImage.js';

await initDb();
_resetDefaultFunStatsRepository();

let seq = 0;
function uniqueJid(prefix = '5511') {
  seq += 1;
  return `${prefix}${String(Date.now()).slice(-6)}${String(seq).padStart(3, '0')}@s.whatsapp.net`;
}

function uniqueGroup() {
  seq += 1;
  return `120363${String(Date.now()).slice(-8)}${String(seq).padStart(3, '0')}@g.us`;
}

function makeRepos() {
  const repository = createFunStatsRepository({ getDatabase: getDb });
  const actionRepository = createFunActionRepository({ getDatabase: getDb });
  const casinoRepository = createFunCasinoRepository({ getDatabase: getDb });
  return { repository, actionRepository, casinoRepository };
}

test('F03: acceptDiceDuel rollback completo quando falha na 2a escrita (payoutBetWinner)', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const a = uniqueJid('5511');
  const b = uniqueJid('5521');
  const now = 1_700_000_000_000;

  repository.addCoins({ userJid: a, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: b, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const faultyRepo = {
    ...repository,
    payoutBetWinner() {
      throw new Error('INJECTED_PAYOUT_FAILURE');
    },
  };

  const seqRandom = (() => {
    const vals = [0.9, 0.1]; // aRoll=19, bRoll=3 (sem empate)
    let i = 0;
    return () => vals[i++ % vals.length];
  })();

  const casino = createCasinoService({
    repository: faultyRepo,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: seqRandom,
  });

  const prop = casino.proposeDiceDuel({ fromJid: a, toJid: b, scopeKey: scope, amount: 40, now });
  assert.equal(prop.ok, true);

  assert.throws(() => {
    casino.acceptDiceDuel({ userJid: b, scopeKey: scope, now: now + 1000 });
  }, /INJECTED_PAYOUT_FAILURE/);

  // Rollback completo: saldos intactos e ação pendente restaurada
  assert.equal(repository.getUserStats(a, scope).coins, 100);
  assert.equal(repository.getUserStats(b, scope).coins, 100);
  const pending = actionRepository.getLatestIncoming({ scopeKey: scope, toJid: b, now: now + 1000 });
  assert.ok(pending, 'ação pendente deve ser restaurada no rollback');
  assert.equal(casinoRepository.getStats(a, scope).games, 0);
  assert.equal(casinoRepository.getStats(b, scope).games, 0);
});

test('F03: joinTournament rollback completo quando falha na 2a escrita (saveTournament)', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const a = uniqueJid('5511');
  const now = 1_700_000_010_000;

  repository.addCoins({ userJid: a, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const faultyCasinoRepo = {
    ...casinoRepository,
    saveTournament() {
      throw new Error('INJECTED_SAVE_TOURNAMENT_FAILURE');
    },
  };

  const casino = createCasinoService({
    repository,
    actionRepository,
    casinoRepository: faultyCasinoRepo,
    getDatabase: getDb,
  });

  assert.throws(() => {
    casino.joinTournament({ userJid: a, scopeKey: scope, entryFee: 25, now });
  }, /INJECTED_SAVE_TOURNAMENT_FAILURE/);

  assert.equal(repository.getUserStats(a, scope).coins, 100);
  assert.equal(casinoRepository.getOpenTournament(scope), null);
});

test('F03: settleBingo (startBingo) rollback completo quando falha na 2a escrita (recordStats)', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const a = uniqueJid('5511');
  const b = uniqueJid('5521');
  const now = 1_700_000_020_000;

  repository.addCoins({ userJid: a, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: b, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const cleanCasino = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
  });

  assert.equal(cleanCasino.joinBingo({ userJid: a, scopeKey: scope, entryFee: 20, now }).ok, true);
  assert.equal(cleanCasino.joinBingo({ userJid: b, scopeKey: scope, entryFee: 20, now: now + 100 }).ok, true);
  assert.equal(repository.getUserStats(a, scope).coins, 80);
  assert.equal(repository.getUserStats(b, scope).coins, 80);

  const faultyCasinoRepo = {
    ...casinoRepository,
    recordStats() {
      throw new Error('INJECTED_BINGO_STATS_FAILURE');
    },
  };

  const faultyCasino = createCasinoService({
    repository,
    actionRepository,
    casinoRepository: faultyCasinoRepo,
    getDatabase: getDb,
  });

  assert.throws(() => {
    faultyCasino.startBingo({ userJid: a, scopeKey: scope, now: now + 200 });
  }, /INJECTED_BINGO_STATS_FAILURE/);

  // Rollback completo: nem payout parcial nem remoção da sala persistiram
  assert.equal(repository.getUserStats(a, scope).coins, 80);
  assert.equal(repository.getUserStats(b, scope).coins, 80);
  const room = cleanCasino.bingoStatus(scope, now + 200);
  assert.ok(room, 'sala de bingo deve continuar aberta após rollback');
  assert.equal(room.players.length, 2);
});

test('F03: acceptBet rollback completo quando falha na 2a escrita (payoutBetWinner)', () => {
  const { repository, actionRepository } = makeRepos();
  const scope = uniqueGroup();
  const a = uniqueJid('5511');
  const b = uniqueJid('5521');
  const now = 1_700_000_030_000;

  repository.addCoins({ userJid: a, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: b, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const faultyRepo = {
    ...repository,
    payoutBetWinner() {
      throw new Error('INJECTED_BET_PAYOUT_FAILURE');
    },
  };

  const game = createGameService({
    repository: faultyRepo,
    actionRepository,
    random: () => 0.2,
  });

  const prop = game.proposeBet({ fromJid: a, toJid: b, scopeKey: scope, amount: 30, choice: 'cara', now });
  assert.equal(prop.ok, true);

  assert.throws(() => {
    game.acceptBet({ userJid: b, scopeKey: scope, now: now + 1000 });
  }, /INJECTED_BET_PAYOUT_FAILURE/);

  assert.equal(repository.getUserStats(a, scope).coins, 100);
  assert.equal(repository.getUserStats(b, scope).coins, 100);
  const pending = actionRepository.getLatestIncoming({ scopeKey: scope, toJid: b, now: now + 1000 });
  assert.ok(pending, 'aposta pendente deve ser restaurada no rollback');
});

test('F03: transferência da Purga faz rollback e mantém Maps inalterados se falhar na 2a escrita', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_040_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now, reason: 'seed' });

  let addCalls = 0;
  const faultyRepo = {
    ...repository,
    addCoins(args) {
      addCalls += 1;
      if (args.reason === 'crime-win') {
        throw new Error('INJECTED_PURGA_CREDIT_FAILURE');
      }
      return repository.addCoins(args);
    },
  };

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const chaos = createChaosEventService({
    repository: faultyRepo,
    eventRepository,
    random: () => 0.0, // garante sucesso do assalto sem defesa
  });

  const cfg = { chaosEventDefenseEnabled: false, chaosEventAssaultCooldownMs: 0 };
  chaos.tryStartEvent(scope, cfg, now, { force: true });
  chaos.registerActivity(scope, vic, now - 1000);

  const res = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 50,
    funConfig: cfg,
    now,
  });

  assert.equal(addCalls >= 1, true);
  assert.equal(res.stolen, 0);
  assert.equal(res.error, true);
  // Saldos devem estar intactos após rollback
  assert.equal(repository.getUserStats(vic, scope).coins, 100);
  assert.equal(repository.getUserStats(atk, scope).coins, 100);
  // Maps de leaderboard não devem ter sido mutados
  const lb = chaos.getEventLeaderboard(scope);
  assert.equal(lb.attackers.length, 0);
  assert.equal(lb.victims.length, 0);

  // Vítima também não deve ter sido marcada como robbedSinceMessage (2º assalto com repo saudável deve conseguir prosseguir)
  const healthyChaos = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.0,
  });
  healthyChaos.registerActivity(scope, vic, now - 1000);
  const followUp = healthyChaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 10,
    funConfig: cfg,
    now: now + 1000,
  });
  assert.equal(followUp.ok, true);
  assert.equal(followUp.stolen, 10);
});

test('M2: lucro líquido real (won - wagered) em stats, leaderboard, la partage, push e jackpot', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const now = 1_700_000_050_000;

  // Caso 1: aposta 10 retorno 20 -> profit = +10
  const u1 = uniqueJid('5511');
  repository.addCoins({ userJid: u1, scopeKey: scope, amount: 100, now, reason: 'seed' });
  // spinWheel(random) = floor(random() * 37); 1/37 -> ball=1 (vermelho)
  const cWin = createCasinoService({ repository, actionRepository, casinoRepository, getDatabase: getDb, random: () => 1 / 37 });
  const r1 = cWin.playRoulette({
    userJid: u1,
    scopeKey: scope,
    amount: 10,
    choice: { type: 'color', value: 'red' },
    funConfig: { jackpotRate: 0, rouletteCooldownMs: 0 },
    now,
  });
  assert.equal(r1.win, true);
  assert.equal(r1.payout, 20);
  assert.equal(casinoRepository.getStats(u1, scope).profit, 10);

  // Caso 2: derrota 10 -> profit = -10
  const u2 = uniqueJid('5512');
  repository.addCoins({ userJid: u2, scopeKey: scope, amount: 100, now, reason: 'seed' });
  // ball=2 (preto), aposta em red -> derrota
  const cLose = createCasinoService({ repository, actionRepository, casinoRepository, getDatabase: getDb, random: () => 2 / 37 });
  const r2 = cLose.playRoulette({
    userJid: u2,
    scopeKey: scope,
    amount: 10,
    choice: { type: 'color', value: 'red' },
    funConfig: { jackpotRate: 0, rouletteCooldownMs: 0 },
    now,
  });
  assert.equal(r2.win, false);
  assert.equal(r2.payout, 0);
  assert.equal(casinoRepository.getStats(u2, scope).profit, -10);

  // Caso 3: la partage (ball=0 em aposta de cor) aposta 10 retorno 5 -> profit = -5
  const u3 = uniqueJid('5513');
  repository.addCoins({ userJid: u3, scopeKey: scope, amount: 100, now, reason: 'seed' });
  const cLp = createCasinoService({ repository, actionRepository, casinoRepository, getDatabase: getDb, random: () => 0 });
  const r3 = cLp.playRoulette({
    userJid: u3,
    scopeKey: scope,
    amount: 10,
    choice: { type: 'color', value: 'red' },
    funConfig: { jackpotRate: 0, rouletteCooldownMs: 0 },
    now,
  });
  assert.equal(r3.laPartage, true);
  assert.equal(r3.payout, 5);
  assert.equal(casinoRepository.getStats(u3, scope).profit, -5);
  assert.equal(casinoRepository.getStats(u3, scope).lost, 5);

  // Caso 4: blackjack natural push -> profit = 0
  const u4 = uniqueJid('5514');
  repository.addCoins({ userJid: u4, scopeKey: scope, amount: 100, now, reason: 'seed' });
  // drawCard = 1 + floor(random() * 13); 0 -> 1 (A), 0.7 -> 10 (10)
  const bjVals = [0, 0.7, 0, 0.7];
  let bjIdx = 0;
  const cBj = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: () => bjVals[bjIdx++ % bjVals.length],
  });
  const r4 = cBj.startBlackjack({
    userJid: u4,
    scopeKey: scope,
    amount: 10,
    funConfig: { jackpotRate: 0, blackjackCooldownMs: 0 },
    now,
  });
  assert.equal(r4.done, true);
  assert.equal(r4.result, 'push');
  assert.equal(casinoRepository.getStats(u4, scope).profit, 0);

  // Caso 5: jackpot 100 (wagered: 0, won: 100) -> profit = +100
  const u5 = uniqueJid('5515');
  casinoRepository.recordStats({ userJid: u5, scopeKey: scope, wagered: 0, won: 100, games: 0, now });
  assert.equal(casinoRepository.getStats(u5, scope).profit, 100);

  // Leaderboard ordenado por profit DESC
  const lb = cWin.rankCasino(scope, 10);
  assert.deepEqual(
    lb.map((x) => [x.userJid, x.profit]),
    [
      [u5, 100],
      [u1, 10],
      [u4, 0],
      [u3, -5],
      [u2, -10],
    ]
  );
});

test('M3: jackpotRate: 0 com aposta 100 contribui 0 ao jackpot', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const u = uniqueJid('5511');
  const now = 1_700_000_060_000;

  repository.addCoins({ userJid: u, scopeKey: scope, amount: 500, now, reason: 'seed' });
  const casino = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: () => 0.5,
  });

  const res = casino.playRoulette({
    userJid: u,
    scopeKey: scope,
    amount: 100,
    choice: { type: 'color', value: 'vermelho' },
    funConfig: { jackpotRate: 0, rouletteCooldownMs: 0 },
    now,
  });

  assert.equal(res.ok, true);
  assert.equal(res.jackpotCut, 0);
  assert.equal(casinoRepository.getJackpot(scope).pot, 0);
});

test('F10: crash e blackjack expirados registram perda exatamente 1x mesmo se limpeza rodar 2x', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const uCrash = uniqueJid('5511');
  const uBj = uniqueJid('5521');
  const now = 1_700_000_070_000;

  repository.addCoins({ userJid: uCrash, scopeKey: scope, amount: 200, now, reason: 'seed' });
  repository.addCoins({ userJid: uBj, scopeKey: scope, amount: 200, now, reason: 'seed' });

  // Evita natural blackjack (cartas 5 e 6)
  const casino = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: () => 0.35,
  });

  const sc = casino.startCrash({
    userJid: uCrash,
    scopeKey: scope,
    amount: 25,
    funConfig: { crashCooldownMs: 0, crashTtlMs: 10_000, jackpotRate: 0 },
    now,
  });
  assert.equal(sc.ok, true);

  const sb = casino.startBlackjack({
    userJid: uBj,
    scopeKey: scope,
    amount: 30,
    funConfig: { blackjackCooldownMs: 0, jackpotRate: 0 },
    now,
  });
  assert.equal(sb.ok, true);
  assert.equal(sb.done, false);

  const afterExpiry = now + 600_000;
  // 1a limpeza
  const settled1 = casinoRepository.purgeExpiredSessions(afterExpiry);
  assert.equal(settled1, 2);
  // 2a limpeza (idempotente — não duplica!)
  const settled2 = casinoRepository.purgeExpiredSessions(afterExpiry + 1000);
  assert.equal(settled2, 0);

  const crashStats = casinoRepository.getStats(uCrash, scope);
  assert.equal(crashStats.games, 1);
  assert.equal(crashStats.wagered, 25);
  assert.equal(crashStats.won, 0);
  assert.equal(crashStats.lost, 25);
  assert.equal(crashStats.profit, -25);

  const bjStats = casinoRepository.getStats(uBj, scope);
  assert.equal(bjStats.games, 1);
  assert.equal(bjStats.wagered, 30);
  assert.equal(bjStats.won, 0);
  assert.equal(bjStats.lost, 30);
  assert.equal(bjStats.profit, -30);
});

test('F11: roleta e slot com jackpot ganho retornam coins já incluindo o prêmio do jackpot', () => {
  const { repository, actionRepository, casinoRepository } = makeRepos();
  const scope = uniqueGroup();
  const now = 1_700_000_080_000;

  // Roleta: random=0.001 -> ball=0, charm/jackpot hit (0.001 <= 0.008)
  const u1 = uniqueJid('5511');
  repository.addCoins({ userJid: u1, scopeKey: scope, amount: 100, now, reason: 'seed' });
  casinoRepository.addJackpot(scope, 250, now);

  const cRoulette = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: () => 0.001,
  });

  const r1 = cRoulette.playRoulette({
    userJid: u1,
    scopeKey: scope,
    amount: 10,
    choice: { type: 'number', value: 17 },
    funConfig: { jackpotRate: 0, jackpotMinHit: 50, rouletteCooldownMs: 0 },
    now,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.jackpotHit, 250);
  assert.equal(r1.coins, 100 - 10 + 250);
  assert.equal(r1.coins, repository.getUserStats(u1, scope).coins);

  // Slot: random=0.001 -> reels=['🍒','🍒','🍒'] (3x => payout=30) + jackpotHit=300
  const u2 = uniqueJid('5512');
  repository.addCoins({ userJid: u2, scopeKey: scope, amount: 100, now, reason: 'seed' });
  casinoRepository.addJackpot(scope, 300, now);

  const cSlot = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: getDb,
    random: () => 0.001,
  });

  const r2 = cSlot.playSlot({
    userJid: u2,
    scopeKey: scope,
    amount: 10,
    funConfig: { jackpotRate: 0, jackpotMinHit: 50, slotCooldownMs: 0 },
    now,
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.payout, 30);
  assert.equal(r2.jackpotHit, 300);
  assert.equal(r2.coins, 100 - 10 + 30 + 300);
  assert.equal(r2.coins, repository.getUserStats(u2, scope).coins);
});

test('F17: usuário ativo apenas no grupo B continua protegido na Purga do grupo A após limpar cache', () => {
  const { repository } = makeRepos();
  const groupA = uniqueGroup();
  const groupB = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_090_000;

  repository.addCoins({ userJid: atk, scopeKey: groupA, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: groupA, amount: 100, now, reason: 'seed' });

  // Registra atividade recente APENAS no grupo B (tanto em conversation_events quanto em memória)
  const db = getDb();
  db.prepare(`
    INSERT INTO analytics.conversation_events (occurred_at, event_type, direction, jid, flow_path, message_text, metadata)
    VALUES (?, 'message', 'incoming', ?, ?, '', ?)
  `).run(now - 5_000, vic, groupB, JSON.stringify({ scopeKey: groupB }));

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const chaos = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.0,
  });

  const cfg = {
    chaosEventDefenseEnabled: false,
    chaosEventAssaultCooldownMs: 0,
    chaosEventActivityWindowMs: 3 * 60_000,
  };
  chaos.tryStartEvent(groupA, cfg, now, { force: true });
  chaos.registerActivity(groupB, vic, now - 5_000);

  // Nova instância simula cache em memória limpo (ex.: restart), mantendo apenas DB
  const chaosAfterRestart = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.0,
  });

  const res = chaosAfterRestart.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: groupA,
    amount: 50,
    funConfig: cfg,
    now,
  });

  assert.equal(res.ok, false);
  assert.equal(res.reason, 'inactive-target');
  assert.equal(res.activityState, 'inactive', 'atividade em outro grupo não comprova presença');
  assert.equal(res.activitySource, 'other-scope-activity');
  assert.equal(repository.getUserStats(vic, groupA).coins, 100);
});

// ─── ECON-AR-01 (F03): Purga preserva desafio pendente até o commit ───

test('ECON-AR-01: rollback na liquidação da Purga preserva o desafio e o próximo tick liquida 1x', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_100_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const db = getDb();
  db.exec('DROP TRIGGER IF EXISTS analytics.trg_purga_ledger_abort');

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const chaos = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.01,
  });
  const cfg = {
    chaosEventDefenseEnabled: true,
    chaosEventDefenseTimeoutMs: 4000,
    chaosEventDefenseDeliveryGraceMs: 0,
    chaosEventAssaultCooldownMs: 0,
    chaosEventNoWeaponSuccess: 1.0,
  };
  chaos.tryStartEvent(scope, cfg, now, { force: true });
  chaos.registerActivity(scope, vic, now - 1000); // fail-closed: alvo precisa de atividade comprovada

  const pending = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 40,
    funConfig: cfg,
    now: now + 1000,
  });
  assert.equal(pending.success, 'pending');
  const hard = pending.challenge.hardExpiresAt;

  // Falha injetada no ledger: a transferência da Purga dá rollback.
  db.exec(`
    CREATE TRIGGER analytics.trg_purga_ledger_abort
    BEFORE INSERT ON fun_coin_ledger
    BEGIN SELECT RAISE(ABORT, 'INJECTED_PURGA_LEDGER_FAILURE'); END;
  `);

  const failed = chaos.processExpiredChallenges(scope, hard + 1);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].error, true);
  assert.equal(failed[0].ok, false);
  assert.equal(failed[0].stolen, 0);
  // Nada de saldo transferido e nenhum anúncio de roubo (error sinalizado ao tick).
  assert.equal(repository.getUserStats(atk, scope).coins, 100);
  assert.equal(repository.getUserStats(vic, scope).coins, 100);
  assert.equal(chaos.getEventLeaderboard(scope).attackers.length, 0);
  assert.equal(chaos.getEventLeaderboard(scope).victims.length, 0);
  // O desafio NÃO foi descartado antes do commit.
  const stillPending = chaos.getPendingChallenge(scope, vic, hard + 1);
  assert.ok(stillPending, 'desafio deve continuar pendente após rollback');
  assert.equal(stillPending.attackerJid, atk);

  // Segundo tick ainda com o banco quebrado: continua preservado (sem perder a liquidação).
  const failedAgain = chaos.processExpiredChallenges(scope, hard + 2);
  assert.equal(failedAgain.length, 1);
  assert.equal(failedAgain[0].error, true);
  assert.ok(chaos.getPendingChallenge(scope, vic, hard + 2));

  // Banco recuperado → o próximo tick liquida exatamente uma vez.
  db.exec('DROP TRIGGER IF EXISTS analytics.trg_purga_ledger_abort');
  const settled = chaos.processExpiredChallenges(scope, hard + 3);
  assert.equal(settled.length, 1);
  assert.equal(settled[0].stolen, 40);
  assert.equal(settled[0].error, false);
  assert.equal(repository.getUserStats(atk, scope).coins, 140);
  assert.equal(repository.getUserStats(vic, scope).coins, 60);
  assert.equal(chaos.getEventLeaderboard(scope).attackers.length, 1);

  // Ticks seguintes não roubam de novo.
  assert.equal(chaos.processExpiredChallenges(scope, hard + 60_000).length, 0);
  assert.equal(repository.getUserStats(atk, scope).coins, 140);
  assert.equal(repository.getUserStats(vic, scope).coins, 60);
});

test('ECON-AR-01: resolveChallenge com falha de transferência mantém desafio e não marca defesa', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_110_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const db = getDb();
  db.exec('DROP TRIGGER IF EXISTS analytics.trg_purga_resolve_abort');

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const chaos = createChaosEventService({ repository, eventRepository, random: () => 0.01 });
  const cfg = {
    chaosEventDefenseEnabled: true,
    chaosEventDefenseTimeoutMs: 4000,
    chaosEventDefenseDeliveryGraceMs: 0,
    chaosEventAssaultCooldownMs: 0,
    chaosEventNoWeaponSuccess: 1.0,
  };
  chaos.tryStartEvent(scope, cfg, now, { force: true });
  chaos.registerActivity(scope, vic, now - 1000); // fail-closed: alvo precisa de atividade comprovada

  const pending = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 30,
    funConfig: cfg,
    now: now + 1000,
  });
  assert.equal(pending.success, 'pending');

  db.exec(`
    CREATE TRIGGER analytics.trg_purga_resolve_abort
    BEFORE INSERT ON fun_coin_ledger
    BEGIN SELECT RAISE(ABORT, 'INJECTED_PURGA_RESOLVE_FAILURE'); END;
  `);

  // Resposta errada do alvo: deveria roubar, mas a liquidação falha.
  const failed = chaos.resolveChallenge({
    scopeKey: scope,
    targetJid: vic,
    answer: -9999,
    now: now + 2000,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.error, true);
  assert.equal(failed.stolen, 0);
  assert.equal(repository.getUserStats(atk, scope).coins, 100);
  assert.ok(chaos.getPendingChallenge(scope, vic, now + 2000), 'desafio preservado após rollback');

  db.exec('DROP TRIGGER IF EXISTS analytics.trg_purga_resolve_abort');

  const retried = chaos.processExpiredChallenges(scope, pending.challenge.hardExpiresAt + 1);
  assert.equal(retried.length, 1);
  assert.equal(retried[0].stolen, 30);
  assert.equal(repository.getUserStats(atk, scope).coins, 130);
  assert.equal(repository.getUserStats(vic, scope).coins, 70);
});

// ─── ECON-AR-08 (F17): alvo sem atividade comprovada no grupo ─────

test('ECON-AR-08: após reinício, alvo sem atividade comprovada no grupo fica protegido', () => {
  const { repository } = makeRepos();
  const groupA = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const otherMember = uniqueJid('5531');
  const now = 1_700_000_120_000;

  repository.addCoins({ userJid: atk, scopeKey: groupA, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: groupA, amount: 100, now, reason: 'seed' });

  // O grupo A tem telemetria de atividade (outro membro falou), mas o alvo nunca falou.
  const db = getDb();
  db.prepare(`
    INSERT INTO analytics.conversation_events (occurred_at, event_type, direction, jid, flow_path, message_text, metadata)
    VALUES (?, 'message', 'incoming', ?, ?, '', ?)
  `).run(now - 5_000, otherMember, groupA, JSON.stringify({ scopeKey: groupA }));

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const cfg = {
    chaosEventDefenseEnabled: false,
    chaosEventAssaultCooldownMs: 0,
    chaosEventActivityWindowMs: 3 * 60_000,
  };
  const starter = createChaosEventService({ repository, eventRepository, random: () => 0.0 });
  starter.tryStartEvent(groupA, cfg, now, { force: true });

  // Nova instância simula reinício: cache de atividade em memória vazio.
  const chaosAfterRestart = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.0,
  });

  const blocked = chaosAfterRestart.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: groupA,
    amount: 50,
    funConfig: cfg,
    now,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, 'inactive-target');
  assert.equal(blocked.activityState, 'unknown', 'ausência de dados é `unknown`, não timestamp');
  assert.equal(blocked.activitySource, 'no-activity-data');
  assert.equal(blocked.lastActivityAt, null);
  assert.equal(repository.getUserStats(vic, groupA).coins, 100);

  // Alvo manda mensagem no grupo → atividade comprovada, deixa de ser protegido.
  db.prepare(`
    INSERT INTO analytics.conversation_events (occurred_at, event_type, direction, jid, flow_path, message_text, metadata)
    VALUES (?, 'message', 'incoming', ?, ?, '', ?)
  `).run(now + 10, vic, groupA, JSON.stringify({ scopeKey: groupA }));

  const allowed = chaosAfterRestart.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: groupA,
    amount: 50,
    funConfig: cfg,
    now: now + 20,
  });
  assert.equal(allowed.ok, true, `esperava assalto liberado, reason=${allowed.reason}`);
  assert.equal(allowed.stolen, 50);
  assert.equal(repository.getUserStats(vic, groupA).coins, 50);
});

test('ECON-AR-08: grupo sem dados de atividade de NINGUÉM bloqueia o assalto (fail-closed)', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_130_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const cfg = {
    chaosEventDefenseEnabled: false,
    chaosEventAssaultCooldownMs: 0,
    chaosEventActivityWindowMs: 3 * 60_000,
  };
  const chaos = createChaosEventService({ repository, eventRepository, random: () => 0.0 });
  chaos.tryStartEvent(scope, cfg, now, { force: true });
  // Cache em memória vazio e ZERO conversation_events para qualquer membro.
  const restarted = createChaosEventService({ repository, eventRepository, random: () => 0.0 });

  const res = restarted.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 50,
    funConfig: cfg,
    now,
  });

  assert.equal(res.ok, false, 'sem prova de atividade no grupo não há roubo');
  assert.equal(res.reason, 'inactive-target');
  assert.equal(res.activityState, 'unknown');
  assert.equal(res.activitySource, 'no-activity-data');
  assert.equal(res.lastActivityAt, null);
  assert.equal(repository.getUserStats(vic, scope).coins, 100);
});

test('ECON-AR-08: mesma atividade no grupo libera, mas atividade antiga (> janela) bloqueia', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_140_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now, reason: 'seed' });

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const cfg = {
    chaosEventDefenseEnabled: false,
    chaosEventAssaultCooldownMs: 0,
    chaosEventActivityWindowMs: 3 * 60_000,
    chaosEventNoWeaponSuccess: 1.0,
    chaosEventMaxStealAmount: 100,
  };
  const chaos = createChaosEventService({ repository, eventRepository, random: () => 0.01 });
  chaos.tryStartEvent(scope, cfg, now, { force: true });

  // Atividade comprovada no MESMO grupo, porém velha: 3min + 1ms.
  const db = getDb();
  db.prepare(`
    INSERT INTO analytics.conversation_events (occurred_at, event_type, direction, jid, flow_path, message_text, metadata)
    VALUES (?, 'message', 'incoming', ?, ?, '', ?)
  `).run(now - 180_001, vic, scope, JSON.stringify({ scopeKey: scope }));

  const stale = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 30,
    funConfig: cfg,
    now,
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, 'inactive-target');
  assert.equal(stale.activityState, 'active', 'há atividade, mas fora da janela');
  assert.ok(stale.lastActivityAt > 0);

  // Atividade fresca no mesmo grupo → elegível.
  chaos.registerActivity(scope, vic, now - 1000);
  const fresh = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 30,
    funConfig: cfg,
    now,
  });
  assert.equal(fresh.ok, true, `esperava liberado, reason=${fresh.reason}`);
  assert.equal(fresh.success, true);
  assert.ok(fresh.stolen > 0);
});

// ─── F04: Purga é transferência de saldo, não emission + sink ───

test('F04: roubo da Purga é transferência (vítima → atacante) e não cria/destroi moeda', () => {
  const { repository } = makeRepos();
  const scope = uniqueGroup();
  const atk = uniqueJid('5511');
  const vic = uniqueJid('5521');
  const now = 1_700_000_150_000;
  const seedAt = now - 10_000;

  repository.addCoins({ userJid: atk, scopeKey: scope, amount: 100, now: seedAt, reason: 'seed' });
  repository.addCoins({ userJid: vic, scopeKey: scope, amount: 100, now: seedAt, reason: 'seed' });

  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const chaos = createChaosEventService({ repository, eventRepository, random: () => 0.01 });
  const cfg = {
    chaosEventDefenseEnabled: false,
    chaosEventAssaultCooldownMs: 0,
    chaosEventNoWeaponSuccess: 1.0,
    chaosEventMaxStealAmount: 100,
  };
  chaos.tryStartEvent(scope, cfg, now, { force: true });
  chaos.registerActivity(scope, vic, now - 1000);

  const res = chaos.doCrimeAssault({
    attackerJid: atk,
    targetJid: vic,
    scopeKey: scope,
    amount: 40,
    funConfig: cfg,
    now,
  });
  assert.equal(res.ok, true);
  assert.equal(res.stolen, 40);
  assert.equal(repository.getUserStats(atk, scope).coins, 140);
  assert.equal(repository.getUserStats(vic, scope).coins, 60);

  const flow = repository.summarizeLedgerByFlow({ scopeKey: scope, since: now - 1000, until: now + 1 });
  assert.equal(flow.minted, 0, 'roubo não emite moeda');
  assert.equal(flow.sunk, 0, 'roubo não destrói moeda');
  assert.equal(flow.net, 0);
  assert.equal(flow.transfers, 40, 'volume transferido = valor roubado');
  assert.equal(flow.escrowLocked, 0);
  assert.equal(flow.escrowDelta, 0);

  // Soma por usuário no ledger acompanha exatamente o saldo.
  const vicLedger = repository.sumLedgerForUser({ userJid: vic, scopeKey: scope, since: now - 1000 });
  assert.equal(vicLedger.lost, 40);
  assert.equal(vicLedger.gained, 0);
  const atkLedger = repository.sumLedgerForUser({ userJid: atk, scopeKey: scope, since: now - 1000 });
  assert.equal(atkLedger.gained, 40);
  assert.equal(atkLedger.lost, 0);
});

// ─── ECON-AR-04 (M2): série histórica de bj-push delimitada (sem backfill) ───

function createLegacyCasinoDb() {
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS analytics`);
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
    CREATE TABLE analytics.fun_casino_stats (
      user_jid    TEXT    NOT NULL,
      scope_key   TEXT    NOT NULL,
      wagered     INTEGER NOT NULL DEFAULT 0,
      won         INTEGER NOT NULL DEFAULT 0,
      lost        INTEGER NOT NULL DEFAULT 0,
      games       INTEGER NOT NULL DEFAULT 0,
      updated_at  INTEGER NOT NULL,
      PRIMARY KEY (user_jid, scope_key)
    );
  `);
  return db;
}

function insertLegacyBjPush(db, scope, userJid, amount, createdAt) {
  db.prepare(
    `INSERT INTO analytics.fun_coin_ledger (scope_key, from_jid, to_jid, amount, reason, created_at)
     VALUES (?, NULL, ?, ?, 'bj-push', ?)`
  ).run(scope, userJid, amount, createdAt);
}

function insertLegacyCasinoStats(db, scope, userJid, { wagered, won, games = 1 }) {
  db.prepare(
    `INSERT INTO analytics.fun_casino_stats (user_jid, scope_key, wagered, won, lost, games, updated_at)
     VALUES (?, ?, ?, ?, 0, ?, 1000)`
  ).run(userJid, scope, wagered, won, games);
}

function readLegacyStats(db, scope, userJid) {
  return db
    .prepare(
      `SELECT wagered, won, games FROM analytics.fun_casino_stats
       WHERE user_jid = ? AND scope_key = ?`
    )
    .get(userJid, scope);
}

/**
 * ECON-AR-04 (M2) — o baseline gravava 'bj-push' em DOIS caminhos com o mesmo
 * reason e sem marcador causal: (a) natural 21x21 SEM `won` e (b) stand push JÁ
 * COM `won = stake`. Um SUM indiscriminado creditaria `won` duas vezes em todo
 * push de stand histórico. Como não há como distinguir as linhas antigas, a
 * correção é NÃO fazer backfill por aproximação e sim delimitar a série: o
 * marcador `bj-push-accounting-v1` expõe `accountingSince` e o ranking/API
 * sinalizam `historicalPartial`.
 */
test('ECON-AR-04: sem backfill heurístico — push de stand legado já creditado não é somado de novo', () => {
  const db = createLegacyCasinoDb();
  const scope = uniqueGroup();
  const stoodUser = 'legacy-stand@lid'; // standBlackjack já gravava won = stake
  const naturalUser = 'legacy-natural@lid'; // natural 21x21 gravava won = 0

  insertLegacyBjPush(db, scope, stoodUser, 10, 1000);
  insertLegacyCasinoStats(db, scope, stoodUser, { wagered: 10, won: 10 });
  insertLegacyBjPush(db, scope, naturalUser, 25, 1000);
  insertLegacyCasinoStats(db, scope, naturalUser, { wagered: 25, won: 0 });

  ensureFunSchema(db);

  const stood = readLegacyStats(db, scope, stoodUser);
  assert.equal(stood.won, 10, 'push de stand já creditado não pode ser somado outra vez');
  assert.equal(stood.won - stood.wagered, 0);

  const natural = readLegacyStats(db, scope, naturalUser);
  assert.equal(natural.won, 0, 'natural legado é indeterminável: não há backfill por aproximação');
  assert.equal(natural.wagered, 25);
  assert.equal(natural.won - natural.wagered, -25, 'série antiga permanece como está');

  // Marcador da migração (sem mutação de dados) com o corte temporal.
  const marker = db
    .prepare(
      `SELECT result_json FROM analytics.fun_economy_idempotency
       WHERE scope_key = '__global__' AND operation = 'migration' AND idempotency_key = ?`
    )
    .get('bj-push-accounting-v1');
  assert.ok(marker, 'marcador bj-push-accounting-v1 deve existir');
  const parsed = JSON.parse(marker.result_json);
  assert.ok(Number(parsed.accountingSince) > 0, 'corte temporal deve ser registrado');
  assert.equal(parsed.reason, 'legacy-bj-push-indeterminate');

  // Reexecuções: nada muda e o corte é estável (idempotente).
  ensureFunSchema(db);
  ensureFunSchema(db);
  assert.equal(readLegacyStats(db, scope, stoodUser).won, 10);
  assert.equal(readLegacyStats(db, scope, naturalUser).won, 0);
  const markerAgain = db
    .prepare(
      `SELECT result_json FROM analytics.fun_economy_idempotency
       WHERE scope_key = '__global__' AND operation = 'migration' AND idempotency_key = ?`
    )
    .get('bj-push-accounting-v1');
  assert.equal(markerAgain.result_json, marker.result_json, 'corte não pode ser reescrito');

  // Ranking/API delimitam a série: usuários com bj-push anterior ao corte são
  // sinalizados, e quem só tem push pós-patch não é.
  const accountingSince = Number(parsed.accountingSince);
  const casinoRepository = createFunCasinoRepository({ getDatabase: () => db });
  const statsStood = casinoRepository.getStats(stoodUser, scope);
  assert.equal(statsStood.accountingSince, accountingSince);
  assert.equal(statsStood.historicalPartial, true);
  assert.equal(casinoRepository.getStats(naturalUser, scope).historicalPartial, true);

  // Push pós-patch (won gravado pelo caminho novo) não entra na série parcial.
  const postPatchUser = 'post-patch@lid';
  insertLegacyBjPush(db, scope, postPatchUser, 5, accountingSince + 1000);
  insertLegacyCasinoStats(db, scope, postPatchUser, { wagered: 5, won: 5 });
  const statsPost = casinoRepository.getStats(postPatchUser, scope);
  assert.equal(statsPost.historicalPartial, false);
  assert.equal(statsPost.accountingSince, accountingSince);

  const lb = casinoRepository.getLeaderboard(scope, 10);
  const byUser = new Map(lb.map((entry) => [entry.userJid, entry]));
  assert.equal(byUser.get(stoodUser).historicalPartial, true);
  assert.equal(byUser.get(naturalUser).historicalPartial, true);
  assert.equal(byUser.get(postPatchUser).historicalPartial, false);
  // Nenhum deles teve `won` inflado pela migração.
  assert.equal(byUser.get(stoodUser).won, 10);
  assert.equal(byUser.get(naturalUser).won, 0);

  db.close();
});

// ─── ECON-AR-04 (loop 6): /rankcassino sinaliza histórico parcial no texto/imagem/legenda ───

/** Altura real do PNG (IHDR): prova se o rodapé extra foi alocado no card. */
function pngHeight(buf) {
  return buf.readUInt32BE(20);
}

function formatDayBR(ts) {
  return new Date(Number(ts)).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

/** Repos + casinoService reais sobre um DB isolado, prontos para o handler. */
function makeRankCasinoFixture({ partialUsers = [], cleanUsers = [] } = {}) {
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS analytics`);
  ensureFunSchema(db);
  const marker = db
    .prepare(
      `SELECT result_json FROM analytics.fun_economy_idempotency
       WHERE scope_key = '__global__' AND operation = 'migration' AND idempotency_key = 'bj-push-accounting-v1'`
    )
    .get();
  const accountingSince = Number(JSON.parse(marker.result_json).accountingSince);
  const scope = uniqueGroup();

  const stats = [
    ...partialUsers.map((u) => ({ ...u, partial: true })),
    ...cleanUsers.map((u) => ({ ...u, partial: false })),
  ];
  for (const entry of stats) {
    insertLegacyCasinoStats(db, scope, entry.jid, {
      wagered: entry.wagered,
      won: entry.won,
      games: entry.games,
    });
    if (entry.partial) {
      insertLegacyBjPush(db, scope, entry.jid, entry.wagered, accountingSince - 5_000);
    }
  }

  const repository = createFunStatsRepository({ getDatabase: () => db });
  const actionRepository = createFunActionRepository({ getDatabase: () => db });
  const casinoRepository = createFunCasinoRepository({ getDatabase: () => db });
  const casinoService = createCasinoService({
    repository,
    actionRepository,
    casinoRepository,
    getDatabase: () => db,
  });

  const names = new Map(stats.map((entry) => [entry.jid, entry.name]));
  const getContactDisplayName = (jid) => names.get(String(jid)) || String(jid || '');
  return { db, scope, accountingSince, casinoService, getContactDisplayName, stats };
}

test('ECON-AR-04: /rankcassino avisa histórico parcial no texto, no card e na legenda', async () => {
  const legacy = 'legacy-partial@s.whatsapp.net';
  const clean = 'clean-row@s.whatsapp.net';
  const fixture = makeRankCasinoFixture({
    partialUsers: [{ jid: legacy, name: 'Legado', wagered: 100, won: 20, games: 10 }],
    cleanUsers: [{ jid: clean, name: 'Limpo', wagered: 50, won: 90, games: 7 }],
  });
  const { db, scope, accountingSince, casinoService, getContactDisplayName } = fixture;
  const sinceLabel = formatDayBR(accountingSince);

  // 1) Texto (fallback sem imagem): ressalva + marcador só na linha parcial.
  const replies = [];
  const reply = async (text) => replies.push(text);
  await handleRankCasinoCommand({
    userJid: legacy,
    scopeKey: scope,
    casinoService,
    getContactDisplayName,
    reply,
    replyImage: async () => {
      throw new Error('imagem não deveria ser chamada com rankCardImage: false');
    },
    funConfig: { rankCardImage: false },
  });
  const text = replies.at(-1);
  const textLines = text.split('\n');
  assert.ok(text.includes('Histórico parcial'), 'texto precisa da ressalva');
  assert.ok(text.includes(`até ${sinceLabel}`), 'ressalva cita o corte temporal');
  assert.ok(text.includes('blackjack'), 'ressalva explica a causa (empates de blackjack)');
  assert.ok(text.includes('não foi alterada'), 'ressalva deixa claro que nada foi reescrito');
  assert.ok(textLines.some((l) => l.includes('*@legacy-partial* †')), 'linha parcial marcada');
  assert.equal(textLines.some((l) => l.includes('*@clean-row* †')), false, 'linha íntegra não é marcada');

  // 2) Imagem: ressalva entra como linha extra de rodapé, sem quebrar o layout.
  const images = [];
  const repliesBeforeImage = replies.length;
  await handleRankCasinoCommand({
    userJid: clean,
    scopeKey: scope,
    casinoService,
    getContactDisplayName,
    reply,
    replyImage: async (buf, caption) => images.push({ buf, caption }),
    funConfig: { rankCardImage: true },
  });
  assert.equal(images.length, 1, 'card enviado');
  const { buf, caption } = images[0];
  assert.ok(Buffer.isBuffer(buf));
  assert.deepEqual([...buf.subarray(0, 4)], [137, 80, 78, 71], 'PNG válido');
  assert.equal(buf.readUInt32BE(16), 900, 'largura do card preservada');
  // 2 entradas → 382px com ressalva (356px é o layout sem ressalva).
  assert.equal(pngHeight(buf), 382, 'rodapé extra alocado dentro do card');
  assert.ok(caption.includes('histórico parcial'), 'legenda repete a ressalva');
  assert.ok(caption.includes(`até ${sinceLabel}`));

  // Quem chamou está sem série parcial, mas o board tem linha parcial → avisa.
  assert.equal(replies.length, repliesBeforeImage, 'caminho de imagem não manda texto');

  // Mesmo conteúdo gera o mesmo card quando a ressalva é passada explicitamente
  // (o glifo `†` vem de `historicalPartial` da linha, renderizado ao lado do nome).
  const direct = renderLeaderboardPng({
    title: 'RANK CASSINO',
    theme: 'casino',
    entries: casinoService.rankCasino(scope, 10).map((row) => ({
      ...row,
      displayName: getContactDisplayName(row.userJid),
    })),
    footer: 'VOCE: LUCRO +40  ·  APOSTADO 50  ·  7 JOGOS',
    footerNote: `HISTÓRICO PARCIAL ATÉ ${sinceLabel}: lucro anterior é indeterminado (empates antigos de blackjack sem won)`,
  });
  assert.deepEqual(buf, direct, 'card do handler == render com a ressalva');

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-04: /rankcassino sem histórico parcial mantém a saída idêntica', async () => {
  const top = '900004@s.whatsapp.net';
  const low = '900003@s.whatsapp.net';
  const fixture = makeRankCasinoFixture({
    cleanUsers: [
      { jid: top, name: 'Top', wagered: 50, won: 90, games: 7 },
      { jid: low, name: 'Baixo', wagered: 100, won: 20, games: 10 },
    ],
  });
  const { db, scope, casinoService, getContactDisplayName } = fixture;

  // Texto: exatamente o formato anterior (sem marcador e sem ressalva).
  const replies = [];
  await handleRankCasinoCommand({
    userJid: top,
    scopeKey: scope,
    casinoService,
    getContactDisplayName,
    reply: async (text) => replies.push(text),
    replyImage: async () => {},
    funConfig: { rankCardImage: false },
  });
  const expected = [
    '🃏 *Rank Cassino* (lucro/prejuízo)',
    '',
    '1. *@900004* — +40 (7 jogos)',
    '2. *@900003* — -80 (10 jogos)',
    '',
    'Você: *+40* · apostado 50 · 7 jogos',
  ].join('\n');
  assert.equal(replies.at(-1), expected, 'texto sem ressalva precisa ficar idêntico');

  // Imagem: mesmo buffer do render sem `footerNote` e rodapé único (356px).
  const images = [];
  await handleRankCasinoCommand({
    userJid: top,
    scopeKey: scope,
    casinoService,
    getContactDisplayName,
    reply: async () => {},
    replyImage: async (buf, caption) => images.push({ buf, caption }),
    funConfig: { rankCardImage: true },
  });
  assert.equal(images.length, 1);
  const { buf, caption } = images[0];
  assert.equal(pngHeight(buf), 356, 'sem ressalva o card mantém a altura original');
  assert.equal(caption, '🃏 Rank cassino · lucro +40', 'legenda inalterada');
  const direct = renderLeaderboardPng({
    title: 'RANK CASSINO',
    theme: 'casino',
    entries: casinoService.rankCasino(scope, 10).map((row) => ({
      ...row,
      displayName: getContactDisplayName(row.userJid),
    })),
    footer: 'VOCE: LUCRO +40  ·  APOSTADO 50  ·  7 JOGOS',
  });
  assert.deepEqual(buf, direct, 'card idêntico ao layout anterior');

  db.close();
  _resetDefaultFunStatsRepository();
});

test('ECON-AR-04: glifo † do histórico parcial sobrevive a nomes longos no card', () => {
  const entryFor = (displayName, historicalPartial) => ({
    rank: 1,
    userJid: '907001@s.whatsapp.net',
    displayName,
    profit: 120,
    games: 9,
    historicalPartial,
  });
  const render = (entry) =>
    renderLeaderboardPng({
      title: 'RANK CASSINO',
      theme: 'casino',
      entries: [entry],
      footer: 'VOCE: LUCRO +120  ·  APOSTADO 90  ·  9 JOGOS',
    });

  // Nome curto, nome no limite do truncamento (26) e nome bem além dele.
  const names = [
    'Ana',
    'Maximiliano Albuquerque',
    'Maximiliano Albuquerque Ferreira da Silva Nogueira',
  ];
  for (const displayName of names) {
    const withMark = render(entryFor(displayName, true));
    const withoutMark = render(entryFor(displayName, false));
    assert.equal(
      pngHeight(withMark),
      pngHeight(withoutMark),
      'glifo não pode alterar a altura do card'
    );
    assert.equal(pngHeight(withoutMark), 306, 'card sem glifo mantém o layout anterior');
    assert.notDeepEqual(
      withMark,
      withoutMark,
      `glifo † precisa ser desenhado mesmo com o nome truncado: "${displayName}"`
    );
  }
});
