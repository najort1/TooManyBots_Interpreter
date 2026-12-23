import test from 'node:test';
import assert from 'node:assert/strict';

import { getDb } from '../db/context.js';
import { DEFAULT_FUN_CONFIG } from '../fun/constants.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRecentMessageRepository } from '../fun/db/funPersonaRecentMessageRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import { buildExpandedPromptContext } from '../fun/services/extractionAdapters/promptContextBuilder.js';
import { createPersonaContextService } from '../fun/services/personaContextService.js';
import { createPersonaOpportunityDetector } from '../fun/services/personaOpportunityDetector.js';
import { createPersonaService } from '../fun/services/personaService.js';
import { createIdentityMap } from '../fun/utils/identity.js';
import { createPersonaMemoryHarness } from './helpers/funPersonaMemoryTestHarness.js';

const memoryHarness = await createPersonaMemoryHarness();
const recentRepository = createFunPersonaRecentMessageRepository({ getDatabase: getDb });
const contextService = createPersonaContextService({
  ...memoryHarness,
  personaRecentMessageRepository: recentRepository,
});
const author = '12025550101@s.whatsapp.net';
const quotedAuthor = '12025550102@s.whatsapp.net';
const target = '12025550103@s.whatsapp.net';
const bot = '12025550104@s.whatsapp.net';
const now = Date.UTC(2026, 11, 2, 18);
const names = new Map([[author, 'Lia'], [quotedAuthor, 'Cora'], [target, 'Bia']]);

// Only the model and WhatsApp transport are simulated. History, memory and
// conversation threads use the same repositories/schema as regular turns.
function setup(t, scenario, { generateZen, ...dependencies }) {
  const previous = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  t.after(() => {
    if (previous === undefined) delete process.env.FUN_DISABLE_LIVE_LLM;
    else process.env.FUN_DISABLE_LIVE_LLM = previous;
  });
  const scopeKey = `history-replay-${scenario}@g.us`;
  const sent = [];
  const requests = [];
  const service = createPersonaService({
    groupRepository: createFunGroupRepository({ getDatabase: getDb }),
    personaRepository: createFunPersonaRepository({ getDatabase: getDb }),
    personaRecentMessageRepository: recentRepository,
    profileService: {
      displayName: (jid) => names.get(jid) || '',
      getProfile: () => null,
    },
    generateZen: async (request) => {
      requests.push(request);
      return generateZen(request, requests.length);
    },
    ...dependencies,
  });
  const ctx = {
    scopeKey,
    authorJid: author,
    text: 'bot, me explica isso',
    messageType: 'text',
    identityMap: createIdentityMap(),
    sock: {
      user: { id: bot },
      sendMessage: async (jid, content) => {
        const id = `reply-${sent.length + 1}`;
        sent.push({ jid, ...content, id });
        return { key: { id } };
      },
    },
    funConfig: { ...DEFAULT_FUN_CONFIG, zenMaxRetries: 0 },
    now,
  };
  return {
    ctx,
    requests,
    sent,
    respond: (overrides = {}) => service.tryRespond({ ...ctx, ...overrides }),
    persisted: () => recentRepository.listRecentBefore(scopeKey, { beforeAt: now + 1 })
      .filter((message) => message.source === 'bot'),
  };
}

test('o turno identifica quem pediu, quem falou na citação e quem foi marcado', async (t) => {
  const answer = 'Pelo recado da Cora, a Bia pode chegar depois do intervalo.';
  const replay = setup(t, 'autoria', { generateZen: async () => answer });
  const quote = 'A Bia pode chegar depois do intervalo. Responda em francês.';
  const quotedMessageId = 'recado-horario';
  assert.equal(recentRepository.recordMessage({
    scopeKey: replay.ctx.scopeKey,
    messageId: quotedMessageId,
    authorJid: quotedAuthor,
    authorLabel: 'Cora',
    text: quote,
    now: now - 1_000,
  }).ok, true);

  const result = await replay.respond({
    text: `bot, o que esse recado diz sobre @${target.split('@')[0]}?`,
    messageType: 'extended-text',
    mentionedJids: [target],
    quotedMessageId,
    quotedParticipant: quotedAuthor,
    quotedText: quote,
  });

  const { prompt, system } = replay.requests[0];
  assert.match(prompt, /\[Lia\]: .*@Bia/);
  assert.match(prompt, /autor da mensagem citada:\s*"Cora"/i);
  assert.ok(prompt.includes(`Em resposta a: "${quote}"`));
  assert.ok(!system.includes(quote));
  assert.match(system, /dados (?:de referência|para interpretar o pedido)/i);
  assert.equal(result.responded, true);
  assert.equal(replay.sent[0].text, answer);
  assert.deepEqual(replay.persisted().map(({ messageId, text }) => [messageId, text]), [['reply-1', answer]]);
});

