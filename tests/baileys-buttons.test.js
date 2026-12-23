import test from 'node:test';
import assert from 'node:assert/strict';
import { generateWAMessageContent } from 'baileys';
import { sendButtons } from '../engine/sender.js';
import { parseMessage } from '../engine/messageParser.js';

test('replyButtons preserva o identificador e o texto na resposta rápida', async () => {
  const remoteJid = '123456@s.whatsapp.net';
  let content;
  const sock = {
    async sendMessage(jid, payload) {
      content = await generateWAMessageContent(payload, {});
    },
  };
  await sendButtons(sock, remoteJid, {
    text: 'Continuar?', footer: 'Menu', buttons: [{ id: 'accept', text: 'Sim' }],
  });
  const menu = content.interactiveMessage;
  assert.equal(menu.body.text, 'Continuar?');
  assert.equal(menu.footer.text, 'Menu');
  const [button] = menu.nativeFlowMessage.buttons;
  assert.equal(button.name, 'quick_reply');
  const parsed = parseMessage({
    key: { remoteJid, id: 'response' },
    message: { interactiveResponseMessage: {
      body: { text: 'Sim' },
      nativeFlowResponseMessage: { name: button.name, paramsJson: button.buttonParamsJson },
    } },
  });
  assert.equal(parsed.listId, 'accept');
  assert.equal(parsed.text, 'Sim');
  assert.equal(parsed.messageType, 'button');
});
