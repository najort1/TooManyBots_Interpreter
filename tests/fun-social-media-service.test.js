import assert from 'node:assert/strict';
import { readFile, stat, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import sharp from 'sharp';

import { createSocialMediaService, normalizeSocialVideoUrl } from '../fun/services/socialMediaService.js';
import { getLogBuffer } from '../fun/dashboard/logBuffer.js';

const YOUTUBE = 'https://www.youtube.com/watch?v=YE7VzlLtp-4';
const INPUT = { platform: 'youtube', url: 'https://youtu.be/YE7VzlLtp-4?si=tracking' };
const MP4 = Buffer.from('\x00\x00\x00\x14ftypisom');

function colorImage(background) {
  return sharp({ create: { width: 16, height: 16, channels: 3, background } }).png().toBuffer();
}

test('normaliza URLs de posts e remove rastreamento ou parâmetros extras', () => {
  const accepted = [
    ['tiktok', 'https://m.tiktok.com/@editor/video/7106798200794926362?x=1', 'https://www.tiktok.com/@editor/video/7106798200794926362'],
    ['tiktok', 'https://www.tiktok.com/@editor/photo/7106798200794926362?x=1', 'https://www.tiktok.com/@editor/photo/7106798200794926362'],
    ['tiktok', 'https://www.tiktok.com/t/Ab_Cd/?x=1', 'https://www.tiktok.com/t/Ab_Cd/'],
    ['tiktok', 'https://vm.tiktok.com/ZTR45GpSF/?x=1', 'https://vm.tiktok.com/ZTR45GpSF/'],
    ['tiktok', 'https://vt.tiktok.com/ZTR45GpSF/', 'https://vt.tiktok.com/ZTR45GpSF/'],
    ['instagram', 'https://instagram.com/editor/reel/Chunk8-jurw/?igsh=abc#foo', 'https://www.instagram.com/reel/Chunk8-jurw/'],
    ['instagram', 'https://www.instagram.com/p/aye83DjauH/', 'https://www.instagram.com/p/aye83DjauH/'],
    ['instagram', 'https://www.instagram.com/share/reel/_o22CKDyw?igsh=abc', 'https://www.instagram.com/share/reel/_o22CKDyw'],
    ['instagram', 'https://instagram.com/share/p/post-token?igsh=abc', 'https://instagram.com/share/p/post-token'],
    ['instagram', 'https://www.instagram.com/share/post-token/', 'https://www.instagram.com/share/post-token/'],
    ['x', 'https://mobile.twitter.com/editor/status/123/video/2?s=20', 'https://x.com/i/web/status/123/video/2'],
    ['x', 'https://x.com/editor/status/123', 'https://x.com/i/web/status/123'],
    ['x', 'https://x.com/editor/status/123/photo/1', 'https://x.com/i/web/status/123/photo/1'],
    ['youtube', `${YOUTUBE}&list=PL123`, YOUTUBE],
    ['youtube', INPUT.url, YOUTUBE],
    ['youtube', 'https://m.youtube.com/shorts/YE7VzlLtp-4', YOUTUBE],
  ];
  for (const [platform, link, expected] of accepted) {
    assert.equal(normalizeSocialVideoUrl(platform, link), expected, `${platform}: ${link}`);
  }
});

test('rejeita URL de outra origem, credenciais, links que não são post e argumentos extras', () => {
  const rejected = [
    ['x', YOUTUBE],
    ['youtube', 'www.youtube.com/watch?v=YE7VzlLtp-4'],
    ['youtube', 'http://www.youtube.com/watch?v=YE7VzlLtp-4'],
    ['youtube', 'https://www.youtube.com.example.org/watch?v=YE7VzlLtp-4'],
    ['youtube', 'https://www.youtube.com:8443/watch?v=YE7VzlLtp-4'],
    ['youtube', 'https://user:secret@www.youtube.com/watch?v=YE7VzlLtp-4'],
    ['youtube', 'https://www.youtube.com/playlist?list=abc'],
    ['instagram', 'https://www.instagram.com/reels/audio/123'],
    ['instagram', 'https://www.instagram.com/share/stories/editor'],
    ['x', 'https://t.co/abc'],
    ['x', 'https://x.com/editor'],
    ['tiktok', 'https://www.tiktok.com/@editor/live'],
    ['youtube', `${YOUTUBE} --exec example`],
  ];
  for (const [platform, link] of rejected) {
    assert.equal(normalizeSocialVideoUrl(platform, link), null, `${platform}: ${link}`);
  }
});

test('resolve compartilhamento oficial do Instagram antes de baixar o post', async () => {
  const links = [];
  let canceledBodies = 0;
  let signal;
  const share = 'https://www.instagram.com/share/reel/_o22CKDyw';
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    fetchImpl: async (url, options) => {
      links.push(url);
      assert.equal(options.redirect, 'manual');
      assert.equal(options.credentials, 'omit');
      assert.equal(options.referrerPolicy, 'no-referrer');
      signal ||= options.signal;
      assert.ok(signal instanceof AbortSignal);
      assert.equal(options.signal, signal);
      const location = links.length === 1 ? '/share/post-token/' : '/reel/Chunk8-jurw/?igsh=tracking';
      const body = new ReadableStream({ cancel: () => { canceledBodies += 1; } });
      return new Response(body, { status: 302, headers: { location } });
    },
    runProcess: async (bin, args, { dir }) => {
      if (bin === '/ffmpeg') {
        await writeFile(args.at(-1), MP4);
      } else {
        assert.deepEqual(args.slice(-2), ['--', 'https://www.instagram.com/reel/Chunk8-jurw/']);
        await writeFile(path.join(dir, 'source.mp4'), MP4);
      }
      return { ok: true };
    },
  });

  assert.deepEqual(await service.fetchMedia({ platform: 'instagram', url: share }), { ok: true, buffer: MP4 });
  assert.deepEqual(links, [share, 'https://www.instagram.com/share/post-token/']);
  assert.equal(canceledBodies, 2);
});

