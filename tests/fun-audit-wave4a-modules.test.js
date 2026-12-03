import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { resolveBingoRound } from '../fun/services/bingoLogic.js';
import { GOLPE_CONSTANTS } from '../fun/games/engines/tacticalResolution.js';
import { createRoundBasedGameEngine } from '../fun/games/engines/roundBasedGameEngine.js';
import { checkCommandAccess, getDefaultDisabledCommandIds } from '../fun/commands/catalog.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunNsfwVoteRepository } from '../fun/db/funNsfwVoteRepository.js';
import { routeFunCommand } from '../fun/commands/router.js';
import { FUN_COMMANDS } from '../fun/constants.js';
import { handleInativosCommand } from '../fun/commands/handlers/inativos.js';
import { createFunFarewellRepository } from '../fun/db/funFarewellRepository.js';
import { createFarewellService } from '../fun/services/farewellService.js';
import { handleDespedidaRankCommand } from '../fun/commands/handlers/despedidaRank.js';
import { validateFindingsPayload, areFactsCompatibleDuplicates } from '../fun/services/selfHealingValidators.js';
import { createFunConversationMemoryRepository } from '../fun/db/funConversationMemoryRepository.js';
import { createMemoryIngestionService } from '../fun/services/memoryIngestionService.js';
import { createMemoryRetrievalService } from '../fun/services/memoryRetrievalService.js';
import { createFunQmpRepository } from '../fun/db/funQmpRepository.js';
import { handleQmpCommand } from '../fun/commands/handlers/qmp.js';
import { createEventRepository } from '../fun/db/eventRepository.js';
import { createEventReminderService } from '../fun/events/eventReminderService.js';
import { renderEdition } from '../fun/services/news/newsRender.js';
import { createEventBatchExtractor } from '../fun/events/eventBatchExtractor.js';
import { createBufferLock } from '../fun/services/extractionAdapters/bufferLock.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-9)}${Math.floor(Math.random() * 900 + 100)}@g.us`;
}

// ── R1 (F12): bingoLogic NaN quando houseEdge ausente ou não finito ──────────
test('R1 (F12): resolveBingoRound aplica default seguro para houseEdge undefined/null/NaN', () => {
  const card = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
  const players = [{ jid: '5511900000001@s.whatsapp.net', card }];
  const drawn = [1, 2, 3, 4, 5];

  for (const opts of [{}, { houseEdge: undefined }, { houseEdge: null }, { houseEdge: 'abc' }, { houseEdge: Number.NaN }]) {
    const res = resolveBingoRound(players, drawn, 1000, opts);
    assert.equal(Number.isFinite(res.netPot), true);
    assert.equal(res.netPot, 950);
    assert.equal(res.winners[0].payout, 950);
  }
});

// ── R2 (F14): O Grande Golpe aplica bônus do time menor no roundBasedGameEngine
test('R2 (F14): roundBasedGameEngine passa bonus do time menor em Grande Golpe 3v2', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const room = {
    id: 'room_heist_bonus',
    scopeKey: uniqueGroup(),
    gameType: 'grid_ctf',
    status: 'in_progress',
    players: new Map(),
    factions: new Map([
      ['S', { id: 'S', name: 'Menor', emoji: '🔵', score: 0, members: ['s1', 's2'] }],
      ['B', { id: 'B', name: 'Maior', emoji: '🔴', score: 0, members: ['b1', 'b2', 'b3'] }],
    ]),
    clients: new Set(),
    gameManager: {
      broadcast() {},
      finishGame() {},
    },
  };
  room.players.set('s1', { userJid: 's1', username: 'S1', faction: { id: 'S' }, score: 0 });
  room.players.set('s2', { userJid: 's2', username: 'S2', faction: { id: 'S' }, score: 0 });
  room.players.set('b1', { userJid: 'b1', username: 'B1', faction: { id: 'B' }, score: 0 });
  room.players.set('b2', { userJid: 'b2', username: 'B2', faction: { id: 'B' }, score: 0 });
  room.players.set('b3', { userJid: 'b3', username: 'B3', faction: { id: 'B' }, score: 0 });

  const engine = createRoundBasedGameEngine(room, { gameType: 'grid_ctf' });
  await engine.start();
  // Round 0: smallerTeam (S) attacks. Put both S players on ponte (value 3 + bonus 1 = 4 each)
  // Put all B defenders on floresta so ponte is unblocked.
  assert.equal((await engine.handleAction({ userJid: 's1' }, { action: 'vote', choice: 'ponte' })).ok, true);
  assert.equal((await engine.handleAction({ userJid: 's2' }, { action: 'vote', choice: 'ponte' })).ok, true);
  assert.equal((await engine.handleAction({ userJid: 'b1' }, { action: 'vote', choice: 'floresta' })).ok, true);
  assert.equal((await engine.handleAction({ userJid: 'b2' }, { action: 'vote', choice: 'floresta' })).ok, true);
  assert.equal((await engine.handleAction({ userJid: 'b3' }, { action: 'vote', choice: 'floresta' })).ok, true);
  t.mock.timers.tick(GOLPE_CONSTANTS.ROUND_DURATION_MS);
  engine.cleanup();

  const scoreS = room.factions.get('S').score;
  assert.equal(scoreS, 2 * (GOLPE_CONSTANTS.ROUTE_VALUES.ponte + GOLPE_CONSTANTS.SMALLER_TEAM_BONUS));
});

