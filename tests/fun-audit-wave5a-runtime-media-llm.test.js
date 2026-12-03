import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { createCommandQueueManager } from '../runtime/commandQueue.js';
import { createIngestionQueue } from '../runtime/ingestionQueue.js';
import { downloadResolvedMedia, downloadAllResolvedMedia } from '../fun/utils/mediaDownload.js';
import { convertToSticker } from '../fun/utils/stickerConvert.js';
import { handleStickerCommand } from '../fun/commands/handlers/sticker.js';
import { smokeTestLlm } from '../fun/llm/smokeTest.js';
import { withRetries } from '../fun/utils/retry.js';
import { createFlavorService } from '../fun/llm/flavorService.js';
import { createFunImageGenerationRepository } from '../fun/db/funImageGenerationRepository.js';
import { createImageGenerationService } from '../fun/services/imageGenerationService.js';
import { createFunSoundSystemRepository } from '../fun/db/funSoundSystemRepository.js';
import { createSoundSystemService } from '../fun/services/soundSystemService.js';
import { createHouseRealtimeHub } from '../fun/services/houseRealtimeService.js';
import { isPersonaSideEffectTool } from '../fun/services/personaToolProtocol.js';
import { createPersonaService } from '../fun/services/personaService.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { createAuditBus, sanitizeScope, truncateJid, hasSensitiveContent } from '../fun/tui/auditBus.js';
import { isWorldQuietHours } from '../fun/utils/worldQuietHours.js';
import { createIdentityMap } from '../fun/utils/identity.js';
import fs from 'node:fs';

await initDb();

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// R1 (M6): Teto global de comandos na fila
// ---------------------------------------------------------------------------
test('R1 (M6): commandQueue impõe teto global entre fast/state/heavy e não vaza slot em erro', async () => {
  const manager = createCommandQueueManager({
    maxConcurrency: 1,
    fastConcurrency: 1,
    stateConcurrency: 1,
    heavyConcurrency: 1,
  });

  let active = 0;
  let maxObserved = 0;
  const order = [];

  const runTask = (label, shouldFail = false) => async () => {
    active += 1;
    maxObserved = Math.max(maxObserved, active);
    order.push(`start:${label}`);
    await sleep(20);
    active -= 1;
    order.push(`end:${label}`);
    if (shouldFail) throw new Error(`boom-${label}`);
  };

  // Enfileira 1 em cada classe distinta (fast, state, heavy) + 1 extra após erro
  manager.enqueue({ key: 'u1', commandText: '/ping', handler: runTask('fast', true) });
  manager.enqueue({ key: 'u2', commandText: '/aposta 10', handler: runTask('state', false) });
  manager.enqueue({ key: 'u3', commandText: '/fig', handler: runTask('heavy', false) });
  manager.enqueue({ key: 'u4', commandText: '/saldo', handler: runTask('fast2', false) });

  await manager.onIdle();

  assert.equal(maxObserved, 1, `Esperava no máximo 1 handler simultâneo, observou ${maxObserved}`);
  assert.equal(order.filter((x) => x.startsWith('end:')).length, 4, 'Todos os 4 handlers devem drenar mesmo após erro');
});

// ---------------------------------------------------------------------------
// R2 (M10): Teto de mídia durante stream + limite de álbum
// ---------------------------------------------------------------------------
test('R2 (M10): downloadResolvedMedia aborta stream ao ultrapassar maxBytes e rejeita fileLength acima do teto', async () => {
  const rawMsg = {
    key: { id: 'm1', remoteJid: 'g@g.us' },
    message: { imageMessage: { mimetype: 'image/jpeg', url: 'https://example.test/1' } },
  };

  let chunksYielded = 0;
  let streamClosed = false;
  const res = await downloadResolvedMedia({
    rawMsg,
    maxBytes: 100,
    downloadMediaMessageImpl: async () => ({
      async *[Symbol.asyncIterator]() {
        try {
          chunksYielded += 1;
          yield Buffer.alloc(60, 1);
          chunksYielded += 1;
          yield Buffer.alloc(60, 2); // total 120 > 100 -> deve abortar aqui
          chunksYielded += 1;
          yield Buffer.alloc(60, 3);
        } finally {
          streamClosed = true;
        }
      },
    }),
  });

  assert.equal(res.ok, false);
  assert.equal(res.reason, 'media-too-large');
  assert.equal(chunksYielded, 2, 'Não deve ler o 3º chunk após estourar maxBytes');
  assert.equal(streamClosed, true, 'Stream deve ser encerrado imediatamente');

  // Rejeição antecipada via fileLength declarado
  let calledDownload = false;
  const resDeclared = await downloadResolvedMedia({
    rawMsg: {
      key: { id: 'm2', remoteJid: 'g@g.us' },
      message: { imageMessage: { mimetype: 'image/jpeg', fileLength: 500, url: 'https://example.test/2' } },
    },
    maxBytes: 100,
    downloadMediaMessageImpl: async () => {
      calledDownload = true;
      return Buffer.alloc(10);
    },
  });
  assert.equal(resDeclared.ok, false);
  assert.equal(resDeclared.reason, 'media-too-large');
  assert.equal(calledDownload, false);
});