test('interrompe compartilhamentos do Instagram com redirecionamento externo, inválido ou em loop', async () => {
  const input = { platform: 'instagram', url: 'https://www.instagram.com/share/post-token/' };
  const scenarios = [
    { location: 'https://example.org/reel/Chunk8-jurw/', reason: 'unavailable', count: 1 },
    { location: '/accounts/login/', reason: 'unavailable', count: 1 },
    { location: '/share/post-token/', reason: 'unavailable', count: 1 },
    { status: 404, reason: 'unavailable', count: 1 },
    { reason: 'unavailable', count: 4, moreHops: true },
    { reason: 'timeout', count: 1 },
  ];
  for (const { status = 302, location, reason, count, moreHops } of scenarios) {
    let calls = 0;
    let launches = 0;
    const service = createSocialMediaService({
      resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
      fetchImpl: async (url) => {
        calls += 1;
        assert.equal(new URL(url).origin, 'https://www.instagram.com');
        if (reason === 'timeout') throw new DOMException('tempo excedido', 'TimeoutError');
        const target = moreHops ? `/share/hop-${calls}/` : location;
        return new Response(null, { status, headers: target ? { location: target } : {} });
      },
      runProcess: async () => {
        launches += 1;
        return { ok: false, reason: 'unavailable' };
      },
    });
    assert.deepEqual(await service.fetchMedia(input), { ok: false, reason });
    assert.equal(calls, count);
    assert.equal(launches, 0);
  }
});

test('baixa um único vídeo, usa o conversor certo e apaga os arquivos temporários', async () => {
  const dirs = new Set();
  const webp = Buffer.from('RIFF....WEBP');
  let downloaded = 0;
  let encoded = 0;
  const service = createSocialMediaService({
    resolveFfmpeg: async ({ preferred }) => {
      assert.equal(preferred, '/ffmpeg');
      return { path: '/ffmpeg' };
    },
    runProcess: async (bin, args, { dir }) => {
      dirs.add(dir);
      if (bin === '/ffmpeg') {
        encoded += 1;
        assert.ok(args.includes('-protocol_whitelist'));
        assert.ok(args.includes('libx264'));
        assert.ok(args.includes('aac'));
        await writeFile(args.at(-1), MP4);
      } else {
        downloaded += 1;
        assert.deepEqual(args.slice(-2), ['--', YOUTUBE]);
        assert.equal(args[args.indexOf('--use-extractors') + 1], 'youtube');
        assert.ok(args.includes('--ignore-config'));
        assert.ok(args.includes('--no-playlist'));
        assert.ok(args.includes('--no-remote-components'));
        await writeFile(path.join(dir, 'source.mp4'), MP4);
      }
      return { ok: true };
    },
    convertSticker: async (input, { messageType, tempDir }) => {
      assert.equal(messageType, 'video');
      assert.ok(dirs.has(tempDir));
      assert.deepEqual(input, MP4);
      return { buffer: webp };
    },
  });

  assert.deepEqual(await service.fetchMedia({ ...INPUT, ffmpegPath: '/ffmpeg' }), { ok: true, buffer: MP4 });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, ffmpegPath: '/ffmpeg', asSticker: true }), { ok: true, buffer: webp });
  assert.equal(downloaded, 2);
  assert.equal(encoded, 1);
  for (const dir of dirs) await assert.rejects(stat(dir), { code: 'ENOENT' });
});

