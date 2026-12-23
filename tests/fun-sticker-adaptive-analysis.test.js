import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, rmdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { analyzeFrames, analyzeVideo, compareFrames } from '../fun/utils/stickerAnalysis.js';
import { runAnalysisProcess } from '../fun/utils/stickerAnalysisProcess.js';
import { planCandidates } from '../fun/utils/stickerPlan.js';
import { buildRelevance, chooseWindow, evaluateFrameAddition } from '../fun/utils/stickerRelevance.js';

const width = 64;
const height = 64;
const timeBase = { numerator: 1, denominator: 1000 };

function picture(pixel) {
  return Uint8Array.from({ length: width * height }, (_, i) => pixel(i % width, Math.floor(i / width)));
}

function analyzePictures(pictures, options = {}) {
  return analyzeFrames({
    width, height, timeBase,
    frames: pictures.map((luma, i) => ({ pts: i * 100, durationTicks: 100, luma })),
    ...options,
  });
}

function near(actual, expected, tolerance = 1e-8) {
  assert.ok(Math.abs(actual - expected) < tolerance, `expected ${actual} within ${tolerance} of ${expected}`);
}

test('pan lento acumula diferença quando muda o frame de referência', () => {
  const pictures = Array.from({ length: 8 }, (_, shift) => picture((x) => 65 + 2 * (x + shift)));
  const { frames, cuts } = analyzePictures(pictures);
  const adjacent = compareFrames(frames[7], frames[6]);
  const distant = compareFrames(frames[7], frames[0]);
  near(adjacent.diff, frames[7].diffPrev);
  assert.ok(adjacent.diff > 0 && distant.diff > 6 * adjacent.diff);
  assert.ok(distant.blockMax > 6 * adjacent.blockMax);
  assert.deepEqual(cuts, []);
});

test('texto estático tem detalhe espacial mesmo depois de um hold longo', () => {
  const glyphs = [
    '111 111 101 111', '010 100 101 010', '010 110 010 010', '010 100 101 010', '010 111 101 010',
  ];
  const title = picture((x, y) => glyphs[y - 16]?.[x - 16] === '1' ? 250 : 12);
  const { frames, features } = analyzePictures([], { frames: [
    { pts: 0, durationTicks: 50, luma: title },
    { pts: 6000, durationTicks: 100, luma: title },
  ] });
  near(frames[0].durationSeconds, 6);
  assert.ok(frames[0].detail > 0.2);
  assert.deepEqual(compareFrames(frames[1], frames[0]), { diff: 0, blockMax: 0 });
  assert.equal(features.staticRatio, 1);
});

test('movimento em uma região pequena aparece no máximo local', () => {
  const quiet = picture(() => 40);
  const gesture = picture((x, y) => x >= 16 && x < 24 && y >= 16 && y < 24 ? 228 : 40);
  const { frames, cuts } = analyzePictures([quiet, gesture]);
  assert.ok(frames[1].diffPrev < 0.02);
  assert.ok(frames[1].blockMax > 0.7);
  assert.deepEqual(cuts, []);
});

test('granulado decorrelacionado não é promovido a movimento ou corte e preserva gesto real', () => {
  let seed = 5;
  function grain(x, y, gesture) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const base = gesture && x >= 16 && x < 24 && y >= 16 && y < 24 ? 225 : 96;
    return Math.min(255, base + ((seed >>> 24) % 141) - 70);
  }
  const pictures = Array.from({ length: 12 }, () => picture((x, y) => grain(x, y, false)));
  const granular = analyzePictures(pictures);
  assert.ok(granular.noiseScore > 0.08);
  assert.deepEqual(granular.cuts, []);
  assert.equal(granular.features.motionCoverage, 0);
  const gesture = analyzePictures([...pictures, picture((x, y) => grain(x, y, true))]);
  assert.ok(gesture.frames.at(-1).blockMax > 0.3);
});

