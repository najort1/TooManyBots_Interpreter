import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { handleFigAudioCommand } from '../fun/commands/handlers/figAudio.js';
import { parseFunCommand } from '../fun/commands/router.js';
import { normalizeFunConfig } from '../fun/config.js';
import { patchFunUserConfigAtomic } from '../fun/configStore.js';
import { getLogBuffer } from '../fun/dashboard/logBuffer.js';
import { resolveFfmpegBinary } from '../utils/ffmpegBinary.js';
import { measureStickerOpusDuration } from '../fun/utils/stickerEncode.js';
import { measureWebpAnimationDuration } from '../fun/utils/stickerConvert.js';

const SOURCE = Buffer.from('vídeo baixado');
const STANDARD_WEBP = Buffer.from('arte conversor padrão');
const STANDARD_AUDIO = Buffer.from('som conversor padrão');
const ADAPTIVE_WEBP = Buffer.from('arte adaptativa');
const ADAPTIVE_AUDIO = Buffer.from('som adaptativo');
const QUOTED_AUDIO = { url: 'quoted-audio', seconds: 3 };

function handlerContext(t, overrides = {}) {
  return {
    funConfig: { stickerStrategy: 'adaptive-cbr', stickerFfmpegPath: 'preferido' },
    rawMessage: { key: { id: 'fixture', remoteJid: 'grupo@g.us' }, message: { videoMessage: {} } },
    reply: t.mock.fn(async () => {}),
    sendAudioSticker: t.mock.fn(async () => {}),
    downloadMedia: t.mock.fn(async () => ({
      ok: true, buffer: SOURCE, messageType: 'video', mimeType: 'video/mp4', source: 'self',
    })),
    resolveFfmpeg: t.mock.fn(async () => ({ path: 'ffmpeg-resolvido' })),
    searchAdaptive: t.mock.fn(async () => ({ stopReason: 'analysis-failed', best: null, window: null })),
    convertSticker: t.mock.fn(async () => ({ buffer: STANDARD_WEBP })),
    extractAudio: t.mock.fn(async () => ({ buffer: STANDARD_AUDIO, seconds: 2, mimetype: 'audio/ogg; codecs=opus' })),
    ...overrides,
  };
}

function acceptedResult(window, sourceDurationSeconds = window.to) {
  const durationSeconds = window.to - window.from;
  return {
    stopReason: 'selected', window, sourceDurationSeconds, attempts: [],
    best: {
      plan: { window, size: 320, quality: 14, framePlan: { fps: 5 }, trim: { removed: [] } },
      webp: ADAPTIVE_WEBP, ogg: ADAPTIVE_AUDIO,
      video: { durationSeconds }, audio: { durationSeconds },
    },
  };
}

function replyText(context) {
  return context.reply.mock.calls.map(({ arguments: [text] }) => text).join('\n');
}

test('figaudio opt-in aceita apenas ladder e adaptive-cbr na configuração do bot', async (t) => {
  assert.equal(normalizeFunConfig({}).stickerStrategy, 'ladder');
  assert.equal(normalizeFunConfig({ stickerStrategy: 'adaptive-cbr' }).stickerStrategy, 'adaptive-cbr');
  assert.equal(normalizeFunConfig({ stickerStrategy: 'adaptive-vfr' }).stickerStrategy, 'ladder');

  const directory = await mkdtemp(path.join(tmpdir(), 'fun-figaudio-config-test-'));
  const configPath = path.join(directory, 'config.json');
  t.after(async () => {
    await rm(configPath, { force: true });
    await rmdir(directory);
  });
  const invalid = patchFunUserConfigAtomic({ configPath, patch: { stickerStrategy: 'adaptive-vfr' } });
  assert.equal(invalid.ok, false);
  const valid = patchFunUserConfigAtomic({ configPath, patch: { stickerStrategy: 'adaptive-cbr' } });
  assert.equal(valid.ok, true);
  assert.equal(JSON.parse(await readFile(configPath, 'utf8')).stickerStrategy, 'adaptive-cbr');
});

