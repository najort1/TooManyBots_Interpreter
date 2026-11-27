import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { ensureFunSchema } from '../fun/schema.js';
import {
  ACHIEVEMENTS,
  ACHIEVEMENT_RARITIES,
  ACHIEVEMENT_CATEGORIES,
} from '../fun/achievements/catalog.js';
import {
  ACHIEVEMENTS as CONST_ACHIEVEMENTS,
  ACHIEVEMENT_RARITIES as CONST_RARITIES,
  ACHIEVEMENT_CATEGORIES as CONST_CATEGORIES,
  ACTION_TYPE,
  DEFAULT_FUN_CONFIG,
} from '../fun/constants.js';
import { resolveFunConfig } from '../fun/config.js';
import { COMMAND_DISABLED_MESSAGE } from '../fun/commands/catalog.js';
import {
  _resetDefaultFunStatsRepository,
  createFunStatsRepository,
} from '../fun/db/funStatsRepository.js';
import { createFunAchievementRepository } from '../fun/db/funAchievementRepository.js';
import { createFunEffectsRepository } from '../fun/db/funEffectsRepository.js';
import { createFunMarketRepository } from '../fun/db/funMarketRepository.js';
import { createFunMissionRepository } from '../fun/db/funMissionRepository.js';
import { createFunFactionRepository } from '../fun/db/funFactionRepository.js';
import { createFunDailyChallengeRepository } from '../fun/db/funDailyChallengeRepository.js';
import { createFunEventRepository } from '../fun/db/funEventRepository.js';
import { createFunQmpRepository } from '../fun/db/funQmpRepository.js';
import { createAchievementService } from '../fun/services/achievementService.js';
import { createMissionService } from '../fun/services/missionService.js';
import { createSocialHooks } from '../fun/services/socialHooks.js';
import { createMarketService } from '../fun/services/marketService.js';
import { createDailyChallengeService } from '../fun/services/dailyChallengeService.js';
import { createChaosEventService } from '../fun/services/chaosEventService.js';
import { createQmpService } from '../fun/services/qmpService.js';
import { collectDayConversation, collectDayFacts } from '../fun/services/news/newsFacts.js';
import {
  handleAchievementsCommand,
  handleRankAchievementsCommand,
} from '../fun/commands/handlers/achievements.js';
import { handleDailyCommand } from '../fun/commands/handlers/daily.js';
import { handleShipCommand } from '../fun/commands/handlers/ship.js';
import { handleAcceptCommand } from '../fun/commands/handlers/accept.js';
import { handleAssaultCommand } from '../fun/commands/handlers/market.js';
import { handleQmpCommand } from '../fun/commands/handlers/qmp.js';
import { handleXpCommand } from '../fun/commands/handlers/xp.js';
import { handleFunIncomingMessage } from '../fun/pipeline/onIncomingMessage.js';
import { renderLeaderboardPng } from '../fun/formatters/rankCardImage.js';
import { createFunModule } from '../fun/index.js';
import { startFunDashboardServer } from '../fun/dashboard/server.js';

await initDb();
_resetDefaultFunStatsRepository();

let seq = 1;
function uniqueGroup() {
  seq += 1;
  return `12036399${String(seq).padStart(8, '0')}@g.us`;
}

function uniqueJid(suffix = '') {
  seq += 1;
  return `55119${String(seq).padStart(8, '0')}${suffix}@s.whatsapp.net`;
}

function createServices() {
  const repository = createFunStatsRepository({ getDatabase: getDb });
  repository.ensureFunSchema();
  const achievementRepository = createFunAchievementRepository({ getDatabase: getDb });
  const service = createAchievementService({ achievementRepository, repository });
  return { repository, achievementRepository, service };
}

// ============================================================================
// 1. INTEGRIDADE DO CATÁLOGO
// ============================================================================
test('achievements v2: integridade do catálogo (75 congeladas, 8 categorias, 5 raridades, 11 secretas, legados)', () => {
  assert.equal(Object.isFrozen(ACHIEVEMENTS), true);
  assert.equal(Object.isFrozen(ACHIEVEMENT_RARITIES), true);
  assert.equal(Object.isFrozen(ACHIEVEMENT_CATEGORIES), true);

  // Re-export em fun/constants.js
  assert.strictEqual(CONST_ACHIEVEMENTS, ACHIEVEMENTS);
  assert.strictEqual(CONST_RARITIES, ACHIEVEMENT_RARITIES);
  assert.strictEqual(CONST_CATEGORIES, ACHIEVEMENT_CATEGORIES);

  const entries = Object.values(ACHIEVEMENTS);
  assert.equal(entries.length, 75, 'catálogo deve conter exatamente 75 conquistas');
  assert.equal(new Set(entries.map((d) => d.id)).size, 75, 'nenhum id duplicado');
  assert.equal(Object.keys(ACHIEVEMENT_CATEGORIES).length, 8, '8 categorias');
  assert.equal(Object.keys(ACHIEVEMENT_RARITIES).length, 5, '5 raridades');

  const secrets = entries.filter((d) => d.secret);
  assert.equal(secrets.length, 11, 'catálogo possui 11 secretas (incluindo pioneer_triple)');
  for (const s of secrets) {
    assert.equal(typeof s.hint, 'string');
    assert.ok(s.hint.trim().length > 0, `secreta ${s.id} deve possuir hint não vazio`);
  }

  for (const def of entries) {
    assert.equal(Object.isFrozen(def), true, `def ${def.id} deve ser frozen`);
    assert.ok(ACHIEVEMENT_CATEGORIES[def.category], `categoria válida em ${def.id}`);
    const r = ACHIEVEMENT_RARITIES[def.rarity];
    assert.ok(r, `raridade válida em ${def.id}`);
    assert.equal(def.points, r.points, `pontos coerentes em ${def.id}`);
  }

  // Preservação integral dos 11 IDs/nomes/descrições/ícones legados
  const legacy11 = [
    ['coins_2k', 'Bolso gordo', 'Ter 2.000 coins no saldo', '💰'],
    ['first_share', 'O Investidor', 'Comprar a primeira ação na bolsa', '📈'],
    ['crash_unlucky_5', 'Viciado em Crash', 'Perder 5 vezes seguidas no Crash', '🚀'],
    ['longshot_win', 'A Sorte do Azarado', 'Vencer no Crash com multiplicador ≥ 5×', '🎰'],
    ['cancel_10', 'O Coringa', 'Cancelar 10 pessoas', '🤡'],
    ['divorce_3', 'Coração de Pedra', 'Divorciar 3 vezes', '💔'],
    ['marry_3', 'Casamenteiro', 'Casar 3 vezes', '💍'],
    ['assault_win_15', 'O Assaltante', '15 assaltos bem-sucedidos', '🔫'],
    ['assault_fail_10', 'Presidiário', 'Falhar 10 assaltos', '🚓'],
    ['first_property', 'Patrãozinho', 'Comprar o primeiro negócio', '🏪'],
    ['collect_500', 'Caixa cheia', 'Coletar 500c de renda de negócios', '💵'],
  ];
  for (const [id, name, description, icon] of legacy11) {
    const cur = ACHIEVEMENTS[id];
    assert.ok(cur, `legado ${id} ausente`);
    assert.equal(cur.name, name);
    assert.equal(cur.description, description);
    assert.equal(cur.icon, icon);
  }

  // Preservação integral dos 7 counterKey legados
  const legacyCounters = [
    ['crash_unlucky_5', 'crash_lose_streak'],
    ['cancel_10', 'cancel_count'],
    ['divorce_3', 'divorce_count'],
    ['marry_3', 'marry_count'],
    ['assault_win_15', 'assault_win'],
    ['assault_fail_10', 'assault_fail'],
    ['collect_500', 'collect_total'],
  ];
  for (const [id, counterKey] of legacyCounters) {
    assert.equal(ACHIEVEMENTS[id].counterKey, counterKey, `counterKey legado em ${id}`);
  }
});

// ============================================================================
// 2. SCHEMA & MIGRAÇÃO IDEMPOTENTE (v37 -> v38)
// ============================================================================
test('achievements v2: migração v37 -> v38 idempotente em SQLite :memory: preserva registros legados', () => {
  const memDb = new Database(':memory:');
  try {
    memDb.exec(`ATTACH DATABASE ':memory:' AS analytics;`);
    memDb.exec(`
      CREATE TABLE analytics.fun_achievements (
        user_jid       TEXT    NOT NULL,
        scope_key      TEXT    NOT NULL,
        achievement_id TEXT    NOT NULL,
        unlocked_at    INTEGER NOT NULL,
        PRIMARY KEY (user_jid, scope_key, achievement_id)
      );
    `);

    const scope = '120363000000001@g.us';
    const u1 = '5511999990001@s.whatsapp.net';
    memDb
      .prepare(
        `INSERT INTO analytics.fun_achievements (user_jid, scope_key, achievement_id, unlocked_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(u1, scope, 'coins_2k', 1_700_000_000_000);
    memDb
      .prepare(
        `INSERT INTO analytics.fun_achievements (user_jid, scope_key, achievement_id, unlocked_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(u1, scope, 'longshot_win', 1_700_000_001_000);

    // Executa migração 2x para provar idempotência
    ensureFunSchema(memDb);
    ensureFunSchema(memDb);

    const cols = memDb.prepare(`PRAGMA analytics.table_info(fun_achievements)`).all();
    const colNames = new Set(cols.map((c) => c.name));
    assert.ok(colNames.has('unlock_order'), 'coluna unlock_order deve existir');
    assert.ok(colNames.has('is_pioneer'), 'coluna is_pioneer deve existir');

    const indexes = memDb.prepare(`PRAGMA analytics.index_list(fun_achievements)`).all();
    assert.ok(
      indexes.some((idx) => idx.name === 'idx_fun_achievements_scope_id'),
      'índice idx_fun_achievements_scope_id deve existir'
    );

    const rows = memDb
      .prepare(
        `SELECT achievement_id, unlock_order, is_pioneer FROM analytics.fun_achievements
         WHERE scope_key = ? AND user_jid = ? ORDER BY unlocked_at ASC`
      )
      .all(scope, u1);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].unlock_order, 0);
    assert.equal(rows[0].is_pioneer, 0);
    assert.equal(rows[1].unlock_order, 0);
    assert.equal(rows[1].is_pioneer, 0);

    // Pontuação retroativa via repository + service
    const achRepo = createFunAchievementRepository({ getDatabase: () => memDb });
    const achSvc = createAchievementService({ achievementRepository: achRepo });
    const summary = achSvc.getUserSummary(scope, u1);
    assert.equal(summary.unlockedCount, 2);
    assert.equal(summary.points, 25 + 50, 'incomum (25) + raro (50) = 75 pts retroativos');
    assert.equal(summary.pioneerCount, 0);
  } finally {
    memDb.close();
  }
});

