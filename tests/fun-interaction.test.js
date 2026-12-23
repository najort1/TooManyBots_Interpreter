import test from 'node:test';
import assert from 'node:assert/strict';
import { generateWAMessageContent } from 'baileys';
import { createInteractionService, readFunAction, isMenuFormatUnsupported } from '../fun/services/interactionService.js';
import { createSocialAlbumService } from '../fun/services/socialAlbumService.js';
import { createFunModule } from '../fun/index.js';
import { initDb } from '../db/index.js';
import { COMMAND_DISABLED_MESSAGE } from '../fun/commands/catalog.js';
import { resolveCommandQueueRouting } from '../fun/commandQueueRouting.js';
import { FUN_COMMANDS } from '../fun/constants.js';

const chatJid = '123456@g.us';
const actorJid = '123456@lid';
const target = '654321@lid';

test('menu /figpack em grupo exibe nome legível e mantém o JID para a menção e o fallback', async () => {
  await initDb();
  const actor = '866111222333444@lid';
  const config = { enabled: true, prefix: '/', groupWhitelistJids: [chatJid], mentionUsers: true,
    worldEventsEnabled: false, eventAutoSpawn: false };
  let nickname = '';
  let contact = 'Eduardo';
  let rejectMenu = false;
  const bot = createFunModule({
    getConfig: () => config, getContactDisplayName: () => contact,
    profileService: { getNickname: () => nickname },
  });
  const sent = [];
  const sock = { async sendMessage(jid, payload) {
    if (payload.interactive && rejectMenu) throw new Error('unsupported');
    sent.push(payload);
    return { key: { id: String(sent.length), remoteJid: jid } };
  } };
  const receive = async (text = '/figpack add', pushName = 'Dudu') => {
    const key = { id: 'menu-' + sent.length, participant: actor, remoteJid: chatJid };
    const stickerMessage = { mediaKey: Buffer.alloc(32), directPath: '/test' };
    const message = { extendedTextMessage: { text, contextInfo: { quotedMessage: { stickerMessage } } } };
    await bot.onIncomingMessage({ sock, chatJid, actorJid: actor, isGroup: true, text,
      messageKey: key, rawMessage: { key, message, pushName } });
    return sent.at(-1);
  };
  assert.match((await receive('/figpack criar Nome')).text, /^@866111222333444\n/);
  const menu = await receive();
  assert.match(menu.interactive.body, /^@Eduardo\n📦/);
  assert.deepEqual(menu.mentions, [actor]);
  nickname = 'Edu';
  assert.match((await receive()).interactive.body, /^@Edu\n📦/);
  nickname = '';
  contact = '866111222333444@lid';
  assert.match((await receive()).interactive.body, /^@Dudu\n📦/);
  const anonymous = await receive(undefined, '866111222333444');
  assert.match(anonymous.interactive.body, /^📦/);
  assert.deepEqual(anonymous.mentions, [actor]);
  config.mentionUsers = false;
  const disabled = await receive();
  assert.match(disabled.interactive.body, /^📦/);
  assert.deepEqual(disabled.mentions, []);
  config.mentionUsers = true;
  rejectMenu = true;
  const fallback = await receive();
  assert.match(fallback.text, /^@866111222333444\n📦/);
  assert.deepEqual(fallback.mentions, [actor]);
});

const request = {
  chatJid, actorJid, text: 'Duelo', mentions: [target],
  buttons: [
    { title: 'Aceitar', command: '!aceitar', actorJid: target, challengeId: 'dice:123' },
    { title: 'Recusar', command: '!recusar', actorJid: target, challengeId: 'dice:123' },
  ],
};

async function open(service, overrides = {}) {
  let payload;
  await service.send({
    ...request, ...overrides,
    async sendMenu(body) {
      payload = body;
      return { key: { id: 'sent' } };
    },
  });
  return payload;
}