// ── R3 (F24): Ajuda NSFW aponta para voto acessível no estado inicial ────────
test('R3 (F24): grupo inicial permite /nsfw_enable e bloqueia conteúdo NSFW', async () => {
  const groupRepo = createFunGroupRepository({ getDatabase: getDb });
  const groupJid = uniqueGroup();
  const rates = groupRepo.resolveEffectiveRates(groupJid);

  assert.equal(rates.permitirNsfw, false);
  assert.ok(!getDefaultDisabledCommandIds().includes(FUN_COMMANDS.NSFW_ENABLE));
  assert.ok(!getDefaultDisabledCommandIds().includes(FUN_COMMANDS.NSFW_REJECT));

  const voteAccess = checkCommandAccess({
    command: FUN_COMMANDS.NSFW_ENABLE,
    disabledCommands: rates.disabledCommands,
    permitirNsfw: rates.permitirNsfw,
  });
  assert.equal(voteAccess.disabled, false);

  const nsfwReactionAccess = checkCommandAccess({
    command: FUN_COMMANDS.REACTION,
    action: 'blowjob',
    isNsfwAction: true,
    disabledCommands: rates.disabledCommands,
    permitirNsfw: rates.permitirNsfw,
  });
  assert.equal(nsfwReactionAccess.disabled, true);

  const nsfwVoteRepository = createFunNsfwVoteRepository({ getDatabase: getDb });
  const replies = [];
  const res = await routeFunCommand({
    text: '/nsfw_enable',
    chatJid: groupJid,
    scopeKey: groupJid,
    userJid: '5511900000010@s.whatsapp.net',
    isGroup: true,
    funConfig: { prefix: '/' },
    effectiveRates: rates,
    nsfwVoteRepository,
    reply: async (msg) => replies.push(String(msg || '')),
  });
  assert.equal(res.handled, true);
  assert.notEqual(res.reason, 'dashboard-disabled');
});

// ── R4 (F25): /inativos não exclui membros normais por prefixo 5511999 ───────
test('R4 (F25): /inativos mantém membros normais com prefixo 5511999 e exclui apenas o bot', async () => {
  const replies = [];
  const memberNormal = '5511999123456@s.whatsapp.net';
  const botJid = '5511888000000@s.whatsapp.net';

  await handleInativosCommand({
    userJid: '5511900000001@s.whatsapp.net',
    scopeKey: uniqueGroup(),
    funConfig: { botJid, rankLimit: 10 },
    sock: { user: { id: botJid } },
    rankService: {
      getInactiveMembers: () => [
        { userJid: memberNormal, messageCount: 1, title: '' },
        { userJid: botJid, messageCount: 0, title: '' },
      ],
    },
    getContactDisplayName: (jid) => (jid === memberNormal ? 'Membro5511999' : 'Bot'),
    reply: async (msg) => replies.push(String(msg || '')),
  });

  assert.equal(replies.length, 1);
  assert.ok(replies[0].includes('5511999123456'), `replies[0] was: ${replies[0]}`);
  assert.ok(!replies[0].includes('5511888000000'));
});

// ── R5 (F26): Ranking de despedidas mostra posição real acima de #50 ─────────
test('R5 (F26): farewellService e despedidaRank mostram posição real além do top 50', async () => {
  const scope = uniqueGroup();
  const repo = createFunFarewellRepository({ getDatabase: getDb });
  const service = createFarewellService({
    farewellRepository: repo,
    getContactDisplayName: (jid) => jid.split('@')[0],
  });

  for (let i = 1; i <= 52; i += 1) {
    const u = `55119000${String(i).padStart(4, '0')}@s.whatsapp.net`;
    // Usuário 52 terá apenas 1 despedida (último), demais terão 2+
    const count = i === 52 ? 1 : 2;
    for (let c = 0; c < count; c += 1) {
      service.register({ scopeKey: scope, userJid: u, now: 1_000_000 + i * 10 + c });
    }
  }

  const targetUser = '551190000052@s.whatsapp.net';
  const pos = service.getUserPosition(targetUser, scope);
  assert.equal(pos.count, 1);
  assert.equal(pos.rank, 52);

  const replies = [];
  await handleDespedidaRankCommand({
    userJid: targetUser,
    scopeKey: scope,
    farewellService: service,
    reply: async (msg) => replies.push(String(msg || '')),
  });
  assert.ok(replies[0].includes('(#52)'));
});

