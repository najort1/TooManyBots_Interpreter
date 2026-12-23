/**
 * fun/utils/videoAudioTrack.js
 *
 * Extrai a trilha de áudio de um vídeo (ou GIF animado) em OGG/Opus — o mesmo
 * formato das notas de voz do WhatsApp — para virar o som de uma figurinha
 * com áudio.
 *
 * É esse áudio que dá sentido ao comando: o usuário manda um vídeo e recebe a
 * figurinha animada *com o som do próprio vídeo*.
 *
 * O binário do ffmpeg é resolvido por `utils/ffmpegBinary.js` (config
 * explícita, variáveis de ambiente, PATH e instalações conhecidas), então
 * instalações fora do PATH funcionam.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

import { resolveFfmpegBinary, FFMPEG_NOT_FOUND } from '../../utils/ffmpegBinary.js';

/** Mime do áudio que o WhatsApp reproduz sem reencodar. */
export const AUDIO_STICKER_MIMETYPE = 'audio/ogg; codecs=opus';

/** Corte do áudio — acompanha a duração máxima da figurinha animada (6s). */
export const MAX_AUDIO_STICKER_SECONDS = 6;

/** Erros estáveis para o handler traduzir em mensagens amigáveis. */
export const AUDIO_TRACK_ERRORS = Object.freeze({
  NO_AUDIO: 'no-audio-track',
  TOO_SHORT: 'audio-too-short',
  SILENT: 'audio-silent',
  ENCODER_UNAVAILABLE: 'ffmpeg-encoder-unavailable',
  EMPTY_OUTPUT: 'empty-audio-output',
  INPUT_INVALID: 'audio-input-invalid',
  INPUT_TOO_LARGE: 'audio-input-too-large',
});

/**
 * Abaixo disso o WhatsApp não consegue tocar a figurinha com som
 * ("Não foi possível reproduzir o som da figurinha").
 */
export const MIN_AUDIO_STICKER_SECONDS = 0.5;

/**
 * Pico (dB) abaixo do qual tratamos como silêncio. Vídeo gravado com o
 * microfone mudo gera uma faixa válida, mas inaudível — o app abre a figurinha
 * com som e não toca nada.
 */
export const SILENT_AUDIO_MAX_DB = -50;

const MAX_INPUT_BYTES = 40 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const OGG_OPUS_SAMPLE_RATE = 48_000;

export function localVideoInputArgs(buffer) {
  if (!Buffer.isBuffer(buffer)) return null;
  if (buffer.toString('ascii', 4, 8) === 'ftyp') {
    return ['-protocol_whitelist', 'file', '-f', 'mov', '-enable_drefs', '0', '-use_absolute_path', '0'];
  }
  if (buffer[0] === 0x47 && buffer[188] === 0x47 && buffer[376] === 0x47) {
    return ['-protocol_whitelist', 'file', '-f', 'mpegts'];
  }
  return null;
}

function extensionFromMimeType(mimeType = '') {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.includes('gif')) return '.gif';
  if (mime.includes('webm')) return '.webm';
  if (mime.includes('quicktime') || mime.includes('mov')) return '.mov';
  if (mime.includes('mkv')) return '.mkv';
  return '.mp4';
}

/** `01:02:03.45` ou `02:03.45` → segundos. */
function clockToSeconds(clock) {
  const parts = String(clock || '').trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return Number.isFinite(seconds) ? seconds : null;
}

/**
 * Duração do arquivo de entrada a partir do stderr do ffmpeg
 * (linha `Duration: 00:00:06.02`).
 *
 * @param {string} stderr
 * @returns {number|null} segundos
 */
