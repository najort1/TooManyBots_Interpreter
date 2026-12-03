import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

import { ensureFunSchema } from '../fun/schema.js';
import { createFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunMarketRepository } from '../fun/db/funMarketRepository.js';
import { createFunStockRepository } from '../fun/db/funStockRepository.js';
import { createFunPropertyRepository } from '../fun/db/funPropertyRepository.js';
import { createFunHouseRepository } from '../fun/db/funHouseRepository.js';
import { createStockService } from '../fun/services/stockService.js';
import { createMarketService } from '../fun/services/marketService.js';
import { createPropertyService } from '../fun/services/propertyService.js';
import { createHouseService } from '../fun/services/houseService.js';

function createIsolatedDb() {
  const db = new Database(':memory:');
  db.exec(`ATTACH DATABASE ':memory:' AS analytics`);
  ensureFunSchema(db);
  return db;
}

function makeRepos() {
  const db = createIsolatedDb();
  const getDatabase = () => db;
  return {
    db,
    statsRepo: createFunStatsRepository({ getDatabase }),
    marketRepo: createFunMarketRepository({ getDatabase }),
    stockRepo: createFunStockRepository({ getDatabase }),
    propertyRepo: createFunPropertyRepository({ getDatabase }),
    houseRepo: createFunHouseRepository({ getDatabase }),
  };
}

