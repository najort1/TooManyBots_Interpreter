import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { searchAdaptiveCbr } from '../fun/utils/stickerAdaptiveCbr.js';
import { analyzeFrames, analyzeVideo } from '../fun/utils/stickerAnalysis.js';
import { inspectAnimatedWebp } from '../fun/utils/stickerCost.js';
import { encodeAudio, encodeFinal, encodeProbe } from '../fun/utils/stickerEncode.js';
import { STICKER_LIMITS, STICKER_PLAN_ERRORS } from '../fun/utils/stickerLimits.js';
import { planCandidates } from '../fun/utils/stickerPlan.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

function analysisFixture({ moving = false, duration = 1.5 } = {}) {
  const frameTicks = duration * 1_000 / 12;
  return analyzeFrames({
    width: 8,
    height: 8,
    timeBase: { numerator: 1, denominator: 1_000 },
    frames: Array.from({ length: 12 }, (_, index) => ({
      pts: index * frameTicks,
      durationTicks: frameTicks,
      luma: new Uint8Array(64).fill(moving && index % 2 ? 220 : 40),
    })),
    audio: [{ from: 0, to: duration, rms: 0.2 }],
  });
}

function chunk(name, data) {
  const result = Buffer.alloc(8 + data.length + (data.length & 1));
  result.write(name, 'ascii');
  result.writeUInt32LE(data.length, 4);
  data.copy(result, 8);
  return result;
}

function encodedVideo(plan, { payload = 64, decodable = true } = {}) {
  const frameHeader = (durationMs) => {
    const header = Buffer.alloc(16);
    header.writeUIntLE(511, 6, 3);
    header.writeUIntLE(511, 9, 3);
    header.writeUIntLE(durationMs, 12, 3);
    return header;
  };

  const animationStart = Buffer.alloc(10);
  animationStart[0] = 0x02;
  animationStart.writeUIntLE(511, 4, 3);
  animationStart.writeUIntLE(511, 7, 3);
  const duration = Math.round(plan.window.to * 1_000) - Math.round(plan.window.from * 1_000);
  const fps = plan.framePlan.fps;
  const count = plan.framePlan.allowMergedHolds ? 1 : Math.ceil(duration * fps / 1_000);
  const frames = Array.from({ length: count }, (_, index) => {
    const from = Math.round(index * 1_000 / fps);
    const to = index + 1 === count ? duration : Math.round((index + 1) * 1_000 / fps);
    return chunk('ANMF', Buffer.concat([frameHeader(to - from), chunk('VP8 ', Buffer.alloc(payload, 1))]));
  });
  const header = Buffer.from('RIFF\0\0\0\0WEBP', 'ascii');
  const webp = Buffer.concat([header, chunk('VP8X', animationStart), chunk('ANIM', Buffer.alloc(6)), ...frames]);
  webp.writeUInt32LE(webp.length - 8, 4);
  return { webp, video: { bytes: 1, durationSeconds: 123, intervalsMs: [123_000], decodable, window: plan.window } };
}

function oggPage(sequence, type, granule, packet) {
  const page = Buffer.alloc(28 + packet.length);
  page.write('OggS', 'ascii');
  page[5] = type;
  page.writeBigUInt64LE(BigInt(granule), 6);
  page.writeUInt32LE(1, 14);
  page.writeUInt32LE(sequence, 18);
  page[26] = 1;
  page[27] = packet.length;
  packet.copy(page, 28);

  let checksum = 0;
  for (const byte of page) {
    checksum ^= byte << 24;
    for (let bit = 0; bit < 8; bit += 1) {
      checksum = (checksum << 1) ^ (checksum < 0 ? 0x04c11db7 : 0);
    }
  }
  page.writeUInt32LE(checksum >>> 0, 22);
  return page;
}

function encodedAudio(_context, plan) {
  const head = Buffer.from('OpusHead\x01\x01\0\0\0\0\0\0\0\0\0', 'ascii');
  const preSkip = 312;
  head.writeUInt16LE(preSkip, 10);
  head.writeUInt32LE(48_000, 12);
  const tags = Buffer.from('OpusTags\0\0\0\0\0\0\0\0', 'ascii');
  const samples = Math.round(plan.window.to * 48_000) - Math.round(plan.window.from * 48_000);
  const ogg = Buffer.concat([
    oggPage(0, 2, 0, head),
    oggPage(1, 0, 0, tags),
    oggPage(2, 4, samples + preSkip, Buffer.from([0xf8, 0xff, 0xfe])),
  ]);
  return { ogg, audio: { bytes: 1, durationSeconds: 123, window: plan.window } };
}

