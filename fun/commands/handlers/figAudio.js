/**
 * /figaudio · /figsom — figurinha com áudio.
 *
 * Mesmo fluxo do `/fig` (mídia com legenda no comando ou resposta a uma mídia),
 * com um detalhe: a figurinha resultado leva o **áudio do próprio vídeo** que o
 * usuário mandou. A montagem da figurinha com som fica em `utils/audioSticker.js`.
 *
 * Fontes:
 * - arte: imagem/vídeo/GIF/sticker da mensagem (ou da mensagem citada);
 * - áudio: trilha do vídeo/GIF (ffmpeg → OGG/Opus) ou o áudio da mensagem citada.
 */

import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { FFMPEG_NOT_FOUND, resolveFfmpegBinary } from '../../../utils/ffmpegBinary.js';
import { formatStickerSizeLimitNotice } from '../../formatters/stickerDuration.js';
import {
  downloadResolvedMediaItem,
  findContextInfo,
  resolveAllMediaFromRawMessage,
  unwrapContent,
} from '../../utils/mediaDownload.js';
import { searchAdaptiveCbr } from '../../utils/stickerAdaptiveCbr.js';
import { runAnalysisProcess } from '../../utils/stickerAnalysisProcess.js';
import { convertToSticker, isAnimatedMediaType, isStickerMediaType, measureWebpAnimationDuration } from '../../utils/stickerConvert.js';
import { recordStickerCbrDelivery, recordStickerCbrPreparation } from '../../utils/stickerCbrMetrics.js';
import { measureStickerOpusDuration } from '../../utils/stickerEncode.js';
import { STICKER_FORMAT, STICKER_LIMITS, STICKER_PLAN_ERRORS } from '../../utils/stickerLimits.js';
import {
  AUDIO_STICKER_MIMETYPE,
  AUDIO_TRACK_ERRORS,
  MAX_AUDIO_STICKER_SECONDS,
  extractAudioTrack,
} from '../../utils/videoAudioTrack.js';
import { fmt } from '../../messages/index.js';

/** Limite local do download da mídia (mesmo espírito do `/fig`). */
const DEFAULT_MAX_MEDIA_BYTES = 12 * 1024 * 1024;

function usageText(prefix, adaptive) {
  return [
    '🎙️ *Figurinha com áudio*',
    `Envie um *vídeo com som* com a legenda \`${prefix}figaudio\` — você recebe a figurinha animada com o áudio do próprio vídeo.`,
    `Também funciona respondendo um vídeo com \`${prefix}figaudio\`.`,
    ...(adaptive ? [clipUsageText(prefix)] : []),
    `_Sem som no vídeo? Responda um áudio e mande a foto com a legenda._`,
  ].join('\n');
}

function clipUsageText(prefix) {
  return `Para recortar, use \`${prefix}figaudio 0-12\` ou \`${prefix}figaudio 0:03-0:14,5\` em um vídeo com som.`;
}

function parseTimestampMs(text) {
  const match = /^(\d{1,6})(?::([0-5]\d))?(?:[.,](\d{1,3}))?$/u.exec(text);
  if (!match) return null;
  const seconds = match[2] === undefined ? Number(match[1]) : Number(match[1]) * 60 + Number(match[2]);
  return seconds * 1_000 + Number(match[3]?.padEnd(3, '0') ?? 0);
}

function parseExplicitWindow(text) {
  const match = /^([^\s–—-]+)\s*[-–—]\s*([^\s–—-]+)$/u.exec(text);
  if (!match) return null;
  const from = parseTimestampMs(match[1]);
  const to = parseTimestampMs(match[2]);
  if (from === null || to === null || to - from < STICKER_FORMAT.minAudioSeconds * 1_000) return null;
  return { from: from / 1_000, to: to / 1_000 };
}

function noMediaText(prefix) {
  return [
    'Não achei imagem/vídeo nesta mensagem.',
    `Envie o *vídeo* com a legenda \`${prefix}figaudio\` ou responda a mídia com \`${prefix}figaudio\`.`,
  ].join('\n');
}

function mediaIsAudioText(prefix) {
  return [
    '🎙️ Isso é um *áudio*, não a arte da figurinha.',
    `Mande uma *foto* com a legenda \`${prefix}figaudio\` respondendo esse áudio.`,
  ].join('\n');
}

