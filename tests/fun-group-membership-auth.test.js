import test from 'node:test';
import assert from 'node:assert/strict';
import {
  participantMatches, isGroupAdmin, createGroupMembershipService, getTransportGroupActor,
} from '../fun/utils/groupMembership.js';
import {
  checkAdminInMeta, validateGroupAdminPermissions, getBotJid,
} from '../fun/services/groupAdminService.js';

const group = '100@g.us';
const pn = '111@s.whatsapp.net';
const lid = '222@lid';
const other = '111@lid';
const bot = '333@s.whatsapp.net';
const meta = { participants: [{ id: lid, phoneNumber: pn, admin: 'admin' }, { id: bot, admin: 'superadmin' }] };
const socket = (metadata = meta, extra = {}) => ({
  user: { id: '333:4@s.whatsapp.net' },
  groupMetadata: async () => metadata,
  groupFetchAllParticipating: async () => ({ [group]: metadata }),
  ...extra,
});

test('normalização mantém namespace e aceita dispositivo da mesma conta', () => {
  assert.equal(participantMatches(new Set([pn]), '111:2@s.whatsapp.net'), true);
  for (const value of [other, '111', '111@invalid', '111x@s.whatsapp.net']) {
    assert.equal(participantMatches(new Set([pn]), value), false);
  }
});

test('admin exige vínculo explícito e rejeita registros ambíguos', async () => {
  assert.equal(checkAdminInMeta(meta, pn), true);
  assert.equal(checkAdminInMeta(meta, other), false);
  assert.equal(await isGroupAdmin(socket(), group, pn), true);
  assert.equal(await isGroupAdmin(socket(), group, other), false);
  const ambiguous = { participants: [...meta.participants, { id: pn, admin: 'admin' }] };
  assert.equal(checkAdminInMeta(ambiguous, pn), false);
  assert.equal(checkAdminInMeta(ambiguous, lid), false);
  assert.equal(await isGroupAdmin(socket(ambiguous), group, pn), false);
  assert.equal(checkAdminInMeta({ participants: [{ id: pn, jid: '444@s.whatsapp.net', admin: 'admin' }] }, pn), false);
});

test('validação administrativa exige executor e bot identificados', async () => {
  assert.equal(getBotJid(socket()), bot);
  assert.equal((await validateGroupAdminPermissions({ sock: socket(), chatJid: group, userJid: pn, isGroup: true })).ok, true);
  assert.equal((await validateGroupAdminPermissions({ sock: socket(), chatJid: group, userJid: other, isGroup: true })).ok, false);
  assert.equal((await validateGroupAdminPermissions({ sock: socket(meta, { user: {} }), chatJid: group, userJid: pn, isGroup: true })).ok, false);
});

test('membros e listagem usam somente IDs vinculados ou mapeamento local', async () => {
  const service = createGroupMembershipService();
  const sock = socket();
  assert.equal((await service.verifyGroupMember({ sock, groupJid: group, userJid: pn })).isMember, true);
  assert.equal((await service.verifyGroupMember({ sock, groupJid: group, userJid: other })).isMember, false);
  assert.deepEqual(await service.listUserMemberships({ sock, userJid: other, whitelistJids: [group] }), []);
  assert.equal((await service.listUserMemberships({ sock, userJid: pn, whitelistJids: [group] })).length, 1);
  let options;
  const mapped = socket({ participants: [{ id: lid, admin: 'admin' }] }, {
    signalRepository: { lidMapping: { getLIDForPN: async (_jid, opts) => { options = opts; return lid; }, getPNForLID: async () => pn } },
  });
  assert.equal((await service.verifyGroupMember({ sock: mapped, groupJid: group, userJid: pn })).isMember, true);
  assert.deepEqual(options, { useUSync: false });
  assert.equal(await isGroupAdmin(mapped, group, pn), true);
  const conflicting = socket({ participants: [{ id: pn }, { id: lid }] }, {
    signalRepository: { lidMapping: { getLIDForPN: async () => lid, getPNForLID: async () => pn } },
  });
  assert.equal((await service.verifyGroupMember({ sock: conflicting, groupJid: group, userJid: pn })).isMember, false);
});

test('grupo compartilhado exige chave vinculada e rejeita vínculos conflitantes', async () => {
  const service = createGroupMembershipService();
  const sock = socket({ participants: [{ id: lid }] });
  const check = (messageKey, s = sock) => service.verifySharedGroupMember({ sock: s, chatJid: pn, messageKey });
  assert.equal((await check({ remoteJid: pn, remoteJidAlt: lid })).isMember, true);
  assert.equal((await check({ remoteJid: '444@s.whatsapp.net', remoteJidAlt: lid })).isMember, false);
  assert.equal((await check({ remoteJid: pn, remoteJidAlt: other })).isMember, false);
  const conflicting = socket({ participants: [{ id: lid }] }, {
    signalRepository: { lidMapping: { getLIDForPN: async () => other, getPNForLID: async () => pn } },
  });
  assert.equal((await check({ remoteJid: pn, remoteJidAlt: lid }, conflicting)).isMember, false);
});

