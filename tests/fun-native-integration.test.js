import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { generateWAMessageContent, generateWAMessageFromContent, proto, downloadContentFromMessage } from 'baileys';
import { rememberIncomingStickerAudio } from '../utils/stickerAudioCache.js';
import { unzipSync } from 'fflate';
import { buffer } from 'node:stream/consumers';
import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { parseMessage } from '../engine/messageParser.js';
import { createFunModule } from '../fun/index.js';
import { ACTION_TYPE, FUN_COMMANDS } from '../fun/constants.js';
import { COMMAND_DISABLED_MESSAGE } from '../fun/commands/catalog.js';

await initDb();

function scenario(index, { contactName = '', rejectMenu = false } = {}) {
  const scopeKey = `12036310000000${index}@g.us`;
  const [alice, bob, carol] = [1, 2, 3].map(n => `10000000000${index}${n}@lid`);
  const config = {
    enabled: true, groupWhitelistJids: [scopeKey], replyCommandsInPrivate: false,
    ollamaEnabled: false, personaEnabled: false, disabledCommands: [],
  };
  const sent = [];
  const sock = {
    user: { id: '9900000000000@s.whatsapp.net' },
    groupMetadata: async () => ({ participants: [alice, bob, carol].map(id => ({ id })) }),
    fetchUsernames: async (...ids) => ids.includes(bob) ? [{ id: bob, username: 'bob42' }] : [],
    async sendMessage(remoteJid, payload) {
      if (rejectMenu && payload.interactive) throw new Error('unsupported');
      const message = await generateWAMessageContent(payload, { upload: async () => ({ directPath: '/fake-pack' }) });
      const key = { id: 'out-' + sent.length, remoteJid, fromMe: true };
      sent.push({ key, message });
      return { key, message };
    },
  };
  const fun = createFunModule({
    getDatabase: getDb, getLogger: () => null, getConfig: () => config,
    getContactDisplayName: () => contactName,
    sendText: (socket, jid, text) => socket.sendMessage(jid, { text }),
  });
  fun.init();
  const { repository, actionRepository } = fun._services;
  for (const userJid of [alice, bob, carol]) {
    repository.addCoins({ userJid, scopeKey, amount: 100, reason: 'seed' });
  }
  const coins = () => [alice, bob, carol].map(jid => repository.getUserStats(jid, scopeKey).coins);
  const pending = actionType => actionRepository.getLatestIncoming({ scopeKey, toJid: bob, actionType });
  let seq = 0;
  async function incoming(actorJid, content, mentionedJids = [], pushName = '') {
    const key = { remoteJid: scopeKey, participant: actorJid, id: 'in-' + ++seq, fromMe: false };
    const message = typeof content === 'string' ? { conversation: content } : content;
    const rawMessage = { key, message, pushName };
    const { text, messageType } = parseMessage(rawMessage);
    const start = sent.length;
    await fun.onIncomingMessage({
      sock, chatJid: scopeKey, actorJid, isGroup: true, text, messageType,
      mentionedJids, messageKey: key, messageId: key.id, rawMessage,
    });
    return sent.slice(start);
  }
  return { incoming, config, coins, pending, alice, bob, carol, sock, scopeKey };
}

function tap(messages, label, template) {
  const menu = messages.find(m => m.message.interactiveMessage);
  assert.ok(menu, JSON.stringify(messages));
  const button = menu.message.interactiveMessage.nativeFlowMessage.buttons
    .map(b => JSON.parse(b.buttonParamsJson)).find(b => label.test(b.display_text));
  assert.ok(button?.id);
  const contextInfo = { stanzaId: menu.key.id };
  return template ? {
    templateButtonReplyMessage: { selectedId: button.id, selectedDisplayText: button.display_text, contextInfo },
  } : {
    interactiveResponseMessage: {
      body: { text: button.display_text }, contextInfo,
      nativeFlowResponseMessage: { name: 'quick_reply', paramsJson: JSON.stringify(button) },
    },
  };
}

test('aposta e dados simultâneos respeitam destinatário, proposta e consumo único no pipeline', async () => {
  const { incoming, pending, coins, alice, bob, carol } = scenario(1);
  const bet = await incoming(alice, '/aposta @bob42 20 cara');
  const dice = await incoming(carol, '/dados @bob 30', [bob]);
  const accept = tap(bet, /aceitar/i, true);
  const reject = tap(dice, /recusar/i, false);
  const diceId = pending(ACTION_TYPE.BET_DICE).id;
  await incoming(carol, accept);
  assert.deepEqual(coins(), [100, 100, 100]);
  assert.ok(pending(ACTION_TYPE.BET_COINFLIP));
  await incoming(bob, accept);
  const settled = coins();
  assert.deepEqual(settled.slice(0, 2).sort((a, b) => a - b), [80, 120]);
  assert.equal(settled[2], 100);
  assert.equal(pending(ACTION_TYPE.BET_COINFLIP), null);
  await incoming(bob, accept);
  assert.equal(pending(ACTION_TYPE.BET_DICE).id, diceId);
  await incoming(bob, reject);
  assert.equal(pending(ACTION_TYPE.BET_DICE), null);
  assert.deepEqual(coins(), settled);
});

