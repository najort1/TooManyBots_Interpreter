import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFile, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { videoBufferToAnimatedSticker } from '../fun/utils/stickerConvert.js';
import { createSocialMediaService } from '../fun/services/socialMediaService.js';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';
import { analyzeVideo } from '../fun/utils/stickerAnalysis.js';
import { encodeAudio, encodeFinal, encodeProbe, measureStickerOpusDuration } from '../fun/utils/stickerEncode.js';
import { STICKER_FORMAT, STICKER_LIMITS } from '../fun/utils/stickerLimits.js';
import { planCandidates, validateStickerCandidate } from '../fun/utils/stickerPlan.js';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;

async function buildClip(t, video, {
  audio = true, audioArgs = ['-c:a', 'aac'], audioInputOffset, videoInputOffset, name = 'clip.mp4', videoCodec = 'mpeg4',
} = {}) {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'sticker-cbr-'));
  t.after(() => rm(workDir, { recursive: true, force: true }));
  const inputPath = path.join(workDir, name);
  const args = ['-v', 'error', '-nostdin'];
  if (videoInputOffset !== undefined) args.push('-itsoffset', String(videoInputOffset));
  args.push('-f', 'lavfi', '-i', video);
  if (audio) {
    const source = audio === true ? 'sine=frequency=450:sample_rate=48000:duration=2' : audio;
    if (audioInputOffset !== undefined) args.push('-itsoffset', String(audioInputOffset));
    args.push('-f', 'lavfi', '-i', source, ...audioArgs);
  }
  args.push('-c:v', videoCodec, inputPath);
  const result = spawnSync('ffmpeg', args, { windowsHide: true });
  assert.equal(result.status, 0, result.stderr.toString());
  return { inputPath, workDir, analysis: await analyzeVideo(inputPath), deadline: Date.now() + 8000 };
}

test('barras pretas embutidas saem antes da escala nos dois conversores', { skip: !hasFfmpeg }, async t => {
  const context = await buildClip(t, 'testsrc2=s=192x108:r=8:d=1,pad=192:340:0:116', { audio: false });
  assert.deepEqual(context.analysis.crop, { x: 0, y: 116 });
  const [plan] = planCandidates({ durationSeconds: 1,
    features: { staticRatio: 0, motionCoverage: 1, localizedMotion: 0 } });
  const { webp } = await encodeFinal(context, plan);
  const legacy = await videoBufferToAnimatedSticker(await readFile(context.inputPath), { mimeType: 'video/mp4' });
  for (const buffer of [webp, legacy]) {
    const alpha = await sharp(buffer).ensureAlpha().extractChannel(3).raw().toBuffer();
    assert.equal(alpha.length, 512 * 512);
    assert.equal(alpha[256], 0);
    assert.equal(alpha[256 * 512 + 8], 255);
    assert.equal(alpha[120 * 512 + 256], 255);
    assert.equal(alpha[410 * 512 + 256], 0);
  }
});

test('/figinsta recorta o WebP silencioso, o áudio convencional e o adaptativo', { skip: !hasFfmpeg }, async t => {
  const { inputPath } = await buildClip(t,
    'testsrc2=s=360x202:r=10:d=2,pad=360:640:0:218', { videoCodec: 'libx264' });
  const service = createSocialMediaService({
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: '/reel/example/' } }),
    runProcess: async (bin, args, { dir }) => {
      if (args.includes('--no-playlist')) {
        await copyFile(inputPath, path.join(dir, 'source.mp4'));
      } else {
        const result = spawnSync(bin, args, { windowsHide: true });
        assert.equal(result.status, 0, result.stderr.toString());
      }
      return { ok: true };
    },
  });
  for (const stickerStrategy of [undefined, 'adaptive-cbr']) {
    const result = await service.fetchMedia({ platform: 'instagram', url: 'https://www.instagram.com/share/test',
      asSticker: true, offerAudio: true, stickerStrategy });
    assert.ok(result.audio?.buffer?.length, result.reason);
    const outputs = stickerStrategy ? [result.audioStickerBuffer, result.buffer] : [result.buffer];
    for (const webp of outputs) {
      assert.ok(webp?.length);
      const alpha = await sharp(webp).ensureAlpha().extractChannel(3).raw().toBuffer();
      assert.equal(alpha[256 * 512 + 8], 255, 'a imagem deve ocupar toda a largura');
      assert.equal(alpha[40 * 512 + 256], 0, 'a margem superior deve ser transparente');
      assert.equal(alpha[470 * 512 + 256], 0, 'a margem inferior deve ser transparente');
    }
  }
});

