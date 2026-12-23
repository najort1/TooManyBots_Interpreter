import test from 'node:test';
import assert from 'node:assert/strict';
import { fitCostCurve, inspectAnimatedWebp, predictBytes, readFrameSizes, updateCalibration } from '../fun/utils/stickerCost.js';

function chunk(tag, payload) {
  const header = Buffer.alloc(8);
  header.write(tag);
  header.writeUInt32LE(payload.length, 4);
  return Buffer.concat([header, payload, Buffer.alloc(payload.length & 1)]);
}

function webp(chunks) {
  const content = Buffer.concat([Buffer.from('WEBP'), ...chunks]);
  const header = Buffer.alloc(8);
  header.write('RIFF');
  header.writeUInt32LE(content.length, 4);
  return Buffer.concat([header, content]);
}

const EXTENDED_ANIMATION = chunk('VP8X', Buffer.from([2, 0, 0, 0, 31, 0, 0, 31, 0, 0]));
const ANIMATION = chunk('ANIM', Buffer.alloc(6));

function frame(duration, imageBytes) {
  const header = Buffer.alloc(16);
  header.writeUIntLE(duration, 12, 3);
  return chunk('ANMF', Buffer.concat([header, chunk('VP8L', Buffer.alloc(imageBytes, 0x2f))]));
}

test('custo de cada quadro inclui o cabeçalho ANMF e padding do payload', () => {
  const first = frame(143, 37);
  const second = frame(144, 40);
  const buffer = webp([EXTENDED_ANIMATION, ANIMATION, first, second, chunk('TEST', Buffer.from([1]))]);

  assert.deepEqual(readFrameSizes(buffer), [70, 72]);
  assert.deepEqual(inspectAnimatedWebp(buffer), {
    frameSizes: [first.length, second.length], frameOffsets: [44, 114], intervalsMs: [143, 144], durationSeconds: 0.287,
  });
});

test('o parser de custo rejeita WebP estático e estruturas RIFF ou ANMF inválidas', () => {
  const valid = webp([EXTENDED_ANIMATION, ANIMATION, frame(50, 3)]);
  const wrongPadding = Buffer.from(valid);
  wrongPadding[wrongPadding.length - 1] = 1;
  const wrongFrameChunkLength = Buffer.from(valid);
  wrongFrameChunkLength.writeUInt32LE(999_999, wrongFrameChunkLength.indexOf('VP8L') + 4);

  for (const invalid of [
    null,
    new Uint8Array(valid),
    valid.subarray(0, -1),
    Buffer.concat([valid, Buffer.of(0)]),
    wrongPadding,
    wrongFrameChunkLength,
    webp([chunk('VP8L', Buffer.of(0x2f))]),
    webp([EXTENDED_ANIMATION, frame(50, 3)]),
    webp([EXTENDED_ANIMATION, ANIMATION, frame(0, 3)]),
    webp([EXTENDED_ANIMATION, ANIMATION, frame(50, 0)]),
    webp([EXTENDED_ANIMATION, ANIMATION, chunk('ANMF', Buffer.alloc(16))]),
  ]) {
    assert.equal(readFrameSizes(invalid), null);
  }
});

test('a sonda ancora o prior e a próxima medição substitui sua inclinação', () => {
  const probe = { quality: 8, bytes: 1000 };
  const seeded = fitCostCurve([probe]);
  assert.equal(predictBytes(seeded, 8), 1000);
  assert.equal(predictBytes(seeded, 18), 1200);

  const calibrated = fitCostCurve([probe, { quality: 18, bytes: 1300 }]);
  assert.deepEqual(calibrated, { intercept: 760, slope: 30 });
  assert.equal(predictBytes(calibrated, 8), 1000);
  assert.equal(predictBytes(calibrated, 13), 1150);
  assert.equal(predictBytes(calibrated, 18), 1300);
  assert.equal(predictBytes(calibrated, 23), 1450);
});

test('amostras ruidosas ou repetidas preservam estimativas positivas e não decrescentes', () => {
  const repeated = fitCostCurve([{ quality: 8, bytes: 1000 }, { quality: 8, bytes: 1200 }]);
  assert.equal(predictBytes(repeated, 8), 1100);
  assert.ok(predictBytes(repeated, 18) > 1100);

  const flat = fitCostCurve([{ quality: 8, bytes: 1000 }, { quality: 18, bytes: 900 }]);
  assert.equal(predictBytes(flat, 6), 950);
  assert.equal(predictBytes(flat, 40), 950);

  const steep = fitCostCurve([{ quality: 30, bytes: 1000 }, { quality: 40, bytes: 2000 }]);
  assert.equal(predictBytes(steep, 6), 1);
  assert.equal(predictBytes(steep, 30), 1000);
  assert.throws(() => fitCostCurve([]), { message: 'empty-sticker-cost-samples' });
  assert.throws(() => fitCostCurve([{ quality: 8, bytes: -1 }]), { message: 'invalid-sticker-cost-sample' });
  assert.throws(() => predictBytes(steep, Infinity), { message: 'invalid-sticker-cost-prediction' });
});

test('calibração mantém pontos recentes sem alterar amostras anteriores', () => {
  const original = Object.freeze([Object.freeze({ quality: 8, bytes: 1000 })]);
  let observations = original;
  for (let bytes = 1001; bytes <= 1040; bytes += 1) {
    observations = updateCalibration(observations, { quality: 8, bytes });
  }

  assert.deepEqual(original, [{ quality: 8, bytes: 1000 }]);
  assert.deepEqual(observations, Array.from({ length: 24 }, (_, index) => ({ quality: 8, bytes: 1017 + index })));
});
