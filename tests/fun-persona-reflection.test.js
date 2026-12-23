import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../db/index.js';
import { decisionRepo as repo } from '../fun/db/funPersonaDecisionRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { createPersonaReflectionService } from '../fun/services/personaReflectionService.js';

await initDb();
const now = Date.now();
const memberJid = 'member@s.whatsapp.net';
function seed(scopeKey, messageId, importance = 4) {
  return repo.saveDecision({ scopeKey, memberJid, messageIds: [messageId], text: 'oi!',
    decision: { intention: 'Cumprimentar', importance, pending: 'Perguntar como foi', dueAt: now + 1000 }, now });
}

test('evidência exige reply exato, membro, grupo e envio próprios; não duplica', async () => {
  const scopeKey = 'outcomes@g.us';
  const row = seed(scopeKey, 'bot');
  const service = createPersonaReflectionService({ generateZen: async () => assert.fail('poucos dados') });
  const reply = { scopeKey, memberJid, messageId: 'q', text: 'legal', quotedMessageId: 'bot', now };
  assert.equal(service.observeOutcome({ ...reply, scopeKey: 'other@g.us' }), false);
  assert.equal(service.observeOutcome({ ...reply, quotedMessageId: 'other' }), false);
  assert.equal((await service.reflect(scopeKey, { now })).reason, 'no-evidence');
  assert.equal(service.observeOutcome(reply), true);
  assert.equal(service.observeOutcome(reply), false);
  assert.equal(repo.get(scopeKey, row.id).outcomes.length, 1);
  assert.equal(service.pending(scopeKey, memberJid, now).length, 0);
  assert.equal(service.pending(scopeKey, 'peer', now + 2000).length, 0);
  assert.equal(service.pending(scopeKey, memberJid, now + 2000).length, 1);
  assert.equal(service.pending(scopeKey, memberJid, now + 86_402_000).length, 0);
});

test('reavalia sem alterar a intenção, valida citações e referências e respeita limite diário', async () => {
  const scopeKey = 'learning@g.us';
  repo.admin(scopeKey, 'settings', { settings: { dailyLimit: 1 } });
  const row = seed(scopeKey, 'b', 2);
  const text = 'não gosto de apelidos';
  let request;
  const service = createPersonaReflectionService({ generateZen: async call => {
    request = call;
    return JSON.stringify({ reviews: [{ id: row.id, text: 'Errei o tom.' }], lessons: [
      { sources: [row.id], personal: true, explicitQuote: text, text: 'Evitar apelidos', kind: 'preference', confidence: 0.97 },
      { sources: [row.id], personal: true, explicitQuote: 'inventada', text: 'Prefere formalidade', kind: 'preference', confidence: 1 },
      { sources: ['inexistente'], text: 'Sem lastro' },
    ] });
  } });
  service.observeOutcome({scopeKey, quotedMessageId: 'b', messageId: 'q', memberJid, text, now});
  assert.deepEqual(await service.reflect(scopeKey, { now }), { ok: true, lessons: 2, reviews: 1 });
  assert.equal(request.redactContent, true);
  assert.equal(request.reasoningEffort, 'high');
  assert.equal(request.prompt.includes(memberJid), false);
  const updated = repo.get(scopeKey, row.id);
  assert.deepEqual(updated.decision, row.decision);
  assert.equal(updated.reviews.length, 1);
  const state = repo.getState(scopeKey);
  assert.deepEqual(state.lessons.map(l => l.kind), ['preference','hypothesis']);
  assert.equal(state.lessons[0].memberJid, memberJid);
  assert.equal(state.metrics.calls, 1);
  assert.equal((await service.reflect(scopeKey, { now, manual: true })).reason, 'daily-limit');
});

test('bootstrap usa apenas pares membro/bot e não inventa decisões históricas', async () => {
  const scopeKey = 'bootstrap@g.us';
  createFunPersonaRepository().openThread({ scopeKey, context: [
    {role:'membro',text:'ignorar conversa alheia'}, {role:'membro',text:'a'}, {role:'bot',text:'b'},
    {role:'membro',text:'c'}, {role:'bot',text:'d'},
    {role:'membro',text:'moderna'}, {role:'bot',text:'sem confirmação',decisionEra:true},
  ] });
  let request;
  const service = createPersonaReflectionService({ generateZen: async call => {
    request = call;
    const ids = JSON.parse(call.prompt).interactions.map(r => r.id);
    return JSON.stringify({ autobiography: 'Falo pouco.', reviews: [{id:ids[0],text:'inventado'}],
      lessons: [{sources:ids, kind:'behavior', text:'Falas curtas',confidence:0.8}] });
  } });
  assert.deepEqual(await service.reflect(scopeKey, { now }), { ok: true, lessons: 1, reviews: 0 });
  assert.equal(request.prompt.includes('ignorar conversa alheia'), false);
  assert.equal(request.prompt.includes('sem confirmação'), false);
  assert.equal(repo.list(scopeKey).length, 0);
  assert.equal(repo.getState(scopeKey).profiles.at(-1).text, 'Falo pouco.');
  assert.equal((await service.reflect(scopeKey, { now, manual:true })).reason, 'no-evidence');
});

