import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { getInteractiveResponse, normalizeMessageContent } from 'baileys';
import { FUN_SOCIAL_MEDIA_COMMANDS } from '../constants.js';
import { formatStickerSizeLimitNotice } from '../formatters/stickerDuration.js';
import { convertToSticker } from '../utils/stickerConvert.js';
import { recordStickerCbrDelivery } from '../utils/stickerCbrMetrics.js';
import { isMenuFormatUnsupported } from './interactionService.js';

const PREFIX = 'fun-album:';
const ITEM_COUNT = 20;
const PAGE_SIZE = 5;
const OPEN_LIMIT = 24;
const MEMORY_LIMIT = 48 * 1024 * 1024;
const TTL_MS = 120_000;
const AUDIO_ON = 'audio-on';
const AUDIO_OFF = 'audio-off';

function normalizeUserJid(value = '') {
  const match = /^(\d+)(?::\d+)?@(lid|s\.whatsapp\.net)$/.exec(String(value || '').trim());
  return match ? `${match[1]}@${match[2]}` : '';
}

function ownerJids(chatJid, key) {
  if (!key || key.fromMe || (key.remoteJid ?? key.remote_jid) !== chatJid) return [];
  const isGroup = chatJid.endsWith('@g.us');
  const primary = normalizeUserJid(isGroup ? key.participant : chatJid);
  const alternate = normalizeUserJid(isGroup
    ? key.participantAlt ?? key.participant_alt
    : key.remoteJidAlt ?? key.remote_jid_alt);
  if (!primary) return [];
  return alternate && alternate.endsWith('@lid') !== primary.endsWith('@lid') ? [primary, alternate] : [primary];
}

export function readSocialAlbumReply(message) {
  if (!message?.key || message.key.fromMe) return null;
  const interactive = getInteractiveResponse(message);
  if (interactive?.id?.startsWith(PREFIX)) return { id: interactive.id, quotedId: interactive.quotedId };

  const extendedText = normalizeMessageContent(message.message)?.extendedTextMessage;
  const quotedId = extendedText?.contextInfo?.stanzaId;
  if (!quotedId) return null;
  const text = String(extendedText.text ?? '').trim().toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
  const audio = /^(com|sem)\s+audio$/.exec(text);
  if (audio) return { input: `${audio[1]} audio`, quotedId };
  const batch = /^fotos?\s+([1-9]\d{0,3}(?:\s*,\s*[1-9]\d{0,3}){1,19})$/.exec(text);
  if (batch) return { ordinals: [...new Set(batch[1].split(',').map(Number))], quotedId };
  const photo = /^foto\s+([1-9]\d{0,3}|enviar|todas|video|cancelar|anterior|proxima)$/.exec(text);
  return photo ? { input: photo[1], quotedId } : null;
}

function makeActionId(session, action) {
  return `${PREFIX}${session.id}:${session.revision}:${action}`;
}

function quickReplyMenu(title, body, rows) {
  return { interactive: { header: { title }, body, nativeFlow: {
    buttons: rows.map(({ id, title: text }) => ({ type: 'quick_reply', id, text })),
  } } };
}

function formatAudioMenu(session, canUsePrivately) {
  const { buffer, audio, audioUnavailable } = session.audioChoice;
  const options = [
    ...(audio ? [[AUDIO_ON, 'Com áudio', 'com audio']] : []),
    ...(buffer ? [[AUDIO_OFF, 'Sem áudio', 'sem audio']] : []),
  ];
  const rows = options.map(([action, title]) => ({ id: makeActionId(session, action), title }));
  const title = 'Figurinha animada';
  const instructions = options.length === 2
    ? 'Como você quer receber a figurinha? Se os botões não aparecerem, cite esta mensagem e responda “com áudio” ou “sem áudio”.'
    : `Toque em ${options[0][1]} ou cite esta mensagem e responda “${options[0][1].toLowerCase()}”.`;
  const body = [
    ...(audioUnavailable ? ['Não consegui gerar uma versão com áudio sincronizado.'] : []),
    ...(!buffer ? ['A versão sem áudio não está disponível para esta figurinha.'] : []),
    instructions,
    ...(canUsePrivately ? ['Quer evitar mensagens no grupo? Pode usar este comando no meu privado.'] : []),
  ].join('\n\n');
  return {
    payload: quickReplyMenu(title, body, rows),
    fallbackText: `${title}\n${body}`,
    actions: new Map(options.map(([action]) => [makeActionId(session, action), action])),
    inputs: new Map(options.map(([action, , input]) => [input, makeActionId(session, action)])),
  };
}

