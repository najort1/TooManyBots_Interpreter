import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunDailyChallengeRepository } from '../fun/db/funDailyChallengeRepository.js';
import { createFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunEffectsRepository } from '../fun/db/funEffectsRepository.js';
import { createDailyService } from '../fun/services/dailyService.js';
import {
  createDailyChallengeService,
  deduplicateByCanonicalKey,
} from '../fun/services/dailyChallengeService.js';
import { handleDailyCommand } from '../fun/commands/handlers/daily.js';
import { formatXpProfile } from '../fun/formatters/rankCard.js';
import { FALLBACK_GAMES } from '../fun/services/data/guessGameFallback.js';

await initDb();

let seq = 0;
function uniqueScope() {
  seq += 1;
  return `120363999000${Date.now()}${seq}@g.us`;
}
function uniqueJid(tag = 'user') {
  seq += 1;
  return `5511999${seq}${tag}@s.whatsapp.net`;
}

function makeConfig(overrides = {}) {
  return {
    dailyCoins: 100,
    dailyXp: 50,
    dailyChallengeEnabled: true,
    dailyChallengeAttemptCooldownMs: 0,
    dailyChallengeMaxAttemptsPerUser: 30,
    dailyChallengeSpeedBonus: {
      fast: { max: 5, mult: 1.0 },
      medium: { max: 15, mult: 0.8 },
      slow: { max: 60, mult: 0.6 },
      late: { mult: 0.4 },
    },
    dailyChallengeRewardWeights: {
      boost_xp: 0,
      coins: 100,
      daily_bonus: 0,
      jackpot: 0,
    },
    dailyChallengeRewardCoinsMin: 50,
    dailyChallengeRewardCoinsMax: 50,
    dailyChallengeRewardDailyBonusMultiplier: 2,
    dailyChallengeRewardJackpotAmount: 100,
    ...overrides,
  };
}

test('A5: falha no credito de coins faz rollback e mantem desafio active', async () => {
  const repo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const scope = uniqueScope();
  const user = uniqueJid('a5fail');
  const now = Date.now();

  const challengeId = repo.createChallenge({
    scopeKey: scope,
    type: 'riddle',
    data: { riddle: 'Teste A5?', answers: ['banana'] },
    answer: 'banana',
    launchedAt: now - 5000,
    expiresAt: now + 60_000,
    dateStr: '2026-12-02',
  });

  const service = createDailyChallengeService({
    repository: repo,
    statsRepository: {
      addCoins: () => ({ ok: false, coins: 0 }),
    },
    effectsRepository: createFunEffectsRepository({ getDatabase: getDb }),
    getConfig: () => makeConfig(),
    random: () => 0,
  });

  const res = await service.handleAnswer({
    scopeKey: scope,
    userJid: user,
    guess: 'banana',
    now,
  });

  assert.equal(res.ok, false);
  assert.equal(res.error, true);
  const active = repo.getActiveChallenge(scope);
  assert.ok(active, 'desafio deve permanecer ativo apos rollback');
  assert.equal(active.id, challengeId);
  assert.equal(active.status, 'active');
});

test('A5: completeChallenge com changes === 0 nao credita coins e nao anuncia vitoria', async () => {
  const realRepo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const scope = uniqueScope();
  const user = uniqueJid('a5race');
  const now = Date.now();

  realRepo.createChallenge({
    scopeKey: scope,
    type: 'riddle',
    data: { riddle: 'Teste corrida?', answers: ['maca'] },
    answer: 'maca',
    launchedAt: now - 5000,
    expiresAt: now + 60_000,
    dateStr: '2026-12-02',
  });

  let addCoinsCalled = 0;
  const racingRepo = {
    ...realRepo,
    completeChallenge: () => ({ changes: 0, lastInsertRowid: 0, completed: false }),
  };

  const service = createDailyChallengeService({
    repository: racingRepo,
    statsRepository: {
      addCoins: () => {
        addCoinsCalled += 1;
        return { ok: true, coins: 50 };
      },
    },
    effectsRepository: createFunEffectsRepository({ getDatabase: getDb }),
    getConfig: () => makeConfig(),
    random: () => 0,
  });

  const res = await service.handleAnswer({
    scopeKey: scope,
    userJid: user,
    guess: 'maca',
    now,
  });

  assert.equal(res.ok, false);
  assert.equal(addCoinsCalled, 0);
  assert.ok(!res.message.includes('PARABENS'));
});

