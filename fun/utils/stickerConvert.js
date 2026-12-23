/**
 * Converte imagem → WebP sticker e vídeo/GIF → WebP animado (WhatsApp).
 *
 * Pipeline de conversão:
 * - imagem estática: sharp (obrigatório).
 * - animado (GIF/WebP): ffmpeg quando disponível; senão sharp, que decodifica
 *   GIF e WebP animados nativamente.
 * - animado (vídeo MP4/WebM): ffmpeg é obrigatório — sharp não decodifica vídeo.
 *
 * O ffmpeg é localizado por `utils/ffmpegBinary.js`, que vai além do PATH
 * (config explícita, variáveis de ambiente e instalações conhecidas).
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveFfmpegBinary, FFMPEG_NOT_FOUND } from '../../utils/ffmpegBinary.js';
import { runAnalysisProcess } from './stickerAnalysisProcess.js';
import { localVideoInputArgs } from './videoAudioTrack.js';
import { stickerInputArgs } from './stickerInput.js';
import { BORDER_FILTER, createBorderDetector, cropFilters } from './stickerCrop.js';

const STICKER_SIZE = 512;
const MAX_ANIM_SECONDS = 6;
const MAX_INPUT_BYTES = 12 * 1024 * 1024;
const MAX_STICKER_BYTES = 900 * 1024;

/** Duração da animação conforme os tempos de exibição dos quadros WebP (ANMF). */
export function measureWebpAnimationDuration(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF'
    || buffer.toString('ascii', 8, 12) !== 'WEBP') return null;
  const end = buffer.readUInt32LE(4) + 8;
  if (end !== buffer.length) return null;

  let offset = 12;
  let frames = 0;
  let durationMs = 0;
  while (offset + 8 <= end) {
    const name = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    offset = dataStart + size + (size & 1);
    if (offset > end) return null;
    if (name === 'ANMF') {
      if (size < 16) return null;
      frames += 1;
      durationMs += buffer.readUIntLE(dataStart + 12, 3);
    }
  }
  return offset === end && frames > 0 && durationMs > 0 ? durationMs / 1000 : null;
}

export function isStickerMediaType(messageType = '', mimeType = '') {
  const t = String(messageType || '').toLowerCase();
  const m = String(mimeType || '').toLowerCase();
  if (['image', 'video', 'gif', 'sticker', 'document-image', 'document-video'].includes(t)) {
    return true;
  }
  if (m.startsWith('image/') || m.startsWith('video/')) return true;
  return false;
}

export function isAnimatedMediaType(messageType = '', mimeType = '') {
  const t = String(messageType || '').toLowerCase();
  const m = String(mimeType || '').toLowerCase();
  if (t === 'video' || t === 'gif' || t === 'document-video') return true;
  if (m === 'image/gif' || m.startsWith('video/')) return true;
  return false;
}

async function loadSharp() {
  try {
    const mod = await import('sharp');
    return mod.default || mod;
  } catch {
    throw new Error('sharp-unavailable');
  }
}

/**
 * Imagem estática → WebP 512x512 (contain + fundo transparente).
 */
