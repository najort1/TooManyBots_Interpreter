import test from 'node:test';
import assert from 'node:assert/strict';
import { generateWAMessageContent } from 'baileys';
import { initDb } from '../db/index.js';
import { createFunModule } from '../fun/index.js';
import { resolveCommandQueueRouting } from '../fun/commandQueueRouting.js';
import { createSocialAlbumService } from '../fun/services/socialAlbumService.js';
import { getLogBuffer } from '../fun/dashboard/logBuffer.js';

await initDb();

const owner = '5511999000710@s.whatsapp.net';
const other = '5511999000711@s.whatsapp.net';
const dmLid = '271852311715045@lid';
const youtube = 'https://youtu.be/dQw4w9WgXcQ';
const instagram = 'https://www.instagram.com/p/AlbumCode/';
const webp = Buffer.from('webp gerado');
const adaptiveWebp = Buffer.from('webp sincronizado');
const audio = { buffer: Buffer.from('ogg gerado'), mimetype: 'audio/ogg; codecs=opus', seconds: 3, ptt: false };
const audible = { ok: true, buffer: webp, audio };
const adaptiveAudible = { ...audible, audioStickerBuffer: adaptiveWebp };
let nextGroup = 712;

function setup({ fetch = () => audible, audioSendResult, rejectInteractive = false } = {}) {
  const group = `120363204${nextGroup++}@g.us`;
  let sequence = 0;
  const config = {
    enabled: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [group],
    mentionUsers: false,
    personaEnabled: false,
    worldEventsEnabled: false,
    qmpEnabled: false,
  };
  const outgoing = [];
  const requests = [];
  let isMember = true;
  const sock = {
    async sendMessage(jid, payload, options) {
      if (rejectInteractive && (payload.interactive || payload.list)) {
        throw Object.assign(new Error('formato interativo indisponível'), { code: 'MENU_FORMAT_UNSUPPORTED' });
      }
      const key = { id: `bot-${++sequence}`, remoteJid: jid, fromMe: true };
      outgoing.push({ jid, payload, options, key });
      return { key, message: payload };
    },
    async groupFetchAllParticipating() {
      return isMember ? { [group]: { participants: [{ id: dmLid, phoneNumber: owner }] } } : {};
    },
  };
  const bot = createFunModule({
    getConfig: () => config,
    socialAlbumService: createSocialAlbumService({ toSticker: async (buffer) => ({ buffer }) }),
    socialMediaService: { fetchMedia: async (request) => {
      requests.push(request);
      return fetch(request);
    } },
    async sendAudioSticker(_sock, jid, payload, options) {
      outgoing.push({ jid, audioSticker: payload, options });
      return audioSendResult;
    },
  });
  bot.init();
  bot._services.groupRepository.upsertGroupSettings({
    groupJid: group, personaEnabled: false, worldEventsEnabled: false,
    happyHourAutoEnabled: false, marketAutoEnabled: false, levelUpAnnounce: false,
  });

  async function receive(message, { jid = group, actor = owner } = {}) {
    const isGroup = jid.endsWith('@g.us');
    const key = { id: `in-${++sequence}`, remoteJid: jid, ...(isGroup ? { participant: actor } : {}) };
    const rawMessage = { key, message };
    const result = await bot.onIncomingMessage({
      sock, chatJid: jid, actorJid: isGroup ? actor : jid, isGroup, messageType: 'text',
      text: message.conversation || message.extendedTextMessage?.text || '', messageKey: key, rawMessage,
    });
    return { result, rawMessage };
  }

  return { bot, group, config, receive, outgoing, requests, setMember: (value) => { isMember = value; } };
}

function tap(menu, suffix, quote = menu.key.id) {
  const native = menu.payload.interactive?.nativeFlow.buttons;
  const options = native || menu.payload.list.sections.flatMap(({ rows }) => rows);
  const { id } = options.find((option) => option.id.endsWith(`:${suffix}`));
  const contextInfo = { stanzaId: quote };
  return native
    ? { templateButtonReplyMessage: { selectedId: id, contextInfo } }
    : { listResponseMessage: { singleSelectReply: { selectedRowId: id }, contextInfo } };
}

function quoted(text, menu) {
  return { extendedTextMessage: { text, contextInfo: { stanzaId: menu.key.id } } };
}

