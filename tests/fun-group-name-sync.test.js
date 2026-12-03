/**
 * Nomes de grupo: o subject vive em groupMetadata().subject e precisa ser
 * persistido em contact_profiles para o dashboard exibir o nome real em vez de
 * "Grupo •NNNNNN".
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb, getContactDisplayName } from '../db/index.js';
import { startFunDashboardServer } from '../fun/dashboard/server.js';
import {
  normalizeGroupSubject,
  persistGroupSubject,
  syncGroupSubjects,
  syncGroupSubjectsFromEvents,
  GROUP_NAME_MAX_LENGTH,
} from '../fun/utils/groupNameSync.js';

await initDb();

let groupSequence = 0;

function uniqueGroup() {
  // A fixture usa o banco isolado do processo; um contador evita colisões
  // entre grupos criados no mesmo milissegundo.
  return `120363${String(++groupSequence).padStart(12, '0')}@g.us`;
}

/** Sobe o dashboard com o mínimo que a rota /api/fun/groups consome. */
async function startGroupsApi({ scopeKey, sock, isSocketReady = () => true }) {
  const fakeFunModule = {
    _services: {
      repository: { countUsersInScope: () => 2 },
      groupRepository: { getGroupSettings: () => ({ groupJid: scopeKey, enabled: true }) },
      casinoRepository: { getJackpot: () => ({ pot: 0 }) },
      eventRepository: { get: () => null },
    },
  };
  const server = await startFunDashboardServer({
    port: 0,
    getConfig: () => ({ dashboardHost: '127.0.0.1', groupWhitelistJids: [scopeKey] }),
    funModule: fakeFunModule,
    getContactDisplayName,
    isSocketReady,
    getSock: () => sock,
  });
  const { port } = server.address();
  return { server, api: `http://127.0.0.1:${port}` };
}

test('normalizeGroupSubject: trims, colapsa espaços e limita tamanho', () => {
  assert.equal(normalizeGroupSubject('  Panelinha do Zé  '), 'Panelinha do Zé');
  assert.equal(normalizeGroupSubject('Os   Cria\tdo  Beco'), 'Os Cria do Beco');
  assert.equal(normalizeGroupSubject('x'.repeat(400)).length, GROUP_NAME_MAX_LENGTH);
});

test('normalizeGroupSubject: rejeita vazio e nome igual ao JID', () => {
  const jid = '120363412958694044@g.us';
  assert.equal(normalizeGroupSubject(''), '');
  assert.equal(normalizeGroupSubject(null), '');
  assert.equal(normalizeGroupSubject('   '), '');
  assert.equal(normalizeGroupSubject(jid, jid), '', 'nome igual ao JID não informa nada');
  assert.equal(normalizeGroupSubject('120363412958694044', jid), '', 'parte local do JID também é ruído');
  assert.equal(normalizeGroupSubject('Grupo legal', jid), 'Grupo legal');
});

test('persistGroupSubject: grava @g.us e é lido por getContactDisplayName', () => {
  const jid = uniqueGroup();
  const result = persistGroupSubject({ jid, subject: 'Panelinha dos Cria' });

  assert.equal(result.persisted, true);
  assert.equal(result.name, 'Panelinha dos Cria');
  assert.equal(getContactDisplayName(jid), 'Panelinha dos Cria');
});

test('persistGroupSubject: rejeita JID que não é grupo', () => {
  const result = persistGroupSubject({
    jid: '558199462399@s.whatsapp.net',
    subject: 'Fulano',
  });
  assert.equal(result.persisted, false);
  assert.equal(result.reason, 'not-group-jid');
});

test('persistGroupSubject: subject vazio não grava nada', () => {
  const jid = uniqueGroup();
  const result = persistGroupSubject({ jid, subject: '   ' });
  assert.equal(result.persisted, false);
  assert.equal(result.reason, 'empty-subject');
  assert.equal(getContactDisplayName(jid), '');
});

test('persistGroupSubject: falha do upsert não lança', () => {
  const jid = uniqueGroup();
  const result = persistGroupSubject({
    jid,
    subject: 'Grupo quebrado',
    upsert: () => {
      throw new Error('db off');
    },
  });
  assert.equal(result.persisted, false);
  assert.equal(result.name, 'Grupo quebrado');
});

