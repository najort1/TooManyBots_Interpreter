import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { proto } from 'baileys';
import { relayAudioSticker } from '../utils/audioSticker.js';
import { getStickerAudio, rememberIncomingStickerAudio, rememberStickerAudio } from '../utils/stickerAudioCache.js';

const chat = '123456@g.us';
const image = { mediaKey: Buffer.alloc(32, 1), fileSha256: Buffer.alloc(32, 2) };
const audio = {
  mediaKey: Buffer.alloc(32, 3), directPath: '/test', seconds: 5, waveform: Buffer.alloc(64, 9),
};
const stickerMessage = { ...image, audioMessage: { ...audio, contextInfo: { stanzaId: 'private' }, media: Buffer.alloc(32) } };

test('a referência do áudio exige o mesmo chat, ID e imagem e não inclui contexto nem mídia', () => {
  rememberIncomingStickerAudio(chat, 'sound', { audioStickerMessage: { message: { stickerMessage } } });
  const found = getStickerAudio(chat, 'sound', image);
  assert.deepEqual(found, audio);
  found.mediaKey.fill(0);
  assert.deepEqual(getStickerAudio(chat, 'sound', { fileSha256: image.fileSha256 }), audio);
  assert.deepEqual(getStickerAudio(chat, 'sound', { mediaKey: image.mediaKey }), audio);
  assert.equal(getStickerAudio('other@g.us', 'sound', image), null);
  assert.equal(getStickerAudio(chat, 'other', image), null);
  assert.equal(getStickerAudio(chat, 'sound', {}), null);
  assert.equal(getStickerAudio(chat, 'sound', { ...image, mediaKey: Buffer.alloc(32, 7) }), null);
  rememberIncomingStickerAudio(chat, 'single', { viewOnceMessage: { message: { stickerMessage } } });
  assert.equal(getStickerAudio(chat, 'single', image), null);
});

test('relay usa o ID confirmado pelo socket e os metadados efetivamente enviados', async () => {
  const stickerBuffer = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'red' } }).webp().toBuffer();
  let sticker;
  const sock = {
    async waUploadToServer() { return { mediaUrl: 'https://example.test/sticker', directPath: '/sticker' }; },
    async relayMessage(jid, message) {
      const wire = proto.Message.decode(proto.Message.encode(message).finish());
      sticker = wire.audioStickerMessage.message.stickerMessage;
      assert.equal(getStickerAudio(jid, 'sent', sticker), null);
      return 'sent';
    },
  };
  await relayAudioSticker({ sock, jid: chat, stickerBuffer, audio: { message: audio } });
  assert.deepEqual(getStickerAudio(chat, 'sent', { fileSha256: sticker.fileSha256 }), audio);
});

test('limite de entradas e expiração impedem referências permanentes', t => {
  for (let i = 0; i <= 512; i++) rememberStickerAudio(chat, String(i), stickerMessage);
  assert.equal(getStickerAudio(chat, '0', image), null);
  assert.deepEqual(getStickerAudio(chat, '512', image), audio);
  const future = Date.now() + 60 * 60_000;
  t.mock.method(Date, 'now', () => future);
  assert.equal(getStickerAudio(chat, '512', image), null);
});
