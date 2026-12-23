import { createWriteStream } from 'node:fs';
import { open } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import https from 'node:https';
import { resolveSocialDownloaderBinary } from '../utils/socialDownloaderBinary.js';

const MAX_PHOTOS = 20;
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_REMOTE_BYTES = 40 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 24 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const MAX_DIMENSION = 1600;
const PHOTO_BATCH_SIZE = 3;
const MAX_INSTAGRAM_PAGE_BYTES = 2_500_000;
const CDN_REDIRECTS = new Set([301, 302, 303, 307, 308]);
const PHOTO_CONTENT_TYPE = /^image\/(?:jpe?g|webp|png)(?:\s*;|$)/iu;
const PHOTO_EXTENSION = /\.(?:jpe?g|webp|png)$/iu;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TIKTOK_CDN_HOST = /\.(?:tiktokcdn\.com|tiktokcdn-us\.com|tiktokcdn-eu\.com)$/u;

function photoCdnUrl(platform, input, base) {
  if (typeof input !== 'string' || input.length > 4096 || /[\s\\\u0000-\u001f\u007f]/u.test(input)) return null;
  let url;
  try {
    url = new URL(input, base);
  } catch {
    return null;
  }
  const { hostname, pathname } = url;
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;

  let allowed = false;
  if (platform === 'tiktok') {
    allowed = TIKTOK_CDN_HOST.test(hostname) && !/\.(?:mp4|m4a|mp3|m3u8)$/iu.test(pathname);
  } else if (platform === 'instagram') {
    const isInstagramCdn = hostname.endsWith('.cdninstagram.com');
    const isInstagramFbCdn = hostname.endsWith('.fbcdn.net')
      && (hostname.startsWith('scontent') || hostname.startsWith('instagram.'))
      && /^\/v\/t51\.[\d-]+\//u.test(pathname);
    allowed = (isInstagramCdn || isInstagramFbCdn) && PHOTO_EXTENSION.test(pathname);
  } else if (platform === 'x') {
    allowed = hostname === 'pbs.twimg.com' && /^\/media\/[\w-]+(?:\.(?:jpe?g|webp|png))?$/iu.test(pathname);
  }
  if (!allowed) return null;
  url.hash = '';
  return url.href;
}