test('grain correlacionado entre pixels mantém detalhe estático e gesto coerente', () => {
  const size = 96;
  const cellsPerRow = size / 2;
  let seed = 2026;
  function frame(gesture) {
    const cells = Uint8Array.from({ length: cellsPerRow ** 2 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return 57 + (seed >>> 16) % 141;
    });
    return Uint8Array.from({ length: size ** 2 }, (_, i) => {
      const x = i % size;
      const y = Math.floor(i / size);
      if (x >= 16 && x < 24 && y >= 16 && y < 24) return x % 2 === 0 ? 248 : 8;
      if (gesture && x >= 40 && x < 48 && y >= 40 && y < 48) return 248;
      return cells[Math.floor(y / 2) * cellsPerRow + Math.floor(x / 2)];
    });
  }
  const frames = Array.from({ length: 19 }, (_, index) => ({
    pts: index * 100, durationTicks: 100, luma: frame(index === 18),
  }));
  const beforeGesture = analyzeFrames({ width: size, height: size, timeBase, frames: frames.slice(0, -1) });
  assert.ok(beforeGesture.noiseScore > 0.1);
  assert.equal(beforeGesture.features.motionCoverage, 0);
  assert.ok(beforeGesture.frames.every(({ detail }) => detail > 0.4));
  assert.deepEqual(beforeGesture.cuts, []);

  const withGesture = analyzeFrames({ width: size, height: size, timeBase, frames });
  assert.ok(withGesture.frames.at(-1).blockMax > 0.25);
  assert.ok(compareFrames(withGesture.frames.at(-1), withGesture.frames[0]).blockMax > 0.25);
});

test('movimento em padrões direcionais não se confunde com granulação', () => {
  const size = 96;
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
    const frames = Array.from({ length: 6 }, (_, index) => ({
      pts: index * 100,
      durationTicks: 100,
      luma: Uint8Array.from({ length: size ** 2 }, (_, i) => {
        const x = i % size;
        const y = Math.floor(i / size);
        return Math.floor((dx * x + dy * y + index * 4) / 4) % 2 ? 210 : 40;
      }),
    }));
    const analysis = analyzeFrames({ width: size, height: size, timeBase, frames });
    assert.ok(analysis.noiseScore < 0.02);
    assert.ok(analysis.features.motionCoverage > 0.8);
    const minimumDiff = dx && dy ? 0.4 : 0.6;
    assert.ok(compareFrames(analysis.frames[5], analysis.frames[0]).diff > minimumDiff);
  }
});

test('mudança de fase subcelular localizada preserva movimento e cadência', () => {
  for (const [dx, dy] of [[1, 0], [0, 1], [1, 1]]) {
    const pictures = Array.from({ length: 6 }, (_, phase) => picture((x, y) => {
      if (x < 16 || x >= 48 || y < 16 || y >= 48) return 130;
      return (dx * x + dy * y + phase) % 2 ? 250 : 10;
    }));
    const analysis = analyzePictures(pictures);
    const relevance = buildRelevance(analysis);
    const [candidate] = planCandidates({ durationSeconds: analysis.durationSeconds, features: relevance.features });
    const addition = evaluateFrameAddition({ relevance, candidateIndex: 1, kept: [0, 2] });

    assert.ok(analysis.frames[1].blockMax > 0.7);
    assert.ok(analysis.noiseScore < 0.02);
    near(analysis.frames[1].diffPrev, addition.diffKept);
    assert.ok(addition.benefit > 0);
    assert.equal(candidate.framePlan.allowMergedHolds, false);
  }
});

test('PTS e durações de apresentação sobrevivem a cadência irregular e origem negativa', () => {
  const luma = picture(() => 24);
  const result = analyzePictures([], {
    frames: [-900, -810, -530].map((pts) => ({ pts, durationTicks: 70, luma })),
    originSeconds: -1,
    audio: [{ from: 0, to: 0.6, rms: 0.5 }],
  });
  assert.deepEqual(result.timeBase, timeBase);
  assert.deepEqual(result.frames.map(({ pts }) => pts), [-900, -810, -530]);
  assert.equal(result.frames[1].durationTicks, 70);
  result.frames.forEach(({ timeSeconds, durationSeconds }, i) => {
    near(timeSeconds, [0.1, 0.19, 0.47][i]);
    near(durationSeconds, [0.09, 0.28, 0.07][i]);
  });
  near(result.durationSeconds, 0.6);
  assert.equal(result.features.speechRatio, null);
  assert.throws(() => analyzePictures([], { frames: [{ pts: 0, luma }] }), {
    code: 'sticker-analysis-duration-unknown',
  });
});