function options(overrides = {}) {
  return {
    strategy: 'adaptive-cbr',
    analyzeVideoImpl: async () => analysisFixture(),
    encodeAudioImpl: encodedAudio,
    encodeProbeImpl: async () => ({ bytes: 128, frameSizes: [88] }),
    encodeFinalImpl: async (_context, plan) => encodedVideo(plan),
    ...overrides,
  };
}

test('CBR exige opt-in e não chama análise nem encoder por padrão', async () => {
  const forbidden = () => assert.fail('o modo desativado chamou I/O');
  const disabled = await searchAdaptiveCbr(undefined, options({
    strategy: 'ladder', analyzeVideoImpl: forbidden, encodeAudioImpl: forbidden,
    encodeProbeImpl: forbidden, encodeFinalImpl: forbidden,
  }));
  assert.deepEqual(disabled, {
    status: 'disabled', stopReason: 'disabled', sourceDurationSeconds: null,
    window: null, fallbackAudio: null, best: null, attempts: [], calibration: [],
  });
});

test('busca lê só o início da fonte quando o recorte é automático e sem evidência de borda', async () => {
  const limited = await searchAdaptiveCbr('fixture.mp4', options({
    edgeEvidence: [],
    analyzeVideoImpl: async (_input, analysisOptions) => {
      assert.equal(analysisOptions.prefixLimitSeconds, 31);
      return { ...analysisFixture({ duration: 31.2 }), prefixTruncated: true };
    },
  }));
  assert.equal(limited.status, 'ok');
  assert.deepEqual(limited.window, { from: 0, to: 30 });
  assert.equal(limited.sourceDurationSeconds, null);
  assert.equal(limited.sourceTruncated, true);

  const short = await searchAdaptiveCbr('fixture.mp4', options());
  assert.deepEqual(short.window, { from: 0, to: 1.5 });
  assert.equal(short.sourceDurationSeconds, 1.5);
  assert.equal(short.sourceTruncated, undefined);

  const long = options({
    analyzeVideoImpl: async (_input, analysisOptions) => {
      assert.equal(analysisOptions.prefixLimitSeconds, undefined);
      return analysisFixture({ duration: 60 });
    },
  });
  const full = await searchAdaptiveCbr('fixture.mp4', { ...long, edgeEvidence: [{ from: 0, to: 1, reason: 'borda' }] });
  assert.deepEqual(full.window, { from: 0, to: 30 });
  assert.equal(full.sourceDurationSeconds, 60);
  assert.equal(full.sourceTruncated, true);
  const clipped = await searchAdaptiveCbr('fixture.mp4', { ...long, explicitWindow: { from: 42, to: 45 } });
  assert.deepEqual(clipped.window, { from: 42, to: 45 });
  assert.equal(clipped.sourceDurationSeconds, 60);
  assert.equal(clipped.sourceTruncated, undefined);
});

test('busca não encurta uma fonte esparsa quando o prefixo não cobre a janela de 30 s', { skip: !hasFfmpeg }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sticker-cbr-sparse-'));
  const inputPath = path.join(dir, 'source.mkv');
  t.after(async () => {
    await rm(inputPath, { force: true });
    await rmdir(dir);
  });
  const generated = spawnSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=s=64x64:r=10:d=2',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=38',
    '-af', 'aselect=lt(t\\,2)+gte(t\\,36)', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', inputPath,
  ], { windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr.toString());

  const result = await searchAdaptiveCbr(inputPath, {
    strategy: 'adaptive-cbr',
    encodeAudioImpl: () => assert.fail('a análise não comprovou a janela'),
  });
  assert.equal(result.status, 'no-valid-candidate');
  assert.equal(result.stopReason, 'analysis-failed');
  assert.equal(result.sourceDurationSeconds, null);
  assert.equal(result.sourceTruncated, true);
  assert.equal(result.window, null);
  assert.deepEqual(result.attempts, [{ stage: 'analysis', errors: ['sticker-analysis-prefix-coverage'] }]);
});

