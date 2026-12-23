import { spawn } from 'node:child_process';
import { lstat, mkdtemp, open, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { resolveFfmpegBinary } from '../../utils/ffmpegBinary.js';
import { searchAdaptiveCbr } from '../utils/stickerAdaptiveCbr.js';
import { STICKER_LIMITS } from '../utils/stickerLimits.js';
import { convertToSticker, measureWebpAnimationDuration } from '../utils/stickerConvert.js';
import { recordStickerCbrPreparation } from '../utils/stickerCbrMetrics.js';
import { resolveSocialDownloaderBinary } from '../utils/socialDownloaderBinary.js';
import { AUDIO_STICKER_MIMETYPE, extractAudioTrack, localVideoInputArgs, MAX_AUDIO_STICKER_SECONDS, MIN_AUDIO_STICKER_SECONDS } from '../utils/videoAudioTrack.js';
import { createSocialPhotoService, requestInstagramPage } from './socialPhotoService.js';

const MEDIA_IDLE_MS = 180_000;
const STICKER_SOURCE_LIMIT = 12 * 1024 * 1024;
const JOB_LIMIT = 4;
const WAIT_LIMIT = 4;
const DOWNLOAD_TIMEOUT_MS = 60_000;
const CONVERSION_TIMEOUT_MS = 45_000;
const AUDIO_TIMEOUT_MS = 15_000;
const INSTAGRAM_SHARE_TIMEOUT_MS = 5_000;
const INSTAGRAM_SHARE_HOPS = 4;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const EXTRACTORS = new Map([
  ['tiktok', 'tiktok,vm\\.tiktok'],
  ['instagram', 'instagram'],
  ['x', 'twitter'],
  ['youtube', 'youtube'],
]);
const TIKTOK_HOSTS = new Set(['tiktok.com', 'www.tiktok.com', 'm.tiktok.com']);
const INSTAGRAM_HOSTS = new Set(['instagram.com', 'www.instagram.com', 'm.instagram.com']);
const X_HOSTS = new Set([
  'x.com', 'www.x.com', 'm.x.com', 'mobile.x.com',
  'twitter.com', 'www.twitter.com', 'm.twitter.com', 'mobile.twitter.com',
]);
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com']);
const YOUTUBE_ID = /^[\w-]{11}$/u;

export function normalizeSocialVideoUrl(platform, input) {
  if (typeof input !== 'string' || input.length > 2_048 || /[\s\\\u0000-\u001f\u007f]/u.test(input)) {
    return null;
  }
  let url;
  try {
    url = new URL(input);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  const { hostname, pathname } = url;

  switch (platform) {
    case 'tiktok': {
      if (hostname === 'vm.tiktok.com' || hostname === 'vt.tiktok.com') {
        return /^\/\w{1,32}\/?$/u.test(pathname) ? `${url.origin}${pathname}` : null;
      }
      if (!TIKTOK_HOSTS.has(hostname)) return null;
      return /^\/(?:@[\w.-]{1,40}\/(?:video|photo)\/\d{1,24}|t\/\w{1,32})\/?$/u.test(pathname)
        ? `https://www.tiktok.com${pathname}`
        : null;
    }
    case 'instagram': {
      if (!INSTAGRAM_HOSTS.has(hostname)) return null;
      if (pathname.startsWith('/share/')) {
        return /^\/share\/(?:(?:p|reel)\/)?[\w-]{1,64}\/?$/u.test(pathname)
          ? `${url.origin}${pathname}`
          : null;
      }
      const post = pathname.match(/^\/(?:[\w.]{1,30}\/)?(p|reels?|tv)\/([\w-]{1,32})\/?$/u);
      return post ? `https://www.instagram.com/${post[1]}/${post[2]}/` : null;
    }
    case 'x': {
      if (!X_HOSTS.has(hostname)) return null;
      const post = pathname.match(/^\/(?:[\w]{1,15}\/status|i\/web\/status|statuses)\/(\d{1,24})(?:\/(video|photo)\/([1-9]|1\d|20))?\/?$/u);
      if (!post) return null;
      const mediaPath = post[2] ? `/${post[2]}/${post[3]}` : '';
      return `https://x.com/i/web/status/${post[1]}${mediaPath}`;
    }
    case 'youtube': {
      let id = '';
      if (hostname === 'youtu.be') {
        id = pathname.match(/^\/([\w-]{11})\/?$/u)?.[1];
      } else if (YOUTUBE_HOSTS.has(hostname)) {
        id = /^\/watch\/?$/u.test(pathname)
          ? url.searchParams.get('v')
          : pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})\/?$/u)?.[1];
      }
      return id && YOUTUBE_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
    }
    default:
      return null;
  }
}

