import { randomBytes } from 'node:crypto';
import { getInteractiveResponse } from 'baileys';

const PREFIX = 'fun:';
const MEDIA = 'fun:media:';
const MAX_TTL = 15 * 60_000;

// Apenas erros explícitos de formato permitem um segundo envio. Falhas de
// conexão podem ocorrer depois de o servidor aceitar a mensagem.
export function isMenuFormatUnsupported(error) {
  const message = String(error?.message || '').trim();
  return error?.code === 'MENU_FORMAT_UNSUPPORTED' ||
    message === 'Set exactly one of interactive.nativeFlow or interactive.carousel' ||
    message === 'buttonsMessage is no longer sent; use replyButtons or interactive (native flow) instead' ||
    /^(unsupported|not supported|unsupported message type|interactive messages? (?:is |are )?not supported)$/i
      .test(message);
}

export function readFunAction(message) {
  const reply = getInteractiveResponse(message);
  if (!reply) return null;
  const id = typeof reply.id === 'string' ? reply.id : '';
  return { id, quotedId: reply.quotedId, ours: id.startsWith(PREFIX), media: id.startsWith(MEDIA) };
}

// Só o servidor conhece o comando. O texto visível e o índice retornados
// pelo cliente não são instruções, nem mesmo para respostas malformadas.
export function createInteractionService({ now = Date.now, maxMenus = 1000 } = {}) {
  const menus = new Set();
  const actions = new Map();

  function discard(menu) {
    for (const id of menu.ids) actions.delete(id);
    menus.delete(menu);
  }

  async function send({ chatJid, actorJid, text, mentions = [], buttons, ttlMs = 300_000, sendMenu, sendFallback }) {
    if (!chatJid || !actorJid || !Array.isArray(buttons) || !buttons.length || buttons.length > 10 ||
        buttons.some(b => !b?.title || !b.command || b.command.length > 512)) {
      throw new Error('invalid-fun-menu');
    }
    const menu = { ids: [], chatJid, messageId: '', expires: 0 };
    const nativeButtons = buttons.map(({ title, media }) => {
      const id = (media ? MEDIA : PREFIX) + randomBytes(18).toString('base64url');
      menu.ids.push(id);
      return { type: 'quick_reply', id, text: title };
    });
    let sent;
    try {
      sent = await sendMenu({
        interactive: { body: text, nativeFlow: { buttons: nativeButtons } },
        mentions,
      });
    } catch (error) {
      if (!isMenuFormatUnsupported(error)) throw error;
      return sendFallback([text, ...buttons.map(b => b.command)].join('\n'));
    }
    if (sent?.skipped) return sent;
    if (!sent?.key?.id) return { skipped: true, reason: 'menu-delivery-unknown' };
    const timestamp = now();
    for (const previous of menus) if (previous.expires <= timestamp) discard(previous);
    if (menus.size >= maxMenus && menus.size) discard(menus.values().next().value);
    menu.messageId = sent?.key?.id;
    menu.expires = timestamp + Math.min(MAX_TTL, Math.max(0, Number(ttlMs) || 0));
    menus.add(menu);
    buttons.forEach(({ command, actorJid: target, challengeId }, i) => {
      actions.set(menu.ids[i], { menu, command, actorJid: target || actorJid, challengeId });
    });
    return sent;
  }

  function consume({ id, quotedId, chatJid, actorJid, resolve = jid => jid }) {
    const action = actions.get(id);
    if (!action) return null;
    const { menu, command, challengeId } = action;
    if (menu.expires <= now()) {
      discard(menu);
      return null;
    }
    if (menu.chatJid !== chatJid || !actorJid || actorJid !== resolve(action.actorJid) ||
        (menu.messageId && quotedId && menu.messageId !== quotedId)) return null;
    // Invalida todas as opções antes do primeiro await do comando.
    discard(menu);
    return { command, challengeId };
  }

  return { send, consume };
}
