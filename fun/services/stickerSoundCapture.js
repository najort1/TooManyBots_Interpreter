// A citação costuma perder a faixa. Leia apenas o conteúdo original, sem
// desembrulhar mensagens de visualização única, citações ou edições.
function readOriginal(rawMessage) {
  if (!rawMessage?.key || rawMessage.key.fromMe) return null;
  let content = rawMessage.message;
  let audioExpected = false;
  for (let depth = 0; depth < 5 && content; depth++) {
    if (content.viewOnceMessage || content.viewOnceMessageV2 || content.viewOnceMessageV2Extension) return null;
    const wrapper = content.ephemeralMessage || content.audioStickerMessage;
    if (wrapper) {
      if (wrapper === content.audioStickerMessage) audioExpected = true;
      content = wrapper.message;
      continue;
    }
    const sticker = content.stickerMessage;
    if (!sticker || sticker.viewOnce || sticker.audioMessage?.viewOnce) return null;
    return { sticker, audioExpected };
  }
  return null;
}

export function originalSticker(rawMessage) {
  return readOriginal(rawMessage)?.sticker ?? null;
}

export function createStickerSoundCapture({ now = Date.now, limit = 512 } = {}) {
  const pending = new Map();
  const keyOf = (chat, actor) => JSON.stringify([chat, actor]);

  function arm(chat, actor, { owner, packId, name }) {
    if (!chat || !actor || !owner) return false;
    // Sem destino, a escolha do pacote acontece após o recebimento da figurinha.
    if ((packId != null || name != null) && (!packId || !name)) return false;
    const key = keyOf(chat, actor);
    pending.delete(key);
    if (pending.size >= limit) pending.delete(pending.keys().next().value);
    pending.set(key, { owner, packId, name, expires: now() + 120_000 });
    return true;
  }

  function take(chat, actor) {
    const key = keyOf(chat, actor);
    const entry = pending.get(key);
    pending.delete(key);
    return entry && entry.expires > now() ? entry : null;
  }

  function consume(chat, actor, rawMessage, prefix) {
    if (!pending.size || rawMessage?.key?.remoteJid !== chat) return null;
    const source = readOriginal(rawMessage);
    if (!source) return null;
    const { sticker, audioExpected } = source;
    const target = take(chat, actor);
    if (!target) return null;
    return {
      command: prefix + 'figpack add' + (target.name ? ' ' + target.name : ''),
      challengeId: {
        type: 'sticker-pack-add', owner: target.owner, packId: target.packId,
        sticker, audio: sticker.audioMessage, original: true,
        ...(audioExpected && !sticker.audioMessage ? { audioExpected: true } : {}),
      },
    };
  }

  return { arm, consume, cancel: (chat, actor) => Boolean(take(chat, actor)) };
}