function formatMenu(session, transport) {
  if (session.audioChoice) return formatAudioMenu(session, transport.canUsePrivately?.(session.command));
  const { images, imageOrdinals, video, page, pageSize, selected, truncated } = session;
  const start = page * pageSize;
  const end = Math.min(images.length, start + pageSize);
  const quickReplies = images.length === 1 || (images.length === 2 && pageSize === PAGE_SIZE);
  const rows = [];
  const actions = new Map();
  const inputs = new Map();

  function add(action, title, input, description) {
    const id = makeActionId(session, action);
    rows.push(description ? { id, title, description } : { id, title });
    actions.set(id, action);
    inputs.set(input, id);
  }

  for (let index = start; index < end; index++) {
    const marked = selected.has(index);
    const number = String(imageOrdinals[index]);
    if (quickReplies) add(`send-${index}`, `Foto ${number}`, number);
    else add(`photo-${index}`, `${marked ? '✓ ' : ''}Foto ${number}`, number, marked ? 'Toque para desmarcar' : 'Toque para marcar');
  }
  if (page > 0) add('previous', 'Página anterior', 'anterior');
  if (end < images.length) add('next', 'Próxima página', 'proxima');
  if (selected.size) add('send', `Enviar seleção (${selected.size})`, 'enviar');
  if (images.length > 1) add('all', 'Enviar todas', 'todas');
  if (video) add('video', session.asSticker ? 'Figurinha do vídeo' : 'Vídeo da publicação', 'video');
  if (!quickReplies) add('cancel', 'Cancelar', 'cancelar');

  const summary = selected.size
    ? `${selected.size} ${selected.size === 1 ? 'foto marcada' : 'fotos marcadas'}`
    : 'Nenhuma foto marcada';
  const title = session.asSticker ? 'Fotos para virar figurinha' : 'Escolher fotos';
  const photoCount = images.length === 1 ? '1 foto disponível' : `${images.length} fotos disponíveis`;
  const fallback = [`“foto ${imageOrdinals[start]}”`];
  if (!quickReplies) fallback.push('“foto enviar”');
  if (images.length > 1) fallback.push('“foto todas”');
  if (video) fallback.push('“foto vídeo”');
  const body = [
    `${quickReplies ? '' : `${summary} · `}${photoCount}${truncated ? ' neste pedido' : ''}.`,
    quickReplies ? 'Toque na mídia que deseja receber.' : 'Escolha uma foto, confirme na seta e abra o novo menu para marcar outra. Finalize em Enviar seleção.',
    ...(!quickReplies && images.length > 1 ? [
      `Para receber várias de uma vez, responda a este menu com "foto ${imageOrdinals.slice(0, 3).join(', ')}". Use os números desejados de qualquer página.`,
    ] : []),
    `O menu expira em 2 minutos. Se os controles estiverem desativados, cite o menu e responda ${fallback.join(', ')}.`,
  ].join('\n');
  const payload = quickReplies
    ? quickReplyMenu(title, body, rows)
    : { list: { title, body, buttonText: 'Selecionar fotos', sections: [{ title: `Página ${page + 1} de ${Math.ceil(images.length / pageSize)}`, rows }] } };
  const inputNames = [...inputs.keys()];
  const fallbackText = [title, body, ...rows.map((row, index) => `foto ${inputNames[index]} · ${row.title}`)].join('\n');

  return { payload, fallbackText, actions, inputs };
}

async function deliverPhotos(images, asSticker, transport, toSticker) {
  if (!asSticker) {
    const sent = await transport.sendPhotos(images);
    if (sent?.skipped) throw new Error('social-photos-not-sent');
    return;
  }
  for (const image of images) {
    const { buffer } = await toSticker(image, { messageType: 'image', mimeType: 'image/jpeg' });
    const sent = await transport.sendSticker(buffer);
    if (sent?.skipped) throw new Error('social-sticker-not-sent');
  }
}