function noAudioText(prefix, detail = '') {
  const reason = String(detail || '');
  if (reason.includes(AUDIO_TRACK_ERRORS.TOO_SHORT)) {
    return [
      '🔇 O áudio desse vídeo é *curto demais* para tocar na figurinha.',
      `Manda um vídeo com mais som — ou responda um áudio e use a legenda \`${prefix}figaudio\` na foto.`,
    ].join('\n');
  }
  if (reason.includes(AUDIO_TRACK_ERRORS.SILENT)) {
    return [
      '🔇 O áudio desse vídeo está em *silêncio* (microfone mudo?).',
      `Grave de novo com o som ligado ou mande outro vídeo. Se for foto, responda um áudio e use \`${prefix}figaudio\` nela.`,
    ].join('\n');
  }
  if (reason.includes(AUDIO_TRACK_ERRORS.NO_AUDIO)) {
    return [
      '🔇 Essa mídia não tem áudio.',
      `Manda um *vídeo com som* com a legenda \`${prefix}figaudio\`.`,
      `Se for foto, responda um áudio e use a legenda \`${prefix}figaudio\` nela.`,
    ].join('\n');
  }
  if (reason.includes('ffmpeg-not-found')) {
    return [
      '🎬 Preciso do *ffmpeg* para extrair o áudio do vídeo, e ele não está disponível neste servidor.',
      'Dica: uma foto respondendo um áudio também vira figurinha com som.',
    ].join('\n');
  }
  if (reason.includes(AUDIO_TRACK_ERRORS.ENCODER_UNAVAILABLE)) {
    return '🎬 O ffmpeg deste servidor não tem o codificador Opus necessário. Instale um build completo do ffmpeg.';
  }
  return [
    '🔇 Não achei áudio nessa mídia.',
    `Manda um *vídeo com som* com a legenda \`${prefix}figaudio\`.`,
    `Se for foto, responda um áudio e use a legenda \`${prefix}figaudio\` nela.`,
  ].join('\n');
}

async function searchLocalVideo(buffer, { explicitWindow, ffmpegPath, resolveFfmpeg, searchAdaptive, logger }) {
  const { path: binary } = await resolveFfmpeg({ preferred: ffmpegPath });
  if (!binary) throw Object.assign(new Error(FFMPEG_NOT_FOUND), { code: FFMPEG_NOT_FOUND });

  const directory = await mkdtemp(path.join(tmpdir(), 'fun-figaudio-'));
  const inputPath = path.join(directory, 'source.media');
  const normalizedPath = path.join(directory, 'normalized.mov');
  try {
    await writeFile(inputPath, buffer);
    const options = { strategy: 'adaptive-cbr', explicitWindow, ffmpegPath: binary };
    const result = await searchAdaptive(inputPath, options);
    if (explicitWindow || result.best || result.stopReason !== 'audio-invalid' || result.window?.from !== 0
      || !result.attempts?.some(a => a.stage === 'audio' && a.errors?.includes('sticker-encode-audio-coverage'))) {
      return result;
    }

    // Rebuild the common playback clock once. Preserve delays as silence/held
    // frames instead of moving the first sound and first image independently.
    const duration = Math.min(result.window.to, STICKER_LIMITS.maxSeconds);
    const deadline = Date.now() + STICKER_LIMITS.searchBudgetMs;
    try {
      const converted = await runAnalysisProcess(binary, [
        '-nostdin', '-v', 'error', '-i', inputPath, '-map', '0:v:0', '-map', '0:a:0',
        '-t', String(duration), '-map_metadata', '-1',
        '-vf', "fps=30:start_time=0:round=up,scale='min(512,iw)':'min(512,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
        '-c:v', 'mpeg4', '-q:v', '2', '-pix_fmt', 'yuv420p',
        '-af', 'aresample=48000:async=1:first_pts=0:min_hard_comp=0,apad',
        '-ac', '1', '-c:a', 'pcm_s16le', normalizedPath,
      ], { deadline });
      if (converted.code !== 0) return result;
      const retry = await searchAdaptive(normalizedPath, { ...options, deadline });
      logger?.info?.({ stopReason: retry.stopReason, recovered: Boolean(retry.best) },
        'Fun figaudio: segunda tentativa com tempos normalizados');
      return { ...retry, sourceDurationSeconds: result.sourceDurationSeconds, sourceTruncated: result.sourceTruncated,
        attempts: [...result.attempts, ...retry.attempts] };
    } catch (error) {
      logger?.warn?.({ code: error?.code }, 'Fun figaudio: falha ao normalizar os tempos');
      return result;
    }
  } finally {
    try {
      await rm(normalizedPath, { force: true });
      await rm(inputPath, { force: true });
      await rmdir(directory);
    } catch (error) {
      logger?.warn?.({ code: error?.code }, 'Fun figaudio: limpeza temporária falhou');
    }
  }
}

