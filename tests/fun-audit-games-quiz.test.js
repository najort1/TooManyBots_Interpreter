import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { ensureFunSchema } from '../fun/schema.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { createFunAccountRepository } from '../fun/db/funAccountRepository.js';
import { createFunFactionRepository } from '../fun/db/funFactionRepository.js';
import { createGameAuthService } from '../fun/games/auth.js';
import {
  createGameManager,
  GAME_TYPES,
  ROOM_STATUS,
  GAME_PRIZE_LIMITS,
} from '../fun/games/gameManager.js';
import {
  createGameRoutes,
  TEST_GAME_SCOPE_KEY,
} from '../fun/games/routes.js';
import {
  createQuizRoyaleEngine,
  generateQuizQuestions,
  QUIZ_PHASES,
  FALLBACK_QUESTIONS,
} from '../fun/games/engines/quizRoyaleEngine.js';

function createTestDatabase() {
  const db = new Database(':memory:');
  db.exec("ATTACH DATABASE ':memory:' AS analytics;");
  ensureFunSchema(db);
  return db;
}

function createMockResponse() {
  const headers = {};
  let statusCode = 200;
  let body = '';
  const written = [];
  return {
    setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
    writeHead: (code) => { statusCode = code; },
    end: (data) => { if (data !== undefined) body += data; },
    write: (data) => { body += data; written.push(data); },
    getStatus: () => statusCode,
    getBody: () => (body ? JSON.parse(body) : null),
    getRawBody: () => body,
    getWritten: () => written,
    getHeader: (k) => headers[k.toLowerCase()],
  };
}

function setupPlayersAndFactions(db, scopeKey, count = 4) {
  const getDatabase = () => db;
  const accountRepo = createFunAccountRepository({ getDatabase });
  const factionRepo = createFunFactionRepository({ getDatabase });

  const players = [];
  for (let i = 1; i <= count; i++) {
    const userJid = `551199999010${i}@s.whatsapp.net`;
    const username = `AuditUser${i}`;
    accountRepo.createAccount({ userJid, username, password: 'password123', pin: '1234' });
    players.push({ userJid, username });
  }

  const fac1 = factionRepo.createFaction({ scopeKey, name: 'AuditAlpha', leaderJid: players[0].userJid });
  const fac2 = factionRepo.createFaction({ scopeKey, name: 'AuditBeta', leaderJid: players[1].userJid });

  for (let i = 2; i < players.length; i++) {
    const targetFac = i % 2 === 0 ? fac1.faction : fac2.faction;
    factionRepo.joinFaction({ scopeKey, userJid: players[i].userJid, factionId: targetFac.id });
  }

  const playerPayloads = players.map((p, idx) => {
    const fac = idx === 0 || (idx >= 2 && idx % 2 === 0) ? fac1.faction : fac2.faction;
    return {
      userJid: p.userJid,
      username: p.username,
      faction: { id: fac.id, name: fac.name, emoji: fac.emoji || '🏴‍☠️' },
    };
  });

  return { accountRepo, factionRepo, fac1: fac1.faction, fac2: fac2.faction, players: playerPayloads };
}

test('R1 (A1): DEFAULT_FUN_CONFIG.gameMaxPrize e GAME_PRIZE_LIMITS', () => {
  assert.equal(DEFAULT_FUN_CONFIG.gameMaxPrize, 5000);
  assert.deepEqual(GAME_PRIZE_LIMITS, {
    MIN: 100,
    DEFAULT: 1000,
    MAX: 5000,
    HARD_MAX: 50000,
  });
});