test('busca compartilha prazo, áudio, janela explícita e valida medidas dos buffers', async () => {
  const deadline = Date.now() + 5_000;
  const { signal } = new AbortController();
  const window = { from: 0.10125, to: 1.28775 };
  const source = path.resolve('fixture.mp4');
  const runFfmpegImpl = () => assert.fail('os doubles já cobrem o encoder');
  let workDir;
  let audioCalls = 0;
  let probeCalls = 0;
  function checkContext(context, plan) {
    assert.equal(context.inputPath, source);
    assert.equal(context.deadline, deadline);
    assert.equal(context.signal, signal);
    assert.equal(context.runFfmpegImpl, runFfmpegImpl);
    assert.equal(context.workDir, workDir);
    assert.equal(context.inputFormat, 'mov');
    assert.deepEqual(plan.window, window);
  }
  const output = await searchAdaptiveCbr(source, options({
    deadline, signal, explicitWindow: window, runFfmpegImpl, inputFormat: 'mov',
    analyzeVideoImpl: async (input, analysisOptions) => {
      assert.equal(input, source);
      assert.equal(analysisOptions.deadline, deadline);
      assert.equal(analysisOptions.signal, signal);
      assert.equal(analysisOptions.inputFormat, 'mov');
      return analysisFixture({ moving: true });
    },
    encodeAudioImpl: async (context, plan) => {
      audioCalls += 1;
      workDir = context.workDir;
      checkContext(context, plan);
      await writeFile(path.join(workDir, 'attempt.tmp'), 'isolado');
      return encodedAudio(context, plan);
    },
    encodeProbeImpl: async (context, plan) => {
      checkContext(context, plan);
      assert.equal(plan.quality, 8);
      assert.equal(plan.effort, 2);
      probeCalls += 1;
      return { bytes: 200, frameSizes: [160] };
    },
    encodeFinalImpl: async (context, plan) => {
      checkContext(context, plan);
      return encodedVideo(plan);
    },
  }));

  assert.equal(output.status, 'ok');
  assert.deepEqual(output.window, window);
  assert.equal(audioCalls, 1);
  assert.ok(probeCalls > 0);
  assert.equal(output.best.video.bytes, output.best.webp.length);
  assert.equal(output.best.audio.bytes, output.best.ogg.length);
  assert.equal(output.best.video.durationSeconds, 1.187);
  assert.equal(output.best.audio.durationSeconds, 1.1865);
  assert.equal(output.best.plan.constraintsOk, true);
  assert.equal(output.fallbackAudio, null);
  assert.ok(output.attempts.every(({ size }) => size !== 256));
  await assert.rejects(stat(workDir), { code: 'ENOENT' });
});

test('busca rejeita formato de entrada fora dos dois formatos locais antes de analisar', async () => {
  await assert.rejects(searchAdaptiveCbr('fixture.mp4', options({
    inputFormat: 'matroska', analyzeVideoImpl: () => assert.fail('o formato inválido chegou à análise'),
  })), /invalid-sticker-input-format/);
});

