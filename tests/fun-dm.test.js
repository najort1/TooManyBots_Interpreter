import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import {
  createFunModule,
  parseFunCommand,
  resolveFunConfig,
  getFunGroupWhitelistSet,
} from '../fun/index.js';
import { _resetDefaultFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createGroupMembershipService, participantMatches } from '../fun/utils/groupMembership.js';
import { createFunUserPrefsRepository } from '../fun/db/funUserPrefsRepository.js';
import { FUN_COMMANDS } from '../fun/constants.js';
import {
  resolveFunScope as resolveScope,
  getDmSensitiveCommandIds,
  getDmAdmittedCommandIds,
  getDmEconomicCommandIds,
} from '../fun/pipeline/onIncomingMessage.js';

await initDb();
_resetDefaultFunStatsRepository();

// Identidades únicas POR PROCESSO: um contador monotônico garante que dois
// `uniqueGroup()`/`uniqueJid()` nunca colidam, mesmo em milissegundos
// consecutivos (sob carga paralela `Date.now()` repete e dois grupos iguais
// faziam o teste A6 de resolveDmScope cair em `not-member` em vez de
// `single`/g2 — flake dependente de CPU).
let uniqueSeq = 0;

function uniqueJid(prefix = '5511') {
  uniqueSeq += 1;
  return `${prefix}${String(uniqueSeq).padStart(6, '0')}${Math.floor(Math.random() * 90 + 10)}@s.whatsapp.net`;
}

function uniqueGroup() {
  uniqueSeq += 1;
  return `120363${String(Date.now()).slice(-6)}${String(uniqueSeq).padStart(6, '0')}@g.us`;
}

test('participantMatches e parse /grupo', () => {
  const set = new Set(['5511999999999@s.whatsapp.net', '123@lid']);
  assert.equal(participantMatches(set, '5511999999999@s.whatsapp.net'), true);
  assert.equal(participantMatches(set, '5511888888888@s.whatsapp.net'), false);
  assert.equal(parseFunCommand('/grupo 1', '/').command, FUN_COMMANDS.GROUP_SCOPE);
});

test('resolveFunScope: DM pending quando allowDm', () => {
  const cfg = resolveFunConfig({ allowDm: true, requireGroupWhitelist: true, groupWhitelistJids: ['1@g.us'] });
  const s = resolveScope({
    chatJid: '5511@s.whatsapp.net',
    isGroup: false,
    funConfig: cfg,
    groupWhitelist: getFunGroupWhitelistSet(cfg),
  });
  assert.equal(s.eligible, true);
  assert.equal(s.isDm, true);
  assert.equal(s.reason, 'dm-pending');
});

test('resolveFunScope: DM bloqueado se allowDm false', () => {
  const cfg = resolveFunConfig({ allowDm: false });
  const s = resolveScope({
    chatJid: '5511@s.whatsapp.net',
    isGroup: false,
    funConfig: cfg,
    groupWhitelist: new Set(),
  });
  assert.equal(s.eligible, false);
  assert.equal(s.reason, 'dm-disabled');
});

test('membershipService resolveDmScope: single / preferred / pick', async () => {
  const g1 = uniqueGroup();
  const g2 = uniqueGroup();
  const user = uniqueJid('5519');
  const sock = {
    groupMetadata: async (jid) => {
      if (jid === g1) {
        return { subject: 'Alpha', participants: [{ id: user }, { id: 'other@s.whatsapp.net' }] };
      }
      if (jid === g2) {
        return { subject: 'Beta', participants: [{ id: user }] };
      }
      return { subject: 'X', participants: [] };
    },
  };
  const ms = createGroupMembershipService({ ttlMs: 60_000 });
  const cfg = resolveFunConfig({
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1, g2],
  });

  const both = await ms.resolveDmScope({
    sock,
    userJid: user,
    funConfig: cfg,
  });
  assert.equal(both.ok, false);
  assert.equal(both.reason, 'need-group-pick');
  assert.equal(both.groups.length, 2);

  const pref = await ms.resolveDmScope({
    sock,
    userJid: user,
    funConfig: cfg,
    preferredScopeKey: g2,
  });
  assert.equal(pref.ok, true);
  assert.equal(pref.scopeKey, g2);
  assert.equal(pref.source, 'preferred');

  const aloneUser = uniqueJid('5518');
  const gOnly = uniqueGroup();
  const sock2 = {
    groupMetadata: async (jid) => {
      if (jid === gOnly) return { subject: 'Only', participants: [{ id: aloneUser }] };
      return { subject: 'Empty', participants: [] };
    },
  };
  // serviço novo — evita cache do sock anterior
  const ms2 = createGroupMembershipService({ ttlMs: 60_000 });
  const single = await ms2.resolveDmScope({
    sock: sock2,
    userJid: aloneUser,
    funConfig: resolveFunConfig({
      requireGroupWhitelist: true,
      groupWhitelistJids: [gOnly, uniqueGroup()],
    }),
  });
  assert.equal(single.ok, true);
  assert.equal(single.scopeKey, gOnly);
  assert.equal(single.source, 'single');

  const outsider = uniqueJid('5500');
  const none = await ms.resolveDmScope({
    sock,
    userJid: outsider,
    funConfig: cfg,
  });
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'not-member');
});

