import test from 'node:test';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { generateWAMessageContent } from 'baileys';
import { initDb } from '../db/index.js';
import { createFunModule } from '../fun/index.js';
import { createSocialAlbumService } from '../fun/services/socialAlbumService.js';
import { resolveCommandQueueRouting } from '../fun/commandQueueRouting.js';

await initDb();

const group = '12036391301@g.us';
const otherGroup = '12036391302@g.us';
const outsideWhitelist = '12036391303@g.us';
const owner = '5511943890103@s.whatsapp.net';
const ownerLid = '21254495710703@lid';
const foreign = '5511943890104@s.whatsapp.net';
const link = 'https://www.instagram.com/p/AlbumCode/';
const images = Array.from({ length: 8 }, (_unused, i) => Buffer.from(`photo-${i + 1}`));

function setup({ photos = images, truncated = false, imageOrdinals, videoOrdinal, videoOnly, albumService, rejectInteractive = false } = {}) {
  let sequence = 0;
  const config = {
    enabled: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [group, otherGroup],
    mentionUsers: false,
    personaEnabled: false,
    worldEventsEnabled: false,
    eventAutoSpawn: false,
  };
  const calls = [];
  const downloaded = [];
  const sock = {
    async sendMessage(jid, payload, options) {
      if (rejectInteractive && (payload.interactive || payload.list)) throw new Error('unsupported');
      const key = { id: `bot-${++sequence}`, remoteJid: jid, fromMe: true };
      const sent = { key, message: payload };
      calls.push({ jid, payload, options, sent });
      return sent;
    },
    async groupFetchAllParticipating() {
      return { [outsideWhitelist]: { participants: [{ id: ownerLid, phoneNumber: owner }] } };
    },
  };
  const bot = createFunModule({
    getConfig: () => config,
    socialAlbumService: albumService,
    socialMediaService: { fetchMedia: async (request) => {
      downloaded.push(request);
      if (request.videoOnly) return videoOnly(request);
      return { ok: true, images: photos, imageOrdinals, truncated, hasVideo: Boolean(videoOnly), videoOrdinal };
    } },
  });

  async function receive(message, { chatJid = group, who = owner, alternate, fromMe = false } = {}) {
    const isGroup = chatJid.endsWith('@g.us');
    const key = {
      id: `user-${++sequence}`, remoteJid: chatJid, fromMe,
      ...(isGroup ? { participant: who, participantAlt: alternate } : { remoteJidAlt: alternate }),
    };
    return bot.onIncomingMessage({
      sock, chatJid, actorJid: isGroup ? who : chatJid, isGroup, messageType: 'text',
      text: message.conversation || message.extendedTextMessage?.text || message.templateButtonReplyMessage?.selectedDisplayText || '',
      messageKey: key, rawMessage: { key, message },
    });
  }

  return { bot, config, calls, downloaded, sock, receive };
}

function tap(id, menuId, native = false) {
  const contextInfo = menuId ? { stanzaId: menuId } : {};
  return native
    ? { templateButtonReplyMessage: { selectedId: id, selectedDisplayText: '/saldo', contextInfo } }
    : { listResponseMessage: { singleSelectReply: { selectedRowId: id }, contextInfo } };
}

function typed(input, menuId) {
  return { extendedTextMessage: { text: `foto ${input}`, contextInfo: { stanzaId: menuId } } };
}

function action(payload, suffix) {
  const rows = payload.interactive?.nativeFlow.buttons || payload.list.sections.flatMap(({ rows }) => rows);
  return rows.find(({ id }) => id.endsWith(`:${suffix}`)).id;
}

test('uma foto chega direto e /figinsta converte JPEG em figurinha WebP estática', async () => {
  const jpeg = await sharp({ create: { width: 12, height: 12, channels: 3, background: 'red' } }).jpeg().toBuffer();
  const { calls, receive } = setup({ photos: [jpeg] });
  await receive({ conversation: `/insta ${link}` });
  assert.deepEqual(calls[0].payload, { image: jpeg, mimetype: 'image/jpeg' });
  assert.equal(calls[0].options.quoted.message.conversation, `/insta ${link}`);
  await receive({ conversation: `/figinsta ${link}` });
  assert.equal(calls[1].payload.sticker.subarray(8, 12).toString(), 'WEBP');
  assert.equal((await sharp(calls[1].payload.sticker).metadata()).pages, undefined);
  assert.equal(calls.length, 2);
});

