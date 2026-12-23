import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createLidIdentityMigrationService } from '../runtime/lidIdentityMigration.js';
import { createIdentityMap, resolveContactIdentity } from '../fun/utils/identity.js';
import { confirmCachedLidPair, createIdentityCandidateTracker, resolveBaileysLidMappings, persistFunMessageIdentity } from '../fun/runtime.js';
import { createCarService } from '../fun/services/carService.js';

const pn = '5511999990001@s.whatsapp.net';
const otherPn = '5511999990002@s.whatsapp.net';
const oldLid = '281350775005409@lid';
const newLid = '174994885714120@lid';

function fixture(t) {
  const db = new Database(':memory:');
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  t.after(() => db.close());
  const service = createLidIdentityMigrationService({ getDatabase: () => db });
  const map = () => createIdentityMap({ confirmPair: pair => service.migratePair(pair) });
  return { db, service, map };
}

test('conflito tardio reverte referências, JSON e alias integralmente', t => {
  const { db, service } = fixture(t);
  db.exec('CREATE TABLE first (owner_jid TEXT, data_json TEXT); CREATE TABLE last (owner_jid TEXT)');
  db.prepare('INSERT INTO first VALUES (?,?)').run(pn, JSON.stringify([pn]));
  db.prepare('INSERT INTO last VALUES (?), (?)').run(pn, oldLid);
  const result = service.migratePair({ lid: oldLid, pn });
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'conflict');
  assert.equal(result.migratedRows, 0);
  assert.deepEqual(db.prepare('SELECT * FROM first').get(), { owner_jid: pn, data_json: JSON.stringify([pn]) });
  assert.deepEqual(service.loadAliases().aliases, []);
});

test('remapeamento exige confirmação, preserva dados separados e nunca remigra PN', t => {
  const { db, service, map } = fixture(t);
  db.exec('CREATE TABLE balances (owner_jid TEXT, coins INTEGER); CREATE TABLE permissions (owner_jid TEXT)');
  db.prepare('INSERT INTO balances VALUES (?,?)').run(pn, 100);
  assert.equal(service.migratePair({ lid: oldLid, pn }).ok, true);
  db.prepare('INSERT INTO balances VALUES (?,?), (?,?)').run(newLid, 5, pn, 900);
  db.prepare('INSERT INTO permissions VALUES (?)').run(oldLid);
  assert.equal(service.migratePair({ lid: newLid, pn }).ok, false);
  const pending = map();
  pending.restore(service.loadAliases());
  assert.equal(pending.resolve(pn), '');
  assert.equal(pending.resolve(oldLid), oldLid);
  assert.equal(pending.remember(newLid, pn), false);
  assert.equal(pending.remember(newLid, pn, { confirmedRemap: true }), true);
  assert.equal(pending.resolve(pn), newLid);
  assert.equal(pending.getPn(newLid), '');
  assert.equal(pending.resolve(oldLid), oldLid);
  assert.equal(service.migratePair({ lid: newLid, pn }).legacyAllowed, false);
  assert.deepEqual(db.prepare('SELECT * FROM balances ORDER BY coins').all(), [
    { owner_jid: newLid, coins: 5 }, { owner_jid: oldLid, coins: 100 }, { owner_jid: pn, coins: 900 }
  ]);
  assert.deepEqual(db.prepare('SELECT * FROM permissions').all(), [{ owner_jid: oldLid }]);
  const restarted = map();
  restarted.restore(service.loadAliases());
  assert.equal(restarted.resolve(pn), '');
  assert.equal(restarted.remember(newLid, pn, { confirmedRemap: true }), true);
  assert.equal(restarted.getPn(newLid), '');
  assert.equal(restarted.remember(oldLid, pn), false);
  assert.equal(restarted.resolve(pn), '');
  assert.equal(restarted.resolve(oldLid), oldLid);
});