test('R2 (M10): downloadAllResolvedMedia e sticker.js impõem limite de itens e bytes totais de álbum', async () => {
  const makeAlbumMsg = (count, fileLength = 10) => ({
    key: { id: 'alb1', remoteJid: 'g@g.us' },
    message: {
      albumMessage: {
        messages: Array.from({ length: count }, (_, i) => ({
          imageMessage: { mimetype: 'image/jpeg', fileLength, url: `https://example.test/${i}` },
        })),
      },
    },
  });

  // Limite de itens via downloadAllResolvedMedia
  const tooMany = await downloadAllResolvedMedia({
    rawMsg: makeAlbumMsg(4),
    maxItems: 3,
    maxBytes: 1024,
  });
  assert.equal(tooMany.length, 1);
  assert.equal(tooMany[0].ok, false);
  assert.equal(tooMany[0].reason, 'album-too-many-items');

  // Limite de bytes totais acumulados
  const tooHeavyAlbum = await downloadAllResolvedMedia({
    rawMsg: makeAlbumMsg(3, 60),
    maxItems: 5,
    maxBytes: 100,
    maxTotalBytes: 110,
    downloadMediaMessageImpl: async () => Buffer.alloc(60, 7),
  });
  assert.equal(tooHeavyAlbum[0].ok, true);
  assert.equal(tooHeavyAlbum[1].ok, false);
  assert.equal(tooHeavyAlbum[1].reason, 'album-too-large');

  // sticker.js responde mensagem clara quando álbum passa de 10 itens
  const replies = [];
  const resCmd = await handleStickerCommand({
    funConfig: { prefix: '/', stickerMaxAlbumItems: 2 },
    reply: async (txt) => replies.push(txt),
    replyToChat: async (txt) => replies.push(txt),
    replySticker: async () => {},
    rawMessage: makeAlbumMsg(3),
  });
  assert.equal(resCmd.reason, 'album-too-many-items');
  assert.ok(replies.some((m) => m.includes('máx. 2')));
});

// ---------------------------------------------------------------------------
// R3 (M11): Segundo encode de sticker validado contra 900 KiB
// ---------------------------------------------------------------------------
test('R3 (M11): stickerConvert rejeita resultado > 900 KiB após segunda passada com sticker-too-large', async () => {
  let pass = 0;
  await assert.rejects(
    () =>
      convertToSticker(Buffer.from('fake-mp4-data'), {
        messageType: 'video',
        mimeType: 'video/mp4',
        runFfmpegImpl: async (args) => {
          pass += 1;
          const outPath = args[args.length - 1];
          // Ambas as passadas geram > 900 KiB
          fs.writeFileSync(outPath, Buffer.alloc(950 * 1024, 1));
        },
      }),
    (err) => err?.message === 'sticker-too-large'
  );
  assert.equal(pass, 2, 'Deve tentar a 2ª passada antes de rejeitar com sticker-too-large');
});

