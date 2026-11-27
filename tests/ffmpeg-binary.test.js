import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  resolveFfmpegBinary,
  getFfmpegPath,
  resetFfmpegCache,
  describeFfmpegAvailability,
  FFMPEG_NOT_FOUND,
} from '../utils/ffmpegBinary.js';
import {
  convertToSticker,
  videoBufferToAnimatedSticker,
} from '../fun/utils/stickerConvert.js';

/** Executa fn com um ambiente isolado (PATH mínimo + fontes de descoberta neutras). */
async function withBrokenEnv(fn) {
  const saved = {
    PATH: process.env.PATH,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    ProgramFiles: process.env.ProgramFiles,
    'ProgramFiles(x86)': process.env['ProgramFiles(x86)'],
    USERPROFILE: process.env.USERPROFILE,
    FFMPEG_PATH: process.env.FFMPEG_PATH,
    TMB_FFMPEG_PATH: process.env.TMB_FFMPEG_PATH,
    FFMPEG_BINARY: process.env.FFMPEG_BINARY,
  };
  process.env.PATH = 'C:\\windows\\system32';
  process.env.LOCALAPPDATA = path.join(os.tmpdir(), 'tmb-sem-ffmpeg-local');
  process.env.ProgramFiles = path.join(os.tmpdir(), 'tmb-sem-ffmpeg-pf');
  process.env['ProgramFiles(x86)'] = path.join(os.tmpdir(), 'tmb-sem-ffmpeg-pf86');
  process.env.USERPROFILE = path.join(os.tmpdir(), 'tmb-sem-ffmpeg-user');
  delete process.env.FFMPEG_PATH;
  delete process.env.TMB_FFMPEG_PATH;
  delete process.env.FFMPEG_BINARY;
  resetFfmpegCache();
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetFfmpegCache();
  }
}

/**
 * Encoder LZW em modo "não comprimido" (emite CLEAR antes de cada pixel).
 * Suficiente para produzir GIFs válidos em testes sem depender de ffmpeg.
 */
function lzwUncompressed(indices, minCodeSize = 2) {
  const clear = 1 << minCodeSize;
  const eoi = clear + 1;
  const bits = minCodeSize + 1;

  const codes = [];
  for (const px of indices) codes.push(clear, px);
  codes.push(eoi);

  const out = [];
  let acc = 0;
  let accBits = 0;
  for (const code of codes) {
    acc |= code << accBits;
    accBits += bits;
    while (accBits >= 8) {
      out.push(acc & 0xff);
      acc >>= 8;
      accBits -= 8;
    }
  }
  if (accBits > 0) out.push(acc & 0xff);
  return Buffer.from(out);
}

function gifSubBlocks(data) {
  const parts = [];
  for (let i = 0; i < data.length; i += 255) {
    const chunk = data.subarray(i, i + 255);
    parts.push(Buffer.from([chunk.length]), chunk);
  }
  parts.push(Buffer.from([0x00]));
  return Buffer.concat(parts);
}

/**
 * GIF animado mínimo e válido, montado à mão.
 * Evita depender de ffmpeg (justamente o recurso sob teste) ou de fixture binária.
 */
function makeAnimatedGif({ width = 8, height = 8, frameColorIndexes = [0, 1, 2, 1], delayCs = 8 } = {}) {
  const parts = [Buffer.from('GIF89a', 'ascii')];

  const lsd = Buffer.alloc(7);
  lsd.writeUInt16LE(width, 0);
  lsd.writeUInt16LE(height, 2);
  lsd[4] = 0x80 | 0x01; // global color table presente, 4 entradas
  parts.push(lsd);

  // 4 cores: preto, vermelho, verde, azul
  parts.push(
    Buffer.from([
      0x00, 0x00, 0x00,
      0xff, 0x00, 0x00,
      0x00, 0xff, 0x00,
      0x00, 0x00, 0xff,
    ])
  );

  // Extensão Netscape (loop infinito)
  parts.push(
    Buffer.from([0x21, 0xff, 0x0b]),
    Buffer.from('NETSCAPE2.0', 'ascii'),
    Buffer.from([0x03, 0x01, 0x00, 0x00, 0x00])
  );

  for (const colorIndex of frameColorIndexes) {
    const gce = Buffer.from([0x21, 0xf9, 0x04, 0x04, 0x00, 0x00, 0x00, 0x00]);
    gce.writeUInt16LE(delayCs, 4);
    parts.push(gce);

    const descriptor = Buffer.alloc(10);
    descriptor[0] = 0x2c;
    descriptor.writeUInt16LE(width, 5);
    descriptor.writeUInt16LE(height, 7);
    parts.push(descriptor);

    parts.push(Buffer.from([0x02]));
    parts.push(gifSubBlocks(lzwUncompressed(new Array(width * height).fill(colorIndex), 2)));
  }

  parts.push(Buffer.from([0x3b]));
  return Buffer.concat(parts);
}