test('syncGroupSubjectsFromEvents: grava o que vem de groups.upsert/update', () => {
  const a = uniqueGroup();
  const b = uniqueGroup();
  const { persisted } = syncGroupSubjectsFromEvents([
    { id: a, subject: 'Grupo A' },
    { id: b, subject: 'Grupo B' },
    { id: '558199462399@s.whatsapp.net', subject: 'não é grupo' },
  ]);

  assert.equal(persisted, 2);
  assert.equal(getContactDisplayName(a), 'Grupo A');
  assert.equal(getContactDisplayName(b), 'Grupo B');
});

test('syncGroupSubjects: usa bulk e limita à whitelist', async () => {
  const inside = uniqueGroup();
  const outside = uniqueGroup();
  const sock = {
    groupFetchAllParticipating: async () => ({
      [inside]: { subject: 'Dentro da Whitelist' },
      [outside]: { subject: 'Fora da Whitelist' },
    }),
  };

  const result = await syncGroupSubjects({ sock, jids: [inside] });
  assert.equal(result.persisted, 1);
  assert.equal(getContactDisplayName(inside), 'Dentro da Whitelist');
  assert.equal(getContactDisplayName(outside), '', 'grupo fora da whitelist não é gravado');
});

test('syncGroupSubjects: cai para groupMetadata quando não há bulk', async () => {
  const a = uniqueGroup();
  const b = uniqueGroup();
  const sock = {
    groupMetadata: async (jid) => {
      if (jid === b) throw new Error('fora do grupo');
      return { subject: `Nome ${jid.slice(-6)}` };
    },
  };

  const result = await syncGroupSubjects({ sock, jids: [a, b] });
  assert.equal(result.attempted, 2);
  assert.equal(result.persisted, 1);
  assert.equal(result.failed, 1);
  assert.equal(getContactDisplayName(a), `Nome ${a.slice(-6)}`);
  assert.equal(getContactDisplayName(b), '');
});

test('syncGroupSubjects: bulk que pendura não trava (timeout → fallback)', async () => {
  const jid = uniqueGroup();
  const sock = {
    groupFetchAllParticipating: () => new Promise(() => {}),
    groupMetadata: async () => ({ subject: 'Via fallback' }),
  };

  const result = await syncGroupSubjects({ sock, jids: [jid], timeoutMs: 50 });
  assert.equal(result.persisted, 1);
  assert.equal(getContactDisplayName(jid), 'Via fallback');
});

test('syncGroupSubjects: sem socket devolve contadores zerados', async () => {
  const result = await syncGroupSubjects({ sock: null, jids: [uniqueGroup()] });
  assert.deepEqual(result, { attempted: 0, persisted: 0, failed: 0 });
});

test('dashboard GET /api/fun/groups: resolve o nome real e persiste', async () => {
  const scopeKey = uniqueGroup();
  let fetchCalls = 0;
  const sock = {
    groupFetchAllParticipating: async () => {
      fetchCalls += 1;
      return { [scopeKey]: { subject: 'Panelinha do Zé' } };
    },
  };

  const { server, api } = await startGroupsApi({ scopeKey, sock });
  try {
    const first = await fetch(`${api}/api/fun/groups`);
    assert.equal(first.status, 200);
    const json = await first.json();

    assert.equal(json.groups.length, 1);
    assert.equal(json.groups[0].name, 'Panelinha do Zé', 'API deve devolver o nome real');
    assert.equal(getContactDisplayName(scopeKey), 'Panelinha do Zé', 'nome ficou persistido');

    // Segunda chamada sai do banco: não bate no socket de novo.
    const second = await fetch(`${api}/api/fun/groups`);
    const json2 = await second.json();
    assert.equal(json2.groups[0].name, 'Panelinha do Zé');
    assert.equal(fetchCalls, 1, 'após persistir, não consulta groupMetadata de novo');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('dashboard GET /api/fun/groups: whatsapp off não quebra a listagem', async () => {
  const scopeKey = uniqueGroup();
  const { server, api } = await startGroupsApi({
    scopeKey,
    sock: null,
    isSocketReady: () => false,
  });
  try {
    const res = await fetch(`${api}/api/fun/groups`);
    assert.equal(res.status, 200);
    const json = await res.json();
    assert.equal(json.groups.length, 1);
    assert.equal(json.groups[0].name, '', 'sem nome: UI cai no fallback Grupo •NNNNNN');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
