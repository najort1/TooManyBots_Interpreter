import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunRelationshipRepository } from '../fun/db/funRelationshipRepository.js';
import { createFunActionRepository } from '../fun/db/funActionRepository.js';
import { createFunBondRepository } from '../fun/db/funBondRepository.js';
import { createFunBountyRepository } from '../fun/db/funBountyRepository.js';
import { createBountyService } from '../fun/services/bountyService.js';
import { createRelationshipService } from '../fun/services/relationshipService.js';
import { createBondService } from '../fun/services/bondService.js';
import { handleBountyCommand } from '../fun/commands/handlers/bounty.js';
import { handleDivorceCommand } from '../fun/commands/handlers/marry.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

let counter = 3000;
function uniqueJid() {
  counter += 1;
  return `551197${String(Date.now()).slice(-6)}${String(counter).padStart(4, '0')}@s.whatsapp.net`;
}

test('M5: teto proporcional estrito 2x no bounty sem piso artificial de 20', () => {
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const bountyRepo = createFunBountyRepository({ getDatabase: getDb });
  const service = createBountyService({
    bountyRepository: bountyRepo,
    statsRepository: statsRepo,
  });

  const scopeKey = uniqueGroup();
  const issuer = uniqueJid();
  const target = uniqueJid();
  const hunter = uniqueJid();

  statsRepo.addCoins({ userJid: issuer, scopeKey, amount: 1000, reason: 'seed' });
  const created = service.createBounty({ scopeKey, issuerJid: issuer, targetJid: target, amount: 500 });
  assert.equal(created.ok, true);
  assert.equal(created.bounty.bountyAmount, 400);

  // Roubo de 1 -> máximo 2
  const c1 = service.claimOnAssault({ scopeKey, hunterJid: hunter, targetJid: target, stolenCoins: 1 });
  assert.equal(c1.claimed, true);
  assert.equal(c1.rewardAmount, 2);

  // Roubo de 5 -> máximo 10
  const c2 = service.claimOnAssault({ scopeKey, hunterJid: hunter, targetJid: target, stolenCoins: 5 });
  assert.equal(c2.claimed, true);
  assert.equal(c2.rewardAmount, 10);

  // Roubo de 9 -> máximo 18
  const c3 = service.claimOnAssault({ scopeKey, hunterJid: hunter, targetJid: target, stolenCoins: 9 });
  assert.equal(c3.claimed, true);
  assert.equal(c3.rewardAmount, 18);

  // Roubo de 20 -> continua liberando 40
  const c4 = service.claimOnAssault({ scopeKey, hunterJid: hunter, targetJid: target, stolenCoins: 20 });
  assert.equal(c4.claimed, true);
  assert.equal(c4.rewardAmount, 40);

  assert.equal(statsRepo.getUserStats(hunter, scopeKey).coins, 2 + 10 + 18 + 40);
  assert.equal(bountyRepo.getBounty(created.bounty.id).bountyAmount, 400 - 70);
});

