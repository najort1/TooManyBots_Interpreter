import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { downloadContentFromMessage, proto } from 'baileys';
import { unzipSync } from 'fflate';
import sharp from 'sharp';
import { sendSocialAlbumMenu } from '../engine/sender.js';

const jid = '123456789@g.us';
const webp = background => sharp({ create: { width: 64, height: 64, channels: 3, background } }).webp().toBuffer();
const audio = { data: Buffer.from('OggS-test'), mimetype: 'audio/ogg; codecs=opus', waveform: Buffer.from([10, 20]) };

test('pacote misto envia ZIP com faixa nativa, capa, miniatura e citação', async t => {
  const files = new Map();
  const paths = [];
  let message, relay;
  const sock = {
    async waUploadToServer(path, { mediaType }) {
      paths.push(path);
      files.set(mediaType, await readFile(path));
      return { directPath: '/' + mediaType };
    },
    async relayMessage(target, content, opts) {
      assert.equal(target, jid);
      message = proto.Message.decode(proto.Message.encode(content).finish());
      relay = opts;
    },
  };
  const cover = await webp('red');
  const second = await webp('green');
  const pack = { name: 'Memes', publisher: 'chupebot', cover, stickers: [{ data: cover }, { data: second, audio }] };
  const quoted = { key: { remoteJid: jid, participant: '123456789@lid', id: 'original' }, message: { conversation: '/figpack enviar Memes' } };
  const sent = await sendSocialAlbumMenu(sock, jid, { stickerPack: pack }, { skipGuard: true, quoted });
  assert.equal(relay.additionalAttributes.type, 'media');
  assert.equal(relay.messageId, sent.key.id);
  assert.equal(files.size, 2);
  for (const path of paths) await assert.rejects(stat(path), { code: 'ENOENT' });
  const content = message.audioStickerPackMessage.message.stickerPackMessage;
  assert.equal(content.contextInfo.stanzaId, 'original');
  assert.equal(content.publisher, 'chupebot');
  assert.equal(content.thumbnailDirectPath, '/thumbnail-sticker-pack');
  t.mock.method(globalThis, 'fetch', async () => new Response(files.get('sticker-pack')));
  const stream = await downloadContentFromMessage(content, 'sticker-pack');
  const parts = [];
  for await (const part of stream) parts.push(part);
  const bytes = Buffer.concat(parts);
  assert.equal(bytes.length, Number(content.stickerPackSize));
  const archive = unzipSync(bytes);
  assert.equal((await sharp(archive[content.trayIconFileName]).metadata()).width, 252);
  const [silent, sound] = content.stickers;
  assert.equal(silent.audio, null);
  assert.deepEqual(Buffer.from(archive[silent.fileName]), cover);
  assert.deepEqual(Buffer.from(archive[sound.fileName]), second);
  assert.deepEqual(Buffer.from(archive[sound.audio.fileName]), audio.data);
  assert.deepEqual(sound.audio.fileSha256, createHash('sha256').update(audio.data).digest());
  assert.equal(sound.audio.mimetype, audio.mimetype);
  assert.deepEqual(sound.audio.waveform, audio.waveform);
});

test('falha de upload limpa o temporário sem enviar um pacote mudo', async () => {
  const cover = await webp('red');
  const pack = { name: 'Memes', publisher: 'chupebot', cover, stickers: [{ data: cover, audio }] };
  let uploaded;
  const sock = { async waUploadToServer(path) { uploaded = path; throw new Error('offline'); } };
  await assert.rejects(sendSocialAlbumMenu(sock, jid, { stickerPack: pack }, { skipGuard: true }), /offline/);
  await assert.rejects(stat(uploaded), { code: 'ENOENT' });
});