test('oferta de áudio tenta o seletor comum quando a fonte com som excede o limite', async () => {
  const attempts = [];
  const sticker = Buffer.from('RIFF....WEBP');
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, args, { dir, timeoutMs }) => {
      const formats = args[args.indexOf('--format') + 1];
      attempts.push({ dir, timeoutMs, formats });
      if (attempts.length === 1) {
        await writeFile(path.join(dir, 'source.mp4.part'), MP4);
        return { ok: false, reason: 'too-large' };
      }
      await assert.rejects(stat(attempts[0].dir), { code: 'ENOENT' });
      const output = args[args.indexOf('--output') + 1].replace('%(ext)s', 'mp4');
      await writeFile(path.join(dir, output), MP4);
      return { ok: true };
    },
    convertSticker: async () => ({ buffer: sticker }),
  });
  const result = await service.fetchMedia({ ...INPUT, asSticker: true, offerAudio: true });
  assert.deepEqual(result, { ok: true, buffer: sticker });
  assert.equal(attempts.length, 2);
  assert.match(attempts[0].formats, /^b\[ext=mp4\]/u);
  assert.match(attempts[1].formats, /^bv\[ext=mp4\]/u);
  assert.ok(attempts[1].timeoutMs <= attempts[0].timeoutMs && attempts[0].timeoutMs <= 60_000);
  await assert.rejects(stat(attempts[1].dir), { code: 'ENOENT' });
});

test('CBR por link reutiliza a fonte local validada e mantém a figurinha sem áudio separada', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const webp = Buffer.from('figurinha sem áudio');
  const adaptiveWebp = Buffer.from('figurinha sincronizada');
  const ogg = Buffer.from('áudio sincronizado');
  const downloads = [];
  const analyzed = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, args, { dir }) => {
      const output = args[args.indexOf('--output') + 1].replace('%(ext)s', 'mp4');
      const source = path.join(dir, output);
      downloads.push(source);
      await writeFile(source, MP4);
      return { ok: true };
    },
    convertSticker: async () => ({ buffer: webp }),
    searchAdaptive: async (input, options) => {
      analyzed.push(input);
      assert.equal(input, downloads.at(-1));
      assert.deepEqual(await readFile(input), MP4);
      assert.deepEqual(options, { strategy: 'adaptive-cbr', ffmpegPath: '/ffmpeg', inputFormat: 'mov' });
      return { status: 'ok', best: { webp: adaptiveWebp, ogg, audio: { durationSeconds: 1.6 } } };
    },
  });
  const linkedVideos = [
    { platform: 'tiktok', url: 'https://www.tiktok.com/@editor/video/7106798200794926362' },
    { platform: 'instagram', url: 'https://www.instagram.com/reel/ValidCode/' },
    { platform: 'instagram', url: 'https://www.instagram.com/p/ValidCode/', videoOnly: true, videoOrdinal: 2 },
    { platform: 'x', url: 'https://x.com/editor/status/123/video/1' },
    INPUT,
  ];
  for (const video of linkedVideos) {
    const result = await service.fetchMedia({
      ...video, asSticker: true, offerAudio: true, stickerStrategy: 'adaptive-cbr',
    });
    assert.deepEqual(result, {
      ok: true, buffer: webp, audioStickerBuffer: adaptiveWebp,
      audio: { buffer: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: 1, ptt: false },
    });
    await assert.rejects(stat(downloads.at(-1)), { code: 'ENOENT' });
  }
  assert.equal(downloads.length, linkedVideos.length);
  assert.deepEqual(analyzed, downloads);
  const events = logs.getLogs({ domain: 'adaptive-cbr' }).logs.slice(before);
  assert.deepEqual(events.map(({ details }) => [details.phase, details.route, details.status]), linkedVideos.map(({ platform }) =>
    ['prepare', platform, 'prepared']));
  assert.ok(!JSON.stringify(events).includes(YOUTUBE));
});

test('CBR por link propaga os segundos medidos da figurinha encurtada pelo limite de tamanho', async () => {
  const webp = Buffer.from('figurinha sem áudio');
  const adaptiveWebp = Buffer.from('trecho sincronizado');
  const ogg = Buffer.from('áudio do trecho');
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, _args, { dir }) => {
      await writeFile(path.join(dir, 'source.mp4'), MP4);
      return { ok: true };
    },
    convertSticker: async () => ({ buffer: webp }),
    searchAdaptive: async () => ({
      status: 'ok', sizeLimited: true, sourceDurationSeconds: 30,
      best: { webp: adaptiveWebp, ogg, video: { durationSeconds: 20.255 }, audio: { durationSeconds: 20.255 } },
    }),
  });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true, offerAudio: true, stickerStrategy: 'adaptive-cbr' }), {
    ok: true, buffer: webp, audioStickerBuffer: adaptiveWebp, sizeLimitedSeconds: 20.255,
    audio: { buffer: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: 20, ptt: false },
  });
});