// ── R6 (F28): Self-heal não suprime fatos distintos como duplicatas ──────────
test('R6 (F28): selfHealingValidators e repository rejeitam merge_duplicates de fatos distintos', () => {
  const scope = uniqueGroup();
  const repo = createFunConversationMemoryRepository({ getDatabase: getDb });
  const f1 = repo.create({
    scopeKey: scope,
    memoryType: 'semantic',
    subjectUserJid: '5511900000001@s.whatsapp.net',
    factText: 'gosta:café',
    factKey: 'preference:café',
    confidence: 0.8,
  }).memory;
  const f2 = repo.create({
    scopeKey: scope,
    memoryType: 'semantic',
    subjectUserJid: '5511900000001@s.whatsapp.net',
    factText: 'gosta:chá',
    factKey: 'preference:chá',
    confidence: 0.8,
  }).memory;
  const f3 = repo.create({
    scopeKey: scope,
    memoryType: 'semantic',
    subjectUserJid: '5511900000002@s.whatsapp.net',
    factText: 'gosta:café',
    factKey: 'preference:café',
    confidence: 0.8,
  }).memory;

  const factsById = new Map([
    [f1.id, f1],
    [f2.id, f2],
    [f3.id, f3],
  ]);

  const validated = validateFindingsPayload(
    {
      domain: 'conversation_memory',
      findings: [
        { targetId: f1.id, duplicateId: f2.id, action: 'merge_duplicates', confidence: 95 },
        { targetId: f1.id, duplicateId: f3.id, action: 'merge_duplicates', confidence: 95 },
      ],
    },
    { domain: 'conversation_memory', factsById }
  );
  assert.equal(validated.ok, true);
  assert.equal(validated.findings.length, 0);

  const repoMergeDiffKey = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: f1.id, duplicateId: f2.id });
  assert.equal(repoMergeDiffKey.ok, false);
  assert.equal(repoMergeDiffKey.reason, 'incompatible-duplicate');
  assert.equal(repo.getById(scope, f2.id).suppressed, false);

  const repoMergeDiffSubject = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: f1.id, duplicateId: f3.id });
  assert.equal(repoMergeDiffSubject.ok, false);
  assert.equal(repoMergeDiffSubject.reason, 'incompatible-duplicate');
  assert.equal(repo.getById(scope, f3.id).suppressed, false);
});

// ── R6b (F28/ECON-AR-05): contradição com a mesma factKey nunca é mesclada ──
test('R6b (F28): fatos contraditórios com a mesma factKey são rejeitados no validador e no repository', () => {
  const scope = uniqueGroup();
  const user = '5511900000003@s.whatsapp.net';
  const repo = createFunConversationMemoryRepository({ getDatabase: getDb });
  const ingestion = createMemoryIngestionService({ conversationMemoryRepository: repo });

  // "Eu gosto de café" e "Eu odeio café" geram a MESMA factKey (preference:café)
  // porque a ingestão não inclui o verbo na chave.
  const liked = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'Eu gosto de café', occurredAt: 1_000 });
  const hated = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'Eu odeio café', occurredAt: 2_000 });
  assert.equal(liked.ok, true);
  assert.equal(hated.ok, true);
  assert.equal(liked.memory.factKey, 'preference:café');
  assert.equal(hated.memory.factKey, 'preference:café');
  assert.equal(liked.memory.factText, 'gosto:café');
  assert.equal(hated.memory.factText, 'odeio:café');
  assert.notEqual(liked.memory.id, hated.memory.id);

  // Nenhum dos dois foi suprimido pela ingestão: os dois fatos seguem visíveis.
  const visible = repo
    .listRankable({ scopeKey: scope, now: 3_000, limit: 200 })
    .filter((memory) => memory.subjectUserJid === user);
  assert.equal(visible.length, 2);
  assert.deepEqual(visible.map((memory) => memory.factText).sort(), ['gosto:café', 'odeio:café']);

  // Validador do self-heal rejeita o merge_duplicates: os textos não são
  // idênticos após a normalização, então existe só semelhança textual.
  const factsById = new Map([
    [liked.memory.id, liked.memory],
    [hated.memory.id, hated.memory],
  ]);
  const validated = validateFindingsPayload(
    {
      domain: 'conversation_memory',
      findings: [{ targetId: liked.memory.id, duplicateId: hated.memory.id, action: 'merge_duplicates', confidence: 95 }],
    },
    { domain: 'conversation_memory', factsById }
  );
  assert.equal(validated.ok, true);
  assert.equal(validated.findings.length, 0);

  // Repository nunca suprime o fato contraditório.
  const mergeConflict = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: liked.memory.id, duplicateId: hated.memory.id });
  assert.equal(mergeConflict.ok, false);
  assert.equal(mergeConflict.reason, 'incompatible-duplicate');
  assert.equal(repo.getById(scope, liked.memory.id).suppressed, false);
  assert.equal(repo.getById(scope, hated.memory.id).suppressed, false);
  assert.equal(repo.listRankable({ scopeKey: scope, now: 3_000, limit: 200 }).filter((m) => m.subjectUserJid === user).length, 2);

  // Duplicata canônica: MESMA grafia em NFC, variando apenas composição Unicode
  // (café composto × cafe + acento combinante), caixa e espaços. É a única forma
  // de merge automático — diacríticos são preservados, não removidos.
  const genuine = repo.create({
    scopeKey: scope,
    memoryType: 'semantic',
    subjectUserJid: user,
    factText: '  GOSTO:CAFE\u0301   ',
    factKey: ' preference:cafe\u0301 ',
    confidence: 0.7,
  });
  assert.equal(genuine.ok, true);
  assert.equal(areFactsCompatibleDuplicates(liked.memory, genuine.memory), true);
  const mergeAccepted = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: liked.memory.id, duplicateId: genuine.memory.id });
  assert.equal(mergeAccepted.ok, true);
  assert.equal(repo.getById(scope, genuine.memory.id).suppressed, true);
  assert.equal(repo.getById(scope, liked.memory.id).suppressed, false);
  const stillVisible = repo.listRankable({ scopeKey: scope, now: 3_000, limit: 200 }).filter((m) => m.subjectUserJid === user);
  assert.equal(stillVisible.length, 2, `gosto:café e a variante NFC viraram um fato; odeio:café continua visível: ${JSON.stringify(stillVisible.map((m) => m.factText))}`);
  assert.ok(stillVisible.some((m) => m.factText === 'odeio:café'));
});