function texts(messages) {
  return messages.map(({ message }) => message.extendedTextMessage?.text ||
    message.interactiveMessage?.body?.text || message.conversation).join('\n');
}

test('botão de aposta respeita desativação do aceite posterior ao convite', async () => {
  const { incoming, pending, config, coins, alice, bob } = scenario(2);
  const menu = await incoming(alice, '/aposta @bob 20 cara', [bob]);
  config.disabledCommands = [FUN_COMMANDS.ACCEPT];
  const result = await incoming(bob, tap(menu, /aceitar/i, false));
  assert.ok(texts(result).includes(COMMAND_DISABLED_MESSAGE), texts(result));
  assert.ok(pending(ACTION_TYPE.BET_COINFLIP));
  assert.deepEqual(coins(), [100, 100, 100]);
});

test('figpack preserva pacotes homônimos ao confirmar exclusão pelo botão', async () => {
  const { incoming, alice, bob } = scenario(3);
  const list = async jid => texts(await incoming(jid, '/figpack listar'));
  for (const jid of [alice, bob]) {
    await incoming(jid, '/figpack criar Coleção azul');
    assert.match(await list(jid), /Coleção azul/);
  }
  const menu = await incoming(alice, '/figpack excluir Coleção azul');
  const confirm = tap(menu, /confirmar/i, true);
  await incoming(bob, confirm);
  assert.match(await list(alice), /Coleção azul/);
  await incoming(alice, confirm);
  assert.doesNotMatch(await list(alice), /Coleção azul/);
  assert.match(await list(bob), /Coleção azul/);
});

test('figpack add usa a figurinha citada só após escolha autorizada de um pacote vigente', async t => {
  const { incoming, alice, bob } = scenario(4);
  // Baileys prepara a mídia de verdade. O transporte de ida e volta fica em memória.
  const webp = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'blue' } }).webp().toBuffer();
  let media;
  const quotedMessage = await generateWAMessageContent({ sticker: webp }, {
    upload: async path => {
      media = await readFile(path);
      return { directPath: '/fake-sticker' };
    },
  });
  const downloads = t.mock.method(globalThis, 'fetch', async () => new Response(media));
  const quote = { extendedTextMessage: { text: '/figpack add', contextInfo: { quotedMessage } } };
  await incoming(alice, '/figpack criar Animais');
  await incoming(alice, '/figpack criar Cidades');
  await incoming(bob, '/figpack criar Flores');
  const menu = await incoming(alice, quote);
  assert.match(texts(menu), /Animais/);
  assert.doesNotMatch(texts(menu), /Flores/);
  const choice = tap(menu, /Cidades/, false);
  await incoming(bob, choice);
  const deletion = await incoming(alice, '/figpack excluir Cidades');
  await incoming(alice, tap(deletion, /confirmar/i, true));
  await incoming(alice, '/figpack criar Cidades');
  assert.match(texts(await incoming(alice, choice)), /não é mais válida/);
  const nextMenu = await incoming(alice, quote);
  assert.equal(downloads.mock.callCount(), 0);
  const save = tap(nextMenu, /Cidades/, true);
  const saved = await incoming(alice, save);
  await incoming(alice, save);
  assert.equal(downloads.mock.callCount(), 1);
  const list = texts(await incoming(alice, '/figpack listar'));
  assert.match(list, /Animais .*0\/60/);
  assert.match(list, /Cidades .*1\/60/);
  const sent = await incoming(alice, tap(saved, /enviar/i, false));
  const pack = sent.find(m => m.message.stickerPackMessage)?.message.stickerPackMessage;
  assert.equal(pack?.name, 'Cidades', texts(sent));
  assert.equal(pack.publisher, 'chupebot');
  assert.equal(pack.stickers.length, 1);

  const direct = await incoming(bob, { extendedTextMessage: {
    text: '/figpack add Flores', contextInfo: { quotedMessage },
  } }, [], 'Eduardo');
  const card = direct.find(m => m.message.interactiveMessage).message.interactiveMessage;
  assert.match(card.body.text, /^@Eduardo\n/);
  assert.deepEqual(card.contextInfo.mentionedJid, [bob]);
  tap(direct, /enviar/i, true);
});