// ============================================================================
// 3. PIONEIRO DO GRUPO & ATOMICIDADE
// ============================================================================
test('achievements v2: pioneirismo, ordem de unlock, idempotência e pioneer_triple sem recursão infinita', () => {
  const { achievementRepository, service } = createServices();
  const scope = uniqueGroup();
  const u1 = uniqueJid();
  const u2 = uniqueJid();

  // Comum (pioneerEligible: false): unlockOrder === 1 mas isPioneer === false
  const common1 = service.check(u1, scope, 'stock_buy', { qty: 1 }, {}, 1000);
  assert.equal(common1.length, 1);
  assert.equal(common1[0].id, 'first_share');
  assert.equal(common1[0].unlockOrder, 1);
  assert.equal(common1[0].isPioneer, false);

  // Raro (pioneerEligible: true): 1º recebe unlockOrder 1 e isPioneer true; 2º recebe unlockOrder 2 e isPioneer false
  const rareU1 = service.check(u1, scope, 'stock_sell', { realized: 600 }, {}, 2000);
  assert.equal(rareU1.length, 1);
  assert.equal(rareU1[0].id, 'stock_profit_500');
  assert.equal(rareU1[0].unlockOrder, 1);
  assert.equal(rareU1[0].isPioneer, true);

  const rareU2 = service.check(u2, scope, 'stock_sell', { realized: 600 }, {}, 3000);
  assert.equal(rareU2.length, 1);
  assert.equal(rareU2[0].id, 'stock_profit_500');
  assert.equal(rareU2[0].unlockOrder, 2);
  assert.equal(rareU2[0].isPioneer, false);

  // Re-unlock idempotente
  const repoReunlock = achievementRepository.unlock({
    userJid: u1,
    scopeKey: scope,
    achievementId: 'stock_profit_500',
    pioneerEligible: true,
    now: 4000,
  });
  assert.equal(repoReunlock.ok, false);
  assert.equal(repoReunlock.reason, 'already');
  assert.deepEqual(service.check(u1, scope, 'stock_sell', { realized: 600 }, {}, 4000), []);

  // Mais 2 pioneirismos para u1 -> dispara pioneer_triple automaticamente na 3ª (sem recursão infinita)
  const rare2 = service.check(u1, scope, 'crash_win', { mult: 5.5 }, {}, 5000);
  assert.ok(rare2.some((a) => a.id === 'longshot_win' && a.isPioneer === true));
  assert.equal(rare2.some((a) => a.id === 'pioneer_triple'), false);

  const rare3 = service.check(u1, scope, 'roulette_spin', { win: true, ball: 0 }, {}, 6000);
  assert.ok(rare3.some((a) => a.id === 'roulette_zero' && a.isPioneer === true));
  const triple = rare3.find((a) => a.id === 'pioneer_triple');
  assert.ok(triple, 'pioneer_triple deve disparar ao atingir 3 pioneirismos');
  assert.equal(triple.isPioneer, true);

  // Checar novamente outro pioneiro não re-dispara pioneer_triple
  const rare4 = service.check(u1, scope, 'tournament_win', {}, {}, 7000);
  assert.equal(rare4.some((a) => a.id === 'pioneer_triple'), false);
});

// ============================================================================
// 4. COBERTURA COMPORTAMENTAL DAS 75 CONQUISTAS + ANTI-FARMING
// ============================================================================
test('achievements v2: todas as 75 conquistas são desbloqueáveis pelos eventos do motor', () => {
  const { service } = createServices();
  const scope = uniqueGroup();
  const u = uniqueJid();
  const other = uniqueJid();
  let now = 1_700_000_000_000;
  const unlockedIds = new Set();

  const fire = (event, ctx = {}) => {
    now += 1000;
    const res = service.check(u, scope, event, ctx, {}, now);
    for (const a of res) unlockedIds.add(a.id);
    return res;
  };

  // 1. Economia (12)
  fire('coins', { coins: 50000 }); // coins_2k, coins_50k
  fire('stock_buy', { qty: 1 }); // first_share
  fire('property_buy'); // first_property
  fire('property_collect', { amount: 500 }); // collect_500
  fire('daily_claim', { streak: 30, xpBlocked: true }); // daily_streak_7, daily_streak_30, wanted_5_and_dead
  fire('shop_buy', { itemId: 'iate_dourado' }); // yacht_owner
  fire('stock_sell', { realized: 500 }); // stock_profit_500
  fire('stock_sell', { realized: -200 }); // stock_panic_sell
  fire('job_passed', { passed: true, jobId: 'estagiario' });
  fire('job_passed', { passed: true, jobId: 'bombeiro' });
  fire('job_passed', { passed: true, jobId: 'hacker' }); // clt_master, hacker_job_ace
  for (let i = 0; i < 10; i++) fire('freela_work'); // freela_10

  // 2. Cassino (13)
  for (let i = 0; i < 5; i++) fire('crash_loss', { crashPoint: 1.1 }); // crash_unlucky_5, crash_greed_101
  fire('crash_win', { mult: 10 }); // longshot_win, crash_10x
  fire('roulette_spin', { win: true, ball: 0, laPartage: true }); // roulette_zero, roulette_lapartage
  fire('slot_spin', { mult: 20 }); // slot_diamond_triple
  fire('jackpot_hit', { jackpotHit: 1000 }); // jackpot_winner
  fire('bj_finish', { natural: true, win: true, playerTotal: 21 }); // bj_natural_21
  for (let i = 0; i < 5; i++) fire('bj_finish', { playerTotal: 22 }); // bj_bust_5
  for (let i = 0; i < 10; i++) fire('dice_duel_win', { winnerJid: u, loserJid: other }); // dice_duel_10
  for (let i = 0; i < 5; i++) fire('pvp_bet_win', { winnerJid: u, loserJid: other }); // pvp_bet_5
  fire('tournament_win'); // casino_tournament_champ

  // 3. Crime & Lei (11)
  for (let i = 0; i < 5; i++) {
    fire('assault_win', {
      mode: 'bank',
      wantedLevel: 5,
      isNuclear: i === 0,
      isNpc: false,
      stolen: 50,
      targetIsTop1Coins: true,
      scopeUsersCount: 5,
    }); // heist_bank_5, public_enemy_5, nuclear_launch, robin_hood_reverse
  }
  for (let i = 0; i < 10; i++) fire('assault_win', { mode: 'shop' }); // total 15 -> assault_win_15
  for (let i = 0; i < 10; i++) fire('assault_fail', { waivedByLawyer: i === 0 }); // assault_fail_10, supreme_lawyer_save
  fire('bounty_claimed', { claimed: true }); // bounty_hunter
  fire('bounty_placed', { rawAmount: 100 }); // bounty_wanted_target
  fire('purga_defend', { defended: true }); // purga_survivor
  for (let i = 0; i < 3; i++) fire('purga_assault_win'); // purga_sniper

  // 4. Social & Vínculos (12)
  for (let i = 0; i < 3; i++) fire('marry'); // marry_3
  for (let i = 0; i < 3; i++) fire('divorce', { litigationBonus: i === 0 ? 100 : 0 }); // divorce_3, divorce_litigation
  fire('coins_pay', { amount: 1000 }); // generous_pix
  fire('faction_create'); // faction_founder
  fire('faction_bridge_ok', { ready: true, debuff: false, score: 0.65 }); // faction_bridge_healthy
  fire('bond_archetype', { archetypeKey: 'soulmates' }); // bond_soulmates
  fire('bond_archetype', { archetypeKey: 'archnemesis' }); // bond_archnemesis
  fire('reaction_counter_slap', { isCounterSlap: true }); // counter_slap
  fire('reaction_critical', { procType: 'critical_reaction' }); // critical_hug_kiss
  fire('trial_resolved', { status: 'convicted' }); // trial_convictor
  fire('trial_resolved', { status: 'acquitted', penaltyCoins: 50 }); // trial_bad_faith

  // 5. Caos & Zoeira (8) (wanted_5_and_dead já desbloqueada)
  for (let i = 0; i < 10; i++) fire('cancel'); // cancel_10
  for (let i = 0; i < 5; i++) fire('russian_pull', { died: false }); // russian_survivor_5
  fire('russian_pull', { died: true, pullsCount: 1 }); // russian_first_bullet
  for (let i = 0; i < 10; i++) fire('oracle'); // oracle_believer
  for (let i = 0; i < 5; i++) fire('tarot'); // tarot_mystic
  for (let i = 0; i < 3; i++) fire('letter_sent'); // news_columnist
  fire('qmp_win', { totalVotes: 3 }); // qmp_winner

  // 6. Jogos & Desafios (7) (hacker_job_ace já desbloqueada)
  for (let i = 0; i < 10; i++) fire('challenge_win', { solveTimeMs: 15_000 }); // daily_challenge_first, daily_challenge_speed, daily_challenge_10
  for (let i = 0; i < 3; i++) fire('mission_complete'); // squad_mission_3
  fire('game_event_win', { playersCount: 2 }); // jogododia_winner
  fire('bingo_win', { full: true, playersCount: 3 }); // bingo_full_card

  // 7. Coleção & Estilo (6)
  fire('card_open', { tier: 5 }); // cards_first_pack, cards_tier5
  fire('card_trade', { tier: 1 }); // cards_trade_first
  fire('bazaar_trade', { sellerJid: u, buyerJid: other, price: 10 }); // bazaar_trader
  fire('studio_house_decorate'); // house_decorator
  fire('studio_car_tune', { cost: 50 }); // car_tuner

  // 8. Prestígio & Marcos (6) (pioneer_triple já disparada nos raros+)
  fire('level_up', { level: 25 }); // level_10, level_25
  fire('message_milestone', { messageCount: 1000 }); // msgs_1000
  fire('rank_check', { kind: 'xp', rank: 1, level: 5, totalUsers: 5 }); // top1_xp_king
  fire('rank_check', { kind: 'coins', rank: 1, coins: 1000, totalUsers: 5 }); // top1_coins_tycoon

  const missing = Object.keys(ACHIEVEMENTS).filter((id) => !unlockedIds.has(id));
  assert.deepEqual(missing, [], `Conquistas não desbloqueadas: ${missing.join(', ')}`);
  assert.equal(unlockedIds.size, 75);
});

test('achievements v2: guardas anti-farming bloqueiam exploração trivial', () => {
  const { achievementRepository, service } = createServices();
  const scope = uniqueGroup();
  const u = uniqueJid();
  const other = uniqueJid();

  // coins_pay < 20 ou replayed: true NÃO conta
  service.check(u, scope, 'coins_pay', { amount: 19 }, {});
  service.check(u, scope, 'coins_pay', { amount: 1500, replayed: true }, {});
  assert.equal(achievementRepository.getProgress(scope, u, 'pay_total_coins'), 0);
  assert.equal(achievementRepository.has(scope, u, 'generous_pix'), false);

  // bazaar_trade com price < 10 ou sellerJid === buyerJid NÃO conta
  service.check(u, scope, 'bazaar_trade', { sellerJid: u, buyerJid: other, price: 9 }, {});
  service.check(u, scope, 'bazaar_trade', { sellerJid: u, buyerJid: u, price: 500 }, {});
  assert.equal(achievementRepository.has(scope, u, 'bazaar_trader'), false);

  // dice_duel_win / pvp_bet_win com winnerJid === loserJid NÃO conta
  service.check(u, scope, 'dice_duel_win', { winnerJid: u, loserJid: u }, {});
  service.check(u, scope, 'pvp_bet_win', { winnerJid: u, loserJid: u }, {});
  assert.equal(achievementRepository.getProgress(scope, u, 'dice_duel_wins'), 0);
  assert.equal(achievementRepository.getProgress(scope, u, 'pvp_bet_wins'), 0);

  // top1_xp_king, top1_coins_tycoon e robin_hood_reverse com < 5 membros NÃO desbloqueiam
  service.check(u, scope, 'rank_check', { kind: 'xp', rank: 1, level: 20, totalUsers: 4 }, {});
  service.check(u, scope, 'rank_check', { kind: 'coins', rank: 1, coins: 99999, totalUsers: 4 }, {});
  service.check(
    u,
    scope,
    'assault_win',
    { isNpc: false, stolen: 500, targetIsTop1Coins: true, scopeUsersCount: 4 },
    {}
  );
  assert.equal(achievementRepository.has(scope, u, 'top1_xp_king'), false);
  assert.equal(achievementRepository.has(scope, u, 'top1_coins_tycoon'), false);
  assert.equal(achievementRepository.has(scope, u, 'robin_hood_reverse'), false);

  // qmp_win com totalVotes < 3 NÃO desbloqueia
  service.check(u, scope, 'qmp_win', { totalVotes: 2 }, {});
  assert.equal(achievementRepository.has(scope, u, 'qmp_winner'), false);

  // game_event_win com playersCount < 2 NÃO desbloqueia
  service.check(u, scope, 'game_event_win', { playersCount: 1 }, {});
  assert.equal(achievementRepository.has(scope, u, 'jogododia_winner'), false);

  // studio_car_tune com cost <= 0 ou replayed: true NÃO desbloqueia
  service.check(u, scope, 'studio_car_tune', { cost: 0 }, {});
  service.check(u, scope, 'studio_car_tune', { cost: 500, replayed: true }, {});
  assert.equal(achievementRepository.has(scope, u, 'car_tuner'), false);

  // clt_master exige os 3 cargos distintos — passar 3x em estagiario NÃO desbloqueia
  service.check(u, scope, 'job_passed', { passed: true, jobId: 'estagiario' }, {});
  service.check(u, scope, 'job_passed', { passed: true, jobId: 'estagiario' }, {});
  service.check(u, scope, 'job_passed', { passed: true, jobId: 'estagiario' }, {});
  assert.equal(achievementRepository.getProgress(scope, u, 'clt_jobs_passed_count'), 1);
  assert.equal(achievementRepository.has(scope, u, 'clt_master'), false);
});

