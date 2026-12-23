/**
 * utils/audioSticker.js
 *
 * Figurinha com áudio ("audio sticker") — o recurso do WhatsApp em que a
 * figurinha toca um áudio quando aberta.
 *
 * O Baileys codifica `audioStickerMessage.message.stickerMessage.audioMessage`
 * com o schema do protococktail.
 *
 * Áudio novo usa o metadado de streaming do arquivo cifrado. Para áudio
 * citado, reutilizamos os metadados da mídia, inclusive o sidecar existente.
 */

import { createCipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { rememberStickerAudio } from './stickerAudioCache.js';

/** Dimensões do canvas final produzido pelo conversor, também na versão compacta. */
export const AUDIO_STICKER_WIDTH = 512;
export const AUDIO_STICKER_HEIGHT = 512;

const STREAMING_CHUNK_BYTES = 64 * 1024;
const AES_BLOCK_BYTES = 16;
const MEDIA_MAC_BYTES = 10;

/** Erros estáveis para o handler traduzir em mensagens amigáveis. */
export const AUDIO_STICKER_ERRORS = Object.freeze({
  MEDIA_INVALID: 'audio-sticker-media-invalid',
  AUDIO_INVALID: 'audio-sticker-audio-invalid',
  UPLOAD_UNAVAILABLE: 'media-upload-unavailable',
  RELAY_UNAVAILABLE: 'relay-unavailable',
});

async function createAudioStreamingSidecar(buffer, audioMessage, getMediaKeys) {
  const mediaKey = audioMessage?.mediaKey;
  const fileHash = audioMessage?.fileEncSha256;
  if (!(mediaKey instanceof Uint8Array) || mediaKey.length !== 32
    || !(fileHash instanceof Uint8Array) || fileHash.length !== 32) {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }

  // O upload do Baileys cifra em AES-CBC e anexa o MAC do arquivo aos bytes cifrados.
  const { iv, cipherKey, macKey } = await getMediaKeys(mediaKey, 'audio');
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const fileMac = createHmac('sha256', macKey).update(iv).update(encrypted).digest().subarray(0, MEDIA_MAC_BYTES);
  const encryptedHash = createHash('sha256').update(encrypted).update(fileMac).digest();
  if (!timingSafeEqual(encryptedHash, fileHash)) {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }

  // Cada MAC de streaming autentica o bloco cifrado de 64 KiB com o bloco AES
  // anterior ou com o IV. O MAC do arquivo completo fica fora desses blocos.
  const sidecar = [];
  for (let offset = 0; offset < encrypted.length; offset += STREAMING_CHUNK_BYTES) {
    const previous = offset === 0 ? iv : encrypted.subarray(offset - AES_BLOCK_BYTES, offset);
    const chunk = encrypted.subarray(offset, offset + STREAMING_CHUNK_BYTES);
    const mac = createHmac('sha256', macKey).update(previous).update(chunk).digest().subarray(0, MEDIA_MAC_BYTES);
    sidecar.push(mac);
  }
  return Buffer.concat(sidecar);
}

/**
 * Copia o `audioMessage` citado removendo o `contextInfo`.
 *
 * O áudio citado pode ter sido ele próprio uma resposta; carregar o
 * `contextInfo` dele para dentro da figurinha infla a mensagem e não serve
 * para nada nesse contexto.
 *
 * @param {object} audioMessage objeto `AudioMessage` (proto ou plain object)
 * @returns {object} objeto equivalente sem `contextInfo`
 */
export function stripAudioQuoteContext(audioMessage) {
  if (!audioMessage || typeof audioMessage !== 'object') {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }
  if (!audioMessage.contextInfo) return audioMessage;
  const { contextInfo: _ignored, ...rest } = audioMessage;
  return rest;
}

/**
 * Monta a mensagem final do audio sticker a partir da mídia já enviada.
 *
 * O objeto externo usa a mídia preparada como protótipo (`__proto__`) para que
 * o Baileys continue classificando a mensagem como figurinha nos atributos do
 * stanza; o conteúdo real viaja em `audioStickerMessage`.
 *
 * @param {object} params
 * @param {object} params.prepared retorno de `prepareWAMessageMedia({ sticker })`
 * @param {object} params.audioMessage áudio (voz ou arquivo) a embutir
 * @param {Buffer} [params.messageSecret] segredo de contexto (32 bytes)
 * @param {number} [params.width]
 * @param {number} [params.height]
 * @param {boolean} [params.isAnimated]
 * @returns {object} mensagem pronta para `sock.relayMessage`
 */
export function buildAudioStickerMessage({
  prepared,
  audioMessage,
  messageSecret,
  width = AUDIO_STICKER_WIDTH,
  height = AUDIO_STICKER_HEIGHT,
  isAnimated = true,
} = {}) {
  if (!prepared?.stickerMessage) {
    throw new Error(AUDIO_STICKER_ERRORS.MEDIA_INVALID);
  }
  if (!audioMessage || typeof audioMessage !== 'object') {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }

  // `prepareWAMessageMedia` devolve um `proto.Message` com `stickerMessage` já
  // com url/mediaKey/fileEncSha256 do upload feito agora.
  prepared.stickerMessage.width = width;
  prepared.stickerMessage.height = height;
  prepared.stickerMessage.isAnimated = Boolean(isAnimated);
  prepared.stickerMessage.audioMessage = audioMessage;

  return {
    __proto__: prepared,
    audioStickerMessage: { message: prepared },
    messageContextInfo: {
      messageSecret: messageSecret || randomBytes(32),
    },
  };
}

/**
 * Faz upload da figurinha WebP e envia a mensagem com áudio embutido.
 *
 * @param {object} params
 * @param {object} params.sock socket Baileys conectado
 * @param {string} params.jid destino (grupo ou DM)
 * @param {Buffer} params.stickerBuffer WebP 512x512 (estático ou animado)
 * @param {{ message?: object, buffer?: Buffer, mimetype?: string, seconds?: number, ptt?: boolean }} params.audio
 *   áudio a embutir: `message` reaproveita um `AudioMessage` já existente
 *   (ex.: áudio citado) e `buffer` sobe uma trilha nova (ex.: áudio do vídeo).
 * @param {number} [params.width]
 * @param {number} [params.height]
 * @param {boolean} [params.isAnimated]
 * @param {object} [params.logger] logger pino opcional
 * @returns {Promise<{ ok: true, stickerBytes: number, audioSeconds: number, audioUploaded: boolean }>}
 */
export async function relayAudioSticker({
  sock,
  jid,
  stickerBuffer,
  audio,
  width = AUDIO_STICKER_WIDTH,
  height = AUDIO_STICKER_HEIGHT,
  isAnimated = true,
  logger = null,
} = {}) {
  if (!Buffer.isBuffer(stickerBuffer) || stickerBuffer.length === 0) {
    throw new Error(AUDIO_STICKER_ERRORS.MEDIA_INVALID);
  }
  if (!audio || typeof audio !== 'object') {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }
  if (!String(jid || '').trim()) throw new Error('jid-invalid');
  if (typeof sock?.relayMessage !== 'function') {
    throw new Error(AUDIO_STICKER_ERRORS.RELAY_UNAVAILABLE);
  }
  if (typeof sock?.waUploadToServer !== 'function') {
    throw new Error(AUDIO_STICKER_ERRORS.UPLOAD_UNAVAILABLE);
  }

  // Import tardio: mantém o custo do WAProto fora do boot de quem não usa o comando.
  const { getMediaKeys, prepareWAMessageMedia } = await import('baileys');

  const upload = sock.waUploadToServer;
  const mediaOptions = { upload, logger: logger || undefined };

  const prepared = await prepareWAMessageMedia(
    { sticker: stickerBuffer, isAnimated: Boolean(isAnimated) },
    mediaOptions
  );

  let audioMessage;
  let audioUploaded = false;
  if (audio.message && typeof audio.message === 'object') {
    // áudio já existe no servidor (citado): só referencia
    audioMessage = stripAudioQuoteContext(audio.message);
  } else if (Buffer.isBuffer(audio.buffer) && audio.buffer.length > 0) {
    // trilha nova (áudio do vídeo): precisa de upload para ganhar url/mediaKey
    const preparedAudio = await prepareWAMessageMedia(
      {
        audio: audio.buffer,
        mimetype: audio.mimetype || 'audio/ogg; codecs=opus',
        seconds: Number(audio.seconds) > 0 ? Number(audio.seconds) : undefined,
        ptt: Boolean(audio.ptt),
      },
      mediaOptions
    );
    audioMessage = preparedAudio.audioMessage;
    const sidecar = await createAudioStreamingSidecar(audio.buffer, audioMessage, getMediaKeys);
    audioMessage.streamingSidecar = sidecar;
    audioUploaded = true;
  } else {
    throw new Error(AUDIO_STICKER_ERRORS.AUDIO_INVALID);
  }

  const message = buildAudioStickerMessage({
    prepared,
    audioMessage,
    width,
    height,
    isAnimated,
  });

  const messageId = await sock.relayMessage(jid, message, {});
  rememberStickerAudio(jid, messageId, prepared.stickerMessage);

  return {
    ok: true,
    stickerBytes: stickerBuffer.length,
    audioSeconds: Number(audioMessage.seconds || 0),
    audioUploaded,
  };
}