function adaptiveAudioError(attempts) {
  const errors = attempts.flatMap(({ stage, errors }) => stage === 'size-limited-audio' ? [] : errors ?? []);
  if (errors.includes('sticker-encode-no-audio')) return AUDIO_TRACK_ERRORS.NO_AUDIO;
  if (errors.includes('sticker-encode-audio-silent')) return AUDIO_TRACK_ERRORS.SILENT;
  if (errors.includes(STICKER_PLAN_ERRORS.AUDIO_DURATION)) return AUDIO_TRACK_ERRORS.TOO_SHORT;
  if (errors.includes(FFMPEG_NOT_FOUND)) return FFMPEG_NOT_FOUND;
  return '';
}

function adaptiveFailureText({ result, errors, explicitWindow, prefix }) {
  if (explicitWindow && errors.includes(STICKER_PLAN_ERRORS.INVALID_WINDOW)) {
    return 'O início e o fim do trecho precisam caber na duração do vídeo.';
  }
  if (result.stopReason === 'deadline') {
    return `O vídeo levou tempo demais para virar figurinha. ${clipUsageText(prefix)}`;
  }
  return `Não consegui gerar a figurinha mantendo a imagem e o som sincronizados. ${clipUsageText(prefix)}`;
}

function canTryLegacyWindow(window) {
  return window?.from === 0 && window.to >= STICKER_FORMAT.minAudioSeconds && window.to <= MAX_AUDIO_STICKER_SECONDS;
}

function legacyMatchesWindow(webp, ogg, window) {
  const videoSeconds = measureWebpAnimationDuration(webp);
  const audioSeconds = measureStickerOpusDuration(ogg);
  const { maxWebpBytes, maxAudioBytes, durationToleranceSeconds, syncToleranceSeconds } = STICKER_LIMITS;
  const seconds = window.to - window.from;
  return Number.isFinite(videoSeconds) && Number.isFinite(audioSeconds)
    && webp.length <= maxWebpBytes && ogg.length <= maxAudioBytes
    && audioSeconds >= STICKER_FORMAT.minAudioSeconds
    && Math.abs(videoSeconds - seconds) <= durationToleranceSeconds
    && Math.abs(audioSeconds - seconds) <= durationToleranceSeconds
    && Math.abs(videoSeconds - audioSeconds) <= syncToleranceSeconds;
}

function audioFromAdaptiveOgg(buffer, durationSeconds) {
  return {
    buffer,
    mimetype: AUDIO_STICKER_MIMETYPE,
    seconds: Math.max(1, Math.floor(durationSeconds)),
    ptt: false,
  };
}

/** Traduz falhas de conversão da arte em mensagens acionáveis. */
function explainConvertError(err, prefix) {
  const message = String(err?.message || err);
  if (message.includes('ffmpeg-not-found')) {
    return [
      '🎬 Vídeo/GIF precisa do *ffmpeg* para virar figurinha, e ele não está disponível neste servidor.',
      'Dica: use uma *imagem* (foto) como arte.',
    ].join('\n');
  }
  if (message.includes('sharp-unavailable')) {
    return 'Conversão de imagem indisponível (sharp). Reinstale as dependências com `npm install`.';
  }
  if (message.includes('media-too-large')) {
    return 'Mídia grande demais pra virar figurinha. Manda uma menor.';
  }
  return `Não consegui transformar essa mídia em figurinha. Tenta outra. (${prefix}figaudio)`;
}