export async function imageBufferToSticker(inputBuffer) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('empty-buffer');
  }
  if (inputBuffer.length > MAX_INPUT_BYTES) {
    throw new Error('media-too-large');
  }

  const sharp = await loadSharp();
  const out = await sharp(inputBuffer, { animated: false, failOn: 'none' })
    .rotate()
    .resize(STICKER_SIZE, STICKER_SIZE, {
      fit: 'contain',
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .webp({
      quality: 90,
      alphaQuality: 90,
      effort: 4,
    })
    .toBuffer();

  if (!out?.length) throw new Error('convert-failed');
  return out;
}

/**
 * Resolve o binário do ffmpeg reutilizando o cache do módulo compartilhado.
 * `ffmpegPath` explícito (config) tem prioridade sobre a descoberta automática.
 */
let lastFfmpegHint = '';

async function resolveFfmpeg(ffmpegPath = '') {
  const resolution = await resolveFfmpegBinary({ preferred: ffmpegPath });
  if (!resolution.path) {
    lastFfmpegHint = 'ffmpeg ausente';
    throw new Error(FFMPEG_NOT_FOUND);
  }
  lastFfmpegHint = '';
  return resolution.path;
}

/** Última pista de diagnóstico coletada durante a conversão. */
export function getFfmpegDiagnosticHint() {
  return lastFfmpegHint;
}

async function detectBorders(input, ffmpegPath, inputArgs) {
  const detector = createBorderDetector();
  let pending = '';
  const { code } = await runAnalysisProcess(await resolveFfmpeg(ffmpegPath), [
    '-hide_banner', '-nostats', '-nostdin', '-t', String(MAX_ANIM_SECONDS), ...inputArgs, '-i', input,
    '-map', '0:v:0', '-an', '-vf', `showinfo=checksum=0,${BORDER_FILTER}`, '-f', 'null', '-',
  ], {
    deadline: Date.now() + 3000,
    onStderr(chunk) {
      const lines = (pending + chunk.toString()).split('\n');
      pending = lines.pop().slice(-65536);
      for (const line of lines) detector.read(line);
    },
  });
  return code === 0 ? detector.result() : null;
}

function runFfmpeg(args, { timeoutMs = 60_000, ffmpegPath = '' } = {}) {
  return new Promise(async (resolve, reject) => {
    let binary;
    try {
      binary = await resolveFfmpeg(ffmpegPath);
    } catch (err) {
      reject(err);
      return;
    }

    const proc = spawn(binary, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL');
      } catch {
        // corrida de terminação: o resultado já foi decidido
      }
      reject(new Error('ffmpeg-timeout'));
    }, timeoutMs);

    proc.stderr?.on('data', (chunk) => {
      stderr += String(chunk || '');
      if (stderr.length > 4000) stderr = stderr.slice(-4000);
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(err?.code === 'ENOENT' ? FFMPEG_NOT_FOUND : err?.message || 'ffmpeg-error'));
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true });
      else reject(new Error(`ffmpeg-exit-${code}: ${stderr.slice(-200)}`));
    });
  });
}

/**
 * Converte animado via ffmpeg. Requer um binário resolvido.
 */
async function convertAnimatedWithFfmpeg(inputBuffer, { mimeType = '', ffmpegPath = '', runFfmpegImpl = runFfmpeg, tempDir } = {}) {
  const tmpDir = tempDir || path.join(os.tmpdir(), 'fun-stickers');
  fs.mkdirSync(tmpDir, { recursive: true });
  const id = randomUUID();
  const ext = String(mimeType).includes('gif')
    ? '.gif'
    : String(mimeType).includes('webm')
      ? '.webm'
      : '.mp4';
  const inPath = path.join(tmpDir, `${id}-in${ext}`);
  const outPath = path.join(tmpDir, `${id}-out.webp`);

  try {
    fs.writeFileSync(inPath, inputBuffer);
    // Social downloads use a custom encoder runner. Inspect the media independently
    // with the same local-only demuxer restrictions as the download service.
    const inputArgs = localVideoInputArgs(inputBuffer) ?? stickerInputArgs();
    const crop = ext !== '.gif'
      ? await detectBorders(inPath, ffmpegPath, inputArgs).catch(() => null) : null;

    const encode = async ({ size = STICKER_SIZE, seconds, fps, quality, compression, lanczos = false }) => {
      const filters = [
        ...cropFilters(crop),
        `scale=${size}:${size}:force_original_aspect_ratio=decrease${lanczos ? ':flags=lanczos' : ''}`,
        'format=yuva420p',
        `pad=${STICKER_SIZE}:${STICKER_SIZE}:(ow-iw)/2:(oh-ih)/2:color=0x00000000`,
        `fps=${fps}`,
      ].join(',');
      await runFfmpegImpl(
        [
          '-y', '-i', inPath, '-map', '0:v:0', '-t', String(seconds), '-an', '-vf', filters,
          '-loop', '0', '-c:v', 'libwebp', '-quality', String(quality), '-compression_level', String(compression),
          ...(lanczos ? ['-preset', 'default'] : []),
          outPath,
        ],
        { ffmpegPath }
      );
      const output = fs.readFileSync(outPath);
      if (!output.length) throw new Error('convert-failed');
      return output;
    };

    const passes = [
      { seconds: MAX_ANIM_SECONDS, fps: 15, quality: 55, compression: 4, lanczos: true },
      { seconds: 4, fps: 12, quality: 40, compression: 6 },
      { size: 320, seconds: 4, fps: 8, quality: 30, compression: 6 },
    ];
    for (const pass of passes) {
      const output = await encode(pass);
      if (output.length <= MAX_STICKER_BYTES) return output;
    }
    throw new Error('sticker-too-large');
  } finally {
    try {
      fs.unlinkSync(inPath);
    } catch {
      // input cleanup is best-effort
    }
    try {
      fs.unlinkSync(outPath);
    } catch {
      // output cleanup is best-effort
    }
  }
}

