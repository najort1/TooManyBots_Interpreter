import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import Database from 'better-sqlite3';
import { startFunDashboardServer } from '../fun/dashboard/server.js';
import { createFunPersonaDecisionRepository } from '../fun/db/funPersonaDecisionRepository.js';

const scope = '120000000001@g.us';
const other = '120000000002@g.us';
const memberJid = '9999@lid';
const headers = { cookie: 'fun_dash_key=admin-test', 'content-type': 'application/json' };

async function fixture(t, overrides = {}) {
  const db = new Database(':memory:');
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  const decisionRepo = createFunPersonaDecisionRepository({ getDatabase: () => db });
  const server = await startFunDashboardServer({
    funModule: { _services: {} },
    apiKey: 'admin-test', port: 0, host: '127.0.0.1', decisionRepo,
    getConfig: () => ({ groupWhitelistJids: [scope, other] }),
    reflectNow: async key => key === scope ? { ok: true, lessons: 2, reviews: 1 } : { ok: false, reason: 'busy' },
    ...overrides,
  });
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    db.close();
  });
  function request(op, data = {}, init = {}) {
    // Exercise the actual HTTP listener without depending on loopback socket permissions.
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ scope, op, ...data }))]), {
      url: '/api/fun/persona/memory', method: 'POST', headers, ...init,
    });
    return new Promise((resolve, reject) => {
      const responseHeaders = new Headers();
      const res = {
        setHeader(name, value) { responseHeaders.set(name, value); },
        writeHead(status) { this.status = status; },
        end(body) { resolve(new Response(body, { status: this.status, headers: responseHeaders })); },
      };
      server.listeners('request')[0](req, res).catch(reject);
    });
  }
  return { request, decisionRepo };
}

test('admin altera o esforço por operação e o servidor rejeita níveis inválidos', async t => {
  let config = { personaReasoningEffort: { direct: 'minimal' } };
  const { request } = await fixture(t, {
    getConfig: () => config, saveConfig: next => { config = next; },
  });
  const url = '/api/fun/llm/config';
  const change = { personaReasoningEffort: { reflection: 'medium' } };
  assert.equal((await request('', change, { url, headers: {} })).status, 401);
  assert.equal((await request('', { personaReasoningEffort: { direct: 'invalid' } }, { url })).status, 400);
  const saved = await request('', change, { url });
  assert.equal(saved.status, 200);
  const expected = { direct: 'minimal', opportunity: 'low', followup: 'medium', reflection: 'medium' };
  assert.deepEqual((await saved.json()).personaReasoningEffort, expected);
  const refreshed = await request('', {}, { url, method: 'GET' });
  assert.deepEqual((await refreshed.json()).personaReasoningEffort, expected);
});

test('persona admin recusa consultas privadas, ações e exportações sem admin ou fora do grupo autorizado', async t => {
  const { request } = await fixture(t);
  for (const op of ['list', 'export', 'global', 'reflect', 'resetGroup']) {
    const denied = await request(op, { confirm: scope }, { headers: {} });
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get('cache-control'), /no-store/);
    assert.equal((await request(op, { scope: 'desconhecido@g.us' })).status, 403);
  }
  assert.equal((await request('list', {}, { method: 'GET', body: undefined })).status, 405);
  assert.equal((await request('resetGroup', { confirm: scope }, { headers: { ...headers, 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await request('global', { enabled: false }, { headers: { ...headers, origin: 'https://external.invalid' } })).status, 403);
  assert.equal((await request('correct', { text: 'a'.repeat(17_000) })).status, 413);
  assert.equal((await request('unknown')).status, 400);
  assert.equal((await request('settings', { settings: { contextTokens: 99999 } })).status, 400);
  assert.equal((await request('reflect', { scope: other })).status, 409);
  assert.deepEqual(await (await request('reflect')).json(), { lessons: 2, reviews: 1 });
});

test('persona admin não autoriza leitura local sem chave configurada', async t => {
  const { request } = await fixture(t, { apiKey: '' });
  assert.equal((await request('list')).status, 401);
});

test('persona admin invalida aprendizado e restaura a autobiografia sem perder versões', async t => {
  const { request, decisionRepo } = await fixture(t);
  decisionRepo.updateState(scope, state => {
    state.lessons.push({ id: 'l1', text: 'preferência', now: 1 });
    state.profiles.push({ id: 'v1', text: 'inicial', now: 1 }, { id: 'v2', text: 'atual', now: 2 });
  });
  assert.equal((await request('restore', { id: 'v1', scope: other })).status, 404);
  const restored = await (await request('restore', { id: 'v1' })).json();
  assert.deepEqual(restored.state.profiles.map(row => row.text), ['inicial', 'atual', 'inicial']);
  const invalidated = await (await request('invalidate', { id: 'l1' })).json();
  assert.equal(invalidated.state.lessons[0].invalidated, true);
});

test('persona admin aplica correção aditiva, controles, escopo, exportação e confirmações no SQLite', async t => {
  const { request, decisionRepo } = await fixture(t);
  const save = scopeKey => decisionRepo.saveDecision({
    scopeKey, memberJid, messageIds: ['m'], decision: { intention: 'perguntar' }, text: 'Tudo bem?',
  });
  const { id } = save(scope);
  save(other);
  assert.equal((await request('delete', { id, scope: other })).status, 404);
  const corrected = await (await request('correct', { id, text: 'revisado' })).json();
  assert.equal(corrected.decisions[0].reviews[0].text, 'revisado');
  assert.equal(corrected.decisions[0].decision.intention, 'perguntar');
  const exported = await (await request('export')).json();
  assert.deepEqual(exported.decisions, corrected.decisions);
  assert.equal(exported.audit[0].op, 'correct');
  await request('settings', { settings: { enabled: false } });
  assert.equal(decisionRepo.getSettings(scope).enabled, false);
  assert.equal(decisionRepo.getSettings(other).enabled, true);
  await request('global', { enabled: false });
  assert.equal(decisionRepo.getSettings(other).enabled, false);
  await request('global', { enabled: true });
  assert.equal(decisionRepo.getSettings(scope).enabled, false);
  assert.equal((await request('resetGroup', { confirm: other })).status, 400);
  assert.equal((await request('resetMember', { memberJid })).status, 400);
  assert.equal(decisionRepo.list(scope).length, 1);
  assert.equal((await request('resetMember', { memberJid, confirm: memberJid })).status, 200);
  assert.equal(decisionRepo.list(scope).length, 0);
  assert.equal(decisionRepo.list(other).length, 1);
  assert.equal((await request('resetGroup', { scope: other, confirm: other })).status, 200);
  assert.equal(decisionRepo.list(other).length, 0);
});