function isSupportedPhoto(buffer) {
  return (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff)
    || buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    || (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP');
}

async function readBoundedBody(response, limit, budget) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('unavailable');

  let size = 0;
  const chunks = [];
  try {
    const declaredSize = Number(response.headers.get('content-length'));
    if (declaredSize > limit || declaredSize > budget.remaining) throw new Error('too-large');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.length;
      budget.remaining -= value.length;
      if (size > limit || budget.remaining < 0) throw new Error('too-large');
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function storePhoto(response, dir, signal) {
  const file = path.join(dir, randomUUID());
  await pipeline(response.body, createWriteStream(file, { flags: 'wx' }), { signal });
  const handle = await open(file, 'r');
  try {
    const { buffer } = await handle.read(Buffer.alloc(12), 0, 12, 0);
    if (!isSupportedPhoto(buffer)) throw new Error('unavailable');
    return file;
  } finally {
    await handle.close();
  }
}

async function downloadPhoto(platform, url, signal, budget, fetchImpl, dir) {
  const visited = new Set();
  let current = url;
  for (let hop = 0; hop < 3 && current && !visited.has(current); hop++) {
    visited.add(current);
    const response = await fetchImpl(current, {
      headers: { accept: 'image/jpeg,image/webp,image/png' },
      redirect: 'manual', credentials: 'omit', referrerPolicy: 'no-referrer', signal,
    });
    if (response.ok && PHOTO_CONTENT_TYPE.test(response.headers.get('content-type') || '')) {
      const input = budget ? await readBoundedBody(response, MAX_PHOTO_BYTES, budget)
        : await storePhoto(response, dir, signal);
      if (budget && !isSupportedPhoto(input)) throw new Error('unavailable');
      const { default: sharp } = await import('sharp');
      return sharp(input, budget ? { limitInputPixels: MAX_PIXELS } : {})
        .rotate()
        .resize({ width: MAX_DIMENSION, height: MAX_DIMENSION, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toBuffer();
    }
    await response.body?.cancel();
    current = CDN_REDIRECTS.has(response.status)
      ? photoCdnUrl(platform, response.headers.get('location'), current)
      : null;
  }
  throw new Error('unavailable');
}

function galleryArgs(platform, url) {
  const args = [
    '--config-ignore', '--no-input', '--no-colors', '--retries', platform === 'tiktok' ? '1' : '0', '--http-timeout', '10',
    '-o', 'cache.file=null', '-g', '--range', `1-${MAX_PHOTOS + 1}`,
  ];
  if (platform === 'x') {
    args.push('-o', 'extractor.twitter.cards=false', '-o', 'extractor.twitter.articles=false',
      '-o', 'extractor.twitter.videos=false', '-o', 'extractor.twitter.previews=false',
      '-o', 'extractor.twitter.retweets=false', '-o', 'extractor.twitter.quoted=false');
  } else if (platform === 'instagram') {
    args.push('-o', 'extractor.instagram.videos=false', '-o', 'extractor.instagram.previews=false');
  } else if (platform === 'tiktok') {
    args.push('-o', 'extractor.tiktok.videos=false', '-o', 'extractor.tiktok.audio=false',
      '-o', 'extractor.tiktok.covers=false');
  }
  return [...args, '--', url];
}

export function requestInstagramPage(url) {
  return new Promise((resolve) => {
    const request = https.get(url, {
      signal: AbortSignal.timeout(6_000),
      headers: {
        accept: 'text/html',
        'sec-fetch-dest': 'document',
        'sec-fetch-mode': 'navigate',
        'sec-fetch-site': 'none',
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      },
    }, (response) => {
      response.on('error', () => resolve(null));
      if (response.statusCode !== 200 || !/^text\/html\b/iu.test(response.headers['content-type'] || '')
        || Number(response.headers['content-length']) > MAX_INSTAGRAM_PAGE_BYTES) {
        response.destroy();
        resolve(null);
        return;
      }
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_INSTAGRAM_PAGE_BYTES) {
          response.destroy();
          resolve(null);
        } else {
          chunks.push(chunk);
        }
      });
      response.on('end', () => resolve(Buffer.concat(chunks, size).toString('utf8')));
    });
    request.on('error', () => resolve(null));
  });
}

function instagramPostMedia(html, shortcode) {
  if (!html) return null;
  for (const [, attributes, source] of html.matchAll(/<script\s+([^>]+)>([\s\S]*?)<\/script>/giu)) {
    if (!/\btype\s*=\s*['"]application\/json['"]/iu.test(attributes) || !source.includes('xig_polaris_media')) continue;
    let document;
    try {
      document = JSON.parse(source);
    } catch {
      continue;
    }
    const nodes = [document];
    for (let examined = 0; nodes.length && examined < 100_000; examined++) {
      const node = nodes.pop();
      if (!node || typeof node !== 'object') continue;
      const media = node.__bbox?.result?.data?.xig_polaris_media?.if_not_gated_logged_out;
      if (media?.code === shortcode) {
        const items = media.media_type === 8 && Array.isArray(media.carousel_media) ? media.carousel_media : [media];
        const imageCandidates = [];
        const seen = new Set();
        for (const [index, item] of items.entries()) {
          if (item?.media_type !== 1) continue;
          const candidates = Array.isArray(item.image_versions2?.candidates) ? item.image_versions2.candidates : [];
          const url = candidates.map((candidate) => photoCdnUrl('instagram', candidate?.url)).find(Boolean);
          if (url && seen.has(url)) continue;
          if (url) seen.add(url);
          imageCandidates.push({ url, ordinal: index + 1 });
        }
        const videoOrdinal = items.findIndex((item) => item?.media_type === 2) + 1;
        return { imageCandidates, videoOrdinal };
      }
      for (const value of Object.values(node)) if (value && typeof value === 'object') nodes.push(value);
    }
  }
  return null;
}

export function createSocialPhotoService({ runProcess, fetchImpl, loadInstagramPage = requestInstagramPage }) {
  async function inspectInstagramPost(url) {
    const code = url.match(/^https:\/\/www\.instagram\.com\/p\/([\w-]{1,32})\/$/u)?.[1];
    return code ? instagramPostMedia(await loadInstagramPage(url), code) : null;
  }

  async function inspectXPost(url) {
    const id = new URL(url).pathname.match(/status\/(\d+)$/u)?.[1];
    if (!id) return null;
    const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/gu, '');
    const response = await fetchImpl('https://cdn.syndication.twimg.com/tweet-result?id=' + id + '&token=' + token, {
      redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(4000),
    });
    if (!response.ok || !response.headers.get('content-type')?.includes('application/json')) {
      await response.body?.cancel();
      return null;
    }
    const limit = 1024 * 1024;
    const post = JSON.parse((await readBoundedBody(response, limit, { remaining: limit })).toString());
    if (post.id_str !== id || !Array.isArray(post.mediaDetails)) return null;
    const imageCandidates = [];
    let videoOrdinal = 0;
    for (const [index, item] of post.mediaDetails.entries()) {
      if (item?.type === 'photo') {
        imageCandidates.push({ url: photoCdnUrl('x', item.media_url_https), ordinal: index + 1 });
      } else if (['video', 'animated_gif'].includes(item?.type)) {
        videoOrdinal ||= index + 1;
      }
    }
    return imageCandidates.some(item => item.url) || videoOrdinal ? { imageCandidates, videoOrdinal } : null;
  }

  async function fetchPhotos({ platform, url, dir, asSticker }) {
    const nativePost = platform === 'x'
      ? await inspectXPost(url).catch(() => null)
      : platform === 'instagram' ? await inspectInstagramPost(url) : null;
    let candidates = nativePost?.imageCandidates;
    let discardedPhoto = false;
    if (!candidates) {
      const gallery = resolveSocialDownloaderBinary('gallery-dl');
      const listing = await runProcess(gallery, galleryArgs(platform, url), {
        dir, timeoutMs: 12_000, diskLimit: 2 * 1024 * 1024, captureOutput: true,
      });
      if (listing.reason === 'dependency-missing') return { ok: false, reason: 'gallery-dependency-missing' };
      if (!listing.ok) return listing;
      candidates = [];
      const seen = new Set();
      let ordinal = 0;
      for (const line of listing.stdout.split(/\r?\n/u)) {
        if (!/^https?:\/\//iu.test(line)) continue;
        ordinal += 1;
        const cdnUrl = photoCdnUrl(platform, line);
        if (!cdnUrl) {
          discardedPhoto = true;
          continue;
        }
        if (seen.has(cdnUrl)) continue;
        seen.add(cdnUrl);
        candidates.push({ url: cdnUrl, ordinal });
      }
    }

    const images = [];
    const imageOrdinals = [];
    const budget = asSticker ? { remaining: MAX_REMOTE_BYTES } : null;
    const signal = AbortSignal.timeout(asSticker ? 25_000 : 180_000);
    let truncated = discardedPhoto || candidates.length > MAX_PHOTOS;
    let outputRemaining = asSticker ? MAX_OUTPUT_BYTES : Infinity;
    let failure = 'unavailable';

    const batchSize = platform === 'tiktok' || platform === 'x' ? PHOTO_BATCH_SIZE : 1;
    const selected = candidates.slice(0, MAX_PHOTOS);
    photos:
    for (let offset = 0; offset < selected.length; offset += batchSize) {
      if (signal.aborted || budget?.remaining <= 0) {
        failure = signal.aborted ? 'timeout' : 'too-large';
        truncated = true;
        break;
      }
      const batch = selected.slice(offset, offset + batchSize);
      const results = await Promise.allSettled(batch.map(({ url: link }) =>
        link ? downloadPhoto(platform, link, signal, budget, fetchImpl, dir) : null));
      // Store finished downloads in the original album order.
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected') {
          if (signal.aborted) failure = 'timeout';
          else if (result.reason?.message === 'too-large') failure = 'too-large';
          truncated = true;
          continue;
        }
        const image = result.value;
        if (!image) {
          truncated = true;
          continue;
        }
        if (image.length > outputRemaining) {
          failure = 'too-large';
          truncated = true;
          break photos;
        }
        outputRemaining -= image.length;
        images.push(image);
        imageOrdinals.push(batch[index].ordinal);
      }
    }
    return images.length ? {
      ok: true,
      images,
      imageOrdinals,
      truncated,
      ...(nativePost?.videoOrdinal ? { hasVideo: true, videoOrdinal: nativePost.videoOrdinal } : {}),
    } : { ok: false, reason: failure };
  }

  return { fetchPhotos, inspectInstagramPost };
}