test('fim observado soma os ticks antes de converter para segundos', () => {
  const luma = picture(() => 24);
  const { durationSeconds } = analyzePictures([], { frames: [
    { pts: 0, durationTicks: 73, luma },
    { pts: 73, durationTicks: 727, luma },
  ] });
  assert.equal(durationSeconds, 0.8);
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0;

test('FFmpeg limita a análise de uma fonte longa e preserva o relógio de cada faixa', { skip: !hasFfmpeg }, async (t) => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'sticker-analysis-prefix-'));
  const input = path.join(workDir, 'prefix.ts');
  t.after(async () => {
    await rm(input, { force: true });
    await rmdir(workDir);
  });
  execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:r=60:d=125',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=125',
    '-c:v', 'libx264', '-preset', 'ultrafast', '-threads', '1', '-c:a', 'aac',
    '-output_ts_offset', '20', input,
  ], { windowsHide: true });

  const clip = await analyzeVideo(input, {
    inputFormat: 'mpegts', prefixLimitSeconds: 31, deadline: Date.now() + 15_000,
  });
  assert.equal(clip.prefixTruncated, true);
  assert.equal(clip.frames.length, 31 * 60);
  assert.ok(clip.originSeconds > 20);
  near(clip.audio[0].from, 0);
  near(clip.frames[0].timeSeconds, 1024 / 48_000);
  near(clip.audio.at(-1).to, 31);
  near(clip.frames.at(-1).timeSeconds + clip.frames.at(-1).durationSeconds, 31 + 1024 / 48_000);
});

test('FFmpeg preserva timestamps irregulares e um relógio comum para faixas deslocadas', { skip: !hasFfmpeg }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sticker-analysis-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const offsets = [
    { videoStart: 0.3, audioStart: 0.1, audioLength: 0.48 },
    { videoStart: 0.1, audioStart: 0.3, audioLength: 0.48 },
    { videoStart: 1.6, audioStart: 1.7, audioLength: 0.7, exactDuration: 0.8 },
    { videoStart: 1.7, audioStart: 1.6, audioLength: 0.8, exactDuration: 0.8 },
  ];
  for (const { videoStart, audioStart, audioLength, exactDuration } of offsets) {
    const clip = path.join(directory, `${videoStart}.mkv`);
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-copyts',
      '-itsoffset', String(videoStart), '-f', 'lavfi', '-i', 'testsrc2=size=96x64:rate=10:duration=0.5',
      '-itsoffset', String(audioStart), '-f', 'lavfi', '-i', `sine=frequency=500:sample_rate=8000:duration=${audioLength}`,
      '-map', '0:v:0', '-map', '1:a:0', '-vf', 'select=eq(n\\,0)+eq(n\\,1)+eq(n\\,4)',
      '-fps_mode', 'vfr', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', clip,
    ], { windowsHide: true });

    const analysis = await analyzeVideo(clip);
    near(analysis.originSeconds, Math.min(videoStart, audioStart));
    const originRate = videoStart < audioStart ? 1000 : 8000;
    assert.deepEqual(analysis.originTime, {
      pts: Math.min(videoStart, audioStart) * originRate,
      timeBase: { numerator: 1, denominator: originRate },
    });
    assert.deepEqual(analysis.timeBase, timeBase);
    assert.deepEqual(analysis.frames.map(({ pts }) => pts), [0, 100, 400].map((value) => value + videoStart * 1000));
    assert.deepEqual(analysis.frames.map(({ durationTicks }) => durationTicks), [100, 100, 100]);
    near(analysis.frames[1].durationSeconds, 0.3);
    near(analysis.frames[0].timeSeconds, videoStart - analysis.originSeconds);
    near(analysis.audio[0].from, audioStart - analysis.originSeconds);
    assert.equal(analysis.audio[0].pts, audioStart * 8000);
    assert.equal(analysis.audio[0].sampleRate, 8000);
    assert.equal(analysis.audio.reduce((sum, { sampleCount }) => sum + sampleCount, 0), audioLength * 8000);
    near(analysis.audio.at(-1).to, audioStart + audioLength - analysis.originSeconds);
    if (exactDuration !== undefined) assert.equal(analysis.durationSeconds, exactDuration);
    assert.ok(analysis.audio.every(({ rms, speech }) => rms > 0 && speech === undefined));
  }
});

