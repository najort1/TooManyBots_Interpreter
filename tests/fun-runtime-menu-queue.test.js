import test from 'node:test';
import assert from 'node:assert/strict';
import { setOutputQueue, sendSocialAlbumMenu } from '../fun/runtime.js';
import { createOutputQueue } from '../runtime/outputQueue.js';
import { createInteractionService } from '../fun/services/interactionService.js';

const request = {
  chatJid: '123@g.us', actorJid: '123@lid', text: 'Menu',
  buttons: [{ title: 'Abrir', command: '/abrir' }],
};

test('fila real propaga recusa de formato ao fallback sem registrar ações', async () => {
  const queue = createOutputQueue({ jidGapMs: 0 });
  setOutputQueue(queue);
  try {
    const service = createInteractionService();
    let id;
    let fallback;
    const sock = { async sendMessage(_jid, payload) {
      id = payload.interactive.nativeFlow.buttons[0].id;
      throw new Error('unsupported');
    } };
    await service.send({ ...request,
      sendMenu: payload => sendSocialAlbumMenu(sock, request.chatJid, payload),
      sendFallback: text => { fallback = text; return { skipped: false }; },
    });
    await queue.onIdle();
    assert.equal(fallback, 'Menu\n/abrir');
    assert.equal(service.consume({ id, chatJid: request.chatJid, actorJid: request.actorJid }), null);
    assert.equal(queue.getSnapshot().failed, 1);
  } finally {
    setOutputQueue(null);
  }
});

test('fila real não repete entrega incerta nem faz fallback para recusa', async () => {
  const queue = createOutputQueue({ jidGapMs: 0, maxQueueSize: 1 });
  setOutputQueue(queue);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  try {
    const service = createInteractionService();
    let fallbacks = 0;
    const sendFallback = () => { fallbacks++; };
    const sock = { async sendMessage() { throw new Error('connection lost'); } };
    await assert.rejects(service.send({ ...request,
      sendMenu: payload => sendSocialAlbumMenu(sock, request.chatJid, payload), sendFallback,
    }), /connection lost/);
    await queue.onIdle();
    queue.enqueue({ jid: request.chatJid, send: () => blocked });
    queue.enqueue({ jid: request.chatJid, send: async () => {} });
    const result = await service.send({ ...request,
      sendMenu: payload => sendSocialAlbumMenu(sock, request.chatJid, payload), sendFallback,
    });
    assert.deepEqual(result, { skipped: true, reason: 'queue-overflow' });
    assert.equal(fallbacks, 0);
  } finally {
    release();
    await queue.onIdle();
    setOutputQueue(null);
  }
});

test('menu coalescido na fila não dispara fallback nem registra ações', async () => {
  const queue = createOutputQueue({ jidGapMs: 0, maxCoalesceDelayMs: 0 });
  setOutputQueue(queue);
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  queue.enqueue({ jid: request.chatJid, send: () => { entered(); return blocked; } });
  await started;
  try {
    const service = createInteractionService();
    let fallbacks = 0;
    const sock = { async sendMessage() { return { key: { id: 'new' } }; } };
    const send = () => service.send({ ...request,
      sendMenu: payload => sendSocialAlbumMenu(sock, request.chatJid, payload,
        { priority: 'announcement', coalesceKey: 'menu' }),
      sendFallback: () => { fallbacks++; },
    });
    const old = send();
    const next = send();
    assert.deepEqual(await old, { skipped: true, reason: 'output-coalesced' });
    release();
    assert.equal((await next).key.id, 'new');
    assert.equal(fallbacks, 0);
  } finally {
    release();
    await queue.onIdle();
    setOutputQueue(null);
  }
});
