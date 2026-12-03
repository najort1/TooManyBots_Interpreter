import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { startFunDashboardServer } from '../fun/dashboard/server.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { ensureFunSchema } from '../fun/schema.js';
import { createFunStatsRepository, _resetDefaultFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunMarketRepository } from '../fun/db/funMarketRepository.js';
import { createFunCasinoRepository } from '../fun/db/funCasinoRepository.js';
import { createFunFactionRepository } from '../fun/db/funFactionRepository.js';
import { createFunAccountRepository } from '../fun/db/funAccountRepository.js';
import { createGameManager, GAME_PRIZE_LIMITS } from '../fun/games/gameManager.js';
import { createGameAuthService } from '../fun/games/auth.js';
import { DEFAULT_GAME_TEST_KEY, TEST_GAME_SCOPE_KEY } from '../fun/games/routes.js';

test('constants: imageGenApiKey está vazia por padrão', () => {
  assert.equal(DEFAULT_FUN_CONFIG.imageGenApiKey, '');
});

test('dashboard security: bypass de ownership, rotas admin e mascaramento público', async () => {
  const scopeKey = '12345678@g.us';
  const ownerJid = '5511999990001@s.whatsapp.net';
  const visitorJid = '5511999990002@s.whatsapp.net';

  const ownerTokenData = { scopeKey, userJid: ownerJid, tokenId: 1 };
  const visitorTokenData = { scopeKey, userJid: visitorJid, tokenId: 2 };

  const houseData = {
    cleanliness: 90,
    securityLevel: 3,
  };
  const avatarData = {
    schemaVersion: 2,
    revision: 3,
    catalogRevision: 1,
    slots: { hair: 'hair_01' },
    level: 5,
  };

  const groupSettings = {
    groupJid: scopeKey,
    xpMin: 10,
    xpMax: 20,
    enabled: true,
  };

  const calls = {
    collect: 0,
    upsertGroupSettings: 0,
    launchDaily: 0,
    changelog: 0,
    chaos: 0,
    spawnGame: 0,
  };

  const mockServices = {
    repository: {
      countUsersInScope: () => 42,
      getUserStats: (jid) => ({ coins: jid === ownerJid ? 500 : 100 }),
      getLeaderboard: () => [
        { rank: 1, userJid: '5511999990001@s.whatsapp.net', xp: 1200, level: 10 },
      ],
      getCoinsLeaderboard: () => [
        { rank: 1, userJid: '5511999990001@s.whatsapp.net', coins: 500, level: 10 },
      ],
    },
    groupRepository: {
      getGroupSettings: () => ({ ...groupSettings }),
      resolveEffectiveRates: () => ({ ...groupSettings }),
      upsertGroupSettings: (input) => {
        calls.upsertGroupSettings += 1;
        return { ...input, ok: true };
      },
    },
    casinoRepository: {
      getJackpot: () => ({ pot: 777 }),
      getLeaderboard: () => [],
    },
    eventRepository: {
      get: () => ({ eventType: 'double_xp', endsAt: Date.now() + 60_000, multiplier: 2 }),
    },
    factionRepository: {
      listByScope: () => [],
    },
    houseRepository: {
      listHouses: () => [],
      listGiftsReceived: () => [],
      getHouseByPublicId: () => null,
    },
    houseService: {
      getHouse: () => ({ house: houseData, items: [] }),
      listShop: () => [{ id: 'sofa', price: 100 }],
      collect: () => {
        calls.collect += 1;
        return { ok: true, coins: 50 };
      },
      move: () => ({ ok: true, item: { id: 1, itemId: 'chair', placed: true } }),
      applyStyle: () => ({ ok: true, house: houseData, coins: 400, purchased: false }),
      place: () => ({ ok: true, item: { id: 2, itemId: 'lamp', placed: true }, coins: 350 }),
      sell: () => ({ ok: true, coins: 450 }),
      upgradeSecurity: () => ({ ok: true, house: houseData, coins: 300 }),
    },
    avatarService: {
      get: () => ({ ...avatarData }),
      publicAvatar: (s) => ({ ...s, publicOnly: true }),
      equip: () => ({ ok: true, state: { ...avatarData } }),
      apply: () => ({ ok: true, state: { ...avatarData } }),
      buy: () => ({ ok: true, state: { ...avatarData }, coins: 200 }),
    },
    visitService: {
      mural: () => ({ visits: [] }),
      visit: () => ({ ok: true, visit: { note: 'oi', createdAt: Date.now() } }),
    },
    giftService: {
      give: () => ({ ok: true, gift: { coins: 10, itemInstanceId: null } }),
    },
    robberyService: {
      rob: () => ({ ok: true, result: 'safe', item: null }),
    },
    soundSystemService: null,
    houseLinkService: {
      resolve: async (token) => {
        if (token === 'token-owner') return ownerTokenData;
        if (token === 'token-visitor') return visitorTokenData;
        return null;
      },
    },
    chaosEventService: {
      tryStartEvent: () => {
        calls.chaos += 1;
        return { ok: true, event: { scopeKey } };
      },
      formatStartAnnouncement: () => 'Chaos iniciado!',
    },
    gameManager: {
      createRoom: async ({ scopeKey: s, gameType, prize, startInMinutes, announce, force }) => {
        calls.spawnGame += 1;
        if (s === 'already-active@g.us' && !force) {
          return { ok: false, reason: 'room_already_active', room: { id: 'room-existing', scopeKey: s, gameType } };
        }
        return {
          ok: true,
          room: { id: 'room-123', scopeKey: s, gameType, prize, startsAt: Date.now() + startInMinutes * 60000, status: 'waiting' },
          gameLink: `/jogos/room-123`,
          announcementText: `Partida de ${gameType} criada!`,
        };
      },
      getActiveRoomByScope: (s) => {
        if (s === 'already-active@g.us') {
          return { id: 'room-existing', scopeKey: s, gameType: 'quiz_royale', status: 'waiting' };
        }
        return null;
      },
      publicRoomState: (r) => r,
    },
  };

  const fakeFunModule = {
    _services: mockServices,
    launchDailyChallengeForWhitelist: async () => {
      calls.launchDaily += 1;
      return { ok: true, sent: 1 };
    },
    broadcastChangelog: async () => {
      calls.changelog += 1;
      return { ok: true, sentCount: 1 };
    },
  };

  const oldApiKey = process.env.FUN_DASHBOARD_API_KEY;
  process.env.FUN_DASHBOARD_API_KEY = 'secret-admin-key';

  const server = await startFunDashboardServer({
    port: 0,
    getConfig: () => ({
      dashboardHost: '127.0.0.1',
      dashboardAllowedOrigins: ['http://127.0.0.1:3000'],
      groupWhitelistJids: [scopeKey, 'already-active@g.us'],
    }),
    funModule: fakeFunModule,
    getContactDisplayName: (jid) => (jid === ownerJid ? 'Dono Da Casa' : 'Visitante'),
    isSocketReady: () => true,
    getSock: () => ({ user: { id: 'bot@s.whatsapp.net' } }),
    sendText: async () => {},
  });

  const { port } = server.address();
  const api = `http://127.0.0.1:${port}`;

  try {
    // 1) Visão da casa para visitante vs dono
    const visitorHouseRes = await fetch(`${api}/api/fun/houses/token-owner`, {
      headers: { 'x-house-token': 'token-visitor' },
    });
    assert.equal(visitorHouseRes.status, 200);
    const visitorHouseJson = await visitorHouseRes.json();
    assert.equal(visitorHouseJson.owns, false);
    assert.equal(visitorHouseJson.coins, undefined);
    assert.equal(visitorHouseJson.host?.nickname, 'Dono Da Casa');

    const ownerHouseRes = await fetch(`${api}/api/fun/houses/token-owner`, {
      headers: { 'x-house-token': 'token-owner' },
    });
    assert.equal(ownerHouseRes.status, 200);
    const ownerHouseJson = await ownerHouseRes.json();
    assert.equal(ownerHouseJson.owns, true);
    assert.equal(ownerHouseJson.coins, 500);

    // 2) Mutações bloqueadas para quem não é dono (403)
    const collectBlocked = await fetch(`${api}/api/fun/houses/token-owner/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'token-visitor' },
      body: '{}',
    });
    assert.equal(collectBlocked.status, 403);
    assert.equal((await collectBlocked.json()).error, 'somente-dono');
    assert.equal(calls.collect, 0);

    const placeBlocked = await fetch(`${api}/api/fun/houses/token-owner/items/place`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'token-visitor' },
      body: JSON.stringify({ itemId: 'sofa', x: 1, y: 1 }),
    });
    assert.equal(placeBlocked.status, 403);

    const moveBlocked = await fetch(`${api}/api/fun/houses/token-owner/items/move`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-house-token': 'token-visitor' },
      body: JSON.stringify({ itemId: 1, x: 2, y: 2 }),
    });
    assert.equal(moveBlocked.status, 403);

    const shopBlocked = await fetch(`${api}/api/fun/houses/token-owner/shop`, {
      headers: { 'x-house-token': 'token-visitor' },
    });
    assert.equal(shopBlocked.status, 403);

    // 3) Coleta autorizada com token de dono
    const collectAllowed = await fetch(`${api}/api/fun/houses/token-owner/collect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'token-owner' },
      body: '{}',
    });
    assert.equal(collectAllowed.status, 200);
    assert.equal(calls.collect, 1);

    // 4) Rotas administrativas protegidas com requireAdmin (401 se sem admin)
    const adminRoutes = [
      { method: 'POST', path: '/api/fun/daily-challenge/launch-all', body: { type: 'guess_game' } },
      { method: 'POST', path: '/api/fun/changelog', body: { body: 'Release notas' } },
      { method: 'POST', path: '/api/fun/chaos/trigger', body: { scope: scopeKey } },
      { method: 'POST', path: '/api/fun/games/spawn', body: { scope: scopeKey, gameType: 'quiz_royale' } },
      { method: 'PUT', path: `/api/fun/groups/${encodeURIComponent(scopeKey)}/settings`, body: { enabled: false } },
      { method: 'POST', path: `/api/fun/groups/${encodeURIComponent(scopeKey)}/settings`, body: { enabled: true } },
      { method: 'POST', path: '/api/fun/llm/config', body: { zenEnabled: false } },
      { method: 'POST', path: '/api/fun/config', body: { prefix: '!' } },
    ];

    for (const route of adminRoutes) {
      const unauth = await fetch(`${api}${route.path}`, {
        method: route.method,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(route.body),
      });
      assert.equal(unauth.status, 401, `Esperava 401 em ${route.method} ${route.path}`);
      assert.equal((await unauth.json()).error, 'unauthorized');
    }

    // Com credencial de admin (header x-api-key)
    const adminHeaders = {
      'content-type': 'application/json',
      'x-api-key': 'secret-admin-key',
    };
    const launchAdmin = await fetch(`${api}/api/fun/daily-challenge/launch-all`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ type: 'guess_game' }),
    });
    assert.equal(launchAdmin.status, 200);
    assert.equal(calls.launchDaily, 1);

    const changelogAdmin = await fetch(`${api}/api/fun/changelog`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ body: 'Release v2' }),
    });
    assert.equal(changelogAdmin.status, 200);
    assert.equal(calls.changelog, 1);

    const chaosAdmin = await fetch(`${api}/api/fun/chaos/trigger`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: scopeKey }),
    });
    assert.equal(chaosAdmin.status, 200);
    assert.equal(calls.chaos, 1);

    const settingsAdmin = await fetch(`${api}/api/fun/groups/${encodeURIComponent(scopeKey)}/settings`, {
      method: 'PUT',
      headers: adminHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(settingsAdmin.status, 200);
    assert.equal(calls.upsertGroupSettings, 1);

    const spawnNoScope = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ gameType: 'quiz_royale' }),
    });
    assert.equal(spawnNoScope.status, 400);

    const spawnInvalidGame = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: scopeKey, gameType: 'non_existent_game' }),
    });
    assert.equal(spawnInvalidGame.status, 400);

    const spawnAdmin = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: scopeKey, gameType: 'quiz_royale', prize: 1500, startInMinutes: 5 }),
    });
    assert.equal(spawnAdmin.status, 200);
    const spawnJson = await spawnAdmin.json();
    assert.equal(spawnJson.ok, true);
    assert.equal(spawnJson.room?.id, 'room-123');
    assert.equal(calls.spawnGame, 1);

    const spawnAlreadyActive = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({ scope: 'already-active@g.us', gameType: 'grid_ctf' }),
    });
    assert.equal(spawnAlreadyActive.status, 400);
    const alreadyActiveJson = await spawnAlreadyActive.json();
    assert.equal(alreadyActiveJson.reason, 'room_already_active');

    const activeRes = await fetch(`${api}/api/fun/games/active?scope=already-active@g.us`);
    assert.equal(activeRes.status, 200);
    const activeJson = await activeRes.json();
    assert.equal(activeJson.active, true);
    assert.equal(activeJson.room?.id, 'room-existing');

    const inactiveRes = await fetch(`${api}/api/fun/games/active?scope=12345678@g.us`);
    assert.equal(inactiveRes.status, 200);
    const inactiveJson = await inactiveRes.json();
    assert.equal(inactiveJson.active, false);

    // 5) Mascaramento de dados em endpoints públicos (groups, overview, leaderboard)
    const publicGroupsRes = await fetch(`${api}/api/fun/groups`);
    const publicGroupsJson = await publicGroupsRes.json();
    assert.equal(publicGroupsJson.groups[0].jid, scopeKey); // grupo @g.us mantido

    const publicOverviewRes = await fetch(`${api}/api/fun/overview?scope=${encodeURIComponent(scopeKey)}`);
    const publicOverviewJson = await publicOverviewRes.json();
    assert.equal(publicOverviewJson.topXp[0].userJid, 'user_****0001');
    assert.equal(publicOverviewJson.topCoins[0].userJid, 'user_****0001');
    assert.ok(publicOverviewJson.economy, 'economy deve existir no overview');
    assert.equal(typeof publicOverviewJson.economy.circulatingCoins, 'number');
    assert.equal(typeof publicOverviewJson.economy.baselineCoins, 'number');
    assert.ok(
      ['stable', 'inflationary', 'deflationary', 'high_inequality'].includes(
        publicOverviewJson.economy.healthStatus
      )
    );
    assert.equal(typeof publicOverviewJson.economy.healthLabel, 'string');
    assert.equal(typeof publicOverviewJson.economy.gini, 'number');
    assert.ok(publicOverviewJson.activity, 'activity deve existir no overview');
    assert.equal(typeof publicOverviewJson.activity.activePlayers24h, 'number');
    assert.ok(publicOverviewJson.botStatus, 'botStatus deve existir no overview');
    assert.equal(typeof publicOverviewJson.botStatus.uptimeSeconds, 'number');
    assert.equal(typeof publicOverviewJson.botStatus.socketReady, 'boolean');

    const publicLeaderboardRes = await fetch(`${api}/api/fun/leaderboard?scope=${encodeURIComponent(scopeKey)}`);
    const publicLeaderboardJson = await publicLeaderboardRes.json();
    assert.equal(publicLeaderboardJson.entries[0].userJid, 'user_****0001');

    // Com requireAdmin satisfeito, retorna JID original
    const adminOverviewRes = await fetch(`${api}/api/fun/overview?scope=${encodeURIComponent(scopeKey)}`, {
      headers: { 'x-api-key': 'secret-admin-key' },
    });
    const adminOverviewJson = await adminOverviewRes.json();
    assert.equal(adminOverviewJson.topXp[0].userJid, ownerJid);
  } finally {
    process.env.FUN_DASHBOARD_API_KEY = oldApiKey;
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('A2: hasAdminAccess fail-closed sem chave, Bearer/cookie com chave e bloqueio de bind público sem credencial', async () => {
  const scopeKey = '120363010101010101@g.us';
  const ownerJid = '5511999990001@s.whatsapp.net';
  const oldApiKey = process.env.FUN_DASHBOARD_API_KEY;
  delete process.env.FUN_DASHBOARD_API_KEY;

  const baseServices = {
    repository: {
      countUsersInScope: () => 5,
      getUserStats: () => ({ coins: 100 }),
      getLeaderboard: () => [{ rank: 1, userJid: ownerJid, xp: 100, level: 2 }],
      getCoinsLeaderboard: () => [{ rank: 1, userJid: ownerJid, coins: 100, level: 2 }],
    },
    groupRepository: {
      listAll: () => [{ jid: scopeKey, name: 'Grupo A2', settings: {} }],
      getGroupSettings: () => ({ groupJid: scopeKey, enabled: true }),
    },
  };

  try {
    // 1) Bind público ('0.0.0.0') sem chave deve rejeitar antes de abrir socket
    await assert.rejects(
      () =>
        startFunDashboardServer({
          port: 0,
          apiKey: '',
          getConfig: () => ({ dashboardHost: '0.0.0.0', groupWhitelistJids: [scopeKey] }),
          funModule: { _services: baseServices },
        }),
      (err) => err?.code === 'DASHBOARD_PUBLIC_BIND_REQUIRES_API_KEY'
    );

    // 2) Bind público ('0.0.0.0') COM chave sobe normalmente
    const publicServer = await startFunDashboardServer({
      port: 0,
      apiKey: 'public-bind-secret',
      getConfig: () => ({ dashboardHost: '0.0.0.0', groupWhitelistJids: [scopeKey] }),
      funModule: { _services: baseServices },
    });
    await new Promise((resolve, reject) => publicServer.close((err) => (err ? reject(err) : resolve())));

    // 3) Loopback sem chave: mutações admin retornam 401 (fail-closed) e leituras públicas continuam 200 mascaradas
    const noKeyServer = await startFunDashboardServer({
      port: 0,
      apiKey: '',
      getConfig: () => ({ dashboardHost: '127.0.0.1', groupWhitelistJids: [scopeKey] }),
      funModule: { _services: baseServices },
    });
    try {
      const api = `http://127.0.0.1:${noKeyServer.address().port}`;
      const unauthConfig = await fetch(`${api}/api/fun/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'anything' },
        body: JSON.stringify({ prefix: '!' }),
      });
      assert.equal(unauthConfig.status, 401);
      const unauthJson = await unauthConfig.json();
      assert.equal(unauthJson.error, 'unauthorized');
      assert.equal(unauthJson.reason, 'api-key-not-configured');

      const pubOverview = await fetch(`${api}/api/fun/overview?scope=${encodeURIComponent(scopeKey)}`);
      assert.equal(pubOverview.status, 200);
      const pubOverviewJson = await pubOverview.json();
      assert.equal(pubOverviewJson.topXp[0].userJid, 'user_****0001');
    } finally {
      await new Promise((resolve, reject) => noKeyServer.close((err) => (err ? reject(err) : resolve())));
    }

    // 4) Com chave configurada via deps.apiKey: aceita Bearer e cookie fun_dash_key
    const keyedServer = await startFunDashboardServer({
      port: 0,
      apiKey: 'deps-secret-key',
      getConfig: () => ({ dashboardHost: '127.0.0.1', groupWhitelistJids: [scopeKey] }),
      funModule: { _services: baseServices },
    });
    try {
      const api = `http://127.0.0.1:${keyedServer.address().port}`;
      const bearerOverview = await fetch(`${api}/api/fun/overview?scope=${encodeURIComponent(scopeKey)}`, {
        headers: { authorization: 'Bearer deps-secret-key' },
      });
      assert.equal(bearerOverview.status, 200);
      assert.equal((await bearerOverview.json()).topXp[0].userJid, ownerJid);

      const cookieOverview = await fetch(`${api}/api/fun/overview?scope=${encodeURIComponent(scopeKey)}`, {
        headers: { cookie: 'fun_dash_key=deps-secret-key' },
      });
      assert.equal(cookieOverview.status, 200);
      assert.equal((await cookieOverview.json()).topXp[0].userJid, ownerJid);
    } finally {
      await new Promise((resolve, reject) => keyedServer.close((err) => (err ? reject(err) : resolve())));
    }
  } finally {
    if (oldApiKey === undefined) delete process.env.FUN_DASHBOARD_API_KEY;
    else process.env.FUN_DASHBOARD_API_KEY = oldApiKey;
  }
});

test('A1 HTTP: /api/fun/games/create e /api/fun/games/spawn exigem credenciais, rejeitam proxy/whitelist/prêmio inválido', async () => {
  const prodScope = '120363020202020202@g.us';
  const db = new Database(':memory:');
  db.exec("ATTACH DATABASE ':memory:' AS analytics;");
  ensureFunSchema(db);
  const getDatabase = () => db;
  const accountRepo = createFunAccountRepository({ getDatabase });
  const factionRepo = createFunFactionRepository({ getDatabase });
  const authService = createGameAuthService({ accountRepository: accountRepo, factionRepository: factionRepo });

  let currentWhitelist = [prodScope];
  const gameManager = createGameManager({
    factionRepository: factionRepo,
    accountRepository: accountRepo,
    funConfig: { gameMaxPrize: 3000 },
    getConfig: () => ({ gameMaxPrize: 3000 }),
    sendGroupMessage: async () => {},
  });

  const oldGameTestKey = process.env.FUN_GAME_TEST_KEY;
  delete process.env.FUN_GAME_TEST_KEY;

  const server = await startFunDashboardServer({
    port: 0,
    apiKey: 'a1-admin-key',
    getConfig: () => ({
      dashboardHost: '127.0.0.1',
      groupWhitelistJids: currentWhitelist,
      gameMaxPrize: 3000,
    }),
    funModule: {
      _services: {
        repository: { countUsersInScope: () => 0 },
        groupRepository: {},
        gameManager,
        gameAuthService: authService,
      },
    },
  });

  const api = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1) Sem FUN_GAME_TEST_KEY configurado, mesmo enviando DEFAULT_GAME_TEST_KEY -> 403
    const createDefaultKeyRes = await fetch(`${api}/api/fun/games/create`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-game-test-key': DEFAULT_GAME_TEST_KEY,
      },
      body: JSON.stringify({ gameType: 'quiz_royale', scopeKey: TEST_GAME_SCOPE_KEY }),
    });
    assert.equal(createDefaultKeyRes.status, 403);

    // 2) Com FUN_GAME_TEST_KEY configurado, mas com headers de proxy reverso -> 403
    process.env.FUN_GAME_TEST_KEY = 'explicit-test-key-a1';
    for (const proxyHeader of ['x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'forwarded', 'via', 'cf-connecting-ip', 'cf-ray']) {
      const proxyRes = await fetch(`${api}/api/fun/games/create`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-game-test-key': 'explicit-test-key-a1',
          [proxyHeader]: '10.0.0.1',
        },
        body: JSON.stringify({ gameType: 'quiz_royale', scopeKey: TEST_GAME_SCOPE_KEY }),
      });
      assert.equal(proxyRes.status, 403, `Proxy header ${proxyHeader} deve ser rejeitado`);
    }

    // 3) Com FUN_GAME_TEST_KEY em escopo de produção -> 403
    const createProdScopeRes = await fetch(`${api}/api/fun/games/create`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-game-test-key': 'explicit-test-key-a1',
      },
      body: JSON.stringify({ gameType: 'quiz_royale', scopeKey: prodScope }),
    });
    assert.equal(createProdScopeRes.status, 403);

    // 4) Com FUN_GAME_TEST_KEY válido em TEST_GAME_SCOPE_KEY -> 200 e força isTest=true, announce=false, prize=0
    const createOkRes = await fetch(`${api}/api/fun/games/create`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-game-test-key': 'explicit-test-key-a1',
      },
      body: JSON.stringify({ gameType: 'quiz_royale', scopeKey: TEST_GAME_SCOPE_KEY, prize: 9999 }),
    });
    assert.equal(createOkRes.status, 200);
    const createOkJson = await createOkRes.json();
    assert.equal(createOkJson.ok, true);
    const createdRoom = gameManager.getRoom(createOkJson.room.id);
    assert.equal(createdRoom.isTest, true);
    assert.equal(createdRoom.announce, false);
    assert.equal(createdRoom.prize, 0);

    // 5) /api/fun/games/spawn sem admin -> 401
    const spawnNoAuth = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scope: prodScope, gameType: 'quiz_royale' }),
    });
    assert.equal(spawnNoAuth.status, 401);

    // 6) /api/fun/games/spawn com whitelist vazia -> 403 scope-not-allowed
    currentWhitelist = [];
    const spawnEmptyWl = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'a1-admin-key' },
      body: JSON.stringify({ scope: prodScope, gameType: 'quiz_royale' }),
    });
    assert.equal(spawnEmptyWl.status, 403);
    assert.equal((await spawnEmptyWl.json()).error, 'scope-not-allowed');

    // 7) /api/fun/games/spawn com scope fora da whitelist -> 403
    currentWhitelist = [prodScope];
    const spawnOutsideWl = await fetch(`${api}/api/fun/games/spawn`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': 'a1-admin-key' },
      body: JSON.stringify({ scope: '120363099999999999@g.us', gameType: 'quiz_royale' }),
    });
    assert.equal(spawnOutsideWl.status, 403);

    // 8) /api/fun/games/spawn com prêmio fora da faixa -> 400 prize-out-of-range
    for (const badPrize of [GAME_PRIZE_LIMITS.MIN - 1, 0, -50, 3001, 'invalid']) {
      const badPrizeRes = await fetch(`${api}/api/fun/games/spawn`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': 'a1-admin-key' },
        body: JSON.stringify({ scope: prodScope, gameType: 'quiz_royale', prize: badPrize }),
      });
      assert.equal(badPrizeRes.status, 400, `prize=${badPrize} deve retornar 400`);
      const badPrizeJson = await badPrizeRes.json();
      assert.equal(badPrizeJson.error, 'prize-out-of-range');
      assert.equal(badPrizeJson.min, GAME_PRIZE_LIMITS.MIN);
      assert.equal(badPrizeJson.max, 3000);
    }
  } finally {
    gameManager.cleanup();
    if (oldGameTestKey === undefined) delete process.env.FUN_GAME_TEST_KEY;
    else process.env.FUN_GAME_TEST_KEY = oldGameTestKey;
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    db.close();
  }
});