/** Traduz falhas de envio (proto/upload/relay) em mensagens acionáveis. */
function explainSendError(err) {
  const message = String(err?.message || err);
  if (
    message.includes('media-upload-unavailable') ||
    message.includes('relay-unavailable') ||
    message.includes('audio-sticker-proto-incompatible')
  ) {
    return 'Não consigo enviar figurinha com áudio nesta versão do WhatsApp/Baileys agora.';
  }
  if (message.includes('audio-sticker-audio-invalid')) {
    return 'Não consegui preparar o áudio da figurinha. Tenta outro vídeo.';
  }
  if (message.includes('sticker-buffer-invalid') || message.includes('audio-sticker-media-invalid')) {
    return 'Não consegui montar a figurinha (arte inválida).';
  }
  return 'Não foi possível gerar a figurinha com áudio. Tenta de novo.';
}

/**
 * Áudio já existente na mensagem citada (reaproveitado sem upload).
 *
 * @param {object|null} rawMessage
 * @returns {object|null} objeto `AudioMessage`
 */
export function extractQuotedAudioMessage(rawMessage) {
  const content = rawMessage?.message || rawMessage;
  if (!content || typeof content !== 'object') return null;

  const ctx = findContextInfo(content);
  const quoted = ctx?.quotedMessage ? unwrapContent(ctx.quotedMessage) : null;
  const audio = quoted?.audioMessage;
  return audio && typeof audio === 'object' ? audio : null;
}

/**
 * @param {object} ctx contexto do roteador do Fun
 * @param {Function} [ctx.sendAudioSticker] sender injetado (`engine/sender`)
 * @param {Function} [ctx.resolveMedia] seam de teste para achar a mídia
 * @param {Function} [ctx.downloadMedia] seam de teste para o download (só a arte)
 * @param {Function} [ctx.extractAudio] seam de teste para a extração (ffmpeg)
 */