export function parseInputDuration(stderr) {
  const match = String(stderr || '').match(/Duration:\s*(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/);
  return match ? clockToSeconds(match[1]) : null;
}

/** Último `time=00:00:06.02` do stderr (progresso da saída já cortada). */
export function parseOutputProgress(stderr) {
  const matches = String(stderr || '').matchAll(/time=(\d{2}:\d{2}:\d{2}(?:\.\d+)?)/g);
  let last = null;
  for (const match of matches) last = clockToSeconds(match[1]);
  return last;
}

/**
 * Pico de volume (dB) reportado pelo filtro `volumedetect`.
 *
 * @param {string} stderr
 * @returns {number|null}
 */
export function parseMaxVolumeDb(stderr) {
  const match = String(stderr || '').match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

function classifyFailure(stderr, code) {
  const text = String(stderr || '').toLowerCase();
  if (
    text.includes('does not contain any stream') ||
    text.includes('matches no streams') ||
    text.includes('no audio stream')
  ) {
    return new Error(AUDIO_TRACK_ERRORS.NO_AUDIO);
  }
  if (text.includes('unknown encoder') || text.includes('encoder not found')) {
    return new Error(AUDIO_TRACK_ERRORS.ENCODER_UNAVAILABLE);
  }
  return new Error(`ffmpeg-exit-${code}`);
}

/**
 * Duração real de um OGG/Opus lendo a posição de granule da última página.
 *
 * O stderr do ffmpeg nem sempre traz `Duration:` (MP4 fragmentado, WebM
 * gravado em stream) e o palpite errado fazia o WhatsApp recusar o som. O
 * granule é a fonte de verdade do próprio arquivo gerado.
 *
 * @param {Buffer} buffer arquivo .ogg
 * @returns {number|null} segundos, ou null se não parecer OGG
 */
export function measureOggOpusDuration(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 28) return null;

  let pos = 0;
  let lastGranule = null;
  let pages = 0;
  while (pos + 27 <= buffer.length) {
    if (buffer.toString('latin1', pos, pos + 4) !== 'OggS') {
      if (pages === 0) return null;
      break;
    }
    const granule = buffer.readBigUInt64LE(pos + 6);
    const pageSegments = buffer[pos + 26];
    if (pos + 27 + pageSegments > buffer.length) break;

    let dataLength = 0;
    for (let i = 0; i < pageSegments; i += 1) {
      dataLength += buffer[pos + 27 + i];
    }
    pos += 27 + pageSegments + dataLength;

    // 0xFFFFFFFFFFFFFFFF = página sem pacote completo (não carrega duração)
    if (granule !== 0xffffffffffffffffn) lastGranule = granule;
    pages += 1;
  }

  if (!pages || lastGranule === null) return null;
  const seconds = Number(lastGranule) / OGG_OPUS_SAMPLE_RATE;
  return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function runFfmpeg(args, { ffmpegPath = '', timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise(async (resolve, reject) => {
    let binary;
    try {
      const resolution = await resolveFfmpegBinary({ preferred: ffmpegPath });
      binary = resolution?.path || '';
    } catch {
      binary = '';
    }
    if (!binary) {
      reject(new Error(FFMPEG_NOT_FOUND));
      return;
    }

    const proc = spawn(binary, args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let stderr = '';
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGKILL');
      } catch {
        // corrida de terminação: o resultado já foi decidido
      }
    }, timeoutMs);

    proc.stderr?.on('data', (chunk) => {
      stderr += String(chunk || '');
      if (stderr.length > 8_000) stderr = stderr.slice(-8_000);
    });
    proc.once('error', (err) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('ffmpeg-timeout'));
      else reject(new Error(err?.code === 'ENOENT' ? FFMPEG_NOT_FOUND : err?.message || 'ffmpeg-error'));
    });
    proc.once('close', (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error('ffmpeg-timeout'));
      else if (code === 0) resolve(stderr);
      else reject(classifyFailure(stderr, code));
    });
  });
}

/**
 * Extrai a trilha de áudio de um vídeo em OGG/Opus, cortada em `maxSeconds`.
 *
 * @param {Buffer} inputBuffer vídeo (mp4/webm/mov/mkv) ou GIF
 * @param {object} [options]
 * @param {string} [options.mimeType] mime do vídeo de entrada
 * @param {string} [options.ffmpegPath] caminho explícito do ffmpeg
 * @param {number} [options.maxSeconds] corte do áudio (padrão: 6s)
 * @param {number} [options.timeoutMs]
 * @param {string} [options.tempDir] diretório temporário do trabalho atual
 * @param {boolean} [options.localVideoOnly] restringe mídia externa a MP4/MPEG-TS local
 * @returns {Promise<{ buffer: Buffer, seconds: number, durationSeconds: number, truncated: boolean, mimetype: string }>}
 * @throws {Error} `ffmpeg-not-found`, `no-audio-track`, `ffmpeg-timeout`, ...
 */