// ── R6c (F28): semelhança textual alta NÃO autoriza merge automático ────────
test('R6c (F28): overlap de tokens sem igualdade normalizada não autoriza merge automático', () => {
  const scope = uniqueGroup();
  const user = '5511900000004@s.whatsapp.net';
  const repo = createFunConversationMemoryRepository({ getDatabase: getDb });
  const base = { scopeKey: scope, memoryType: 'semantic', subjectUserJid: user, confidence: 0.8 };

  // Pares com alta similaridade lexical e NENHUMA contradição explícita:
  // mesmos tokens, mas números/qualificadores diferentes. Jaccard alto aqui não
  // pode suprimir nenhum dos dois fatos.
  const pairs = [
    ['gosto de 2 cafés por dia', 'gosto de 3 cafés por dia', 'preference:café', 'preference:café'],
    ['gosto de café sem açúcar', 'gosto de café com açúcar', 'preference:café', 'preference:café'],
    ['Prefere café sem açúcar', 'Prefere café sem açúcar mesmo', 'cafe', 'cafe'],
  ];

  for (const [leftText, rightText, leftKey, rightKey] of pairs) {
    const left = repo.create({ ...base, factText: leftText, factKey: leftKey });
    const right = repo.create({ ...base, factText: rightText, factKey: rightKey });
    assert.equal(areFactsCompatibleDuplicates(left.memory, right.memory), false, `predicado aceitou "${leftText}" ≈ "${rightText}"`);

    const factsById = new Map([
      [left.memory.id, left.memory],
      [right.memory.id, right.memory],
    ]);
    const validated = validateFindingsPayload(
      {
        domain: 'conversation_memory',
        findings: [{ targetId: left.memory.id, duplicateId: right.memory.id, action: 'merge_duplicates', confidence: 99 }],
      },
      { domain: 'conversation_memory', factsById }
    );
    assert.equal(validated.ok, true);
    assert.equal(validated.findings.length, 0, `validador aceitou merge de "${leftText}" com "${rightText}"`);

    const merged = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: left.memory.id, duplicateId: right.memory.id });
    assert.equal(merged.ok, false);
    assert.equal(merged.reason, 'incompatible-duplicate');
    assert.equal(repo.getById(scope, left.memory.id).suppressed, false);
    assert.equal(repo.getById(scope, right.memory.id).suppressed, false);
  }

  // Controle positivo: igualdade após NFC/caixa/espaço continua aceita — mesma
  // grafia, aqui em forma decomposta (cafe + U+0301) contra a composta (café).
  const canonicalA = repo.create({ ...base, factText: 'gosto:café', factKey: 'preference:café' }).memory;
  const canonicalB = repo.create({ ...base, factText: '  GOSTO:CAFE\u0301  ', factKey: 'preference:cafe\u0301' }).memory;
  assert.equal(areFactsCompatibleDuplicates(canonicalA, canonicalB), true);
});