test('pipeline preserva ator de transporte na autorização dos comandos administrativos', async () => {
  const { handleFunIncomingMessage } = await import('../fun/pipeline/onIncomingMessage.js');
  let changes = 0;
  const replies = [];
  const sock = socket({ participants: [{ id: pn, admin: 'admin' }, { id: bot, admin: 'admin' }] }, {
    groupSettingUpdate: async () => { changes++; },
  });
  const deps = {
    funConfig: { enabled: true, prefix: '/', requireGroupWhitelist: false },
    identityMap: { resolve: () => pn },
    sendText: async (_sock, _jid, text) => { replies.push(text); },
  };
  const ctx = {
    sock, chatJid: group, actorJid: other, isGroup: true, text: '/fechar',
    messageType: 'text', rawMessage: { key: { remoteJid: group, participant: other } },
  };
  await handleFunIncomingMessage(deps, ctx);
  assert.equal(changes, 0);
  const linkedSock = socket(meta, { groupSettingUpdate: async () => { changes++; } });
  await handleFunIncomingMessage(deps, {
    ...ctx, sock: linkedSock, actorJid: lid,
    rawMessage: { key: { remoteJid: group, participant: lid } },
  });
  assert.equal(changes, 1);
});

test('chaves legadas e mapeamentos locais exigem vínculo consistente', async () => {
  assert.deepEqual(getTransportGroupActor({ remote_jid: group, participant: lid, participant_pn: pn }, group),
    { jid: lid, aliases: [pn] });
  assert.equal(getTransportGroupActor({ remoteJid: '200@g.us', participant: lid }, group, pn).jid, '');
  assert.equal(getTransportGroupActor({ participant: lid, participantAlt: other }, group).jid, '');
  assert.equal(getTransportGroupActor({ remoteJid: group }, group, lid).jid, lid);
  const service = createGroupMembershipService();
  const sock = socket({ participants: [{ id: lid, admin: 'admin' }] }, {
    signalRepository: { lidMapping: { getLIDForPN: async () => lid, getPNForLID: async () => '444@s.whatsapp.net' } },
  });
  assert.equal(await isGroupAdmin(sock, group, pn), false);
  assert.equal((await service.verifyGroupMember({ sock, groupJid: group, userJid: pn })).isMember, false);
  assert.equal((await service.verifySharedGroupMember({ sock, chatJid: pn })).isMember, false);
  assert.equal((await service.verifySharedGroupMember({ sock, chatJid: pn, messageKey: { remoteJid: lid } })).ok, false);
});

test('router propaga ator para verificações NSFW e perfil', async () => {
  const { routeFunCommand } = await import('../fun/commands/router.js');
  const sock = socket({ participants: [{ id: pn, admin: 'admin' }, { id: bot, admin: 'admin' }] });
  let changes = 0;
  const ctx = {
    sock, userJid: pn, adminActor: { jid: other, aliases: [] }, chatJid: group,
    scopeKey: group, isGroup: true, funConfig: { prefix: '/' }, reply: async () => {},
    nsfwVoteRepository: { getPermitirNsfw: () => false, getActiveVote: () => null, setPermitirNsfw: () => { changes++; } },
    profileService: { adminReset: () => { changes++; } },
  };
  assert.equal((await routeFunCommand({ ...ctx, text: '/force_nsfw' })).reason, 'user-not-admin');
  assert.equal((await routeFunCommand({ ...ctx, text: '/perfil reset' })).reason, 'not-admin');
  assert.equal(changes, 0);
});

test('comandos de grupo reconhecem autoalvo vinculado e administrador por mapeamento local', async () => {
  const { handleGroupBanCommand, handleGroupDemoteCommand, handleGroupPromoteCommand } =
    await import('../fun/commands/handlers/groupAdmin.js');
  const updates = [];
  const sock = socket({ participants: [{ id: lid, admin: 'admin' }, { id: bot, admin: 'admin' }] }, {
    groupParticipantsUpdate: async (_group, targets, action) => { updates.push({ targets, action }); },
  });
  const base = { sock, chatJid: group, userJid: lid, adminActor: { jid: lid, aliases: [pn] },
    isGroup: true, reply: async () => {} };
  assert.equal((await handleGroupBanCommand({ ...base, mentionedJids: [pn] })).reason, 'cannot-ban-self');
  assert.equal(updates.length, 0);

  const targetPn = '444@s.whatsapp.net';
  const targetLid = '555@lid';
  const mappedSock = socket({ participants: [
    { id: lid, admin: 'admin' }, { id: bot, admin: 'admin' }, { id: targetLid, admin: 'admin' },
  ] }, {
    signalRepository: { lidMapping: {
      getLIDForPN: async (jid, options) => {
        assert.deepEqual(options, { useUSync: false });
        return jid === targetPn ? targetLid : null;
      },
      getPNForLID: async jid => jid === targetLid ? targetPn : null,
    } },
    groupParticipantsUpdate: async (_group, targets, action) => { updates.push({ targets, action }); },
  });
  const mapped = { ...base, sock: mappedSock, mentionedJids: [targetPn] };
  assert.equal((await handleGroupPromoteCommand(mapped)).reason, 'already-admin');
  assert.equal((await handleGroupDemoteCommand(mapped)).success, true);
  assert.deepEqual(updates, [{ targets: [targetPn], action: 'demote' }]);
});
