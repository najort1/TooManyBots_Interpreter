import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createFunPersonaDecisionRepository } from '../fun/db/funPersonaDecisionRepository.js';

const a = 'a@g.us';
const b = 'b@g.us';
const day = 86_400_000;
function fixture(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  const open = () => createFunPersonaDecisionRepository({ getDatabase: () => db });
  const repo = open();
  const put = (message, decision = {}, other = {}) => repo.saveDecision({
    scopeKey: a, memberJid: 'ana', messageIds: [message], text: 'oi',
    decision: { intention: 'cumprimentar', ...decision }, ...other,
  });
  return { repo, db, open, put };
}

test('decisões persistem por interação e escopo, com limite de texto e sem metadados arbitrários', t => {
  const { repo, open, put } = fixture(t);
  const row = put('a', { intention: 'a'.repeat(799), context: 'abc', reasoning_content: 'ruído' }, { messageIds: ['a', 'b'] });
  assert.equal(row.decision.context, 'a');
  assert.ok(!Object.hasOwn(row.decision, 'reasoning_content'));
  assert.equal(put('b').id, row.id);
  assert.notEqual(put('a', {}, { scopeKey: b }).id, row.id);
  assert.equal(open().byMessages(a, ['a', 'b']).length, 1);
  assert.equal(repo.get(b, row.id), null);
  assert.throws(() => repo.admin(b, 'delete', { id: row.id }), /not-found/);
  assert.throws(() => repo.admin('*', 'list'), /invalid-scope/);
  assert.throws(() => repo.admin(a, 'settings', { settings: { enabled: 'false' } }), /invalid-settings/);
  assert.deepEqual(repo.admin(a, 'list').audit, []);
  assert.equal(repo.byMessage(a, 'b').id, row.id);
  assert.throws(() => repo.atomic(() => { put('rollback'); throw new Error('rollback'); }), /rollback/);
  assert.equal(repo.byMessage(a, 'rollback'), null);
});