// ---------------------------------------------------------------------------
// R4 (F19): Smoke test mantém prazo total até fim da leitura do corpo
// ---------------------------------------------------------------------------
test('R4 (F19): smokeTestLlm mantém AbortController ativo durante leitura do body e aborta quando body trava', async () => {
  const originalFetch = globalThis.fetch;
  let abortedDuringBody = false;

  globalThis.fetch = async (_url, init) => ({
    ok: true,
    status: 200,
    json: () =>
      new Promise((_resolve, reject) => {
        if (init?.signal?.aborted) {
          abortedDuringBody = true;
          const e = new Error('aborted');
          e.name = 'AbortError';
          return reject(e);
        }
        init?.signal?.addEventListener('abort', () => {
          abortedDuringBody = true;
          const e = new Error('aborted');
          e.name = 'AbortError';
          reject(e);
        });
      }),
    text: async () => '',
  });

  try {
    const result = await smokeTestLlm({
      baseUrl: 'http://127.0.0.1:19999/v1',
      model: 'test-model',
      timeoutMs: 500,
    });
    assert.equal(result.ok, false);
    assert.equal(abortedDuringBody, true, 'Signal deveria abortar a leitura travada do body');
    assert.equal(result.reason, 'timeout');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// R5 (F20): Fallback de respostas cancela cascata de LLM
// ---------------------------------------------------------------------------
test('R5 (F20): withRetries respeita AbortSignal (inclusive durante backoff)', async () => {
  const controller = new AbortController();
  let attempts = 0;

  setTimeout(() => controller.abort(new Error('budget-expired')), 30);

  const res = await withRetries(
    5,
    async () => {
      attempts += 1;
      return { ok: false, reason: 'fail' };
    },
    { signal: controller.signal, backoffMs: 200 }
  );

  assert.equal(res.ok, false);
  assert.equal(res.aborted, true);
  assert.equal(attempts, 1, 'Deve interromper durante o backoff sem disparar novas tentativas');
});

test('R5 (F20): flavorService aborta cascata no timeout e ignora resultado tardio em telemetria', async () => {
  const prevDisable = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    let seenSignal = null;
    let lateResolved = false;

    const flavor = createFlavorService({
      getConfig: () => ({
        ...DEFAULT_FUN_CONFIG,
        flavorEnabled: true,
        zenEnabled: true,
        zenBaseUrl: 'http://127.0.0.1:19999/v1',
        zenModel: 'test-model',
        _forceBudgetMs: 40,
      }),
      zenGenerate: ({ signal }) => {
        seenSignal = signal;
        return new Promise((resolve) => {
          setTimeout(() => {
            lateResolved = true;
            resolve('Texto tardio que não deveria sobrescrever estado');
          }, 120);
        });
      },
    });

    const text = await flavor.line('roll_win', { scopeKey: 'g-f20@g.us', user: 'Ana', delta: 50 });
    assert.ok(text.length > 0);
    assert.equal(seenSignal?.aborted, true, 'AbortController do budget deve abortar a chamada Zen');
    assert.equal(flavor.lastProvider('g-f20@g.us'), 'template-timeout');

    await sleep(150);
    assert.equal(lateResolved, true);
    assert.equal(flavor.lastProvider('g-f20@g.us'), 'template-timeout', 'Resultado tardio não pode alterar lastProvider');
  } finally {
    if (prevDisable !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prevDisable;
  }
});

// ---------------------------------------------------------------------------
// R6 (F21): Quota diária de imagem com reserva atômica
// ---------------------------------------------------------------------------
test('R6 (F21): imageGenerationService reserva quota atomicamente sob concorrência e libera em falha', async () => {
  const repo = createFunImageGenerationRepository({ getDatabase: getDb });
  const futureNow = Date.UTC(2099, 4, 10, 15, 0, 0); // dia isolado para o teste

  let providerCalls = 0;
  const service = createImageGenerationService({
    repository: repo,
    getConfig: () => ({
      ...DEFAULT_FUN_CONFIG,
      imageGenEnabled: true,
      imageGenDailyLimit: 2,
      zenEnabled: true,
      zenApiKey: 'test-key',
    }),
    fetchImpl: async () => {
      providerCalls += 1;
      await sleep(30);
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ url: `https://img.test/${providerCalls}.png` }] }),
        text: async () => '',
      };
    },
  });

  // Dispara 5 requisições simultâneas com limite diário = 2
  const results = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      service.generateImage({
        scopeKey: 'g-f21@g.us',
        userJid: `u${i}@s.whatsapp.net`,
        prompt: `gato ${i}`,
        now: futureNow,
      })
    )
  );

  const okCount = results.filter((r) => r.ok).length;
  const quotaExceededCount = results.filter((r) => !r.ok && r.reason === 'quota-exceeded').length;
  assert.equal(okCount, 2, 'Exatamente 2 gerações devem passar no limite 2');
  assert.equal(quotaExceededCount, 3, 'As outras 3 devem falhar por quota-exceeded');
  assert.equal(providerCalls, 2, 'Provedor não deve ser chamado além do limite');

  // Falha do provedor em outro dia deve liberar a reserva
  const dayFail = Date.UTC(2099, 4, 11, 15, 0, 0);
  const failRes = await service.generateImage({
    scopeKey: 'g-f21@g.us',
    userJid: 'u1@s.whatsapp.net',
    prompt: 'vai falhar',
    now: dayFail,
    fetchImpl: async () => ({ ok: false, status: 500, text: async () => 'err', json: async () => ({}) }),
  });
  assert.equal(failRes.ok, false);
  assert.equal(service.getDailyStatus({ now: dayFail }).used, 0, 'Reserva deve ser liberada após falha do provedor');
});