test('CBR por link diferencia vídeo sem áudio de uma conversão com áudio indisponível', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const sticker = Buffer.from('figurinha sem áudio');
  const transportStream = Buffer.alloc(377);
  for (const offset of [0, 188, 376]) transportStream[offset] = 0x47;
  const attempts = [
    { input: MP4, inputFormat: 'mov', code: 'sticker-encode-no-audio' },
    { input: MP4, inputFormat: 'mov', code: 'sticker-encode-audio-silent' },
    { input: MP4, inputFormat: 'mov', stage: 'size-limited-audio', code: 'sticker-encode-audio-silent', audioUnavailable: true },
    { input: transportStream, inputFormat: 'mpegts', code: 'sticker-analysis-deadline', audioUnavailable: true },
    { input: transportStream, inputFormat: 'mpegts', code: 'sticker-analysis-prefix-coverage', audioUnavailable: true },
    { input: transportStream, inputFormat: 'mpegts', code: 'sticker-encode-audio-coverage', audioUnavailable: true },
  ];

  for (const { input, inputFormat, stage, code, audioUnavailable } of attempts) {
    let calls = 0;
    const service = createSocialMediaService({
      resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
      runProcess: async (_bin, _args, { dir }) => {
        await writeFile(path.join(dir, 'source.mp4'), input);
        return { ok: true };
      },
      convertSticker: async () => ({ buffer: sticker }),
      searchAdaptive: async (source, options) => {
        calls += 1;
        assert.equal(options.inputFormat, inputFormat);
        assert.deepEqual(await readFile(source), input);
        return { status: 'no-valid-candidate', attempts: [{ stage, errors: [code] }] };
      },
    });
    assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true, offerAudio: true, stickerStrategy: 'adaptive-cbr' }), {
      ok: true, buffer: sticker, ...(audioUnavailable ? { audioUnavailable } : {}),
    });
    assert.equal(calls, 1);
  }
  assert.deepEqual(logs.getLogs({ domain: 'adaptive-cbr' }).logs.slice(before).map(({ details }) =>
    [details.phase, details.status, details.issues]), attempts.map(({ code }) => ['prepare', 'failed', [code]]));
});

test('CBR por link oferece o par com áudio mesmo quando o conversor comum falha', async () => {
  const webp = Buffer.from('figurinha sincronizada');
  const ogg = Buffer.from('áudio sincronizado');
  let withValidAudio = true;
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, _args, { dir }) => {
      await writeFile(path.join(dir, 'source.mp4'), MP4);
      return { ok: true };
    },
    convertSticker: async () => { throw new Error('timeout'); },
    searchAdaptive: async () => withValidAudio
      ? { status: 'ok', best: { webp, ogg, audio: { durationSeconds: 3.4 } } }
      : { status: 'no-valid-candidate', attempts: [] },
  });
  const options = { ...INPUT, asSticker: true, offerAudio: true, stickerStrategy: 'adaptive-cbr' };
  assert.deepEqual(await service.fetchMedia(options), {
    ok: true, buffer: null, audioStickerBuffer: webp,
    audio: { buffer: ogg, mimetype: 'audio/ogg; codecs=opus', seconds: 3, ptt: false },
  });
  withValidAudio = false;
  assert.deepEqual(await service.fetchMedia(options), { ok: false, reason: 'timeout' });
});

test('CBR por link exige figurinha com oferta de áudio, configuração ativa e contêiner permitido', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const sticker = Buffer.from('figurinha sem áudio');
  let input = MP4;
  let calls = 0;
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (bin, args, { dir }) => {
      const output = bin === '/ffmpeg' ? args.at(-1) : path.join(dir, 'source.mp4');
      await writeFile(output, input);
      return { ok: true };
    },
    convertSticker: async () => ({ buffer: sticker }),
    searchAdaptive: async () => {
      calls += 1;
      throw new Error('unexpected adaptive search');
    },
  });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true, offerAudio: true }), { ok: true, buffer: sticker });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true, stickerStrategy: 'adaptive-cbr' }), { ok: true, buffer: sticker });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, offerAudio: true, stickerStrategy: 'adaptive-cbr' }), { ok: true, buffer: MP4 });
  input = Buffer.from('GIF89a');
  assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true, offerAudio: true, stickerStrategy: 'adaptive-cbr' }), {
    ok: false, reason: 'unavailable',
  });
  assert.equal(calls, 0);
  assert.equal(logs.getLogs({ domain: 'adaptive-cbr' }).total, before);
});

test('limita apenas figurinhas e entrega vídeos grandes em disco até terminar o envio', async () => {
  const dirs = [];
  const size = 25 * 1024 * 1024;
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, args, { dir, diskLimit }) => {
      dirs.push(dir);
      const sticker = args.includes('--max-filesize');
      if (!sticker) assert.equal(diskLimit, Infinity);
      const file = args.includes('--output') ? path.join(dir, 'source.mp4') : args.at(-1);
      await writeFile(file, MP4);
      await truncate(file, size);
      return { ok: true };
    },
  });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, asSticker: true }), { ok: false, reason: 'too-large' });
  for (const request of [
    INPUT,
    { platform: 'x', url: 'https://x.com/editor/status/123/video/1' },
    { platform: 'instagram', url: 'https://www.instagram.com/reel/Dg8JNrwyXWE/' },
    { platform: 'tiktok', url: 'https://www.tiktok.com/@editor/video/7106798200794926362' },
  ]) {
    const result = await service.fetchMedia(request, async ({ url }) => {
      assert.equal((await stat(url)).size, size);
    });
    assert.deepEqual(result, { ok: true, delivered: true });
  }
  assert.deepEqual(await service.fetchMedia(INPUT, async () => { throw new Error('offline'); }),
    { ok: false, reason: 'send-failed' });
  assert.equal(dirs.length, 11);
  for (const dir of dirs) await assert.rejects(stat(dir), { code: 'ENOENT' });
});