test('vídeo audível oferece dois quick replies reais e entrega o som uma vez, usando a mídia em memória', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const { group, receive, outgoing, requests } = setup();
  await receive({ conversation: `/figyt ${youtube}` });
  const [menu] = outgoing;
  assert.equal(outgoing.length, 1);
  assert.deepEqual(menu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Com áudio', 'Sem áudio']);
  assert.match(menu.payload.interactive.body, /Pode usar este comando no meu privado/);
  const wire = await generateWAMessageContent(menu.payload, {});
  assert.equal(wire.interactiveMessage.nativeFlowMessage.buttons.length, 2);
  const action = tap(menu, 'audio-on');
  await receive(action, { actor: other });
  await receive(tap(menu, 'audio-on', 'outra-mensagem'));
  assert.equal(outgoing.length, 1);

  const [first] = await Promise.all([receive(action), receive(action)]);
  assert.equal(first.result.reason, 'social-album-reply');
  assert.equal(outgoing.length, 2);
  const sent = outgoing[1];
  assert.equal(sent.jid, group);
  assert.equal(sent.options.quoted, first.rawMessage);
  assert.deepEqual(sent.audioSticker, { stickerBuffer: webp, audio, isAnimated: true });
  assert.deepEqual(requests, [{ platform: 'youtube', url: youtube, asSticker: true, offerAudio: true, ffmpegPath: '' }]);
  assert.equal(logs.getLogs({ domain: 'adaptive-cbr' }).total, before);
});

test('vídeo silencioso e foto avulsa chegam como figurinhas, sem menu', async () => {
  const { receive, outgoing } = setup({ fetch: ({ platform }) => platform === 'youtube'
    ? { ok: true, buffer: webp }
    : { ok: true, images: [Buffer.from('imagem jpg')] } });
  await receive({ conversation: `/figyt ${youtube}` });
  await receive({ conversation: `/figinsta ${instagram}` });
  assert.deepEqual(outgoing.map(({ payload }) => payload), [
    { sticker: webp }, { sticker: Buffer.from('imagem jpg') },
  ]);
});

test('comandos por link usam o WebP adaptativo na opção Com áudio e mantêm o WebP padrão em Sem áudio', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const { config, receive, outgoing, requests } = setup({ fetch: () => adaptiveAudible });
  config.stickerStrategy = 'adaptive-cbr';
  const commands = [
    ['figtok', 'https://vm.tiktok.com/Zexample/'],
    ['figinsta', instagram],
    ['figx', 'https://x.com/example/status/1'],
    ['figyt', youtube],
  ];
  for (const [command, link] of commands) {
    const { total: beforeMenu } = logs.getLogs({ domain: 'adaptive-cbr' });
    await receive({ conversation: `/${command} ${link}` });
    assert.equal(requests.at(-1).stickerStrategy, 'adaptive-cbr');
    assert.equal(logs.getLogs({ domain: 'adaptive-cbr' }).total, beforeMenu);
    await receive(tap(outgoing.at(-1), 'audio-on'));
    assert.deepEqual(outgoing.at(-1).audioSticker, { stickerBuffer: adaptiveWebp, audio, isAnimated: true });
  }
  await receive({ conversation: `/figyt ${youtube}` });
  await receive(tap(outgoing.at(-1), 'audio-off'));
  assert.deepEqual(outgoing.at(-1).payload, { sticker: webp });
  assert.equal(requests.length, 5);
  const events = logs.getLogs({ domain: 'adaptive-cbr' }).logs.slice(before);
  assert.deepEqual(events.map(({ details }) => details), ['tiktok', 'instagram', 'x', 'youtube'].map((route) =>
    ({ phase: 'delivery', route, status: 'sent' })));
});

test('figtok avisa o limite de tamanho após entregar o trecho com áudio uma única vez', async () => {
  const { config, receive, outgoing } = setup({ fetch: () => ({ ...adaptiveAudible, sizeLimitedSeconds: 20.255 }) });
  config.stickerStrategy = 'adaptive-cbr';
  const command = { conversation: '/figtok https://vm.tiktok.com/Zexample/' };
  await receive(command);
  const action = tap(outgoing[0], 'audio-on');
  await receive(action);
  await receive(action);
  assert.equal(outgoing.length, 3);
  assert.deepEqual(outgoing[1].audioSticker, { stickerBuffer: adaptiveWebp, audio, isAnimated: true });
  assert.equal(outgoing[2].payload.text, 'A figurinha ficou com 20,255 s de áudio para caber no limite de tamanho do WhatsApp.');

  await receive(command);
  await receive(tap(outgoing.at(-1), 'audio-off'));
  assert.equal(outgoing.length, 5);
  assert.deepEqual(outgoing.at(-1).payload, { sticker: webp });
});