// ============================================================================
// 5. RANKING & DESEMPATE
// ============================================================================
test('achievements v2: ranking e desempate determinístico (points > pioneer > legendary > unlocked > lastUnlockedAt ASC)', () => {
  const { achievementRepository, service } = createServices();
  const scope = uniqueGroup();
  const uPoints = uniqueJid();
  const uPioneer = uniqueJid();
  const uLegend = uniqueJid();
  const uCountEarly = uniqueJid();
  const uCountLate = uniqueJid();

  // uPoints: 300 pts (lendário 200 + épico 100)
  achievementRepository.unlock({ userJid: uPoints, scopeKey: scope, achievementId: 'yacht_owner', pioneerEligible: true, now: 1000 });
  achievementRepository.unlock({ userJid: uPoints, scopeKey: scope, achievementId: 'coins_50k', pioneerEligible: true, now: 1001 });

  // Empate em 200 pts entre uPioneer (1 pioneer), uLegend (1 lendário, 0 pioneer), uCountEarly (4x50=200, 0 pioneer, 0 lendário, t=2000), uCountLate (4x50=200, t=5000)
  achievementRepository.unlock({ userJid: uPioneer, scopeKey: scope, achievementId: 'jackpot_winner', pioneerEligible: true, now: 3000 }); // 200 pts, 1 pioneer, 1 legendary
  achievementRepository.unlock({ userJid: uLegend, scopeKey: scope, achievementId: 'yacht_owner', pioneerEligible: true, now: 3100 }); // 200 pts, 0 pioneer (uPoints foi pioneiro!), 1 legendary

  const rare4 = ['stock_profit_500', 'longshot_win', 'roulette_zero', 'casino_tournament_champ'];
  // Pre-ocupa pioneirismo desses 4 raros em um 6º usuário? Melhor: fazer um usuário só para tirar pioneirismo, ou usar 2 épicos (100+100) vs 4 raros (4x50)!
  // Vamos deixar uCountEarly e uCountLate com 200 pts cada sem pioneer nem lendário:
  // Primeiro damos os pioneirismos para uPoints? Não queremos alterar uPoints (300 pts).
  // Então damos pioneerEligible: false via repository (simulando não-pioneiro) para focar exatamente no critério de desempate!
  for (const id of rare4) {
    achievementRepository.unlock({ userJid: uCountEarly, scopeKey: scope, achievementId: id, pioneerEligible: false, now: 2000 });
    achievementRepository.unlock({ userJid: uCountLate, scopeKey: scope, achievementId: id, pioneerEligible: false, now: 5000 });
  }

  // E mais um caso para desempatar unlockedCount: uEpics (2 épicos = 200 pts, 2 unlocks) vs uCountEarly (4 raros = 200 pts, 4 unlocks)
  const uEpics = uniqueJid();
  achievementRepository.unlock({ userJid: uEpics, scopeKey: scope, achievementId: 'crash_10x', pioneerEligible: false, now: 1500 });
  achievementRepository.unlock({ userJid: uEpics, scopeKey: scope, achievementId: 'slot_diamond_triple', pioneerEligible: false, now: 1500 });

  const board = service.getLeaderboard(scope, 10);
  assert.deepEqual(
    board.map((r) => r.userJid),
    [uPoints, uPioneer, uLegend, uCountEarly, uCountLate, uEpics]
  );
  assert.equal(board[0].rank, 1);
  assert.equal(board[1].pioneerCount, 1);
  assert.equal(board[2].legendaryCount, 1);
  assert.equal(board[3].unlockedCount, 4);
  assert.ok(board[3].lastUnlockedAt < board[4].lastUnlockedAt);
  assert.equal(board[5].unlockedCount, 2);
});

// ============================================================================
// 6. UX /conquistas, /rankconquistas, PNG & /perfil
// ============================================================================
test('achievements v2: UX /conquistas, proteção de secretas, /rankconquistas PNG + fallback texto, /perfil e formatAnnounce', async () => {
  const { repository, service } = createServices();
  const scope = uniqueGroup();
  const u1 = uniqueJid();
  const u2 = uniqueJid();
  const names = {
    [u1]: 'Alice',
    [u2]: 'Bruno',
  };
  const getContactDisplayName = (jid) => names[jid] || jid;

  // Semeia conquistas
  service.check(u1, scope, 'stock_sell', { realized: 600 }, {}, 1000); // stock_profit_500 (raro, pioneer)
  service.check(u1, scope, 'stock_buy', { qty: 1 }, {}, 2000); // first_share (comum)
  service.check(u2, scope, 'coins', { coins: 50000 }, {}, 3000); // coins_2k + coins_50k (pioneer)

  const replies = [];
  const reply = async (msg) => {
    replies.push(msg);
  };
  const images = [];
  const replyImage = async (buf, caption) => {
    images.push({ buf, caption });
  };

  // 1) Resumo próprio
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: [],
    achievementService: service,
    getContactDisplayName,
    reply,
    replyImage,
  });
  assert.ok(replies.at(-1).includes('Conquistas — Alice'));
  assert.ok(replies.at(-1).includes('2/75'));

  // 2) @user via mentionedJids
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['@Bruno'],
    mentionedJids: [u2],
    achievementService: service,
    getContactDisplayName,
    reply,
    replyImage,
  });
  assert.ok(replies.at(-1).includes('Conquistas — Bruno'));

  // 3) faltam
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['faltam'],
    achievementService: service,
    getContactDisplayName,
    reply,
  });
  assert.ok(replies.at(-1).includes('Próximas Conquistas'));
  assert.ok(replies.at(-1).includes('conquistas secretas ocultas'));

  // 4) secretas: bloqueadas NÃO vazam nome nem descrição — apenas ??? e dica!
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['secretas'],
    achievementService: service,
    getContactDisplayName,
    reply,
  });
  const secretsOut = replies.at(-1);
  assert.ok(secretsOut.includes('*???*'));
  assert.ok(secretsOut.includes(ACHIEVEMENTS.wanted_5_and_dead.hint));
  assert.equal(secretsOut.includes(ACHIEVEMENTS.wanted_5_and_dead.name), false, 'não deve vazar nome de secreta bloqueada');
  assert.equal(secretsOut.includes(ACHIEVEMENTS.wanted_5_and_dead.description), false, 'não deve vazar descrição de secreta bloqueada');

  // 5) categoria
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['economia'],
    achievementService: service,
    getContactDisplayName,
    reply,
  });
  assert.ok(replies.at(-1).includes('Conquistas: Economia'));
  assert.ok(replies.at(-1).includes('Lobo da Faria Lima'));
  // Secreta bloqueada da categoria economia (stock_panic_sell / Mãos de Alface) não vaza!
  assert.equal(replies.at(-1).includes('Mãos de Alface'), false);

  // 6) info <termo> — resposta neutra sem vazar nome, descrição, dica, contagem nem pioneiro!
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['info', 'Mãos', 'de', 'Alface'],
    achievementService: service,
    getContactDisplayName,
    reply,
  });
  const secretInfo = replies.at(-1);
  assert.ok(secretInfo.includes('Conquista Secreta'));
  assert.equal(secretInfo.includes('Mãos de Alface'), false);
  assert.equal(secretInfo.includes(ACHIEVEMENTS.stock_panic_sell.description), false);
  assert.equal(secretInfo.includes(ACHIEVEMENTS.stock_panic_sell.hint), false);
  assert.equal(secretInfo.includes('No grupo'), false);
  assert.equal(secretInfo.includes('Pioneiro'), false);

  // info pública desbloqueada mostra detalhes e pioneiro
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['info', 'Lobo da Faria Lima'],
    achievementService: service,
    getContactDisplayName,
    reply,
  });
  const publicInfo = replies.at(-1);
  assert.ok(publicInfo.includes('Lobo da Faria Lima'));
  assert.ok(publicInfo.includes('Pioneiro'));

  // 7) rank via /conquistas rank (PNG) e /rankconquistas (fallback texto)
  await handleAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    args: ['rank'],
    achievementService: service,
    getContactDisplayName,
    reply,
    replyImage,
  });
  assert.equal(images.length, 1);
  assert.ok(Buffer.isBuffer(images[0].buf));
  assert.deepEqual([...images[0].buf.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'magic bytes PNG');

  // Diretamente renderLeaderboardPng({ theme: 'achievements' })
  const directPng = renderLeaderboardPng({
    title: 'RANK CONQUISTAS',
    theme: 'achievements',
    entries: [{ rank: 1, displayName: 'Alice', points: 60, unlockedCount: 2, totalCatalog: 75, pioneerCount: 1 }],
  });
  assert.deepEqual([...directPng.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);

  // Fallback texto quando rankCardImage: false
  await handleRankAchievementsCommand({
    userJid: u1,
    scopeKey: scope,
    achievementService: service,
    funConfig: { rankCardImage: false },
    getContactDisplayName,
    reply,
    replyImage,
  });
  assert.ok(replies.at(-1).includes('Ranking de Conquistas'));
  assert.ok(replies.at(-1).includes(u1.split('@')[0]));

  // 8) /perfil com achievementSummary em modo texto
  repository.awardXp({ userJid: u1, scopeKey: scope, amount: 150, cooldownMs: 0 });
  const profileReplies = [];
  await handleXpCommand({
    userJid: u1,
    scopeKey: scope,
    rankService: {
      getProfile: () => ({
        stats: repository.getUserStats(u1, scope),
        rank: 1,
        total: 2,
        coinsRank: 2,
        coinsTotal: 2,
        messagesRank: 1,
        messagesTotal: 2,
      }),
    },
    achievementService: service,
    getContactDisplayName,
    reply: async (t) => profileReplies.push(t),
    funConfig: { rankCardImage: false },
  });
  assert.ok(
    profileReplies.some((t) => /Conquistas/i.test(t) && /2\/75/.test(t)),
    'perfil em texto deve incluir resumo de conquistas'
  );

  // 9) formatAnnounce: destaque secreta, pioneiro e consolidação múltipla
  const singleSecretPioneer = service.formatAnnounce(
    [{ ...ACHIEVEMENTS.wanted_5_and_dead, isPioneer: true }],
    '@Alice'
  );
  assert.ok(singleSecretPioneer.includes('CONQUISTA SECRETA DESCOBERTA!'));
  assert.ok(singleSecretPioneer.includes('PIONEIRO DO GRUPO!'));

  const multiMsg = service.formatAnnounce(
    [
      { ...ACHIEVEMENTS.coins_2k, isPioneer: false },
      { ...ACHIEVEMENTS.pioneer_triple, isPioneer: true },
    ],
    '@Alice'
  );
  assert.ok(multiMsg.includes('2 CONQUISTAS DESBLOQUEADAS'));
  assert.ok(multiMsg.includes('CONQUISTA SECRETA DESCOBERTA!'));
  assert.ok(multiMsg.includes('PIONEIRO DO GRUPO!'));
  assert.ok(multiMsg.includes('+225 pts de conquista'));
});