test('mantém o limite concorrente durante todo o trabalho e retorna falhas por código', async () => {
  let releaseDownloads;
  const pendingDownloads = new Promise((resolve) => {
    releaseDownloads = resolve;
  });
  const dirs = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, _args, { dir }) => {
      dirs.push(dir);
      await pendingDownloads;
      return { ok: false, reason: 'timeout' };
    },
  });
  const jobs = Array.from({ length: 8 }, () => service.fetchMedia(INPUT));
  assert.deepEqual(await service.fetchMedia(INPUT), { ok: false, reason: 'busy' });
  assert.deepEqual(await service.fetchMedia({ ...INPUT, platform: 'x' }), { ok: false, reason: 'invalid-link' });
  releaseDownloads();
  assert.deepEqual(await Promise.all(jobs), jobs.map(() => ({ ok: false, reason: 'timeout' })));
  assert.equal(dirs.length, 8);
  for (const dir of dirs) await assert.rejects(stat(dir), { code: 'ENOENT' });
});

test('baixa as primeiras 20 fotos válidas do TikTok em ordem e deduplica URLs', async () => {
  const red = await colorImage('#ff0000');
  const blue = await colorImage('#0000ff');
  const photoPost = 'https://www.tiktok.com/@editor/photo/7106798200794926362';
  const photoUrl = (index) => `https://p16-sign.tiktokcdn-${index ? 'us' : 'eu'}.com/tos/${index}.jpeg`;
  const links = Array.from({ length: 21 }, (_, index) => photoUrl(index));
  const downloaded = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => assert.fail('fotos não dependem de FFmpeg'),
    runProcess: async (_bin, args, options) => {
      assert.ok(options.captureOutput);
      assert.ok(args.includes('extractor.tiktok.videos=false'));
      assert.equal(args[args.indexOf('--retries') + 1], '1');
      assert.equal(options.timeoutMs, 12_000);
      assert.deepEqual(args.slice(-2), ['--', photoPost]);
      return { ok: true, stdout: [links[0], links[0], 'https://example.org/photo.jpg', ...links.slice(1)].join('\n') };
    },
    fetchImpl: async (url, { credentials, redirect }) => {
      assert.equal(credentials, 'omit');
      assert.equal(redirect, 'manual');
      downloaded.push(url);
      return new Response(url === photoUrl(0) ? red : blue, { headers: { 'content-type': 'image/png' } });
    },
  });

  const result = await service.fetchMedia({ platform: 'tiktok', url: photoPost, asSticker: true });
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.deepEqual(downloaded, links.slice(0, 20));
  assert.equal(result.images.length, 20);
  const first = await sharp(result.images[0]).raw().toBuffer();
  const second = await sharp(result.images[1]).raw().toBuffer();
  assert.ok(first[0] > first[2]);
  assert.ok(second[0] < second[2]);
  assert.equal((await sharp(result.images[0]).metadata()).format, 'jpeg');
});

test('resolve link curto do TikTok como foto e bloqueia destino do CDN fora da rede', async () => {
  const valid = 'https://p16-sign.tiktokcdn.com/tos/photo.jpeg';
  const requested = [];
  const service = createSocialMediaService({
    runProcess: async (_bin, args) => {
      assert.equal(args.at(-1), 'https://www.tiktok.com/@editor/photo/7106798200794926362');
      return { ok: true, stdout: valid };
    },
    fetchImpl: async (url) => {
      const destination = url === 'https://vm.tiktok.com/ZTR45GpSF/'
        ? 'https://www.tiktok.com/@editor/photo/7106798200794926362'
        : 'https://example.org/photo.jpeg';
      requested.push(url);
      return new Response(null, { status: 302, headers: { location: destination } });
    },
  });
  const share = 'https://vm.tiktok.com/ZTR45GpSF/';
  assert.deepEqual(await service.fetchMedia({ platform: 'tiktok', url: share }), { ok: false, reason: 'unavailable' });
  assert.deepEqual(requested, [share, valid]);
});