test('barras laterais, quadro escuro e legenda temporária', { skip: !hasFfmpeg }, async t => {
  for (const [video, expected] of [
    ['color=red:s=96x160:r=8:d=1,pad=256:160:80:0', { x: 80, y: 0 }],
    ["color=red:s=160x96:r=30:d=2,pad=160:256:0:80:color=0x0c0c0c,drawbox=c=white:t=fill:enable='eq(n,8)'", { x: 0, y: 80 }],
    ["color=red:s=160x96:r=30:d=2,pad=160:256:0:80,drawbox=c=white:t=fill:enable='gte(n,30)'", undefined],
    ['color=black:s=160x256:r=8:d=1', undefined],
    ["color=red:s=160x96:r=8:d=1,pad=160:256:0:80,drawbox=x=20:y=220:w=120:h=8:c=white:t=fill:enable='eq(n,4)'", undefined],
  ]) {
    const context = await buildClip(t, video, { audio: false });
    assert.deepEqual(context.analysis.crop, expected);
  }
});

test('figurinha mantém o quadro inteiro no canvas em todas as resoluções intermediárias', { skip: !hasFfmpeg }, async (t) => {
  const canvas = STICKER_FORMAT.canvasSize;
  const { min, normalMin, max } = STICKER_LIMITS.size;
  const cases = [
    ['paisagem 16:9', '160x90', '1/1', [512, 288]],
    ['retrato 9:16', '90x160', '1/1', [288, 512]],
    ['paisagem 4:3', '160x120', '1/1', [512, 384]],
    ['quadro quadrado', '160x160', '1/1', [512, 512]],
    ['paisagem anamórfica', '160x120', '2/1', [512, 192]],
    ['paisagem sem SAR declarado', '144x96', '0/1', [512, 342], { name: 'clip.mkv', videoCodec: 'ffv1' }],
    ['retrato quase quadrado com SAR não unitário', '480x722', '3/2', [510, 512]],
    ['retrato com proporção extrema', '8x256', '1/8', [2, 512], { videoCodec: 'libx264' }],
  ];
  for (const [label, inputSize, sar, expected, options] of cases) {
    await t.test(label, async (caseTest) => {
      const context = await buildClip(caseTest, `color=c=red:s=${inputSize}:r=4:d=1,setsar=${sar}`, { audio: false, ...options });
      const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
        features: { staticRatio: 1, motionCoverage: 0, localizedMotion: 0 } });

      for (const size of [min, normalMin, max]) {
        const { webp, video } = await encodeFinal(context, { ...plan, size });
        const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(info.width, canvas);
        assert.equal(info.height, canvas);
        assert.equal(video.durationSeconds, 1);
        assert.equal(video.decodable, true);

        const [width, height] = expected;
        let left = canvas;
        let right = -1;
        let top = canvas;
        let bottom = -1;
        let opaquePixels = 0;
        for (let y = 0; y < canvas; y += 1) {
          for (let x = 0; x < canvas; x += 1) {
            if (data[(y * canvas + x) * info.channels + 3] === 0) continue;
            opaquePixels += 1;
            left = Math.min(left, x);
            right = Math.max(right, x);
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
        }
        assert.equal(opaquePixels, width * height, `${size} px`);
        assert.equal(right - left + 1, width, `${size} px`);
        assert.equal(bottom - top + 1, height, `${size} px`);
        // Chroma alignment can move a centered 4:2:0 frame by one pixel.
        assert.ok(Math.abs(left - (canvas - width) / 2) <= 1, `${size} px`);
        assert.ok(Math.abs(top - (canvas - height) / 2) <= 1, `${size} px`);
      }
    });
  }
});

