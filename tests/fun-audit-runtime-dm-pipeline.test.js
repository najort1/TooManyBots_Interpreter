import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunModule, resolveFunConfig, selectRotatedSlice } from '../fun/index.js';
import { _resetDefaultFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { scheduleWorldClockTimers } from '../fun/runtime.js';
import { handleGroupBanCommand } from '../fun/commands/handlers/groupAdmin.js';

await initDb();
_resetDefaultFunStatsRepository();

function uniqueGroup(tag = '1') {
  return `120363${tag}${String(Date.now()).slice(-9)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

function uniqueUser(prefix = '5511') {
  return `${prefix}${String(Date.now()).slice(-7)}${Math.floor(Math.random() * 90 + 10)}@s.whatsapp.net`;
}

test('M7: zero requisições HTTP de debug por padrão em runtime.js e onIncomingMessage.js', async () => {
  const runtimeSrc = fs.readFileSync(path.resolve('fun/runtime.js'), 'utf8');
  const pipelineSrc = fs.readFileSync(path.resolve('fun/pipeline/onIncomingMessage.js'), 'utf8');

  assert.equal(/127\.0\.0\.1:7777/.test(runtimeSrc), false);
  assert.equal(/127\.0\.0\.1:7777/.test(pipelineSrc), false);
  assert.equal(/DEBUG_SERVER_URL/.test(runtimeSrc), false);
  assert.equal(/DEBUG_SERVER_URL/.test(pipelineSrc), false);

  const originalFetch = globalThis.fetch;
  const fetchUrls = [];
  globalThis.fetch = async (url, ...rest) => {
    fetchUrls.push(String(url));
    if (typeof originalFetch === 'function') {
      return originalFetch(url, ...rest);
    }
    return new Response('{}', { status: 200 });
  };

  try {
    const groupJid = uniqueGroup('7');
    const userJid = uniqueUser('5531');
    const funConfig = resolveFunConfig({
      enabled: true,
      requireGroupWhitelist: true,
      groupWhitelistJids: [groupJid],
      ollamaEnabled: false,
      personaEnabled: true,
      zenEnabled: false,
    });

    const funModule = createFunModule({
      getConfig: () => funConfig,
      getLogger: () => ({ info() {}, warn() {}, debug() {} }),
      getDatabase: getDb,
      sendText: async () => {},
      personaService: {
        tryRespond: async () => ({ responded: false, reason: 'no-trigger' }),
      },
    });
    funModule.init();

    await funModule.onIncomingMessage({
      sock: {},
      chatJid: groupJid,
      actorJid: userJid,
      isGroup: true,
      text: 'oi pessoal tudo bem?',
      messageType: 'text',
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(fetchUrls, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('M9: selectRotatedSlice e tickWorldEvents rotacionam grupos com cursor entre rodadas', async () => {
  const groups = ['g1@g.us', 'g2@g.us', 'g3@g.us', 'g4@g.us', 'g5@g.us'];
  const r1 = selectRotatedSlice(groups, 2, 0);
  assert.deepEqual(r1.selected, ['g1@g.us', 'g2@g.us']);
  assert.equal(r1.nextCursor, 2);

  const r2 = selectRotatedSlice(groups, 2, r1.nextCursor);
  assert.deepEqual(r2.selected, ['g3@g.us', 'g4@g.us']);
  assert.equal(r2.nextCursor, 4);

  const r3 = selectRotatedSlice(groups, 2, r2.nextCursor);
  assert.deepEqual(r3.selected, ['g5@g.us', 'g1@g.us']);
  assert.equal(r3.nextCursor, 1);

  // Integração com tickWorldEvents
  const g1 = uniqueGroup('1');
  const g2 = uniqueGroup('2');
  const g3 = uniqueGroup('3');
  const g4 = uniqueGroup('4');
  const swept = [];
  const funConfig = resolveFunConfig({
    enabled: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [g1, g2, g3, g4],
    selfHealEnabled: true,
    zenEnabled: true,
    selfHealIntervalMs: 1_000,
    selfHealMaxCallsPerRun: 2,
    worldQuietHoursEnabled: false,
    groupNewsEnabled: false,
    ollamaEnabled: false,
  });

  const funModule = createFunModule({
    getConfig: () => funConfig,
    getLogger: () => null,
    getDatabase: getDb,
    sendText: async () => {},
    selfHealingService: {
      runSweep: async ({ scopeKey }) => {
        swept.push(scopeKey);
        return { kind: 'self-heal', ok: true, scopeKey };
      },
    },
  });
  funModule.init();

  const t0 = 1_700_000_000_000;
  await funModule.tickWorldEvents({ sock: {}, now: t0 });
  await funModule.tickWorldEvents({ sock: {}, now: t0 + 2_000 });

  assert.equal(swept.length, 4);
  assert.deepEqual(new Set(swept), new Set([g1, g2, g3, g4]));
});

test('F27: stop() do world clock antes do 1º tick cancela timeout inicial e não dispara callback', async () => {
  let tickCalls = 0;
  const clock = scheduleWorldClockTimers({
    intervalMs: 60_000,
    initialDelayMs: 40,
    onTick: () => {
      tickCalls += 1;
    },
  });

  clock.stop();
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(tickCalls, 0);
});

test('F40: log padrão da persona redige texto da mensagem e JIDs de terceiros; debug detalhado exige opt-in', async () => {
  const groupJid = uniqueGroup('9');
  const actorJid = uniqueUser('5541');
  const mentionedThirdParty = uniqueUser('5542');
  const quotedThirdParty = uniqueUser('5543');
  const secretText = 'segredo-pessoal-do-usuario-12345';

  const infoLogs = [];
  const prevFlag = process.env.FUN_PERSONA_DEBUG_LOG;
  delete process.env.FUN_PERSONA_DEBUG_LOG;

  const funConfig = resolveFunConfig({
    enabled: true,
    requireGroupWhitelist: true,
    groupWhitelistJids: [groupJid],
    ollamaEnabled: false,
    personaEnabled: true,
    zenEnabled: false,
  });

  try {
    const funModule = createFunModule({
      getConfig: () => funConfig,
      getLogger: () => ({
        info: (...args) => infoLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')),
        warn() {},
        debug() {},
      }),
      getDatabase: getDb,
      sendText: async () => {},
      personaService: {
        tryRespond: async () => ({ responded: false, reason: 'no-trigger' }),
      },
    });
    funModule.init();

    await funModule.onIncomingMessage({
      sock: {},
      chatJid: groupJid,
      actorJid,
      isGroup: true,
      text: secretText,
      mentionedJids: [mentionedThirdParty],
      quotedParticipant: quotedThirdParty,
      messageType: 'text',
    });

    await new Promise((r) => setTimeout(r, 20));
    const joinedDefault = infoLogs.join('\n');
    assert.ok(joinedDefault.includes('[persona] tryRespond'), joinedDefault);
    assert.equal(joinedDefault.includes(secretText), false);
    assert.equal(joinedDefault.includes(mentionedThirdParty), false);
    assert.equal(joinedDefault.includes(quotedThirdParty), false);
    assert.equal(joinedDefault.includes(groupJid), false);

    // Com opt-in explícito, log detalhado é emitido
    infoLogs.length = 0;
    process.env.FUN_PERSONA_DEBUG_LOG = '1';
    await funModule.onIncomingMessage({
      sock: {},
      chatJid: groupJid,
      actorJid,
      isGroup: true,
      text: secretText,
      mentionedJids: [mentionedThirdParty],
      quotedParticipant: quotedThirdParty,
      messageType: 'text',
    });

    await new Promise((r) => setTimeout(r, 20));
    const joinedDebug = infoLogs.join('\n');
    assert.ok(joinedDebug.includes('[persona-debug] tryRespond chamado'), joinedDebug);
    assert.ok(joinedDebug.includes(secretText), joinedDebug);
  } finally {
    if (prevFlag === undefined) delete process.env.FUN_PERSONA_DEBUG_LOG;
    else process.env.FUN_PERSONA_DEBUG_LOG = prevFlag;
  }
});

test('A6: handleGroupBanCommand invalida cache de membership após remoção bem-sucedida', async () => {
  const chatJid = uniqueGroup('8');
  const adminJid = uniqueUser('5551');
  const targetJid = uniqueUser('5552');
  const botJid = uniqueUser('5559');
  const invalidated = [];

  const sock = {
    user: { id: botJid },
    groupMetadata: async () => ({
      subject: 'Test',
      participants: [
        { id: adminJid, admin: 'admin' },
        { id: botJid, admin: 'admin' },
        { id: targetJid, admin: null },
      ],
    }),
    groupParticipantsUpdate: async () => [{ status: '200' }],
  };

  const res = await handleGroupBanCommand({
    sock,
    chatJid,
    userJid: adminJid,
    isGroup: true,
    mentionedJids: [targetJid],
    reply: async () => {},
    membershipService: {
      invalidate: (gid) => invalidated.push(gid),
    },
  });

  assert.equal(res.success, true);
  assert.deepEqual(invalidated, [chatJid]);
});
