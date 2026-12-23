import test from 'node:test';
import assert from 'node:assert/strict';
import { createStickerSoundCapture } from '../fun/services/stickerSoundCapture.js';
import { resolveCommandQueueRouting } from '../fun/commandQueueRouting.js';

const chat = '123@g.us';
const actor = '111111111@lid';
const target = { owner: actor, packId: 17, name: 'Meu som' };
const key = { participant: actor, remoteJid: chat, id: 'item' };
const audio = { directPath: '/audio' };
const original = { stickerMessage: { audioMessage: audio } };
const raw = { key, message: { ephemeralMessage: { message: { audioStickerMessage: { message: original } } } } };

test('add usa a próxima figurinha original do autor uma vez, sem consumir citações nem visualizações únicas', () => {
  const capture = createStickerSoundCapture();
  capture.arm(chat, actor, target);
  const take = message => capture.consume(chat, actor, message, '!');
  assert.equal(take({ ...raw, key: { ...key, fromMe: true } }), null);
  assert.equal(take({ key, message: { extendedTextMessage: { contextInfo: { quotedMessage: original } } } }), null);
  assert.equal(take({ key, message: { viewOnceMessageV2: { message: original } } }), null);
  assert.equal(take({ key, message: { stickerMessage: { audioMessage: { viewOnce: true } } } }), null);
  assert.equal(capture.consume(chat, '222222222@lid', raw, '!'), null);
  assert.equal(capture.consume('outro@g.us', actor, raw, '!'), null);
  assert.equal(createStickerSoundCapture().consume(chat, actor, raw, '!'), null);
  assert.deepEqual(take(raw), {
    command: '!figpack add Meu som',
    challengeId: { type: 'sticker-pack-add', owner: actor, packId: 17,
      sticker: original.stickerMessage, audio, original: true },
  });
  assert.equal(take(raw), null);
});

test('add sem destino captura para escolha posterior e rejeita destinos incompletos', () => {
  const capture = createStickerSoundCapture();
  assert.equal(capture.arm(chat, actor, { owner: actor, packId: 17 }), false);
  assert.equal(capture.arm(chat, actor, { owner: actor, name: 'Meu som' }), false);
  assert.equal(capture.arm(chat, actor, { owner: actor }), true);
  const { command, challengeId } = capture.consume(chat, actor, raw, '!');
  assert.equal(command, '!figpack add');
  assert.equal(challengeId.owner, actor);
  assert.equal(challengeId.packId, undefined);
  assert.equal(challengeId.audio, audio);
  assert.equal(challengeId.original, true);
});

test('add direto e por menu sinalizam envelope sonoro sem faixa, sem alterar a figurinha', () => {
  const capture = createStickerSoundCapture();
  const stickerMessage = Object.freeze({ directPath: '/image' });
  const message = { audioStickerMessage: { message: { stickerMessage } } };
  for (const destination of [target, { owner: actor }]) {
    for (const content of [message, { ephemeralMessage: { message } }]) {
      capture.arm(chat, actor, destination);
      const { challengeId } = capture.consume(chat, actor, { key, message: content }, '/');
      assert.equal(challengeId.audioExpected, true);
      assert.equal(challengeId.audio, undefined);
      assert.equal(challengeId.sticker, stickerMessage);
    }
  }
});

test('add expira em dois minutos, permite cancelar e aceita originais sem áudio', () => {
  let time = 0;
  const capture = createStickerSoundCapture({ now: () => time, limit: 1 });
  const arm = () => capture.arm(chat, actor, target);
  arm();
  time += 120000;
  assert.equal(capture.consume(chat, actor, raw, '/'), null);
  arm();
  assert.equal(capture.cancel(chat, actor), true);
  assert.equal(capture.cancel(chat, actor), false);
  arm();
  capture.arm(chat, '222222222@lid', target);
  assert.equal(capture.consume(chat, actor, raw, '/'), null);
  arm();
  const { challengeId } = capture.consume(chat, actor, { key, message: { stickerMessage: {} } }, '/');
  assert.equal(challengeId.original, true);
  assert.equal(challengeId.audio, undefined);
  assert.equal(challengeId.audioExpected, undefined);
});

test('figurinhas mudas e sonoras aguardam o comando e o botão de captura na mesma fila pesada', () => {
  const route = params => resolveCommandQueueRouting({ chatJid: chat, actorJid: actor, commandPrefix: '/', ...params });
  const originalRoute = route({ rawMessage: raw });
  assert.equal(originalRoute.requiresHeavyWork, true);
  assert.deepEqual(originalRoute, route({ commandText: '/figpack add Meu som' }));
  assert.deepEqual(originalRoute, route({ commandText: '/figpack add' }));
  assert.deepEqual(originalRoute, route({ rawMessage: { key, message: { stickerMessage: {} } } }));
  const button = { templateButtonReplyMessage: { selectedId: 'fun:media:tap', selectedDisplayText: 'Adicionar' } };
  assert.deepEqual(originalRoute, route({ rawMessage: { key, message: button } }));
});