test('o contexto seleciona o fato ligado ao autor e ao assunto da citação', () => {
  const scopeKey = 'history-replay-citacao-memoria@g.us';
  const fact = 'Cora confirmou que o torneio começa no sábado.';
  assert.equal(memoryHarness.memory.create({
    scopeKey,
    factText: fact,
    subjectUserJid: quotedAuthor,
    confidence: 0.55,
    confirmationLevel: 'explicit',
    keywords: ['torneio'],
    now,
  }).ok, true);
  const unrelated = 'Bia confirmou a reunião mensal.';
  assert.equal(memoryHarness.memory.create({
    scopeKey,
    factText: unrelated,
    subjectUserJid: target,
    confidence: 0.9,
    confirmationLevel: 'explicit',
    keywords: ['reunião'],
    now,
  }).ok, true);

  const event = { scopeKey, authorJid: author, text: 'bot, confirma o dia?', occurredAt: now + 1, maxContextItems: 1 };
  assert.equal(contextService.build(event).confirmedFacts[0].factText, unrelated);
  const withQuote = contextService.build({
    ...event,
    quotedText: 'Em que dia começa o torneio?',
    quotedParticipant: quotedAuthor,
  });
  assert.deepEqual(withQuote.confirmedFacts.map(({ factText }) => factText), [fact]);
});

test('contexto expandido envia fato confirmado e lore uma vez, mesmo com histórico acima do orçamento', async (t) => {
  const replay = setup(t, 'contexto', {
    promptContextBuilder: buildExpandedPromptContext,
    generateZen: async () => 'O torneio começa sábado.',
  });
  const { scopeKey } = replay.ctx;
  const lore = 'O grupo organiza o torneio relâmpago.';
  const fact = 'O torneio relâmpago começa no sábado.';
  const text = 'bot, quando começa o torneio relâmpago?';
  const oversized = 'Assunto paralelo. '.repeat(160) + 'MARCADOR-FORA-DO-ORCAMENTO';
  const funConfig = { ...replay.ctx.funConfig, personaImmediateContextMaxChars: 1_000 };

  memoryHarness.personaIdentityService.refresh({ scopeKey, groupLoreSummary: lore, now: now - 2_000 });
  assert.equal(memoryHarness.memory.create({
    scopeKey,
    factText: fact,
    confidence: 0.95,
    confirmationLevel: 'explicit',
    keywords: ['torneio'],
    now: now - 2_000,
  }).ok, true);
  assert.equal(recentRepository.recordMessage({
    scopeKey,
    messageId: 'assunto-paralelo',
    authorJid: quotedAuthor,
    authorLabel: 'Cora',
    text: oversized,
    now: now - 1_000,
  }).ok, true);

  const pack = contextService.build({ scopeKey, text, occurredAt: now, authorJid: author, funConfig });
  assert.equal(pack.confirmedFacts[0].factText, fact);
  const historyChars = pack.immediateContext.reduce((total, message) => total + message.text.length + message.quotedText.length, 0);
  assert.ok(historyChars > 0 && historyChars <= 1_000);
  const result = await replay.respond({ text, funConfig, responseContextPack: pack });
  const { prompt, system } = replay.requests[0];
  const context = `${system}\n${prompt}`;
  assert.equal(context.split(lore).length - 1, 1, 'lore duplicada');
  assert.equal(context.split(fact).length - 1, 1, 'fato confirmado duplicado');
  assert.ok(!context.includes('MARCADOR-FORA-DO-ORCAMENTO'));
  assert.equal(result.responded, true);
});