test('falha ao avisar o tamanho mantém a entrega do áudio confirmada', async () => {
  const service = createSocialAlbumService();
  const chatJid = '120363204799@g.us';
  const messageKey = { remoteJid: chatJid, participant: owner };
  const menuKey = { id: 'menu' };
  const events = [];
  let menu;
  const transport = {
    async sendMenu(payload) { menu = payload; return { key: menuKey }; },
    async sendAudioSticker() { events.push('entrega'); },
    async sendText(text) { events.push(text); throw new Error('texto indisponível'); },
  };
  assert.deepEqual(await service.open({
    chatJid, messageKey, asSticker: true, command: 'figtok', transport,
    audioChoice: { ...adaptiveAudible, sizeLimitedSeconds: 20.255 },
  }), { ok: true });
  assert.equal(await service.handle({
    chatJid, messageKey, transport, authorize: async () => ({ allowed: true, allowAudio: true }),
    reply: { id: menu.interactive.nativeFlow.buttons[0].id, quotedId: menuKey.id },
  }), true);
  assert.deepEqual(events, [
    'entrega',
    'A figurinha ficou com 20,255 s de áudio para caber no limite de tamanho do WhatsApp.',
  ]);
});

test('falha do CBR pede confirmação antes de enviar a opção Sem áudio', async () => {
  const { config, receive, outgoing } = setup({ fetch: () => ({ ok: true, buffer: webp, audioUnavailable: true }) });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figyt ${youtube}` });
  assert.equal(outgoing.length, 1);
  const [menu] = outgoing;
  assert.deepEqual(menu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Sem áudio']);
  assert.match(menu.payload.interactive.body, /áudio sincronizado/);
  await receive(tap(menu, 'audio-off'));
  assert.deepEqual(outgoing.at(-1).payload, { sticker: webp });
});

test('um par CBR válido pode ser enviado quando só a opção Com áudio está disponível', async () => {
  const { config, receive, outgoing } = setup({ fetch: () => ({ ...adaptiveAudible, buffer: null }) });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figyt ${youtube}` });
  const [menu] = outgoing;
  assert.deepEqual(menu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Com áudio']);
  await receive(quoted('sem áudio', menu));
  assert.equal(outgoing.length, 1);
  await receive(quoted('com áudio', menu));
  assert.deepEqual(outgoing.at(-1).audioSticker, { stickerBuffer: adaptiveWebp, audio, isAnimated: true });
});

test('menu do grupo só sugere o privado quando o comando está disponível lá', async () => {
  for (const settings of [{ allowDm: false }, { disabledCommands: ['figyt'] }]) {
    const { config, receive, outgoing } = setup();
    Object.assign(config, settings);
    await receive({ conversation: `/figyt ${youtube}` });
    assert.doesNotMatch(outgoing[0].payload.interactive.body, /no meu privado/);
  }
});

test('fallback citado oferece Sem áudio sem reenviar nem baixar o vídeo', async () => {
  const { receive, outgoing, requests } = setup({ rejectInteractive: true });
  await receive({ conversation: `/figyt ${youtube}` });
  const [menu] = outgoing;
  assert.match(menu.payload.text, /com áudio.*sem áudio/);
  assert.match(menu.payload.text, /Pode usar este comando no meu privado/);
  await receive({ conversation: 'sem áudio' });
  assert.equal(outgoing.length, 1);
  await receive(quoted('SEM ÁUDIO', menu));
  await receive(quoted('sem áudio', menu));
  assert.deepEqual(outgoing.map(({ payload }) => Object.keys(payload)), [['text'], ['sticker']]);
  assert.equal(requests.length, 1);
});