// ============================================================================
// 7. INTEGRAÇÃO REAL DOS HOOKS CRÍTICOS FECHADOS
// ============================================================================
test('achievements v2: integração missionService + socialHooks + daily/ship/accept dispara squad_mission_3 e anuncia', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const missionRepository = createFunMissionRepository({ getDatabase: getDb });
  const factionRepository = createFunFactionRepository({ getDatabase: getDb });
  const missionService = createMissionService({
    missionRepository,
    factionRepository,
    repository,
    achievementService,
  });
  const socialHooks = createSocialHooks({ missionService });

  const scope = uniqueGroup();
  const m1 = uniqueJid();
  const m2 = uniqueJid();
  const names = { [m1]: 'Ana', [m2]: 'Beto' };
  const getContactDisplayName = (jid) => names[jid] || jid;
  const now = Date.now();

  // Cria 2 panelinhas com 1 membro cada para spawn/createMission
  const f1Res = factionRepository.createFaction({ scopeKey: scope, name: 'Alpha', leaderJid: m1, now });
  const f2Res = factionRepository.createFaction({ scopeKey: scope, name: 'Beta', leaderJid: m2, now });
  const f1 = f1Res.faction;
  const f2 = f2Res.faction;

  const goals = [
    { id: 'daily', label: 'Daily', type: 'all_daily' },
    { id: 'bet', label: 'Bet', type: 'any_bet' },
    { id: 'ship', label: 'Ship', type: 'any_ship' },
  ];
  const members = [
    { userJid: m1, factionId: f1.id, factionName: 'Alpha' },
    { userJid: m2, factionId: f2.id, factionName: 'Beta' },
  ];

  // Missão 1 concluída via ship (handleShipCommand)
  missionRepository.createMission({ scopeKey: scope, members, goals, rewardEach: 30, now });
  missionService.onActivity({ scopeKey: scope, userJid: m1, kind: 'daily', now });
  missionService.onActivity({ scopeKey: scope, userJid: m2, kind: 'daily', now });
  missionService.onActivity({ scopeKey: scope, userJid: m1, otherJid: m2, kind: 'bet', now });
  const shipReplies = [];
  await handleShipCommand({
    userJid: m1,
    scopeKey: scope,
    relationshipService: { ship: () => ({ ok: true, percent: 88, label: 'Alma gêmea' }) },
    getContactDisplayName,
    reply: async (t) => shipReplies.push(t),
    args: ['@Beto'],
    mentionedJids: [m2],
    socialHooks,
    funConfig: {},
    achievementService,
  });
  assert.ok(shipReplies.some((t) => t.includes('Objetivo de missão mista completo')));
  assert.equal(achievementRepository.getProgress(scope, m1, 'mission_wins'), 1);
  assert.equal(achievementRepository.getProgress(scope, m2, 'mission_wins'), 1);

  // Missão 2 concluída via bet (handleAcceptCommand)
  missionRepository.createMission({ scopeKey: scope, members, goals, rewardEach: 30, now: now + 1000 });
  missionService.onActivity({ scopeKey: scope, userJid: m1, kind: 'daily', now: now + 1000 });
  missionService.onActivity({ scopeKey: scope, userJid: m2, kind: 'daily', now: now + 1000 });
  missionService.onActivity({ scopeKey: scope, userJid: m1, otherJid: m2, kind: 'ship', now: now + 1000 });
  const acceptReplies = [];
  await handleAcceptCommand({
    userJid: m2,
    scopeKey: scope,
    gameService: {
      peekIncoming: () => ({
        actionType: ACTION_TYPE.BET_COINFLIP,
        fromJid: m1,
        toJid: m2,
        payload: { amount: 10, choice: 'cara' },
      }),
      acceptBet: () => ({
        ok: true,
        fromJid: m1,
        toJid: m2,
        winnerJid: m1,
        loserJid: m2,
        side: 'cara',
        pot: 20,
        winnerCoins: 50,
      }),
    },
    getContactDisplayName,
    reply: async (t) => acceptReplies.push(t),
    socialHooks,
    funConfig: {},
    achievementService,
  });
  assert.ok(acceptReplies.some((t) => t.includes('Squad completou a missão mista')));
  assert.equal(achievementRepository.getProgress(scope, m1, 'mission_wins'), 2);

  // Missão 3 concluída via daily (handleDailyCommand) -> dispara e anuncia squad_mission_3!
  missionRepository.createMission({ scopeKey: scope, members, goals, rewardEach: 30, now: now + 2000 });
  missionService.onActivity({ scopeKey: scope, userJid: m1, kind: 'daily', now: now + 2000 });
  missionService.onActivity({ scopeKey: scope, userJid: m1, otherJid: m2, kind: 'bet', now: now + 2000 });
  missionService.onActivity({ scopeKey: scope, userJid: m1, otherJid: m2, kind: 'ship', now: now + 2000 });
  const dailyReplies = [];
  await handleDailyCommand({
    userJid: m2,
    scopeKey: scope,
    dailyService: {
      claimDaily: () => ({
        ok: true,
        claimed: true,
        xp: 20,
        coins: 50,
        dailyStreak: 1,
        totalCoins: 110,
        totalXp: 20,
      }),
    },
    socialHooks,
    achievementService,
    getContactDisplayName,
    funConfig: { dailyCoins: 50, dailyXp: 20 },
    reply: async (t) => dailyReplies.push(t),
  });
  assert.ok(dailyReplies.some((t) => t.includes('Missão do squad concluída')));
  assert.ok(
    dailyReplies.some((t) => t.includes('Operação Mistura') && t.includes(m1.split('@')[0])),
    'deve anunciar squad_mission_3 para Ana (membro 1)'
  );
  assert.ok(
    dailyReplies.some((t) => t.includes('Operação Mistura') && t.includes(m2.split('@')[0])),
    'deve anunciar squad_mission_3 para Beto (membro 2)'
  );
  assert.equal(achievementRepository.has(scope, m1, 'squad_mission_3'), true);
  assert.equal(achievementRepository.has(scope, m2, 'squad_mission_3'), true);
});

test('achievements v2: integração fun/index.js injeta achievementService em missionService e marketService expõe lawyerSaved -> supreme_lawyer_save', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const effectsRepository = createFunEffectsRepository({ getDatabase: getDb });
  const marketRepository = createFunMarketRepository({ getDatabase: getDb });

  const scope = uniqueGroup();
  const attacker = uniqueJid();
  const target = uniqueJid();
  const now = Date.now();

  repository.addCoins({ userJid: attacker, scopeKey: scope, amount: 5000, now, reason: 'seed' });
  repository.addCoins({ userJid: target, scopeKey: scope, amount: 500, now, reason: 'seed' });
  // Dá uma faca e 2 cargas de supreme_lawyer
  marketRepository.addInventory({ userJid: attacker, scopeKey: scope, itemId: 'faca', uses: 5, now });
  effectsRepository.addCharges({
    userJid: attacker,
    scopeKey: scope,
    effectKey: 'supreme_lawyer',
    charges: 2,
    now,
  });

  const marketService = createMarketService({
    repository,
    marketRepository,
    effectsRepository,
    policeService: {
      evaluate: () => ({
        immune: false,
        wantedLevel: 2,
        suspicion: 0.7,
        chancePenalty: 0.1,
        intervention: { intervene: true, roll: 0.01 },
      }),
      afterCrime: () => ({ wantedLevel: 2, wantedPoints: 35 }),
      getWantedLevel: () => 2,
    },
  });

  // 1) Heist policeBust com supreme_lawyer -> retorna lawyerSaved: true e fine: 0
  const heistBust = marketService.assault({
    attackerJid: attacker,
    heistToken: 'lojinha',
    scopeKey: scope,
    now,
  });
  assert.equal(heistBust.ok, true);
  assert.equal(heistBust.policeBust, true);
  assert.equal(heistBust.fine, 0);
  assert.equal(heistBust.lawyerSaved, true);

  // 2) PvP policeBust direto + via handleAssaultCommand -> retorna lawyerSaved: true e dispara supreme_lawyer_save
  const pvpBust = marketService.assault({
    attackerJid: attacker,
    targetJid: target,
    scopeKey: scope,
    funConfig: { assaultCooldownMs: 0, assaultFailFinePct: 0.05 },
    now: now + 1000,
  });
  assert.equal(pvpBust.ok, true);
  assert.equal(pvpBust.policeBust, true);
  assert.equal(pvpBust.fine, 0);
  assert.equal(pvpBust.lawyerSaved, true);

  // Recarrega 1 carga para o teste via handleAssaultCommand
  effectsRepository.addCharges({
    userJid: attacker,
    scopeKey: scope,
    effectKey: 'supreme_lawyer',
    charges: 1,
    now: now + 2000,
  });

  const pvpReplies = [];
  await handleAssaultCommand({
    userJid: attacker,
    scopeKey: scope,
    args: ['@Alvo'],
    mentionedJids: [target],
    marketService,
    achievementService,
    getContactDisplayName: (jid) => (jid === attacker ? 'Malandro' : 'Alvo'),
    reply: async (t) => pvpReplies.push(t),
    funConfig: { assaultCooldownMs: 0, heistShopCooldownMs: 0, assaultFailFinePct: 0.05 },
  });
  assert.ok(
    pvpReplies.some((t) => t.includes('Doutor Habeas Corpus VIP')),
    `pvpReplies inesperado: ${JSON.stringify(pvpReplies)}`
  );
  assert.ok(pvpReplies.some((t) => t.includes('Doutor Habeas Corpus')));
  assert.equal(achievementRepository.has(scope, attacker, 'supreme_lawyer_save'), true);

  // Verifica wiring real em createFunModule: missionService recebe achievementService
  const mod = createFunModule({
    getDatabase: getDb,
    achievementRepository,
    achievementService,
  });
  assert.ok(mod._services?.missionService, 'missionService deve estar exposto em _services');
  const wireScope = uniqueGroup();
  const w1 = uniqueJid();
  const w2 = uniqueJid();
  const wireMissionRepo = createFunMissionRepository({ getDatabase: getDb });
  wireMissionRepo.createMission({
    scopeKey: wireScope,
    members: [
      { userJid: w1, factionId: 'f1', factionName: 'A' },
      { userJid: w2, factionId: 'f2', factionName: 'B' },
    ],
    goals: [{ id: 'daily', label: 'Daily', type: 'all_daily' }],
    rewardEach: 25,
    now,
  });
  mod._services.socialHooks.onDaily({ scopeKey: wireScope, userJid: w1, now });
  const wireDone = mod._services.socialHooks.onDaily({ scopeKey: wireScope, userJid: w2, now });
  assert.equal(wireDone.completed, true);
  assert.equal(achievementRepository.getProgress(wireScope, w1, 'mission_wins'), 1);
  assert.equal(achievementRepository.getProgress(wireScope, w2, 'mission_wins'), 1);
});