test('F05: /daily recusado por already-claimed mantem daily_double em 1; sucesso consome 1 -> 0; erro faz rollback', async () => {
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const effectsRepo = createFunEffectsRepository({ getDatabase: getDb });
  const dailyService = createDailyService({ repository: statsRepo });
  const scope = uniqueScope();
  const user = uniqueJid('f05');
  const funConfig = { dailyCoins: 100, dailyXp: 50 };

  // Seed: usuário já deu /daily recentemente (1h atrás) -> próximo será already-claimed
  const t0 = Date.now() - 3600_000;
  statsRepo.claimDaily({ userJid: user, scopeKey: scope, now: t0, rewardXp: 50, rewardCoins: 100 });
  effectsRepo.addCharges({
    userJid: user,
    scopeKey: scope,
    effectKey: 'daily_double',
    charges: 1,
    now: t0,
  });

  await handleDailyCommand({
    userJid: user,
    scopeKey: scope,
    dailyService,
    effectsRepository: effectsRepo,
    repository: statsRepo,
    funConfig,
    reply: async () => {},
  });

  // Cooldown: não deve consumir daily_double
  const afterCooldown = effectsRepo.getEffect(user, scope, 'daily_double', Date.now());
  assert.equal(afterCooldown?.charges, 1);

  // Avança > 24h no banco para permitir novo daily e simula erro no consumeCharge -> rollback
  const db = getDb();
  const oldTs = Date.now() - 25 * 3600_000;
  db.prepare(
    `UPDATE analytics.fun_user_stats SET last_daily_at = ? WHERE user_jid = ? AND scope_key = ?`
  ).run(oldTs, user, scope);

  const failingEffects = {
    ...effectsRepo,
    consumeCharge: () => {
      throw new Error('consume-charge-boom');
    },
  };

  await assert.rejects(
    () =>
      handleDailyCommand({
        userJid: user,
        scopeKey: scope,
        dailyService,
        effectsRepository: failingEffects,
        repository: statsRepo,
        funConfig,
        reply: async () => {},
      }),
    /consume-charge-boom/
  );

  // Rollback: coins e lastDailyAt devem permanecer intactos!
  const statsAfterRollback = statsRepo.getUserStats(user, scope);
  assert.equal(statsAfterRollback.coins, 100);
  assert.equal(statsAfterRollback.lastDailyAt, oldTs);

  // Agora claim bem-sucedido consome daily_double (1 -> 0) e dobra coins (100 + 200 = 300)
  let replyMsg = '';
  await handleDailyCommand({
    userJid: user,
    scopeKey: scope,
    dailyService,
    effectsRepository: effectsRepo,
    repository: statsRepo,
    funConfig,
    reply: async (t) => {
      replyMsg = t;
    },
  });

  assert.equal(effectsRepo.getEffect(user, scope, 'daily_double', Date.now()), null);
  assert.equal(statsRepo.getUserStats(user, scope).coins, 300);
  assert.ok(replyMsg.includes('Daily turbinado'));
});

test('F06: daily_bonus na faixa late gera 1.4x (>1x), aplica no /daily com daily_double, e e consumido 1x', async () => {
  const challengeRepo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const effectsRepo = createFunEffectsRepository({ getDatabase: getDb });
  const dailyService = createDailyService({ repository: statsRepo });
  const scope = uniqueScope();
  const user = uniqueJid('f06');
  const now = Date.now();

  // Desafio lançado há 2 horas -> faixa 'late' (m = 0.4)
  challengeRepo.createChallenge({
    scopeKey: scope,
    type: 'riddle',
    data: { riddle: 'Teste F06?', answers: ['sol'] },
    answer: 'sol',
    launchedAt: now - 2 * 3600_000,
    expiresAt: now + 3600_000,
    dateStr: '2026-12-02',
  });

  const challengeService = createDailyChallengeService({
    repository: challengeRepo,
    statsRepository: statsRepo,
    effectsRepository: effectsRepo,
    getConfig: () =>
      makeConfig({
        dailyChallengeRewardWeights: { boost_xp: 0, coins: 0, daily_bonus: 100, jackpot: 0 },
      }),
    random: () => 0,
  });

  const winRes = await challengeService.handleAnswer({
    scopeKey: scope,
    userJid: user,
    guess: 'sol',
    now,
  });
  assert.equal(winRes.ok, true);
  assert.ok(winRes.message.includes('x1.40'));

  const bonusEffect = effectsRepo.getEffect(user, scope, 'daily_bonus', now);
  assert.ok(bonusEffect);
  assert.equal(bonusEffect.payload?.multiplier, 1.4);

  // rankCard exibe label amigável para daily_bonus
  const profileText = formatXpProfile({
    displayName: 'Tester',
    stats: { xp: 0, level: 1, coins: 0, messageCount: 0, dailyStreak: 0 },
    activeBuffs: [bonusEffect],
    isSelf: true,
  });
  assert.ok(profileText.includes('Bônus Daily'));

  // Combina daily_double (2x) + daily_bonus (1.4x) sobre base 100 => 280 coins
  effectsRepo.addCharges({
    userJid: user,
    scopeKey: scope,
    effectKey: 'daily_double',
    charges: 1,
    now,
  });

  let replyText = '';
  await handleDailyCommand({
    userJid: user,
    scopeKey: scope,
    dailyService,
    effectsRepository: effectsRepo,
    repository: statsRepo,
    funConfig: { dailyCoins: 100, dailyXp: 50 },
    reply: async (t) => {
      replyText = t;
    },
  });

  assert.equal(statsRepo.getUserStats(user, scope).coins, 280);
  assert.ok(replyText.includes('x1.40'));
  // Consumido uma única vez
  assert.equal(effectsRepo.getEffect(user, scope, 'daily_bonus', Date.now()), null);
});

