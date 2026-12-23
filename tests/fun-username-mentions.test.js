import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveUserTarget, createIdentityMap } from '../fun/utils/identity.js';
import { parseAmountFromArgs } from '../fun/utils/mentions.js';
import { resolvePersonaMentions, getGroupUsernames } from '../fun/utils/personaMentions.js';
import { handleBetCommand } from '../fun/commands/handlers/games.js';

const groupJid = '123456789@g.us';
const lid = '281350775005409@lid';
const pn = '5511987654321@s.whatsapp.net';
const other = '5511111111111@s.whatsapp.net';

function fixture(participants = [{ id: pn, lid, notify: 'João Silva' }]) {
  return {
    sock: { groupMetadata: async () => ({ participants }) },
    groupJid, identityMap: createIdentityMap(),
  };
}

test('username por USync vincula PN e LID, com cache de nomes e revalidação do grupo', async () => {
  const ctx = fixture();
  let count = 0;
  ctx.sock.fetchUsernames = async (...ids) => {
    count++;
    assert.deepEqual(ids, [lid]);
    return [{ id: pn, username: 'bob.42' }, { id: other, username: 'stranger' }];
  };
  assert.deepEqual(await getGroupUsernames(ctx), new Map([[lid, 'bob.42']]));
  const text = 'Olá @Bob.42! @João Silva e @5511987654321, @stranger, a@bob.42, @bob.42extra.';
  assert.deepEqual(await resolvePersonaMentions({ ...ctx, text }), {
    text: 'Olá @281350775005409! @281350775005409 e @281350775005409, @stranger, a@bob.42, @bob.42extra.',
    mentions: [lid],
  });
  assert.equal(count, 1);
  ctx.sock.groupMetadata = async () => ({ participants: [] });
  assert.deepEqual(await resolvePersonaMentions({ ...ctx, text }), { text, mentions: [] });
});

test('persona sem marcações mantém o texto e dispensa consulta de membros', async () => {
  let queried = false;
  const sock = { groupMetadata: async () => { queried = true; return { participants: [{ id: lid, username: 'alice' }] }; } };
  const text = 'Olá @alice';
  assert.deepEqual(await resolvePersonaMentions({ sock, groupJid, text, mentionUsers: false }), { text, mentions: [] });
  assert.equal(queried, false);
});

test('metadados, apelidos das menções e nomes locais ficam restritos aos membros únicos', async () => {
  const ctx = fixture([{ id: lid, username: 'alice', name: 'Ana' }, { id: other, name: 'Ana' }]);
  const result = await resolvePersonaMentions({
    ...ctx, text: '@Ana, @alice e @Sol, @Fora!',
    mentionedUsersMap: new Map([[other, { nickname: 'Sol' }], [pn, { displayName: 'Fora' }]]),
  });
  assert.deepEqual(result, { text: '@Ana, @281350775005409 e @5511111111111, @Fora!', mentions: [lid, other] });
});

test('comandos com @username não usam dígitos como saldo ou nomes parciais e preservam prioridade', async () => {
  const ctx = fixture([{ id: pn, lid, username: 'Bob42' }, { id: other, name: 'Bob' }]);
  const args = ['@bob42', '20'];
  assert.equal(parseAmountFromArgs(args), 20);
  assert.equal(parseAmountFromArgs(['@bob42']), 0);
  assert.deepEqual(await resolveUserTarget({ ...ctx, args }), { jid: lid, via: 'username' });
  assert.equal((await resolveUserTarget({ ...ctx, args, excludeJid: pn })).jid, '');
  assert.equal((await resolveUserTarget({ ...ctx, args, quotedParticipant: other })).jid, other);
  assert.equal((await resolveUserTarget({ ...ctx, args, mentionedJids: [other] })).jid, other);
  assert.equal((await resolveUserTarget({ ...ctx, args: ['@bob4'], contacts: [{ jid: other, name: 'Bob42' }] })).jid, '');
  assert.equal((await resolveUserTarget({ ...ctx, args: ['@bob42', 'Silva'], contacts: [{ jid: other, name: 'Bob42 Silva' }] })).jid, '');
});

test('nome composto não cai no primeiro @username em pagamento e aposta', async () => {
  const ctx = fixture([{ id: lid, username: 'anjo' }, { id: other, username: 'bob42' }]);
  const args = ['@Anjo', 'Azul', '20'];
  assert.equal((await resolveUserTarget({ ...ctx, args })).jid, '');
  const proposals = [];
  const bet = (args, extras = {}) => handleBetCommand({
    ...ctx, scopeKey: groupJid, userJid: pn, args, funConfig: {}, reply: async () => {},
    gameService: {
      parseCoinSide: token => token === 'cara',
      proposeBet: ({ toJid, amount, choice }) => {
        proposals.push([toJid, amount, choice]);
        return { ok: false, reason: 'missing-choice' };
      },
    },
    ...extras,
  });
  await bet([...args, 'cara']);
  await bet([...args, 'cara'], { listContacts: () => [{ jid: other, name: 'Anjo Azul' }] });
  assert.deepEqual(proposals, []);
  await bet(['@bob42', '20', 'cara']);
  await bet([...args, 'cara'], { mentionedJids: [other] });
  assert.deepEqual(proposals, [[other, 20, 'cara'], [other, 20, 'cara']]);
});

test('sem suporte, respostas duplicadas ou falha de metadados não criam marcações falsas', async () => {
  const ctx = fixture([{ id: lid }, { id: other }]);
  const text = '@duplicado';
  ctx.sock.fetchUsernames = async () => { throw new Error('sem suporte'); };
  assert.deepEqual(await resolvePersonaMentions({ ...ctx, text }), { text, mentions: [] });
  ctx.sock.fetchUsernames = async () => [lid, other].map(id => ({ id, username: 'duplicado' }));
  assert.equal((await resolveUserTarget({ ...ctx, args: [text] })).jid, '');
  assert.deepEqual(await resolvePersonaMentions({ ...ctx, text }), { text, mentions: [] });
  ctx.sock.groupMetadata = async () => { throw new Error('offline'); };
  assert.deepEqual(await resolvePersonaMentions({ ...ctx, text }), { text, mentions: [] });
});