async function soundFixture(t, sock) {
  const image = await sharp({ create: { width: 512, height: 512, channels: 3, background: 'green' } }).webp().toBuffer();
  // 100 ms de silêncio em Ogg Opus mono (ffmpeg anullsrc a 48 kHz).
  const audio = Buffer.from(
    'T2dnUwACAAAAAAAAAADvDFCPAAAAAIjTI9oBE09wdXNIZWFkAQE4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAO8MUI8BAAAAcs8MXwE8' +
    'T3B1c1RhZ3MMAAAATGF2ZjYzLjEuMTAyAQAAABwAAABlbmNvZGVyPUxhdmM2My4xLjEwMiBsaWJvcHVzT2dnUwAE+BMAAAAAAADvDFCPAgAAAHwly10GAwMDAwMD+P/++P/++P/++P/++P/++P/+',
    'base64');
  const files = new Map();
  const upload = async (path, { mediaType }) => {
    const directPath = '/mock/' + mediaType + '/' + files.size;
    files.set(directPath, await readFile(path));
    return { directPath };
  };
  t.mock.method(globalThis, 'fetch', async url => {
    const data = files.get(new URL(url).pathname);
    return data ? new Response(data) : new Response(null, { status: 404 });
  });
  sock.waUploadToServer = upload;
  let received;
  sock.relayMessage = async (_, content, { messageId }) => {
    received = proto.Message.decode(proto.Message.encode(content).finish());
    return messageId;
  };
  const { stickerMessage } = await generateWAMessageContent({ sticker: image }, { upload });
  const { audioMessage } = await generateWAMessageContent({
    audio, mimetype: 'audio/ogg; codecs=opus', seconds: 1,
  }, { upload });
  const quotedMessage = { audioStickerMessage: { message: { stickerMessage: { ...stickerMessage, audioMessage } } } };
  return { image, audio, stickerMessage, quotedMessage, lastRelay: () => received };
}

test('figpack conserva imagem e áudio citados até o ZIP e o protocolo do pacote enviado', async t => {
  const { incoming, alice, sock } = scenario(9);
  const { image, audio, quotedMessage, lastRelay } = await soundFixture(t, sock);
  await incoming(alice, '/figpack criar Sons');
  const menu = await incoming(alice, { extendedTextMessage: {
    text: '/figpack add', contextInfo: { quotedMessage },
  } });
  const added = await incoming(alice, tap(menu, /Sons/, true));
  const result = await incoming(alice, tap(added, /enviar/i, false));
  const pack = lastRelay()?.audioStickerPackMessage?.message?.stickerPackMessage;
  assert.equal(pack?.name, 'Sons', texts(result));
  assert.equal(pack.publisher, 'chupebot');
  const [item] = pack.stickers;
  assert.equal(item.audio?.mimetype, 'audio/ogg; codecs=opus');
  const zip = unzipSync(await buffer(await downloadContentFromMessage(pack, 'sticker-pack')));
  assert.deepEqual(Buffer.from(zip[item.fileName]), image);
  assert.deepEqual(Buffer.from(zip[item.audio.fileName]), audio);
});

test('figpack add recupera uma citação muda só pela original do dono e permite ouvir a faixa avulsa', async t => {
  const { incoming, alice, bob, sock } = scenario(10);
  const { image, audio, stickerMessage, quotedMessage: original, lastRelay } = await soundFixture(t, sock);
  const list = async () => texts(await incoming(alice, '/figpack listar'));
  await incoming(alice, '/figpack criar Com som');
  // O WhatsApp removeu o áudio da citação e o bot não tem a original em cache.
  await incoming(alice, { extendedTextMessage: {
    text: '/figpack add Com som', contextInfo: { quotedMessage: { stickerMessage } },
  } });
  assert.match(await list(), /Com som .*1\/60.*0 com som/i);
  await incoming(alice, '/figpack add Com som');
  await incoming(alice, { stickerMessage });
  await incoming(alice, original);
  assert.match(await list(), /Com som .*1\/60.*0 com som/i);
  await incoming(alice, '/figpack add Com som');
  await incoming(alice, '/figpack cancelar');
  await incoming(alice, original);
  await incoming(alice, '/figpack tocar 1 Com som');
  assert.equal(lastRelay(), undefined);

  await incoming(alice, '/figpack add Com som');
  await incoming(bob, original);
  await incoming(alice, '/figpack tocar 1 Com som');
  assert.equal(lastRelay(), undefined);
  await incoming(alice, original);
  const summary = await list();
  assert.match(summary, /Com som .*1\/60/);
  assert.match(summary, /1 com som/i);
  await incoming(alice, '/figpack enviar Com som');
  const pack = lastRelay()?.audioStickerPackMessage?.message?.stickerPackMessage;
  assert.equal(pack?.publisher, 'chupebot');
  assert.equal(pack.stickers.length, 1);
  const [item] = pack.stickers;
  const zip = unzipSync(await buffer(await downloadContentFromMessage(pack, 'sticker-pack')));
  assert.deepEqual(Buffer.from(zip[item.fileName]), image);
  assert.deepEqual(Buffer.from(zip[item.audio.fileName]), audio);

  await incoming(alice, '/figpack tocar 1 Com som');
  const played = lastRelay()?.audioStickerMessage?.message?.stickerMessage;
  assert.ok(played?.audioMessage);
  assert.deepEqual(await buffer(await downloadContentFromMessage(played, 'sticker')), image);
  assert.deepEqual(await buffer(await downloadContentFromMessage(played.audioMessage, 'audio')), audio);
});