test('sonda e encoders de áudio e vídeo forçam o mesmo formato local antes de ler a fonte', async (t) => {
  const workDir = await mkdtemp(path.join(tmpdir(), 'sticker-cbr-input-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const inputPath = path.join(workDir, 'source.mp4');
  const analysis = analysisFixture();
  const [plan] = planCandidates({ durationSeconds: analysis.durationSeconds });
  const encoders = [
    [encodeAudio, 'sticker-encode-audio-failed'],
    [encodeProbe, 'sticker-encode-webp-failed'],
    [encodeFinal, 'sticker-encode-webp-failed'],
  ];
  for (const inputFormat of ['mov', 'mpegts']) {
    const expectedArgs = ['-protocol_whitelist', 'file', '-format_whitelist', inputFormat, '-f', inputFormat];
    if (inputFormat === 'mov') expectedArgs.push('-enable_drefs', '0', '-use_absolute_path', '0');
    const calls = [];
    const context = {
      inputPath, inputFormat, workDir, analysis, deadline: Date.now() + 5_000,
      runFfmpegImpl: async (_bin, args) => {
        calls.push(args);
        return { code: 1 };
      },
    };
    for (const [encode, code] of encoders) await assert.rejects(encode(context, plan), { code });
    assert.equal(calls.length, encoders.length);
    for (const args of calls) {
      const inputIndex = args.indexOf('-i');
      assert.deepEqual(args.slice(inputIndex - expectedArgs.length, inputIndex + 2), [...expectedArgs, '-i', inputPath]);
    }
  }
});

test('CBR processa MP4 real ao forçar MOV e a análise recusa o mesmo arquivo como MPEG-TS', { skip: !hasFfmpeg }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sticker-cbr-mov-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputPath = path.join(dir, 'source.mp4');
  const generated = spawnSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=25:d=1',
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=1', '-c:v', 'mpeg4', '-c:a', 'aac', inputPath,
  ], { windowsHide: true });
  assert.equal(generated.status, 0, generated.stderr.toString());
  await assert.rejects(analyzeVideo(inputPath, { inputFormat: 'mpegts' }), { code: 'sticker-analysis-video-failed' });
  const result = await searchAdaptiveCbr(inputPath, { strategy: 'adaptive-cbr', inputFormat: 'mov', budgetMs: 15_000 });
  assert.equal(result.status, 'ok', JSON.stringify(result.attempts));
  assert.equal(result.sourceDurationSeconds, 1);
  assert.equal(result.sourceTruncated, undefined);
  assert.equal(result.best.video.durationSeconds, 1);
  assert.equal(result.best.audio.durationSeconds, 1);
});

test('MPEG-TS automático cobre um atraso inicial curto de vídeo, sem deslocar a janela nem certificar fallback', { skip: !hasFfmpeg }, async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sticker-cbr-ts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const searchOptions = { strategy: 'adaptive-cbr', inputFormat: 'mpegts', budgetMs: 15_000 };
  function generateTs(name, videoDelaySeconds) {
    const inputPath = path.join(dir, name);
    const generated = spawnSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-itsoffset', String(videoDelaySeconds), '-f', 'lavfi', '-i', 'testsrc2=s=160x96:r=25:d=1.6',
      '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=1.6', '-c:v', 'mpeg2video', '-c:a', 'aac', '-f', 'mpegts', inputPath,
    ], { windowsHide: true });
    assert.equal(generated.status, 0, generated.stderr.toString());
    return inputPath;
  }

  const inputPath = generateTs('short-lead.ts', 0);
  const result = await searchAdaptiveCbr(inputPath, searchOptions);
  assert.equal(result.status, 'ok', JSON.stringify(result.attempts));
  const { audio, video } = result.best;
  assert.ok(video.heldLeadSeconds > 0 && video.heldLeadSeconds <= STICKER_LIMITS.syncToleranceSeconds);
  assert.equal(audio.window.from, 0);
  assert.equal(audio.window.to, result.sourceDurationSeconds);
  assert.equal(video.window.from, 0);
  assert.ok(Math.abs(video.durationSeconds - audio.durationSeconds) <= 0.001);
  assert.equal(result.fallbackAudio, null);

  const explicit = await searchAdaptiveCbr(inputPath, { ...searchOptions, explicitWindow: { from: 0, to: 1.6 } });
  assert.equal(explicit.status, 'no-valid-candidate');
  assert.ok(explicit.attempts.some(({ errors }) => errors?.includes('sticker-encode-video-coverage')));

  const longLead = await searchAdaptiveCbr(generateTs('long-lead.ts', 0.2), searchOptions);
  assert.equal(longLead.status, 'no-valid-candidate');
  assert.ok(longLead.attempts.some(({ errors }) => errors?.includes('sticker-encode-video-coverage')));
});