export async function handleFigAudioCommand({
  funConfig,
  args = [],
  reply,
  replyToChat,
  rawMessage,
  sock,
  chatJid,
  sendAudioSticker,
  resolveMedia = resolveAllMediaFromRawMessage,
  downloadMedia = downloadResolvedMediaItem,
  extractAudio = extractAudioTrack,
  convertSticker = convertToSticker,
  resolveFfmpeg = resolveFfmpegBinary,
  searchAdaptive = searchAdaptiveCbr,
  getLogger,
} = {}) {
  const prefix = funConfig?.prefix || '/';
  // status no mesmo chat da mídia (não no DM de rank)
  const say = typeof replyToChat === 'function' ? replyToChat : reply;
  const logger = getLogger?.() || null;
  const ffmpegPath = String(funConfig?.stickerFfmpegPath || '').trim();
  const maxBytes = Number(funConfig?.stickerMaxBytes) || DEFAULT_MAX_MEDIA_BYTES;
  const adaptive = funConfig?.stickerStrategy === 'adaptive-cbr';

  if (typeof sendAudioSticker !== 'function') {
    await say(fmt.notAvailable({ command: 'figaudio' }));
    return { handled: true, reason: 'no-audio-sticker-sender' };
  }

  if (!rawMessage) {
    await say(usageText(prefix, adaptive));
    return { handled: true, reason: 'no-raw-message' };
  }

  const rangeText = args.join(' ');
  const explicitWindow = parseExplicitWindow(rangeText);
  if (rangeText && !explicitWindow && (adaptive || /^[+\d–—-]/u.test(rangeText))) {
    await say(`O trecho precisa ter pelo menos meio segundo. ${clipUsageText(prefix)}`);
    return { handled: true, reason: 'invalid-sticker-window' };
  }
  if (explicitWindow && !adaptive) {
    await say(`O recorte de vídeo em \`${prefix}figaudio\` precisa da estratégia adaptativa habilitada.`);
    return { handled: true, reason: 'sticker-window-unavailable' };
  }

  const found = resolveMedia(rawMessage) || [];
  const mediaItem = found.find((item) =>
    isStickerMediaType(item.media?.messageType, item.media?.mimeType)
  );
  if (!mediaItem) {
    const hasAudioOnly = found.some((item) => item.media?.kind === 'audio');
    await say(hasAudioOnly ? mediaIsAudioText(prefix) : noMediaText(prefix));
    return { handled: true, reason: hasAudioOnly ? 'no-art-media' : 'no-media' };
  }

  await say('🎙️ Gerando figurinha com áudio…');

  const downloaded = await downloadMedia({
    rawMsg: rawMessage,
    mediaItem,
    sock,
    logger,
    maxBytes,
  });
  if (!downloaded?.ok) {
    if (downloaded?.reason === 'media-too-large') {
      await say('Arquivo grande demais (máx. ~12 MB). Manda um menor.');
      return { handled: true, reason: 'media-too-large' };
    }
    await say('Não consegui baixar a mídia. Tenta de novo.');
    return { handled: true, reason: downloaded?.reason || 'download-failed' };
  }

  const media = {
    buffer: downloaded.buffer,
    messageType: downloaded.messageType,
    mimeType: downloaded.mimeType,
    source: downloaded.source,
  };

  const animated = isAnimatedMediaType(media.messageType, media.mimeType);
  if (explicitWindow && !animated) {
    await say(clipUsageText(prefix));
    return { handled: true, reason: 'sticker-window-needs-video' };
  }

  let audio = null;
  let audioSource = null;
  let audioDetail = '';
  let stickerBuffer;
  let fallbackWindow;
  let deliveryNote;
  let adaptivePair = false;

  if (adaptive && animated) {
    const startedAt = performance.now();
    let result;
    try {
      result = await searchLocalVideo(media.buffer, { explicitWindow, ffmpegPath, resolveFfmpeg, searchAdaptive, logger });
    } catch (error) {
      result = { stopReason: 'search-failed', attempts: [{ errors: [error?.code || 'sticker-search-failed'] }] };
    }
    recordStickerCbrPreparation('figaudio', result, performance.now() - startedAt);
    if (result.best) {
      const { webp, ogg, plan, video, audio: measuredAudio } = result.best;
      stickerBuffer = webp;
      audio = audioFromAdaptiveOgg(ogg, measuredAudio.durationSeconds);
      audioSource = 'media';
      adaptivePair = true;
      logger?.info?.({
        strategy: 'adaptive-cbr', stopReason: result.stopReason, window: plan.window, explicit: Boolean(explicitWindow),
        sourceDurationSeconds: result.sourceDurationSeconds, trim: plan.trim?.removed, size: plan.size,
        fps: plan.framePlan.fps, quality: plan.quality, effort: plan.effort, preset: plan.preset, denoise: plan.denoise,
        webpBytes: webp.length, audioBytes: ogg.length, videoSeconds: video.durationSeconds,
        audioSeconds: measuredAudio.durationSeconds, heldTailSeconds: video.heldTailSeconds,
        attempts: result.attempts,
      }, 'Fun figaudio: par adaptativo pronto');
      const sourceSeconds = result.sourceDurationSeconds;
      if (result.sizeLimited === true) {
        deliveryNote = formatStickerSizeLimitNotice(video.durationSeconds);
      } else if (!explicitWindow && (result.sourceTruncated === true || plan.window.from > 0
        || (Number.isFinite(sourceSeconds) && sourceSeconds - plan.window.to > STICKER_LIMITS.durationToleranceSeconds))) {
        const duration = video.durationSeconds.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
        deliveryNote = `A figurinha usa um trecho de ${duration} s do vídeo. ${clipUsageText(prefix)}`;
      }
    } else {
      const attempts = result.attempts ?? [];
      const errors = attempts.flatMap((attempt) => attempt.errors ?? []);
      audioDetail = adaptiveAudioError(attempts);
      logger?.warn?.({ strategy: 'adaptive-cbr', stopReason: result.stopReason, window: result.window, errors },
        'Fun figaudio: busca adaptativa sem resultado');
      if (!explicitWindow && !audioDetail && result.fallbackAudio && canTryLegacyWindow(result.window)) {
        const { ogg, audio: measuredAudio } = result.fallbackAudio;
        fallbackWindow = result.window;
        audio = audioFromAdaptiveOgg(ogg, measuredAudio.durationSeconds);
        audioSource = 'media';
      } else if (explicitWindow || !audioDetail || audioDetail === FFMPEG_NOT_FOUND) {
        await say(audioDetail ? noAudioText(prefix, audioDetail) : adaptiveFailureText({ result, errors, explicitWindow, prefix }));
        return { handled: true, reason: 'adaptive-sticker-failed' };
      }
    }
  }

  // Trilha do próprio vídeo no conversor padrão.
  if (!audio && !audioDetail && animated) {
    try {
      const track = await extractAudio(media.buffer, {
        mimeType: media.mimeType,
        ffmpegPath,
        maxSeconds: MAX_AUDIO_STICKER_SECONDS,
      });
      audio = {
        buffer: track.buffer,
        mimetype: track.mimetype,
        seconds: track.seconds,
        ptt: false,
      };
      audioSource = 'media';
      // diagnóstico: se um vídeo específico falhar no cliente, este log mostra
      // o que foi gerado (duração medida no OGG, bytes, corte).
      logger?.info?.(
        {
          mediaType: media.messageType,
          mediaMime: media.mimeType,
          inputBytes: media.buffer?.length || 0,
          audioBytes: track.buffer.length,
          audioSeconds: track.seconds,
          measuredSeconds: track.measuredSeconds ?? null,
          maxVolumeDb: track.maxVolumeDb ?? null,
          truncated: Boolean(track.truncated),
        },
        'Fun figaudio: áudio do vídeo extraído'
      );
    } catch (err) {
      audioDetail = String(err?.message || err);
      logger?.warn?.(
        { err: { message: audioDetail }, messageType: media.messageType },
        'Fun figaudio: extração do áudio do vídeo falhou'
      );
    }
  }

  // 2º: áudio citado (foto respondendo um áudio)
  if (!audio) {
    const quotedAudio = extractQuotedAudioMessage(rawMessage);
    if (quotedAudio) {
      audio = { message: quotedAudio };
      audioSource = 'quoted';
    }
  }

  if (!audio) {
    await say(noAudioText(prefix, audioDetail));
    return { handled: true, reason: 'no-audio', detail: audioDetail || null };
  }

  if (!stickerBuffer) {
    try {
      const converted = await convertSticker(media.buffer, {
        messageType: media.messageType,
        mimeType: media.mimeType,
        ffmpegPath,
      });
      stickerBuffer = converted.buffer;
    } catch (err) {
      const message = String(err?.message || err);
      await say(explainConvertError(err, prefix));
      return { handled: true, reason: 'convert-failed', error: message };
    }
  }

  if (fallbackWindow) {
    if (!legacyMatchesWindow(stickerBuffer, audio.buffer, fallbackWindow)) {
      logger?.warn?.({ window: fallbackWindow }, 'Fun figaudio: conversor padrão não preservou a janela');
      await say(`O conversor padrão não manteve o mesmo trecho sincronizado. ${clipUsageText(prefix)}`);
      return { handled: true, reason: 'adaptive-sticker-fallback-mismatch' };
    }
    logger?.info?.({ strategy: 'ladder', window: fallbackWindow }, 'Fun figaudio: par compatível gerado pelo conversor padrão');
    deliveryNote = 'Usei o conversor padrão e mantive a duração e a sincronia do trecho.';
  }

  let deliveryStatus = 'failed';
  try {
    const sent = await sendAudioSticker(sock, chatJid, {
      stickerBuffer,
      audio,
      // Figurinhas com áudio usam isAnimated=true mesmo com arte estática.
      isAnimated: true,
    });
    deliveryStatus = sent?.skipped ? 'skipped' : 'sent';

    if (sent?.skipped) {
      logger?.warn?.({ reason: sent.reason }, 'Fun figaudio: envio ignorado pela fila/guard');
      return { handled: true, reason: `send-skipped:${sent.reason || 'unknown'}`, audioSource };
    }

    if (deliveryNote) {
      try {
        await say(deliveryNote);
      } catch (error) {
        logger?.warn?.({ code: error?.code }, 'Fun figaudio: aviso do resultado falhou');
      }
    }

    return {
      handled: true,
      reason: 'sent',
      audioSource,
      mediaType: media.messageType,
      mediaSource: media.source,
      stickerBytes: Buffer.isBuffer(stickerBuffer) ? stickerBuffer.length : 0,
      audioSeconds: audioSource === 'media'
        ? Number(audio.seconds || 0)
        : Number(audio.message?.seconds || 0),
    };
  } catch (err) {
    logger?.warn?.(
      { err: { message: String(err?.message || err) } },
      'Fun figaudio: envio falhou'
    );
    await say(explainSendError(err));
    return {
      handled: true,
      reason: 'send-failed',
      error: String(err?.message || err),
      audioSource,
    };
  } finally {
    if (adaptivePair) recordStickerCbrDelivery('figaudio', deliveryStatus);
  }
}