test('bloqueio /figaudio no grupo é reavaliado no clique e preserva escolha silenciosa', async () => {
  const { bot, config, group, receive, outgoing, requests } = setup({ fetch: () => adaptiveAudible });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figyt ${youtube}` });
  const [first] = outgoing;
  bot._services.groupRepository.upsertGroupSettings({ groupJid: group, disabledCommands: ['sticker_audio'] });
  await receive(tap(first, 'audio-on'));
  assert.match(outgoing[1].payload.text, /desativadas/);
  assert.deepEqual(outgoing[2].payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Sem áudio']);
  await receive(tap(first, 'audio-off'));
  assert.equal(outgoing.length, 3);
  await receive(tap(outgoing[2], 'audio-off'));
  assert.deepEqual(outgoing[3].payload, { sticker: webp });

  await receive({ conversation: `/figyt ${youtube}` });
  assert.deepEqual(outgoing[4].payload, { sticker: webp });
  assert.equal(requests.length, 2);
  assert.equal(Object.hasOwn(requests[1], 'offerAudio'), false);
  assert.equal(Object.hasOwn(requests[1], 'stickerStrategy'), false);
});

test('revogação do áudio encerra um menu que tinha apenas a versão sincronizada', async () => {
  const { bot, config, group, receive, outgoing } = setup({ fetch: () => ({ ...adaptiveAudible, buffer: null }) });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figyt ${youtube}` });
  const [menu] = outgoing;
  bot._services.groupRepository.upsertGroupSettings({ groupJid: group, disabledCommands: ['sticker_audio'] });
  await receive(tap(menu, 'audio-on'));
  assert.match(outgoing[1].payload.text, /desativadas/);
  assert.doesNotMatch(outgoing[1].payload.text, /Sem áudio/);
  bot._services.groupRepository.upsertGroupSettings({ groupJid: group, disabledCommands: [] });
  await receive(tap(menu, 'audio-on'));
  assert.equal(outgoing.length, 2);
});

test('privado revalida a participação antes de enviar áudio', async () => {
  const { setMember, receive, outgoing, requests } = setup();
  const opts = { jid: dmLid };
  await receive({ conversation: `/figyt ${youtube}` }, opts);
  const [menu] = outgoing;
  assert.doesNotMatch(menu.payload.interactive.body, /no meu privado/);
  setMember(false);
  await receive(tap(menu, 'audio-on'), opts);
  setMember(true);
  await receive(tap(menu, 'audio-off'), opts);
  assert.equal(outgoing.length, 1);
  assert.equal(requests.length, 1);
});

test('vídeo de álbum misto usa o par adaptativo e mantém a seleção de fotos', async () => {
  const second = Buffer.from('foto 3');
  const { config, receive, outgoing, requests } = setup({ fetch: (request) => request.videoOnly ? adaptiveAudible : {
    ok: true, images: [Buffer.from('foto 1'), second], imageOrdinals: [1, 3], hasVideo: true, videoOrdinal: 2,
  } });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figinsta ${instagram}` });
  await receive(tap(outgoing.at(-1), 'photo-1'));
  await receive(tap(outgoing.at(-1), 'video'));
  const audioMenu = outgoing.at(-1);
  assert.deepEqual(audioMenu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Com áudio', 'Sem áudio']);
  assert.deepEqual(requests[1], {
    platform: 'instagram', url: instagram, videoOrdinal: 2, asSticker: true, offerAudio: true,
    videoOnly: true, ffmpegPath: '', stickerStrategy: 'adaptive-cbr',
  });
  await receive(tap(audioMenu, 'audio-on'));
  assert.deepEqual(outgoing.at(-2).audioSticker, { stickerBuffer: adaptiveWebp, audio, isAnimated: true });
  const photoMenu = outgoing.at(-1);
  assert.match(photoMenu.payload.list.body, /1 foto marcada/);
  assert.ok(!photoMenu.payload.list.sections[0].rows.some(({ title }) => title === 'Figurinha do vídeo'));
  await receive(tap(photoMenu, 'send'));
  assert.deepEqual(outgoing.at(-1).payload, { sticker: second });
  assert.equal(requests.length, 2);
});

test('álbum misto volta às fotos quando a única opção de áudio perde autorização', async () => {
  const photo = Buffer.from('foto');
  const { bot, group, config, receive, outgoing } = setup({ fetch: ({ videoOnly }) => videoOnly
    ? { ...adaptiveAudible, buffer: null }
    : { ok: true, images: [photo], hasVideo: true } });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figinsta ${instagram}` });
  await receive(tap(outgoing.at(-1), 'video'));
  const audioMenu = outgoing.at(-1);
  assert.deepEqual(audioMenu.payload.interactive.nativeFlow.buttons.map((button) => button.text), ['Com áudio']);
  bot._services.groupRepository.upsertGroupSettings({ groupJid: group, disabledCommands: ['sticker_audio'] });
  await receive(tap(audioMenu, 'audio-on'));
  assert.match(outgoing.at(-2).payload.text, /desativadas/);
  await receive(tap(outgoing.at(-1), 'send-0'));
  assert.deepEqual(outgoing.at(-1).payload, { sticker: photo });
});

test('falha ao enviar com áudio não é substituída por figurinha silenciosa', async () => {
  const { receive, outgoing, requests } = setup({ audioSendResult: { skipped: true } });
  await receive({ conversation: `/figyt ${youtube}` });
  await receive(tap(outgoing[0], 'audio-on'));
  assert.match(outgoing.at(-1).payload.text, /Não consegui enviar a figurinha com áudio/);
  assert.equal(outgoing.filter(({ payload }) => payload?.sticker).length, 0);
  assert.equal(requests.length, 1);
});