test('facade DM: /coins e /bj no privado com membership', async () => {
  const groupJid = uniqueGroup();
  const userA = uniqueJid('5520');
  const sent = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    dmCommandsOnly: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [groupJid],
    replyCommandsInPrivate: true,
    blackjackMin: 5,
    blackjackMax: 80,
    blackjackCooldownMs: 0,
    jackpotRate: 0,
    ollamaEnabled: false,
    casinoMin: 5,
  });

  const membershipService = {
    resolveDmScope: async () => ({
      ok: true,
      scopeKey: groupJid,
      groups: [{ jid: groupJid, name: 'Test Group' }],
      source: 'preferred',
    }),
    listUserMemberships: async () => [{ jid: groupJid, name: 'Test Group' }],
  };

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    membershipService,
    sendText: async (_s, jid, text) => {
      sent.push({ jid, text });
    },
    getContactDisplayName: () => 'DMUser',
  });
  funModule.init();
  funModule._services.prefsRepository.setPreferredScope(userA, groupJid);
  funModule._services.repository.addCoins({
    userJid: userA,
    scopeKey: groupJid,
    amount: 100,
    reason: 'seed',
  });

  // /coins no DM
  sent.length = 0;
  await funModule.onIncomingMessage({
    sock: {},
    chatJid: userA,
    actorJid: userA,
    isGroup: false,
    text: '/saldo',
    messageType: 'text',
  });
  assert.ok(sent.some(m => m.jid === userA && /saldo|coins/i.test(m.text)), JSON.stringify(sent));

  // /bj no DM (continuidade)
  sent.length = 0;
  await funModule.onIncomingMessage({
    sock: {},
    chatJid: userA,
    actorJid: userA,
    isGroup: false,
    text: '/bj 10',
    messageType: 'text',
  });
  assert.ok(sent.some(m => /Blackjack|Hit|Stand|Estourou|blackjack/i.test(m.text)), JSON.stringify(sent));

  // panelinha no DM bloqueada
  sent.length = 0;
  await funModule.onIncomingMessage({
    sock: {},
    chatJid: userA,
    actorJid: userA,
    isGroup: false,
    text: '/panelinha rank',
    messageType: 'text',
  });
  assert.ok(sent.some(m => /s[oó] no grupo|grupo/i.test(m.text)), JSON.stringify(sent));
});

test('facade DM: não-membro recebe recusa', async () => {
  const groupJid = uniqueGroup();
  const userA = uniqueJid('5521');
  const sent = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [groupJid],
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    membershipService: {
      resolveDmScope: async () => ({ ok: false, reason: 'not-member', groups: [] }),
      listUserMemberships: async () => [],
    },
    sendText: async (_s, jid, text) => sent.push({ jid, text }),
  });
  funModule.init();

  await funModule.onIncomingMessage({
    sock: {},
    chatJid: userA,
    actorJid: userA,
    isGroup: false,
    text: '/saldo',
    messageType: 'text',
  });
  assert.ok(sent.some(m => /membro|whitelist|liberado/i.test(m.text)), JSON.stringify(sent));
});

test('facade DM: multi-grupo pede /grupo', async () => {
  const g1 = uniqueGroup();
  const g2 = uniqueGroup();
  const userA = uniqueJid('5522');
  const sent = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1, g2],
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    membershipService: {
      resolveDmScope: async () => ({
        ok: false,
        reason: 'need-group-pick',
        groups: [
          { jid: g1, name: 'G1' },
          { jid: g2, name: 'G2' },
        ],
      }),
      listUserMemberships: async () => [
        { jid: g1, name: 'G1' },
        { jid: g2, name: 'G2' },
      ],
    },
    sendText: async (_s, jid, text) => sent.push({ jid, text }),
  });
  funModule.init();

  await funModule.onIncomingMessage({
    sock: {},
    chatJid: userA,
    actorJid: userA,
    isGroup: false,
    text: '/daily',
    messageType: 'text',
  });
  assert.ok(sent.some(m => /grupo 1|vários|varios/i.test(m.text)), JSON.stringify(sent));
});

