import { createHash, randomUUID } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { encryptedStream, generateWAMessageFromContent, proto } from 'baileys';
import { zipSync } from 'fflate';
import sharp from 'sharp';

const background = { r: 0, g: 0, b: 0, alpha: 0 };
const resize = (data, size) => sharp(data)
  .resize(size, size, { fit: 'contain', background }).png().toBuffer();

async function preview(stickers) {
  if (stickers.length < 4) return resize(stickers[0].data, 600);
  const cells = await Promise.all(stickers.slice(0, 4).map(async ({ data }, i) => ({
    input: await resize(data, 250),
    left: 25 + 300 * (i % 2),
    top: 25 + 300 * Math.floor(i / 2),
  })));
  return sharp({ create: { width: 600, height: 600, channels: 4, background } })
    .composite(cells).png().toBuffer();
}

// O gerador de stickerPack do Baileys 7.2.4 descarta o campo Sticker.Audio.
// O descritor aponta para a faixa no mesmo ZIP, sem uma URL externa.
function buildArchive(stickers, icon, trayIconFileName) {
  const entries = { [trayIconFileName]: icon };
  function add(data, extension) {
    if (!Buffer.isBuffer(data) || !data.length || data.length > 1024 * 1024) {
      throw new Error('invalid-pack-entry');
    }
    const fileSha256 = createHash('sha256').update(data).digest();
    const fileName = fileSha256.toString('base64').replaceAll('/', '-') + extension;
    entries[fileName] = data;
    return { fileName, fileSha256 };
  }
  const descriptors = stickers.map(({ data, audio }) => {
    const { fileName } = add(data, '.webp');
    const item = {
      fileName, mimetype: 'image/webp',
      isAnimated: data.toString('ascii', 12, 16) === 'VP8X' && !!(data[20] & 2),
    };
    if (audio) {
      const { mimetype, waveform } = audio;
      const extension = mimetype.startsWith('audio/ogg') ? '.ogg' : '.m4a';
      item.audio = { ...add(audio.data, extension), mimetype, waveform };
    }
    return item;
  });
  const zip = zipSync(entries, { level: 0 });
  return { descriptors, data: Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength) };
}

async function upload(sock, data, mediaType, mediaKey) {
  const file = await encryptedStream(data, mediaType, { mediaKey });
  try {
    const result = await sock.waUploadToServer(file.encFilePath, {
      mediaType, fileEncSha256B64: file.fileEncSha256.toString('base64'),
    });
    if (!result?.directPath) throw new Error('pack-upload-missing-path');
    return { ...file, directPath: result.directPath };
  } finally {
    await unlink(file.encFilePath).catch(() => {});
  }
}

export async function relayAudioStickerPack(sock, jid, pack, { quoted } = {}) {
  const { name, publisher, stickers, cover } = pack;
  if (!stickers.length || stickers.length > 60 || !name || !publisher || jid.endsWith('@newsletter')) {
    throw new Error('invalid-audio-sticker-pack');
  }
  const stickerPackId = randomUUID();
  const trayIconFileName = stickerPackId + '.png';
  const icon = await resize(cover, 252);
  const { descriptors, data } = buildArchive(stickers, icon, trayIconFileName);
  const file = await upload(sock, data, 'sticker-pack');
  // A miniatura é opcional e compartilha a chave do pacote, como no Baileys.
  const thumb = await preview(stickers)
    .then(image => upload(sock, image, 'thumbnail-sticker-pack', file.mediaKey))
    .catch(() => null);
  const stickerPackMessage = {
    name, publisher, stickerPackId, trayIconFileName, stickers: descriptors,
    stickerPackSize: data.length, fileLength: file.fileLength, directPath: file.directPath,
    fileSha256: file.fileSha256, fileEncSha256: file.fileEncSha256,
    mediaKey: file.mediaKey, mediaKeyTimestamp: Math.floor(Date.now() / 1000),
    ...(thumb && {
      thumbnailDirectPath: thumb.directPath, thumbnailSha256: thumb.fileSha256,
      thumbnailEncSha256: thumb.fileEncSha256,
    }),
  };
  // Aplicar a citação no conteúdo interno antes de envolver o pacote.
  const sent = generateWAMessageFromContent(jid, { stickerPackMessage }, {
    quoted, userJid: sock.user?.id,
  });
  sent.message = proto.Message.create({ audioStickerPackMessage: { message: sent.message } });
  await sock.relayMessage(jid, sent.message, {
    messageId: sent.key.id,
    // getMessageType não desembrulha audioStickerPackMessage no Baileys 7.2.4.
    additionalAttributes: { type: 'media' },
  });
  return sent;
}