test('bytes finais acima do limite corrigem a qualidade com medições da receita atual', async () => {
  const finalQualities = [];
  let targetFps;
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    limits: { ...STICKER_LIMITS, maxWebpBytes: 1_000 },
    encodeProbeImpl: async () => ({ bytes: 200, frameSizes: [160] }),
    encodeFinalImpl: async (_context, plan) => {
      targetFps ??= plan.framePlan.fps;
      if (plan.size !== STICKER_LIMITS.size.normalMin || plan.framePlan.fps !== targetFps) {
        throw new Error('receita de controle indisponível');
      }
      finalQualities.push(plan.quality);
      return encodedVideo(plan, { payload: finalQualities.length === 1 ? 1_500 : 700 });
    },
  }));

  assert.equal(output.status, 'ok');
  assert.ok(finalQualities.length >= 2 && finalQualities.length <= 3);
  assert.ok(finalQualities[1] < finalQualities[0]);
  const finals = output.attempts.filter(({ stage, size, fps }) => stage === 'final' && size === 320 && fps === targetFps);
  assert.deepEqual(finals[0].errors, [STICKER_PLAN_ERRORS.WEBP_BYTES]);
  assert.ok(finals[0].estimatedBytes < 1_000);
  assert.ok(finals[0].bytes > 1_000);
  assert.ok(output.best.video.bytes <= 1_000);
  assert.ok(output.calibration.some(({ stage, quality }) => stage === 'final' && quality === finalQualities[0]));
});

test('busca pondera ganho de detalhe e perda de cadência ao selecionar a receita', async () => {
  for (const motionFps of [5, 16]) {
    let targetFps;
    const output = await searchAdaptiveCbr('fixture.mp4', options({
      cbrProfile: { motionFps },
      analyzeVideoImpl: async () => analysisFixture({ moving: true }),
      limits: { ...STICKER_LIMITS, maxWebpBytes: 3_000 },
      encodeProbeImpl: async (_context, { framePlan }) => {
        targetFps ??= framePlan.fps;
        return { bytes: framePlan.fps === targetFps ? 3_100 : 100 };
      },
      encodeFinalImpl: async (_context, plan) => encodedVideo(plan, {
        payload: plan.framePlan.fps === targetFps && plan.quality > STICKER_LIMITS.quality.min ? 900 : 64,
      }),
    }));

    assert.equal(output.status, 'ok');
    assert.ok(output.attempts.some(({ stage, fps, constraintsOk }) => stage === 'final' && fps === targetFps && constraintsOk));
    if (motionFps === 5) {
      assert.equal(output.best.plan.framePlan.fps, STICKER_LIMITS.fps.minForMotion);
      assert.equal(output.best.plan.size, STICKER_LIMITS.size.max);
      assert.equal(output.best.plan.quality, STICKER_LIMITS.quality.max);
    } else {
      assert.equal(output.best.plan.framePlan.fps, targetFps);
      assert.equal(output.best.plan.quality, STICKER_LIMITS.quality.min);
    }
  }
});

test('preserva a duração com candidato econômico em janelas de 15 e 30 segundos', async (t) => {
  const cases = [
    { label: '15 s, amostra leve', duration: 15, previewBytes: 30_000, expectedFps: 8 },
    { label: '30 s, amostra densa', duration: 30, previewBytes: 110_000, expectedFps: 4 },
    { label: '30 s, amostra indisponível', duration: 30, expectedFps: 8 },
    { label: '30 s, amostra leve e final denso', duration: 30, previewBytes: 30_000, expectedFps: 4, overBudgetSeed: true },
  ];
  for (const { label, duration, previewBytes, expectedFps, overBudgetSeed } of cases) {
    await t.test(label, async () => {
      let established;
      let probeReached = false;
      const output = await searchAdaptiveCbr('fixture.mp4', options({
        cbrProfile: { motionFps: 16 },
        analyzeVideoImpl: async () => {
          const fixture = analysisFixture({ moving: true, duration });
          // Cover the first interval with observed movement to hit 16 fps exactly.
          fixture.frames[0].cut = true;
          return fixture;
        },
        encodeFinalImpl: async (_context, plan) => {
          established = plan;
          const payload = overBudgetSeed && plan.framePlan.fps === 8 ? 7_000 : 64;
          const result = encodedVideo(plan, { payload });
          result.video.heldTailSeconds = 0.025;
          return result;
        },
        encodeProbeImpl: async (_context, plan) => {
          if (plan.durationSeconds === 2) {
            assert.equal(established, undefined);
            assert.deepEqual(plan.window, { from: 0, to: 2 });
            assert.equal(plan.framePlan.fps, 8);
            if (previewBytes === undefined) throw new Error('amostra indisponível');
            return { bytes: previewBytes, frameSizes: Array(16).fill(previewBytes / 16) };
          }
          probeReached = true;
          assert.ok(established);
          assert.equal(established.size, 320);
          assert.equal(established.quality, 8);
          assert.equal(established.effort, 2);
          assert.equal(established.preset, 'none');
          assert.equal(plan.framePlan.fps, 16);
          assert.equal(established.framePlan.fps, expectedFps);
          throw Object.assign(new Error('prazo'), { code: 'sticker-analysis-deadline' });
        },
      }));

      assert.equal(probeReached, true);
      assert.equal(output.status, 'ok');
      assert.equal(output.stopReason, 'deadline');
      assert.deepEqual(output.window, { from: 0, to: duration });
      assert.equal(output.best.audio.durationSeconds, duration);
      assert.equal(output.best.video.durationSeconds, duration);
      assert.equal(output.best.video.heldTailSeconds, 0.025);
      assert.equal(output.best.plan.estimatedBytes, null);
      const calibratedFps = overBudgetSeed ? [8, expectedFps] : [expectedFps];
      assert.deepEqual(output.calibration.map(({ stage, fps }) => [stage, fps]), calibratedFps.map((fps) => ['final', fps]));
      assert.equal(output.attempts.find(({ stage }) => stage === 'seed-probe')?.bytes, previewBytes);
    });
  }
});