test('prefs repository preferred scope', () => {
  const prefs = createFunUserPrefsRepository({ getDatabase: getDb });
  const u = uniqueJid('5523');
  const g = uniqueGroup();
  prefs.setPreferredScope(u, g);
  assert.equal(prefs.get(u).preferredScopeKey, g);
  prefs.touchLastGroup(u, g);
  assert.equal(prefs.get(u).lastGroupJid, g);
  prefs.clearPreferredScope(u, g);
  assert.equal(prefs.get(u).preferredScopeKey, '');
  assert.equal(prefs.get(u).lastGroupJid, '');
});

test('A6: getGroupMembers forceRefresh falha fechada e invalida cache antigo', async () => {
  const g1 = uniqueGroup();
  const user = uniqueJid('5524');
  let shouldFail = false;
  const sock = {
    groupMetadata: async () => {
      if (shouldFail) throw new Error('network-down');
      return { subject: 'Alpha', participants: [{ id: user }] };
    },
  };
  const ms = createGroupMembershipService({ ttlMs: 60_000 });
  const first = await ms.getGroupMembers(sock, g1);
  assert.equal(first.cached, false);
  assert.equal(ms.participantMatches(first.set, user), true);

  shouldFail = true;
  const cachedHit = await ms.getGroupMembers(sock, g1);
  assert.equal(cachedHit.cached, true);

  await assert.rejects(
    () => ms.getGroupMembers(sock, g1, {}, { forceRefresh: true }),
    /network-down/
  );

  const check = await ms.verifyGroupMember({
    sock,
    groupJid: g1,
    userJid: user,
    forceRefresh: true,
  });
  assert.equal(check.ok, false);
  assert.equal(check.isMember, false);
  assert.equal(check.reason, 'groupMetadata-failed');
});

test('A6: resolveDmScope forceRefresh=true valida grupo preferido ao vivo e falha fechado', async () => {
  const g1 = uniqueGroup();
  const g2 = uniqueGroup();
  const user = uniqueJid('5525');
  let inG1 = true;
  let failG1 = false;
  const sock = {
    groupMetadata: async (jid) => {
      if (jid === g1) {
        if (failG1) throw new Error('meta-error');
        return { subject: 'G1', participants: inG1 ? [{ id: user }] : [] };
      }
      if (jid === g2) {
        return { subject: 'G2', participants: [{ id: user }] };
      }
      return { subject: 'X', participants: [] };
    },
  };
  const ms = createGroupMembershipService({ ttlMs: 60_000 });
  const cfg = resolveFunConfig({
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1, g2],
  });

  // Popula cache com usuário em g1
  const initial = await ms.resolveDmScope({
    sock,
    userJid: user,
    funConfig: cfg,
    preferredScopeKey: g1,
  });
  assert.equal(initial.ok, true);
  assert.equal(initial.scopeKey, g1);

  // Usuário removido de g1: sem forceRefresh ainda veria cache, com forceRefresh=true detecta remoção e cai para g2
  inG1 = false;
  const afterRemoval = await ms.resolveDmScope({
    sock,
    userJid: user,
    funConfig: cfg,
    preferredScopeKey: g1,
    forceRefresh: true,
  });
  assert.equal(afterRemoval.ok, true);
  assert.equal(afterRemoval.scopeKey, g2);
  assert.equal(afterRemoval.source, 'single');

  // Falha de metadata no grupo preferido: fail-closed
  failG1 = true;
  const failed = await ms.resolveDmScope({
    sock,
    userJid: user,
    funConfig: cfg,
    preferredScopeKey: g1,
    forceRefresh: true,
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'membership-check-failed');
});

test('A6: onGroupParticipantsUpdate invalida cache e limpa preferredScopeKey (inclusive aliases)', async () => {
  const g1 = uniqueGroup();
  const lid = `${Date.now()}@lid`;
  const pn = uniqueJid('5526');
  let metaCalls = 0;
  let members = [{ id: lid, phoneNumber: pn }];
  const sock = {
    groupMetadata: async () => {
      metaCalls += 1;
      return { subject: 'G1', participants: members };
    },
  };
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1],
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    sendText: async () => {},
  });
  funModule.init();
  funModule.identityMap.remember(lid, pn);
  funModule._services.prefsRepository.setPreferredScope(lid, g1);
  funModule._services.prefsRepository.setPreferredScope(pn, g1);

  await funModule._services.membershipService.getGroupMembers(sock, g1, funConfig);
  assert.equal(metaCalls, 1);

  members = [];
  const res = funModule.onGroupParticipantsUpdate({
    id: g1,
    action: 'remove',
    participants: [{ id: lid, phoneNumber: pn }],
  });
  assert.equal(res.ok, true);
  assert.equal(funModule._services.prefsRepository.get(lid).preferredScopeKey, '');
  assert.equal(funModule._services.prefsRepository.get(pn).preferredScopeKey, '');

  // Cache foi invalidado: próxima consulta chama groupMetadata de novo
  await funModule._services.membershipService.getGroupMembers(sock, g1, funConfig);
  assert.equal(metaCalls, 2);
});