function isInstagramShareUrl(url) {
  return new URL(url).pathname.startsWith('/share/');
}

function isTikTokShareUrl(url) {
  const { hostname, pathname } = new URL(url);
  return hostname === 'vm.tiktok.com' || hostname === 'vt.tiktok.com' || pathname.startsWith('/t/');
}

async function resolveShareUrl(platform, url, isShare, fetchImpl, method = 'HEAD') {
  const signal = AbortSignal.timeout(INSTAGRAM_SHARE_TIMEOUT_MS);
  const visited = new Set();
  let current = url;

  for (let attempt = 0; attempt < INSTAGRAM_SHARE_HOPS; attempt++) {
    if (visited.has(current)) return null;
    visited.add(current);

    const response = await fetchImpl(current, {
      ...(platform === 'tiktok' ? { method, headers: { 'user-agent': 'facebookexternalhit/1.1' } } : {}),
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal,
    });
    await response.body?.cancel();
    if (!REDIRECT_STATUS_CODES.has(response.status)) return null;
    const location = response.headers.get('location');
    if (!location) return null;

    const next = normalizeSocialVideoUrl(platform, new URL(location, current).href);
    if (!next || !isShare(next)) return next;
    current = next;
  }

  return null;
}

function mediaEnvironment(dir) {
  const systemKeys = /^(?:PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|LANG|LC_.*|SSL_CERT_FILE|SSL_CERT_DIR)$/iu;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => systemKeys.test(key)));
  return { ...env, TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir, PYTHONNOUSERSITE: '1' };
}