// ── R6d (F28): diacrítico é conteúdo — coco e cocô não podem ser mesclados ──
test('R6d (F28): ingestão de "coco" e "cocô" mantém fatos distintos e merge é rejeitado', () => {
  const scope = uniqueGroup();
  const user = '5511900000005@s.whatsapp.net';
  const repo = createFunConversationMemoryRepository({ getDatabase: getDb });
  const ingestion = createMemoryIngestionService({ conversationMemoryRepository: repo });

  const coco = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'Eu gosto de coco', occurredAt: 1_000 });
  const cocoAcento = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'Eu gosto de cocô', occurredAt: 2_000 });
  assert.equal(coco.ok, true);
  assert.equal(cocoAcento.ok, true);
  assert.equal(coco.memory.factText, 'gosto:coco');
  assert.equal(cocoAcento.memory.factText, 'gosto:cocô');
  assert.equal(coco.memory.factKey, 'preference:coco');
  assert.equal(cocoAcento.memory.factKey, 'preference:cocô');
  assert.notEqual(coco.memory.id, cocoAcento.memory.id);
  assert.equal(areFactsCompatibleDuplicates(coco.memory, cocoAcento.memory), false, 'coco e cocô nunca são duplicatas');

  const factsById = new Map([
    [coco.memory.id, coco.memory],
    [cocoAcento.memory.id, cocoAcento.memory],
  ]);
  const validated = validateFindingsPayload(
    {
      domain: 'conversation_memory',
      findings: [{ targetId: coco.memory.id, duplicateId: cocoAcento.memory.id, action: 'merge_duplicates', confidence: 99 }],
    },
    { domain: 'conversation_memory', factsById }
  );
  assert.equal(validated.ok, true);
  assert.equal(validated.findings.length, 0, 'validador aceitou merge de coco com cocô');

  const merged = repo.mergeDuplicateMemories({ scopeKey: scope, primaryId: coco.memory.id, duplicateId: cocoAcento.memory.id });
  assert.equal(merged.ok, false);
  assert.equal(merged.reason, 'incompatible-duplicate');
  assert.equal(repo.getById(scope, coco.memory.id).suppressed, false);
  assert.equal(repo.getById(scope, cocoAcento.memory.id).suppressed, false);
  const visible = repo.listRankable({ scopeKey: scope, now: 3_000, limit: 200 }).filter((m) => m.subjectUserJid === user);
  assert.equal(visible.length, 2);
  assert.deepEqual(visible.map((m) => m.factText).sort(), ['gosto:coco', 'gosto:cocô']);
});

// ── R7 (F29): Preferência reafirmada explicitamente promove para confirmada ──
test('R7 (F29): preferência inferida reafirmada explicitamente é promovida e recuperada em confirmedFacts', () => {
  const scope = uniqueGroup();
  const user = '5511900000077@s.whatsapp.net';
  const repo = createFunConversationMemoryRepository({ getDatabase: getDb });
  const ingestion = createMemoryIngestionService({ conversationMemoryRepository: repo });
  const retrieval = createMemoryRetrievalService({ conversationMemoryRepository: repo });

  const first = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'acho que eu gosto de sushi', occurredAt: 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.memory.confirmationLevel, 'inferred');

  const second = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'eu gosto de sushi', occurredAt: 2000 });
  assert.equal(second.ok, true);
  assert.notEqual(second.memory.confirmationLevel, 'inferred');

  // Reafirmação inferida posterior não deve rebaixar confirmação explícita
  const third = ingestion.observe({ scopeKey: scope, authorJid: user, text: 'talvez eu gosto de sushi', occurredAt: 3000 });
  assert.notEqual(third.memory.confirmationLevel, 'inferred');

  const retrieved = retrieval.retrieve({ scopeKey: scope, text: 'sushi', participants: [user], now: 4000 });
  assert.equal(retrieved.inferredSignals.length, 0);
  assert.equal(retrieved.confirmedFacts.length, 1);
  assert.equal(retrieved.confirmedFacts[0].factKey, 'preference:sushi');
});

// ── R8 (F32): Falha operacional no QMP não vira "você já votou" ─────────────
test('R8 (F32): erro SQLite não-UNIQUE em funQmpRepository não é mascarado como already-voted', async () => {
  const fakeDb = {
    exec() {},
    prepare(sql) {
      if (sql.includes('SELECT * FROM analytics.fun_qmp_questions')) {
        return {
          get: () => ({
            id: 'q1',
            scope_key: 'g1@g.us',
            question_text: 'Quem?',
            status: 'active',
            expires_at: Date.now() + 60_000,
            week_key: '2026-W49',
            created_at: Date.now(),
          }),
        };
      }
      if (sql.includes('SELECT 1 AS ok FROM analytics.fun_qmp_votes')) {
        return { get: () => undefined };
      }
      if (sql.includes('INSERT INTO analytics.fun_qmp_votes')) {
        return {
          run() {
            const err = new Error('database is locked');
            err.code = 'SQLITE_BUSY';
            throw err;
          },
        };
      }
      return { get: () => undefined, all: () => [], run: () => ({ changes: 0 }) };
    },
  };
  const qmpRepo = createFunQmpRepository({ getDatabase: () => fakeDb });
  assert.throws(
    () =>
      qmpRepo.registerVote({
        questionId: 'q1',
        scopeKey: 'g1@g.us',
        voterJid: '5511900000001@s.whatsapp.net',
        targetJid: '5511900000002@s.whatsapp.net',
      }),
    /database is locked/
  );

  const replies = [];
  await handleQmpCommand({
    userJid: '5511900000001@s.whatsapp.net',
    scopeKey: 'g1@g.us',
    isGroup: true,
    args: ['@5511900000002'],
    mentionedJids: ['5511900000002@s.whatsapp.net'],
    qmpService: {
      castVote() {
        const err = new Error('database is locked');
        err.code = 'SQLITE_BUSY';
        throw err;
      },
    },
    reply: async (msg) => replies.push(String(msg || '')),
  });
  assert.equal(replies.length, 1);
  assert.ok(!replies[0].includes('já votou'), `replies[0] was: ${replies[0]}`);
  assert.ok(replies[0].includes('Não deu pra registrar'), `replies[0] was: ${replies[0]}`);
});