// ---------------------------------------------------------------------------
// R7 (F22): Fila de som respeita limite de 30 entradas atomicamente
// ---------------------------------------------------------------------------
test('R7 (F22): soundSystemService respeita teto de 30 faixas atomicamente sob concorrência', async () => {
  const repo = createFunSoundSystemRepository({ getDatabase: getDb });
  const scopeKey = `sound-f22-${Date.now()}@g.us`;
  const service = createSoundSystemService({
    repository: repo,
    fetchImpl: async () => {
      await sleep(25);
      return {
        ok: true,
        json: async () => ({ title: 'Faixa Teste', thumbnail_url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }),
      };
    },
  });

  // Pré-popula 29 faixas
  for (let i = 0; i < 29; i++) {
    const r = await service.enqueue({
      scopeKey,
      userJid: 'u1@s.whatsapp.net',
      requestedByName: 'Ana',
      url: `https://www.youtube.com/watch?v=dQw4w9WgX${String(i).padStart(2, '0')}`,
    });
    assert.equal(r.ok, true);
  }

  // Dispara 3 enqueues simultâneos para disputar a última (30ª) vaga
  const race = await Promise.all(
    [1, 2, 3].map((idx) =>
      service.enqueue({
        scopeKey,
        userJid: `u${idx}@s.whatsapp.net`,
        requestedByName: `User ${idx}`,
        url: `https://www.youtube.com/watch?v=abcdefghij${idx}`,
      })
    )
  );

  assert.equal(race.filter((r) => r.ok).length, 1, 'Apenas 1 chamada concorrente pode ocupar a 30ª vaga');
  assert.equal(race.filter((r) => !r.ok && r.reason === 'queue-full').length, 2);
  assert.equal(repo.countActive(scopeKey), 30);
});

// ---------------------------------------------------------------------------
// R8 (F23): House realtime: cenas válidas e poda global
// ---------------------------------------------------------------------------
test('R8 (F23): houseRealtimeService valida cenas/whitelist e poda salas e tickets expirados globalmente', () => {
  let clockMs = 1_000_000;
  const hub = createHouseRealtimeHub({
    now: () => clockMs,
    presenceTimeoutMs: 5_000,
    allowedSceneIds: { house: ['home', 'casa-1'], street: ['main'] },
  });

  // Cena inválida / não whitelisted rejeitada
  assert.throws(
    () => hub.open({ actor: { userJid: 'u1@s.whatsapp.net', scopeKey: 'g@g.us' }, scopeKey: 'g@g.us', scene: 'spaceship', sceneId: 'main' }),
    /invalid-scene/
  );
  assert.throws(
    () => hub.open({ actor: { userJid: 'u1@s.whatsapp.net', scopeKey: 'g@g.us' }, scopeKey: 'g@g.us', scene: 'house', sceneId: 'evil-room' }),
    /invalid-scene/
  );

  // Abre sessão válida e emite ticket
  const { session } = hub.open({
    actor: { userJid: 'u1@s.whatsapp.net', scopeKey: 'g@g.us' },
    scopeKey: 'g@g.us',
    scene: 'house',
    sceneId: 'casa-1',
  });
  hub.issueStreamTicket(session, 1_000);
  assert.equal(hub.stats().rooms, 1);
  assert.equal(hub.stats().sessions, 1);
  assert.equal(hub.stats().tickets, 1);

  // Avança relógio além de presenceTimeoutMs sem ninguém voltar à sala antiga
  clockMs += 10_000;
  const pruned = hub.pruneGlobal();
  assert.equal(pruned.prunedSessions, 1);
  assert.equal(pruned.prunedRooms, 1);
  assert.equal(pruned.prunedTickets, 1);
  assert.deepEqual(hub.stats(), { rooms: 0, sessions: 0, tickets: 0, rates: 0 });
});

// ---------------------------------------------------------------------------
// R9 (M8 + F45): Persona: teto/prazo no modo ilimitado + mutações de lore como sideEffect
// ---------------------------------------------------------------------------
test('R9 (F45): ferramentas de mutação de lore são classificadas como sideEffect', () => {
  assert.equal(isPersonaSideEffectTool('lore_add'), true);
  assert.equal(isPersonaSideEffectTool('lore_update'), true);
  assert.equal(isPersonaSideEffectTool('lore_remove'), true);
  assert.equal(isPersonaSideEffectTool('lore'), false);
  assert.equal(isPersonaSideEffectTool('help'), false);
});

test('R9 (M8): personaService encerra loop de tools por teto seguro mesmo com personaAgentUnlimitedTools=true', async () => {
  const previous = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    let llmCalls = 0;
    let toolExecs = 0;
    const scopeKey = `m8-${Date.now()}@g.us`;

    const persona = createPersonaService({
      groupRepository: createFunGroupRepository({ getDatabase: getDb }),
      personaRepository: createFunPersonaRepository({ getDatabase: getDb }),
      generateZen: async () => {
        llmCalls += 1;
        // Provedor insiste em pedir tools indefinidamente
        return JSON.stringify({ type: 'tool_call', name: 'help', arguments: { topic: `t${llmCalls}` } });
      },
      personaToolExecutor: {
        execute: async () => {
          toolExecs += 1;
          return {
            ok: true,
            text: `Resultado detalhado da ajuda passo ${toolExecs}`,
            summary: `Resultado detalhado da ajuda passo ${toolExecs}`,
          };
        },
      },
    });

    const result = await persona.generateResponse({
      scopeKey,
      authorJid: '5511999999999@s.whatsapp.net',
      text: 'bot ajuda',
      funConfig: {
        ...DEFAULT_FUN_CONFIG,
        personaEnabled: true,
        zenEnabled: true,
        personaToolsEnabled: true,
        personaAgentUnlimitedTools: true,
        personaAgentMaxToolCallsUnlimited: 3,
      },
      agentContext: {
        scopeKey,
        authorJid: '5511999999999@s.whatsapp.net',
        text: 'bot ajuda',
        identityMap: createIdentityMap(),
        now: 1_000_000,
      },
    });

    assert.equal(toolExecs, 3, 'Deve respeitar o teto seguro (3) no modo ilimitado');
    assert.ok(result && typeof result.text === 'string' && result.text.length > 0);
  } finally {
    if (previous !== undefined) process.env.FUN_DISABLE_LIVE_LLM = previous;
  }
});