test('figaudio por padrão usa o par do conversor atual e sinaliza recorte indisponível', async (t) => {
  const metricsBefore = getLogBuffer().getLogs({ domain: 'adaptive-cbr' }).total;
  const context = handlerContext(t, { funConfig: normalizeFunConfig({}) });
  assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
  assert.equal(context.searchAdaptive.mock.callCount(), 0);
  const [, , payload] = context.sendAudioSticker.mock.calls[0].arguments;
  assert.equal(payload.stickerBuffer, STANDARD_WEBP);
  assert.equal(payload.audio.buffer, STANDARD_AUDIO);

  const cut = handlerContext(t, { funConfig: normalizeFunConfig({}), args: ['0-12'] });
  assert.equal((await handleFigAudioCommand(cut)).reason, 'sticker-window-unavailable');
  assert.match(replyText(cut), /estratégia adaptativa/);
  assert.equal(cut.downloadMedia.mock.callCount(), 0);
  assert.equal(cut.sendAudioSticker.mock.callCount(), 0);
  assert.equal(getLogBuffer().getLogs({ domain: 'adaptive-cbr' }).total, metricsBefore);
});

test('figaudio adaptativo envia imagem e som da mesma janela e remove o vídeo temporário', async (t) => {
  const window = { from: 3, to: 14.5 };
  const logger = { info: t.mock.fn(), warn: t.mock.fn() };
  const context = handlerContext(t, {
    args: parseFunCommand('/figaudio 0:03 - 0:14,5').args,
    getLogger: () => logger,
    searchAdaptive: t.mock.fn(async (inputPath, options) => {
      assert.deepEqual(await readFile(inputPath), SOURCE);
      assert.deepEqual(options, { strategy: 'adaptive-cbr', ffmpegPath: 'ffmpeg-resolvido', explicitWindow: window });
      return acceptedResult(window);
    }),
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
  assert.deepEqual(context.resolveFfmpeg.mock.calls[0].arguments, [{ preferred: 'preferido' }]);
  const [[inputPath]] = context.searchAdaptive.mock.calls.map(({ arguments: values }) => values);
  await assert.rejects(stat(path.dirname(inputPath)), { code: 'ENOENT' });
  assert.equal(context.extractAudio.mock.callCount(), 0);
  assert.equal(context.convertSticker.mock.callCount(), 0);
  const [, , payload] = context.sendAudioSticker.mock.calls[0].arguments;
  assert.deepEqual(payload, {
    stickerBuffer: ADAPTIVE_WEBP, isAnimated: true,
    audio: { buffer: ADAPTIVE_AUDIO, mimetype: 'audio/ogg; codecs=opus', seconds: 11, ptt: false },
  });
  assert.deepEqual(logger.info.mock.calls[0].arguments[0].window, window);
});

test('figaudio avisa quando seleciona automaticamente parte do vídeo', async (t) => {
  for (const source of [{ sourceDurationSeconds: 40 }, { sourceDurationSeconds: null, sourceTruncated: true }]) {
    const context = handlerContext(t, {
      searchAdaptive: async () => ({ ...acceptedResult({ from: 0, to: 30 }), ...source }),
    });
    assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
    assert.match(replyText(context), /trecho de 30 s/i);
  }
});

test('figaudio avisa a duração medida quando o limite de tamanho encurta o trecho solicitado', async (t) => {
  const events = [];
  const requested = { from: 3, to: 33 };
  const context = handlerContext(t, {
    args: parseFunCommand('/figaudio 3-33').args,
    searchAdaptive: async (_input, { explicitWindow }) => {
      assert.deepEqual(explicitWindow, requested);
      return { ...acceptedResult({ from: 3, to: 23.255 }, 34), sizeLimited: true };
    },
    reply: async (text) => { events.push(text); },
    sendAudioSticker: async () => { events.push('entrega'); },
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
  assert.deepEqual(events.slice(1), [
    'entrega',
    'A figurinha ficou com 20,255 s de áudio para caber no limite de tamanho do WhatsApp.',
  ]);
});

test('figaudio mede a preparação e o envio sem incluir dados da entrada ou do transporte', async (t) => {
  const buffer = getLogBuffer();
  const { total: before } = buffer.getLogs({ domain: 'adaptive-cbr' });
  const privateDetail = 'https://private.example/path/1234567890@g.us';
  const accepted = acceptedResult({ from: 0, to: 2 });
  const context = handlerContext(t, {
    searchAdaptive: async () => ({
      ...accepted, inputPath: privateDetail, url: privateDetail, chatJid: privateDetail,
      attempts: [{ inputPath: privateDetail, errors: ['sticker-encode-webp-timing', privateDetail] }],
      best: { ...accepted.best, audio: { durationSeconds: 1.98, paddedLeadSeconds: 0.028 } },
    }),
    sendAudioSticker: async () => { throw new Error(privateDetail); },
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'send-failed');
  const entries = buffer.getLogs({ domain: 'adaptive-cbr' }).logs.slice(before);
  assert.equal(entries.length, 2);
  const [preparation, delivery] = entries;
  const { elapsedMs, ...measurements } = preparation.details;
  assert.ok(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
  assert.deepEqual(measurements, {
    phase: 'prepare', route: 'figaudio', status: 'prepared', stopReason: 'selected',
    windowMs: 2_000, videoMs: 2_000, audioMs: 1_980, avDurationDeltaMs: 20, paddedLeadMs: 28,
    size: 320, fps: 5, quality: 14, audioBytes: ADAPTIVE_AUDIO.length, webpBytes: ADAPTIVE_WEBP.length,
    attemptCount: 1, issues: ['sticker-encode-webp-timing'],
  });
  assert.deepEqual(delivery.details, { phase: 'delivery', route: 'figaudio', status: 'failed' });
  assert.ok(entries.every((entry) => entry.scope === undefined));
  assert.ok(!JSON.stringify(entries).includes(privateDetail));
});

test('figaudio entrega o par mesmo quando a coleta de métricas falha', async (t) => {
  const add = t.mock.method(getLogBuffer(), 'add', () => { throw new Error('log indisponível'); });
  const context = handlerContext(t, { searchAdaptive: async () => acceptedResult({ from: 0, to: 2 }) });
  assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
  assert.equal(context.sendAudioSticker.mock.callCount(), 1);
  assert.equal(add.mock.callCount(), 2);
});

test('figaudio rejeita argumento inválido e nunca usa a contingência em recorte explícito', async (t) => {
  for (const args of [['-1-2'], ['2-5e1'], ['0,2-0,5'], ['1:60-2:00']]) {
    const invalid = handlerContext(t, { args });
    assert.equal((await handleFigAudioCommand(invalid)).reason, 'invalid-sticker-window');
    assert.equal(invalid.downloadMedia.mock.callCount(), 0);
  }

  const context = handlerContext(t, {
    args: ['0-2'],
    searchAdaptive: async () => ({ stopReason: 'deadline', best: null, window: { from: 0, to: 2 } }),
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'adaptive-sticker-failed');
  assert.match(replyText(context), /tempo demais/i);
  assert.equal(context.convertSticker.mock.callCount(), 0);
  assert.equal(context.extractAudio.mock.callCount(), 0);
  assert.equal(context.sendAudioSticker.mock.callCount(), 0);
});

test('figaudio preserva áudio citado quando vídeo sem áudio é usado sem recorte', async (t) => {
  const context = handlerContext(t, {
    rawMessage: {
      message: { videoMessage: { contextInfo: { quotedMessage: { audioMessage: QUOTED_AUDIO } } } },
    },
    searchAdaptive: async () => ({
      stopReason: 'audio-invalid', best: null,
      attempts: [{ stage: 'audio', errors: ['sticker-encode-no-audio'] }],
    }),
  });
  assert.equal((await handleFigAudioCommand(context)).audioSource, 'quoted');
  assert.equal(context.extractAudio.mock.callCount(), 0);
  const [, , payload] = context.sendAudioSticker.mock.calls[0].arguments;
  assert.deepEqual(payload.audio, { message: QUOTED_AUDIO });
});

test('figaudio mantém o diagnóstico de conversão quando apenas o prefixo ficou sem som', async (t) => {
  const context = handlerContext(t, {
    searchAdaptive: async () => ({
      stopReason: 'exhausted', best: null, window: { from: 0, to: 30 },
      attempts: [{ stage: 'size-limited-audio', errors: ['sticker-encode-audio-silent'] }],
    }),
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'adaptive-sticker-failed');
  assert.match(replyText(context), /mantendo a imagem e o som sincronizados/);
  assert.equal(context.sendAudioSticker.mock.callCount(), 0);
});

test('figaudio só tenta a contingência automática para a janela inicial de até 6 s e com áudio alinhado', async (t) => {
  const possiblePair = { ogg: STANDARD_AUDIO, audio: { durationSeconds: 2 } };
  const rejected = [
    { window: null },
    { window: { from: 1, to: 3 }, fallbackAudio: possiblePair },
    { window: { from: 0, to: 20 }, fallbackAudio: possiblePair },
    // Duração coincidente não prova o início da faixa. A busca recusou o PTS de áudio deslocado.
    { window: { from: 0, to: 2 }, attempts: [{ stage: 'audio', errors: ['sticker-encode-audio-coverage'] }] },
  ];
  for (const result of rejected) {
    const context = handlerContext(t, {
      searchAdaptive: async () => ({ stopReason: 'exhausted', best: null, ...result }),
    });
    assert.equal((await handleFigAudioCommand(context)).reason, 'adaptive-sticker-failed');
    assert.equal(context.convertSticker.mock.callCount(), 0);
    assert.equal(context.extractAudio.mock.callCount(), 0);
  }
});

const { path: ffmpegPath } = await resolveFfmpegBinary();

test('figaudio recupera MP4 fragmentado com lacuna de áudio sem antecipar o som', { skip: !ffmpegPath }, async (t) => {
  const buffer = execFileSync(ffmpegPath, ['-v', 'error', '-nostdin',
    '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=10:d=2',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=2',
    '-c:v', 'libx264', '-bf', '2', '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const context = handlerContext(t, {
    searchAdaptive: undefined, resolveFfmpeg: async () => ({ path: ffmpegPath }),
    downloadMedia: async () => ({ ok: true, buffer, messageType: 'video', mimeType: 'video/mp4' }),
  });
  assert.equal((await handleFigAudioCommand(context)).reason, 'sent');
  const { stickerBuffer, audio } = context.sendAudioSticker.mock.calls[0].arguments[2];
  const duration = measureStickerOpusDuration(audio.buffer);
  assert.ok(Math.abs(duration - 2.2) < 0.05);
  assert.ok(Math.abs(measureWebpAnimationDuration(stickerBuffer) - duration) < 0.05);
  const pcm = execFileSync(ffmpegPath, ['-v', 'error', '-i', 'pipe:0', '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1'],
    { input: audio.buffer });
  let onset = 0;
  while (onset < pcm.length && Math.abs(pcm.readInt16LE(onset)) < 1000) onset += 2;
  assert.ok(Math.abs(onset / 96000 - 0.2) < 0.01);
});

test('figaudio valida tamanho e tempos reais da contingência antes de enviar', { skip: !ffmpegPath }, async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), 'fun-figaudio-fallback-test-'));
  const videoPath = path.join(directory, 'clip.webp');
  const audioPath = path.join(directory, 'clip.ogg');
  t.after(async () => {
    await Promise.all([videoPath, audioPath].map((filename) => rm(filename, { force: true })));
    await rmdir(directory);
  });
  execFileSync(ffmpegPath, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=2:d=2',
    '-c:v', 'libwebp', '-loop', '0', videoPath], { timeout: 15_000 });
  execFileSync(ffmpegPath, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=duration=2',
    '-c:a', 'libopus', audioPath], { timeout: 15_000 });
  const [webp, ogg] = await Promise.all([readFile(videoPath), readFile(audioPath)]);

  for (const [duration, expected] of [[2, 'sent'], [2.5, 'adaptive-sticker-fallback-mismatch']]) {
    const window = { from: 0, to: duration };
    const context = handlerContext(t, {
      searchAdaptive: async () => ({
        stopReason: 'deadline', best: null, window,
        fallbackAudio: { ogg, audio: { bytes: ogg.length, durationSeconds: duration, window } },
      }),
      convertSticker: async () => ({ buffer: webp }),
    });
    assert.equal((await handleFigAudioCommand(context)).reason, expected);
    assert.equal(context.extractAudio.mock.callCount(), 0);
    if (expected === 'sent') {
      assert.equal(context.sendAudioSticker.mock.callCount(), 1);
      assert.equal(context.sendAudioSticker.mock.calls[0].arguments[2].audio.buffer, ogg);
      assert.match(replyText(context), /Usei o conversor padrão/);
    } else {
      assert.equal(context.sendAudioSticker.mock.callCount(), 0);
      assert.match(replyText(context), /mesmo trecho sincronizado/);
    }
  }
});