// ── R9 (F33): Lembretes pendentes desativados são cancelados e ignorados ────
test('R9 (F33): eventRepository desativa lembretes desabilitados e eventReminderService reavalia antes de enviar', async () => {
  const scope = uniqueGroup();
  const repo = createEventRepository({ getDatabase: getDb });
  const now = 1_700_000_000_000;
  const startsAt = now + 4 * 24 * 60 * 60_000;

  const created = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000001@s.whatsapp.net',
      sourceMessageId: `msg-${now}`,
      title: 'Churrasco',
      eventType: 'churrasco',
      startsAt,
    },
    reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: true },
    now,
  });
  assert.equal(created.ok, true);

  // Desativa three_days na reconciliação
  repo.updateEvent(
    created.event.id,
    { title: 'Churrasco Atualizado' },
    { reminderSchedule: { threeDaysEnabled: false, threeHoursEnabled: true }, now: now + 1000 }
  );

  const dueAtThreeDays = repo.listDueReminders({ scopeKey: scope, now: startsAt - 2 * 24 * 60 * 60_000 });
  assert.equal(dueAtThreeDays.some((d) => d.reminder.reminderKind === 'three_days'), false);

  // Mesmo se three_hours estiver pendente no DB, se funConfig desativar no envio, não envia
  const sent = [];
  const reminderService = createEventReminderService({ eventRepository: repo });
  await reminderService.tick({
    scopeKey: scope,
    sock: {},
    sendText: async (_sock, _to, msg) => sent.push(msg),
    funConfig: { groupEventReminderThreeHoursEnabled: false },
    now: startsAt - 60_000,
  });
  assert.equal(sent.length, 0);
});

// ── R9b (F33/ECON-AR-06): filtro SQL de tipos antes do LIMIT evita starvation ─
test('R9b (F33): lote limit=1 entrega tipo habilitado mesmo com tipo desligado vencido na frente da fila', async () => {
  const scope = uniqueGroup();
  const repo = createEventRepository({ getDatabase: getDb });
  const now = 1_700_100_000_000;
  const startsAt = now + 60 * 60_000;
  const threeDaysDue = startsAt - 3 * 24 * 60 * 60_000;
  const threeHoursDue = startsAt - 3 * 60 * 60_000;

  // Evento A: apenas three_days habilitado → fica pendente e vencido ANTES de B.
  const eventADisabled = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000011@s.whatsapp.net',
      sourceMessageId: `msg-disabled-${now}`,
      title: 'Aniversário',
      eventType: 'aniversario',
      startsAt,
    },
    reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: false },
    now,
  });
  assert.equal(eventADisabled.ok, true);

  // Evento B: apenas three_hours habilitado.
  const eventBEnabled = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000012@s.whatsapp.net',
      sourceMessageId: `msg-enabled-${now}`,
      title: 'Churrasco',
      eventType: 'churrasco',
      startsAt,
    },
    reminderSchedule: { threeDaysEnabled: false, threeHoursEnabled: true },
    now,
  });
  assert.equal(eventBEnabled.ok, true);

  // Sem filtro, o lote de 1 é consumido pelo tipo desligado (cenário do defeito).
  const unfiltered = repo.listDueReminders({ scopeKey: scope, now, limit: 1 });
  assert.equal(unfiltered.length, 1);
  assert.equal(unfiltered[0].reminder.reminderKind, 'three_days');
  assert.equal(unfiltered[0].reminder.dueAt, threeDaysDue);

  // enabledTypes vazio → nada a fazer, sem consultar lote algum.
  assert.deepEqual(repo.listDueReminders({ scopeKey: scope, now, limit: 1, enabledTypes: [] }), []);

  // Filtro no SQL: apenas o tipo habilitado, já antes do LIMIT.
  const filtered = repo.listDueReminders({ scopeKey: scope, now, limit: 1, enabledTypes: ['three_hours', 'custom'] });
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0].reminder.reminderKind, 'three_hours');
  assert.equal(filtered[0].reminder.dueAt, threeHoursDue);
  assert.equal(filtered[0].event.id, eventBEnabled.event.id);

  // O tick com batchSize 1 entrega three_hours no primeiro tick (zero starvation).
  const sent = [];
  const reminderService = createEventReminderService({ eventRepository: repo });
  const results = await reminderService.tick({
    scopeKey: scope,
    sock: {},
    sendText: async (_sock, _to, msg) => sent.push(msg),
    funConfig: {
      groupEventsEnabled: true,
      groupEventReminderThreeDaysEnabled: false,
      groupEventReminderThreeHoursEnabled: true,
      groupEventReminderBatchSize: 1,
    },
    now,
  });
  assert.equal(results.length, 1);
  assert.equal(results[0].ok, true);
  assert.equal(results[0].reminderKind, 'three_hours');
  assert.equal(results[0].eventId, eventBEnabled.event.id);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].includes('Faltam 3 horas'), true);

  // O pendente desligado do evento A continua na fila (não foi consumido nem enviado).
  assert.equal(
    getDb().prepare(`SELECT status FROM analytics.fun_group_event_reminders WHERE event_id = ? AND reminder_kind = 'three_days'`).get(eventADisabled.event.id).status,
    'pending'
  );
  assert.equal(
    getDb().prepare(`SELECT status FROM analytics.fun_group_event_reminders WHERE event_id = ? AND reminder_kind = 'three_hours'`).get(eventBEnabled.event.id).status,
    'sent'
  );
});

