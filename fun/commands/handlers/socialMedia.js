import { getSocialAudioChoice } from '../../services/socialAlbumService.js';

const PROGRESS_DELAY_MS = 2_500;

const ERRORS = {
  'instagram-age-restricted': 'O Instagram restringiu esta publicação por idade e o bot não consegue acessá-la sem uma conta elegível.',
  'dependency-missing': 'O servidor precisa do yt-dlp e do FFmpeg para baixar e converter vídeos.',
  'gallery-dependency-missing': 'O servidor precisa do gallery-dl para baixar fotos por link.',
  'unavailable': 'Não consegui baixar a mídia. Confira se a publicação é pública e contém um vídeo ou fotos.',
  'too-large': 'Essa mídia ultrapassa o limite de tamanho. Tente outra publicação.',
  'busy': 'Estou processando outros pedidos de mídia agora. Tente novamente em instantes.',
  'timeout': 'A mídia demorou demais para baixar ou converter. Tente novamente em instantes.',
  'conversion-failed': 'Não consegui converter a mídia. Tente outro link.',
};

export async function handleSocialMediaCommand({
  command, platform, name, asSticker, offerAudio, args, funConfig, socialMediaService, openSocialAlbum, reply, replySticker, replyVideo,
}) {
  const mediaType = platform === 'youtube' ? 'vídeo' : 'vídeo ou fotos';
  const usage = `Envie um link de publicação pública do ${name} com ${mediaType}. Use \`${funConfig.prefix || '/'}${command} <link>\`.`;
  if (args.length !== 1) {
    await reply(usage);
    return { handled: true, reason: 'invalid-link' };
  }

  const send = asSticker ? replySticker : replyVideo;
  if (typeof send !== 'function' || typeof socialMediaService?.fetchMedia !== 'function') {
    await reply('Este comando de mídia está indisponível agora.');
    return { handled: true, reason: 'media-unavailable' };
  }

  const requestAudio = asSticker && offerAudio && typeof openSocialAlbum === 'function';
  const url = args[0].replace(/^https\\:\/\//iu, 'https://');
  let progressTimer;
  if (command === 'tok' || platform === 'x') {
    progressTimer = setTimeout(async () => {
      try {
        await reply(platform === 'x' ? 'Buscando fotos e vídeos do X…' : 'Buscando a mídia do TikTok…');
      } catch {
        // O aviso é opcional. O resultado do download ainda pode ser enviado.
      }
    }, PROGRESS_DELAY_MS);
    progressTimer.unref();
  }

  let result;
  try {
    result = await socialMediaService.fetchMedia({
      platform,
      url,
      asSticker,
      ...(requestAudio ? { offerAudio: true } : {}),
      ...(requestAudio && funConfig.stickerStrategy === 'adaptive-cbr' ? { stickerStrategy: funConfig.stickerStrategy } : {}),
      ffmpegPath: funConfig.stickerFfmpegPath,
    }, asSticker ? undefined : replyVideo);
  } catch {
    result = { ok: false, reason: 'unavailable' };
  } finally {
    clearTimeout(progressTimer);
  }
  if (result.delivered) return { handled: true };
  if (result.reason === 'send-failed') {
    await reply('Não consegui enviar a mídia pelo WhatsApp. Tente novamente.');
    return { handled: true, reason: result.reason };
  }
  if (!result.ok) {
    const reason = result.reason === 'invalid-link' || Object.hasOwn(ERRORS, result.reason) ? result.reason : 'unavailable';
    const suggestUpload = platform === 'instagram' && asSticker
      && ['unavailable', 'instagram-age-restricted'].includes(reason);
    const hint = suggestUpload
      ? `\n\nSe você tem o vídeo e pode compartilhá-lo, envie o arquivo aqui e responda a ele com \`${funConfig.prefix || '/'}fig\`.` : '';
    await reply(reason === 'invalid-link' ? usage : ERRORS[reason] + hint);
    return { handled: true, reason };
  }

  try {
    const audioChoice = requestAudio ? getSocialAudioChoice(result) : null;
    if (result.images?.length || audioChoice) {
      const video = result.hasVideo === true ? {
        platform,
        url,
        ...(Number.isInteger(result.videoOrdinal) ? { videoOrdinal: result.videoOrdinal } : {}),
      } : null;
      const album = await openSocialAlbum?.({
        images: result.images, imageOrdinals: result.imageOrdinals, video, audioChoice, truncated: result.truncated, asSticker, command,
      });
      if (album?.ok) return { handled: true };
      if (album?.reason && Object.hasOwn(ERRORS, album.reason)) {
        await reply(ERRORS[album.reason]);
        return { handled: true, reason: album.reason };
      }
    } else {
      const sent = await send(result.buffer);
      if (sent?.skipped !== true) return { handled: true };
    }
  } catch {
    // O detalhe do transporte pode conter a URL ou metadados da mensagem.
  }
  await reply('Não consegui enviar a mídia pelo WhatsApp. Tente novamente.');
  return { handled: true, reason: 'send-failed' };
}
