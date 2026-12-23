import test from 'node:test';
import assert from 'node:assert/strict';

import { createReconnectController } from '../runtime/reconnectController.js';

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('reconnect controller keeps only one pending reconnect at a time', async () => {
  const controller = createReconnectController({
    minDelayMs: 20,
    maxDelayMs: 20,
    backoffMultiplier: 1,
    jitterRatio: 0,
  });

  let callCount = 0;
  const first = controller.schedule({
    reason: 'first',
    statusCode: 408,
    connect: () => {
      callCount += 1;
    },
  });
  const second = controller.schedule({
    reason: 'second',
    statusCode: 408,
    connect: () => {
      callCount += 1;
    },
  });

  assert.equal(first.scheduled, true);
  assert.equal(second.scheduled, false);
  assert.equal(second.reason, 'already-pending');
  assert.equal(controller.getSnapshot().pending, true);
  controller.close();
  await sleep(5);
  assert.ok(callCount === 0 || callCount === 1);
});

test('reconnect controller applies cooldown after too many attempts in window', async () => {
  const controller = createReconnectController({
    minDelayMs: 1,
    maxDelayMs: 5,
    backoffMultiplier: 1,
    jitterRatio: 0,
    attemptWindowMs: 60 * 1000,
    maxAttemptsPerWindow: 1,
    cooldownMs: 25,
  });

  const first = controller.schedule({
    reason: 'first',
    connect: () => {},
  });
  assert.equal(first.scheduled, true);
  controller.close();

  const second = controller.schedule({
    reason: 'second',
    connect: () => {},
  });
  assert.equal(second.scheduled, true);
  assert.ok(Number(second.delayMs) >= 25);
  controller.close();
  await sleep(5);
});

test('reconnect controller reset clears attempts and pending timer', async () => {
  const controller = createReconnectController({
    minDelayMs: 50,
    maxDelayMs: 50,
    backoffMultiplier: 1,
    jitterRatio: 0,
  });

  controller.schedule({
    reason: 'pending',
    connect: () => {},
  });

  const snapshotWithPending = controller.getSnapshot();
  assert.equal(snapshotWithPending.pending, true);
  assert.equal(snapshotWithPending.currentAttempt, 1);

  controller.reset();
  const snapshotAfterReset = controller.getSnapshot();
  assert.equal(snapshotAfterReset.pending, false);
  assert.equal(snapshotAfterReset.currentAttempt, 0);

  await sleep(60);
});

test('opt-in rearma falha antes do socket com backoff até open', async () => {
  let calls = 0;
  const errors = [];
  const controller = createReconnectController({
    minDelayMs: 100, maxDelayMs: 400, jitterRatio: 0,
    retryOnConnectError: true, onConnectError: error => errors.push(error.message),
  });
  let finish;
  const opened = new Promise(resolve => { finish = resolve; });
  controller.schedule({ connect: async () => {
    calls++;
    if (calls < 3) throw new Error('version-fetch-failed');
    finish();
  } });
  await opened;
  assert.equal(calls, 3);
  assert.deepEqual(errors, ['version-fetch-failed', 'version-fetch-failed']);
  assert.equal(controller.getSnapshot().currentAttempt, 3);
  assert.equal(controller.getSnapshot().lastDelayMs, 400);
  controller.reset();
  assert.equal(controller.getSnapshot().currentAttempt, 0);
  controller.close({ permanent: true });
});

test('close invalida falha em voo e não rearma reconexão', async () => {
  let rejectAttempt;
  let started;
  const start = new Promise(resolve => { started = resolve; });
  const controller = createReconnectController({ minDelayMs: 100, jitterRatio: 0, retryOnConnectError: true });
  controller.schedule({ connect: () => new Promise((_resolve, reject) => {
    rejectAttempt = reject;
    started();
  }) });
  await start;
  controller.close({ permanent: true });
  rejectAttempt(new Error('stale'));
  await sleep(10);
  assert.equal(controller.getSnapshot().pending, false);
  assert.equal(controller.getSnapshot().counters.scheduled, 1);
  assert.equal(controller.schedule({ connect() {} }).reason, 'closed');
});

test('agendamento durante conexão em voo não executa duas conexões simultâneas', async () => {
  let release;
  let entered;
  let finished;
  let calls = 0;
  const started = new Promise(resolve => { entered = resolve; });
  const done = new Promise(resolve => { finished = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  const controller = createReconnectController({ minDelayMs: 100, jitterRatio: 0, retryOnConnectError: true });
  controller.schedule({ connect: async () => { calls++; entered(); await blocked; } });
  await started;
  controller.schedule({ connect: async () => { calls++; finished(); } });
  await sleep(130);
  assert.equal(calls, 1);
  release();
  await done;
  assert.equal(calls, 2);
  controller.close({ permanent: true });
});