/**
 * Fallback sem ffmpeg: sharp decodifica GIF e WebP animados nativamente.
 *
 * Não cobre vídeo (MP4/WebM) — sharp não possui decodificador de vídeo, e nesse
 * caso devolvemos `null` para o chamador propagar a ausência do ffmpeg.
 *
 * @returns {Promise<Buffer | null>} WebP animado ou null quando não aplicável.
 */
async function convertAnimatedWithSharp(inputBuffer) {
  const sharp = await loadSharp();

  let meta;
  try {
    meta = await sharp(inputBuffer, { animated: true, failOn: 'none' }).metadata();
  } catch {
    // Formato não suportado pelo sharp (tipicamente vídeo): não é um fallback válido.
    return null;
  }

  const totalPages = Number(meta?.pages || 1);
  if (!Number.isFinite(totalPages) || totalPages <= 1) return null;

  // Estima o intervalo entre quadros para respeitar MAX_ANIM_SECONDS.
  const delays = Array.isArray(meta.delay) ? meta.delay.filter((d) => Number.isFinite(d) && d > 0) : [];
  const frameMs = delays.length ? delays.reduce((sum, d) => sum + d, 0) / delays.length : 100;
  const maxPages = Math.max(1, Math.round((MAX_ANIM_SECONDS * 1000) / Math.max(frameMs, 20)));
  const pages = Math.min(totalPages, maxPages);

  const render = (pageCount, quality) =>
    sharp(inputBuffer, { animated: true, pages: pageCount, failOn: 'none' })
      .resize(STICKER_SIZE, STICKER_SIZE, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .webp({ quality, effort: quality >= 55 ? 4 : 6, loop: 0 })
      .toBuffer();

  let out = await render(pages, 55);
  if (!out?.length) throw new Error('convert-failed');

  if (out.length > MAX_STICKER_BYTES) {
    // Reduz quadros e qualidade antes de desistir.
    out = await render(Math.min(pages, Math.max(1, Math.round(pages * 0.6))), 40);
    if (!out?.length) throw new Error('convert-failed');
  }
  if (out.length > MAX_STICKER_BYTES) {
    out = await render(Math.min(pages, Math.max(1, Math.round(pages * 0.4))), 30);
    if (!out?.length) throw new Error('convert-failed');
  }
  if (out.length > MAX_STICKER_BYTES) {
    throw new Error('sticker-too-large');
  }

  return out;
}

/**
 * Vídeo/GIF → WebP animado (até 6s, 512px, ~15fps).
 *
 * Prefere ffmpeg (cobre vídeo); se ele não estiver disponível, tenta sharp
 * para os formatos que ele decodifica (GIF/WebP animados).
 */
export async function videoBufferToAnimatedSticker(
  inputBuffer,
  { mimeType = '', ffmpegPath = '', runFfmpegImpl = runFfmpeg, tempDir } = {}
) {
  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error('empty-buffer');
  }
  if (inputBuffer.length > MAX_INPUT_BYTES) {
    throw new Error('media-too-large');
  }

  let ffmpegError = null;
  try {
    return await convertAnimatedWithFfmpeg(inputBuffer, { mimeType, ffmpegPath, runFfmpegImpl, tempDir });
  } catch (err) {
    if (String(err?.message || '').includes('sticker-too-large')) {
      throw err;
    }
    ffmpegError = err;
  }

  // ffmpeg indisponível ou falhou: tenta o decodificador nativo do sharp.
  try {
    const fallback = await convertAnimatedWithSharp(inputBuffer);
    if (fallback) return fallback;
  } catch (sharpErr) {
    // sharp ausente: a mensagem original do ffmpeg é mais acionável.
    if (!String(sharpErr?.message || '').includes('sharp-unavailable')) {
      throw sharpErr;
    }
  }

  throw ffmpegError;
}

/**
 * @param {Buffer} buffer
 * @param {{ messageType?: string, mimeType?: string, ffmpegPath?: string, tempDir?: string }} meta
 */
export async function convertToSticker(buffer, meta = {}) {
  const animated = isAnimatedMediaType(meta.messageType, meta.mimeType);
  if (animated) {
    return {
      buffer: await videoBufferToAnimatedSticker(buffer, {
        mimeType: meta.mimeType,
        ffmpegPath: meta.ffmpegPath,
        runFfmpegImpl: meta.runFfmpegImpl,
        tempDir: meta.tempDir,
      }),
      animated: true,
    };
  }
  return {
    buffer: await imageBufferToSticker(buffer),
    animated: false,
  };
}