// ---------------------------------------------------------------------------
// R10 (F42): Auditoria TUI redige JID pessoal de qualquer comprimento
// ---------------------------------------------------------------------------
test('R10 (F42): auditBus redige JIDs pessoais curtos e longos sem expor identificador completo', () => {
  assert.equal(truncateJid('12@s.whatsapp.net'), '***@s.whatsapp.net');
  assert.equal(truncateJid('1234@lid'), '…4@lid');
  assert.equal(sanitizeScope('12345@s.whatsapp.net'), '…45@s.whatsapp.net');
  assert.equal(sanitizeScope('5511999998888@s.whatsapp.net'), '…8888@s.whatsapp.net');
  assert.equal(hasSensitiveContent('user 123@s.whatsapp.net'), true);

  const bus = createAuditBus({ maxHistory: 20 });
  const entry = bus.emit({ category: 'system', level: 'info', kind: 'dm', scope: '12345@s.whatsapp.net' });
  assert.ok(entry);
  assert.notEqual(entry.scope, '12345@s.whatsapp.net');
  assert.ok(entry.scope.endsWith('@s.whatsapp.net'));
});

// ---------------------------------------------------------------------------
// R11 (F43): Janela silenciosa preserva meia-noite 0
// ---------------------------------------------------------------------------
test('R11 (F43): isWorldQuietHours preserva hora 0 (00h–06h inclui 00h30)', () => {
  // 2026-05-01T03:30:00Z = 00:30 America/Sao_Paulo (UTC-3)
  const sp0030 = Date.UTC(2026, 4, 1, 3, 30, 0);
  // 2026-05-01T02:30:00Z = 23:30 America/Sao_Paulo
  const sp2330 = Date.UTC(2026, 4, 1, 2, 30, 0);
  // 2026-05-01T09:00:00Z = 06:00 America/Sao_Paulo
  const sp0600 = Date.UTC(2026, 4, 1, 9, 0, 0);

  const cfg0to6 = {
    worldQuietHoursEnabled: true,
    worldQuietHourStart: 0,
    worldQuietHourEnd: 6,
    worldTimezone: 'America/Sao_Paulo',
  };
  assert.equal(isWorldQuietHours(cfg0to6, sp0030), true, '00:30 deve estar em silêncio na janela 00h–06h');
  assert.equal(isWorldQuietHours(cfg0to6, sp2330), false, '23:30 não deve estar na janela 00h–06h');
  assert.equal(isWorldQuietHours(cfg0to6, sp0600), false, '06:00 já encerrou a janela 00h–06h');

  // Encerramento à meia-noite: 22h–0h inclui 23:30 e libera 00:30
  const cfg22to0 = {
    worldQuietHoursEnabled: true,
    worldQuietHourStart: 22,
    worldQuietHourEnd: 0,
    worldTimezone: 'America/Sao_Paulo',
  };
  assert.equal(isWorldQuietHours(cfg22to0, sp2330), true, '23:30 deve estar na janela 22h–00h');
  assert.equal(isWorldQuietHours(cfg22to0, sp0030), false, '00:30 já encerrou a janela 22h–00h');
});