test('figpack add sem citação recebe a próxima figurinha com ou sem som antes de pedir o pacote', async t => {
  const { incoming, alice, bob, sock } = scenario(11);
  const { stickerMessage, quotedMessage: original } = await soundFixture(t, sock);
  await incoming(alice, '/figpack criar Normal');
  await incoming(alice, '/figpack criar Música');
  for (const [name, message] of [['Normal', { stickerMessage }], ['Música', original]]) {
    const request = await incoming(alice, '/figpack add');
    assert.ok(!request.some(m => m.message.interactiveMessage));
    await incoming(bob, original);
    const menu = await incoming(alice, message);
    const added = await incoming(alice, tap(menu, new RegExp(name), true));
    const card = added.find(m => m.message.interactiveMessage)?.message.interactiveMessage;
    assert.deepEqual(card?.nativeFlowMessage.buttons.map(b => JSON.parse(b.buttonParamsJson).display_text), ['Enviar pacote']);
  }
  const summary = texts(await incoming(alice, '/figpack listar'));
  assert.match(summary, /Normal .*1\/60.*0 com som/i);
  assert.match(summary, /Música .*1\/60.*1 com som/i);
});

test('figpack add recupera o áudio omitido pelo próprio Baileys ao citar a original', async t => {
  const { incoming, alice, bob, sock, scopeKey } = scenario(12);
  const { audio, quotedMessage: original, lastRelay } = await soundFixture(t, sock);
  const key = { id: 'original-12', participant: bob, remoteJid: scopeKey, fromMe: false };
  rememberIncomingStickerAudio(scopeKey, key.id, original);
  await incoming(bob, original);
  const { message } = generateWAMessageFromContent(scopeKey, { conversation: '/figpack add' }, {
    quoted: { key, message: original }, userJid: alice,
  });
  const context = message.extendedTextMessage.contextInfo;
  assert.equal(context.stanzaId, key.id);
  assert.ok(context.quotedMessage.stickerMessage);
  assert.ok(!context.quotedMessage.stickerMessage.audioMessage);
  await incoming(alice, '/figpack criar Recuperado');
  const menu = await incoming(alice, message);
  const added = await incoming(alice, tap(menu, /Recuperado/, false));
  await incoming(alice, tap(added, /enviar/i, true));
  const pack = lastRelay()?.audioStickerPackMessage?.message?.stickerPackMessage;
  assert.ok(pack?.stickers[0].audio);
  const zip = unzipSync(await buffer(await downloadContentFromMessage(pack, 'sticker-pack')));
  assert.deepEqual(Buffer.from(zip[pack.stickers[0].audio.fileName]), audio);
});

test('apenas o prefixo automático do menu muda, sem alterar o nome do pacote ou o fallback', async () => {
  for (const [index, options, prefix] of [
    [5, { contactName: 'Lia' }, '@Lia\n'],
    [6, { contactName: '1000000000061@lid' }, ''],
    [7, { contactName: 'Lia', rejectMenu: true }, '@1000000000071\n'],
    [8, { contactName: 'Lia', disabled: true }, ''],
  ]) {
    const { incoming, config, alice } = scenario(index, options);
    if (options.disabled) config.mentionUsers = false;
    const created = await incoming(alice, '/figpack criar @12345');
    if (!options.disabled) assert.ok(texts(created).startsWith('@' + alice.split('@')[0] + '\n'));
    const menu = await incoming(alice, '/figpack excluir @12345');
    assert.ok(texts(menu).startsWith(prefix + 'Excluir *@12345*'), texts(menu));
  }
});