test('prepara fotos do TikTok em lotes limitados e mantém a ordem mesmo com respostas fora de ordem', async () => {
  const image = await colorImage('#ff0000');
  const links = Array.from({ length: 4 }, (_, index) => `https://p16-sign.tiktokcdn.com/tos/${index}.jpeg`);
  const requested = [];
  const responded = [];
  let notifyFirstRequest;
  const firstRequested = new Promise((resolve) => { notifyFirstRequest = resolve; });
  let releaseFirstResponse;
  const firstResponse = new Promise((resolve) => { releaseFirstResponse = resolve; });
  const service = createSocialMediaService({
    runProcess: async () => ({ ok: true, stdout: links.join('\n') }),
    fetchImpl: async (url) => {
      const index = links.indexOf(url);
      requested.push(index);
      if (index === 0) {
        notifyFirstRequest();
        await firstResponse;
      }
      responded.push(index);
      if (index === 2) return new Response(null, { status: 404 });
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });

  const download = service.fetchMedia({ platform: 'tiktok', url: 'https://www.tiktok.com/@editor/photo/7106798200794926362' });
  await Promise.race([firstRequested, download]);
  const firstBatch = [...requested];
  releaseFirstResponse();
  const result = await download;

  assert.deepEqual(firstBatch, [0, 1, 2]);
  assert.deepEqual(responded, [1, 2, 0, 3]);
  assert.equal(result.ok, true);
  assert.equal(result.truncated, true);
  assert.deepEqual(result.imageOrdinals, [1, 2, 4]);
});

test('tenta a galeria quando um link do TikTok com caminho de vídeo aponta para fotos', async () => {
  const image = await colorImage('#ff0000');
  const attempts = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, _args, { captureOutput }) => {
      attempts.push(Boolean(captureOutput));
      return captureOutput
        ? { ok: true, stdout: 'https://p16-sign.tiktokcdn.com/tos/photo.jpeg' }
        : { ok: false, reason: 'unavailable' };
    },
    fetchImpl: async () => new Response(image, { headers: { 'content-type': 'image/png' } }),
  });
  const url = 'https://www.tiktok.com/@editor/video/7106798200794926362';
  const result = await service.fetchMedia({ platform: 'tiktok', url });
  assert.equal(result.ok, true);
  assert.equal(result.images.length, 1);
  assert.deepEqual(attempts, [false, true]);
});