// ---------------------------------------------------------------------------
// SEC-AR-07 (M6): espera pelo slot global sem iniciar o deadline de execução,
// sem perder cancelabilidade e sem chamar o handler de item cancelado.
// ---------------------------------------------------------------------------
test('SEC-AR-07 (M6): item esperando o slot global não inicia executionTimeoutMs, segue cancelável e nunca executa', async () => {
  const manager = createCommandQueueManager({
    maxConcurrency: 1,
    fastConcurrency: 4,
    stateConcurrency: 4,
    heavyConcurrency: 4,
  });

  const executions = [];
  let releaseHolder;
  const holderGate = new Promise((resolve) => {
    releaseHolder = resolve;
  });

  // "holder" é o único item que pode rodar: segura o slot global por ~120ms.
  manager.enqueue({
    key: 'holder@s.whatsapp.net',
    commandText: '/ping',
    handler: async () => {
      executions.push('holder');
      await holderGate;
    },
  });

  // "slow-budget": executionTimeoutMs de 40ms seria estourado se o relógio de
  // execução começasse na espera (o holder segura 120ms). Ele precisa rodar.
  let slowStartedWithAbortedSignal = null;
  manager.enqueue({
    key: 'slow-budget@s.whatsapp.net',
    commandText: '/ping',
    executionTimeoutMs: 40,
    waitTimeoutMs: 20_000,
    handler: async (_payload, ctx) => {
      slowStartedWithAbortedSignal = Boolean(ctx?.signal?.aborted);
      executions.push('slow-budget');
    },
  });

  // "cancelled": AbortSignal dispara enquanto espera o slot global.
  const abortController = new AbortController();
  manager.enqueue({
    key: 'cancelled@s.whatsapp.net',
    commandText: '/ping',
    signal: abortController.signal,
    handler: async () => {
      executions.push('cancelled');
    },
  });

  // "pending-cancel": removido por `cancelPending` enquanto espera.
  manager.enqueue({
    key: 'pending-cancel@s.whatsapp.net',
    commandText: '/ping',
    handler: async () => {
      executions.push('pending-cancel');
    },
  });

  // "expires": waitTimeoutMs curto expira antes de conseguir o slot global.
  manager.enqueue({
    key: 'expires@s.whatsapp.net',
    commandText: '/ping',
    waitTimeoutMs: 30,
    executionTimeoutMs: 5_000,
    handler: async () => {
      executions.push('expires');
    },
  });

  // "after": precisa rodar no slot liberado pelos itens descartados.
  manager.enqueue({
    key: 'after@s.whatsapp.net',
    commandText: '/ping',
    handler: async () => {
      executions.push('after');
    },
  });

  await sleep(20);

  // Enquanto o holder roda, os demais continuam ENFILEIRADOS (canceláveis) e
  // nenhum deles "começou" — só o holder consome o slot global.
  const pending = manager.getSnapshot();
  assert.equal(pending.totalRunning, 1, `só o holder deveria estar rodando, veio ${pending.totalRunning}`);
  assert.equal(pending.globalActive, 1, `slot global deveria ser único, veio ${pending.globalActive}`);
  assert.ok(pending.totalQueued >= 4, `itens precisam permanecer na fila, veio ${pending.totalQueued}`);

  // Cancelamento real durante a espera pelo slot global.
  abortController.abort();
  const removedByCancelPending = manager.cancelPending('pending-cancel@s.whatsapp.net');
  assert.equal(removedByCancelPending, 1, 'cancelPending precisa encontrar o item mesmo sem slot global');

  // O item com waitTimeoutMs=30 já expirou enquanto esperava o slot.
  await sleep(80);

  releaseHolder();

  await manager.onIdle();

  // Nunca executaram — nem ao liberar o slot global.
  assert.equal(executions.includes('cancelled'), false, 'item cancelado por signal não pode executar');
  assert.equal(executions.includes('pending-cancel'), false, 'cancelPending não pode deixar handler rodar');
  assert.equal(executions.includes('expires'), false, 'item que expirou na espera não pode executar');

  // O orçamento de execução NÃO foi consumido na espera: o handler rodou.
  assert.equal(executions.includes('slow-budget'), true, 'executionTimeoutMs não pode começar durante a espera');
  assert.equal(slowStartedWithAbortedSignal, false, 'o handler começa com signal de execução limpo');

  // O slot global dos descartes foi devolvido: "after" rodou e nada vazou.
  assert.equal(executions.includes('after'), true, 'o slot liberado pelos descartes precisa servir ao próximo item');
  assert.equal(executions[0], 'holder');
  assert.equal(executions.filter((x) => x === 'holder').length, 1);

  const finalSnapshot = manager.getSnapshot();
  assert.equal(finalSnapshot.globalActive, 0, 'nenhum slot global pode vazar');
  assert.equal(finalSnapshot.totalRunning, 0);
  assert.equal(finalSnapshot.totalQueued, 0);
});

