import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../db/index.js';
import { createFunModule, parseFunCommand, resolveFunConfig } from '../fun/index.js';
import { getAllCommandIds, getDefaultDisabledCommandIds } from '../fun/commands/catalog.js';
import { handleSocialMediaCommand } from '../fun/commands/handlers/socialMedia.js';
import { formatHelp } from '../fun/formatters/helpGuide.js';
import { resolveCommandQueueRouting } from '../fun/commandQueueRouting.js';
import { createCommandQueueManager } from '../runtime/commandQueue.js';

await initDb();

const enabledGroup = '120363001@g.us';
const otherGroup = '120363002@g.us';
const user = '5511987600100@s.whatsapp.net';
const lid = '9310432601276@lid';
const video = Buffer.from('video');
const sticker = Buffer.from('sticker');
const examples = [
  ['tok', 'figtok', 'tiktok', 'https://vm.tiktok.com/Zexample/'],
  ['insta', 'figinsta', 'instagram', 'https://www.instagram.com/reel/AB12/'],
  ['x', 'figx', 'x', 'https://x.com/example/status/1'],
  ['yt', 'figyt', 'youtube', 'https://youtu.be/dQw4w9WgXcQ'],
];

function setup({
  config = {},
  participants = {},
  mediaError = '',
  fetchMedia = (request) => mediaError ? { ok: false, reason: mediaError } : { ok: true, buffer: request.asSticker ? sticker : video },
} = {}) {
  const requests = [];
  const replies = [];
  const sock = {
    async sendMessage(jid, payload, options) {
      replies.push({ jid, payload, options });
      return { key: { id: `reply-${replies.length}`, remoteJid: jid, fromMe: true }, message: payload };
    },
    groupFetchAllParticipating: async () => participants,
  };
  const bot = createFunModule({
    getConfig: () => ({
      enabled: true,
      requireGroupWhitelist: true,
      groupWhitelistJids: [enabledGroup],
      mentionUsers: false,
      personaEnabled: false,
      worldEventsEnabled: false,
      eventAutoSpawn: false,
      ...config,
    }),
    socialMediaService: {
      fetchMedia: async (request, sendFile) => {
        requests.push(request);
        return fetchMedia(request, sendFile);
      },
    },
  });
  let sequence = 0;
  async function send(text, { chatJid = enabledGroup, alternateJid } = {}) {
    const isGroup = chatJid.endsWith('@g.us');
    const key = { remoteJid: chatJid, remoteJidAlt: alternateJid, id: `media-${++sequence}`, ...(isGroup ? { participant: user } : {}) };
    const rawMessage = { key, message: { conversation: text } };
    const outcome = await bot.onIncomingMessage({
      sock, chatJid, actorJid: isGroup ? user : chatJid, isGroup, text, messageType: 'text', messageKey: key, rawMessage,
    });
    return { outcome, rawMessage };
  }
  return { bot, send, sock, requests, replies };
}

test('envia o arquivo local pelo Baileys uma única vez', async () => {
  const file = { url: process.execPath };
  const { send, replies } = setup({
    fetchMedia: async (_request, sendFile) => {
      await sendFile(file);
      return { ok: true, delivered: true };
    },
  });
  await send('/yt https://youtu.be/dQw4w9WgXcQ');
  assert.deepEqual(replies.map(reply => reply.payload), [{ video: file, mimetype: 'video/mp4' }]);
});

test('os oito comandos são reconhecidos, aparecem na ajuda e enviam o tipo certo ao chat de origem', async () => {
  const { send, requests, replies } = setup();
  const allCommands = getAllCommandIds();
  const help = formatHelp('/', 'midia');
  for (const [download, figurinha, platform, url] of examples) {
    for (const [command, asSticker] of [[download, false], [figurinha, true]]) {
      const text = `/${command} ${url}`;
      assert.equal(parseFunCommand(text).command, command);
      assert.ok(allCommands.includes(command));
      assert.ok(help.includes(`/${command} <link>`));
      const { outcome, rawMessage } = await send(text);
      assert.equal(outcome.handled, true);
      assert.deepEqual(requests.at(-1), { platform, url, asSticker, ffmpegPath: '', ...(asSticker ? { offerAudio: true } : {}) });
      assert.equal(replies.at(-1).jid, enabledGroup);
      assert.equal(replies.at(-1).options.quoted, rawMessage);
      assert.deepEqual(replies.at(-1).payload, asSticker ? { sticker } : { video, mimetype: 'video/mp4' });
    }
  }
  assert.equal(replies.length, 8);
});