// ── R9c (F33/ECON-AR-07): desativar tipo não pode impedir a reativação ──────
test('R9c (F33): lembrete desativado vira skipped_disabled e volta a pending ao reativar; sent permanece sent', async () => {
  const scope = uniqueGroup();
  const repo = createEventRepository({ getDatabase: getDb });
  const now = 1_700_200_000_000;
  const startsAt = now + 5 * 24 * 60 * 60_000;
  const statusOf = (eventId, kind) =>
    getDb().prepare('SELECT status, due_at, sent_at FROM analytics.fun_group_event_reminders WHERE event_id = ? AND reminder_kind = ?').get(eventId, kind);

  const created = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000013@s.whatsapp.net',
      sourceMessageId: `msg-reactivate-${now}`,
      title: 'Festa',
      eventType: 'festa',
      startsAt,
    },
    reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: true },
    now,
  });
  assert.equal(created.ok, true);
  const eventId = created.event.id;
  assert.equal(statusOf(eventId, 'three_hours').status, 'pending');

  // Desativa three_hours: o pendente sai da fila como 'skipped_disabled'
  // (não como 'skipped_cancelled', reservado ao cancelamento do evento).
  repo.updateEvent(eventId, {}, { reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: false }, now: now + 1_000 });
  const disabledRow = statusOf(eventId, 'three_hours');
  assert.equal(disabledRow.status, 'skipped_disabled');
  assert.equal(disabledRow.sent_at, 0);
  assert.deepEqual(repo.listDueReminders({ scopeKey: scope, now: startsAt - 60_000 }).filter((d) => d.reminder.reminderKind === 'three_hours'), []);

  // Reativa e reagenda (novo starts_at) → volta a 'pending' com o novo due_at.
  const newStartsAt = startsAt + 2 * 60 * 60_000;
  const newDueAt = newStartsAt - 3 * 60 * 60_000;
  repo.updateEvent(eventId, { startsAt: newStartsAt }, { reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: true }, now: now + 2_000 });
  const reactivatedRow = statusOf(eventId, 'three_hours');
  assert.equal(reactivatedRow.status, 'pending');
  assert.equal(reactivatedRow.due_at, newDueAt);
  const dueAfterReactivate = repo.listDueReminders({ scopeKey: scope, now: newDueAt + 1 });
  assert.ok(dueAfterReactivate.some((d) => d.reminder.reminderKind === 'three_hours' && d.reminder.dueAt === newDueAt));

  // Lembrete já enviado é terminal: desativar/reativar não o faz voltar para pending.
  const earlierNow = 1_700_300_000_000;
  const earlierStartsAt = earlierNow + 24 * 60 * 60_000;
  const sentEvent = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000014@s.whatsapp.net',
      sourceMessageId: `msg-sent-${earlierNow}`,
      title: 'Almoço',
      eventType: 'almoco',
      startsAt: earlierStartsAt,
    },
    reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: true },
    now: earlierNow,
  });
  const reminderService = createEventReminderService({ eventRepository: repo });
  const sent = [];
  const firstTick = await reminderService.tick({
    scopeKey: scope,
    sock: {},
    sendText: async (_sock, _to, msg) => sent.push(msg),
    funConfig: { groupEventsEnabled: true, groupEventReminderThreeDaysEnabled: true, groupEventReminderThreeHoursEnabled: true, groupEventReminderBatchSize: 12 },
    now: earlierNow,
  });
  assert.equal(firstTick.some((r) => r.eventId === sentEvent.event.id && r.reminderKind === 'three_days' && r.ok), true);
  const sentRow = statusOf(sentEvent.event.id, 'three_days');
  assert.equal(sentRow.status, 'sent');
  assert.ok(sentRow.sent_at > 0);

  repo.updateEvent(sentEvent.event.id, {}, { reminderSchedule: { threeDaysEnabled: false, threeHoursEnabled: true }, now: earlierNow + 1_000 });
  assert.equal(statusOf(sentEvent.event.id, 'three_days').status, 'sent');
  repo.updateEvent(sentEvent.event.id, {}, { reminderSchedule: { threeDaysEnabled: true, threeHoursEnabled: true }, now: earlierNow + 2_000 });
  const afterReenable = statusOf(sentEvent.event.id, 'three_days');
  assert.equal(afterReenable.status, 'sent');
  assert.equal(afterReenable.sent_at, sentRow.sent_at);

  // Caminho defensivo do tick: skipReminder tira o pendente da fila sem marcá-lo
  // como enviado, e a reconciliação reabre o mesmo tipo depois.
  const skipEvent = repo.upsertEvent({
    event: {
      scopeKey: scope,
      authorJid: '5511900000015@s.whatsapp.net',
      sourceMessageId: `msg-skip-${earlierNow}`,
      title: 'Jantar',
      eventType: 'jantar',
      startsAt: earlierStartsAt + 3 * 24 * 60 * 60_000,
    },
    reminderSchedule: { threeDaysEnabled: false, threeHoursEnabled: true },
    now: earlierNow + 3_000,
  });
  assert.equal(skipEvent.ok, true);
  assert.equal(statusOf(skipEvent.event.id, 'three_hours').status, 'pending');
  assert.equal(repo.skipReminder({ eventId: skipEvent.event.id, reminderKind: 'three_hours', reason: 'reminder-kind-disabled', now: earlierNow + 4_000 }), true);
  assert.equal(statusOf(skipEvent.event.id, 'three_hours').status, 'skipped_disabled');
  assert.equal(repo.skipReminder({ eventId: skipEvent.event.id, reminderKind: 'three_hours', now: earlierNow + 4_500 }), false);
  repo.updateEvent(skipEvent.event.id, {}, { reminderSchedule: { threeDaysEnabled: false, threeHoursEnabled: true }, now: earlierNow + 5_000 });
  assert.equal(statusOf(skipEvent.event.id, 'three_hours').status, 'pending');
});

