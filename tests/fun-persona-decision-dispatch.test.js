import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../db/index.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { decisionRepo } from '../fun/db/funPersonaDecisionRepository.js';
import { createPersonaService } from '../fun/services/personaService.js';
import { createPersonaOpportunityDetector } from '../fun/services/personaOpportunityDetector.js';
import { createIdentityMap } from '../fun/utils/identity.js';

await initDb();
// Todos os provedores e despachos abaixo são substituídos por doubles locais.
process.env.FUN_DISABLE_LIVE_LLM = '0';
process.env.NODE_ENV = 'test';
const authorJid = '5511999999999@s.whatsapp.net';
const decision = { intention: 'MOTIVO_PRIVADO', importance: 3, interpretation: 'possível brincadeira' };
const reply = { type: 'reply', text: 'que notícia boa!', decision };

function setup(name, generations, { agent = true, reject = 0, autonomous = false } = {}) {
  const scopeKey = 'decisions-' + name + '@g.us';
  const calls = [];
  const anchors = [];
  const sent = [];
  const logs = [];
  const log = (...args) => logs.push(args);
  const getLogger = () => ({ debug: log, info: log, warn: log });
  const generateZen = async (request) => {
    calls.push(request);
    const value = generations.shift();
    return typeof value === 'string' ? value : JSON.stringify(value);
  };
  const autonomyPolicy = { evaluate: () => ({ eligible: true }), observeHumanMessage() {}, recordSent() {} };
  const personaRepository = createFunPersonaRepository();
  const service = createPersonaService({
    personaRepository,
    threadContextService: { anchorResponse: anchor => anchors.push(anchor) },
    groupRepository: createFunGroupRepository(),
    personaToolExecutor: agent ? { execute: async () => ({ ok: true, summary: 'MOTIVO_PRIVADO' }) } : null,
    personaOpportunityDetector: autonomous ? createPersonaOpportunityDetector({ autonomyPolicy, generateZen, getLogger }) : null,
    personaAutonomyPolicy: autonomyPolicy, generateZen, getLogger,
  });
  const ctx = {
    scopeKey, authorJid, text: 'bot olha isso kkkkk', messageType: 'text',
    identityMap: createIdentityMap(), now: Date.now(),
    funConfig: { personaEnabled: true, zenEnabled: true, zenMaxRetries: 0, personaAutonomyBatchSize: 2 },
    sock: {
      user: { id: '5511888888888@s.whatsapp.net' },
      sendMessage: async (_jid, payload) => {
        sent.push(payload);
        return { skipped: sent.length === reject, key: { id: 'sent-' + sent.length } };
      },
    },
  };
  function checkPrivate(result) {
    assert.ok(calls.length > 0 && calls.every((request) => request.redactContent === true));
    assert.doesNotMatch(JSON.stringify({ sent, result, logs }), /MOTIVO_PRIVADO|possível brincadeira/);
  }
  const thread = () => personaRepository.getActiveThread(scopeKey, { now: ctx.now });
  return { service, ctx, sent, calls, checkPrivate, anchors, thread, rows: () => decisionRepo.list(scopeKey) };
}

test('decisão é compartilhada apenas entre balões textuais realmente enviados', async () => {
  const h = setup('receipt', [{ type: 'actions', decision, actions: [
    { type: 'text', text: 'oi!' }, { type: 'text', text: 'falhou' }, { type: 'text', text: 'tudo bem?' },
  ] }], { reject: 2 });
  const result = await h.service.tryRespond(h.ctx);
  h.checkPrivate(result);
  assert.equal(h.calls.length, 1);
  assert.equal(h.rows().length, 1);
  assert.deepEqual(h.rows()[0].messageIds, ['sent-1', 'sent-3']);
  assert.equal(h.rows()[0].text, 'oi!\n\ntudo bem?');
  assert.equal(h.rows()[0].decision.intention, decision.intention);
  assert.deepEqual(result.responseMessageIds, ['sent-1', 'sent-3']);
});

test('reação isolada e texto rejeitado não criam decisões', async () => {
  const h = setup('undelivered', [{ type: 'react', emoji: '😂', decision }, reply], { reject: 2 });
  h.checkPrivate(await h.service.tryRespond({ ...h.ctx, messageKey: { id: 'orig' } }));
  h.checkPrivate(await h.service.tryRespond(h.ctx));
  assert.equal(h.sent[0].react.text, '😂');
  assert.equal(h.sent[1].text, reply.text);
  assert.deepEqual(h.rows(), []);
  assert.equal(h.thread().context.at(-1).decisionEra, true);
});