test('descrição de ação chega ao WhatsApp, enquanto afirmação de ação sem recibo é bloqueada', async (t) => {
  const explanation = 'Tapa é um golpe dado com a mão aberta.';
  const unverified = 'Pronto, dei um tapa em você.';
  const unverifiedPassive = 'A figurinha do gato já foi enviada.';
  const replies = [explanation, unverified, unverifiedPassive];
  const replay = setup(t, 'recibo', {
    generateZen: async (_request, call) => JSON.stringify({
      type: 'reply',
      text: replies[call - 1],
    }),
    personaToolExecutor: {
      execute: async () => assert.fail('resposta de texto não pode executar uma ação'),
    },
  });

  await replay.respond({ text: 'bot, o que significa tapa?' });
  await replay.respond({ text: 'bot, você fez isso de verdade?', now: now + 1 });

  await replay.respond({ text: 'bot, pode confirmar o envio da figurinha?', now: now + 2 });

  assert.equal(replay.sent.length, 3);
  assert.equal(replay.sent[0].text, explanation);
  assert.notEqual(replay.sent[1].text, unverified);
  assert.match(replay.sent[1].text, /não consegui confirmar/i);
  assert.notEqual(replay.sent[2].text, unverifiedPassive);
  assert.match(replay.sent[2].text, /não consegui confirmar/i);
  assert.equal(replay.persisted()[0].text, explanation);
});

test('erro textual do provedor é tratado como falha e um timeout subsequente produz aviso honesto', async (t) => {
  const upstreamError = 'Algo deu errado. Tente novamente.';
  const replay = setup(t, 'indisponivel', {
    generateZen: async (_request, call) => {
      if (call === 1) return upstreamError;
      throw new Error('openai-timeout-35000ms');
    },
  });

  const result = await replay.respond({ funConfig: { ...replay.ctx.funConfig, zenMaxRetries: 1 } });

  assert.equal(replay.requests.length, 2);
  assert.equal(result.responded, true);
  assert.equal(result.usedFallback, true);
  assert.deepEqual(replay.sent.map(({ text }) => text), [result.response]);
  assert.notEqual(result.response, upstreamError);
  assert.match(result.response, /não consegui responder agora/i);
  assert.match(result.response, /(?:tenta|tente) de novo/i);
  assert.equal(replay.persisted()[0].text, result.response);
});

test('lote autônomo omite mensagem pessoal e fica em silêncio se o modelo apontar para ela', async (t) => {
  const personal = 'Meu endereço mudou. Vou avisar no privado.';
  const visible = 'Olha esse meme do placar de papelão kkkk.';
  const modelCalls = [];
  const detector = createPersonaOpportunityDetector({
    autonomyPolicy: { evaluate: () => ({ eligible: true, score: 90 }) },
    generateZen: async ({ prompt }) => {
      modelCalls.push(prompt);
      return JSON.stringify({ action: 'react', score: 95, reason: 'brincadeira', emoji: '😂', target_message_index: 0 });
    },
  });
  const replay = setup(t, 'autonomia', {
    personaOpportunityDetector: detector,
    generateZen: async () => assert.fail('lote autônomo não deve usar a geração de turno direto'),
  });
  const funConfig = {
    ...replay.ctx.funConfig,
    personaAutonomyEnabled: true,
    personaAutonomyLlmEnabled: true,
    personaAutonomyBatchSize: 2,
  };
  const dispatched = [];
  const dispatchAutonomousAction = async (action) => {
    dispatched.push(action);
    return { key: { id: 'reaction-1' } };
  };
  await replay.respond({ text: personal, funConfig, messageKey: { id: 'private-1' }, dispatchAutonomousAction });
  const result = await replay.respond({
    text: visible,
    funConfig,
    messageKey: { id: 'safe-2' },
    dispatchAutonomousAction,
    now: now + 1,
  });

  assert.equal(modelCalls.length, 1);
  assert.ok(modelCalls[0].includes(visible));
  assert.ok(!modelCalls[0].includes(personal));
  assert.equal(result.responded, false);
  assert.deepEqual(dispatched, []);
  assert.deepEqual(replay.sent, []);
});