test('A6: onIncomingMessage em DM usa forceRefresh=true para comando sensível e bloqueia fail-closed', async () => {
  const g1 = uniqueGroup();
  const user = uniqueJid('5527');
  const sent = [];
  const calls = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    dmCommandsOnly: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1],
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    membershipService: {
      resolveDmScope: async (args) => {
        calls.push(args);
        return { ok: false, reason: 'membership-check-failed', groups: [] };
      },
      listUserMemberships: async () => [],
      invalidate: () => {},
    },
    sendText: async (_s, jid, text) => sent.push({ jid, text }),
  });
  funModule.init();

  const out = await funModule.onIncomingMessage({
    sock: {},
    chatJid: user,
    actorJid: user,
    isGroup: false,
    text: '/saldo',
    messageType: 'text',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceRefresh, true);
  assert.equal(out.handled, true);
  assert.equal(out.skipFlows, true);
  assert.equal(out.reason, 'membership-check-failed');
  assert.ok(sent.some((m) => /validar sua participa/i.test(m.text)));
});

// ---------------------------------------------------------------------------
// SEC-AR-08 (A6): mutações econômicas admitidas em DM exigem membership ao vivo.
// `/sorte` (LUCKY) e `/titulo` (TITLE) mutavam moedas/cooldown sem constar de
// DM_SENSITIVE_COMMANDS.
// ---------------------------------------------------------------------------

test('SEC-AR-08 (A6): LUCKY, TITLE e todas as mutações econômicas de DM estão em DM_SENSITIVE_COMMANDS', () => {
  const sensitive = getDmSensitiveCommandIds();
  for (const id of [FUN_COMMANDS.LUCKY, FUN_COMMANDS.TITLE]) {
    assert.ok(sensitive.includes(id), `${id} altera moedas/estado e precisa ser sensível em DM`);
  }

  const admitted = getDmAdmittedCommandIds();
  const economic = getDmEconomicCommandIds();
  assert.ok(economic.length >= 30, 'o conjunto econômico precisa cobrir toda a economia');
  for (const id of economic) {
    assert.ok(
      sensitive.includes(id),
      `${id} muta moedas/cooldown/inventário/emprego e precisa estar em DM_SENSITIVE_COMMANDS`
    );
  }

  // Todo comando econômico admitido no privado está coberto; comandos de grupo
  // (`assault`, duelo…) são recusados em DM pelo próprio FUN_PUBLIC_GROUP_COMMANDS.
  const admittedEconomic = economic.filter((id) => admitted.includes(id));
  assert.ok(admittedEconomic.includes(FUN_COMMANDS.LUCKY), '/sorte precisa ser admitido em DM');
  assert.ok(admittedEconomic.includes(FUN_COMMANDS.TITLE), '/titulo precisa ser admitido em DM');
  assert.ok(
    admittedEconomic.every((id) => sensitive.includes(id)),
    'nenhum comando econômico admitido em DM pode ficar fora de DM_SENSITIVE_COMMANDS'
  );
});

test('SEC-AR-08 (A6): /sorte em DM usa forceRefresh=true e falha fechado', async () => {
  const g1 = uniqueGroup();
  const user = uniqueJid('5535');
  const sent = [];
  const calls = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    allowDm: true,
    dmCommandsOnly: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1],
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    membershipService: {
      resolveDmScope: async (args) => {
        calls.push(args);
        return { ok: false, reason: 'membership-check-failed', groups: [] };
      },
      listUserMemberships: async () => [],
      invalidate: () => {},
    },
    sendText: async (_s, jid, text) => sent.push({ jid, text }),
  });
  funModule.init();

  const out = await funModule.onIncomingMessage({
    sock: {},
    chatJid: user,
    actorJid: user,
    isGroup: false,
    text: '/sorte',
    messageType: 'text',
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].forceRefresh, true, '/sorte em DM precisa validar membership ao vivo');
  assert.equal(out.handled, true);
  assert.equal(out.skipFlows, true);
  assert.equal(out.reason, 'membership-check-failed');
  assert.ok(sent.some((m) => /validar sua participa/i.test(m.text)));
});
