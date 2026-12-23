import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { ensureFunSchema, buildFunSchemaSql } from '../fun/schema.js';
import {
  createStickerPackRepository, packRevision, MAX_AUDIO_BYTES, MAX_STICKERS, MAX_WAVEFORM_BYTES,
} from '../fun/db/funStickerPackRepository.js';

const owner = '1234567890@lid';
const other = '9876543210@lid';
const data = Buffer.from('webp');
const audio = { data: Buffer.from('opus'), mimetype: 'audio/ogg; codecs=opus', waveform: Buffer.from([1, 2]) };

function setup(t) {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  return db;
}

test('schema legado preserva item mudo e grava áudio após migração idempotente', t => {
  const db = setup(t);
  db.exec(`CREATE TABLE analytics.fun_pack_stickers (
    id INTEGER PRIMARY KEY, pack_id INTEGER NOT NULL, digest TEXT NOT NULL,
    data BLOB NOT NULL, UNIQUE(pack_id, digest)
  )`);
  db.prepare('INSERT INTO analytics.fun_pack_stickers VALUES(1,1,?,?)')
    .run(createHash('sha256').update(data).digest('hex'), data);
  ensureFunSchema(db);
  const repo = createStickerPackRepository(owner, db);
  repo.create('A');
  assert.deepEqual(repo.read(1), [{ data }]);
  const token = repo.requestDelete(1, 'chat');
  const previous = packRevision(repo.find('A'));
  assert.equal(repo.add('A', 1, data, audio), 'upgraded');
  assert.equal(repo.read(1, previous), null);
  assert.equal(repo.confirmDelete(token, 'chat'), null);
  const revision = packRevision(repo.find('A'));
  ensureFunSchema(db);
  assert.deepEqual(createStickerPackRepository(owner, db).read(1, revision), [{ data, audio }]);
  assert.deepEqual(createStickerPackRepository(other, db).read(1), []);
});

test('posições sonoras e leitura avulsa seguem a ordem atual e respeitam o dono', t => {
  const db = setup(t);
  db.exec(buildFunSchemaSql());
  const repo = createStickerPackRepository(owner, db);
  const outsider = createStickerPackRepository(other, db);
  repo.create('A');
  repo.create('B');
  outsider.create('A');
  const { id } = repo.find('A');
  repo.add('A', id, Buffer.of(1));
  repo.add('A', id, data, audio);
  repo.add('A', id, Buffer.of(3));
  repo.add('A', id, Buffer.of(4), audio);
  assert.deepEqual(repo.list().map(p => p.soundPositions), [[2, 4], []]);
  assert.deepEqual(outsider.find('A').soundPositions, []);
  assert.deepEqual(repo.readOne(id, 1), { data: Buffer.of(1) });
  assert.deepEqual(repo.readOne(id, 2), { data, audio });
  assert.equal(repo.hasSound(id, data), true);
  assert.equal(repo.hasSound(id, Buffer.of(1)), false);
  assert.equal(outsider.hasSound(id, data), false);
  assert.equal(outsider.readOne(id, 2), null);
  for (const invalid of [0, -1, '2', 2.5, 5, 61, NaN]) assert.equal(repo.readOne(id, invalid), null);
  repo.remove('A', 1);
  assert.deepEqual(repo.find('A').soundPositions, [1, 3]);
  assert.deepEqual(repo.readOne(id, 1), { data, audio });
});

test('promoção no limite preserva posição e não sobrescreve áudio existente', t => {
  const db = setup(t);
  db.exec(buildFunSchemaSql());
  const repo = createStickerPackRepository(owner, db);
  repo.create('A');
  const { id } = repo.find('A');
  const mp4 = { data: Buffer.from('aac'), mimetype: 'audio/mp4' };
  for (const bad of [
    { ...audio, data: Buffer.alloc(MAX_AUDIO_BYTES + 1) }, { ...audio, waveform: Buffer.alloc(MAX_WAVEFORM_BYTES + 1) },
    { ...audio, data: Buffer.alloc(0) }, { ...audio, mimetype: 'text/plain' },
  ]) assert.equal(repo.add('A', id, data, bad), 'invalid');
  assert.equal(repo.add('A', id, data, mp4), 'added');
  for (let n = 1; n < MAX_STICKERS; n++) assert.equal(repo.add('A', id, Buffer.of(n)), 'added');
  assert.equal(repo.add('A', id, Buffer.of(0), audio), 'full');
  assert.equal(repo.add('A', id, Buffer.of(1), audio), 'upgraded');
  assert.equal(repo.add('A', id, Buffer.of(1), audio), 'duplicate');
  assert.equal(repo.add('A', id, Buffer.of(1)), 'duplicate');
  assert.equal(repo.add('A', id, Buffer.of(1), mp4), 'audio-conflict');
  assert.deepEqual(repo.read(id).slice(0, 2), [{ data, audio: mp4 }, { data: Buffer.of(1), audio }]);
  assert.equal(repo.remove('A', 2), true);
  assert.deepEqual(repo.read(id)[1], { data: Buffer.of(2) });
  repo.confirmDelete(repo.requestDelete(id, 'chat'), 'chat');
  assert.equal(db.prepare('SELECT count(*) AS n FROM analytics.fun_pack_stickers').get().n, 0);
});