test('ajuste preserva elementos nas quatro bordas e o alpha do quadro original', { skip: !hasFfmpeg }, async (t) => {
  const source = ['color=c=black@0.0:s=160x120:r=4:d=1', 'format=yuva420p',
    'drawbox=x=0:y=0:w=12:h=120:color=red:t=fill:replace=1',
    'drawbox=x=148:y=0:w=12:h=120:color=blue:t=fill:replace=1',
    'drawbox=x=40:y=0:w=80:h=12:color=lime:t=fill:replace=1',
    'drawbox=x=40:y=108:w=80:h=12:color=yellow:t=fill:replace=1'].join(',');
  const context = await buildClip(t, source,
    { audio: false, name: 'clip.mkv', videoCodec: 'ffv1' });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  const { webp } = await encodeFinal(context, { ...plan, size: STICKER_LIMITS.size.normalMin });
  const { data, info } = await sharp(webp).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixel = (x, y) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x + 1) * info.channels);
  const left = pixel(20, 256);
  const right = pixel(492, 256);
  const top = pixel(256, 84);
  const bottom = pixel(256, 428);
  assert.ok(left[3] >= 250 && left[0] > left[2], 'a faixa vermelha na borda esquerda permanece');
  assert.ok(right[3] >= 250 && right[2] > right[0], 'a faixa azul na borda direita permanece');
  assert.ok(top[3] >= 250 && top[1] > top[0] && top[1] > top[2], 'a faixa verde na borda superior permanece');
  assert.ok(bottom[3] >= 250 && bottom[0] > bottom[2] && bottom[1] > bottom[2], 'a faixa amarela na borda inferior permanece');
  assert.equal(pixel(256, 256)[3], 0, 'a transparência do conteúdo permanece');
  assert.equal(pixel(20, 24)[3], 0, 'a margem acima do quadro é transparente');
});

test('encoder CBR usa uma janela quantizada comum, preserva o último intervalo e descarta temporários', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=2');
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
    explicitWindow: { from: 0.173125, to: 1.459125 }, features: { motionCoverage: 1 }, profile: { motionFps: 7 } });

  const probe = await encodeProbe(context, { ...plan, effort: 2, quality: 8, preset: 'none' });
  const { webp, video } = await encodeFinal(context, plan);
  const { ogg, audio } = await encodeAudio(context, plan);
  assert.equal(probe.frameSizes.length, 9);
  assert.equal(video.bytes, webp.length);
  assert.equal(video.intervalsMs.length, 9);
  assert.equal(video.intervalsMs.reduce((sum, ms) => sum + ms, 0), 1286);
  assert.deepEqual(video.window, { from: 0.173, to: 1.459 });
  assert.equal(audio.durationSeconds, 1.286);
  assert.deepEqual(audio.window, plan.window);
  assert.equal(measureStickerOpusDuration(ogg), audio.durationSeconds);
  assert.equal(measureStickerOpusDuration(ogg.subarray(0, ogg.length - 1)), null);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });
  assert.deepEqual(await readdir(context.workDir), ['clip.mp4']);
});

test('um único intervalo estático continua um WebP animado com áudio', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=4:d=2');
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
    explicitWindow: { from: 1.5, to: 2 }, features: { staticRatio: 1, motionCoverage: 0, localizedMotion: 0 } });
  const { video } = await encodeFinal(context, plan);
  const { audio } = await encodeAudio(context, plan);
  assert.deepEqual(video.intervalsMs, [500]);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });
});

test('janela automática mantém o último quadro em cauda curta de áudio, recorte explícito exige cobertura', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=1', {
    audio: 'sine=sample_rate=44100:duration=1.039',
  });
  const durationSeconds = context.analysis.durationSeconds;
  assert.ok(durationSeconds > 1 && durationSeconds < 1.1);
  const [plan] = planCandidates({ durationSeconds, features: { motionCoverage: 1 }, profile: { motionFps: 7 } });
  const { video } = await encodeFinal(context, plan);
  const { audio } = await encodeAudio(context, plan);
  assert.ok(video.heldTailSeconds > 0 && video.heldTailSeconds <= 0.1);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });
  const [explicit] = planCandidates({ durationSeconds, explicitWindow: { from: 0, to: durationSeconds } });
  await assert.rejects(encodeFinal(context, explicit), { code: 'sticker-encode-video-coverage' });
});

test('janela automática rejeita cauda sem vídeo além da tolerância de sincronização', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=1', {
    audio: 'sine=sample_rate=44100:duration=1.2',
  });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  await assert.rejects(encodeFinal(context, plan), { code: 'sticker-encode-video-coverage' });
});

