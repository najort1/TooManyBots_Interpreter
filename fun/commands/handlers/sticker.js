import { downloadAllResolvedMedia } from '../../utils/mediaDownload.js';
import { convertToSticker, isStickerMediaType } from '../../utils/stickerConvert.js';
import { fmt } from '../../messages/index.js';
import { describeFfmpegAvailability } from '../../../utils/ffmpegBinary.js';

/**
 * /fig · /sticker · /figurinha
 * Envie imagem/vídeo/GIF com a legenda do comando, ou responda a uma mídia com /fig.
 * Suporta múltiplas imagens em uma mensagem (álbum) e resposta a mensagem citada.
 */
export async function handleStickerCommand({
  funConfig,
  reply,
  replyToChat,
  replySticker,
  sock,
  rawMessage,
  getLogger,
}) {
  const p = funConfig?.prefix || '/';
  // status no mesmo chat da mídia (não no DM de rank)
  const say = typeof replyToChat === 'function' ? replyToChat : reply;
  // Permite fixar o binário do ffmpeg pela configuração do Fun (opcional).
  const ffmpegPathOption = String(funConfig?.stickerFfmpegPath || '').trim();

  if (typeof replySticker !== 'function') {
    await say(fmt.notAvailable({ command: 'fig' }));
    return { handled: true, reason: 'no-sticker-sender' };
  }

  if (!rawMessage) {
    await say(
      [
        '🎨 *Figurinha*',
        `Envie uma *imagem*, *GIF* ou *vídeo* com a legenda \`${p}fig\`,`,
        `ou *responda* uma mídia com \`${p}fig\`.`,
        `Também suporta *álbuns* (múltiplas imagens de uma vez).`,
      ].join('\n')
    );
    return { handled: true, reason: 'no-raw-message' };
  }

  await say('⏳ Gerando figurinha(s)…');

  const maxItemBytes = Number(funConfig?.stickerMaxBytes) || 12 * 1024 * 1024;
  const maxAlbumItems = Math.max(1, Math.floor(Number(funConfig?.stickerMaxAlbumItems) || 10));
  const maxAlbumTotalBytes = Math.max(
    maxItemBytes,
    Math.floor(Number(funConfig?.stickerMaxAlbumTotalBytes) || 30 * 1024 * 1024)
  );

  const downloaded = await downloadAllResolvedMedia({
    rawMsg: rawMessage,
    sock,
    logger: getLogger?.() || null,
    maxBytes: maxItemBytes,
    maxItems: maxAlbumItems,
    maxTotalBytes: maxAlbumTotalBytes,
  });

  // Filtra apenas os downloads bem-sucedidos
  const successful = downloaded.filter((d) => d.ok);
  const failed = downloaded.filter((d) => !d.ok);

  if (successful.length === 0) {
    // Todos falharam - usa a primeira razão de erro
    const firstFail = failed[0] || { reason: 'unknown' };
    if (firstFail.reason === 'no-media') {
      await say(
        [
          'Não achei imagem/vídeo nesta mensagem.',
          `Envie a mídia com legenda \`${p}fig\` ou responda a ela com \`${p}fig\`.`,
          `Também funciona com álbuns (múltiplas imagens).`,
        ].join('\n')
      );
      return { handled: true, reason: 'no-media' };
    }
    if (firstFail.reason === 'album-too-many-items') {
      await say(`Álbum grande demais (máx. ${maxAlbumItems} itens por vez).`);
      return { handled: true, reason: 'album-too-many-items' };
    }
    if (firstFail.reason === 'album-too-large') {
      await say('Álbum excede o limite total de tamanho permitido. Mande menos mídias ou arquivos menores.');
      return { handled: true, reason: 'album-too-large' };
    }
    if (firstFail.reason === 'media-too-large') {
      await say('Arquivo grande demais (máx. ~12 MB). Manda um menor.');
      return { handled: true, reason: 'media-too-large' };
    }
    await say('Não consegui baixar a mídia. Tenta de novo.');
    return { handled: true, reason: firstFail.reason };
  }

  const results = [];
  let successCount = 0;
  let failCount = 0;

  for (const item of successful) {
    try {
      const { buffer, animated } = await convertToSticker(item.buffer, {
        messageType: item.messageType,
        mimeType: item.mimeType,
        ffmpegPath: ffmpegPathOption,
      });
      await replySticker(buffer);
      successCount++;
      results.push({ animated, bytes: buffer.length, source: item.source, albumIndex: item.albumIndex });
    } catch (err) {
      const msg = String(err?.message || err);
      failCount++;
      results.push({ error: msg, source: item.source, albumIndex: item.albumIndex });
      getLogger?.()?.warn?.(
        { err: { message: msg } },
        'Fun sticker convert failed for item'
      );
    }
  }

  if (successCount > 0) {
    if (successCount > 1) {
      await say(`✅ ${successCount} figurinha(s) criada(s)!`);
    }
    if (failed.some((f) => f.reason === 'album-too-large')) {
      await say('⚠️ Parte do álbum foi ignorada por exceder o limite total de bytes.');
    }
    return { handled: true, successCount, failCount, results };
  }

  // Se chegou aqui, todas falharam na conversão.
  // Agrega os erros de TODOS os itens: inspecionar apenas o primeiro escondia a
  // causa real quando a primeira mídia falhava por um motivo inespecífico.
  const errorMessages = results.filter((r) => r.error).map((r) => r.error);
  const firstError = errorMessages[0] || 'convert-failed';
  const hasError = (needle) => errorMessages.some((m) => m.includes(needle));

  if (hasError('ffmpeg-not-found')) {
    const availability = await describeFfmpegAvailability({ preferred: ffmpegPathOption });
    const lines = [
      '🎬 Figurinha animada precisa do *ffmpeg*, que não está disponível neste servidor.',
    ];
    if (availability.hint) lines.push(`👉 ${availability.hint}`);
    lines.push('Dica: uma *imagem* (foto) vira figurinha sem precisar de ffmpeg.');
    await say(lines.join('\n'));
    return { handled: true, reason: 'ffmpeg-not-found' };
  }
  if (hasError('sharp-unavailable')) {
    await say('Conversão de imagem indisponível (sharp). Reinstale as dependências com `npm install`.');
    return { handled: true, reason: 'sharp-unavailable' };
  }
  if (hasError('sticker-too-large')) {
    await say('A figurinha animada ficou acima do limite de 900 KB mesmo após compressão. Tente um vídeo/GIF mais curto.');
    return { handled: true, reason: 'sticker-too-large' };
  }
  if (hasError('media-too-large')) {
    await say('Mídia grande demais pra virar figurinha.');
    return { handled: true, reason: 'media-too-large' };
  }
  await say('Não foi possível gerar a(s) figurinha(s). Tente outra mídia.');
  return { handled: true, reason: 'convert-failed', error: firstError };
}