test('mesmo vínculo validado mantém política incremental e domínios não são inferidos', t => {
  const { db, service, map } = fixture(t);
  db.exec('CREATE TABLE points (owner_jid TEXT)');
  assert.equal(service.migratePair({ lid: oldLid, pn }).ok, true);
  db.prepare('INSERT INTO points VALUES (?)').run(pn);
  const identities = map();
  identities.restore(service.loadAliases());
  assert.equal(identities.remember(oldLid, pn, { confirmedRemap: true }), true);
  assert.equal(identities.getPn(oldLid), pn);
  assert.equal(db.prepare('SELECT owner_jid FROM points').get().owner_jid, oldLid);
  assert.equal(identities.resolve('281350775005409'), '');
  assert.equal(identities.resolve('281350775005409@s.whatsapp.net'), '281350775005409@s.whatsapp.net');
  assert.equal(identities.remember('281350775005409@s.whatsapp.net', pn), false);
  assert.equal(resolveContactIdentity({ id: '123456789012345@s.whatsapp.net', name: 'Person' }, identities).jid,
    '123456789012345@s.whatsapp.net');
});

test('contatos e chaves conflitantes não publicam nem persistem nomes', t => {
  const { service, map } = fixture(t);
  const identities = map();
  assert.equal(identities.remember(oldLid, pn), true);
  assert.equal(identities.learnFromMessageKey({ participant: newLid, participantAlt: pn }), false);
  assert.equal(identities.resolve(pn), '');
  assert.equal(identities.getPn(oldLid), '');
  assert.deepEqual(resolveContactIdentity({ id: newLid, phoneNumber: pn, name: 'Wrong' }, identities),
    { jid: '', displayName: '' });
  assert.equal(service.loadAliases().aliases[0].lid_jid, oldLid);
  assert.equal(service.loadAliases().aliases[0].blocked, 1);
});

test('confirmação local bidirecional rejeita resposta obsoleta e não usa USync', async () => {
  const tracker = createIdentityCandidateTracker();
  const first = tracker.track(oldLid, pn);
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  const sock = { signalRepository: { lidMapping: {
    getPNForLID: async () => { await delayed; return pn; },
    getLIDForPN: async (_pn, options) => { assert.equal(options.useUSync, false); return oldLid; },
  } } };
  const confirmation = confirmCachedLidPair(sock, oldLid, pn, () => tracker.isCurrent(first));
  const second = tracker.track(newLid, pn);
  release();
  assert.equal(await confirmation, false);
  assert.equal(tracker.isCurrent(second), true);
  assert.equal(await confirmCachedLidPair({ signalRepository: { lidMapping: {
    getPNForLID: async () => pn, getLIDForPN: async () => newLid,
  } } }, oldLid, pn), false);
  assert.deepEqual(await resolveBaileysLidMappings(sock, ['281350775005409@s.whatsapp.net']), []);
});

test('inventário não consulta PN legado depois de remapeamento', t => {
  const { service, map } = fixture(t);
  const identities = map();
  identities.remember(oldLid, pn);
  assert.equal(identities.remember(newLid, pn), false);
  assert.equal(identities.remember(newLid, pn, { confirmedRemap: true }), true);
  const calls = [];
  const car = createCarService({ carRepository: {}, marketRepository: {
    listInventory: jid => { calls.push(jid); return jid === pn ? [{ itemId: 'carro' }] : []; }
  } });
  assert.equal(car.ownsCar({ scopeKey: '120363@g.us', userJid: newLid, identityMap: identities }), false);
  assert.deepEqual(calls, [newLid]);
  calls.length = 0;
  assert.equal(car.ownsCar({ scopeKey: '120363@g.us', userJid: pn, identityMap: identities }), false);
  assert.deepEqual(calls, [newLid]);
  assert.equal(service.loadAliases().aliases[0].remapped, 1);
});

test('histórico atribui nome ao LID explícito sem publicar vínculos', t => {
  const { service, map } = fixture(t);
  const identities = map();
  const saved = [];
  const result = persistFunMessageIdentity({
    key: { participant: pn, participantAlt: oldLid, remoteJid: '120363@g.us' },
    pushName: 'Pessoa',
  }, { identityMap: identities, source: 'fun-runtime-history-message',
    upsert: entry => { saved.push(entry); return true; } });
  assert.equal(result.jid, oldLid);
  assert.equal(saved[0].jid, oldLid);
  assert.deepEqual(service.loadAliases().aliases, []);
  assert.equal(identities.resolve(pn), pn);
});

test('vínculo já confirmado não repete a migração', () => {
  let calls = 0;
  const identities = createIdentityMap({ confirmPair: () => { calls++; return { ok: true, legacyAllowed: true }; } });
  assert.equal(identities.remember(oldLid, pn), true);
  assert.equal(identities.remember(oldLid, pn), true);
  assert.equal(calls, 1);
});