test('vídeo MP4 com atraso inicial curto é mantido na janela automática, recorte explícito rejeita', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=1', {
    audio: 'sine=frequency=450:sample_rate=48000:duration=1', videoInputOffset: 0.03,
  });
  const { durationSeconds } = context.analysis;
  assert.ok(context.analysis.frames[0].timeSeconds > 0
    && context.analysis.frames[0].timeSeconds <= STICKER_LIMITS.syncToleranceSeconds);
  const [plan] = planCandidates({ durationSeconds });
  const { webp, video } = await encodeFinal(context, plan);
  assert.ok(webp.length > 0);
  assert.ok(video.heldLeadSeconds > 0 && video.heldLeadSeconds <= STICKER_LIMITS.syncToleranceSeconds);
  const { audio } = await encodeAudio(context, plan);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });

  const [explicit] = planCandidates({ durationSeconds, explicitWindow: { from: 0, to: 1 } });
  await assert.rejects(encodeFinal(context, explicit), { code: 'sticker-encode-video-coverage' });
});

test('seleção de áudio verifica o silêncio dentro do recorte codificado', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=10:d=2', {
    audio: 'aevalsrc=if(lt(t\\,1)\\,0\\,.5*sin(2*PI*440*t)):sample_rate=48000:duration=2',
  });
  const [silent] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
    explicitWindow: { from: 0.1, to: 0.7 } });
  const [audible] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
    explicitWindow: { from: 1.1, to: 1.7 } });
  await assert.rejects(encodeAudio(context, silent), { code: 'sticker-encode-audio-silent' });
  assert.equal((await encodeAudio(context, audible)).audio.durationSeconds, 0.6);
});

test('áudio AAC com atraso inicial curto conserva a posição do som em janela automática', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=2', {
    audio: 'sine=frequency=450:sample_rate=48000:duration=1.930', audioInputOffset: 0.070,
  });
  const { durationSeconds } = context.analysis;
  const [plan] = planCandidates({ durationSeconds });
  const { ogg, audio } = await encodeAudio(context, plan);
  const { video } = await encodeFinal(context, plan);

  const start = context.analysis.audio[0].from;
  assert.ok(start > 0 && start < 0.1);
  assert.equal(audio.paddedLeadSeconds, start);
  assert.equal(audio.window.from, start);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });

  function decodePcm(path, input) {
    const result = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', path,
      '-map', '0:a:0', '-ar', '48000', '-ac', '1', '-f', 's16le', 'pipe:1'], { input, windowsHide: true });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  }
  function onsetSample(pcm) {
    for (let offset = 0; offset < pcm.length; offset += 2) {
      if (Math.abs(pcm.readInt16LE(offset)) > 1000) return offset / 2;
    }
    throw new Error('PCM sem o tom esperado');
  }
  const sourcePcm = decodePcm(context.inputPath);
  const decodedPcm = decodePcm('pipe:0', ogg);
  assert.equal(decodedPcm.length / 2, Math.round(durationSeconds * 48000));
  assert.equal(decodedPcm.length / 2, Math.round(measureStickerOpusDuration(ogg) * 48000));
  const expectedOnset = onsetSample(sourcePcm) + Math.round(start * 48000);
  assert.ok(Math.abs(onsetSample(decodedPcm) - expectedOnset) <= 240, 'o tom deve iniciar após o silêncio preenchido');

  const [explicit] = planCandidates({ durationSeconds, explicitWindow: { from: 0, to: 1 } });
  await assert.rejects(encodeAudio(context, explicit), { code: 'sticker-encode-audio-coverage' });
});

test('áudio automático rejeita atraso maior que a tolerância mesmo se a análise indicar atraso curto', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=25:d=2', {
    audio: 'sine=frequency=450:sample_rate=48000:duration=1.550', audioInputOffset: 0.450,
  });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  assert.ok(context.analysis.audio[0].from > 0.1);
  await assert.rejects(encodeAudio(context, plan), { code: 'sticker-encode-audio-coverage' });

  const [first, ...rest] = context.analysis.audio;
  const inconsistent = { ...context, analysis: { ...context.analysis, audio: [{ ...first, from: 0.05 }, ...rest] } };
  await assert.rejects(encodeAudio(inconsistent, plan), { code: 'sticker-encode-audio-coverage' });
});

test('preenchimento de início curto não torna uma faixa silenciosa elegível', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=25:d=2', {
    audio: 'anullsrc=r=48000:cl=mono:d=1.930', audioInputOffset: 0.070,
  });
  assert.ok(context.analysis.audio[0].from > 0 && context.analysis.audio[0].from <= 0.1);
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  await assert.rejects(encodeAudio(context, plan), { code: 'sticker-encode-audio-silent' });
});