test('F18: desafio matematico preserva sinal e rejeita decimais/virgulas', async () => {
  const repo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const scopePos = uniqueScope();
  const scopeNeg = uniqueScope();
  const user = uniqueJid('f18');
  const now = Date.now();

  const service = createDailyChallengeService({
    repository: repo,
    statsRepository: { addCoins: () => ({ ok: true, coins: 50 }) },
    effectsRepository: createFunEffectsRepository({ getDatabase: getDb }),
    getConfig: () => makeConfig(),
    random: () => 0,
  });

  // Caso 1: resposta esperada 5
  repo.createChallenge({
    scopeKey: scopePos,
    type: 'math_puzzle',
    data: { problemText: '2 + 3 = ?', hints: ['h1', 'h2', 'h3'], answer: 5 },
    answer: '5',
    launchedAt: now - 1000,
    expiresAt: now + 60_000,
    dateStr: '2026-12-02',
  });

  let t = now;
  for (const bad of ['-5', '5.2', '5,0', '0.5']) {
    const r = await service.handleAnswer({ scopeKey: scopePos, userJid: user, guess: bad, now: t });
    assert.equal(r.ok, false, `esperava rejeitar "${bad}" para resposta 5`);
    t += 6000;
  }
  const okPos = await service.handleAnswer({ scopeKey: scopePos, userJid: user, guess: '5', now: t });
  assert.equal(okPos.ok, true);

  // Caso 2: resposta esperada -12
  t += 6000;
  repo.createChallenge({
    scopeKey: scopeNeg,
    type: 'math_puzzle',
    data: { problemText: '-10 - 2 = ?', hints: ['h1', 'h2', 'h3'], answer: -12 },
    answer: '-12',
    launchedAt: t - 1000,
    expiresAt: t + 60_000,
    dateStr: '2026-12-02',
  });

  const badNeg = await service.handleAnswer({ scopeKey: scopeNeg, userJid: user, guess: '12', now: t });
  assert.equal(badNeg.ok, false, 'deve rejeitar 12 quando resposta e -12');
  t += 6000;
  const okNeg = await service.handleAnswer({ scopeKey: scopeNeg, userJid: user, guess: '-12', now: t });
  assert.equal(okNeg.ok, true, 'deve aceitar -12 quando resposta e -12');
});

test('F38: pool com entradas duplicadas e deduplicado por chave canonica antes do sorteio', () => {
  const pool = [
    { game: 'The Legend of Zelda', key: 'The Legend of Zelda' },
    { game: 'the legend of zelda!', key: 'the legend of zelda!' },
    { game: 'Celeste', key: 'Celeste' },
  ];
  const deduped = deduplicateByCanonicalKey(pool);
  assert.equal(deduped.length, 2);
  assert.deepEqual(
    deduped.map((x) => x.game),
    ['The Legend of Zelda', 'Celeste']
  );
});

// ─── ECON-AR-09 (F37): jogo distinto não pode ser alias de outro ───