export function getSocialAudioChoice(result) {
  if (result.audio) {
    const { buffer, audio, audioStickerBuffer, sizeLimitedSeconds } = result;
    return {
      buffer, audio,
      ...(audioStickerBuffer ? { audioStickerBuffer } : {}),
      ...(sizeLimitedSeconds === undefined ? {} : { sizeLimitedSeconds }),
    };
  }
  return result.audioUnavailable === true && result.buffer ? { buffer: result.buffer, audioUnavailable: true } : null;
}

function audioChoiceBytes(choice) {
  if (!choice) return 0;
  const { buffer, audio, audioStickerBuffer } = choice;
  const extraStickerBytes = audioStickerBuffer === buffer ? 0 : (audioStickerBuffer?.length ?? 0);
  return (buffer?.length ?? 0) + extraStickerBytes + (audio?.buffer.length ?? 0);
}

export function createSocialAlbumService({ now = Date.now, toSticker = convertToSticker } = {}) {
  const sessions = new Map();
  let bytesReserved = 0;

  function clearFiles(session) {
    if (session.dir) return rm(session.dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }

  function remove(session, reserveForDelivery = false) {
    if (!sessions.delete(session.id)) return;
    clearTimeout(session.timer);
    if (!reserveForDelivery) {
      bytesReserved -= session.bytes;
      void clearFiles(session);
    }
    session.images = [];
    session.audioChoice = null;
  }

  async function sendMenu(session, transport) {
    const { payload, fallbackText, actions, inputs } = formatMenu(session, transport);
    try {
      let sent;
      if (!session.plainMenu) {
        try {
          sent = await transport.sendMenu(payload);
        } catch (error) {
          if (!isMenuFormatUnsupported(error)) throw error;
          session.plainMenu = true;
        }
      }
      if (sessions.get(session.id) !== session) return;
      if (session.plainMenu) sent = await transport.sendMenu({ text: fallbackText });
      if (!sent?.key?.id || sent.skipped) throw new Error('social-album-menu-not-sent');
      session.menuId = sent.key.id;
      session.actions = actions;
      session.inputs = inputs;
    } catch (error) {
      throw Object.assign(new Error('social-album-menu-not-sent', { cause: error }), {
        code: 'SOCIAL_MENU_DELIVERY_FAILED',
      });
    }
  }

  async function open({ images = [], imageOrdinals = images.map((_image, index) => index + 1), video, audioChoice, truncated, asSticker, command, chatJid, messageKey, transport }) {
    if (!images.length && !audioChoice) return { ok: false, reason: 'unavailable' };
    if (!Array.isArray(imageOrdinals) || imageOrdinals.length !== images.length ||
        imageOrdinals.some((ordinal, index) => !Number.isInteger(ordinal) || ordinal <= (imageOrdinals[index - 1] || 0))) {
      return { ok: false, reason: 'unavailable' };
    }
    if (images.length === 1 && !video) {
      await deliverPhotos(images, asSticker, transport, toSticker);
      return { ok: true };
    }
    const owners = ownerJids(chatJid, messageKey);
    if (!owners.length) return { ok: false, reason: 'unavailable' };

    let bytes = images.reduce((total, image) => total + image.length, audioChoiceBytes(audioChoice));
    const previous = [...sessions.values()].find((session) => session.chatJid === chatJid && owners.some((jid) => session.owners.includes(jid)));
    if (images.length > ITEM_COUNT || (asSticker && bytes > MEMORY_LIMIT)) return { ok: false, reason: 'too-large' };
    const overBudget = bytesReserved - (previous?.bytes || 0) + bytes > MEMORY_LIMIT;
    const spill = overBudget && !asSticker && !audioChoice;
    if (spill) bytes = 0;
    if ((!previous && sessions.size >= OPEN_LIMIT) || (overBudget && !spill)) {
      return { ok: false, reason: 'busy' };
    }
    if (previous) remove(previous);

    const id = randomBytes(16).toString('base64url');
    const session = {
      id, images, imageOrdinals, video, audioChoice, bytes, truncated, chatJid, owners, asSticker, command,
      revision: 0, page: 0, pageSize: video ? PAGE_SIZE - 1 : PAGE_SIZE,
      plainMenu: false,
      selected: new Set(), busy: true, expiresAt: now() + TTL_MS,
    };
    session.timer = setTimeout(() => remove(session), TTL_MS);
    session.timer.unref();
    sessions.set(id, session);
    bytesReserved += bytes;
    try {
      if (spill) {
        const dir = await mkdtemp(path.join(os.tmpdir(), 'fun-album-'));
        try {
          const files = [];
          for (const image of images) {
            const file = path.join(dir, String(files.length));
            await writeFile(file, image);
            files.push(file);
          }
          if (!sessions.has(id)) return { ok: false, reason: 'unavailable' };
          session.images = files;
          session.dir = dir;
        } finally {
          if (!session.dir) await clearFiles({ dir });
        }
      }
      await sendMenu(session, transport);
      return { ok: true };
    } catch {
      remove(session);
      return { ok: false, reason: 'send-failed' };
    } finally {
      session.busy = false;
    }
  }

  async function selectLinkedVideo(session, allowAudio, transport) {
    session.revision++;
    // An authorized video transfer can outlast the menu's selection window.
    if (!session.asSticker) {
      clearTimeout(session.timer);
      session.expiresAt = Infinity;
    }
    try {
      const sendFile = async (file) => {
        if (sessions.get(session.id) !== session || session.expiresAt <= now()) return { skipped: true };
        return transport.sendVideo(file);
      };
      const result = await transport.fetchLinkedVideo(session.video, session.asSticker, allowAudio, session.asSticker ? undefined : sendFile);
      if (sessions.get(session.id) !== session || session.expiresAt <= now()) return;
      const audioChoice = session.asSticker && allowAudio ? getSocialAudioChoice(result) : null;
      if (result.delivered) {
        session.video = null;
      } else if (audioChoice) {
        const bytes = audioChoiceBytes(audioChoice);
        if (bytesReserved + bytes > MEMORY_LIMIT) {
          await transport.sendText('Há muitos pedidos de mídia em aberto. Tente escolher o vídeo novamente em instantes.');
        } else {
          session.audioChoice = audioChoice;
          session.bytes += bytes;
          bytesReserved += bytes;
          session.video = null;
        }
      } else {
        const send = session.asSticker ? transport.sendSticker : transport.sendVideo;
        const sent = await send(result.buffer);
        if (sent?.skipped) throw new Error('social-album-video-not-sent');
        session.video = null;
      }
    } catch {
      if (sessions.get(session.id) === session) {
        await transport.sendText('Não consegui enviar o vídeo da publicação. Você ainda pode escolher as fotos.');
      }
    } finally {
      if (!session.asSticker && sessions.get(session.id) === session) {
        session.expiresAt = now() + TTL_MS;
        session.timer = setTimeout(() => remove(session), TTL_MS);
        session.timer.unref();
      }
    }
    if (sessions.get(session.id) === session) await sendMenu(session, transport);
  }

  async function deliverAudioChoice(session, withAudio, allowAudio, transport) {
    session.revision++;
    if (withAudio && !allowAudio) {
      const { buffer } = session.audioChoice;
      const bytes = audioChoiceBytes(session.audioChoice) - (buffer?.length ?? 0);
      session.audioChoice = buffer ? { buffer } : null;
      session.bytes -= bytes;
      bytesReserved -= bytes;
      if (!session.audioChoice && !session.images.length) remove(session);
      const message = buffer
        ? 'Figurinhas com áudio estão desativadas aqui. Você ainda pode escolher Sem áudio.'
        : 'Figurinhas com áudio estão desativadas aqui.';
      await transport.sendText(message);
      if (sessions.get(session.id) === session) await sendMenu(session, transport);
      return;
    }

    const choice = session.audioChoice;
    const bytes = audioChoiceBytes(choice);
    session.audioChoice = null;
    session.bytes -= bytes;
    if (!session.images.length) remove(session);
    const adaptivePair = withAudio && choice.audioStickerBuffer && choice.audioStickerBuffer !== choice.buffer;
    let deliveryStatus = 'failed';
    try {
      const sent = withAudio
        ? await transport.sendAudioSticker({
            stickerBuffer: choice.audioStickerBuffer ?? choice.buffer, audio: choice.audio, isAnimated: true,
          })
        : await transport.sendSticker(choice.buffer);
      deliveryStatus = sent?.skipped ? 'skipped' : 'sent';
      if (sent?.skipped) throw new Error('social-audio-choice-not-sent');
    } catch {
      await transport.sendText(`Não consegui enviar a figurinha ${withAudio ? 'com áudio' : 'sem áudio'}.`);
    } finally {
      bytesReserved -= bytes;
      if (adaptivePair) recordStickerCbrDelivery(FUN_SOCIAL_MEDIA_COMMANDS[session.command]?.platform, deliveryStatus);
    }
    if (withAudio && deliveryStatus === 'sent') {
      const notice = formatStickerSizeLimitNotice(choice.sizeLimitedSeconds);
      if (notice) {
        try {
          await transport.sendText(notice);
        } catch {
          // O envio da figurinha já foi concluído.
        }
      }
    }
    if (sessions.get(session.id) === session) await sendMenu(session, transport);
  }

  async function handle({ reply, chatJid, messageKey, authorize, transport }) {
    const session = reply.id
      ? sessions.get(/^fun-album:([\w-]{22}):/.exec(reply.id)?.[1])
      : [...sessions.values()].find((item) => item.chatJid === chatJid && item.menuId === reply.quotedId);
    if (!session) return Boolean(reply.id);
    if (session.expiresAt <= now()) {
      remove(session);
      return true;
    }
    if (session.busy || session.chatJid !== chatJid || (reply.quotedId && reply.quotedId !== session.menuId)) return true;
    if (!ownerJids(chatJid, messageKey).some((jid) => session.owners.includes(jid))) return true;

    const batch = !session.audioChoice && reply.ordinals ? new Set(reply.ordinals) : null;
    const action = batch ? 'batch' : session.actions.get(reply.id || session.inputs.get(reply.input));
    if (!action) return true;

    session.busy = true;
    if (reply.input) session.plainMenu = true;
    try {
      let access;
      try {
        access = await authorize(session.command);
      } catch {
        // Falha de autorização invalida o seletor, inclusive no cancelamento.
      }
      if (sessions.get(session.id) !== session || session.expiresAt <= now()) return true;
      if (!access?.allowed || action === 'cancel') {
        remove(session);
        if (access?.allowed) await transport.sendText('Seleção cancelada.');
        return true;
      }

      if (action === 'video') {
        await selectLinkedVideo(session, access.allowAudio, transport);
      } else if (action === AUDIO_ON || action === AUDIO_OFF) {
        await deliverAudioChoice(session, action === AUDIO_ON, access.allowAudio, transport);
      } else if (batch || action === 'send' || action === 'all' || action.startsWith('send-')) {
        if (batch && [...batch].some(number => !session.imageOrdinals.includes(number))) {
          await transport.sendText('Há fotos indisponíveis nessa lista. Responda ao menu original usando apenas estes números: ' + session.imageOrdinals.join(', '));
          return true;
        }
        const picked = session.images.filter((_image, index) =>
          batch ? batch.has(session.imageOrdinals[index])
            : action === 'all' || action === `send-${index}` || session.selected.has(index));
        remove(session, true);
        try {
          const photos = session.dir ? await Promise.all(picked.map(file => readFile(file))) : picked;
          await deliverPhotos(photos, session.asSticker, transport, toSticker);
        } finally {
          bytesReserved -= session.bytes;
          await clearFiles(session);
        }
      } else {
        if (action === 'next') session.page++;
        else if (action === 'previous') session.page--;
        else {
          const index = Number(action.slice('photo-'.length));
          if (!session.selected.delete(index)) session.selected.add(index);
        }
        session.revision++;
        await sendMenu(session, transport);
      }
    } catch (error) {
      remove(session);
      if (error?.code !== 'SOCIAL_MENU_DELIVERY_FAILED') {
        await transport.sendText('Não consegui enviar a seleção completa. Envie o comando com o link novamente para tentar.');
      }
    } finally {
      session.busy = false;
    }
    return true;
  }

  return { open, handle };
}