test('resposta ignorada pelo transporte só registra resultado para envio de par CBR', async () => {
  const logs = getLogBuffer();
  const { total: before } = logs.getLogs({ domain: 'adaptive-cbr' });
  const { config, receive, outgoing } = setup({
    fetch: () => ({ ...adaptiveAudible, sizeLimitedSeconds: 20.255 }),
    audioSendResult: { skipped: true, reason: 'uma mensagem privada' },
  });
  config.stickerStrategy = 'adaptive-cbr';
  await receive({ conversation: `/figyt ${youtube}` });
  await receive(tap(outgoing[0], 'audio-on'));
  assert.equal(outgoing.length, 3);
  assert.match(outgoing.at(-1).payload.text, /Não consegui enviar a figurinha com áudio/);
  const events = logs.getLogs({ domain: 'adaptive-cbr' }).logs.slice(before);
  assert.deepEqual(events.map(({ details }) => details), [{ phase: 'delivery', route: 'youtube', status: 'skipped' }]);
  assert.ok(!JSON.stringify(events).includes('uma mensagem privada'));
});

test('botões de áudio e fallback citado entram na fila de mídia', () => {
  const key = { id: 'entrada', remoteJid: owner };
  const menu = { key: { id: 'menu' }, payload: { interactive: { nativeFlow: { buttons: [
    { id: 'fun-album:0123456789abcdefghijkl:0:audio-on' },
  ] } } } };
  assert.equal(resolveCommandQueueRouting({ rawMessage: { key, message: tap(menu, 'audio-on') } }).requiresHeavyWork, true);
  assert.equal(resolveCommandQueueRouting({ rawMessage: { key, message: quoted('sem áudio', menu) } }).requiresHeavyWork, true);
  assert.equal(resolveCommandQueueRouting({ rawMessage: { key, message: { conversation: 'sem áudio' } } }).requiresHeavyWork, false);
});

test('o orçamento conta os dois WebP distintos e o OGG enquanto o envio está em andamento', async () => {
  const service = createSocialAlbumService();
  const chatJid = '120363204799@g.us';
  const choice = {
    buffer: Buffer.alloc(1024 * 1024),
    audioStickerBuffer: Buffer.alloc(2 * 1024 * 1024),
    audio: { ...audio, buffer: Buffer.alloc(22 * 1024 * 1024) },
  };
  const menus = [];
  let entered;
  let release;
  const enteredTransport = new Promise((resolve) => { entered = resolve; });
  const settledTransport = new Promise((resolve) => { release = resolve; });
  const transport = {
    async sendMenu(payload) {
      const key = { id: `menu-${menus.length + 1}` };
      menus.push({ key, payload });
      return { key };
    },
    async sendAudioSticker() { entered(); await settledTransport; },
    async sendText() {},
  };
  const keyFor = (participant) => ({ remoteJid: chatJid, participant });
  const open = (participant, audioChoice = choice) => service.open({
    chatJid, messageKey: keyFor(participant), audioChoice, asSticker: true, command: 'figyt', transport,
  });
  assert.deepEqual(await open(owner), { ok: true });
  assert.deepEqual(await open(other), { ok: false, reason: 'busy' });
  const [menu] = menus;
  const sending = service.handle({
    chatJid, messageKey: keyFor(owner), transport, authorize: async () => ({ allowed: true, allowAudio: true }),
    reply: { id: menu.payload.interactive.nativeFlow.buttons[0].id, quotedId: menu.key.id },
  });
  await enteredTransport;
  assert.deepEqual(await open(other), { ok: false, reason: 'busy' });
  release();
  assert.equal(await sending, true);
  assert.deepEqual(await open(other), { ok: true });

  const beforeRevocation = menus.at(-1);
  assert.deepEqual(await open(dmLid, { buffer: Buffer.alloc(22 * 1024 * 1024) }), { ok: true });
  assert.deepEqual(await open(owner), { ok: false, reason: 'busy' });
  await service.handle({
    chatJid, messageKey: keyFor(other), transport, authorize: async () => ({ allowed: true, allowAudio: false }),
    reply: { id: beforeRevocation.payload.interactive.nativeFlow.buttons[0].id, quotedId: beforeRevocation.key.id },
  });
  assert.deepEqual(await open(owner), { ok: true });
});