test('Baileys mantém menções e IDs opacos. O primeiro toque autorizado invalida o menu inteiro', async () => {
  const service = createInteractionService();
  const payload = await open(service);
  const { interactiveMessage } = await generateWAMessageContent(payload, {});
  assert.deepEqual(interactiveMessage.contextInfo.mentionedJid, [target]);
  const [yes, no] = interactiveMessage.nativeFlowMessage.buttons;
  assert.doesNotMatch(yes.buttonParamsJson, /!aceitar|dice:123|654321/);
  const tap = readFunAction({ interactiveResponseMessage: {
    nativeFlowResponseMessage: { name: yes.name, paramsJson: yes.buttonParamsJson },
  } });
  const input = { ...tap, actorJid: target, chatJid };
  assert.equal(service.consume({ ...input, actorJid }), null);
  assert.equal(service.consume({ ...input, chatJid: '654321@g.us' }), null);
  assert.equal(service.consume({ ...input, quotedId: 'other' }), null);
  assert.deepEqual(service.consume(input), { command: '!aceitar', challengeId: 'dice:123' });
  assert.equal(service.consume(input), null);
  assert.equal(service.consume({ ...input, id: JSON.parse(no.buttonParamsJson).id }), null);
});

test('controle de capacidade, prazo e resolução de identidade em resposta template', async () => {
  let time = 0;
  const service = createInteractionService({ now: () => time, maxMenus: 1 });
  async function menu() {
    const payload = await open(service, { ttlMs: 5 });
    const selectedId = payload.interactive.nativeFlow.buttons[0].id;
    const tap = readFunAction({ templateButtonReplyMessage: { selectedId, selectedDisplayText: '!daily' } });
    return { ...tap, chatJid, actorJid: target };
  }
  const first = await menu();
  const second = await menu();
  assert.equal(service.consume(first), null);
  time = 5;
  assert.equal(service.consume(second), null);
  const third = await menu();
  assert.equal(service.consume({ ...third, actorJid, resolve: jid => jid === target ? actorJid : jid }).command, '!aceitar');
});

test('falha de envio não registra sessão e permite uso dos comandos textuais', async () => {
  const service = createInteractionService();
  let id;
  const fallback = await service.send({
    ...request,
    async sendMenu(payload) {
      id = payload.interactive.nativeFlow.buttons[0].id;
      throw new Error('unsupported');
    },
    sendFallback: text => text,
  });
  assert.match(fallback, /!aceitar\n!recusar/);
  assert.equal(service.consume({ id, chatJid, actorJid: target }), null);
});

test('somente formato recusado permite fallback e nenhum menu não entregue registra ações', async () => {
  for (const result of [
    { skipped: true, reason: 'identical-text' },
    { skipped: true, reason: 'queue-overflow' },
    { skipped: true, reason: 'output-coalesced' },
    { skipped: true, reason: 'shutdown' },
    undefined,
  ]) {
    const service = createInteractionService();
    let id;
    let fallbacks = 0;
    await service.send({ ...request, sendMenu: payload => {
      id = payload.interactive.nativeFlow.buttons[0].id;
      return result;
    }, sendFallback: () => { fallbacks++; } });
    assert.equal(fallbacks, 0);
    assert.equal(service.consume({ id, chatJid, actorJid: target }), null);
  }
  for (const error of [new Error('outbound-rate-limit'), new Error('connection lost'), new Error('shutdown')]) {
    const service = createInteractionService();
    let fallbacks = 0;
    await assert.rejects(service.send({ ...request, sendMenu: () => { throw error; },
      sendFallback: () => { fallbacks++; } }), error);
    assert.equal(fallbacks, 0);
  }
});

test('recusa local do gerador Baileys é identificada sem aceitar erro indefinido', async () => {
  await assert.rejects(generateWAMessageContent({ interactive: { body: 'Menu' } }, {}), error =>
    isMenuFormatUnsupported(error));
  assert.equal(isMenuFormatUnsupported({}), false);
  assert.equal(isMenuFormatUnsupported({ code: undefined }), false);
  assert.equal(isMenuFormatUnsupported(new Error('connection lost')), false);
});