test('ECON-AR-09: Hollow Knight não aceita "hollow knight silksong" como alias (jogo distinto)', () => {
  const hollow = FALLBACK_GAMES.find((g) => g.game === 'Hollow Knight');
  assert.ok(hollow, 'entrada de Hollow Knight deve existir');
  const aliases = hollow.aliases.map((a) => String(a).toLowerCase());
  assert.ok(aliases.includes('hollow knight'));
  assert.ok(aliases.includes('hk'));
  assert.equal(
    aliases.some((a) => a.includes('silksong')),
    false,
    'Silksong é jogo distinto e não pode ser alias de Hollow Knight'
  );
  // A dica continua podendo citar a sequência (contexto), sem virar resposta.
  assert.ok(hollow.hints.some((h) => /silksong/i.test(h)));

  // Nenhum alias do pool pode ser o nome de OUTRO jogo do pool.
  const gameNames = new Set(FALLBACK_GAMES.map((g) => String(g.game).trim().toLowerCase()));
  for (const entry of FALLBACK_GAMES) {
    const own = String(entry.game).trim().toLowerCase();
    for (const alias of entry.aliases || []) {
      const norm = String(alias).trim().toLowerCase();
      assert.equal(
        gameNames.has(norm) && norm !== own,
        false,
        `alias "${alias}" de ${entry.game} colide com outro jogo do pool`
      );
    }
  }
});

// ─── ECON-AR-02 (A5): tentativa correta na mesma tx da conclusão ───

test('ECON-AR-02: 30a tentativa correta com rollback no prêmio não consome a tentativa e permite retentar', async () => {
  const repo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const effectsRepo = createFunEffectsRepository({ getDatabase: getDb });
  const scope = uniqueScope();
  const user = uniqueJid('a5tx');
  const now = Date.now();

  const challengeId = repo.createChallenge({
    scopeKey: scope,
    type: 'riddle',
    data: { riddle: 'Teste ECON-AR-02?', answers: ['banana'] },
    answer: 'banana',
    launchedAt: now - 5000,
    expiresAt: now + 600_000,
    dateStr: '2026-12-02',
  });

  // 29 tentativas erradas → a próxima correta é a 30a (limite = 30).
  for (let i = 0; i < 29; i++) {
    repo.addAttempt({
      challengeId,
      userJid: user,
      guess: `errado-${i}`,
      correct: 0,
      now: now - 5000 + i,
    });
  }
  assert.equal(repo.countUserAttempts(challengeId, user), 29);

  const service = createDailyChallengeService({
    repository: repo,
    statsRepository: statsRepo,
    effectsRepository: effectsRepo,
    getConfig: () => makeConfig({ dailyChallengeAttemptCooldownMs: 0 }),
    random: () => 0,
  });

  const db = getDb();
  db.exec('DROP TRIGGER IF EXISTS analytics.trg_daily_reward_abort');
  db.exec(`
    CREATE TRIGGER analytics.trg_daily_reward_abort
    BEFORE INSERT ON fun_coin_ledger
    BEGIN SELECT RAISE(ABORT, 'INJECTED_DAILY_REWARD_FAILURE'); END;
  `);

  let failed;
  try {
    failed = await service.handleAnswer({
      scopeKey: scope,
      userJid: user,
      guess: 'banana',
      now: now + 30_000,
    });
  } finally {
    db.exec('DROP TRIGGER IF EXISTS analytics.trg_daily_reward_abort');
  }

  assert.equal(failed.ok, false);
  assert.equal(failed.error, true);
  // Rollback devolve a 30a tentativa: o usuário ainda tem margem para retentar.
  assert.equal(
    repo.countUserAttempts(challengeId, user),
    29,
    'tentativa correta deve ser revertida junto com o prêmio'
  );
  assert.equal(repo.getActiveChallenge(scope)?.status, 'active');
  assert.equal(repo.getActiveChallenge(scope)?.id, challengeId);
  assert.equal(statsRepo.getUserStats(user, scope), null, 'nenhum prêmio persistido');

  // Banco recuperado → retentativa correta conclui o desafio e conta a 30a tentativa.
  const okRes = await service.handleAnswer({
    scopeKey: scope,
    userJid: user,
    guess: 'banana',
    now: now + 40_000,
  });
  assert.equal(okRes.ok, true);
  assert.ok(okRes.message.includes('PARABENS'));
  assert.equal(repo.countUserAttempts(challengeId, user), 30);

  const rewardRow = db
    .prepare(
      `SELECT amount FROM analytics.fun_coin_ledger
       WHERE scope_key = ? AND reason = 'daily_challenge'`
    )
    .get(scope);
  assert.ok(rewardRow, 'prêmio deve ser creditado após a recuperação');
  assert.equal(statsRepo.getUserStats(user, scope).coins, Number(rewardRow.amount));
  assert.ok(Number(rewardRow.amount) > 0);
});
