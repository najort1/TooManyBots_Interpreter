/**
 * utils/audioSticker.js
 *
 * Figurinha com áudio ("audio sticker") — o recurso do WhatsApp em que a
 * figurinha toca um áudio quando aberta.
 *
 * O protocolo público (WAProto) empacotado no Baileys não expõe esse tipo de
 * mensagem. A comunidade descobriu que ele viaja em dois campos "futuros":
 *
 *   Message.audioStickerMessage            tag 1074 (FutureProofMessage)
 *     └─ field 1 (message)                   Message
 *        └─ stickerMessage                   tag 26  (StickerMessage comum)
 *           └─ audioMessage                  tag 210 (AudioMessage)
 *
 * Nada disso existe nos encoders gerados, então o envio depende de embrulhar
 * `encode` para escrever os campos manualmente (ver `patchAudioStickerEncoding`).
 * O patch é idempotente e só age em mensagens que carregam o campo extra:
 * figurinhas normais continuam sendo codificadas pelo caminho original.
 *
 * O áudio reaproveita o `audioMessage` já existente na mensagem citada — as
 * chaves de mídia (mediaKey/fileSha256/directPath) acompanham o objeto, então
 * não há novo upload nem download do áudio.
 */

import { randomBytes } from 'node:crypto';

/** Tag de `Message.audioStickerMessage` (campo 134, wire type 2). */
export const AUDIO_STICKER_TAG = 1074;
/** Número do campo em `Message` (1074 >> 3). */
export const AUDIO_STICKER_FIELD = 134;
/** Tag de `StickerMessage.audioMessage` (campo 26, wire type 2). */
export const AUDIO_STICKER_AUDIO_TAG = 210;
/** Número do campo em `StickerMessage` (210 >> 3). */
export const AUDIO_STICKER_AUDIO_FIELD = 26;
/** Marca deixada no encoder já embrulhado (garante idempotência do patch). */
export const AUDIO_STICKER_PATCH_FLAG = '__audioStickerPatched';

/** Dimensões declaradas na figurinha com áudio (padrão observado no protocolo). */
export const AUDIO_STICKER_WIDTH = 256;
export const AUDIO_STICKER_HEIGHT = 256;

/** Erros estáveis para o handler traduzir em mensagens amigáveis. */
export const AUDIO_STICKER_ERRORS = Object.freeze({
  PROTO_INCOMPATIBLE: 'audio-sticker-proto-incompatible',
  MEDIA_INVALID: 'audio-sticker-media-invalid',
  AUDIO_INVALID: 'audio-sticker-audio-invalid',
  UPLOAD_UNAVAILABLE: 'media-upload-unavailable',
  RELAY_UNAVAILABLE: 'relay-unavailable',
});

/**
 * Embrulha os encoders do proto para escrever os campos do audio sticker.
 *
 * @param {object} MessageClass classe `proto.Message` do Baileys (tem
 *   `StickerMessage`, `AudioMessage` e `FutureProofMessage` como tipos aninhados)
 * @returns {{ patched: number }} quantos encoders foram embrulhados agora
 */
export function patchAudioStickerEncoding(MessageClass) {
  const StickerMessage = MessageClass?.StickerMessage;
  const AudioMessage = MessageClass?.AudioMessage;
  const FutureProofMessage = MessageClass?.FutureProofMessage;

  if (
    typeof MessageClass?.encode !== 'function' ||
    typeof StickerMessage?.encode !== 'function' ||
    typeof AudioMessage?.encode !== 'function' ||
    typeof FutureProofMessage?.encode !== 'function'
  ) {
    throw new Error(AUDIO_STICKER_ERRORS.PROTO_INCOMPATIBLE);
  }

  const targets = [
    [MessageClass, 'audioStickerMessage', AUDIO_STICKER_TAG, FutureProofMessage],
    [StickerMessage, 'audioMessage', AUDIO_STICKER_AUDIO_TAG, AudioMessage],
  ];

  let patched = 0;
  for (const [type, field, tag, schema] of targets) {
    if (type.encode[AUDIO_STICKER_PATCH_FLAG]) continue;

    const encode = type.encode;
    const patchedEncode = (message, writer) =>
      message[field]
        ? schema.encode(message[field], encode(message, writer).uint32(tag).fork()).ldelim()
        : encode(message, writer);

    Object.defineProperty(patchedEncode, AUDIO_STICKER_PATCH_FLAG, { value: true });
    type.encode = patchedEncode;
    patched++;
  }

  return { patched };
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
  const { proto, prepareWAMessageMedia } = await import('baileys');
  const MessageClass = proto.Message;

  patchAudioStickerEncoding(MessageClass);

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

  await sock.relayMessage(jid, message, {});

  return {
    ok: true,
    stickerBytes: stickerBuffer.length,
    audioSeconds: Number(audioMessage.seconds || 0),
    audioUploaded,
  };
}