test('preserva as posições da primeira e terceira foto quando a segunda passa do limite', async () => {
  const image = await colorImage('#ff0000');
  const large = 'https://pbs.twimg.com/media/large.jpg';
  const first = 'https://pbs.twimg.com/media/first.jpg';
  const third = 'https://pbs.twimg.com/media/third.jpg';
  let canceled = false;
  const service = createSocialMediaService({
    runProcess: async () => ({ ok: true, stdout: `${first}\n${large}\n${third}` }),
    fetchImpl: async (url) => {
      if (url === large) {
        if (canceled) return new Response(Buffer.concat([image, Buffer.alloc(9 * 1024 * 1024)]), {
          headers: { 'content-type': 'image/png' },
        });
        const body = new ReadableStream({ cancel() { canceled = true; } });
        const headers = { 'content-type': 'image/jpeg', 'content-length': String(9 * 1024 * 1024) };
        return new Response(body, { headers });
      }
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });
  const request = { platform: 'x', url: 'https://x.com/editor/status/123/photo/1' };
  const result = await service.fetchMedia({ ...request, asSticker: true });
  assert.equal(result.ok, true);
  assert.equal(result.images.length, 2);
  assert.deepEqual(result.imageOrdinals, [1, 3]);
  assert.equal(result.truncated, true);
  assert.equal(canceled, true);
  const ordinary = await service.fetchMedia(request);
  assert.deepEqual(ordinary.imageOrdinals, [1, 2, 3]);
});

test('ignora metadados do provedor sem renumerar fotos rejeitadas, duplicadas ou indisponíveis', async () => {
  const image = await colorImage('#ff0000');
  const first = 'https://pbs.twimg.com/media/first.jpg';
  const unavailable = 'https://pbs.twimg.com/media/missing.jpg';
  const foreign = 'https://example.org/photo.jpg';
  const fifth = 'https://pbs.twimg.com/media/fifth.jpg';
  const requested = [];
  const service = createSocialMediaService({
    runProcess: async () => ({ ok: true, stdout: [first, '', unavailable, foreign, `| ${fifth}`, first, fifth].join('\n') }),
    fetchImpl: async (url) => {
      requested.push(url);
      if (url === unavailable) return new Response(null, { status: 404 });
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });
  const result = await service.fetchMedia({ platform: 'x', url: 'https://x.com/editor/status/123/photo/1' });
  assert.equal(result.ok, true);
  assert.deepEqual(result.imageOrdinals, [1, 5]);
  assert.ok(requested[0].startsWith('https://cdn.syndication.twimg.com/tweet-result?id=123&'));
  assert.deepEqual(requested.slice(1), [first, unavailable, fifth]);
  assert.equal(result.truncated, true);
});

test('usa metadados da galeria pública do Instagram e ignora vídeos do carrossel', async () => {
  const image = await colorImage('#ff0000');
  const hd = 'https://scontent.example.cdninstagram.com/v/t51.29350-15/a.jpg';
  const second = 'https://scontent-iad3-1.xx.fbcdn.net/v/t51.29350-15/b.jpg';
  const photo = (url) => ({ media_type: 1, image_versions2: { candidates: [{ url }] } });
  const post = {
    code: 'ValidCode', media_type: 8,
    carousel_media: [photo(hd), { ...photo(hd), media_type: 2 }, photo(second)],
  };
  const script = (node) => `<script data-sjs type="application/json">${JSON.stringify({ __bbox: { result: { data: {
    xig_polaris_media: { if_not_gated_logged_out: node },
  } } } })}</script>`;
  const calls = [];
  let launches = 0;
  const service = createSocialMediaService({
    loadInstagramPage: async (url) => {
      assert.equal(url, 'https://www.instagram.com/p/ValidCode/');
      return `${script({ ...photo(second), code: 'OtherCode' })}${script(post)}`;
    },
    runProcess: async () => {
      launches += 1;
      return { ok: false, reason: 'unavailable' };
    },
    fetchImpl: async (url) => {
      calls.push(url);
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });
  const result = await service.fetchMedia({ platform: 'instagram', url: 'https://instagram.com/p/ValidCode/' });
  assert.equal(result.ok, true);
  assert.equal(result.images.length, 2);
  assert.deepEqual(result.imageOrdinals, [1, 3]);
  assert.equal(result.hasVideo, true);
  assert.equal(result.videoOrdinal, 2);
  assert.equal(result.truncated, false);
  assert.equal(launches, 0);
  assert.deepEqual(calls, [hd, second]);
});

test('aceita fotos do Instagram servidas por hosts instagram.*.fbcdn.net sem abrir o allowlist do CDN', async () => {
  const image = await colorImage('#ff0000');
  const native = 'https://instagram.frec15-1.fna.fbcdn.net/v/t51.82787-15/942255668_1_n.webp?stp=dst-jpg&_nc_ht=instagram.frec15-1.fna.fbcdn.net';
  const foreign = 'https://cdn.example.org/v/t51.82787-15/942255668_2_n.webp';
  const wrongPath = 'https://instagram.frec15-1.fna.fbcdn.net/media/942255668_3_n.webp';
  const wrongExtension = 'https://instagram.frec15-1.fna.fbcdn.net/v/t51.82787-15/942255668_4_n.mp4';
  const photo = (urls) => ({ media_type: 1, image_versions2: { candidates: urls.map((url) => ({ url })) } });
  const post = {
    code: 'ValidCode',
    media_type: 8,
    carousel_media: [photo([wrongExtension, native]), photo([foreign]), photo([wrongPath])],
  };
  const script = (node) => `<script data-sjs type="application/json">${JSON.stringify({ __bbox: { result: { data: {
    xig_polaris_media: { if_not_gated_logged_out: node },
  } } } })}</script>`;
  const calls = [];
  let launches = 0;
  const service = createSocialMediaService({
    loadInstagramPage: async () => script(post),
    runProcess: async () => {
      launches += 1;
      return { ok: false, reason: 'unavailable' };
    },
    fetchImpl: async (url) => {
      calls.push(url);
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });
  const result = await service.fetchMedia({ platform: 'instagram', url: 'https://www.instagram.com/p/ValidCode/' });
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [native]);
  assert.deepEqual(result.imageOrdinals, [1]);
  assert.equal(result.truncated, true);
  assert.equal(launches, 0);
});

test('busca só o vídeo do carrossel do Instagram e cobre listas com ou sem as fotos', async () => {
  const url = 'https://www.instagram.com/p/ValidCode/';
  for (const filteredPlaylist of [false, true]) {
    const items = [];
    const service = createSocialMediaService({
      loadInstagramPage: async () => assert.fail('posição confirmada já foi enviada'),
      fetchImpl: async () => assert.fail('fotos não devem ser baixadas'),
      resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
      runProcess: async (bin, args, { dir, captureOutput }) => {
        assert.ok(!captureOutput);
        if (bin === '/ffmpeg') {
          const sourceName = filteredPlaylist ? 'fallback-source.mp4' : 'source.mp4';
          assert.equal(args[args.indexOf('-i') + 1], path.join(dir, sourceName));
          await writeFile(args.at(-1), MP4);
        } else {
          assert.equal(args.at(-1), url);
          const item = args[args.indexOf('--playlist-items') + 1];
          items.push(item);
          if (filteredPlaylist && item === '2') return { ok: true };
          const output = args[args.indexOf('--output') + 1].replace('%(ext)s', 'mp4');
          await writeFile(path.join(dir, output), MP4);
        }
        return { ok: true };
      },
    });
    const result = await service.fetchMedia({ platform: 'instagram', url, videoOnly: true, videoOrdinal: 2 });
    assert.deepEqual(result, { ok: true, buffer: MP4 });
    assert.deepEqual(items, filteredPlaylist ? ['2', '1'] : ['2']);
  }
});

test('usa URL nativa do X para fotos e mantém o índice explícito do vídeo', async () => {
  const image = await colorImage('#ff0000');
  const choices = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    runProcess: async (_bin, args, { captureOutput }) => {
      choices.push([Boolean(captureOutput), args.at(-1)]);
      return captureOutput
        ? { ok: true, stdout: 'https://pbs.twimg.com/media/photo?format=jpg&name=orig' }
        : { ok: false, reason: 'unavailable' };
    },
    fetchImpl: async () => new Response(image, { headers: { 'content-type': 'image/png' } }),
  });
  const photo = await service.fetchMedia({ platform: 'x', url: 'https://x.com/editor/status/123/photo/1' });
  const video = await service.fetchMedia({ platform: 'x', url: 'https://x.com/editor/status/123/video/2' });
  const plain = await service.fetchMedia({ platform: 'x', url: 'https://x.com/editor/status/123' });
  assert.equal(photo.ok, true);
  assert.deepEqual(video, { ok: false, reason: 'unavailable' });
  assert.equal(plain.ok, true);
  assert.deepEqual(choices, [
    [true, 'https://x.com/i/web/status/123'],
    [false, 'https://x.com/i/web/status/123/video/2'],
    [true, 'https://x.com/i/web/status/123'],
  ]);
});

test('figx recognizes a shared status as an album before invoking video tools', async () => {
  const image = await colorImage('#ff0000');
  const id = '2132249041341739149';
  const calls = [];
  const service = createSocialMediaService({
    runProcess: async () => { throw new Error('unexpected downloader'); },
    fetchImpl: async (url) => {
      calls.push(url);
      if (url.startsWith('https://cdn.syndication.twimg.com/tweet-result?id=' + id + '&')) {
        return Response.json({ id_str: id, mediaDetails: Array.from({ length: 20 }, (_, name) => ({
          type: 'photo', media_url_https: 'https://pbs.twimg.com/media/' + name + '.jpg',
        })) });
      }
      return new Response(image, { headers: { 'content-type': 'image/png' } });
    },
  });
  const result = await service.fetchMedia({ platform: 'x', asSticker: true,
    url: 'https://x.com/bunthebunnymeme/status/2132249041341739149?a=qOkIcX-phXiRmHgzXjE&s=20' });
  assert.deepEqual(result.imageOrdinals, Array.from({ length: 20 }, (_, i) => i + 1));
  assert.equal(result.images.length, 20);
  assert.equal(result.truncated, false);
  assert.equal(calls.length, 21);
});

test('figinsta recovers audio after adaptive failure only when the measured clip matches', async t => {
  const { resolveFfmpegBinary } = await import('../utils/ffmpegBinary.js');
  const { path: ffmpeg } = await resolveFfmpegBinary({});
  if (!ffmpeg) return t.skip('FFmpeg unavailable');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const run = promisify(execFile);
  const { measureWebpAnimationDuration } = await import('../fun/utils/stickerConvert.js');
  const { measureOggOpusDuration } = await import('../fun/utils/videoAudioTrack.js');
  for (const duration of [2, 1]) {
    const service = createSocialMediaService({
      searchAdaptive: async () => ({ stopReason: 'deadline', attempts: [] }),
      runProcess: async (bin, args, { dir }) => {
        if (args.includes('--use-extractors')) {
          await run(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=96x96:rate=15:duration=2',
            '-f', 'lavfi', '-i', 'sine=frequency=440:duration=' + duration,
            '-c:v', 'mpeg4', '-c:a', 'aac', path.join(dir, 'source.mp4')]);
        } else await run(bin, args);
        return { ok: true };
      },
    });
    const result = await service.fetchMedia({ platform: 'instagram', asSticker: true, offerAudio: true,
      stickerStrategy: 'adaptive-cbr', url: 'https://www.instagram.com/reel/Dg8JNrwyXWE/?jplx=MXg5ZXd1NTJ5a2V1cQ==' });
    assert.equal(result.ok, true, result.reason);
    if (duration === 2) {
      assert.ok(result.audio);
      assert.ok(Math.abs(measureOggOpusDuration(result.audio.buffer) - measureWebpAnimationDuration(result.buffer)) <= 0.1);
    } else {
      assert.equal(result.audioUnavailable, true);
      assert.equal(result.audio, undefined);
    }
  }
});
test('Instagram identifica restrição etária antes de repetir o download sem áudio', async () => {
  const url = 'https://www.instagram.com/share/BAeYZgqJCz';
  const reel = 'https://www.instagram.com/reel/DgiPrt_hRFY/';
  const calls = [];
  const service = createSocialMediaService({
    resolveFfmpeg: async () => ({ path: '/ffmpeg' }),
    fetchImpl: async () => new Response(null, { status: 302, headers: { location: reel + '?bqrl=test' } }),
    runProcess: async (_, args) => {
      calls.push(args.at(-1));
      return { ok: false, reason: 'unavailable' };
    },
    loadInstagramPage: async target => target === reel ? 'Menores de 16 não podem ver este conteúdo' : '',
  });
  assert.deepEqual(await service.fetchMedia({ platform: 'instagram', url, asSticker: true, offerAudio: true }),
    { ok: false, reason: 'instagram-age-restricted' });
  assert.deepEqual(calls, [reel]);
});