test('mídia no privado aceita grupo fora da lista, sem exigir escolha ou gravar preferência', async () => {
  const { bot, send, requests, replies } = setup({
    participants: {
      [otherGroup]: { participants: [{ id: user, lid }] },
      '120363003@g.us': { participants: [{ id: lid, phoneNumber: user }] },
    },
  });
  const { outcome, rawMessage } = await send(`/figx ${examples[2][3]}`, { chatJid: lid });
  assert.equal(outcome.handled, true);
  assert.equal(requests.length, 1);
  assert.deepEqual(replies.map(({ jid, payload }) => ({ jid, payload })), [{ jid: lid, payload: { sticker } }]);
  assert.equal(replies[0].options.quoted, rawMessage);
  assert.equal(bot._services.prefsRepository.get(lid).preferredScopeKey, '');

  const legacy = await send('/saldo', { chatJid: lid });
  assert.equal(legacy.outcome.reason, 'not-member');
  assert.equal(requests.length, 1);
  const group = await send(`/figx ${examples[2][3]}`, { chatJid: otherGroup });
  assert.equal(group.outcome.reason, 'not-whitelisted');
  assert.equal(requests.length, 1);
});

test('a verificação privada compara namespaces e usa somente aliases confirmados', async () => {
  const participants = { [otherGroup]: { participants: [{ id: lid.replace('@lid', '@s.whatsapp.net') }] } };
  const { requests, send, sock } = setup({ participants });
  const text = `/yt ${examples[3][3]}`;
  assert.equal((await send(text, { chatJid: lid })).outcome.reason, 'not-member');

  participants[otherGroup].participants = [{ id: user }];
  assert.equal((await send(text, { chatJid: lid, alternateJid: user })).outcome.handled, true);
  participants[otherGroup].participants = [{ id: lid, phoneNumber: user }];
  assert.equal((await send(text, { chatJid: user })).outcome.handled, true);
  participants[otherGroup].participants = [{ id: user, lid }];
  assert.equal((await send(text, { chatJid: lid })).outcome.handled, true);

  participants[otherGroup].participants = [{ id: lid }];
  sock.signalRepository = { lidMapping: {
    async getLIDForPN(pn, options) {
      assert.equal(pn, user);
      assert.deepEqual(options, { useUSync: false });
      return lid;
    },
  } };
  assert.equal((await send(text, { chatJid: user })).outcome.reason, 'not-member');
  assert.equal(requests.length, 3);

  sock.signalRepository.lidMapping.getPNForLID = async () => user.replace(/^./, '9');
  assert.equal((await send(text, { chatJid: user })).outcome.reason, 'not-member');
  assert.equal(requests.length, 3);

  sock.signalRepository.lidMapping.getPNForLID = async jid => {
    assert.equal(jid, lid);
    return user;
  };
  assert.equal((await send(text, { chatJid: user })).outcome.handled, true);
  assert.equal(requests.length, 4);

  participants[otherGroup].participants = [];
  assert.equal((await send(text, { chatJid: lid })).outcome.reason, 'not-member');
  assert.equal(requests.length, 4);
});

test('consulta de grupos indisponível e opt-out impedem mídia no privado', async () => {
  const text = `/x ${examples[2][3]}`;
  const failed = setup();
  failed.sock.groupFetchAllParticipating = async () => { throw new Error('offline'); };
  assert.equal((await failed.send(text, { chatJid: user })).outcome.reason, 'membership-check-failed');
  assert.equal(failed.replies[0].jid, user);
  assert.equal(failed.requests.length, 0);

  const blocked = setup({ config: { allowDm: false }, participants: { [otherGroup]: { participants: [{ id: user }] } } });
  assert.equal((await blocked.send(text, { chatJid: user })).outcome.reason, 'dm-disabled');
  assert.equal(blocked.replies.length, 0);

  const disabled = setup({ config: { disabledCommands: ['x'] }, participants: { [otherGroup]: { participants: [{ id: user }] } } });
  await disabled.send(text, { chatJid: user });
  assert.match(disabled.replies[0].payload.text, /desabilitado/);
  assert.equal(disabled.requests.length, 0);
});

test('valida um único argumento e trata indisponibilidade sem enviar mídia', async () => {
  const { send, requests, replies } = setup({ mediaError: 'unavailable' });
  await send(`/insta ${examples[1][3]} outro`);
  assert.equal(requests.length, 0);
  assert.match(replies.at(-1).payload.text, /\/insta <link>/);
  await send(`/insta ${examples[1][3]}`);
  assert.equal(requests.length, 1);
  assert.match(replies.at(-1).payload.text, /publicação é pública/);
  assert.equal(replies.length, 2);
});