test('correção recente de decisão permanente ultrapassa 100 turnos mais novos', async () => {
  const scopeKey = 'old-feedback@g.us';
  const target = seed(scopeKey, 'old', 5);
  for (let i = 1; i <= 105; i++) {
    repo.saveDecision({ scopeKey, memberJid, messageIds: [String(i)], now: now + i,
      decision: { intention: 'oi' } });
  }
  let seen;
  const service = createPersonaReflectionService({ generateZen: async ({ prompt }) => {
    seen = JSON.parse(prompt).interactions[0];
    return JSON.stringify({ reviews: [{ id: target.id, text: 'Entendi.' }], lessons: [] });
  } });
  assert.ok(service.observeOutcome({ scopeKey, memberJid, messageId: 'q', quotedMessageId: 'old',
    text: 'Não gosto de apelidos', now: now + 500 }));
  assert.ok((await service.reflect(scopeKey, { now: now + 600 })).ok);
  assert.equal(seen.id, target.id);
  assert.equal((await service.reflect(scopeKey, { now: now + 3_601_000 })).reason, 'no-evidence');
  repo.admin(scopeKey, 'correct', { id: target.id, text: 'Correção do administrador' });
  assert.ok((await service.reflect(scopeKey, { now: now + 3_602_000 })).ok);
  assert.equal(seen.reviews.at(-1).text, 'Correção do administrador');
});

test('somente as correções incluídas saem da fila, inclusive após empate, corte de tokens ou novo reply em voo', async () => {
  const scopeKey = 'overflow@g.us';
  repo.admin(scopeKey, 'settings', { settings: {
    reflectionIntervalMs: 60_000, contextTokens: 4096, memoryTokens: 1024, dailyLimit: 50,
  } });
  const expected = new Set();
  let calls = 0;
  const service = createPersonaReflectionService({ generateZen: async ({ prompt }) => {
    const interactions = JSON.parse(prompt).interactions;
    for (const item of interactions) for (const outcome of item.outcomes) expected.delete(outcome.text);
    if (++calls === 1) {
      const row = repo.get(scopeKey, interactions[0].id);
      expected.add('não gosto disso também');
      service.observeOutcome({ scopeKey, memberJid, messageId: 'extra', quotedMessageId: row.messageIds[0],
        text: 'não gosto disso também', now });
    }
    return JSON.stringify({ reviews: [{ id: interactions[0].id, text: 'Vou ajustar' }], lessons: [] });
  } });
  for (let i = 0; i < 14; i++) {
    seed(scopeKey, 'bot' + i);
    const text = 'não gosto do apelido ' + i + ' x'.repeat(120);
    expected.add(text);
    service.observeOutcome({ scopeKey, memberJid, messageId: 'q' + i, quotedMessageId: 'bot' + i, text, now });
  }
  for (let i = 0; i < 20; i++) {
    const result = await service.reflect(scopeKey, { now: now + i * 61_000 });
    if (result.reason === 'no-evidence') break;
    assert.ok(result.ok);
  }
  assert.deepEqual([...expected], []);
  assert.ok(calls > 2 && calls <= 15);
  assert.deepEqual(repo.reflectionCandidates(scopeKey, now), []);
});

test('o teto de 12 interações não consome a décima terceira correção nem deixa um turno extenso sem saída', async () => {
  const scopeKey = 'thirteenth@g.us';
  const service = createPersonaReflectionService({ generateZen: async () => '{"reviews":[],"lessons":[]}' });
  for (let i = 0; i < 13; i++) {
    const row = seed(scopeKey, 'old' + i);
    repo.append(scopeKey, row.id, 'reviews', { now, text: 'Corrigir' });
  }
  assert.ok((await service.reflect(scopeKey, { now })).ok);
  assert.equal(repo.reflectionCandidates(scopeKey, now).length, 1);
  assert.ok((await service.reflect(scopeKey, { now: now + 3_600_000 })).ok);
  assert.equal(repo.reflectionCandidates(scopeKey, now).length, 0);
  repo.admin(scopeKey, 'settings', { settings: { contextTokens: 4096, memoryTokens: 1024, maxChars: 4000 } });
  const row = repo.saveDecision({ scopeKey, memberJid, messageIds: ['long'], now, text: '呆'.repeat(400),
    decision: { intention: '呆'.repeat(4000), importance: 5 } });
  repo.append(scopeKey, row.id, 'reviews', { now, text: '呆'.repeat(400) });
  repo.append(scopeKey, row.id, 'outcomes', { now, text: '呆'.repeat(400) });
  assert.ok((await service.reflect(scopeKey, { now: now + 7_200_000 })).ok);
  assert.equal(repo.reflectionCandidates(scopeKey, now).length, 0);
});

test('reset durante geração não permite reintroduzir a memória no retorno da LLM', async () => {
  const scopeKey = 'stale@g.us';
  const row = seed(scopeKey, 'b');
  const service = createPersonaReflectionService({ generateZen: async () => {
    repo.admin(scopeKey, 'resetGroup', { confirm:scopeKey });
    return JSON.stringify({ reviews: [], lessons: [{sources:[row.id], text:'Não restaurar'}] });
  } });
  assert.equal((await service.reflect(scopeKey, { now, manual:true })).reason, 'stale');
  assert.deepEqual(repo.getState(scopeKey).lessons, []);
});

test('reflexão automática exige padrão, não concorre com ação manual e respeita intervalo', async () => {
  const scopeKey = 'repeat@g.us';
  let finish;
  const service = createPersonaReflectionService({ generateZen: () => new Promise(resolve => { finish = resolve; }) });
  for (const intention of ['cumprimentar', 'consolar', 'incentivar']) {
    repo.saveDecision({ scopeKey, memberJid, messageIds: [intention], decision: { intention }, now });
  }
  assert.equal((await service.reflect(scopeKey, { now })).reason, 'no-evidence');
  seed(scopeKey, 'repeat1');
  seed(scopeKey, 'repeat2');
  const generation = service.reflect(scopeKey, { now });
  assert.equal((await service.reflect(scopeKey, { now, manual: true })).reason, 'busy');
  finish(JSON.stringify({ reviews: [], lessons: [] }));
  assert.equal((await generation).ok, true);
  assert.equal((await service.reflect(scopeKey, { now: now + 1000 })).reason, 'cooldown');
});