test('extração preenche microdescontinuidade de PTS dentro da tolerância de sincronia', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=10:d=2', {
    name: 'clip.mkv', audioInputOffset: 0.05,
    audioArgs: ['-af', 'asetnsamples=n=960:p=0,asetpts=PTS+gte(N\\,24000)*.04/TB', '-c:a', 'pcm_s16le'],
  });
  const { durationSeconds } = context.analysis;
  const firstAudio = context.analysis.audio[0].from;
  assert.ok(durationSeconds > 2 && durationSeconds <= 2.1);
  const [automatic] = planCandidates({ durationSeconds });
  const { video } = await encodeFinal(context, automatic);
  const { ogg, audio } = await encodeAudio(context, automatic);
  assert.ok(audio.paddedLeadSeconds > 0 && audio.paddedLeadSeconds <= STICKER_LIMITS.syncToleranceSeconds);
  assert.equal(audio.window.from, firstAudio);
  assert.equal(audio.window.to, durationSeconds);
  assert.equal(audio.durationSeconds, durationSeconds);
  assert.equal(measureStickerOpusDuration(ogg), audio.durationSeconds);
  assert.ok(video.heldTailSeconds > 0 && video.heldTailSeconds <= STICKER_LIMITS.syncToleranceSeconds);
  assert.deepEqual(validateStickerCandidate(automatic, { webp: video, audio }), { constraintsOk: true, errors: [] });

  const [explicit] = planCandidates({ durationSeconds, explicitWindow: { from: 0.25, to: 1.25 } });
  const { audio: explicitAudio } = await encodeAudio(context, explicit);
  assert.deepEqual(explicitAudio.window, { from: 0.25, to: 1.25 });
  assert.equal(explicitAudio.durationSeconds, 1);
});

test('AAC com timestamps arredondados a milissegundos mantém áudio contínuo em vídeo de 7,893 s', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'testsrc2=s=160x96:r=10:d=7.8', {
    audio: 'sine=frequency=450:sample_rate=48000:duration=7.893',
    audioArgs: ['-af', 'asettb=1/1000', '-c:a', 'aac'],
  });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  const { ogg, audio } = await encodeAudio(context, plan);
  const { video } = await encodeFinal(context, plan);
  assert.ok(Math.abs(measureStickerOpusDuration(ogg) - 7.893) <= 0.001);
  assert.deepEqual(validateStickerCandidate(plan, { webp: video, audio }), { constraintsOk: true, errors: [] });
});

test('extração rejeita microdescontinuidades acumuladas acima da tolerância', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=10:d=2', {
    name: 'clip.mkv', audioInputOffset: 0.05,
    audioArgs: ['-af', 'asetnsamples=n=960:p=0,asetpts=PTS+(gte(N\\,24000)+gte(N\\,48000)+gte(N\\,72000))*.04/TB', '-c:a', 'pcm_s16le'],
  });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  await assert.rejects(encodeAudio(context, plan), { code: 'sticker-encode-audio-coverage' });
});

test('extração rejeita um recorte que atravessa lacuna real na trilha de áudio', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=10:d=2', {
    name: 'clip.mkv', audioInputOffset: 0.05,
    audioArgs: ['-af', 'asetnsamples=n=960:p=0,asetpts=PTS+gte(N\\,24000)*.3/TB', '-c:a', 'pcm_s16le'],
  });
  assert.equal(context.analysis.audio[0].from, 0.05);
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds,
    explicitWindow: { from: 0.25, to: 1.25 } });
  await assert.rejects(encodeAudio(context, plan), { code: 'sticker-encode-audio-coverage' });
  const [automatic] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  await assert.rejects(encodeAudio(context, automatic), { code: 'sticker-encode-audio-coverage' });
});

test('extração rejeita vídeo sem faixa de áudio e prazo vencido antes do FFmpeg', { skip: !hasFfmpeg }, async (t) => {
  const context = await buildClip(t, 'color=c=red:s=160x96:r=25:d=2', { audio: false });
  const [plan] = planCandidates({ durationSeconds: context.analysis.durationSeconds });
  await assert.rejects(encodeAudio(context, plan), { code: 'sticker-encode-no-audio' });
  let launched = false;
  const runFfmpegImpl = () => { launched = true; };
  await assert.rejects(encodeFinal({ ...context, runFfmpegImpl, deadline: Date.now() - 1 }, plan),
    { code: 'sticker-analysis-deadline' });
  assert.equal(launched, false);
});