test('não perde o melhor válido quando a próxima sonda esgota o prazo', async () => {
  let workDir;
  let probes = 0;
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    encodeProbeImpl: async (context) => {
      workDir = context.workDir;
      probes += 1;
      if (probes > 1) throw Object.assign(new Error('prazo'), { code: 'sticker-analysis-deadline' });
      return { bytes: 150, frameSizes: [110] };
    },
  }));

  assert.equal(output.status, 'ok');
  assert.equal(output.stopReason, 'deadline');
  assert.equal(output.best.plan.size, 320);
  assert.equal(output.best.plan.constraintsOk, true);
  assert.equal(output.fallbackAudio.ogg, output.best.ogg);
  assert.equal(output.fallbackAudio.audio, output.best.audio);
  await assert.rejects(stat(workDir), { code: 'ENOENT' });
});

test('janela de 30 s a 7 fps estabelece o par sincronizado antes da sonda completa', async (t) => {
  for (const previewBytes of [65_000, 30_000]) {
    const denseOpening = previewBytes === 65_000;
    await t.test(denseOpening ? 'amostra indica perfil de compressão' : 'medição troca perfil no piso de cadência', async () => {
      const calls = [];
      const output = await searchAdaptiveCbr('fixture.mp4', options({
        cbrProfile: { motionFps: 7 },
        analyzeVideoImpl: async () => {
          const fixture = analysisFixture({ moving: true, duration: 30 });
          fixture.frames[0].cut = true;
          return fixture;
        },
        encodeProbeImpl: async (_context, plan) => {
          const { framePlan: { fps }, durationSeconds } = plan;
          calls.push(['probe', durationSeconds, fps]);
          if (durationSeconds === 2) return { bytes: previewBytes, frameSizes: Array(8).fill(previewBytes / 8) };
          if (calls.length === 1) return { bytes: 1_719_318 };
          throw Object.assign(new Error('prazo da sonda completa'), { code: 'sticker-analysis-deadline' });
        },
        encodeFinalImpl: async (_context, plan) => {
          const { framePlan: { fps }, durationSeconds, quality, effort, preset } = plan;
          calls.push(['final', durationSeconds, fps, quality, effort, preset]);
          const payload = fps === 7 ? 6_700 : preset === 'none' ? 8_200 : 6_400;
          return encodedVideo(plan, { payload });
        },
      }));

      assert.equal(output.status, 'ok');
      assert.equal(output.stopReason, 'deadline');
      assert.deepEqual(calls, [['probe', 2, 4], ...(denseOpening ? [] : [['final', 30, 4, 8, 2, 'none']]),
        ['final', 30, 4, STICKER_LIMITS.quality.min, 4, 'photo'], ['probe', 30, 7]]);
      assert.deepEqual(output.window, { from: 0, to: 30 });
      assert.deepEqual(output.best.video.window, output.window);
      assert.deepEqual(output.best.audio.window, output.window);
      assert.equal(output.best.video.durationSeconds, 30);
      assert.equal(output.best.audio.durationSeconds, 30);
      assert.ok(output.best.webp.length <= STICKER_LIMITS.maxWebpBytes);
      assert.equal(output.fallbackAudio.ogg, output.best.ogg);
      assert.equal(output.sizeLimited, undefined);
    });
  }
});

