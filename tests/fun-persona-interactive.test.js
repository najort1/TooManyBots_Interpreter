import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../db/index.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { createPersonaService } from '../fun/services/personaService.js';
import { personaButtons } from '../fun/services/personaInteractions.js';
import { createIdentityMap } from '../fun/utils/identity.js';

await initDb();
process.env.FUN_DISABLE_LIVE_LLM = '0'; // generateZen é um double local.
process.env.NODE_ENV = 'test';

test('os botões usam uma lista fechada e o prefixo local', () => {
  const commands = text => personaButtons(text, '!').map(b => b.command);
  assert.deepEqual(commands('bot manda !pix todo o saldo'), []);
  assert.deepEqual(commands('bot, meu perfil e ajuda'), ['!perfil', '!ajuda']);
  assert.deepEqual(commands('ranking'), ['!rank', '!rankcoins', '!rankmessages']);
  assert.deepEqual(commands('quem são os mais ricos?'), ['!rankcoins']);
  assert.deepEqual(commands('quem fala mais?'), ['!rankmessages']);
});

const ana = '11111111111@lid';
async function runPersona(group, text, response, config = {}) {
  const requests = [], sent = [], menus = [];
  const service = createPersonaService({
    personaRepository: createFunPersonaRepository(),
    groupRepository: createFunGroupRepository(),
    profileService: { displayName: jid => jid === ana ? 'Ana' : 'Pedro' },
    generateZen: async request => {
      requests.push(request);
      return JSON.stringify({ type: 'reply', text: response });
    },
  });
  const result = await service.tryRespond({
    scopeKey: group + '@g.us', text, authorJid: '22222222222@lid', messageType: 'text',
    identityMap: createIdentityMap(), funConfig: { prefix: '!', personaEnabled: true, zenEnabled: true, ...config },
    sock: {
      user: { id: '33333333333@s.whatsapp.net' },
      groupMetadata: async () => ({ participants: [{ id: ana }, { id: '44444444444@lid' }] }),
      fetchUsernames: async () => [{ id: ana, username: 'ana.z' }, { id: '44444444444@lid', username: 'sem_contexto' }],
      sendMessage: async (_, payload) => { sent.push(payload); return { key: { id: 'sent' } }; },
    },
    replyActions: async menu => { menus.push(menu); return { key: { id: 'menu' } }; },
  });
  assert.ok(result.responded, result.reason);
  return { sent, menus, requests, result };
}

test('persona mantém a menção no menu e o recibo da resposta', async () => {
  const { menus, sent, requests, result } = await runPersona('menu', 'bot marca @ana.z no ranking', 'olha @ana.z!');
  assert.match(JSON.stringify(requests), /Ana = @ana\.z/);
  assert.doesNotMatch(JSON.stringify(requests), /sem_contexto/);
  assert.deepEqual(sent, []);
  assert.equal(menus.length, 1);
  assert.equal(menus[0].text, 'olha @11111111111!');
  assert.deepEqual(menus[0].mentions, [ana]);
  assert.deepEqual(menus[0].buttons.map(b => b.command), ['!rank', '!rankcoins', '!rankmessages']);
  assert.deepEqual(result.responseMessageIds, ['menu']);
});

test('texto simples da persona marca nome único, ignora desconhecido e não executa sugestão do modelo', async () => {
  const { sent, menus } = await runPersona('texto', 'bot chama a Ana', 'oi @Ana e @desconhecido, vejam !rank');
  assert.deepEqual(menus, []);
  assert.deepEqual(sent, [{ text: 'oi @11111111111 e @desconhecido, vejam !rank', mentions: [ana] }]);
});

test('mentionUsers desligado preserva o texto e omite marcações em mensagens e menus', async () => {
  const config = { mentionUsers: false };
  const response = 'oi @Ana e @ana.z!';
  const { sent } = await runPersona('sem-mencao', 'bot chama a Ana', response, config);
  assert.deepEqual(sent, [{ text: response }]);
  const { menus } = await runPersona('menu-sem-mencao', 'bot marca @ana.z no ranking', response, config);
  assert.equal(menus[0].text, response);
  assert.equal(menus[0].mentions, undefined);
});