// ── R10 (F34): Áudio não narra citação cortada do texto do jornal ───────────
test('R10 (F34): renderEdition remove de layout.quoteLines citações cortadas por hardTruncate', () => {
  const layout = { quoteLines: [] };
  const quote1 = 'Primeira citação bem curta que deve caber se houver espaço';
  const quote2 = 'Segunda citação propositalmente longa que será cortada pelo limite duro de caracteres do jornal';
  const conversation = {
    timeline: [{ user: 'Ana', text: 'oi' }],
    highlights: [],
    mood: 'animado',
  };
  const parts = {
    headline: 'Edição Extra',
    intro: 'Introdução bem comprida para ocupar bastante espaço no texto final antes das citações.',
    commentatorBlock: '',
    detalhes: '',
    quoteLines: [quote1, quote2],
    foreshadow: '',
  };

  // maxChars pequeno o suficiente para disparar hardTruncate após o loop de quotes
  const rendered = renderEdition(conversation, {}, {
    dayLabel: '02/12',
    parts,
    maxChars: 170,
    layout,
  });

  for (const q of layout.quoteLines) {
    assert.ok(rendered.includes(`• ${q}`), `Citação no áudio deve estar intacta no texto: ${q}`);
  }
});

// ── R11 (F35): Extrator de eventos usa worldTimezone consistentemente ────────
test('R11 (F35): eventBatchExtractor formata horários das mensagens usando worldTimezone', async () => {
  const extractor = createEventBatchExtractor({
    generateZen: async ({ system, prompt }) => {
      assert.ok(system.includes('Asia/Tokyo'));
      // 2026-01-10T12:00:00Z em Asia/Tokyo (UTC+9) é 21:00; em America/Sao_Paulo (UTC-3) seria 09:00
      assert.ok(prompt.includes('21:00'), `Esperado horário em Asia/Tokyo (21:00), prompt:\n${prompt}`);
      assert.ok(!prompt.includes('09:00'), `Não deve usar America/Sao_Paulo (09:00), prompt:\n${prompt}`);
      return JSON.stringify({ operations: [] });
    },
  });

  const at = Date.UTC(2026, 0, 10, 12, 0, 0);
  await extractor.extractBatch({
    scopeKey: uniqueGroup(),
    contextCount: 0,
    batch: [{ at, name: 'Kenji', text: 'Vamos almoçar amanhã' }],
    funConfig: { groupEventsEnabled: true, worldTimezone: 'Asia/Tokyo', llm: { enabled: true } },
    now: at,
  });
});

// ── R12 (F36): BufferLock limpa mapa e isLocked retorna false após concluir ─
test('R12 (F36): bufferLock serializa chamadas concorrentes e isLocked retorna false ao terminar', async () => {
  const lock = createBufferLock();
  const key = 'group-lock-test';
  const order = [];

  assert.equal(lock.isLocked(key), false);

  const p1 = lock.withLock(key, async () => {
    assert.equal(lock.isLocked(key), true);
    order.push('start-1');
    await new Promise((r) => setTimeout(r, 20));
    order.push('end-1');
    return 1;
  });

  const p2 = lock.withLock(key, async () => {
    assert.equal(lock.isLocked(key), true);
    order.push('start-2');
    order.push('end-2');
    return 2;
  });

  assert.equal(lock.isLocked(key), true);
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, [1, 2]);
  assert.deepEqual(order, ['start-1', 'end-1', 'start-2', 'end-2']);
  assert.equal(lock.isLocked(key), false);
});
