import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { setDbContext } from '../db/context.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { decisionRepo } from '../fun/db/funPersonaDecisionRepository.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRecentMessageRepository } from '../fun/db/funPersonaRecentMessageRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { createPersonaReflectionService } from '../fun/services/personaReflectionService.js';
import { createPersonaService } from '../fun/services/personaService.js';
import { createPersonaToolExecutor } from '../fun/services/personaToolExecutor.js';
import { createIdentityMap } from '../fun/utils/identity.js';

const group = '120363000000001@g.us';
const other = '120363000000002@g.us';
const author = '12025550101@s.whatsapp.net';
const decision = {
  context: 'Primeiro emprego', interpretation: 'Parece uma conquista', emotion: 'alegria',
  intention: 'celebrar-em-privado-742', expectation: 'Ouvir como foi', importance: 3, confidence: 0.85,
};

// Isola inclusive os consumidores do singleton. O transporte simula um envio
// pulado que possui ID, de modo que checar apenas a presença de key.id não basta.
function replay(t, responses) {
  const db = new Database(':memory:');
  db.exec("ATTACH ':memory:' AS analytics");
  setDbContext(db, {});
  const disabled = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  t.after(() => {
    if (disabled === undefined) delete process.env.FUN_DISABLE_LIVE_LLM;
    else process.env.FUN_DISABLE_LIVE_LLM = disabled;
    setDbContext(null, {});
    db.close();
  });
  const recent = createFunPersonaRecentMessageRepository();
  const requests = [];
  const sends = [];
  const service = createPersonaService({
    groupRepository: createFunGroupRepository(),
    personaRepository: createFunPersonaRepository(),
    personaRecentMessageRepository: recent,
    personaToolExecutor: createPersonaToolExecutor({ chaosService: {} }),
    generateZen: async ({ system, prompt, redactContent }) => {
      requests.push({ system, prompt, redactContent });
      const response = responses.shift();
      return typeof response === 'string' ? response : JSON.stringify(response);
    },
  });
  const now = Date.now();
  const ctx = {
    authorJid: author, text: 'bot, consegui um emprego!', messageType: 'text',
    identityMap: createIdentityMap(), funConfig: { ...DEFAULT_FUN_CONFIG, zenMaxRetries: 0 },
    sock: {
      user: { id: '12025550103@s.whatsapp.net' },
      sendMessage: async (scopeKey, body, options) => {
        sends.push({ scopeKey, body, options });
        return { skipped: body.text === 'envio pulado', key: { id: 'sent-' + sends.length } };
      },
    },
  };
  const history = scopeKey => recent.listRecentBefore(scopeKey, { beforeAt: now + 60_000 });
  const respond = (scopeKey = group, text = ctx.text) => service.tryRespond({
    ...ctx, scopeKey, text, now: now + sends.length * 1_000,
    messageKey: { id: 'human-' + sends.length },
    responseContextPack: { scopeKey, immediateContext: history(scopeKey) },
  });
  return { respond, sends, requests, history, ctx, service, now };
}

test('uma decisão acompanha só as bolhas entregues e volta uma vez no contexto do mesmo grupo', async t => {
  const { respond, sends, history, requests, now } = replay(t, [
    { type: 'actions', decision, actions: ['Parabéns pela vaga!', 'envio pulado', 'Como foi?'].map(text => ({ type: 'text', text })) },
    { type: 'reply', text: 'Que legal!' },
    { type: 'reply', text: 'Foi por causa da vaga.' },
  ]);
  const result = await respond();
  assert.equal(result.responded, true);
  const [row] = decisionRepo.list(group);
  assert.deepEqual(row?.messageIds, ['sent-1', 'sent-3']);
  assert.equal(row.memberJid, author);
  assert.equal(row.decision.intention, decision.intention);
  assert.ok(!row.text.includes('envio pulado'));
  assert.equal(decisionRepo.byMessage(other, 'sent-1'), null);
  const { observeOutcome } = createPersonaReflectionService();
  const outcome = {
    scopeKey: group, memberJid: author, quotedMessageId: 'sent-3',
    messageId: 'feedback', text: 'Consegui na segunda tentativa.', now: now + 500,
  };
  assert.equal(observeOutcome({ ...outcome, scopeKey: other }), false);
  assert.equal(observeOutcome({ ...outcome, quotedMessageId: 'sent-2' }), false);
  assert.equal(observeOutcome(outcome), true);
  assert.equal(observeOutcome(outcome), false);
  assert.deepEqual(decisionRepo.byMessage(group, 'sent-1').outcomes.map(o => o.text), [outcome.text]);
  await respond(other);
  assert.ok(!JSON.stringify(requests[1]).includes(decision.intention));
  await respond(group, 'bot, por que você deu parabéns?');
  const prompt = requests[2].system;
  assert.equal(prompt.split(decision.intention).length - 1, 1);
  assert.ok(prompt.includes(outcome.text));
  assert.ok(prompt.indexOf(decision.intention) < prompt.indexOf('Parabéns pela vaga!'));
  assert.ok(requests.every(r => r.redactContent === true));
  assert.ok(!JSON.stringify([sends, result, history(group)]).includes(decision.intention));
  assert.equal(decisionRepo.list(group).length, 1);
});

test('o follow-up vincula a decisão ao autor citado e a ferramenta respeita o reset', async t => {
  const { service, ctx, now, requests, sends } = replay(t, [
    { type: 'follow_up', replyToMessageId: 'first', text: 'Como foi seu primeiro dia?', decision },
  ]);
  const candidates = [
    { messageId: 'first', authorJid: author, text: 'Comecei no novo emprego', occurredAt: now - 3000 },
    { messageId: 'second', authorJid: '12025550102@s.whatsapp.net', text: 'Boa!', occurredAt: now - 2000 },
  ];
  const result = await service.tryIdleFollowUp({ ...ctx, scopeKey: group, candidates, now });
  assert.equal(result.responded, true);
  assert.equal(requests[0].redactContent, true);
  assert.equal(sends[0].options.quoted.key.id, 'first');
  assert.ok(!JSON.stringify([sends, result]).includes(decision.intention));
  const row = decisionRepo.byMessage(group, 'sent-1');
  assert.equal(row?.memberJid, author);
  assert.equal(row.kind, 'followup');
  const executor = createPersonaToolExecutor({ chaosService: {} });
  const read = scopeKey => executor.execute({ name: 'get_decision', arguments: { id: row.id } }, { ...ctx, scopeKey, now });
  const found = await read(group);
  assert.ok(found.summary.includes(decision.intention));
  assert.ok(!found.text.includes(decision.intention));
  assert.ok(!JSON.stringify(await read(other)).includes(decision.intention));
  decisionRepo.admin(group, 'resetMember', { memberJid: author });
  assert.equal(decisionRepo.byMessage(group, 'sent-1'), null);
  assert.ok(!JSON.stringify(await read(group)).includes(decision.intention));
});