// ---------------------------------------------------------------------------
// SEC-AR-07 (M7): concessão GLOBAL em rodízio. Com teto 1 e backlog sustentado
// na classe que está com o slot, as classes com itens já aguardando PRECISAM
// progredir — antes a classe que terminava retomava o slot no mesmo tick e as
// irmãs nunca eram atendidas.
// ---------------------------------------------------------------------------
test('SEC-AR-07 (M7): rodízio do slot global dá progresso às classes irmãs sob backlog sustentado', async () => {
  const manager = createCommandQueueManager({
    maxConcurrency: 1,
    globalConcurrency: 1,
    fastConcurrency: 4,
    stateConcurrency: 4,
    heavyConcurrency: 4,
    fastTaskTimeoutMs: 0,
    stateTaskTimeoutMs: 0,
    heavyTaskTimeoutMs: 0,
    fastMaxDurationMs: 0,
    stateMaxDurationMs: 0,
    heavyMaxDurationMs: 0,
  });

  const started = [];
  const gates = new Map();

  function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  }

  /**
   * Tarefa com gates EXPLÍCITOS: começa quando o scheduler concede a vaga e só
   * termina quando o teste liberar. Nenhuma ordem depende de sleep/timing.
   */
  function task(name) {
    const startedGate = deferred();
    const releaseGate = deferred();
    gates.set(name, () => releaseGate.resolve());
    return {
      started: startedGate.promise,
      handler: async () => {
        started.push(name);
        startedGate.resolve();
        await releaseGate.promise;
      },
    };
  }

  /** Espera com teto: violação vira falha clara em vez de suíte pendurada. */
  async function waitFor(promise, label) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout esperando ${label} começar`)), 3000);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const heavy1 = task('heavy-1');
  manager.enqueue({ key: 'h1', messageType: 'image', handler: heavy1.handler });
  await waitFor(heavy1.started, 'heavy-1');

  // Backlog contínuo na classe FAST + itens já esperando em state e heavy.
  const fast1 = task('fast-1');
  manager.enqueue({ key: 'f1', handler: fast1.handler });
  const state1 = task('state-1');
  manager.enqueue({ key: 's1', commandText: '/bet 10', handler: state1.handler });
  const heavy2 = task('heavy-2');
  manager.enqueue({ key: 'h2', messageType: 'image', handler: heavy2.handler });
  const fast2 = task('fast-2');
  manager.enqueue({ key: 'f2', handler: fast2.handler });

  // Teto global respeitado: só o holder roda enquanto ele não termina.
  assert.deepEqual(started, ['heavy-1']);
  assert.equal(manager.getSnapshot().globalActive, 1);

  // heavy-1 termina → próxima concessão vai para a fast (rodízio).
  gates.get('heavy-1')();
  await waitFor(fast1.started, 'fast-1');
  assert.equal(manager.getSnapshot().globalActive, 1, 'teto global nunca pode passar de 1');

  // A fast recebe MAIS backlog: ela não pode ficar vazia enquanto o rodízio corre.
  const fast3 = task('fast-3');
  manager.enqueue({ key: 'f3', handler: fast3.handler });
  const fast4 = task('fast-4');
  manager.enqueue({ key: 'f4', handler: fast4.handler });

  // fast-1 termina com backlog (f2, f3, f4). A vaga PRECISA ir para a state:
  // era exatamente aqui que a classe que terminou se reapropriava do slot.
  gates.get('fast-1')();
  await waitFor(state1.started, 'state-1');
  assert.deepEqual(
    started,
    ['heavy-1', 'fast-1', 'state-1'],
    'com backlog na fast, a vaga tem que ir para a state antes de outra fast'
  );
  assert.ok(
    manager.getSnapshot().queues.fast.queued >= 2,
    `a fast precisa continuar com backlog, veio ${manager.getSnapshot().queues.fast.queued}`
  );

  // state-1 termina → a vez é da heavy, que espera desde o início.
  gates.get('state-1')();
  await waitFor(heavy2.started, 'heavy-2');
  assert.deepEqual(started, ['heavy-1', 'fast-1', 'state-1', 'heavy-2']);

  // Drenagem: sem irmãs elegíveis, o rodízio volta para a fast.
  gates.get('heavy-2')();
  await waitFor(fast2.started, 'fast-2');
  gates.get('fast-2')();
  await waitFor(fast3.started, 'fast-3');
  gates.get('fast-3')();
  await waitFor(fast4.started, 'fast-4');
  gates.get('fast-4')();

  await manager.onIdle();

  assert.deepEqual(started, ['heavy-1', 'fast-1', 'state-1', 'heavy-2', 'fast-2', 'fast-3', 'fast-4']);
  const finalSnapshot = manager.getSnapshot();
  assert.equal(finalSnapshot.globalActive, 0, 'nenhuma vaga pode vazar no rodízio');
  assert.equal(finalSnapshot.totalRunning, 0);
  assert.equal(finalSnapshot.totalQueued, 0);
  assert.equal(finalSnapshot.totalCompleted, 7);
});

// ---------------------------------------------------------------------------
// SEC-AR-07 (M8b): rodízio ENTRE CHAVES dentro da mesma fila. A chave que está
// com uma tarefa ativa sai da cabeça de `readyKeys` e só volta ao fim quando a
// tarefa termina (baseline). Sem isso, uma chave com backlog (A2/A3) ficava na
// frente de uma chave que nunca rodou (B1) e a fila só voltava para B depois de
// esvaziar A.
// ---------------------------------------------------------------------------

test('SEC-AR-07 (M8b): chave com backlog não fura a vez de outra chave na mesma fila (standalone)', async () => {
  const queue = createIngestionQueue({
    concurrency: 1,
    taskTimeoutMs: 0,
    maxTaskDurationMs: 0,
  });

  const started = [];
  const gates = new Map();

  function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  }
  function task(name) {
    const startedGate = deferred();
    const releaseGate = deferred();
    gates.set(name, () => releaseGate.resolve());
    return {
      started: startedGate.promise,
      handler: async () => {
        started.push(name);
        startedGate.resolve();
        await releaseGate.promise;
      },
    };
  }
  async function waitFor(promise, label) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout esperando ${label} começar`)), 3000);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const a1 = task('A1');
  assert.equal(queue.enqueue({ key: 'A', handler: a1.handler }).accepted, true);
  await waitFor(a1.started, 'A1');

  // A2/A3 entram ANTES de B1: a ordem de prontidão é [A, B].
  const a2 = task('A2');
  const a3 = task('A3');
  const b1 = task('B1');
  queue.enqueue({ key: 'A', handler: a2.handler });
  queue.enqueue({ key: 'A', handler: a3.handler });
  queue.enqueue({ key: 'B', handler: b1.handler });

  // Com uma vaga só, ninguém além de A1 roda enquanto A1 não termina.
  assert.deepEqual(started, ['A1']);

  // A1 termina com A2/A3 pendentes: a vez é de B1 (rodízio entre chaves).
  gates.get('A1')();
  await waitFor(b1.started, 'B1 (depois de A1, com A2/A3 pendentes)');
  assert.deepEqual(started, ['A1', 'B1'], 'B1 não pode esperar o backlog de A');

  // O backlog de A não se perde: volta depois da vez de B.
  gates.get('B1')();
  await waitFor(a2.started, 'A2');
  assert.deepEqual(started, ['A1', 'B1', 'A2']);

  gates.get('A2')();
  await waitFor(a3.started, 'A3');
  gates.get('A3')();

  await queue.onIdle();
  assert.deepEqual(started, ['A1', 'B1', 'A2', 'A3']);
  const snapshot = queue.getSnapshot();
  assert.equal(snapshot.running, 0);
  assert.equal(snapshot.queued, 0);
});