test('sem ferramentas o JSON privado é separado do texto e recuperado no turno seguinte', async () => {
  const h = setup('plain', [reply, 'obrigado!'], { agent: false });
  const first = await h.service.tryRespond(h.ctx);
  h.checkPrivate(first);
  assert.deepEqual(h.sent, [{ text: reply.text }]);
  assert.equal(h.rows()[0].kind, 'direct');
  const immediateContext = [{ source: 'bot', messageId: 'sent-1', text: reply.text, authorLabel: 'eu', messageType: 'text' }];
  await h.service.tryRespond({ ...h.ctx, responseContextPack: { immediateContext } });
  assert.match(h.calls[1].system, /MOTIVO_PRIVADO.*\n[^\n]*que notícia boa!/);
  assert.equal(immediateContext[0].decisionMemory, undefined);
  assert.equal(h.rows().length, 1);
});

test('loop registra somente intenção da resposta final e oculta resultados de memória', async () => {
  const h = setup('tools', [{ type: 'tool_call', name: 'search_decisions', arguments: { query: 'projeto' } }, reply]);
  h.ctx.funConfig.personaReasoningEffort = { direct: 'high' };
  const result = await h.service.tryRespond(h.ctx);
  h.checkPrivate(result);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.calls.map(c => c.reasoningEffort), ['high', 'high']);
  assert.deepEqual(h.sent, [{ text: reply.text }]);
  assert.equal(h.rows()[0].decision.intention, decision.intention);
});

test('envelope malformado não vira texto público mesmo quando o motivo vem primeiro', async () => {
  const h = setup('invalid', ['```json\n{"decision":{"intention":"MOTIVO_PRIVADO"},"text":"...']);
  const result = await h.service.tryRespond(h.ctx);
  h.checkPrivate(result);
  assert.equal(result.usedFallback, true);
  assert.deepEqual(h.rows(), []);
});

test('justificativa truncada após resposta válida não vaza nem é inventada', async () => {
  const h = setup('truncated', ['{"type":"reply","text":"beleza","decision":{"intention":"MOTIVO_PRIVADO']);
  const result = await h.service.tryRespond(h.ctx);
  h.checkPrivate(result);
  assert.deepEqual(h.sent, [{ text: 'beleza' }]);
  assert.deepEqual(h.rows(), []);
});

test('follow-up liga a decisão ao autor selecionado e ignora silêncio', async () => {
  const h = setup('follow', [{ ...reply, type: 'follow_up', replyToMessageId: 'm1' }, { type: 'ignore', decision }]);
  const candidates = [{ messageId: 'm1', authorJid, text: 'que legal!' }];
  h.checkPrivate(await h.service.tryIdleFollowUp({ ...h.ctx, candidates }));
  h.checkPrivate(await h.service.tryIdleFollowUp({ ...h.ctx, candidates }));
  assert.equal(h.sent.length, 1);
  assert.equal(h.rows()[0].kind, 'followup');
  assert.equal(h.calls[0].reasoningEffort, 'medium');
  assert.equal(h.thread().context.at(-1).decisionEra, true);
  assert.equal(h.rows()[0].memberJid, authorJid);
  assert.equal(h.rows().length, 1);
});

test('decisão autônoma pertence ao autor alvo do lote e não a quem disparou a avaliação', async () => {
  const h = setup('batch', [{
    action: 'comment', score: 99, reason: 'MOTIVO_PRIVADO', commentText: reply.text, target_message_index: 0, decision,
  }], { autonomous: true });
  const first = await h.service.tryRespond({
    ...h.ctx, text: 'olha isso kkkkk', responseContextPack: { threadContext: { threadKey: 'original' } },
  });
  assert.equal(first.responded, false);
  const result = await h.service.tryRespond({
    ...h.ctx, text: 'kkkkk', authorJid: '5511977777777@s.whatsapp.net',
    responseContextPack: { threadContext: { threadKey: 'outra' } },
  });
  h.checkPrivate(result);
  assert.equal(result.trigger, 'autonomous');
  assert.equal(h.calls[0].reasoningEffort, 'low');
  assert.equal(h.rows()[0].kind, 'autonomous');
  assert.equal(h.rows()[0].memberJid, authorJid);
  assert.deepEqual(h.thread().context, [
    { role: 'membro', name: authorJid.split('@')[0], text: 'olha isso kkkkk' },
    { role: 'bot', text: reply.text, decisionEra: true },
  ]);
  assert.deepEqual(h.anchors.map(anchor => anchor.threadKey), ['original']);
});
