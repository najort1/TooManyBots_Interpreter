import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, hkdfSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { proto } from 'baileys';
import sharp from 'sharp';

import { sendAudioStickerMessage } from '../engine/sender.js';

test('figurinha com áudio novo autentica os blocos da mídia cifrada enviada pelo Baileys', async () => {
  const size = 512;
  const channels = 3;
  const frameLength = size * size * channels;
  const pixels = Buffer.concat([
    Buffer.alloc(frameLength).fill(Buffer.from([210, 35, 35])),
    Buffer.alloc(frameLength).fill(Buffer.from([35, 35, 210])),
  ]);
  const sticker = await sharp(pixels, { raw: { width: size, height: size * 2, channels, pageHeight: size } })
    .webp({ delay: [500, 500], loop: 0 })
    .toBuffer();

  // O remetente cifra os bytes já convertidos. O padrão exercita duas fronteiras
  // de 64 KiB e um bloco final parcial sem depender de um codificador Opus.
  const track = Buffer.alloc(128 * 1024 + 321).fill(Buffer.from([3, 231, 71]));
  const uploaded = new Map();
  const relays = [];
  const sock = {
    async waUploadToServer(file, { mediaType }) {
      uploaded.set(mediaType, await readFile(file));
      return { mediaUrl: `https://example.test/${mediaType}`, directPath: `/test/${mediaType}` };
    },
    async relayMessage(jid, message) {
      const wire = proto.Message.encode(message).finish();
      relays.push({ jid, decoded: proto.Message.decode(wire) });
    },
  };
  const jid = '120363000000000@g.us';

  const result = await sendAudioStickerMessage(sock, jid, {
    stickerBuffer: sticker,
    audio: { buffer: track, mimetype: 'audio/ogg; codecs=opus', seconds: 1, ptt: false },
  }, { skipGuard: true });

  assert.equal(result.ok, true);
  assert.equal(result.audioUploaded, true);
  assert.deepEqual([...uploaded.keys()].sort(), ['audio', 'sticker']);
  assert.equal(relays.length, 1);
  assert.equal(relays[0].jid, jid);
  const message = relays[0].decoded;
  const embeddedSticker = message.audioStickerMessage?.message?.stickerMessage;
  const embeddedAudio = embeddedSticker?.audioMessage;
  assert.ok(embeddedAudio, 'o áudio deve estar dentro da figurinha no protobuf');
  assert.ok(!message.stickerMessage, 'o protobuf não deve repetir a figurinha fora do envelope com áudio');
  assert.equal(embeddedAudio.mimetype, 'audio/ogg; codecs=opus');
  assert.equal(Boolean(embeddedAudio.ptt), false);
  assert.equal(Number(embeddedAudio.seconds), 1);

  const encryptedUpload = uploaded.get('audio');
  assert.deepEqual(Buffer.from(embeddedAudio.fileEncSha256), createHash('sha256').update(encryptedUpload).digest());
  assert.deepEqual(Buffer.from(embeddedAudio.fileSha256), createHash('sha256').update(track).digest());

  const keys = Buffer.from(hkdfSync('sha256', embeddedAudio.mediaKey, Buffer.alloc(0), 'WhatsApp Audio Keys', 112));
  const iv = keys.subarray(0, 16);
  const macKey = keys.subarray(48, 80);
  const mac = (bytes) => createHmac('sha256', macKey).update(bytes).digest().subarray(0, 10);
  const ciphertext = encryptedUpload.subarray(0, -10);
  const authenticated = Buffer.concat([iv, ciphertext]);
  assert.deepEqual(encryptedUpload.subarray(-10), mac(authenticated));

  // Oráculo independente da cifragem: lê o upload real e autentica janelas
  // de 64 KiB + 16 bytes sobre IV || ciphertext, sem o MAC do arquivo inteiro.
  const blockSize = 64 * 1024;
  const expectedSidecar = Buffer.concat([0, blockSize, 2 * blockSize]
    .map((start) => mac(authenticated.subarray(start, start + blockSize + iv.length))));
  assert.deepEqual(Buffer.from(embeddedAudio.streamingSidecar ?? []), expectedSidecar);
  assert.equal(embeddedSticker.isAnimated, true);
  assert.equal(embeddedSticker.width, size);
  assert.equal(embeddedSticker.height, size);
});