test('F23 HTTP: rotas de House Realtime rejeitam cena desconhecida/arbitrária com 400 invalid-scene', async () => {
  const scopeKey = '120363030303030303@g.us';
  const owner = { scopeKey, userJid: '551177770001@s.whatsapp.net' };
  const noop = {};
  const server = await startFunDashboardServer({
    port: 0,
    apiKey: 'house-f23-key',
    getConfig: () => ({ dashboardHost: '127.0.0.1', groupWhitelistJids: [scopeKey] }),
    funModule: {
      _services: {
        repository: {},
        houseRepository: {
          getHouseByPublicId: (_s, id) => (id === 'neighbor-pub-1' ? { publicId: 'neighbor-pub-1' } : null),
          listHouses: () => [{ publicId: 'neighbor-pub-1' }],
        },
        houseService: noop,
        avatarService: noop,
        visitService: noop,
        giftService: noop,
        robberyService: noop,
        houseLinkService: {
          resolve: async (token) => (token === 'house-tok' ? owner : null),
        },
      },
    },
  });

  const api = `http://127.0.0.1:${server.address().port}/api/fun/houses/house-tok`;
  try {
    for (const payload of [
      { scene: 'spaceship' },
      { scene: 'admin', sceneId: 'house-tok' },
      { scene: 'house', sceneId: 'evil-room' },
      { scene: 'street', sceneId: 'evil-street' },
    ]) {
      const badRes = await fetch(`${api}/session`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-house-token': 'house-tok' },
        body: JSON.stringify(payload),
      });
      assert.equal(badRes.status, 400, `Payload ${JSON.stringify(payload)} deveria retornar 400`);
      assert.deepEqual(await badRes.json(), { ok: false, error: 'invalid-scene' });
    }

    const okOwn = await fetch(`${api}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'house-tok' },
      body: JSON.stringify({ scene: 'house', sceneId: 'house-tok' }),
    });
    assert.equal(okOwn.status, 201);

    const okNeighbor = await fetch(`${api}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'house-tok' },
      body: JSON.stringify({ scene: 'house', sceneId: 'neighbor-pub-1' }),
    });
    assert.equal(okNeighbor.status, 201);

    const okStreet = await fetch(`${api}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-house-token': 'house-tok' },
      body: JSON.stringify({ scene: 'street', sceneId: 'street' }),
    });
    assert.equal(okStreet.status, 201);
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('M1 + F04 HTTP: /api/fun/economy/metrics inclui daily em minted, exclui P2P/escrow e expõe fluxo completo', async () => {
  await initDb();
  _resetDefaultFunStatsRepository();
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const marketRepo = createFunMarketRepository({ getDatabase: getDb });
  const casinoRepo = createFunCasinoRepository({ getDatabase: getDb });
  const factionRepo = createFunFactionRepository({ getDatabase: getDb });

  const scopeKey = `120363${String(Date.now()).slice(-10)}@g.us`;
  const u1 = `551161${String(Date.now()).slice(-7)}@s.whatsapp.net`;
  const u2 = `551162${String(Date.now()).slice(-7)}@s.whatsapp.net`;
  const now = Date.now();

  // Emissão real via daily (+250)
  const dailyRes = statsRepo.claimDaily({ userJid: u1, scopeKey, rewardXp: 10, rewardCoins: 250, now });
  assert.equal(dailyRes.claimed, true);
  // Sink real (-40)
  const sinkRes = statsRepo.addCoins({ userJid: u1, scopeKey, amount: -40, now, reason: 'market-buy', flowType: 'sink' });
  assert.equal(sinkRes.coins, 210);
  // Transferência P2P (100): não deve entrar em minted nem sunk
  const transferRes = statsRepo.transferCoins({ fromJid: u1, toJid: u2, scopeKey, amount: 100, now, reason: 'pay' });
  assert.equal(transferRes.ok, true);
  // Escrow lock (30+30=60) + payout (60): não deve inflar minted
  const lockRes = statsRepo.escrowBet({ scopeKey, aJid: u1, bJid: u2, amount: 30, now });
  assert.equal(lockRes.ok, true);
  const payoutRes = statsRepo.payoutBetWinner({ scopeKey, winnerJid: u2, pot: 60, now });
  assert.equal(payoutRes.ok, true);

  const server = await startFunDashboardServer({
    port: 0,
    apiKey: 'econ-m1-key',
    getConfig: () => ({ dashboardHost: '127.0.0.1', groupWhitelistJids: [scopeKey] }),
    funModule: {
      _services: {
        repository: statsRepo,
        groupRepository: { listAll: () => [{ jid: scopeKey, name: 'Grupo M1', settings: {} }] },
        marketRepository: marketRepo,
        casinoRepository: casinoRepo,
        factionRepository: factionRepo,
      },
    },
  });

  const api = `http://127.0.0.1:${server.address().port}`;
  try {
    const res = await fetch(`${api}/api/fun/economy/metrics?scope=${encodeURIComponent(scopeKey)}`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.ok, true);
    assert.equal(json.mintSink24h.minted, 250);
    assert.equal(json.mintSink24h.sunk, 40);
    assert.equal(json.mintSink24h.net, 210);
    assert.equal(json.mintSink24h.transfers, 100);
    assert.equal(json.mintSink24h.escrowLocked, 60);
    assert.equal(json.mintSink24h.escrowReleased, 60);
    assert.equal(json.mintSink24h.escrowDelta, 0);
    assert.equal(json.mintSink24h.dailyTrackedInLedger, true);
    // ECON-AR-10: cobertura do ledger diário é explícita (nunca "zero silencioso").
    assert.equal(
      json.mintSink24h.dailyCoverage,
      'partial',
      'histórico anterior à coluna daily deve ser marcado como cobertura parcial'
    );
    assert.equal(typeof json.mintSink24h.dailyLedgerSince, 'number');
    assert.ok(json.mintSink24h.dailyLedgerSince > 0);
    assert.equal(typeof json.mintSink24h.windowStartAt, 'number');
    assert.equal(
      json.dailyCoverage,
      json.mintSink24h.dailyCoverage,
      'campo de cobertura também exposto no topo da resposta'
    );
  } finally {
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