test('achievements v2: dailyChallengeService.handleAnswer com resolveFunConfig(DEFAULT_FUN_CONFIG) (AR-001) e newsFacts inclui destaques do dia', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const dcRepo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const scopeSlow = uniqueGroup();
  const scopeFast = uniqueGroup();
  const uSlow = uniqueJid();
  const uFast = uniqueJid();
  const now = Date.now();
  const realDefaultConfig = resolveFunConfig({ ...DEFAULT_FUN_CONFIG, enabled: true });

  const dcService = createDailyChallengeService({
    repository: dcRepo,
    statsRepository: repository,
    achievementService,
    getConfig: () => realDefaultConfig,
    getContactDisplayName: () => 'Crânio',
  });

  // Acerto > 30s (45s): NÃO deve desbloquear daily_challenge_speed
  dcRepo.createChallenge({
    scopeKey: scopeSlow,
    type: 'trivia',
    data: { question: 'Capital da França?' },
    answer: 'Paris',
    launchedAt: now - 45_000,
    expiresAt: now + 600_000,
    dateStr: '2026-11-27',
  });
  const slowAns = await dcService.handleAnswer({
    scopeKey: scopeSlow,
    userJid: uSlow,
    guess: 'Paris',
    now,
  });
  assert.equal(slowAns.ok, true);
  assert.ok(slowAns.unlockedAchievements.some((a) => a.id === 'daily_challenge_first'));
  assert.equal(
    slowAns.unlockedAchievements.some((a) => a.id === 'daily_challenge_speed'),
    false,
    'acerto > 30s não deve desbloquear daily_challenge_speed'
  );
  assert.equal(achievementRepository.has(scopeSlow, uSlow, 'daily_challenge_speed'), false);

  // Acerto <= 30s (15s) com DEFAULT_FUN_CONFIG real (speedMult=1.0): DEVE desbloquear daily_challenge_speed
  dcRepo.createChallenge({
    scopeKey: scopeFast,
    type: 'trivia',
    data: { question: 'Capital do Brasil?' },
    answer: 'Brasilia',
    launchedAt: now - 15_000,
    expiresAt: now + 600_000,
    dateStr: '2026-11-27',
  });

  const ans = await dcService.handleAnswer({
    scopeKey: scopeFast,
    userJid: uFast,
    guess: 'Brasília',
    now,
  });
  assert.equal(ans.ok, true);
  assert.ok(Array.isArray(ans.unlockedAchievements));
  assert.ok(ans.unlockedAchievements.some((a) => a.id === 'daily_challenge_first'));
  assert.ok(
    ans.unlockedAchievements.some((a) => a.id === 'daily_challenge_speed'),
    'acerto <= 30s deve desbloquear daily_challenge_speed com config real'
  );
  assert.equal(achievementRepository.has(scopeFast, uFast, 'daily_challenge_speed'), true);

  // newsFacts inclui conquistas desbloqueadas do dia em collectDayConversation e collectDayFacts
  const conv = collectDayConversation({
    scopeKey: scopeFast,
    now,
    deps: { achievementRepository },
    getContactDisplayName: () => 'Crânio',
  });
  assert.ok(conv.achievementHighlights.length >= 2);
  assert.ok(conv.achievementsSummary.includes('Conquistas de destaque do dia'));

  const facts = collectDayFacts({
    scopeKey: scopeFast,
    now,
    deps: { achievementRepository, getContactDisplayName: () => 'Crânio' },
  });
  assert.ok(facts.achievementHighlights.length >= 2);
  assert.ok(facts.society.achievementsUnlocked >= 2);
});

