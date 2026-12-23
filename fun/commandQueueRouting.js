import { isPerActorLlmCommand } from '../runtime/commandQueue.js';
import { parseMessage } from '../engine/messageParser.js';
import { parseFunCommand } from './commands/router.js';
import { FUN_COMMANDS, FUN_SOCIAL_MEDIA_COMMANDS } from './constants.js';
import { readSocialAlbumReply } from './services/socialAlbumService.js';
import { originalSticker } from './services/stickerSoundCapture.js';
import { readFunAction } from './services/interactionService.js';

function normalizeJid(value) {
  return String(value ?? '').trim();
}

export function resolveCommandQueueRouting({
  chatJid, actorJid, commandText, rawMessage, commandPrefix, stickerStrategy,
}) {
  const normalizedChatJid = normalizeJid(chatJid) || 'unknown';
  const mediaCommandText = commandText || (rawMessage ? parseMessage(rawMessage)?.text : '');
  const mediaCommand = parseFunCommand(mediaCommandText, commandPrefix)?.command;
  const albumReply = readSocialAlbumReply(rawMessage);
  const albumDelivery = Boolean(albumReply?.ordinals) || /:(?:send(?:-\d+)?|all|video|audio-on|audio-off)$/.test(albumReply?.id || '') ||
    /^(?:[1-9]\d{0,3}|enviar|todas|video|com audio|sem audio)$/.test(albumReply?.input || '');
  const adaptiveAudioSticker = stickerStrategy === 'adaptive-cbr' && mediaCommand === FUN_COMMANDS.STICKER_AUDIO;
  const stickerPack = mediaCommand === FUN_COMMANDS.STICKER_PACK || readFunAction(rawMessage)?.media === true;
  // Mesmo uma figurinha muda consome a captura. Ela deve aguardar o comando
  // na mesma classe de fila para não ultrapassar a ativação ou outro envio.
  const requiresHeavyWork = stickerPack || Boolean(originalSticker(rawMessage))
    || Object.hasOwn(FUN_SOCIAL_MEDIA_COMMANDS, mediaCommand) || albumDelivery || adaptiveAudioSticker;
  const mediaWork = requiresHeavyWork || albumReply || mediaCommand === FUN_COMMANDS.STICKER
    || mediaCommand === FUN_COMMANDS.STICKER_AUDIO;
  if (mediaWork && normalizeJid(actorJid)) {
    return { key: 'media:' + normalizedChatJid + ':' + normalizeJid(actorJid), serializationKey: '', requiresHeavyWork };
  }
  if (!isPerActorLlmCommand(commandText)) {
    return {
      key: normalizedChatJid,
      serializationKey: '',
      requiresHeavyWork,
    };
  }

  const normalizedActorJid = normalizeJid(actorJid) || normalizedChatJid;
  return {
    key: `${normalizedChatJid}:${normalizedActorJid}`,
    serializationKey: `llm:${normalizedChatJid}:${normalizedActorJid}`,
    requiresHeavyWork,
  };
}