test('FFmpeg distingue uma faixa ausente de áudio silencioso observado', { skip: !hasFfmpeg }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sticker-analysis-'));
  t.after(() => rm(directory, { recursive: true, force: true }));

  const image = ['-f', 'lavfi', '-i', 'color=c=blue:size=64x64:rate=5:duration=0.4'];
  const absent = path.join(directory, 'absent.mkv');
  const silent = path.join(directory, 'silent.mkv');
  const base = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...image];
  execFileSync('ffmpeg', [...base, '-c:v', 'ffv1', absent], { windowsHide: true });
  execFileSync('ffmpeg', [
    ...base, '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono:d=0.4', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', silent,
  ], { windowsHide: true });

  assert.deepEqual((await analyzeVideo(absent)).audio, []);
  const { audio } = await analyzeVideo(silent);
  assert.ok(audio.length > 0);
  assert.ok(audio.every(({ rms, speech }) => rms === 0 && speech === undefined));
});

test('FFmpeg preserva um pulso de 20 ms em pacotes longos sem preencher lacunas de áudio', { skip: !hasFfmpeg }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sticker-analysis-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const clip = path.join(directory, 'pulse.mkv');
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'color=gray:s=96x64:r=25:d=2.2',
    '-f', 'lavfi', '-i', 'aevalsrc=if(between(t\\,0.1\\,0.12)\\,0.02*sin(2*PI*440*t)\\,0):s=8000:d=2',
    '-af', 'asetnsamples=n=6400:p=0,asetpts=PTS+gte(N\\,6400)*0.1/TB',
    '-c:v', 'ffv1', '-c:a', 'pcm_s16le', clip,
  ], { windowsHide: true });

  const analysis = await analyzeVideo(clip);
  const pulse = analysis.audio.find(({ pts }) => pts === 800);
  assert.equal(pulse?.sampleCount, 160);
  near(pulse.rms, 0.014137538, 0.00001);
  assert.ok(analysis.audio.every(({ sampleCount, sampleRate }) => sampleCount / sampleRate <= 0.02));
  assert.equal(analysis.audio.reduce((sum, { sampleCount }) => sum + sampleCount, 0), 16000);
  assert.ok(analysis.audio.some(({ from }) => from === 0.9));
  assert.ok(analysis.audio.every(({ from, to }) => to <= 0.8 || from >= 0.9));
  const selection = chooseWindow(analysis, { edgeEvidence: [{ from: 0, to: 0.8, reason: 'padding' }] });
  assert.equal(selection.window.from, 0);
});

test('FFmpeg preserva todos os PTS irregulares com áudio 48 kHz em análises concorrentes', { skip: !hasFfmpeg }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'sticker-analysis-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const clip = path.join(directory, 'concorrente.mkv');
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-f', 'lavfi', '-i', 'testsrc2=size=80x64:rate=25:duration=0.20',
    '-f', 'lavfi', '-i', 'sine=frequency=523:sample_rate=48000:duration=0.60',
    '-filter_complex', '[0:v]settb=1/1000,setpts=100+11*N*(N+3)[video];[1:a]asetpts=PTS+0.024/TB[audio]',
    '-map', '[video]', '-map', '[audio]', '-fps_mode', 'passthrough', '-enc_time_base:v', '1/1000',
    '-c:v', 'ffv1', '-c:a', 'pcm_s16le', clip,
  ], { windowsHide: true });

  for (let batch = 0; batch < 3; batch++) {
    const results = await Promise.all(Array.from({ length: 4 }, () => analyzeVideo(clip)));
    for (const { frames, audio, originTime } of results) {
      assert.deepEqual(frames.map(({ pts }) => pts), [100, 144, 210, 298, 408]);
      assert.deepEqual(originTime, { pts: 1152, timeBase: { numerator: 1, denominator: 48000 } });
      assert.equal(audio.reduce((sum, { sampleCount }) => sum + sampleCount, 0), 28800);
    }
  }
});

const longProcess = ['-e', 'console.log(process.pid); setInterval(() => {}, 1000)'];

test('deadline encerra o processo antes de rejeitar', async () => {
  let pid;
  await assert.rejects(runAnalysisProcess(process.execPath, longProcess, {
    deadline: Date.now() + 1200,
    onStdout: (chunk) => { pid = Number(chunk.toString()); },
  }), { code: 'sticker-analysis-deadline' });
  assert.ok(Number.isInteger(pid));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('AbortSignal encerra o processo antes de rejeitar', async () => {
  let pid;
  const controller = new AbortController();
  await assert.rejects(runAnalysisProcess(process.execPath, longProcess, {
    deadline: Date.now() + 10_000,
    signal: controller.signal,
    onStdout: (chunk) => { pid = Number(chunk.toString()); controller.abort(); },
  }), { code: 'sticker-analysis-aborted' });
  assert.ok(Number.isInteger(pid));
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});