function ledgerCount(db, scopeKey, userJid) {
  return Number(
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM analytics.fun_coin_ledger
         WHERE scope_key = ? AND (from_jid = ? OR to_jid = ?)`
      )
      .get(scopeKey, userJid, userJid)?.n || 0
  );
}

// ─── F02: Seed do mercado não apaga cotação + estoque condicional ───

test('F02: ensurePrices preserva cotação 62, tendência e updated_at em leituras e buyFromShop', () => {
  const { statsRepo, marketRepo } = makeRepos();
  const scope = '120363000000000101@g.us';
  const user = '5511999990001@s.whatsapp.net';
  const now = 1_700_000_000_000;
  const quotedAt = now - 5_000;

  marketRepo.ensurePrices(scope, now - 10_000);
  const base = marketRepo.getPrice(scope, 'gasolina');
  assert.equal(base.price, 45);

  marketRepo.setPrice({
    scopeKey: scope,
    itemId: 'gasolina',
    price: 62,
    previousPrice: 45,
    trend: 'up',
    eventId: 'evt-f02',
    now: quotedAt,
  });

  const p1 = marketRepo.getPrice(scope, 'gasolina');
  assert.equal(p1.price, 62);
  assert.equal(p1.previousPrice, 45);
  assert.equal(p1.trend, 'up');
  assert.equal(p1.lastEventId, 'evt-f02');
  assert.equal(p1.updatedAt, quotedAt);

  const list = marketRepo.listPrices(scope);
  const listed = list.find((item) => item.itemId === 'gasolina');
  assert.equal(listed.price, 62);
  assert.equal(listed.trend, 'up');
  assert.equal(listed.updatedAt, quotedAt);

  const stockBefore = marketRepo.getStock(scope, 'gasolina');
  assert.ok(stockBefore > 0);
  const afterStockRead = marketRepo.getPrice(scope, 'gasolina');
  assert.equal(afterStockRead.price, 62);
  assert.equal(afterStockRead.trend, 'up');
  assert.equal(afterStockRead.updatedAt, quotedAt);

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 500, now, reason: 'seed' });

  const market = createMarketService({
    repository: statsRepo,
    marketRepository: marketRepo,
  });
  const bought = market.buyFromShop({
    userJid: user,
    scopeKey: scope,
    itemId: 'gasolina',
    funConfig: { marketEnabled: true },
    now,
    shop: 'utility',
  });
  assert.equal(bought.ok, true);
  assert.equal(bought.price, 62);

  const afterBuy = marketRepo.getPrice(scope, 'gasolina');
  assert.equal(afterBuy.price, 62);
  assert.equal(afterBuy.trend, 'up');
  assert.equal(afterBuy.updatedAt, quotedAt);

  // consumeStock retorna false quando estoque chega a 0
  marketRepo.setStock(scope, 'gasolina', 1, now);
  assert.equal(marketRepo.consumeStock(scope, 'gasolina', now), true);
  assert.equal(marketRepo.consumeStock(scope, 'gasolina', now), false);
});

// ─── A4+F03: Rollback integral em Bolsa ─────────────────────────────

test('A4+F03: stock.buy faz rollback integral de saldo e ledger quando setHolding falha', () => {
  const { db, statsRepo, stockRepo } = makeRepos();
  const scope = '120363000000000102@g.us';
  const user = '5511999990002@s.whatsapp.net';
  const now = 1_700_000_100_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 1000, now, reason: 'seed' });
  const initialCoins = statsRepo.getUserStats(user, scope).coins;
  const initialLedger = ledgerCount(db, scope, user);

  const failingStockRepo = {
    ...stockRepo,
    setHolding() {
      throw new Error('injected-setHolding-failure');
    },
  };
  const stock = createStockService({
    repository: statsRepo,
    stockRepository: failingStockRepo,
  });

  assert.throws(() => {
    stock.buy({ userJid: user, scopeKey: scope, token: 'uno', qty: 2, now });
  }, /injected-setHolding-failure/);

  assert.equal(statsRepo.getUserStats(user, scope).coins, initialCoins);
  assert.equal(ledgerCount(db, scope, user), initialLedger);
  assert.equal(stockRepo.getHolding(user, scope, 'uno'), null);
});

test('A4+F03: stock.sell faz rollback integral da posição quando addCoins falha', () => {
  const { statsRepo, stockRepo } = makeRepos();
  const scope = '120363000000000103@g.us';
  const user = '5511999990003@s.whatsapp.net';
  const now = 1_700_000_200_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 1000, now, reason: 'seed' });

  const stock = createStockService({ repository: statsRepo, stockRepository: stockRepo });
  const bought = stock.buy({ userJid: user, scopeKey: scope, token: 'uno', qty: 3, now });
  assert.equal(bought.ok, true);

  const coinsAfterBuy = statsRepo.getUserStats(user, scope).coins;

  const failingStatsRepo = {
    ...statsRepo,
    addCoins() {
      return { ok: false, reason: 'injected-credit-failure' };
    },
  };
  const stockFail = createStockService({
    repository: failingStatsRepo,
    stockRepository: stockRepo,
  });

  const sold = stockFail.sell({
    userJid: user,
    scopeKey: scope,
    token: 'uno',
    qty: 2,
    now: now + 10 * 60_000,
  });
  assert.equal(sold.ok, false);
  assert.equal(sold.reason, 'credit-failed');
  assert.equal(stockRepo.getHolding(user, scope, bought.company.id).qty, 3);
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsAfterBuy);
});

test('A4+F03: stock.payDividends faz rollback de lastDividendAt quando addCoins falha', () => {
  const { statsRepo, stockRepo } = makeRepos();
  const scope = '120363000000000104@g.us';
  const user = '5511999990004@s.whatsapp.net';
  const now = 1_700_000_300_000;

  statsRepo.ensureUserRow(user, scope, now);
  stockRepo.ensureQuotes(scope, now);
  stockRepo.setHolding({
    userJid: user,
    scopeKey: scope,
    companyId: 'uno',
    qty: 10,
    avgCost: 50,
    lastDividendAt: 0,
    now,
  });

  const failingStatsRepo = {
    ...statsRepo,
    addCoins() {
      return { ok: false, reason: 'injected-dividend-credit-failure' };
    },
  };
  const stockFail = createStockService({
    repository: failingStatsRepo,
    stockRepository: stockRepo,
    random: () => 0.01,
  });

  const res = stockFail.payDividends({
    userJid: user,
    scopeKey: scope,
    funConfig: { stockDividendCap: 1000 },
    now: now + 1000,
  });
  assert.equal(res.ok, true);
  assert.equal(res.total, 0);
  assert.equal(res.lines.length, 0);
  // lastDividendAt não pode ter sido avançado sem crédito
  assert.equal(stockRepo.getHolding(user, scope, 'uno').lastDividendAt, 0);
});

// ─── A4+F03: Rollback integral em Mercado ───────────────────────────

test('A4+F03: market.buyFromShop faz rollback integral de estoque e saldo quando addInventory falha', () => {
  const { db, statsRepo, marketRepo } = makeRepos();
  const scope = '120363000000000105@g.us';
  const user = '5511999990005@s.whatsapp.net';
  const now = 1_700_000_400_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 500, now, reason: 'seed' });
  marketRepo.ensurePrices(scope, now);
  const stockBefore = marketRepo.getStock(scope, 'gasolina');
  const coinsBefore = statsRepo.getUserStats(user, scope).coins;
  const ledgerBefore = ledgerCount(db, scope, user);

  const failingMarketRepo = {
    ...marketRepo,
    addInventory() {
      throw new Error('injected-addInventory-failure');
    },
  };
  const market = createMarketService({
    repository: statsRepo,
    marketRepository: failingMarketRepo,
  });

  assert.throws(() => {
    market.buyFromShop({
      userJid: user,
      scopeKey: scope,
      itemId: 'gasolina',
      funConfig: { marketEnabled: true },
      now,
      shop: 'utility',
    });
  }, /injected-addInventory-failure/);

  assert.equal(marketRepo.getStock(scope, 'gasolina'), stockBefore);
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsBefore);
  assert.equal(ledgerCount(db, scope, user), ledgerBefore);
  assert.equal(marketRepo.listInventory(user, scope).length, 0);
});

test('A4+F03: market.buyFromBazaar faz rollback de fechamento e transferência quando addInventory falha', () => {
  const { statsRepo, marketRepo } = makeRepos();
  const scope = '120363000000000106@g.us';
  const seller = '5511999990006@s.whatsapp.net';
  const buyer = '5511999990007@s.whatsapp.net';
  const now = 1_700_000_500_000;

  statsRepo.ensureUserRow(seller, scope, now);
  statsRepo.ensureUserRow(buyer, scope, now);
  statsRepo.addCoins({ userJid: buyer, scopeKey: scope, amount: 500, now, reason: 'seed' });

  const inv = marketRepo.addInventory({
    userJid: seller,
    scopeKey: scope,
    itemId: 'gasolina',
    acquiredPrice: 45,
    condition: 'ok',
    usesLeft: 1,
    now,
  });
  const listing = marketRepo.createListing({
    scopeKey: scope,
    sellerJid: seller,
    inventoryId: inv.id,
    itemId: 'gasolina',
    price: 80,
    now,
  });

  const failingMarketRepo = {
    ...marketRepo,
    addInventory() {
      throw new Error('injected-bazaar-addInventory-failure');
    },
  };
  const market = createMarketService({
    repository: statsRepo,
    marketRepository: failingMarketRepo,
  });

  assert.throws(() => {
    market.buyFromBazaar({
      userJid: buyer,
      scopeKey: scope,
      listingId: listing.id,
      now,
    });
  }, /injected-bazaar-addInventory-failure/);

  assert.equal(marketRepo.getListing(listing.id).status, 'open');
  assert.equal(statsRepo.getUserStats(buyer, scope).coins, 500);
  assert.equal(statsRepo.getUserStats(seller, scope).coins, 0);
  assert.ok(marketRepo.getInventoryById(inv.id));
});

// ─── A4+F03: Rollback integral em Imóveis ───────────────────────────

test('A4+F03: property.buy faz rollback integral de saldo e ledger quando insert falha', () => {
  const { db, statsRepo, propertyRepo } = makeRepos();
  const scope = '120363000000000107@g.us';
  const user = '5511999990008@s.whatsapp.net';
  const now = 1_700_000_600_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 5000, now, reason: 'seed' });
  const coinsBefore = statsRepo.getUserStats(user, scope).coins;
  const ledgerBefore = ledgerCount(db, scope, user);

  const failingPropertyRepo = {
    ...propertyRepo,
    insert() {
      throw new Error('injected-property-insert-failure');
    },
  };
  const propService = createPropertyService({
    repository: statsRepo,
    propertyRepository: failingPropertyRepo,
  });

  assert.throws(() => {
    propService.buy({ userJid: user, scopeKey: scope, propertyId: 'barraca', now });
  }, /injected-property-insert-failure/);

  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsBefore);
  assert.equal(ledgerCount(db, scope, user), ledgerBefore);
  assert.equal(propertyRepo.listByUser(scope, user).length, 0);
});

test('A4+F03: property.sell não credita se deleteProperty falhar e faz rollback se addCoins falhar', () => {
  const { statsRepo, propertyRepo } = makeRepos();
  const scope = '120363000000000108@g.us';
  const user = '5511999990009@s.whatsapp.net';
  const now = 1_700_000_700_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 5000, now, reason: 'seed' });
  const propService = createPropertyService({
    repository: statsRepo,
    propertyRepository: propertyRepo,
  });
  const bought = propService.buy({ userJid: user, scopeKey: scope, propertyId: 'barraca', now });
  assert.equal(bought.ok, true);
  const coinsAfterBuy = statsRepo.getUserStats(user, scope).coins;

  // Caso 1: deleteProperty retorna false -> não credita
  const noDeleteRepo = {
    ...propertyRepo,
    deleteProperty() {
      return false;
    },
  };
  const propNoDelete = createPropertyService({
    repository: statsRepo,
    propertyRepository: noDeleteRepo,
  });
  const sell1 = propNoDelete.sell({ userJid: user, scopeKey: scope, propertyId: 'barraca', now });
  assert.equal(sell1.ok, false);
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsAfterBuy);
  assert.equal(propertyRepo.listByUser(scope, user).length, 1);

  // Caso 2: addCoins falha após deleteProperty -> propriedade restaurada por rollback
  const failCoinsRepo = {
    ...statsRepo,
    addCoins() {
      return { ok: false, reason: 'injected-sell-credit-failure' };
    },
  };
  const propFailCredit = createPropertyService({
    repository: failCoinsRepo,
    propertyRepository: propertyRepo,
  });
  const sell2 = propFailCredit.sell({ userJid: user, scopeKey: scope, propertyId: 'barraca', now });
  assert.equal(sell2.ok, false);
  assert.equal(sell2.reason, 'credit-failed');
  assert.equal(propertyRepo.listByUser(scope, user).length, 1);
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsAfterBuy);
});

test('A4+F03: property.collect restaura bufferCoins quando addCoins falha', () => {
  const { statsRepo, propertyRepo } = makeRepos();
  const scope = '120363000000000109@g.us';
  const user = '5511999990010@s.whatsapp.net';
  const now = 1_700_000_800_000;

  statsRepo.ensureUserRow(user, scope, now);
  const row = propertyRepo.insert({
    scopeKey: scope,
    userJid: user,
    propertyType: 'barraca',
    health: 100,
    bufferCoins: 42,
    lastTickAt: now,
    now,
  });

  const failCoinsRepo = {
    ...statsRepo,
    addCoins() {
      return { ok: false, reason: 'injected-collect-credit-failure' };
    },
  };
  const propService = createPropertyService({
    repository: failCoinsRepo,
    propertyRepository: propertyRepo,
  });

  const res = propService.collect({ userJid: user, scopeKey: scope, now });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'credit-failed');
  assert.equal(propertyRepo.getById(row.id).bufferCoins, 42);
  assert.equal(statsRepo.getUserStats(user, scope).coins, 0);
});

// ─── A4+F03: Rollback integral em Casa / Móveis ─────────────────────

test('A4+F03: house.place faz rollback integral de saldo e ledger quando insertItem falha', () => {
  const { db, statsRepo, houseRepo } = makeRepos();
  const scope = '120363000000000110@g.us';
  const user = '5511999990011@s.whatsapp.net';
  const now = 1_700_000_900_000;

  const houseServiceOk = createHouseService({ repository: statsRepo, houseRepository: houseRepo });
  houseServiceOk.provision({ scopeKey: scope, userJid: user, now });
  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 2000, now, reason: 'seed' });

  const coinsBefore = statsRepo.getUserStats(user, scope).coins;
  const ledgerBefore = ledgerCount(db, scope, user);
  const itemsBefore = houseRepo.listItems(scope, user).length;

  const failingHouseRepo = {
    ...houseRepo,
    insertItem() {
      throw new Error('injected-house-insertItem-failure');
    },
  };
  const houseServiceFail = createHouseService({
    repository: statsRepo,
    houseRepository: failingHouseRepo,
  });

  assert.throws(() => {
    houseServiceFail.place({
      scopeKey: scope,
      userJid: user,
      itemId: 'poltrona_vintage',
      x: 2,
      y: 2,
      now,
    });
  }, /injected-house-insertItem-failure/);

  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsBefore);
  assert.equal(ledgerCount(db, scope, user), ledgerBefore);
  assert.equal(houseRepo.listItems(scope, user).length, itemsBefore);
});

test('A4+F03: house.sell não credita se deleteItem falhar e restaura item se addCoins falhar', () => {
  const { statsRepo, houseRepo } = makeRepos();
  const scope = '120363000000000111@g.us';
  const user = '5511999990012@s.whatsapp.net';
  const now = 1_700_001_000_000;

  statsRepo.ensureUserRow(user, scope, now);
  statsRepo.addCoins({ userJid: user, scopeKey: scope, amount: 2000, now, reason: 'seed' });
  const houseService = createHouseService({ repository: statsRepo, houseRepository: houseRepo });
  const placed = houseService.place({
    scopeKey: scope,
    userJid: user,
    itemId: 'poltrona_vintage',
    x: 2,
    y: 2,
    now,
  });
  assert.equal(placed.ok, true);
  const coinsAfterPlace = statsRepo.getUserStats(user, scope).coins;

  // Caso 1: deleteItem retorna false -> não credita
  const noDeleteRepo = {
    ...houseRepo,
    deleteItem() {
      return false;
    },
  };
  const houseNoDelete = createHouseService({ repository: statsRepo, houseRepository: noDeleteRepo });
  const sell1 = houseNoDelete.sell({ scopeKey: scope, userJid: user, itemInstanceId: placed.item.id, now });
  assert.equal(sell1.ok, false);
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsAfterPlace);
  assert.ok(houseRepo.getItem(placed.item.id));

  // Caso 2: addCoins falha após deleteItem -> item restaurado por rollback
  const failCoinsRepo = {
    ...statsRepo,
    addCoins() {
      return { ok: false, reason: 'injected-house-sell-credit-failure' };
    },
  };
  const houseFailCredit = createHouseService({
    repository: failCoinsRepo,
    houseRepository: houseRepo,
  });
  const sell2 = houseFailCredit.sell({ scopeKey: scope, userJid: user, itemInstanceId: placed.item.id, now });
  assert.equal(sell2.ok, false);
  assert.equal(sell2.reason, 'credit-failed');
  assert.ok(houseRepo.getItem(placed.item.id));
  assert.equal(statsRepo.getUserStats(user, scope).coins, coinsAfterPlace);
});

// ─── M4: propertyMinHealthToEarn: 0 preservado ──────────────────────

test('M4: propertyMinHealthToEarn: 0 com Cassino Clandestino a 10% de saúde rende 2 moedas', () => {
  const { statsRepo, propertyRepo } = makeRepos();
  const scope = '120363000000000112@g.us';
  const user = '5511999990013@s.whatsapp.net';
  const now = 1_700_001_100_000;

  const propService = createPropertyService({
    repository: statsRepo,
    propertyRepository: propertyRepo,
  });

  const cassino = propService.listCatalog().find((p) => p.id === 'cassino_clandestino');
  assert.ok(cassino);
  assert.equal(
    propService.effectiveIncome(cassino, 10, { propertyMinHealthToEarn: 0 }),
    2
  );

  // Também valida via tickScope real
  const row = propertyRepo.insert({
    scopeKey: scope,
    userJid: user,
    propertyType: 'cassino_clandestino',
    health: 10,
    bufferCoins: 0,
    lastTickAt: now - 15 * 60_000,
    now: now - 15 * 60_000,
  });

  const tick = propService.tickScope(scope, { propertyMinHealthToEarn: 0 }, now);
  assert.equal(tick.ticked, 1);
  assert.equal(tick.totalAdded, 2);
  assert.equal(propertyRepo.getById(row.id).bufferCoins, 2);
});