test('retenção exclui os vínculos e respeita alteração de configuração sem reviver dados vencidos', t => {
  const { repo, put, db } = fixture(t);
  const now = Date.now();
  for (let importance = 1; importance <= 5; importance++) put(String(importance), { importance }, { now });
  for (const [days, count] of [[1, 4], [7, 3], [30, 2], [180, 1], [9999, 1]]) {
    assert.equal(repo.list(a, { now: now + day * days }).length, count);
  }
  put('old', { importance: 1 }, { now: now - 2 * day });
  repo.admin(a, 'settings', { settings: { retentionDays: [5, 7, 30, 180, 0] } });
  assert.equal(repo.byMessage(a, 'old'), null);
  db.pragma('foreign_keys = OFF');
  assert.equal(repo.prune(now + 4 * day), 0);
  assert.equal(repo.prune(now + 5 * day), 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM analytics.fun_decision_messages').get().n, 4);
});

test('configuração global preserva opções locais e intenção só é cumprida pelo destinatário após vencimento', t => {
  const { repo, put } = fixture(t);
  repo.admin(a, 'settings', { settings: { enabled: false } });
  repo.admin(b, 'global', { enabled: false });
  assert.equal(put('a', {}, { scopeKey: b }), null);
  repo.admin(b, 'global', { enabled: true });
  assert.equal(put('a'), null);
  repo.admin(a, 'settings', { settings: { enabled: true } });
  const now = Date.now();
  put('a', { pending: 'retomar', dueAt: now + 1000 }, { now });
  put('a', { pending: 'retomar' }, { now });
  assert.equal(repo.getState(a).intentions.length, 1);
  const completed = { fulfilledIntentionId: repo.getState(a).intentions[0].id };
  put('b', completed, { now });
  put('c', completed, { memberJid: 'bia', now: now + 1500 });
  assert.ok(!repo.getState(a).intentions[0].done);
  put('d', completed, { now: now + 2000 });
  assert.equal(repo.getState(a).intentions[0].done, true);
});

test('revisão preserva original, reset remove dados derivados e não altera outros grupos', t => {
  const { put, repo } = fixture(t);
  const { id } = put('a', { pending: 'retomar' });
  const other = put('b', {}, { memberJid: 'bia' });
  put('a', {}, { scopeKey: b });
  repo.append(a, other.id, 'outcomes', { text: 'sim', memberJid: 'ana' });
  repo.admin(a, 'correct', { id, text: 'correção' });
  assert.equal(repo.get(a, id).decision.intention, 'cumprimentar');
  assert.equal(repo.get(a, id).reviews[0].text, 'correção');
  repo.updateState(a, state => {
    state.profiles.push({ id: 'p', text: 'eu', memberJids: ['ana'] });
    state.lessons.push({ id: 'l', text: 'aprendizado', sources: [id] });
  });
  assert.ok(repo.admin(a, 'invalidate', { id: 'l' }).state.lessons[0].invalidated);
  assert.equal(repo.admin(a, 'restore', { id: 'p' }).state.profiles.at(-1).restoredFrom, 'p');
  const result = repo.admin(a, 'resetMember', { memberJid: 'ana' });
  assert.deepEqual(result.state.profiles, []);
  assert.deepEqual(result.state.lessons, []);
  assert.deepEqual(result.state.intentions, []);
  assert.equal(result.decisions.length, 1);
  assert.deepEqual(result.decisions[0].outcomes, []);
  assert.throws(() => repo.admin(a, 'resetGroup', { confirm: b }), /invalid-confirmation/);
  assert.equal(repo.admin(a, 'resetGroup', { confirm: a }).decisions.length, 0);
  assert.equal(repo.list(b).length, 1);
});

test('busca lexical ultrapassa a janela recente, acompanha revisões e respeita exclusões', t => {
  const { repo, put } = fixture(t);
  const now = Date.now();
  const { id } = put('old', { context: 'férias na praia', importance: 5 }, { now: now - 240 * day });
  for (let i = 0; i < 125; ++i) put(String(i));
  assert.ok(!repo.list(a).some(row => row.id === id));
  assert.equal(repo.search(a, { terms: ['ferias'] })[0].id, id);
  assert.deepEqual(repo.search(b, { terms: ['praia'] }), []);
  repo.admin(a, 'correct', { id, text: 'estava no escritório' });
  assert.equal(repo.search(a, { terms: ['escritorio'] })[0].id, id);
  repo.admin(a, 'delete', { id });
  assert.deepEqual(repo.search(a, { terms: ['praia'] }), []);
  assert.equal(repo.byMessage(a, 'old'), null);
});

test('métricas sobrevivem às atualizações e são removidas com o grupo', t => {
  const { repo } = fixture(t);
  repo.recordUsage(a, { inputTokens: 15, outputTokens: 35 });
  repo.recordUsage(a, { inputTokens: 25, outputTokens: 10, estimated: false });
  repo.updateState(a, state => { state.meta.bootstrapped = true; });
  assert.deepEqual(repo.getState(a).metrics, { inputTokens: 40, outputTokens: 45, calls: 2, estimatedCalls: 1 });
  assert.equal(repo.admin(a, 'resetGroup', { confirm: a }).state.metrics.calls, 0);
  assert.equal(repo.getState(a).metrics.calls, 0);
});

test('um envio iniciado antes do reset não repõe a memória apagada', t => {
  const { repo, put } = fixture(t);
  const before = Date.now() - 1000;
  repo.admin(a, 'resetMember', { memberJid: 'ana' });
  assert.equal(put('pending', { pending: 'assunto anterior' }, { now: before }), null);
  assert.equal(repo.getState(a).intentions.length, 0);
  assert.ok(put('other', {}, { now: before, memberJid: 'bia' }));
  assert.ok(put('other-group', {}, { now: before, scopeKey: b }));
  repo.admin(a, 'resetGroup', { confirm: a });
  assert.equal(put('other', {}, { now: before, memberJid: 'bia' }), null);
  assert.ok(put('new', {}, { now: Date.now() + 1 }));
});

test('migração de decisões já existentes preserva os dados e reconhece feedback recente', t => {
  const { db, open } = fixture(t);
  db.exec(`CREATE TABLE analytics.fun_decisions (
    scope TEXT NOT NULL, id TEXT NOT NULL, member TEXT NOT NULL, created INTEGER NOT NULL,
    importance INTEGER NOT NULL, expires INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(scope, id)
  )`);
  const row = { scopeKey: a, id: 'old', memberJid: 'ana', now: 123, reviews: [], outcomes: [{ now: 456, text: 'não' }] };
  db.prepare('INSERT INTO analytics.fun_decisions VALUES(?,?,?,?,?,?,?)')
    .run(a, row.id, row.memberJid, row.now, 5, Number.MAX_SAFE_INTEGER, JSON.stringify(row));
  const migrated = open();
  assert.deepEqual(migrated.reflectionCandidates(a, Date.now()), [row]);
  migrated.acknowledgeReflection(a, [row]);
  assert.deepEqual(open().reflectionCandidates(a, Date.now()), []);
  assert.deepEqual(open().get(a, row.id), row);
});