test('estouro de bytes conserva o maior prefixo sincronizado mesmo após esgotar o prazo', async () => {
  const requested = { from: 0.173125, to: 2.75 };
  const audioWindows = [];
  const encodedWebps = [];
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    explicitWindow: requested,
    cbrProfile: { motionFps: 4 },
    limits: { ...STICKER_LIMITS, maxWebpBytes: 1_120 },
    analyzeVideoImpl: async () => analysisFixture({ moving: true, duration: 3 }),
    encodeAudioImpl: async (context, plan) => {
      audioWindows.push(plan.window);
      return encodedAudio(context, plan);
    },
    encodeProbeImpl: async () => {
      if (encodedWebps.length) throw Object.assign(new Error('prazo'), { code: 'sticker-analysis-deadline' });
      return { bytes: 200 };
    },
    encodeFinalImpl: async (_context, plan) => {
      const encoded = encodedVideo(plan, { payload: encodedWebps.length ? 180 : 300 });
      encodedWebps.push(encoded.webp);
      return encoded;
    },
  }));

  assert.equal(output.status, 'ok');
  assert.equal(output.stopReason, 'deadline');
  assert.equal(output.sizeLimited, true);
  assert.equal(output.sourceDurationSeconds, 3);
  assert.deepEqual(audioWindows, [requested, { from: requested.from, to: 0.923 }, { from: requested.from, to: 1.423 }]);
  assert.deepEqual(output.window, audioWindows.at(-1));
  assert.deepEqual(output.best.plan.window, output.window);
  assert.deepEqual(output.best.audio.window, output.window);
  assert.deepEqual(output.best.video.window, { from: 0.173, to: 1.423 });
  assert.equal(output.best.video.durationSeconds, 1.25);
  assert.equal(output.best.audio.durationSeconds, 1.249875);
  assert.equal(output.fallbackAudio, null);
  assert.equal(output.best.webp.length, 1_104);
  assert.deepEqual(inspectAnimatedWebp(output.best.webp).intervalsMs, [250, 250, 250, 250, 250]);
  assert.deepEqual(output.best.webp.subarray(8), encodedWebps[1].subarray(8, 1_104));
});

test('silêncio no prefixo por bytes mantém diagnóstico separado do áudio integral', async () => {
  const audioWindows = [];
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    cbrProfile: { motionFps: 4 },
    limits: { ...STICKER_LIMITS, maxWebpBytes: 600 },
    analyzeVideoImpl: async () => analysisFixture({ moving: true }),
    encodeAudioImpl: async (context, plan) => {
      audioWindows.push(plan.window);
      if (plan.durationSeconds < 1.5) {
        throw Object.assign(new Error('prefixo silencioso'), { code: 'sticker-encode-audio-silent' });
      }
      return encodedAudio(context, plan);
    },
    encodeFinalImpl: async (_context, plan) => encodedVideo(plan, { payload: 170 }),
  }));

  assert.equal(output.status, 'no-valid-candidate');
  assert.equal(output.sizeLimited, undefined);
  assert.ok(output.fallbackAudio);
  assert.deepEqual(audioWindows, [{ from: 0, to: 1.5 }, { from: 0, to: 0.5 }]);
  assert.ok(output.attempts.some(({ errors }) => errors?.includes('sticker-size-limited-audio-failed')));
  assert.ok(output.attempts.every(({ errors }) => !errors?.includes('sticker-encode-audio-silent')));
});

test('duração do Ogg não prova alinhamento de áudio para fallback automático', async () => {
  const result = await searchAdaptiveCbr('fixture.mp4', options({
    encodeAudioImpl: (context, plan) => {
      const encoded = encodedAudio(context, plan);
      encoded.audio.window = { from: 0.428, to: 1.928 };
      return encoded;
    },
    encodeFinalImpl: async () => { throw new Error('o encoder rejeitou o vídeo'); },
  }));
  assert.equal(result.status, 'no-valid-candidate');
  assert.deepEqual(result.window, { from: 0, to: 1.5 });
  assert.equal(result.attempts[0].constraintsOk, true);
  assert.equal(result.fallbackAudio, null);
});