test('F08: cancela 55o bounty fora das top 50 por ID direto, detecta prefixo ambíguo e bloqueia not-owner', async () => {
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const bountyRepo = createFunBountyRepository({ getDatabase: getDb });
  const service = createBountyService({
    bountyRepository: bountyRepo,
    statsRepository: statsRepo,
  });

  const scopeKey = uniqueGroup();
  const issuer = uniqueJid();
  const otherUser = uniqueJid();

  statsRepo.addCoins({ userJid: issuer, scopeKey, amount: 50000, reason: 'seed' });

  const createdIds = [];
  const baseNow = Date.now();
  for (let i = 0; i < 55; i++) {
    const target = uniqueJid();
    // Primeiros 54 com valor maior para ficarem no top 50 de listActiveBounties(scopeKey, 50)
    // e o 55o com valor menor (20 coins -> líquido 16) para ficar fora do top 50
    const amount = i < 54 ? 100 + i : 20;
    const res = service.createBounty({
      scopeKey,
      issuerJid: issuer,
      targetJid: target,
      amount,
      now: baseNow + i,
    });
    assert.equal(res.ok, true);
    createdIds.push(res.bounty.id);
  }

  const target55Id = createdIds[54];
  // Confirma que o 55o NÃO está nas top 50
  const top50 = service.listActiveBounties(scopeKey, 50, baseNow + 100);
  assert.equal(top50.length, 50);
  assert.equal(top50.some((b) => b.id === target55Id), false);

  // Tentativa de outro usuário cancelar -> not-owner
  const notOwnerRes = service.cancelBounty({
    scopeKey,
    bountyId: target55Id,
    userJid: otherUser,
    now: baseNow + 100,
  });
  assert.equal(notOwnerRes.ok, false);
  assert.equal(notOwnerRes.reason, 'not-owner');
  assert.equal(bountyRepo.getBounty(target55Id).status, 'open');

  // Prefixo ambíguo ('bounty_') -> ambiguous sem cancelar nenhum contrato
  const ambiguousMsgs = [];
  await handleBountyCommand({
    userJid: issuer,
    scopeKey,
    bountyService: service,
    getContactDisplayName: () => 'User',
    reply: async (msg) => { ambiguousMsgs.push(msg); },
    args: ['cancelar', 'bounty_'],
  });
  assert.match(ambiguousMsgs[0], /Mais de um contrato|prefixo|ID completo/i);
  assert.equal(bountyRepo.getBounty(target55Id).status, 'open');

  const ambServiceRes = service.cancelBounty({
    scopeKey,
    bountyId: 'bounty_',
    userJid: issuer,
    now: baseNow + 100,
  });
  assert.equal(ambServiceRes.ok, false);
  assert.equal(ambServiceRes.reason, 'ambiguous');
  assert.ok(Array.isArray(ambServiceRes.matches) && ambServiceRes.matches.length > 1);

  // Cancelamento do 55o pelo handler usando ID direto
  const balBeforeCancel = statsRepo.getUserStats(issuer, scopeKey).coins;
  const cancelMsgs = [];
  const cmdRes = await handleBountyCommand({
    userJid: issuer,
    scopeKey,
    bountyService: service,
    getContactDisplayName: () => 'User',
    reply: async (msg) => { cancelMsgs.push(msg); },
    args: ['cancelar', target55Id],
  });
  assert.equal(cmdRes.handled, true);
  assert.equal(cmdRes.result.ok, true);
  assert.equal(cmdRes.result.refunded, 16);
  assert.equal(bountyRepo.getBounty(target55Id).status, 'cancelled');
  assert.equal(statsRepo.getUserStats(issuer, scopeKey).coins, balBeforeCancel + 16);

  // Lista exibe ID completo (não truncado para 8 chars)
  const listMsgs = [];
  const listRes = await handleBountyCommand({
    userJid: issuer,
    scopeKey,
    bountyService: service,
    getContactDisplayName: () => 'User',
    reply: async (msg) => { listMsgs.push(msg); },
    args: ['lista'],
  });
  const firstListedId = listRes.list[0].id;
  assert.ok(firstListedId.length > 8);
  assert.ok(listMsgs[0].includes(firstListedId));
});

test('F09: autor da infidelidade paga taxa normal no /divorcio e é bloqueado sem saldo; vítima mantém litígio', async () => {
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const relRepo = createFunRelationshipRepository({ getDatabase: getDb });
  const actionRepo = createFunActionRepository({ getDatabase: getDb });
  const bondRepo = createFunBondRepository({ getDatabase: getDb });
  const relService = createRelationshipService({
    relationshipRepository: relRepo,
    actionRepository: actionRepo,
  });
  const bondService = createBondService({
    bondRepository: bondRepo,
    relationshipRepository: relRepo,
  });

  // Caso 1: Autor da infidelidade SEM saldo suficiente (20 < 40) é bloqueado e casamento permanece
  {
    const scopeKey = uniqueGroup();
    const adulterer = uniqueJid();
    const victim = uniqueJid();
    const thirdParty = uniqueJid();

    relRepo.marry({ userJid: adulterer, partnerJid: victim, scopeKey });
    statsRepo.addCoins({ userJid: adulterer, scopeKey, amount: 20, reason: 'seed' });
    statsRepo.addCoins({ userJid: victim, scopeKey, amount: 100, reason: 'seed' });

    bondService.recordAction({
      scopeKey,
      actorJid: adulterer,
      targetJid: thirdParty,
      action: 'kiss',
      now: Date.now(),
    });

    const msgs = [];
    await handleDivorceCommand({
      userJid: adulterer,
      scopeKey,
      relationshipService: relService,
      bondService,
      repository: statsRepo,
      getContactDisplayName: () => 'Pessoa',
      reply: async (m) => { msgs.push(m); },
      funConfig: { divorceCost: 40 },
    });

    assert.match(msgs[0], /insuficiente|40/i);
    assert.ok(relRepo.getMarriage(adulterer, scopeKey), 'Casamento deve permanecer ativo quando traidor não tem saldo');
    assert.equal(statsRepo.getUserStats(adulterer, scopeKey).coins, 20);
  }

  // Caso 2: Autor da infidelidade COM saldo suficiente (100 >= 40) paga taxa normal (40)
  {
    const scopeKey = uniqueGroup();
    const adulterer = uniqueJid();
    const victim = uniqueJid();
    const thirdParty = uniqueJid();

    relRepo.marry({ userJid: adulterer, partnerJid: victim, scopeKey });
    statsRepo.addCoins({ userJid: adulterer, scopeKey, amount: 100, reason: 'seed' });
    statsRepo.addCoins({ userJid: victim, scopeKey, amount: 100, reason: 'seed' });

    bondService.recordAction({
      scopeKey,
      actorJid: adulterer,
      targetJid: thirdParty,
      action: 'kiss',
      now: Date.now(),
    });

    const msgs = [];
    await handleDivorceCommand({
      userJid: adulterer,
      scopeKey,
      relationshipService: relService,
      bondService,
      repository: statsRepo,
      getContactDisplayName: () => 'Pessoa',
      reply: async (m) => { msgs.push(m); },
      funConfig: { divorceCost: 40 },
    });

    assert.match(msgs[0], /Divórcio registrado/i);
    assert.equal(relRepo.getMarriage(adulterer, scopeKey), null);
    assert.equal(statsRepo.getUserStats(adulterer, scopeKey).coins, 60);
    assert.equal(statsRepo.getUserStats(victim, scopeKey).coins, 100);
  }

  // Caso 3: Vítima (mesmo com saldo < 40) solicita /divorcio e recebe indenização litigiosa sem pagar taxa normal
  {
    const scopeKey = uniqueGroup();
    const adulterer = uniqueJid();
    const victim = uniqueJid();
    const thirdParty = uniqueJid();

    relRepo.marry({ userJid: adulterer, partnerJid: victim, scopeKey });
    statsRepo.addCoins({ userJid: adulterer, scopeKey, amount: 1000, reason: 'seed' });
    statsRepo.addCoins({ userJid: victim, scopeKey, amount: 5, reason: 'seed' });

    bondService.recordAction({
      scopeKey,
      actorJid: adulterer,
      targetJid: thirdParty,
      action: 'kiss',
      now: Date.now(),
    });

    const msgs = [];
    await handleDivorceCommand({
      userJid: victim,
      scopeKey,
      relationshipService: relService,
      bondService,
      repository: statsRepo,
      getContactDisplayName: () => 'Pessoa',
      reply: async (m) => { msgs.push(m); },
      funConfig: { divorceCost: 40 },
    });

    assert.match(msgs[0], /DIVÓRCIO LITIGIOSO/i);
    assert.equal(relRepo.getMarriage(victim, scopeKey), null);
    assert.equal(statsRepo.getUserStats(adulterer, scopeKey).coins, 800);
    assert.equal(statsRepo.getUserStats(victim, scopeKey).coins, 185);
  }
});