test('álbum mantém menu textual após navegação e descarta sessão sem entrega', async () => {
  const service = createSocialAlbumService();
  const menus = [];
  let nativeAttempts = 0;
  const messageKey = { remoteJid: chatJid, participant: actorJid };
  const transport = {
    async sendMenu(payload) {
      if (payload.interactive || payload.list) { nativeAttempts++; throw new Error('unsupported'); }
      menus.push(payload.text);
      return { key: { id: `plain-${menus.length}` } };
    },
    async sendText() { assert.fail('não deve enviar mensagem adicional'); },
  };
  const open = transport => service.open({ images: [Buffer.from('a'), Buffer.from('b'), Buffer.from('c')],
    chatJid, messageKey, command: 'insta', transport });
  assert.deepEqual(await open(transport), { ok: true });
  await service.handle({ reply: { input: '1', quotedId: 'plain-1' }, chatJid, messageKey, transport,
    authorize: async () => ({ allowed: true }) });
  assert.equal(nativeAttempts, 1);
  assert.equal(menus.length, 2);
  assert.match(menus[1], /foto enviar/);
  assert.deepEqual(await open({ ...transport, sendMenu: async () => ({ skipped: true, reason: 'queue-overflow' }) }),
    { ok: false, reason: 'send-failed' });
});

test('menu da persona respeita novo bloqueio e prefixo, ignora rótulo forjado e usa fila de mídia', async () => {
  await initDb();
  const config = {
    enabled: true, prefix: '!', groupWhitelistJids: [chatJid], mentionUsers: false,
    worldEventsEnabled: false, eventAutoSpawn: false,
  };
  let replyActions;
  let dispatch;
  let autonomous;
  const bot = createFunModule({
    getConfig: () => config,
    dispatchPersonaAutonomousAction: action => { autonomous = action; },
    personaService: { async tryRespond(ctx) {
      replyActions = ctx.replyActions;
      dispatch = ctx.dispatchAutonomousAction;
    } },
  });
  const sent = [];
  let rejectMenu = false;
  const sock = { async sendMessage(jid, payload) {
    if (payload.interactive && rejectMenu) throw new Error('unsupported');
    sent.push(payload);
    return { key: { id: 'menu', remoteJid: jid } };
  } };
  const receive = (message, text) => {
    const key = { id: 'm', participant: actorJid, remoteJid: chatJid };
    return bot.onIncomingMessage({ sock, chatJid, actorJid, isGroup: true, text,
      messageKey: key, rawMessage: { key, message } });
  };
  await receive({ conversation: 'oi' }, 'oi');
  await dispatch({ type: 'text', text: 'Olá' });
  assert.equal(autonomous.mentionUsers, false);
  const menu = { text: 'Pacotes', mentions: [actorJid], buttons: [{ title: 'Ver', command: '!figpack' }] };
  rejectMenu = true;
  await replyActions(menu);
  assert.equal(sent.at(-1).mentions, undefined);
  assert.match(sent.at(-1).text, /!figpack/);
  rejectMenu = false;
  await replyActions(menu);
  assert.deepEqual(sent.at(-1).mentions, []);
  const selectedId = sent.at(-1).interactive.nativeFlow.buttons[0].id;
  const tap = { templateButtonReplyMessage: { selectedId, selectedDisplayText: '!daily' } };
  assert.equal(resolveCommandQueueRouting({ chatJid, actorJid, rawMessage: { message: tap } }).requiresHeavyWork, true);
  config.disabledCommands = [FUN_COMMANDS.STICKER_PACK];
  await receive(tap, '!daily');
  assert.equal(sent.at(-1).text, COMMAND_DISABLED_MESSAGE);
  const count = sent.length;
  await receive(tap, '!daily');
  assert.equal(sent.length, count);
});
