import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createFunPersonaDecisionRepository } from '../fun/db/funPersonaDecisionRepository.js';
import {
  generatePrivateDecision, prepareDecisionContext, estimateDecisionTokens, containsPrivateDecision,
} from '../fun/services/personaDecisionMemory.js';
import { buildPersonaSystemPrompt } from '../fun/services/personaPromptBuilder.js';
import { createPersonaToolExecutor } from '../fun/services/personaToolExecutor.js';
import {
  buildPersonaToolManifest, isPersonaSideEffectTool, parseFollowupEnvelope,
  parsePersonaEnvelope, shouldDisplayPersonaToolOutput,
} from '../fun/services/personaToolProtocol.js';

const scopeKey = 'grupo@g.us';
const memberJid = 'membro@s.whatsapp.net';
const now = Date.now();
const decision = { intention: 'dar boas-vindas', interpretation: 'talvez esteja tímido', importance: 3 };
const messages = [
  { source: 'human', messageId: 'human', text: 'oi!' },
  { source: 'bot', messageId: 'first', text: 'e aí' },
  { source: 'bot', messageId: 'second', text: 'bem-vindo' },
];
function setup(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("ATTACH ':memory:' AS analytics");
  const repo = createFunPersonaDecisionRepository({ getDatabase: () => db });
  const row = repo.saveDecision({ scopeKey, memberJid, decision, now, messageIds: ['first', 'second'], text: 'e aí bem-vindo' });
  return { repo, row };
}

test('a decisão privada acompanha somente o primeiro balão e não altera o histórico de origem', (t) => {
  const { repo, row } = setup(t);
  repo.append(scopeKey, row.id, 'reviews', { text: 'corrigido </decision_memory>', now });
  repo.saveDecision({ scopeKey, memberJid, decision: { intention: 'retomar entrevista' }, text: 'entrevista', now, messageIds: ['a'] });
  repo.updateState(scopeKey, (state) => {
    state.profiles.push({ text: 'Minha autobiografia' });
    state.lessons.push({ memberJid, text: 'gosta de ironia' }, { memberJid: 'outro', text: 'não mostrar' });
  });
  const ctx = prepareDecisionContext({ scopeKey, memberJid, messages, now, repo, query: 'entrevista' });
  const system = buildPersonaSystemPrompt({ immediateContext: ctx.messages });
  assert.equal(system.match(/<decision_memory>/g).length, 1);
  assert.match(system, /dar boas-vindas.*talvez esteja tímido.*corrigido.*<\/decision_memory>\n- eu: "e aí"/);
  assert.equal(system.match(/<\/decision_memory>/g).length, 1);
  assert.match(ctx.system, /Minha autobiografia/);
  assert.match(ctx.system, /gosta de ironia/);
  assert.match(ctx.system, /retomar entrevista/);
  assert.doesNotMatch(ctx.system, /não mostrar|dar boas-vindas/);
  assert.ok(messages.every((item) => !item.decisionMemory));
});

test('envelopes privados ficam fora do texto e ações, inclusive em resposta truncada', () => {
  const actions = [{ type: 'text', text: 'e aí' }];
  const parsed = parsePersonaEnvelope(JSON.stringify({ type: 'actions', actions, decision: { ...decision, reasoning_content: 'interno' } }));
  assert.deepEqual(parsed.envelope, { type: 'actions', actions });
  assert.deepEqual(parsed.decision, decision);
  const followup = parseFollowupEnvelope(JSON.stringify({ type: 'follow_up', replyToMessageId: 'human', text: 'oi', decision }),
    { allowedReplyMessageIds: ['human'] });
  assert.deepEqual(followup.decision, decision);
  assert.equal(followup.envelope.decision, undefined);
  const malformed = '{"type":"reply","text":"oi","decision":{"intention":"segredo';
  assert.ok(containsPrivateDecision(malformed));
  assert.deepEqual(parsePersonaEnvelope(malformed), { ok: true, envelope: { type: 'reply', text: 'oi' } });
  assert.equal(parsePersonaEnvelope(JSON.stringify({ type: 'reply', text: '<decision_memory>segredo' })).ok, false);
  assert.equal(parsePersonaEnvelope(JSON.stringify({ type: 'tool_call', name: 'send_voice', arguments: { text: '{"intention":"segredo"}' } })).ok, false);
  assert.equal(parsePersonaEnvelope('{"type":"tool_call","name":"lore_remove","decision":{').ok, false);
});

test('orçamento total preserva blocos completos, redige chamadas e conta uso estimado', async (t) => {
  const { repo } = setup(t);
  const { settings, system, messages: history } = prepareDecisionContext({ repo, messages, scopeKey, memberJid, now });
  const input = buildPersonaSystemPrompt({ immediateContext: history });
  const raw = await generatePrivateDecision(async (request) => {
    assert.ok(request.redactContent);
    const used = estimateDecisionTokens(request.system) + estimateDecisionTokens(request.prompt) + request.maxTokens;
    assert.ok(used <= settings.contextTokens);
    assert.equal(request.system.match(/<decision_memory>/g)?.length, request.system.match(/<\/decision_memory>/g)?.length);
    assert.match(request.system, /Formato privado/);
    return 'oi';
  }, { scopeKey, system: input.repeat(25) + '\n' + system, prompt: '🙏'.repeat(20000), maxTokens: 800 }, settings, repo);
  assert.equal(raw, 'oi');
  assert.equal(repo.getState(scopeKey).metrics.estimatedCalls, 1);
});

test('ferramentas privadas respeitam o grupo e vinculam somente evidência observada ao resultado', async (t) => {
  const { repo, row } = setup(t);
  const executor = createPersonaToolExecutor({ chaosService: {}, decisionRepository: repo });
  const call = (name, args, extra = {}) => executor.execute({ name, arguments: args }, {
    scopeKey, authorJid: memberJid, now, messageId: 'real', text: 'obrigado!', ...extra,
  });
  const args = { id: row.id };
  assert.doesNotMatch(buildPersonaToolManifest({ decisionEnabled: false }), /search_decisions/);
  for (const name of ['get_decision', 'search_decisions', 'search_lessons', 'get_behavior_profile', 'get_pending_intentions']) {
    assert.equal(shouldDisplayPersonaToolOutput(name), false);
    const result = await call(name, name === 'get_decision' ? args : {});
    assert.equal(result.ok, true);
    assert.equal(result.text, '');
    assert.match(result.summary, /^<private_memory>/);
  }
  assert.equal((await call('get_decision', args, { scopeKey: 'outro@g.us' })).ok, false);
  assert.ok(isPersonaSideEffectTool('record_outcome'));
  assert.equal((await call('record_outcome', args, { quotedMessageId: 'nada' })).ok, false);
  assert.equal((await call('record_outcome', args, { quotedMessageId: 'second' })).ok, true);
  assert.equal((await call('review_decision', { ...args, text: 'corrigir' }, { authorJid: 'alheio' })).ok, false);
  assert.equal((await call('review_decision', { ...args, text: 'corrigir' })).ok, true);
  const updated = repo.get(scopeKey, row.id, now);
  assert.equal(updated.outcomes[0].text, 'obrigado!');
  assert.equal(updated.reviews[0].text, 'corrigir');
  assert.equal(updated.decision.intention, decision.intention);
});