function stopProcessTree(child) {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const root = process.env.SystemRoot || 'C:\\Windows';
    const killer = spawn(path.join(root, 'System32', 'taskkill.exe'), ['/pid', String(child.pid), '/t', '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.once('error', () => child.kill('SIGKILL'));
    killer.once('close', (code) => {
      if (code !== 0) child.kill('SIGKILL');
    });
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
}

async function workspaceBytes(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const sizes = await Promise.all(entries.filter((entry) => entry.isFile()).map(async (entry) => {
    try {
      return (await lstat(path.join(dir, entry.name))).size;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      return 0;
    }
  }));
  return sizes.reduce((total, size) => total + size, 0);
}

function runMediaProcess(binary, args, { dir, timeoutMs, diskLimit, captureOutput = false }) {
  return new Promise((resolve) => {
    const child = spawn(binary, args, {
      cwd: dir,
      detached: process.platform !== 'win32',
      env: mediaEnvironment(dir),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let reason = '';
    let sawSizeLimit = false;
    let outputTail = '';
    let checking = false;
    let lastBytes = 0;
    let closed = false;
    let stdoutSize = 0;
    let stderrSize = 0;
    const stdoutChunks = [];
    const stop = (why) => {
      if (reason || closed) return;
      reason = why;
      stopProcessTree(child);
    };
    const deadline = setTimeout(() => stop('timeout'), timeoutMs);
    const diskCheck = setInterval(async () => {
      if (checking || reason) return;
      checking = true;
      try {
        const bytes = await workspaceBytes(dir);
        if (!closed && diskLimit === Infinity && bytes !== lastBytes) deadline.refresh();
        lastBytes = bytes;
        if (bytes > diskLimit) stop('too-large');
      } catch {
        stop('unavailable');
      } finally {
        checking = false;
      }
    }, diskLimit === Infinity ? 2000 : 250);
    const checkOutput = (chunk) => {
      const output = `${outputTail}${chunk}`;
      sawSizeLimit ||= /file is larger than max-filesize/iu.test(output);
      outputTail = output.slice(-100);
    };
    child.stdout.on('data', (chunk) => {
      if (!captureOutput) return checkOutput(chunk);
      stdoutSize += chunk.length;
      if (stdoutSize > 192 * 1024) stop('unavailable');
      else stdoutChunks.push(chunk);
    });
    child.stderr.on('data', (chunk) => {
      if (!captureOutput) return checkOutput(chunk);
      stderrSize += chunk.length;
      if (stderrSize > 64 * 1024) stop('unavailable');
    });
    child.once('error', (error) => {
      reason ||= error?.code === 'ENOENT' || error?.code === 'EACCES' ? 'dependency-missing' : 'unavailable';
    });
    child.once('close', (code) => {
      closed = true;
      clearTimeout(deadline);
      clearInterval(diskCheck);
      if (reason) resolve({ ok: false, reason });
      else if (sawSizeLimit) resolve({ ok: false, reason: 'too-large' });
      else if (code === 0) resolve(captureOutput ? { ok: true, stdout: Buffer.concat(stdoutChunks).toString('utf8') } : { ok: true });
      else resolve({ ok: false, reason: 'unavailable' });
    });
  });
}

function downloaderArgs({ platform, url, asSticker, offerAudio, ffmpeg, limit, playlistItem = 1, sourceName = 'source' }) {
  const mp4 = '[ext=mp4][protocol=https]';
  const hlsMp4 = '[ext=mp4][protocol=m3u8_native]';
  const audioM4a = 'ba[ext=m4a][protocol=https]';
  let formats = `b${mp4}/bv${mp4}+${audioM4a}/b${hlsMp4}`;
  if (asSticker) {
    formats = `bv${mp4}/b${mp4}/bv${hlsMp4}/b${hlsMp4}`;
    if (offerAudio) {
      // Prefer sources that fit the sticker budget with audio, keeping the regular selector as fallback.
      const sizeFilter = (bytes) => `[filesize<=?${bytes}][filesize_approx<=?${bytes}]`;
      const audioBudget = 2 * 1024 * 1024;
      const separateTracks = `bv${mp4}${sizeFilter(limit - audioBudget)}+${audioM4a}${sizeFilter(audioBudget)}`;
      formats = `b${mp4}${sizeFilter(limit)}/${separateTracks}/b${hlsMp4}${sizeFilter(limit)}/${formats}`;
    }
  }
  const args = [
    '--ignore-config', '--no-plugin-dirs', '--no-cache-dir', '--no-remote-components',
    '--no-js-runtimes', '--default-search', 'error', '--use-extractors', EXTRACTORS.get(platform),
    '--no-playlist', '--playlist-items', String(playlistItem), '--match-filters', '!is_live & !is_upcoming',
    '--no-progress', '--abort-on-error', '--socket-timeout', '12', '--retries', '1', '--fragment-retries', '1',
    '--extractor-retries', '1', ...(asSticker ? ['--limit-rate', '4M', '--max-filesize', String(limit)] : []),
    '--ffmpeg-location', ffmpeg, '--fixup', 'never', '--merge-output-format', 'mp4',
    '--postprocessor-args', 'Merger+ffmpeg_i:-protocol_whitelist file -format_whitelist mov -enable_drefs 0 -use_absolute_path 0',
    '--format', formats, '--format-sort', asSticker ? '+size,res:360,vcodec:h264' : 'res:720,+size,vcodec:h264',
    '--output', `${sourceName}.%(ext)s`,
  ];
  if (platform === 'youtube') args.push('--js-runtimes', `node:${process.execPath}`);
  return [...args, '--', url];
}

async function checkFile(filePath, limit = Infinity) {
  const stat = await lstat(filePath);
  if (!stat.isFile() || stat.size === 0) throw new Error('unavailable');
  if (stat.size > limit) throw new Error('too-large');
}

async function readVideoHeader(filePath) {
  await checkFile(filePath);
  const file = await open(filePath, 'r');
  try {
    // MP4 signature or three MPEG-TS sync bytes.
    const { buffer, bytesRead } = await file.read(Buffer.alloc(377), 0, 377, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

function validatedVideoOrdinal(value) {
  return Number.isInteger(value) && value > 0 && value <= 100 ? value : 0;
}

export function createSocialMediaService({
  runProcess = runMediaProcess,
  resolveFfmpeg = resolveFfmpegBinary,
  convertSticker = convertToSticker,
  searchAdaptive = searchAdaptiveCbr,
  fetchImpl = globalThis.fetch,
  loadInstagramPage = requestInstagramPage,
} = {}) {
  let activeJobs = 0;
  const waiting = [];
  const { fetchPhotos, inspectInstagramPost } = createSocialPhotoService({ runProcess, fetchImpl, loadInstagramPage });

  async function fetchMedia({
    platform, url, asSticker = false, offerAudio = false, stickerStrategy, ffmpegPath = '',
    videoOnly = false, videoOrdinal = 0,
  }, sendVideoFile) {
    const canonicalUrl = normalizeSocialVideoUrl(platform, url);
    if (!canonicalUrl) return { ok: false, reason: 'invalid-link' };
    if (activeJobs < JOB_LIMIT) {
      activeJobs += 1;
    } else {
      if (waiting.length >= WAIT_LIMIT) return { ok: false, reason: 'busy' };
      await new Promise((resolve) => waiting.push(resolve));
    }
    let dir;
    try {
      let downloadUrl = canonicalUrl;
      if (platform === 'instagram' && isInstagramShareUrl(canonicalUrl)) {
        downloadUrl = await resolveShareUrl(platform, canonicalUrl, isInstagramShareUrl, fetchImpl);
      } else if (platform === 'tiktok' && isTikTokShareUrl(canonicalUrl)) {
        downloadUrl = await resolveShareUrl(platform, canonicalUrl, isTikTokShareUrl, fetchImpl).catch(() => null) || canonicalUrl;
      }
      if (!downloadUrl) return { ok: false, reason: 'unavailable' };

      const limit = asSticker ? STICKER_SOURCE_LIMIT : Infinity;
      const wantAudio = asSticker === true && offerAudio === true;
      const useAdaptive = wantAudio && stickerStrategy === 'adaptive-cbr';
      dir = await mkdtemp(path.join(os.tmpdir(), 'fun-social-'));
      const { pathname } = new URL(downloadUrl);
      const explicitPhoto = (platform === 'tiktok' && pathname.includes('/photo/'))
        || (platform === 'x' && pathname.includes('/photo/'));
      const skipPhotos = videoOnly === true;
      if (explicitPhoto && skipPhotos) return { ok: false, reason: 'unavailable' };
      const instagramPost = platform === 'instagram' && pathname.startsWith('/p/');
      const xStatus = platform === 'x' && !pathname.includes('/video/');
      const photoUrl = xStatus ? downloadUrl.replace(/\/photo\/\d+$/u, '') : downloadUrl;
      const canFallbackToPhotos = !skipPhotos && platform === 'tiktok';
      const fetchFallbackPhotos = async () => {
        let fallbackUrl = photoUrl;
        if (platform === 'tiktok' && isTikTokShareUrl(photoUrl)) {
          fallbackUrl = await resolveShareUrl(platform, photoUrl, isTikTokShareUrl, fetchImpl, 'GET').catch(() => null) || photoUrl;
        }
        return fetchPhotos({ platform, url: fallbackUrl, dir, asSticker });
      };
      const photoAttempt = !skipPhotos && (explicitPhoto || instagramPost || xStatus)
        ? await fetchPhotos({ platform, url: photoUrl, dir, asSticker })
        : null;
      if (photoAttempt?.ok || explicitPhoto) return photoAttempt;

      const { path: ffmpeg } = await resolveFfmpeg({ preferred: ffmpegPath });
      if (!ffmpeg) {
        if (canFallbackToPhotos) {
          const photos = await fetchFallbackPhotos();
          if (photos.ok || photos.reason !== 'unavailable') return photos;
        }
        return photoAttempt?.reason === 'too-large' ? photoAttempt : { ok: false, reason: 'dependency-missing' };
      }
      const ytdlp = resolveSocialDownloaderBinary('yt-dlp');
      // Use the native video index so yt-dlp does not follow external cards on X.
      const xIndex = skipPhotos && Number.isInteger(videoOrdinal) && videoOrdinal >= 1 && videoOrdinal <= 20 ? videoOrdinal : 1;
      const videoUrl = xStatus ? `${downloadUrl}/video/${xIndex}` : downloadUrl;
      let playlistItem = 1;
      if (skipPhotos && instagramPost) {
        playlistItem = validatedVideoOrdinal(videoOrdinal)
          || validatedVideoOrdinal((await inspectInstagramPost(downloadUrl))?.videoOrdinal)
          || 1;
      }
      const downloadDeadline = performance.now() + DOWNLOAD_TIMEOUT_MS;
      const downloadVideo = async (item, sourceName, preferAudio = wantAudio) => {
        const workDir = wantAudio ? await mkdtemp(path.join(dir, 'download-')) : dir;
        let retainSource = false;
        try {
          const timeoutMs = wantAudio ? Math.ceil(downloadDeadline - performance.now()) : asSticker ? DOWNLOAD_TIMEOUT_MS : MEDIA_IDLE_MS;
          if (timeoutMs <= 0) return { ok: false, reason: 'timeout' };
          const args = downloaderArgs({ platform, url: videoUrl, asSticker, offerAudio: preferAudio, ffmpeg, limit, playlistItem: item, sourceName });
          const result = await runProcess(ytdlp, args, { dir: workDir, timeoutMs, diskLimit: limit * 3 });
          if (!result.ok) return result;

          const source = path.join(workDir, `${sourceName}.mp4`);
          try {
            if (asSticker) await checkFile(source, limit);
            const input = asSticker ? await readFile(source) : await readVideoHeader(source);
            const sourceArgs = localVideoInputArgs(input);
            if (!sourceArgs) return { ok: false, reason: 'unavailable' };
            // The adaptive encoder reads this file before the outer job cleans up.
            retainSource = useAdaptive;
            return { ok: true, source, sourceArgs, input };
          } catch (error) {
            return { ok: false, reason: error?.message === 'too-large' ? 'too-large' : 'unavailable' };
          }
        } finally {
          if (workDir !== dir && !retainSource) await rm(workDir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
        }
      };
      let download = await downloadVideo(playlistItem, 'source');
      if (platform === 'instagram' && pathname.startsWith('/reel/') && download.reason === 'unavailable') {
        // A different format cannot fix an age gate. Only act on explicit evidence.
        try {
          const html = await loadInstagramPage(downloadUrl);
          const page = html?.replace(/\\u([\da-f]{4})/giu, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
          if (/menores de \d{1,2} não podem ver este conteúdo|people under \d{1,2} can(?:not|['’]t) see this content|you must be \d{1,2} (?:years old )?or older to (?:see|view)/iu.test(page)) {
            return { ok: false, reason: 'instagram-age-restricted' };
          }
        } catch {
          // Keep the regular video-only retry if the public page is unavailable.
        }
      }
      // Instagram's page extractor can already remove photos from the carousel playlist.
      if (playlistItem > 1 && download.reason === 'unavailable') {
        playlistItem = 1;
        download = await downloadVideo(playlistItem, 'fallback-source');
      }
      if (wantAudio && ['too-large', 'unavailable'].includes(download.reason)) {
        const fallback = await downloadVideo(playlistItem, 'video-only-source', false);
        if (download.reason !== 'too-large' || fallback.reason !== 'unavailable') download = fallback;
      }
      if (!download.ok) {
        if (canFallbackToPhotos && ['unavailable', 'dependency-missing'].includes(download.reason)) {
          const photos = await fetchFallbackPhotos();
          if (photos.reason !== 'unavailable') return photos;
        }
        const showPhotoFailure = ['too-large', 'timeout'].includes(photoAttempt?.reason)
          || (download.reason === 'unavailable' && photoAttempt?.reason === 'gallery-dependency-missing');
        return showPhotoFailure ? photoAttempt : download;
      }

      const { source, input, sourceArgs } = download;

      const conversionOptions = { dir, timeoutMs: asSticker ? CONVERSION_TIMEOUT_MS : MEDIA_IDLE_MS, diskLimit: limit * 2 };
      if (asSticker) {
        let adaptiveSticker;
        if (useAdaptive) {
          const inputFormat = sourceArgs[sourceArgs.indexOf('-f') + 1];
          const startedAt = performance.now();
          const candidate = await searchAdaptive(source, { strategy: stickerStrategy, ffmpegPath: ffmpeg, inputFormat })
            .catch(() => null);
          recordStickerCbrPreparation(platform, candidate ?? { stopReason: 'search-failed' }, performance.now() - startedAt);
          if (candidate?.best) {
            const { webp, ogg, audio, video } = candidate.best;
            adaptiveSticker = {
              audioStickerBuffer: webp,
              audio: {
                buffer: ogg,
                mimetype: AUDIO_STICKER_MIMETYPE,
                seconds: Math.max(1, Math.floor(audio.durationSeconds)),
                ptt: false,
              },
              ...(candidate.sizeLimited === true ? { sizeLimitedSeconds: video.durationSeconds } : {}),
            };
          } else {
            const quietSource = candidate?.attempts?.some(({ stage, errors }) => stage !== 'size-limited-audio' && (
              errors?.includes('sticker-encode-no-audio') || errors?.includes('sticker-encode-audio-silent')));
            adaptiveSticker = quietSource ? {} : { audioUnavailable: true };
          }
        }

        let buffer;
        try {
          ({ buffer } = await convertSticker(input, {
            messageType: 'video',
            mimeType: 'video/mp4',
            ffmpegPath: ffmpeg,
            tempDir: dir,
            runFfmpegImpl: async (args) => {
              const inputIndex = args.indexOf('-i');
              const safeArgs = [...args.slice(0, inputIndex), ...sourceArgs, ...args.slice(inputIndex)];
              const result = await runProcess(ffmpeg, safeArgs, conversionOptions);
              if (!result.ok) throw new Error(result.reason === 'unavailable' ? 'conversion-failed' : result.reason);
              return result;
            },
          }));
        } catch (error) {
          if (!adaptiveSticker?.audio) throw error;
          return { ok: true, buffer: null, ...adaptiveSticker };
        }
        const result = { ok: true, buffer };
        if (!wantAudio) return result;
        if (useAdaptive && !adaptiveSticker.audioUnavailable) return { ...result, ...adaptiveSticker };
        // The ordinary WebP starts at the beginning, not at the adaptive search window.
        const silentResult = useAdaptive ? { ...result, ...adaptiveSticker } : result;
        const seconds = measureWebpAnimationDuration(buffer);
        if (!(seconds >= MIN_AUDIO_STICKER_SECONDS)) return silentResult;

        const track = await extractAudioTrack(input, {
          mimeType: 'video/mp4',
          ffmpegPath: ffmpeg,
          maxSeconds: Math.min(seconds, MAX_AUDIO_STICKER_SECONDS),
          tempDir: dir,
          timeoutMs: AUDIO_TIMEOUT_MS,
          localVideoOnly: true,
          alignToStart: useAdaptive,
        }).catch(() => null);
        if (!track) return silentResult;
        if (useAdaptive && (!Number.isFinite(track.measuredSeconds)
          || Math.abs(seconds - track.measuredSeconds) > STICKER_LIMITS.syncToleranceSeconds
          || track.buffer.length > STICKER_LIMITS.maxAudioBytes)) return silentResult;
        return { ...result, audio: { buffer: track.buffer, mimetype: track.mimetype, seconds: track.seconds, ptt: false } };
      }

      const output = path.join(dir, 'video.mp4');
      const conversion = await runProcess(ffmpeg, [
        '-nostdin', '-v', 'error', ...sourceArgs, '-i', source,
        '-map', '0:v:0', '-map', '0:a:0?', '-map_metadata', '-1', '-map_chapters', '-1',
        '-vf', "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
        '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', output,
      ], conversionOptions);
      if (!conversion.ok) {
        return conversion.reason === 'unavailable' ? { ok: false, reason: 'conversion-failed' } : conversion;
      }
      await checkFile(output);
      // Keep the workspace alive until Baileys finishes reading the file.
      if (!sendVideoFile) return { ok: true, buffer: await readFile(output) };
      try {
        const sent = await sendVideoFile({ url: output });
        if (!sent?.skipped) return { ok: true, delivered: true };
      } catch {
        // Transport failures must not be reported as download errors.
      }
      return { ok: false, reason: 'send-failed' };
    } catch (error) {
      if (error?.message === 'timeout' || error?.name === 'TimeoutError') return { ok: false, reason: 'timeout' };
      if (error?.message?.includes('too-large')) return { ok: false, reason: 'too-large' };
      if (error?.message === 'dependency-missing') return { ok: false, reason: 'dependency-missing' };
      if (error?.message === 'conversion-failed') return { ok: false, reason: 'conversion-failed' };
      return { ok: false, reason: 'unavailable' };
    } finally {
      try {
        if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 2 });
      } catch {
        // Cleanup failures cannot invalidate an already completed conversion.
      } finally {
        // Transfer the slot directly so a new request cannot overtake the oldest waiter.
        const next = waiting.shift();
        if (next) next();
        else activeJobs -= 1;
      }
    }
  }

  return { fetchMedia };
}
