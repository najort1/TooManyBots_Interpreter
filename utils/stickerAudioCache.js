// A citação do Baileys pode omitir o áudio da figurinha. Só recuperamos a
// referência da mensagem original neste chat, nunca pelo WebP isoladamente.
const entries = new Map();
const TTL_MS = 60 * 60_000;
const MAX_ENTRIES = 512;
const keys = ['fileSha256', 'fileEncSha256', 'mediaKey'];

// Um único coletor fora do contexto assíncrono de cada mensagem.
setInterval(() => {
  const now = Date.now();
  for (const [key, entry] of entries) {
    if (entry.expires <= now) entries.delete(key);
  }
}, 60_000).unref();

function cacheKey(chat, id) {
  if (typeof chat !== 'string' || !chat || chat.length > 256 ||
      typeof id !== 'string' || !id || id.length > 256) return null;
  return JSON.stringify([chat, id]);
}

function reference(audio) {
  if (audio?.viewOnce || !(audio?.mediaKey instanceof Uint8Array) || audio.mediaKey.length !== 32) return null;
  const ref = {};
  for (const field of ['url', 'directPath', 'mimetype']) {
    const value = audio[field];
    if (typeof value === 'string' && value.length <= (field === 'mimetype' ? 128 : 8192)) ref[field] = value;
  }
  if (!ref.url && !ref.directPath) return null;
  for (const field of keys) {
    if (audio[field] instanceof Uint8Array && audio[field].length === 32) ref[field] = Buffer.from(audio[field]);
  }
  if (audio.waveform instanceof Uint8Array && audio.waveform.length <= 256) ref.waveform = Buffer.from(audio.waveform);
  for (const field of ['seconds', 'fileLength', 'mediaKeyTimestamp']) {
    const n = Number(audio[field]);
    if (audio[field] != null && Number.isSafeInteger(n) && n >= 0) ref[field] = n;
  }
  if (typeof audio.ptt === 'boolean') ref.ptt = audio.ptt;
  return ref;
}

export function rememberIncomingStickerAudio(chatJid, stanzaId, message) {
  const content = message?.ephemeralMessage?.message || message;
  const sticker = content?.audioStickerMessage?.message?.stickerMessage || content?.stickerMessage;
  rememberStickerAudio(chatJid, stanzaId, sticker);
}

export function rememberStickerAudio(chatJid, stanzaId, stickerMessage) {
  if (!stickerMessage?.audioMessage) return;
  const key = cacheKey(chatJid, stanzaId);
  if (!key) return;
  const audio = reference(stickerMessage.audioMessage);
  if (!audio) return;
  const fingerprints = {};
  for (const field of keys) {
    const value = stickerMessage[field];
    if (value instanceof Uint8Array && value.length === 32) fingerprints[field] = Buffer.from(value);
  }
  if (!Object.keys(fingerprints).length) return;
  const now = Date.now();
  if (entries.get(key)?.expires > now) return;
  entries.delete(key);
  if (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value);
  entries.set(key, { audio, fingerprints, expires: now + TTL_MS });
}

export function getStickerAudio(chatJid, stanzaId, stickerMessage) {
  const entry = entries.get(cacheKey(chatJid, stanzaId));
  if (!entry || !stickerMessage || Date.now() >= entry.expires) return null;
  let match = false;
  for (const field of keys) {
    const value = stickerMessage[field];
    if (!entry.fingerprints[field] || value == null || value.length === 0) continue;
    if (!(value instanceof Uint8Array) || !entry.fingerprints[field].equals(value)) return null;
    match = true;
  }
  return match ? reference(entry.audio) : null;
}