test('achievements v2: GET /api/fun/leaderboard?kind=achievements respeita sanitização pública vs admin', async () => {
  const { achievementRepository, service: achievementService } = createServices();
  const scope = uniqueGroup();
  const u1 = uniqueJid();
  const u2 = uniqueJid();

  achievementService.check(u1, scope, 'coins', { coins: 50000 }, {}, 1000);
  achievementService.check(u2, scope, 'stock_buy', { qty: 1 }, {}, 2000);

  const funModule = createFunModule({
    getDatabase: getDb,
    achievementRepository,
    achievementService,
    getConfig: () => ({ dashboardPort: 0, dashboardHost: '127.0.0.1' }),
  });

  const oldApiKey = process.env.FUN_DASHBOARD_API_KEY;
  process.env.FUN_DASHBOARD_API_KEY = 'ach-secret-key';
  const server = await startFunDashboardServer({
    funModule,
    getConfig: () => ({ dashboardPort: 0, dashboardHost: '127.0.0.1' }),
    getContactDisplayName: (jid) => (jid === u1 ? 'Alice' : 'Bruno'),
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    // Sem token admin: userJid e scope sanitizados
    const pubRes = await fetch(
      `${base}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(scope)}`
    );
    assert.equal(pubRes.status, 200);
    const pubJson = await pubRes.json();
    assert.equal(pubJson.kind, 'achievements');
    assert.equal(pubJson.entries.length, 2);
    assert.equal(pubJson.entries[0].points, 125); // coins_2k (25) + coins_50k (100)
    assert.ok(pubJson.entries[0].userJid.startsWith('user_****'), 'userJid público deve ser mascarado');
    assert.notEqual(pubJson.entries[0].userJid, u1);
    assert.equal(pubJson.scope, scope, 'grupo @g.us é preservado na rota pública');

    // Testa também scope DM (não @g.us): scope público deve ser mascarado
    const dmScope = uniqueJid();
    achievementService.check(u1, dmScope, 'stock_buy', { qty: 1 }, {}, 3000);
    const dmPubRes = await fetch(
      `${base}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(dmScope)}`
    );
    const dmPubJson = await dmPubRes.json();
    assert.notEqual(dmPubJson.scope, dmScope, 'scope DM público deve ser mascarado');
    assert.ok(dmPubJson.scope.startsWith('user_****'));

    // Com token admin: userJid e scope reais
    const adminRes = await fetch(
      `${base}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(scope)}`,
      { headers: { 'x-api-key': 'ach-secret-key' } }
    );
    assert.equal(adminRes.status, 200);
    const adminJson = await adminRes.json();
    assert.equal(adminJson.entries[0].userJid, u1);
    assert.equal(adminJson.scope, scope);
  } finally {
    if (oldApiKey === undefined) delete process.env.FUN_DASHBOARD_API_KEY;
    else process.env.FUN_DASHBOARD_API_KEY = oldApiKey;
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

// ============================================================================
// 8. REGRESSÕES DE AUDITORIA & REVISÃO ADVERSARIAL (AR-002 .. AR-007 + HIGIENE)
// ============================================================================
test('achievements v2 (AR-002): Purga com defesa ligada (acerto, timeout no pipeline, expiração no tick sem double-count) e defesa desligada (sucesso + falha)', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const scope = uniqueGroup();
  const attacker = uniqueJid();
  const victim = uniqueJid();
  const u3 = uniqueJid();
  const u4 = uniqueJid();
  const u5 = uniqueJid();
  // 60s no passado com duração de 10min: mantém todos os timestamps de teste <= Date.now() (sem skew futuro)
  // e garante que o evento continua ativo quando handleAssaultCommand usa Date.now() em (d)/(e).
  const baseNow = Date.now() - 60_000;

  // 5+ membros no grupo, victim é #1 em coins para testar robin_hood_reverse também na Purga
  repository.addCoins({ userJid: victim, scopeKey: scope, amount: 5000, now: baseNow, reason: 'seed' });
  repository.addCoins({ userJid: attacker, scopeKey: scope, amount: 500, now: baseNow, reason: 'seed' });
  repository.addCoins({ userJid: u3, scopeKey: scope, amount: 200, now: baseNow, reason: 'seed' });
  repository.addCoins({ userJid: u4, scopeKey: scope, amount: 150, now: baseNow, reason: 'seed' });
  repository.addCoins({ userJid: u5, scopeKey: scope, amount: 100, now: baseNow, reason: 'seed' });

  const chaosEventService = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.01, // sempre acerta rolagem quando aplicável
  });

  // Ativa Purga via force
  const started = chaosEventService.tryStartEvent(scope, { chaosEventDurationMs: 600_000 }, baseNow, { force: true });
  assert.equal(started.ok, true);

  // Deixa vítima ativa no chat
  chaosEventService.registerActivity(scope, victim, baseNow);

  const funConfigOn = {
    enabled: true,
    requireGroupWhitelist: false,
    worldQuietHoursEnabled: false,
    chaosEventDefenseEnabled: true,
    chaosEventDefenseTimeoutMs: 8000,
    chaosEventDefenseDeliveryGraceMs: 2000,
    chaosEventAssaultCooldownMs: 0,
    chaosEventNoWeaponSuccess: 0.75,
    chaosEventMaxStealAmount: 200,
    achievementsEnabled: true,
  };

  // (a) Defesa certa: dispara apenas purga_survivor para a vítima, zero purga_wins/assault_win para atacante
  const p1 = chaosEventService.doCrimeAssault({
    attackerJid: attacker,
    targetJid: victim,
    scopeKey: scope,
    amount: 100,
    funConfig: funConfigOn,
    now: baseNow + 100,
  });
  assert.equal(p1.success, 'pending');

  const pipeReplies = [];
  const defendRes = await handleFunIncomingMessage(
    {
      funConfig: funConfigOn,
      repository,
      chaosEventService,
      achievementService,
      getContactDisplayName: (jid) => (jid === attacker ? 'Atacante' : 'Vitima'),
      sendText: async (_sock, _to, msg) => pipeReplies.push(msg),
    },
    {
      sock: {},
      chatJid: scope,
      actorJid: victim,
      isGroup: true,
      text: String(p1.challenge.answer),
      rawMessage: { messageTimestamp: Math.floor((baseNow + 2000) / 1000) },
    }
  );
  assert.equal(defendRes.reason, 'challenge-answered');
  assert.equal(achievementRepository.has(scope, victim, 'purga_survivor'), true);
  assert.equal(achievementRepository.getProgress(scope, attacker, 'purga_wins'), 0);
  assert.equal(achievementRepository.getProgress(scope, attacker, 'assault_win'), 0);

  // (b) Timeout via mensagem atrasada no pipeline: liquida 1x e dispara purga_wins=1 + assault_win=1 + robin_hood_reverse!
  const p2 = chaosEventService.doCrimeAssault({
    attackerJid: attacker,
    targetJid: victim,
    scopeKey: scope,
    amount: 100,
    funConfig: funConfigOn,
    now: baseNow + 10_000,
  });
  assert.equal(p2.success, 'pending');
  pipeReplies.length = 0;

  const lateRes = await handleFunIncomingMessage(
    {
      funConfig: funConfigOn,
      repository,
      chaosEventService,
      achievementService,
      getContactDisplayName: (jid) => (jid === attacker ? 'Atacante' : 'Vitima'),
      sendText: async (_sock, _to, msg) => pipeReplies.push(msg),
    },
    {
      sock: {},
      chatJid: scope,
      actorJid: victim,
      isGroup: true,
      text: String(p2.challenge.answer),
      rawMessage: { messageTimestamp: Math.floor((baseNow + 19_000) / 1000) }, // > expiresAt (18s)
    }
  );
  assert.equal(lateRes.reason, 'challenge-answered');
  assert.equal(achievementRepository.getProgress(scope, attacker, 'purga_wins'), 1);
  assert.equal(achievementRepository.getProgress(scope, attacker, 'assault_win'), 1);
  assert.equal(achievementRepository.has(scope, attacker, 'robin_hood_reverse'), true);
  assert.ok(
    pipeReplies.some(
      (m) =>
        m.includes('Destronou o Magnata') &&
        (m.includes('Atacante') || m.includes(attacker.split('@')[0]))
    )
  );

  // (c) Expiração automática no tick (fun/index.js): 2º assalto pendente expira -> purga_wins=2 (sem double-count no 2º tick)
  chaosEventService.registerActivity(scope, victim, baseNow + 25_000);
  const p3 = chaosEventService.doCrimeAssault({
    attackerJid: attacker,
    targetJid: victim,
    scopeKey: scope,
    amount: 50,
    funConfig: funConfigOn,
    now: baseNow + 25_000,
  });
  assert.equal(p3.success, 'pending');

  const tickSent = [];
  const mod = createFunModule({
    getDatabase: getDb,
    achievementRepository,
    achievementService,
    chaosEventService,
    getConfig: () => ({
      ...funConfigOn,
      groupWhitelistJids: [scope],
      requireGroupWhitelist: true,
      worldAutonomous: true,
      groupNewsEnabled: false,
      dailyChallengeEnabled: false,
    }),
    getContactDisplayName: (jid) => (jid === attacker ? 'Atacante' : 'Vitima'),
  });
  await mod.tickWorldEvents({
    sock: { user: { id: 'bot@s.whatsapp.net' } },
    sendText: async (_sock, _to, msg) => tickSent.push(msg),
    now: baseNow + 40_000, // > hardExpiresAt (25s + 8s + 2s = 35s)
  });
  assert.equal(achievementRepository.getProgress(scope, attacker, 'purga_wins'), 2);
  assert.equal(achievementRepository.getProgress(scope, attacker, 'assault_win'), 2);

  // Rodar tick de novo não deve incrementar nem duplicar!
  await mod.tickWorldEvents({
    sock: { user: { id: 'bot@s.whatsapp.net' } },
    sendText: async (_sock, _to, msg) => tickSent.push(msg),
    now: baseNow + 45_000,
  });
  assert.equal(achievementRepository.getProgress(scope, attacker, 'purga_wins'), 2);

  // (d) Defesa desligada: 3º sucesso imediato via handleAssaultCommand desbloqueia purga_sniper!
  chaosEventService.registerActivity(scope, victim, Math.max(Date.now(), baseNow + 50_000));
  const handlerReplies = [];
  await handleAssaultCommand({
    userJid: attacker,
    scopeKey: scope,
    args: ['@Vitima', '50'],
    mentionedJids: [victim],
    chaosEventService,
    repository,
    achievementService,
    getContactDisplayName: (jid) => (jid === attacker ? 'Atacante' : 'Vitima'),
    reply: async (m) => handlerReplies.push(m),
    funConfig: { ...funConfigOn, chaosEventDefenseEnabled: false },
  });
  assert.equal(achievementRepository.getProgress(scope, attacker, 'purga_wins'), 3);
  assert.equal(achievementRepository.has(scope, attacker, 'purga_sniper'), true);
  assert.ok(handlerReplies.some((m) => m.includes('Predador da Purga')));

  // (e) Falha direta na Purga (!success sem pending) dispara assault_fail
  const failChaos = createChaosEventService({
    repository,
    eventRepository,
    random: () => 0.99, // garante falha
  });
  failChaos.registerActivity(scope, u3, Date.now());
  const failReplies = [];
  await handleAssaultCommand({
    userJid: attacker,
    scopeKey: scope,
    args: ['@U3', '50'],
    mentionedJids: [u3],
    chaosEventService: failChaos,
    repository,
    achievementService,
    getContactDisplayName: () => 'Jogador',
    reply: async (m) => failReplies.push(m),
    funConfig: {
      ...funConfigOn,
      chaosEventNoWeaponSuccess: 0.1,
      chaosEventDefenseEnabled: false,
    },
  });
  assert.ok(failReplies.some((m) => m.includes('Crime falhou')));
  assert.equal(achievementRepository.getProgress(scope, attacker, 'assault_fail'), 1);
});

test('achievements v2 (AR-003): /conquistas @user oculta secreta bloqueada para o solicitante e revela para quem já tem', async () => {
  const { service } = createServices();
  const scope = uniqueGroup();
  const target = uniqueJid();
  const viewerNoSecret = uniqueJid();
  const viewerWithSecret = uniqueJid();
  const names = {
    [target]: 'Alvo',
    [viewerNoSecret]: 'Curioso',
    [viewerWithSecret]: 'Veterano',
  };
  const getContactDisplayName = (j) => names[j] || j;

  // Alvo desbloqueia secreta (stock_panic_sell = "Mãos de Alface") e pública (first_share)
  service.check(target, scope, 'stock_buy', { qty: 1 }, {}, 1000);
  service.check(target, scope, 'stock_sell', { realized: -250 }, {}, 2000);

  // Viewer sem a secreta consulta /conquistas @Alvo
  const r1 = [];
  await handleAchievementsCommand({
    userJid: viewerNoSecret,
    scopeKey: scope,
    args: ['@Alvo'],
    mentionedJids: [target],
    achievementService: service,
    getContactDisplayName,
    reply: async (m) => r1.push(m),
  });
  const outNoSecret = r1.at(-1);
  assert.ok(outNoSecret.includes('Conquistas — Alvo'));
  assert.ok(outNoSecret.includes('2/75'), 'totais devem ser preservados');
  assert.ok(outNoSecret.includes('🔒 *???* (Secreta · +25 pts)'), 'secreta nas últimas 3 deve ser mascarada');
  assert.equal(outNoSecret.includes('Mãos de Alface'), false, 'nome da secreta NÃO pode vazar');
  assert.ok(outNoSecret.includes('O Investidor'), 'conquista pública continua visível');

  // Viewer que JÁ possui a secreta vê o nome normalmente
  service.check(viewerWithSecret, scope, 'stock_sell', { realized: -250 }, {}, 3000);
  const r2 = [];
  await handleAchievementsCommand({
    userJid: viewerWithSecret,
    scopeKey: scope,
    args: ['@Alvo'],
    mentionedJids: [target],
    achievementService: service,
    getContactDisplayName,
    reply: async (m) => r2.push(m),
  });
  assert.ok(r2.at(-1).includes('Mãos de Alface'));

  // /conquistas info <id_secreta> bloqueada não vaza nome, descrição, dica, contagem nem pioneiro
  const r3 = [];
  await handleAchievementsCommand({
    userJid: viewerNoSecret,
    scopeKey: scope,
    args: ['info', 'stock_panic_sell'],
    achievementService: service,
    getContactDisplayName,
    reply: async (m) => r3.push(m),
  });
  const detailOut = r3.at(-1);
  assert.equal(detailOut.includes('Mãos de Alface'), false);
  assert.equal(detailOut.includes(ACHIEVEMENTS.stock_panic_sell.description), false);
  assert.equal(detailOut.includes(ACHIEVEMENTS.stock_panic_sell.hint), false);
  assert.equal(detailOut.includes('No grupo'), false);
  assert.equal(detailOut.includes('Pioneiro'), false);
});

test('achievements v2 (AR-004): /conquistas rank respeita disabledCommands de rankconquistas', async () => {
  const { service } = createServices();
  const scope = uniqueGroup();
  const user = uniqueJid();

  for (const sub of ['rank', 'ranking', 'top']) {
    const replies = [];
    const res = await handleAchievementsCommand({
      userJid: user,
      scopeKey: scope,
      args: [sub],
      achievementService: service,
      funConfig: { disabledCommands: ['rankconquistas'] },
      effectiveRates: { disabledCommands: ['rankconquistas'] },
      getContactDisplayName: () => 'Alice',
      reply: async (m) => replies.push(m),
      replyImage: async () => {
        throw new Error('não deveria renderizar imagem quando rankconquistas está desabilitado');
      },
    });
    assert.equal(res.handled, true);
    assert.equal(replies.at(-1), COMMAND_DISABLED_MESSAGE);
  }
});

test('achievements v2 (AR-005): GET /api/fun/leaderboard?kind=achievements sanitiza sem API key e protege @lid/phone displayName', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const scope = uniqueGroup();
  const uLid = '123456789012345@lid';
  const uNamed = uniqueJid();

  achievementService.check(uLid, scope, 'coins', { coins: 50000 }, {}, 1000);
  achievementService.check(uNamed, scope, 'stock_buy', { qty: 1 }, {}, 2000);
  repository.addCoins({ userJid: uLid, scopeKey: scope, amount: 500, now: 1000, reason: 'seed' });
  repository.addCoins({ userJid: uNamed, scopeKey: scope, amount: 100, now: 2000, reason: 'seed' });

  const funModule = createFunModule({
    getDatabase: getDb,
    achievementRepository,
    achievementService,
    getConfig: () => ({ dashboardPort: 0, dashboardHost: '127.0.0.1' }),
  });

  const oldApiKey = process.env.FUN_DASHBOARD_API_KEY;
  delete process.env.FUN_DASHBOARD_API_KEY; // Sem API key configurada!

  const serverNoKey = await startFunDashboardServer({
    funModule,
    getConfig: () => ({ dashboardPort: 0, dashboardHost: '127.0.0.1' }),
    getContactDisplayName: (jid) => (jid === uLid ? 'João 1199999-8888' : 'Alice'),
  });

  try {
    const { port } = serverNoKey.address();
    const res = await fetch(
      `http://127.0.0.1:${port}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(scope)}`
    );
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.entries.length, 2);
    assert.equal(json.entries[0].userJid, 'user_****2345');
    assert.equal(json.entries[0].displayName, 'user_****2345', 'kind=achievements público não deve vazar texto livre nem telefone embutido');
    assert.equal(json.entries[0].displayName.includes('1199999-8888'), false);
    assert.equal(json.entries[0].displayName.includes('João'), false);
    assert.ok(json.entries[1].displayName.startsWith('user_****'), 'sem admin explícito, kind=achievements sempre usa pseudônimo determinístico');
    assert.equal(json.entries[1].displayName, json.entries[1].userJid);
  } finally {
    await new Promise((resolve, reject) => serverNoKey.close((err) => (err ? reject(err) : resolve())));
    if (oldApiKey !== undefined) process.env.FUN_DASHBOARD_API_KEY = oldApiKey;
  }

  // Com API key configurada: sem header mascara; com header expõe completo
  process.env.FUN_DASHBOARD_API_KEY = 'ar005-secret';
  const serverWithKey = await startFunDashboardServer({
    funModule,
    getConfig: () => ({ dashboardPort: 0, dashboardHost: '127.0.0.1' }),
    getContactDisplayName: (jid) => (jid === uLid ? 'João 1199999-8888' : 'Alice'),
  });
  try {
    const { port } = serverWithKey.address();
    const unauth = await fetch(
      `http://127.0.0.1:${port}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(scope)}`
    );
    const unauthJson = await unauth.json();
    assert.equal(unauthJson.entries[0].userJid, 'user_****2345');
    assert.equal(unauthJson.entries[0].displayName, 'user_****2345');

    // Demais leaderboards públicos (kind=coins) com API key configurada e sem header também mascaram telefone embutido
    const coinsUnauth = await fetch(
      `http://127.0.0.1:${port}/api/fun/leaderboard?kind=coins&scope=${encodeURIComponent(scope)}`
    );
    const coinsJson = await coinsUnauth.json();
    assert.equal(coinsJson.entries[0].displayName, 'user_****2345');
    assert.equal(coinsJson.entries[1].displayName, 'Alice');

    const auth = await fetch(
      `http://127.0.0.1:${port}/api/fun/leaderboard?kind=achievements&scope=${encodeURIComponent(scope)}`,
      { headers: { 'x-api-key': 'ar005-secret' } }
    );
    const authJson = await auth.json();
    assert.equal(authJson.entries[0].userJid, uLid);
    assert.equal(authJson.entries[0].displayName, 'João 1199999-8888');
    assert.equal(authJson.entries[1].displayName, 'Alice');
  } finally {
    if (oldApiKey === undefined) delete process.env.FUN_DASHBOARD_API_KEY;
    else process.env.FUN_DASHBOARD_API_KEY = oldApiKey;
    await new Promise((resolve, reject) => serverWithKey.close((err) => (err ? reject(err) : resolve())));
  }
});