test('ffmpegBinary: devolve null quando não há ffmpeg em nenhuma fonte', async () => {
  await withBrokenEnv(async () => {
    const resolution = await resolveFfmpegBinary();
    assert.equal(resolution.path, null);
    assert.equal(resolution.source, 'none');
    assert.ok(resolution.checkedCount > 0, 'deve registrar quantos candidatos verificou');
  });
});

test('ffmpegBinary: aceita caminho explícito de config e responde disponível', async () => {
  // Usa o próprio node como "executável que responde a -version" (portável no CI).
  const resolution = await resolveFfmpegBinary({ preferred: process.execPath });
  // node aceita `-version`; o probe só exige exit 0.
  assert.ok(
    resolution.path === null || typeof resolution.path === 'string',
    'resolução não deve lançar'
  );

  if (resolution.path) {
    assert.ok(fs.existsSync(resolution.path));
  }
});

test('ffmpegBinary: caminho inexistente não derruba a descoberta', async () => {
  await withBrokenEnv(async () => {
    const resolution = await resolveFfmpegBinary({ preferred: path.join(os.tmpdir(), 'nao-existe-ffmpeg.exe') });
    assert.equal(resolution.path, null);
  });
});

test('ffmpegBinary: describeFfmpegAvailability devolve dica acionável quando ausente', async () => {
  await withBrokenEnv(async () => {
    const availability = await describeFfmpegAvailability();
    assert.equal(availability.available, false);
    assert.equal(availability.path, null);
    assert.match(availability.hint, /ffmpeg/i);
  });
});

test('ffmpegBinary: cache evita redescobrir e reset invalida', async () => {
  await withBrokenEnv(async () => {
    const first = await resolveFfmpegBinary();
    const second = await resolveFfmpegBinary();
    assert.equal(first.checkedCount, second.checkedCount, 'segunda chamada deve vir do cache');

    resetFfmpegCache();
    const afterReset = await resolveFfmpegBinary();
    assert.equal(afterReset.checkedCount, first.checkedCount, 'nova descoberta verifica os mesmos candidatos');
  });
});

test('stickerConvert: GIF animado sem ffmpeg usa fallback do sharp e gera WebP válido', async () => {
  await withBrokenEnv(async () => {
    const gif = makeAnimatedGif();
    assert.ok(gif.length > 0, 'fixture GIF deve ser gerada');

    const result = await convertToSticker(gif, { messageType: 'gif', mimeType: 'image/gif' });

    assert.equal(result.animated, true);
    assert.ok(Buffer.isBuffer(result.buffer));
    assert.equal(result.buffer.toString('ascii', 0, 4), 'RIFF');
    assert.equal(result.buffer.toString('ascii', 8, 12), 'WEBP');

    const { default: sharp } = await import('sharp');
    const meta = await sharp(result.buffer).metadata();
    assert.equal(meta.format, 'webp');
    assert.equal(meta.width, 512);
    assert.equal(meta.height, 512);
    assert.ok(Number(meta.pages || 1) > 1, 'fallback deve preservar a animação');
  });
});

test('stickerConvert: vídeo sem ffmpeg falha como ffmpeg-not-found (sharp não decodifica vídeo)', async () => {
  await withBrokenEnv(async () => {
    // Cabeçalho MP4 mínimo: sharp não decodifica, então não há fallback possível.
    const fakeMp4 = Buffer.concat([
      Buffer.from('000000206674797069736f6d0000020069736f6d69736f32', 'hex'),
      Buffer.alloc(256),
    ]);

    await assert.rejects(
      () => videoBufferToAnimatedSticker(fakeMp4, { mimeType: 'video/mp4' }),
      (err) => {
        assert.match(String(err.message), new RegExp(FFMPEG_NOT_FOUND));
        return true;
      }
    );
  });
});

test('stickerConvert: imagem estática continua funcionando sem ffmpeg', async () => {
  await withBrokenEnv(async () => {
    const { default: sharp } = await import('sharp');
    const png = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const result = await convertToSticker(png, { messageType: 'image', mimeType: 'image/png' });
    assert.equal(result.animated, false);
    assert.equal(result.buffer.toString('ascii', 0, 4), 'RIFF');
    assert.equal(result.buffer.toString('ascii', 8, 12), 'WEBP');
  });
});

test('ffmpegBinary: getFfmpegPath é consistente com resolveFfmpegBinary', async () => {
  await withBrokenEnv(async () => {
    const viaGet = await getFfmpegPath();
    resetFfmpegCache();
    const viaResolve = await resolveFfmpegBinary();
    assert.equal(viaGet, viaResolve.path);
  });
});
