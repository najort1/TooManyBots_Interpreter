/**
 * /figaudio · /figsom — figurinha com áudio.
 *
 * Mesmo fluxo do `/fig` (mídia com legenda no comando ou resposta a uma mídia),
 * com um detalhe: a figurinha resultado leva o **áudio do próprio vídeo** que o
 * usuário mandou. É o recurso de figurinha com som do WhatsApp, que não existe
 * no protocolo público do Baileys — o envio está em `utils/audioSticker.js`.
 *
 * Fontes:
 * - arte: imagem/vídeo/GIF/sticker da mensagem (ou da mensagem citada);
 * - áudio: trilha do vídeo/GIF (ffmpeg → OGG/Opus, cortada em 6s) ou, quando a
 *   arte não tem som (foto), o áudio que estiver citado na mensagem.
 */

import {
  downloadResolvedMediaItem,
  findContextInfo,
  resolveAllMediaFromRawMessage,
  unwrapContent,
} from '../../utils/mediaDownload.js';
import { convertToSticker, isAnimatedMediaType, isStickerMediaType } from '../../utils/stickerConvert.js';
import {
  AUDIO_TRACK_ERRORS,
  MAX_AUDIO_STICKER_SECONDS,
  extractAudioTrack,
} from '../../utils/videoAudioTrack.js';
import { fmt } from '../../messages/index.js';

/** Limite local do download da mídia (mesmo espírito do `/fig`). */
const DEFAULT_MAX_MEDIA_BYTES = 12 * 1024 * 1024;

function usageText(prefix) {
  return [
    '🎙️ *Figurinha com áudio*',
    `Envie um *vídeo com som* com a legenda \`${prefix}figaudio\` — você recebe a figurinha animada com o áudio do próprio vídeo.`,
    `Também funciona respondendo um vídeo com \`${prefix}figaudio\`.`,
    `_Sem som no vídeo? Responda um áudio e mande a foto com a legenda._`,
  ].join('\n');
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
      '🔇 O áudio desse vídeo é *curto demais* (menos de 1 segundo) para tocar na figurinha.',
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
  reply,
  replyToChat,
  rawMessage,
  sock,
  chatJid,
  sendAudioSticker,
  resolveMedia = resolveAllMediaFromRawMessage,
  downloadMedia = downloadResolvedMediaItem,
  extractAudio = extractAudioTrack,
  getLogger,
} = {}) {
  const prefix = funConfig?.prefix || '/';
  // status no mesmo chat da mídia (não no DM de rank)
  const say = typeof replyToChat === 'function' ? replyToChat : reply;
  const logger = getLogger?.() || null;
  const ffmpegPath = String(funConfig?.stickerFfmpegPath || '').trim();
  const maxBytes = Number(funConfig?.stickerMaxBytes) || DEFAULT_MAX_MEDIA_BYTES;

  if (typeof sendAudioSticker !== 'function') {
    await say(fmt.notAvailable({ command: 'figaudio' }));
    return { handled: true, reason: 'no-audio-sticker-sender' };
  }

  if (!rawMessage) {
    await say(usageText(prefix));
    return { handled: true, reason: 'no-raw-message' };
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

  // 1º: trilha do próprio vídeo/GIF
  let audio = null;
  let audioSource = null;
  let audioDetail = '';
  if (isAnimatedMediaType(media.messageType, media.mimeType)) {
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

  let stickerBuffer;
  try {
    const converted = await convertToSticker(media.buffer, {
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

  try {
    const sent = await sendAudioSticker(sock, chatJid, {
      stickerBuffer,
      audio,
      // O protocolo conhecido usa 256x256 e isAnimated=true mesmo com arte estática.
      isAnimated: true,
      width: 256,
      height: 256,
    });

    if (sent?.skipped) {
      logger?.warn?.({ reason: sent.reason }, 'Fun figaudio: envio ignorado pela fila/guard');
      return { handled: true, reason: `send-skipped:${sent.reason || 'unknown'}`, audioSource };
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
  }
}