test('/tok abre o seletor do álbum com o link curto normal ou com dois-pontos escapados', async () => {
  const { send, requests, replies } = setup({
    fetchMedia: async () => ({ ok: true, images: [Buffer.from('foto 1'), Buffer.from('foto 2')] }),
  });
  const link = 'https://vt.tiktok.com/ZSGjYVgR4/';
  for (const input of [link, String.raw`https\://vt.tiktok.com/ZSGjYVgR4/`]) {
    const { outcome, rawMessage } = await send(`/tok ${input}`);
    assert.equal(outcome.handled, true);
    assert.equal(requests.at(-1).url, link);
    const { jid, payload, options } = replies.at(-1);
    assert.equal(jid, enabledGroup);
    assert.equal(options.quoted, rawMessage);
    assert.deepEqual(payload.interactive.nativeFlow.buttons.map(({ text }) => text), ['Foto 1', 'Foto 2', 'Enviar todas']);
  }
  assert.equal(replies.length, 2);
});

test('/tok responde no chat quando o download rejeita', async () => {
  const { send, replies } = setup({
    fetchMedia: async () => { throw new Error('erro interno do download'); },
  });
  const { outcome, rawMessage } = await send(`/tok ${examples[0][3]}`);
  assert.equal(outcome.handled, true);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].jid, enabledGroup);
  assert.equal(replies[0].options.quoted, rawMessage);
  assert.match(replies[0].payload.text, /Não consegui baixar a mídia/);
  assert.doesNotMatch(replies[0].payload.text, /erro interno/);
});

test('/tok avisa uma vez só enquanto o download demora e omite o aviso em respostas rápidas', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { promise, resolve } = Promise.withResolvers();
  const messages = [];
  const media = { ok: true, buffer: video };
  const command = {
    command: 'tok',
    platform: 'tiktok',
    name: 'TikTok',
    asSticker: false,
    args: [examples[0][3]],
    funConfig: {},
    reply: async (message) => {
      messages.push(message);
      throw new Error('aviso indisponível');
    },
    replyVideo: async (buffer) => messages.push(buffer),
  };
  const pending = handleSocialMediaCommand({ ...command, socialMediaService: { fetchMedia: () => promise } });
  assert.deepEqual(messages, []);
  t.mock.timers.tick(3000);
  assert.match(messages[0], /Buscando a mídia/);
  t.mock.timers.tick(5000);
  assert.equal(messages.length, 1);
  resolve(media);
  assert.deepEqual(await pending, { handled: true });
  assert.equal(messages.at(-1), video);

  await handleSocialMediaCommand({ ...command, socialMediaService: { fetchMedia: async () => media } });
  t.mock.timers.tick(5000);
  assert.deepEqual(messages.slice(1), [video, video]);
});

test('a configuração de comandos por grupo bloqueia o download', async () => {
  const { bot, send, requests, replies } = setup();
  bot.init();
  bot._services.groupRepository.upsertGroupSettings({ groupJid: enabledGroup, disabledCommands: ['insta'] });
  await send(`/insta ${examples[1][3]}`);
  assert.match(replies.at(-1).payload.text, /não foi habilitado/);
  assert.equal(requests.length, 0);
});

test('grupo sem configuração usa comandos desativados por padrão quando a lista global está ausente', () => {
  const { bot } = setup();
  bot.init();
  const groupRepo = bot._services.groupRepository;
  const defaults = getDefaultDisabledCommandIds();
  assert.ok(defaults.length > 0);
  assert.deepEqual(groupRepo.resolveEffectiveRates(otherGroup, resolveFunConfig({})).disabledCommands, defaults);
  assert.deepEqual(groupRepo.resolveEffectiveRates(otherGroup, resolveFunConfig({ disabledCommands: [] })).disabledCommands, []);
});

test('downloads temporários e legendas encapsuladas entram na fila de mídia', async () => {
  const queue = createCommandQueueManager();
  const url = examples[3][3];
  const cases = [
    { content: { conversation: `/yt ${url}` }, queueClass: 'heavy' },
    { prefix: '!', content: { imageMessage: { caption: `!yt ${url}` } }, queueClass: 'heavy' },
    { content: { conversation: '/tarot' }, queueClass: 'fast' },
    { content: { extendedTextMessage: {
      text: 'olha o vídeo',
      contextInfo: { quotedMessage: { conversation: `/yt ${url}` } },
    } }, queueClass: 'fast' },
  ];
  for (const { content, queueClass, prefix } of cases) {
    const rawMessage = {
      key: { remoteJid: enabledGroup },
      message: { ephemeralMessage: { message: content } },
    };
    const routing = resolveCommandQueueRouting({
      chatJid: enabledGroup, actorJid: user, commandText: '', rawMessage, commandPrefix: prefix,
    });
    assert.equal(routing.serializationKey, '');
    const result = queue.enqueue({ ...routing, handler: async () => {} });
    assert.equal(result.queueClass, queueClass);
  }
  await queue.onIdle();
});
test('/figinsta orienta o envio direto quando o Instagram restringe a idade', async () => {
  const { send, replies } = setup({ mediaError: 'instagram-age-restricted' });
  await send('/figinsta https://www.instagram.com/share/BAeYZgqJCz');
  assert.match(replies.at(-1).payload.text, /idade.*\/fig/su);
});