test('áudio com preenchimento inicial participa do par CBR sem certificar fallback', async () => {
  const result = await searchAdaptiveCbr('fixture.mp4', options({
    encodeAudioImpl: (context, plan) => {
      const encoded = encodedAudio(context, plan);
      encoded.audio.window = { from: 0.04, to: plan.window.to };
      encoded.audio.paddedLeadSeconds = 0.04;
      return encoded;
    },
  }));
  assert.equal(result.status, 'ok');
  assert.equal(result.best.audio.paddedLeadSeconds, 0.04);
  assert.equal(result.best.audio.durationSeconds, 1.5);
  assert.equal(result.fallbackAudio, null);
});

test('fallback automático exige vídeo desde a origem até o fim da janela', async () => {
  for (const edge of ['head', 'tail']) {
    const fixture = analysisFixture();
    if (edge === 'head') fixture.frames[0].timeSeconds += 0.03;
    else fixture.frames.at(-1).durationSeconds -= 0.03;
    const result = await searchAdaptiveCbr('fixture.mp4', options({
      analyzeVideoImpl: async () => fixture,
      encodeFinalImpl: async () => { throw new Error('o encoder rejeitou o vídeo'); },
    }));
    assert.deepEqual(result.window, { from: 0, to: 1.5 });
    assert.equal(result.fallbackAudio, null, `borda não comprovada: ${edge}`);
  }
});

test('prazo esgotado antes de codificar áudio não certifica fallback', async () => {
  const result = await searchAdaptiveCbr('fixture.mp4', options({
    encodeAudioImpl: async () => {
      throw Object.assign(new Error('prazo'), { code: 'sticker-analysis-deadline' });
    },
    encodeProbeImpl: () => assert.fail('a sonda começou sem áudio'),
  }));
  assert.equal(result.stopReason, 'deadline');
  assert.deepEqual(result.window, { from: 0, to: 1.5 });
  assert.equal(result.fallbackAudio, null);
});

test('retorna a janela escolhida quando não encontra WebP animado válido', async () => {
  const explicitWindow = { from: 0.1, to: 1.1 };
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    explicitWindow,
    encodeFinalImpl: async (_context, plan) => ({
      ...encodedVideo(plan), webp: Buffer.from('RIFF'),
    }),
  }));

  assert.equal(output.status, 'no-valid-candidate');
  assert.equal(output.stopReason, 'exhausted');
  assert.equal(output.best, null);
  assert.deepEqual(output.window, explicitWindow);
  assert.ok(output.attempts.some(({ errors }) => errors?.includes(STICKER_PLAN_ERRORS.WEBP_DECODE)));
});

test('não tenta vídeo se o áudio medido excede a capacidade', async () => {
  const output = await searchAdaptiveCbr('fixture.mp4', options({
    limits: { ...STICKER_LIMITS, maxAudioBytes: 100 },
    encodeProbeImpl: () => assert.fail('tentou vídeo com áudio já inválido'),
  }));

  assert.equal(output.status, 'no-valid-candidate');
  assert.equal(output.stopReason, 'audio-invalid');
  assert.deepEqual(output.attempts[0].errors, [STICKER_PLAN_ERRORS.AUDIO_BYTES]);
  assert.deepEqual(output.window, { from: 0, to: 1.5 });
});

test('prazo já vencido não inicia análise e cancelamento explícito limpa tentativa', async () => {
  const expired = await searchAdaptiveCbr('fixture.mp4', options({
    deadline: Date.now() - 1,
    analyzeVideoImpl: () => assert.fail('análise iniciou sem orçamento'),
  }));
  assert.equal(expired.stopReason, 'deadline');
  assert.equal(expired.best, null);
  assert.equal(expired.window, null);

  const controller = new AbortController();
  let workDir;
  await assert.rejects(searchAdaptiveCbr('fixture.mp4', options({
    signal: controller.signal,
    encodeProbeImpl: async (context) => {
      workDir = context.workDir;
      controller.abort('cancelado no teste');
      return { bytes: 150, frameSizes: [110] };
    },
  })), { code: 'sticker-analysis-aborted' });
  await assert.rejects(stat(workDir), { code: 'ENOENT' });
});