export async function extractAudioTrack(inputBuffer, options = {}) {
  const {
    mimeType = '',
    ffmpegPath = '',
    maxSeconds = MAX_AUDIO_STICKER_SECONDS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    tempDir = path.join(os.tmpdir(), 'fun-audio-sticker'),
    localVideoOnly = false,
    alignToStart = false,
  } = options;

  if (!Buffer.isBuffer(inputBuffer) || inputBuffer.length === 0) {
    throw new Error(AUDIO_TRACK_ERRORS.INPUT_INVALID);
  }
  if (inputBuffer.length > MAX_INPUT_BYTES) {
    throw new Error(AUDIO_TRACK_ERRORS.INPUT_TOO_LARGE);
  }

  const inputArgs = localVideoOnly ? localVideoInputArgs(inputBuffer) : [];
  if (!inputArgs) throw new Error(AUDIO_TRACK_ERRORS.INPUT_INVALID);
  fs.mkdirSync(tempDir, { recursive: true });

  const id = randomUUID();
  const inputPath = path.join(tempDir, `${id}-input${extensionFromMimeType(mimeType)}`);
  const outputPath = path.join(tempDir, `${id}-output.ogg`);
  const minimumCap = localVideoOnly ? MIN_AUDIO_STICKER_SECONDS : 1;
  const cap = Math.max(minimumCap, Number(maxSeconds) || MAX_AUDIO_STICKER_SECONDS);

  try {
    fs.writeFileSync(inputPath, inputBuffer);

    const stderr = await runFfmpeg(
      [
        '-y',
        ...inputArgs,
        '-i',
        inputPath,
        // primeira faixa de áudio, explicitamente (evita stream secundária)
        '-map',
        '0:a:0',
        '-t',
        String(cap),
        '-vn',
        '-sn',
        '-dn',
        // vídeos gravados no WhatsApp podem vir com timestamps quebrados/início
        // negativo; sem normalizar, o OGG sai com duração inválida e o app
        // responde "Não foi possível reproduzir o som da figurinha".
        '-fflags',
        '+genpts',
        // `volumedetect` roda no mesmo passe: detecta microfone mudo sem custo extra
        '-af',
        alignToStart ? 'aresample=async=1:first_pts=0,volumedetect' : 'aresample=async=1,volumedetect',
        '-ac',
        '1',
        '-ar',
        '48000',
        '-c:a',
        'libopus',
        '-b:a',
        '64k',
        '-f',
        'ogg',
        outputPath,
      ],
      { ffmpegPath, timeoutMs }
    );

    let buffer;
    try {
      buffer = fs.readFileSync(outputPath);
    } catch {
      throw new Error(AUDIO_TRACK_ERRORS.EMPTY_OUTPUT);
    }
    if (!buffer?.length) throw new Error(AUDIO_TRACK_ERRORS.EMPTY_OUTPUT);

    // Fonte de verdade: o próprio OGG gerado. O stderr serve só de reserva.
    const measuredDuration = measureOggOpusDuration(buffer);
    const inputDuration = parseInputDuration(stderr);
    const producedDuration = parseOutputProgress(stderr);
    const durationSeconds = Math.min(
      measuredDuration || inputDuration || producedDuration || cap,
      cap
    );

    if (!(durationSeconds >= MIN_AUDIO_STICKER_SECONDS)) {
      throw new Error(AUDIO_TRACK_ERRORS.TOO_SHORT);
    }

    const volumeLog = localVideoOnly
      ? [...stderr.matchAll(/^\[Parsed_volumedetect_\d+ @ [^\]\r\n]+\]\s+max_volume:.*$/gmu)].at(-1)?.[0]
      : stderr;
    const maxVolumeDb = parseMaxVolumeDb(volumeLog);
    if (localVideoOnly && maxVolumeDb === null) throw new Error(AUDIO_TRACK_ERRORS.NO_AUDIO);
    if (maxVolumeDb !== null && maxVolumeDb <= SILENT_AUDIO_MAX_DB) {
      throw new Error(AUDIO_TRACK_ERRORS.SILENT);
    }

    return {
      buffer,
      // clients mostram segundos inteiros; arredondar para baixo nunca promete
      // mais áudio do que o arquivo tem (e nunca reporta 0)
      seconds: Math.max(1, Math.floor(durationSeconds)),
      durationSeconds,
      measuredSeconds: measuredDuration || null,
      maxVolumeDb,
      truncated: Number.isFinite(inputDuration) ? inputDuration > cap + 0.05 : false,
      mimetype: AUDIO_STICKER_MIMETYPE,
    };
  } finally {
    for (const file of [inputPath, outputPath]) {
      try {
        fs.unlinkSync(file);
      } catch {
        // limpeza é best-effort
      }
    }
  }
}