test('duas fotos oferecem três botões nativos e uma foto é enviada com um toque no privado', async () => {
  const { calls, receive } = setup({ photos: images.slice(0, 2) });
  await receive({ conversation: `/insta ${link}` }, { chatJid: ownerLid });
  const [menu] = calls;
  const interactive = await generateWAMessageContent(menu.payload, {});
  assert.equal(interactive.interactiveMessage.nativeFlowMessage.buttons.length, 3);
  const message = tap(action(menu.payload, 'send-1'), menu.sent.key.id, true);
  const result = await receive(message, { chatJid: ownerLid });
  assert.deepEqual(result, { handled: true, skipFlows: true, reason: 'social-album-reply' });
  await receive(message, { chatJid: ownerLid });
  assert.deepEqual(calls.slice(1).map(({ jid, payload }) => ({ jid, payload })), [
    { jid: ownerLid, payload: { image: images[1], mimetype: 'image/jpeg' } },
  ]);
});

test('foto omitida preserva a numeração original nos botões e na resposta citada', async () => {
  const { calls, receive } = setup({ photos: [images[2], images[4]], imageOrdinals: [3, 5], truncated: true });
  await receive({ conversation: `/insta ${link}` });
  const [menu] = calls;
  assert.deepEqual(menu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Foto 3', 'Foto 5', 'Enviar todas']);
  assert.match(menu.payload.interactive.body, /foto 3/);
  assert.doesNotMatch(menu.payload.interactive.body, /foto 1/);
  await receive(typed('2', menu.sent.key.id));
  assert.equal(calls.length, 1);
  await receive(typed('5', menu.sent.key.id));
  assert.deepEqual(calls[1].payload, { image: images[4], mimetype: 'image/jpeg' });
});

test('álbum misto com uma foto solicita o vídeo somente após o toque e mantém a foto disponível', async () => {
  const video = Buffer.from('mp4');
  const { calls, receive, downloaded, config } = setup({
    photos: [images[2]], imageOrdinals: [3], videoOrdinal: 2, videoOnly: () => ({ ok: true, buffer: video }),
  });
  await receive({ conversation: `/insta ${link}` });
  const [menu] = calls;
  assert.equal(downloaded.length, 1);
  const buttons = menu.payload.interactive.nativeFlow.buttons;
  assert.deepEqual(buttons.map((button) => button.text), ['Foto 3', 'Vídeo da publicação']);
  assert.ok(buttons.every((button) => !button.id.includes('https')));
  config.stickerFfmpegPath = 'current-ffmpeg';
  const selection = tap(action(menu.payload, 'video'), menu.sent.key.id, true);
  await Promise.all([receive(selection), receive(selection)]);
  assert.equal(downloaded.length, 2);
  assert.deepEqual(downloaded[1], {
    platform: 'instagram', url: link, videoOrdinal: 2, asSticker: false, videoOnly: true, ffmpegPath: 'current-ffmpeg',
  });
  assert.equal(calls[1].jid, group);
  assert.deepEqual(calls[1].payload, { video, mimetype: 'video/mp4' });
  const photosMenu = calls[2];
  assert.deepEqual(photosMenu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Foto 3']);
  await receive(tap(action(photosMenu.payload, 'send-0'), photosMenu.sent.key.id, true));
  assert.deepEqual(calls[3].payload, { image: images[2], mimetype: 'image/jpeg' });
});

test('duas fotos com vídeo usam lista e falha no vídeo mantém a seleção marcada', async () => {
  const { calls, receive, downloaded } = setup({
    photos: [images[0], images[2]], imageOrdinals: [1, 3], videoOnly: () => ({ ok: false, reason: 'unavailable' }),
  });
  await receive({ conversation: `/figinsta ${link}` });
  const menu = calls[0];
  assert.ok(menu.payload.list.sections[0].rows.some((row) => row.title === 'Figurinha do vídeo'));
  await receive(tap(action(menu.payload, 'photo-1'), menu.sent.key.id));
  const selectedMenu = calls.at(-1);
  await receive(typed('vídeo', selectedMenu.sent.key.id));
  assert.equal(downloaded.length, 2);
  assert.equal(downloaded[1].asSticker, true);
  assert.equal(downloaded[1].videoOnly, true);
  assert.match(calls.at(-2).payload.text, /ainda pode escolher as fotos/);
  assert.match(calls.at(-1).payload.text, /✓ Foto 3/);
});

test('lista paginada envia só a seleção, na ordem da publicação e em um álbum associado', async () => {
  const { calls, receive } = setup({ truncated: true });
  await receive({ conversation: `/insta ${link}` });
  let menu = calls.at(-1);
  assert.match(menu.payload.list.body, /fotos disponíveis neste pedido/);
  const firstPage = await generateWAMessageContent(menu.payload, {});
  assert.ok(firstPage.listMessage.sections[0].rows.length <= 10);
  await receive(tap(action(menu.payload, 'next'), menu.sent.key.id));
  menu = calls.at(-1);
  await receive(tap(action(menu.payload, 'photo-6'), menu.sent.key.id));
  menu = calls.at(-1);
  await receive(tap(action(menu.payload, 'previous'), menu.sent.key.id));
  menu = calls.at(-1);
  await receive(tap(action(menu.payload, 'photo-1'), menu.sent.key.id));
  menu = calls.at(-1);
  assert.match(menu.payload.list.body, /2 fotos marcadas/);
  const deliver = tap(action(menu.payload, 'send'), menu.sent.key.id);
  await Promise.all([receive(deliver), receive(deliver)]);
  const [parent, ...children] = calls.slice(5);
  assert.deepEqual(parent.payload.album, { expectedImageCount: 2, expectedVideoCount: 0 });
  const wireAlbum = await generateWAMessageContent(parent.payload, {});
  assert.equal(wireAlbum.albumMessage.expectedImageCount, 2);
  assert.deepEqual(children.map((child) => child.payload.image), [images[1], images[6]]);
  assert.ok(children.every(({ jid, payload }) => jid === group && payload.association.type === 'MEDIA_ALBUM' && payload.association.parent === parent.sent));
});

test('cópia em outro chat, membro diferente, próprio bot, menu anterior e seleção expirada são ignorados', async () => {
  let time = 0;
  const { calls, receive } = setup({ albumService: createSocialAlbumService({ now: () => time }) });
  await receive({ conversation: `/insta ${link}` }, { who: ownerLid, alternate: owner });
  const [first] = calls;
  const firstChoice = tap(action(first.payload, 'photo-0'), first.sent.key.id);
  await receive(firstChoice, { chatJid: otherGroup });
  await receive(firstChoice, { who: foreign });
  await receive(firstChoice, { who: ownerLid.replace('@lid', '@s.whatsapp.net') });
  await receive(firstChoice, { fromMe: true });
  assert.equal(calls.length, 1);
  await receive(firstChoice, { who: owner });
  assert.equal(calls.length, 2);
  await receive(firstChoice, { who: owner });
  assert.equal(calls.length, 2);
  const current = calls[1];
  time = 120_001;
  await receive(tap(action(current.payload, 'all'), current.sent.key.id));
  assert.equal(calls.length, 2);
});

test('privado valida novamente grupo em comum e configuração antes de entregar o álbum', async () => {
  const { calls, receive, sock, config } = setup();
  const options = { chatJid: owner };
  await receive({ conversation: `/insta ${link}` }, options);
  let menu = calls.at(-1);
  const groupFetch = sock.groupFetchAllParticipating;
  sock.groupFetchAllParticipating = async () => ({});
  await receive(tap(action(menu.payload, 'all'), menu.sent.key.id), options);
  assert.equal(calls.length, 1);

  sock.groupFetchAllParticipating = groupFetch;
  await receive({ conversation: `/insta ${link}` }, options);
  menu = calls.at(-1);
  config.disabledCommands = ['insta'];
  await receive(tap(action(menu.payload, 'all'), menu.sent.key.id), options);
  assert.equal(calls.length, 2);
  config.disabledCommands = [];
  await receive(tap(action(menu.payload, 'all'), menu.sent.key.id), options);
  assert.equal(calls.length, 2);
});

test('grupo revê comandos desativados antes de entregar todas as fotos', async () => {
  const { bot, calls, receive } = setup({ photos: images.slice(0, 2) });
  await receive({ conversation: `/insta ${link}` }, { chatJid: otherGroup });
  const [menu] = calls;
  const delivery = tap(action(menu.payload, 'all'), menu.sent.key.id, true);
  bot._services.groupRepository.upsertGroupSettings({ groupJid: otherGroup, disabledCommands: ['insta'] });
  await receive(delivery, { chatJid: otherGroup });
  assert.equal(calls.length, 1);
  bot._services.groupRepository.upsertGroupSettings({ groupJid: otherGroup, disabledCommands: [] });
  await receive(delivery, { chatJid: otherGroup });
  assert.equal(calls.length, 1);
});

test('cancelar revoga o próprio menu sem enviar mensagem depois de perder acesso ao privado', async () => {
  const { calls, config, receive } = setup();
  const options = { chatJid: owner };
  await receive({ conversation: `/insta ${link}` }, options);
  const [menu] = calls;
  config.allowDm = false;
  await receive(tap(action(menu.payload, 'cancel'), menu.sent.key.id), options);
  assert.equal(calls.length, 1);
  config.allowDm = true;
  await receive(tap(action(menu.payload, 'all'), menu.sent.key.id), options);
  assert.equal(calls.length, 1);
});

test('fallback citado permite enviar todas como figurinhas sem baixar novamente', async () => {
  const converted = [];
  const albumService = createSocialAlbumService({ toSticker: async (image, meta) => {
    converted.push(image);
    assert.equal(meta.mimeType, 'image/jpeg');
    return { buffer: image };
  } });
  const { calls, receive, downloaded } = setup({ photos: images.slice(0, 3), albumService, rejectInteractive: true });
  await receive({ conversation: `/figinsta ${link}` });
  const [menu] = calls;
  assert.match(menu.payload.text, /foto todas/);
  await receive(typed('todas', 'another-menu'));
  assert.equal(calls.length, 1);
  await receive(typed('todas', menu.sent.key.id));
  assert.deepEqual(converted, images.slice(0, 3));
  assert.deepEqual(calls.slice(1).map(({ payload }) => payload.sticker), converted);
  assert.equal(downloaded.length, 1);
});

test('seletor classifica envio por toque e resposta citada na fila de mídia', () => {
  const id = 'fun-album:0123456789abcdefghijkl:0:';
  const cases = [
    [tap(`${id}all`, 'menu', true), true],
    [tap(`${id}send-0`, 'menu', true), true],
    [tap(`${id}video`, 'menu'), true],
    [typed('vídeo', 'menu'), true],
    [typed('enviar', 'menu'), true],
    [typed('1, 4, 7', 'menu'), true],
    [tap(`${id}photo-0`, 'menu'), false],
    [tap('outro-app:all', 'menu'), false],
    [{ conversation: 'foto enviar' }, false],
  ];
  for (const [message, heavy] of cases) {
    const routing = resolveCommandQueueRouting({ chatJid: group, actorJid: owner, rawMessage: {
      key: { remoteJid: group, id: 'message' }, message,
    } });
    assert.equal(routing.requiresHeavyWork, heavy);
  }
});

test('álbum comum usa disco quando a memória está reservada e entrega as fotos selecionadas', async () => {
  const albumService = createSocialAlbumService();
  const largePhoto = Buffer.alloc(8 * 1024 * 1024);
  const menus = [];
  let release;
  const delivery = new Promise((resolve) => { release = resolve; });
  const transport = {
    async sendMenu(payload) {
      const id = `menu-${menus.length + 1}`;
      menus.push({ payload, id });
      return { key: { id } };
    },
    async sendPhotos() { await delivery; },
    async sendText() {},
  };
  const open = (jid) => albumService.open({
    images: [largePhoto, largePhoto, largePhoto], chatJid: group, command: 'insta',
    messageKey: { remoteJid: group, participant: jid }, transport,
  });
  assert.deepEqual(await open(owner), { ok: true });
  assert.deepEqual(await open(foreign), { ok: true });
  const sending = albumService.handle({
    reply: { id: action(menus[0].payload, 'all'), quotedId: menus[0].id }, chatJid: group,
    messageKey: { remoteJid: group, participant: owner }, authorize: async () => ({ allowed: true }), transport,
  });
  await Promise.resolve();
  assert.deepEqual(await open(ownerLid), { ok: true });
  assert.equal(menus.length, 3);
  release();
  assert.equal(await sending, true);
  let received;
  assert.equal(await albumService.handle({
    reply: { id: action(menus[2].payload, 'all'), quotedId: menus[2].id }, chatJid: group,
    messageKey: { remoteJid: group, participant: ownerLid }, authorize: async () => ({ allowed: true }),
    transport: { ...transport, sendPhotos: async photos => { received = photos; } },
  }), true);
  assert.deepEqual(received?.map(photo => photo.length), [largePhoto.length, largePhoto.length, largePhoto.length]);
  assert.deepEqual(await open(ownerLid), { ok: true });
});

test('quoted batch selects original numbers across pages once, only for the owner', async () => {
  const { calls, receive } = setup({ imageOrdinals: [1, 3, 4, 5, 6, 7, 8, 9] });
  await receive({ conversation: '/x https://x.com/example/status/123' });
  const id = calls[0].sent.key.id;
  const request = typed('9, 1,4, 4', id);
  await receive(request, { who: foreign });
  assert.equal(calls.length, 1);
  await receive(typed('1,2', id));
  assert.match(calls.at(-1).payload.text, /indisponíveis/);
  await receive(request);
  await receive(request);
  assert.deepEqual(calls.filter(c => c.payload.image).map(c => c.payload.image), [images[0], images[2], images[7]]);
});

test('figx uses interactive buttons or lists and delivers all selected stickers', async () => {
  const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: 'blue' } }).jpeg().toBuffer();
  for (const count of [2, 4, 20]) {
    const { calls, receive } = setup({ photos: Array(count).fill(jpeg) });
    await receive({ conversation: '/figx https://x.com/bunthebunnymeme/status/2132249041341739149?a=qOkIcX-phXiRmHgzXjE&s=20' });
    const [menu] = calls;
    const content = await generateWAMessageContent(menu.payload, {});
    if (count === 2) assert.equal(content.interactiveMessage.nativeFlowMessage.buttons.length, 3);
    else assert.ok(content.listMessage.sections[0].rows.length);
    assert.equal(calls.length, 1);
    await receive(tap(action(menu.payload, 'all'), menu.sent.key.id, count === 2));
    assert.equal(calls.length, count + 1);
    for (const { payload } of calls.slice(1)) assert.equal(payload.sticker.toString('ascii', 8, 12), 'WEBP');
  }
});

test('X album lists paginate and fall back to quoted text on interactive rejection', async () => {
  for (const command of ['x', 'figx']) {
    const conversation = '/' + command + ' https://x.com/bunthebunnymeme/status/2132249041341739149';
    const photos = Array(17).fill(images[0]);
    const { calls, receive } = setup({ photos });
    await receive({ conversation });
    for (let page = 1; page < 4; page++) {
      const menu = calls.at(-1);
      await receive(tap(action(menu.payload, 'next'), menu.sent.key.id));
    }
    assert.equal(calls.at(-1).payload.list.sections[0].rows[1].title, 'Foto 17');
    const fallback = setup({ photos, rejectInteractive: true });
    await fallback.receive({ conversation });
    const menu = fallback.calls[0];
    assert.match(menu.payload.text, /foto todas/);
    await fallback.receive(typed('proxima', menu.sent.key.id));
    assert.match(fallback.calls.at(-1).payload.text, /foto 6/);
  }
});