test('ECON-AR-11: mensagem de divórcio mostra o valor realmente cobrado (isenção quando nada é debitado)', async () => {
  const statsRepo = createFunStatsRepository({ getDatabase: getDb });
  const relRepo = createFunRelationshipRepository({ getDatabase: getDb });
  const actionRepo = createFunActionRepository({ getDatabase: getDb });
  const bondRepo = createFunBondRepository({ getDatabase: getDb });
  const relService = createRelationshipService({
    relationshipRepository: relRepo,
    actionRepository: actionRepo,
  });
  const bondService = createBondService({
    bondRepository: bondRepo,
    relationshipRepository: relRepo,
  });

  // Caso 1: quem paga a taxa vê o valor efetivamente debitado.
  {
    const scopeKey = uniqueGroup();
    const payer = uniqueJid();
    const partner = uniqueJid();

    relRepo.marry({ userJid: payer, partnerJid: partner, scopeKey });
    statsRepo.addCoins({ userJid: payer, scopeKey, amount: 100, reason: 'seed' });

    const msgs = [];
    await handleDivorceCommand({
      userJid: payer,
      scopeKey,
      relationshipService: relService,
      bondService,
      repository: statsRepo,
      getContactDisplayName: () => 'Pessoa',
      reply: async (m) => { msgs.push(m); },
      funConfig: { divorceCost: 40 },
    });

    assert.match(msgs[0], /Divórcio registrado/i);
    assert.match(msgs[0], /Taxa: \*−40\* coins/);
    assert.equal(statsRepo.getUserStats(payer, scopeKey).coins, 60);
  }

  // Caso 2: vítima de litígio sem indenização (adúltero sem saldo) NÃO paga taxa —
  // a mensagem não pode anunciar um débito que não existiu.
  {
    const scopeKey = uniqueGroup();
    const adulterer = uniqueJid();
    const victim = uniqueJid();
    const thirdParty = uniqueJid();

    relRepo.marry({ userJid: adulterer, partnerJid: victim, scopeKey });
    statsRepo.addCoins({ userJid: victim, scopeKey, amount: 100, reason: 'seed' });

    bondService.recordAction({
      scopeKey,
      actorJid: adulterer,
      targetJid: thirdParty,
      action: 'kiss',
      now: Date.now(),
    });

    const msgs = [];
    await handleDivorceCommand({
      userJid: victim,
      scopeKey,
      relationshipService: relService,
      bondService,
      repository: statsRepo,
      getContactDisplayName: () => 'Pessoa',
      reply: async (m) => { msgs.push(m); },
      funConfig: { divorceCost: 40 },
    });

    assert.match(msgs[0], /Divórcio registrado/i);
    assert.match(msgs[0], /isento/i);
    assert.doesNotMatch(msgs[0], /−40/);
    // Nada foi debitado da vítima (e o adúltero não tinha saldo para indenizar).
    assert.equal(statsRepo.getUserStats(victim, scopeKey).coins, 100);
    assert.equal(relRepo.getMarriage(victim, scopeKey), null);
  }
});