test('R1 (A1): POST /api/fun/games/create rejeita escopo de producao, forca isTest/announce/prize=0 e nao derruba sala real', async (t) => {
  const db = createTestDatabase();
  const getDatabase = () => db;
  const prodScope = '120363999999999999@g.us';
  const { accountRepo, factionRepo, fac1, fac2, players } = setupPlayersAndFactions(db, TEST_GAME_SCOPE_KEY, 4);

  const sentMessages = [];
  let achievementsCalled = 0;
  const gameManager = createGameManager({
    factionRepository: { ...factionRepo, getDatabase },
    accountRepository: accountRepo,
    achievementService: {
      check: () => {
        achievementsCalled++;
        return [{ id: 'mock', name: 'Mock' }];
      },
      formatAnnounce: () => 'Conquista!',
    },
    funConfig: { gameMaxPrize: 5000 },
    sendGroupMessage: async (s, msg) => sentMessages.push({ scopeKey: s, text: msg }),
  });
  t.after(() => gameManager.cleanup());

  const authService = createGameAuthService({ accountRepository: accountRepo, factionRepository: factionRepo });

  await t.test('rejeita escopo nao permitido ou de producao com 403 test_scope_not_allowed', async () => {
    const routes = createGameRoutes({
      gameManager,
      authService,
      authorizeCreateRoom: () => true,
      allowedTestScopes: [TEST_GAME_SCOPE_KEY, prodScope],
      getProductionScopes: () => [prodScope],
      readBody: async () => ({
        scopeKey: prodScope,
        gameType: GAME_TYPES.QUIZ_ROYALE,
        isTest: false,
        announce: true,
        prize: 999999,
      }),
    });

    const req = { method: 'POST', url: '/api/fun/games/create', headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const res = createMockResponse();
    await routes.handleRequest(req, res, new URL(req.url, 'http://localhost'));
    assert.equal(res.getStatus(), 403);
    assert.equal(res.getBody().error, 'test_scope_not_allowed');

    const unknownRoutes = createGameRoutes({
      gameManager,
      authService,
      authorizeCreateRoom: () => true,
      readBody: async () => ({ scopeKey: '999999999999@g.us', gameType: GAME_TYPES.QUIZ_ROYALE }),
    });
    const res2 = createMockResponse();
    await unknownRoutes.handleRequest(req, res2, new URL(req.url, 'http://localhost'));
    assert.equal(res2.getStatus(), 403);
    assert.equal(res2.getBody().error, 'test_scope_not_allowed');
  });

  await t.test('forca isTest: true, announce: false, prize: 0 e finishGame nao credita cofre nem envia WA', async () => {
    const routes = createGameRoutes({
      gameManager,
      authService,
      authorizeCreateRoom: () => true,
      readBody: async () => ({
        scopeKey: TEST_GAME_SCOPE_KEY,
        gameType: GAME_TYPES.QUIZ_ROYALE,
        isTest: false,
        announce: true,
        prize: 999999,
      }),
    });

    const req = { method: 'POST', url: '/api/fun/games/create', headers: {}, socket: { remoteAddress: '127.0.0.1' } };
    const res = createMockResponse();
    await routes.handleRequest(req, res, new URL(req.url, 'http://localhost'));
    assert.equal(res.getStatus(), 200);
    const body = res.getBody();
    assert.equal(body.ok, true);
    assert.equal(body.room.isTest, true);
    assert.equal(body.room.announce, false);
    assert.equal(body.room.prize, 0);
    assert.equal(sentMessages.length, 0);

    const room = gameManager.getRoom(body.room.id);
    const sseMock = createMockResponse();
    room.clients.add(sseMock);

    for (const p of players) {
      gameManager.joinRoom(room.id, p);
    }
    const started = await gameManager.startGame(room.id);
    assert.equal(started, true);

    const vaultBefore = factionRepo.getById(fac1.id).vaultCoins;
    await gameManager.finishGame(room.id, fac1.id);
    const vaultAfter = factionRepo.getById(fac1.id).vaultCoins;

    assert.equal(vaultAfter, vaultBefore, 'Cofre nao pode ser creditado em sala de teste');
    assert.equal(sentMessages.length, 0, 'Nenhuma mensagem WA deve ser enviada em modo teste');
    assert.equal(achievementsCalled, 0, 'Nenhuma conquista deve ser desbloqueada em modo teste');

    const rawSse = sseMock.getRawBody();
    assert.match(rawSse, /event: game_finished/);
    assert.match(rawSse, /"prizePaid":0/);
  });

  await t.test('sala de teste nunca derruba sala real ativa (real_room_active) e sala real limita premio', async () => {
    const realRes = await gameManager.createRoom({
      scopeKey: TEST_GAME_SCOPE_KEY,
      gameType: GAME_TYPES.GRID_CTF,
      prize: 999999,
      announce: false,
      isTest: false,
    });
    assert.equal(realRes.ok, true);
    assert.equal(realRes.room.isTest, false);
    assert.equal(realRes.room.prize, 5000, 'Premio real deve ser limitado por gameMaxPrize (5000)');

    // Tenta criar sala de teste com force: true no mesmo escopo
    const testRes = await gameManager.createRoom({
      scopeKey: TEST_GAME_SCOPE_KEY,
      gameType: GAME_TYPES.QUIZ_ROYALE,
      isTest: true,
      force: true,
    });
    assert.equal(testRes.ok, false);
    assert.equal(testRes.reason, 'real_room_active');

    // A sala real deve continuar intacta
    const active = gameManager.getActiveRoomByScope(TEST_GAME_SCOPE_KEY);
    assert.ok(active);
    assert.equal(active.id, realRes.room.id);
    assert.equal(active.isTest, false);
  });
});

test('R2 (F13): Quiz Royale, Grid CTF e King of the Hill exigem room.minPlayers (4) alem de >= 2 faccoes', async (t) => {
  const db = createTestDatabase();
  const getDatabase = () => db;
  const scopeKey = TEST_GAME_SCOPE_KEY;
  const { accountRepo, factionRepo, players } = setupPlayersAndFactions(db, scopeKey, 4);

  const gameManager = createGameManager({
    factionRepository: { ...factionRepo, getDatabase },
    accountRepository: accountRepo,
    sendGroupMessage: async () => {},
  });
  t.after(() => gameManager.cleanup());

  for (const gameType of [GAME_TYPES.QUIZ_ROYALE, GAME_TYPES.GRID_CTF, GAME_TYPES.KING_OF_THE_HILL]) {
    await t.test(`${gameType}: recusa iniciar com 2 ou 3 jogadores em 2 faccoes`, async () => {
      for (const playerCount of [2, 3]) {
        const res = await gameManager.createRoom({
          scopeKey,
          gameType,
          isTest: true,
          force: true,
        });
        assert.equal(res.ok, true);

        for (let i = 0; i < playerCount; i++) {
          gameManager.joinRoom(res.room.id, players[i]);
        }

        const room = gameManager.getRoom(res.room.id);
        assert.equal(room.minPlayers, 4);
        assert.equal(room.factions.size, 2);
        assert.equal(room.players.size, playerCount);

        const started = await gameManager.startGame(room.id);
        assert.equal(started, false, `${gameType} nao deve iniciar com ${playerCount} jogadores`);
        assert.equal(room.status, ROOM_STATUS.ABORTED);
        assert.equal(room.abortReason, 'insufficient_players');
        assert.match(room.abortMessage, /4/);
      }
    });

    await t.test(`${gameType}: inicia normalmente com 4 jogadores em 2 faccoes`, async () => {
      const res = await gameManager.createRoom({
        scopeKey,
        gameType,
        isTest: true,
        force: true,
      });
      assert.equal(res.ok, true);

      for (const p of players) {
        gameManager.joinRoom(res.room.id, p);
      }

      const room = gameManager.getRoom(res.room.id);
      const started = await gameManager.startGame(room.id);
      assert.equal(started, true, `${gameType} deve iniciar com 4 jogadores em 2 faccoes`);
      assert.equal(room.status, ROOM_STATUS.IN_PROGRESS);
    });
  }
});

test('R3 (F15): Quiz Royale nao revela acerto nem pontos antes da fase de revelacao', async (t) => {
  const db = createTestDatabase();
  const getDatabase = () => db;
  const scopeKey = TEST_GAME_SCOPE_KEY;
  const { accountRepo, factionRepo, players } = setupPlayersAndFactions(db, scopeKey, 4);

  const gameManager = createGameManager({
    factionRepository: { ...factionRepo, getDatabase },
    accountRepository: accountRepo,
    sendGroupMessage: async () => {},
  });
  t.after(() => gameManager.cleanup());

  const authService = createGameAuthService({ accountRepository: accountRepo, factionRepository: factionRepo });

  const roomRes = await gameManager.createRoom({
    scopeKey,
    gameType: GAME_TYPES.QUIZ_ROYALE,
    isTest: true,
  });
  const room = gameManager.getRoom(roomRes.room.id);
  for (const p of players) {
    gameManager.joinRoom(room.id, p);
  }
  await gameManager.startGame(room.id);

  assert.equal(room.engine.getPhase(), QUIZ_PHASES.QUESTION);
  const q0 = room.engine.getQuestions()[0];

  // Autentica jogador 1 para testar via rota HTTP POST /api/fun/games/action/:roomId
  const login1 = await authService.login({
    username: players[0].username,
    password: 'password123',
    scopeKey,
  });
  assert.equal(login1.ok, true);

  const routes = createGameRoutes({
    gameManager,
    authService,
    readBody: async () => ({
      action: 'answer',
      questionIndex: 0,
      choiceIndex: q0.correctIndex,
    }),
  });

  const reqAction = {
    method: 'POST',
    url: `/api/fun/games/action/${room.id}`,
    headers: { authorization: `Bearer ${login1.token}` },
  };
  const resAction = createMockResponse();
  await routes.handleRequest(reqAction, resAction, new URL(reqAction.url, 'http://localhost'));

  assert.equal(resAction.getStatus(), 200);
  const body = resAction.getBody();
  assert.equal(body.ok, true);
  assert.equal(body.accepted, true);
  assert.equal(body.received, true);
  assert.equal(body.round, 1);

  // Nenhum campo de acerto ou pontuação pode vazar na resposta do voto
  for (const forbiddenKey of ['correct', 'isCorrect', 'points', 'pointsEarned', 'correctIndex', 'answer']) {
    assert.equal(Object.hasOwn(body, forbiddenKey), false, `Resposta HTTP nao deve conter "${forbiddenKey}"`);
  }
  // Pontuação do jogador no estado público também não deve vazar antes da revelação
  const p0State = body.room.players.find((p) => p.username === players[0].username);
  assert.equal(p0State.score, 0, 'Score do jogador nao deve ser atualizado antes da revelacao');
  assert.equal(body.room.engineState.phase, QUIZ_PHASES.QUESTION);
  assert.equal(body.room.engineState.question.correctIndex, undefined);

  // Demais jogadores respondem para disparar a transição automática para REVEAL
  await room.engine.handleAction(players[1], { action: 'answer', questionIndex: 0, choiceIndex: (q0.correctIndex + 1) % 4 });
  await room.engine.handleAction(players[2], { action: 'answer', questionIndex: 0, choiceIndex: q0.correctIndex });
  const lastVote = await room.engine.handleAction(players[3], { action: 'answer', questionIndex: 0, choiceIndex: (q0.correctIndex + 2) % 4 });
  assert.equal(lastVote.ok, true);
  assert.equal(lastVote.isCorrect, undefined);
  assert.equal(lastVote.pointsEarned, undefined);

  // Agora na fase de revelação, acertos, pontos e correctIndex devem estar computados
  assert.equal(room.engine.getPhase(), QUIZ_PHASES.REVEAL);
  const revealState = room.engine.getPublicState();
  assert.equal(revealState.question.correctIndex, q0.correctIndex);
  assert.ok(revealState.roundStats);
  const ans0 = revealState.roundStats.answers.find((a) => a.userJid === players[0].userJid);
  assert.equal(ans0.isCorrect, true);
  assert.ok(ans0.pointsEarned >= 100);
  assert.ok(room.players.get(players[0].userJid).score >= 100);
});

test('R4 (F16): Quiz Royale rejeita correctIndex ausente/invalido na sanitizacao sem converter para 0', async () => {
  const invalidCases = [
    undefined,
    null,
    '',
    '   ',
    false,
    true,
    NaN,
    1.5,
    '1.5',
    -1,
    4,
    '4',
  ];

  const badQuestions = invalidCases.map((badIdx, i) => ({
    question: `Pergunta invalida numero ${i} com tamanho suficiente?`,
    options: ['Alpha', 'Beta', 'Gamma', 'Delta'],
    correctIndex: badIdx,
    category: 'Teste',
    explanation: 'Explicacao',
  }));

  const validQuestions = [
    {
      question: 'Qual e a unica pergunta valida de indice 3?',
      options: ['Opcao A', 'Opcao B', 'Opcao C', 'Opcao D'],
      correctIndex: 3,
      category: 'Valida',
      explanation: 'D e a correta',
    },
    {
      question: 'Segunda pergunta valida com string inteira 2?',
      options: ['Um', 'Dois', 'Tres', 'Quatro'],
      correctIndex: '2',
      category: 'Valida',
      explanation: 'Tres e a correta',
    },
  ];

  // Cenario A: 12 invalidas + 2 validas -> nao atinge min 7, cai no fallback (codigo antigo aceitaria null/''/false/true!)
  const generatedFallback = await generateQuizQuestions({
    count: 7,
    funConfig: { llmEnabled: true, llmFeatures: { quizRoyale: true } },
    generateZen: async () => JSON.stringify({ questions: [...badQuestions, ...validQuestions] }),
    random: () => 0.999999,
  });

  assert.equal(generatedFallback.length, 7);
  for (const q of generatedFallback) {
    assert.equal(
      q.question.startsWith('Pergunta invalida numero'),
      false,
      `Pergunta com correctIndex invalido foi aceita: ${q.question}`
    );
  }

  // Cenario B: 12 invalidas + 7 validas -> descarta todas as invalidas e retorna exatamente as 7 validas
  const extraValid = [0, 1, 2, '0', '1'].map((idx, k) => ({
    question: `Pergunta valida extra numero ${k} com indice ${idx}?`,
    options: ['Opt 0', 'Opt 1', 'Opt 2', 'Opt 3'],
    correctIndex: idx,
    category: 'Valida',
    explanation: 'OK',
  }));
  const generatedValid = await generateQuizQuestions({
    count: 7,
    funConfig: { llmEnabled: true, llmFeatures: { quizRoyale: true } },
    generateZen: async () => JSON.stringify({ questions: [...badQuestions, ...validQuestions, ...extraValid] }),
    random: () => 0.999999,
  });

  assert.equal(generatedValid.length, 7);
  for (const q of generatedValid) {
    assert.equal(
      q.question.startsWith('Pergunta invalida numero'),
      false,
      `Pergunta com correctIndex invalido foi aceita: ${q.question}`
    );
  }
  assert.ok(generatedValid.some((q) => q.question.includes('unica pergunta valida de indice 3')));
  assert.ok(generatedValid.some((q) => q.question.includes('Segunda pergunta valida com string inteira 2')));
});