test('achievements v2 (AR-006): robin_hood_reverse usa snapshot pré-assalto (derrubar o #1 desbloqueia; contra não-#1 não)', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const effectsRepository = createFunEffectsRepository({ getDatabase: getDb });
  const marketRepository = createFunMarketRepository({ getDatabase: getDb });

  const scope = uniqueGroup();
  const attacker = uniqueJid();
  const top1 = uniqueJid();
  const runnerUp = uniqueJid();
  const m4 = uniqueJid();
  const m5 = uniqueJid();
  const now = Date.now();

  // top1 tem 1000c (#1), runnerUp tem 990c (#2), attacker tem 900c (#3), m4/m5 completam 5 membros
  repository.addCoins({ userJid: top1, scopeKey: scope, amount: 1000, now, reason: 'seed' });
  repository.addCoins({ userJid: runnerUp, scopeKey: scope, amount: 990, now, reason: 'seed' });
  repository.addCoins({ userJid: attacker, scopeKey: scope, amount: 900, now, reason: 'seed' });
  repository.addCoins({ userJid: m4, scopeKey: scope, amount: 200, now, reason: 'seed' });
  repository.addCoins({ userJid: m5, scopeKey: scope, amount: 100, now, reason: 'seed' });

  marketRepository.addInventory({ userJid: attacker, scopeKey: scope, itemId: 'faca', uses: 5, now });

  const marketService = createMarketService({
    repository,
    marketRepository,
    effectsRepository,
    // 0.35: não quebra arma (>0.06), acerta assalto (<0.55) e rouba ~23c+ (>=20c), derrubando top1 1000 -> ~977 < 990
    random: () => 0.35,
    policeService: {
      evaluate: () => ({ immune: false, wantedLevel: 0, suspicion: 0, chancePenalty: 0, intervention: { intervene: false } }),
      afterCrime: () => ({ wantedLevel: 1, wantedPoints: 10 }),
      getWantedLevel: () => 1,
    },
  });

  // 1) Assalto contra não-#1 (m4) NÃO desbloqueia robin_hood_reverse
  const rNonTop = [];
  await handleAssaultCommand({
    userJid: attacker,
    scopeKey: scope,
    args: ['@M4'],
    mentionedJids: [m4],
    marketService,
    repository,
    achievementService,
    getContactDisplayName: () => 'Jogador',
    reply: async (m) => rNonTop.push(m),
    funConfig: { assaultCooldownMs: 0, assaultMaxStealRatio: 0.12 },
  });
  assert.equal(achievementRepository.has(scope, attacker, 'robin_hood_reverse'), false);

  // 2) Assalto contra top1 (1000c -> perde ~114c, cai para ~886c < runnerUp 950c!) DEVE desbloquear!
  const rTop = [];
  await handleAssaultCommand({
    userJid: attacker,
    scopeKey: scope,
    args: ['@Magnata'],
    mentionedJids: [top1],
    marketService,
    repository,
    achievementService,
    getContactDisplayName: () => 'Jogador',
    reply: async (m) => rTop.push(m),
    funConfig: { assaultCooldownMs: 0, assaultMaxStealRatio: 0.12 },
  });
  assert.equal(
    achievementRepository.has(scope, attacker, 'robin_hood_reverse'),
    true,
    'derrubar o #1 do topo deve desbloquear robin_hood_reverse usando snapshot pré-débito'
  );
  assert.ok(rTop.some((m) => m.includes('Destronou o Magnata')));
});

test('achievements v2 (AR-007 + AR-009): qmp_winner dispara em expiração, fechamento forçado e manual com anúncio sem duplicar', async () => {
  const { achievementRepository, service: achievementService } = createServices();
  const qmpRepo = createFunQmpRepository({ getDatabase: getDb });

  let checkCalls = 0;
  const wrappedAchService = {
    ...achievementService,
    check(userJid, scopeKey, event, ctx, funConfig, now) {
      if (event === 'qmp_win') checkCalls += 1;
      return achievementService.check(userJid, scopeKey, event, ctx, funConfig, now);
    },
  };

  const unlockedCallbacks = [];
  const qmpService = createQmpService({
    qmpRepository: qmpRepo,
    achievementService: wrappedAchService,
    getConfig: () => ({ qmpEnabled: true, achievementsEnabled: true }),
    onAchievementsUnlocked: async (payload) => {
      unlockedCallbacks.push(payload);
    },
  });

  // 1) Expiração automática via ensureExpiredClosed / harvestExpired
  const scopeExp = uniqueGroup();
  const winnerExp = uniqueJid();
  const v1 = uniqueJid();
  const v2 = uniqueJid();
  const v3 = uniqueJid();
  const now = Date.now();

  const startedExp = await qmpService.startRound({
    scopeKey: scopeExp,
    userJid: v1,
    customText: 'Quem dorme na call?',
    funConfig: { qmpEnabled: true, qmpRoundDurationMs: 60_000 },
    now,
  });
  assert.equal(startedExp.ok, true);
  qmpService.castVote({ scopeKey: scopeExp, voterJid: v1, targetJid: winnerExp, now: now + 100 });
  qmpService.castVote({ scopeKey: scopeExp, voterJid: v2, targetJid: winnerExp, now: now + 200 });
  qmpService.castVote({ scopeKey: scopeExp, voterJid: v3, targetJid: winnerExp, now: now + 300 });

  // Fecha por expiração via ensureExpiredClosed -> aciona onAchievementsUnlocked 1x
  const closedIds = qmpService.ensureExpiredClosed(scopeExp, now + 120_000);
  await Promise.resolve();
  assert.equal(closedIds.length, 1);
  assert.equal(achievementRepository.has(scopeExp, winnerExp, 'qmp_winner'), true);
  assert.equal(checkCalls, 1);
  assert.equal(unlockedCallbacks.length, 1);
  assert.equal(unlockedCallbacks[0].unlockedAchievements[0].userJid, winnerExp);

  // Chamada subsequente de harvestExpired/ensureExpiredClosed não premia nem anuncia 2x
  const harvested = qmpService.harvestExpired(scopeExp, now + 130_000);
  await Promise.resolve();
  assert.equal(harvested, null);
  assert.equal(checkCalls, 1);
  assert.equal(unlockedCallbacks.length, 1);

  // 2) Fechamento forçado em startRound({ force: true }) -> aciona onAchievementsUnlocked 1x
  const scopeForce = uniqueGroup();
  const winnerForce = uniqueJid();
  const startedForce1 = await qmpService.startRound({
    scopeKey: scopeForce,
    userJid: v1,
    customText: 'Quem some do rolê?',
    funConfig: { qmpEnabled: true, qmpRoundDurationMs: 600_000 },
    now,
  });
  assert.equal(startedForce1.ok, true);
  qmpService.castVote({ scopeKey: scopeForce, voterJid: v1, targetJid: winnerForce, now: now + 100 });
  qmpService.castVote({ scopeKey: scopeForce, voterJid: v2, targetJid: winnerForce, now: now + 200 });
  qmpService.castVote({ scopeKey: scopeForce, voterJid: v3, targetJid: winnerForce, now: now + 300 });

  const startedForce2 = await qmpService.startRound({
    scopeKey: scopeForce,
    userJid: v1,
    customText: 'Nova rodada forçada',
    force: true,
    funConfig: { qmpEnabled: true, qmpRoundDurationMs: 600_000 },
    now: now + 500,
  });
  await Promise.resolve();
  assert.equal(startedForce2.ok, true);
  assert.equal(achievementRepository.has(scopeForce, winnerForce, 'qmp_winner'), true);
  assert.equal(checkCalls, 2);
  assert.equal(unlockedCallbacks.length, 2);

  // 3) Fechamento manual via handleQmpCommand(['fechar']) -> anuncia só via handler (NÃO chama onAchievementsUnlocked)
  const scopeManual = uniqueGroup();
  const winnerManual = uniqueJid();
  const startedManual = await qmpService.startRound({
    scopeKey: scopeManual,
    userJid: v1,
    customText: 'Quem atrasa todo rolê?',
    funConfig: { qmpEnabled: true, qmpRoundDurationMs: 600_000 },
    now,
  });
  assert.equal(startedManual.ok, true);
  qmpService.castVote({ scopeKey: scopeManual, voterJid: v1, targetJid: winnerManual, now: now + 100 });
  qmpService.castVote({ scopeKey: scopeManual, voterJid: v2, targetJid: winnerManual, now: now + 200 });
  qmpService.castVote({ scopeKey: scopeManual, voterJid: v3, targetJid: winnerManual, now: now + 300 });

  const qmpReplies = [];
  await handleQmpCommand({
    userJid: v1,
    scopeKey: scopeManual,
    isGroup: true,
    funConfig: { qmpEnabled: true, achievementsEnabled: true },
    qmpService,
    achievementService: wrappedAchService,
    getContactDisplayName: (j) => (j === winnerManual ? 'Campeão' : 'Votante'),
    reply: async (m) => qmpReplies.push(m),
    args: ['fechar'],
  });
  await Promise.resolve();
  assert.equal(achievementRepository.has(scopeManual, winnerManual, 'qmp_winner'), true);
  assert.equal(checkCalls, 3, 'check qmp_win deve ser chamado exatamente 1x no fechamento manual (não duplicado pelo handler)');
  assert.equal(unlockedCallbacks.length, 2, 'fechamento manual não deve disparar onAchievementsUnlocked (anúncio é feito pelo handler)');
  assert.ok(qmpReplies.some((m) => m.includes('Eleito Pelo Povo')));
});