test('SEC-AR-07 (M8b): rodízio entre chaves vale também com o scheduler global (concorrência 1)', async () => {
  const manager = createCommandQueueManager({
    maxConcurrency: 1,
    globalConcurrency: 1,
    fastConcurrency: 1,
    stateConcurrency: 1,
    heavyConcurrency: 1,
    fastTaskTimeoutMs: 0,
    stateTaskTimeoutMs: 0,
    heavyTaskTimeoutMs: 0,
    fastMaxDurationMs: 0,
    stateMaxDurationMs: 0,
    heavyMaxDurationMs: 0,
  });

  const started = [];
  const gates = new Map();

  function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
  }
  function task(name) {
    const startedGate = deferred();
    const releaseGate = deferred();
    gates.set(name, () => releaseGate.resolve());
    return {
      started: startedGate.promise,
      handler: async () => {
        started.push(name);
        startedGate.resolve();
        await releaseGate.promise;
      },
    };
  }
  async function waitFor(promise, label) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`timeout esperando ${label} começar`)), 3000);
      if (typeof timer.unref === 'function') timer.unref();
    });
    try {
      await Promise.race([promise, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  const a1 = task('A1');
  manager.enqueue({ key: 'A', handler: a1.handler });
  await waitFor(a1.started, 'A1');

  const a2 = task('A2');
  const a3 = task('A3');
  const b1 = task('B1');
  manager.enqueue({ key: 'A', handler: a2.handler });
  manager.enqueue({ key: 'A', handler: a3.handler });
  manager.enqueue({ key: 'B', handler: b1.handler });

  assert.deepEqual(started, ['A1']);
  assert.equal(manager.getSnapshot().queues.fast.running, 1);

  gates.get('A1')();
  await waitFor(b1.started, 'B1 (push, com A2/A3 pendentes)');
  assert.deepEqual(started, ['A1', 'B1'], 'o scheduler não pode servir o backlog de A antes de B1');

  gates.get('B1')();
  await waitFor(a2.started, 'A2');
  assert.deepEqual(started, ['A1', 'B1', 'A2']);

  gates.get('A2')();
  await waitFor(a3.started, 'A3');
  gates.get('A3')();

  await manager.onIdle();
  assert.deepEqual(started, ['A1', 'B1', 'A2', 'A3']);
  const snapshot = manager.getSnapshot();
  assert.equal(snapshot.globalActive, 0);
  assert.equal(snapshot.totalRunning, 0);
  assert.equal(snapshot.totalQueued, 0);
  assert.equal(snapshot.totalCompleted, 4);
});