test('achievements v2 (higiene): schema.js propaga erro real de DDL e onIncomingMessage não re-dispara message_milestone com XP bloqueado', async () => {
  // 1) schema.js não engole erro real de DDL no bloco v38 (não grava schema_version se falhar)
  const memDb = new Database(':memory:');
  try {
    memDb.exec(`ATTACH DATABASE ':memory:' AS analytics;`);
    memDb.exec(`
      CREATE TABLE analytics.fun_achievements (
        user_jid       TEXT    NOT NULL,
        scope_key      TEXT    NOT NULL,
        achievement_id TEXT    NOT NULL,
        unlocked_at    INTEGER NOT NULL,
        PRIMARY KEY (user_jid, scope_key, achievement_id)
      );
    `);
    const wrappedDb = {
      prepare: (sql) => memDb.prepare(sql),
      transaction: (fn) => memDb.transaction(fn),
      exec: (sql) => {
        if (String(sql).includes('ADD COLUMN unlock_order')) {
          throw new Error('simulated-ddl-error');
        }
        return memDb.exec(sql);
      },
    };
    assert.throws(() => ensureFunSchema(wrappedDb), /simulated-ddl-error/);
    const verRow = memDb
      .prepare(`SELECT value FROM analytics.fun_module_meta WHERE key = 'schema_version'`)
      .get();
    assert.equal(verRow, undefined, 'schema_version não deve ser gravado se DDL falhar');
  } finally {
    memDb.close();
  }

  // 2) onIncomingMessage com XP bloqueado (messageCount estacionário em 1000) não executa check
  const scope = uniqueGroup();
  const user = uniqueJid();
  let milestoneCalls = 0;
  await handleFunIncomingMessage(
    {
      funConfig: { enabled: true, requireGroupWhitelist: false, achievementsEnabled: true },
      xpService: {
        awardXp: () => ({
          applied: false,
          gained: 0,
          xp: 1000,
          level: 5,
          leveledUp: false,
          previousLevel: 5,
          reason: 'xp-morto',
          messageCount: 1000,
          xpBlockedUntil: Date.now() + 60_000,
        }),
      },
      achievementService: {
        check: (_u, _s, ev) => {
          if (ev === 'message_milestone') milestoneCalls += 1;
          return [];
        },
      },
      sendText: async () => {},
    },
    {
      sock: {},
      chatJid: scope,
      actorJid: user,
      isGroup: true,
      text: 'oi tudo bem',
    }
  );
  assert.equal(milestoneCalls, 0, 'XP bloqueado com messageCount estacionário em 1000 não deve disparar message_milestone');
});

test('achievements v2 (AR-002 + AR-008): liquidação oportunista, teto de dívida (stolen === 0) e falha de envio no tick sem perder conquistas', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const eventRepository = createFunEventRepository({ getDatabase: getDb });
  const scope = uniqueGroup();
  const attacker1 = uniqueJid();
  const attacker2 = uniqueJid();
  const victim1 = uniqueJid();
  const victim2 = uniqueJid();
  const brokeVictim = uniqueJid();
  const now = Date.now() - 120_000;

  repository.addCoins({ userJid: victim1, scopeKey: scope, amount: 500, now, reason: 'seed' });
  repository.addCoins({ userJid: victim2, scopeKey: scope, amount: 500, now, reason: 'seed' });
  repository.addCoins({ userJid: attacker1, scopeKey: scope, amount: 500, now, reason: 'seed' });
  repository.addCoins({ userJid: attacker2, scopeKey: scope, amount: 500, now, reason: 'seed' });
  // Vítima exatamente no teto de dívida (-100)
  repository.addCoinsAllowNegative({ userJid: brokeVictim, scopeKey: scope, amount: -100, now, reason: 'seed-debt' });

  const chaosEventService = createChaosEventService({
    repository,
    eventRepository,
    achievementService,
    getConfig: () => ({ enabled: true, achievementsEnabled: true }),
    random: () => 0.01,
  });

  const funConfig = {
    enabled: true,
    requireGroupWhitelist: false,
    worldQuietHoursEnabled: false,
    chaosEventDurationMs: 600_000,
    chaosEventDefenseEnabled: true,
    chaosEventDefenseTimeoutMs: 5000,
    chaosEventDefenseDeliveryGraceMs: 1000,
    chaosEventAssaultCooldownMs: 0,
    chaosEventNoWeaponSuccess: 0.75,
    chaosEventMaxStealAmount: 100,
    chaosEventMaxDebt: 100,
    achievementsEnabled: true,
  };

  const started = chaosEventService.tryStartEvent(scope, funConfig, now, { force: true });
  assert.equal(started.ok, true);

  // 1) Liquidação oportunista (4º caminho): desafio de attacker1 expira e attacker2 ataca victim1 antes do tick
  chaosEventService.registerActivity(scope, victim1, now);
  const p1 = chaosEventService.doCrimeAssault({
    attackerJid: attacker1,
    targetJid: victim1,
    scopeKey: scope,
    amount: 50,
    funConfig,
    now,
  });
  assert.equal(p1.success, 'pending');

  // Novo /crime contra victim1 após hardExpiresAt (now + 6000) liquida p1 para attacker1 e bloqueia por silêncio
  chaosEventService.registerActivity(scope, victim1, now + 8000); // falso? Não, victim1 não falou depois do roubo -> após resolve estará mudo; e activityWindow é 3min
  const opp = chaosEventService.doCrimeAssault({
    attackerJid: attacker2,
    targetJid: victim1,
    scopeKey: scope,
    amount: 50,
    funConfig,
    now: now + 10_000,
  });
  assert.equal(opp.ok, false);
  assert.equal(opp.reason, 'victim-silent-after-rob');
  assert.equal(opp.expiredAttackerJid, attacker1);
  assert.equal(achievementRepository.getProgress(scope, attacker1, 'purga_wins'), 1);
  assert.equal(achievementRepository.getProgress(scope, attacker1, 'assault_win'), 1);

  // Tick subsequente NÃO duplica p1
  const mod = createFunModule({
    getDatabase: getDb,
    achievementRepository,
    achievementService,
    chaosEventService,
    getConfig: () => ({
      ...funConfig,
      groupWhitelistJids: [scope],
      requireGroupWhitelist: true,
      worldAutonomous: true,
      groupNewsEnabled: false,
      dailyChallengeEnabled: false,
    }),
    getContactDisplayName: () => 'Jogador',
  });
  await mod.tickWorldEvents({
    sock: { user: { id: 'bot@s.whatsapp.net' } },
    sendText: async () => {},
    now: now + 12_000,
  });
  assert.equal(achievementRepository.getProgress(scope, attacker1, 'purga_wins'), 1);

  // 2) Vítima no teto de dívida (stolen === 0) NÃO incrementa purga_wins nem assault_win
  chaosEventService.registerActivity(scope, brokeVictim, now + 15_000);
  const zeroRes = chaosEventService.doCrimeAssault({
    attackerJid: attacker2,
    targetJid: brokeVictim,
    scopeKey: scope,
    amount: 50,
    funConfig: { ...funConfig, chaosEventDefenseEnabled: false },
    now: now + 16_000,
  });
  assert.equal(zeroRes.ok, true);
  assert.equal(zeroRes.success, true);
  assert.equal(zeroRes.stolen, 0);
  assert.deepEqual(zeroRes.unlockedAchievements, []);
  assert.equal(achievementRepository.getProgress(scope, attacker2, 'purga_wins'), 0);
  assert.equal(achievementRepository.getProgress(scope, attacker2, 'assault_win'), 0);

  // 3) Falha no envio de mensagem no tick com 2 liquidações: ambas conquistas salvas e 2º item não é perdido
  const vA = uniqueJid();
  const vB = uniqueJid();
  repository.addCoins({ userJid: vA, scopeKey: scope, amount: 300, now: now + 20_000, reason: 'seed' });
  repository.addCoins({ userJid: vB, scopeKey: scope, amount: 300, now: now + 20_000, reason: 'seed' });
  chaosEventService.registerActivity(scope, vA, now + 20_000);
  chaosEventService.registerActivity(scope, vB, now + 20_000);

  const aOne = uniqueJid();
  const aTwo = uniqueJid();
  repository.addCoins({ userJid: aOne, scopeKey: scope, amount: 100, now: now + 20_000, reason: 'seed' });
  repository.addCoins({ userJid: aTwo, scopeKey: scope, amount: 100, now: now + 20_000, reason: 'seed' });

  chaosEventService.doCrimeAssault({
    attackerJid: aOne,
    targetJid: vA,
    scopeKey: scope,
    amount: 40,
    funConfig,
    now: now + 20_000,
  });
  chaosEventService.doCrimeAssault({
    attackerJid: aTwo,
    targetJid: vB,
    scopeKey: scope,
    amount: 40,
    funConfig,
    now: now + 20_500,
  });

  let sendCount = 0;
  const tickRes = await mod.tickWorldEvents({
    sock: { user: { id: 'bot@s.whatsapp.net' } },
    sendText: async () => {
      sendCount += 1;
      if (sendCount === 1) throw new Error('transport-failed-on-first-item');
    },
    now: now + 35_000,
  });
  assert.equal(tickRes.ok, true);
  assert.ok(sendCount >= 2, 'falha no 1º envio não pode impedir tentativas de envio do 2º item');
  assert.equal(achievementRepository.getProgress(scope, aOne, 'purga_wins'), 1);
  assert.equal(achievementRepository.getProgress(scope, aTwo, 'purga_wins'), 1);
  assert.equal(achievementRepository.getProgress(scope, aOne, 'assault_win'), 1);
  assert.equal(achievementRepository.getProgress(scope, aTwo, 'assault_win'), 1);
});

test('achievements v2 (AR-010): daily_challenge_speed exige solveTimeMs <= 30000ms estrito (sem fallback speedMult >= 1.5)', async () => {
  const { repository, achievementRepository, service: achievementService } = createServices();
  const dcRepo = createFunDailyChallengeRepository({ getDatabase: getDb });
  const now = Date.now();

  const cases = [
    { deltaMs: 29_999, expectSpeed: true, label: '29999ms', bonusCfg: undefined },
    { deltaMs: 30_000, expectSpeed: true, label: '30000ms', bonusCfg: undefined },
    { deltaMs: 30_001, expectSpeed: false, label: '30001ms', bonusCfg: undefined },
    // Mesmo com speedMult === 1.5 ativo pela config, solveTimeMs 45000ms NÃO pode desbloquear!
    { deltaMs: 45_000, expectSpeed: false, label: '45000ms com speedMult=1.5', bonusCfg: { fast: { max: 60, mult: 1.5 } } },
  ];

  for (const tc of cases) {
    const scope = uniqueGroup();
    const user = uniqueJid();
    const dcService = createDailyChallengeService({
      repository: dcRepo,
      statsRepository: repository,
      achievementService,
      getConfig: () => ({
        ...resolveFunConfig({ ...DEFAULT_FUN_CONFIG, enabled: true }),
        ...(tc.bonusCfg ? { dailyChallengeSpeedBonus: tc.bonusCfg } : {}),
      }),
      getContactDisplayName: () => 'Crânio',
    });

    dcRepo.createChallenge({
      scopeKey: scope,
      type: 'trivia',
      data: { question: 'Capital do Brasil?' },
      answer: 'Brasilia',
      launchedAt: now - tc.deltaMs,
      expiresAt: now + 600_000,
      dateStr: '2026-11-27',
    });

    const ans = await dcService.handleAnswer({
      scopeKey: scope,
      userJid: user,
      guess: 'Brasilia',
      now,
    });
    assert.equal(ans.ok, true);
    assert.equal(
      achievementRepository.has(scope, user, 'daily_challenge_speed'),
      tc.expectSpeed,
      `caso ${tc.label}: esperado ${tc.expectSpeed}`
    );
    assert.equal(
      ans.unlockedAchievements.some((a) => a.id === 'daily_challenge_speed'),
      tc.expectSpeed,
      `caso ${tc.label}: retorno unlockedAchievements`
    );
  }
});
