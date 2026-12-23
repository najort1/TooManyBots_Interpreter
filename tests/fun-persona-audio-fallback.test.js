/**
 * Contingência de voz da persona: rota remota primeiro, transcrição local
 * (whisper.cpp) como plano B e resposta texto-only determinística — sem
 * duplicar mutação, sem vazar transcrição em log/telemetria e sem mudar turnos
 * saudáveis (texto/imagem/áudio remoto bem-sucedido).
 *
 * Os testes cobrem o PAYLOAD de saída (o que vai para o provedor), não só o
 * texto final: rota primária com `input_audio`, fallback sem nenhuma mídia e
 * sem o prompt `AUDIO_INPUT_PROMPT`.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunPersonaRepository } from '../fun/db/funPersonaRepository.js';
import {
  AUDIO_FALLBACK_MESSAGES,
  AUDIO_FALLBACK_QUOTED_NO_TEXT_MARKER,
  createPersonaService,
} from '../fun/services/personaService.js';
import { createIdentityMap } from '../fun/utils/identity.js';
import {
  PERSONA_AUDIO_UNHEARD_SENTINEL,
  PERSONA_TRANSCRIBE_TIMEOUT_MAX_MS,
  PERSONA_TRANSCRIBE_TIMEOUT_MIN_MS,
  PERSONA_TRANSCRIBE_TIMEOUT_MS,
} from '../fun/constants.js';
import { normalizeFunConfig } from '../fun/config.js';
import { openaiChatComplete } from '../fun/llm/openaiClient.js';
import { setLlmMetricsRepository } from '../fun/llm/llmMetrics.js';

await initDb();

const BOT_JID = '559999999999@s.whatsapp.net';
const AUTHOR_JID = '551188888888@s.whatsapp.net';
const MODEL_PATH = 'C:/models/ggml-base.bin';
const ORIGINAL_AUDIO = Buffer.from('original-ogg-opus-bytes');
const CONVERTED_WAV = Buffer.from('converted-wav-bytes');
const TRANSCRIPT = 'bora marcar aquele churrasco de novo no fim de semana';
const AUDIO_INPUT_PROMPT = 'Recebi uma mensagem de áudio. Escute e responda ao conteúdo';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let sequence = 0;
function uniqueGroup() {
  sequence += 1;
  return `1203639900${String(sequence).padStart(8, '0')}@g.us`;
}

function audioRawMessage(scope, id = 'incoming-audio') {
  return {
    key: { id, remoteJid: scope },
    message: {
      audioMessage: {
        mimetype: 'audio/ogg; codecs=opus',
        url: 'https://invalid.example/audio',
        mediaKey: Buffer.from('media-key'),
        ptt: true,
      },
    },
  };
}

function quotedAudioRawMessage(scope) {
  return {
    key: { id: 'reply-to-audio', remoteJid: scope },
    message: {
      extendedTextMessage: {
        text: 'bot o que ele falou?',
        contextInfo: {
          stanzaId: 'quoted-audio-id',
          participant: '551177777777@s.whatsapp.net',
          quotedMessage: {
            audioMessage: {
              mimetype: 'audio/ogg; codecs=opus',
              url: 'https://invalid.example/quoted-audio',
              mediaKey: Buffer.from('quoted-key'),
              ptt: true,
            },
          },
        },
      },
    },
  };
}

function documentReplyToAudioRawMessage(scope) {
  // Caso real do adapter: documento SEM legenda respondendo a um áudio. O
  // self-media é null, então a mídia resolvida é o áudio citado e o turno não
  // tem texto real do autor (ctx.text = '').
  return {
    key: { id: 'doc-reply-to-audio', remoteJid: scope },
    message: {
      documentMessage: {
        mimetype: 'application/pdf',
        fileName: 'contrato.pdf',
        caption: '',
        url: 'https://invalid.example/doc',
        mediaKey: Buffer.from('doc-key'),
        contextInfo: {
          stanzaId: 'quoted-audio-from-doc',
          participant: '551177777777@s.whatsapp.net',
          quotedMessage: {
            audioMessage: {
              mimetype: 'audio/ogg; codecs=opus',
              url: 'https://invalid.example/quoted-audio-2',
              mediaKey: Buffer.from('quoted-key-2'),
              ptt: true,
            },
          },
        },
      },
    },
  };
}

function imageRawMessage(scope) {
  return {
    key: { id: 'incoming-image', remoteJid: scope },
    message: {
      imageMessage: { mimetype: 'image/jpeg', url: 'https://invalid.example/image', mediaKey: Buffer.from('img-key') },
    },
  };
}

function socket(messages) {
  return {
    user: { id: BOT_JID },
    sendMessage: async (_jid, payload) => {
      messages.push(payload);
      return { key: { id: `out-${messages.length}` } };
    },
  };
}

function baseConfig(extra = {}) {
  return { personaTranscribeModelPath: MODEL_PATH, ...extra };
}

function createHarness({
  zen,
  toWav,
  downloadMedia,
  transcriber,
  describe,
  personaToolExecutor,
  personaOpportunityDetector,
  transcribeDelayMs = 0,
  downloadDelayMs = 0,
  zenDelayMs = 0,
} = {}) {
  const calls = { zen: [], transcript: [], describe: [], download: [], toolExecute: [] };
  const messages = [];
  const toolExecutor = personaToolExecutor || {
    execute: async (call) => {
      calls.toolExecute.push(call.name);
      return { ok: false, text: 'tool stub' };
    },
  };
  const service = createPersonaService({
    personaRepository: createFunPersonaRepository({ getDatabase: getDb }),
    groupRepository: createFunGroupRepository({ getDatabase: getDb }),
    personaToolExecutor: toolExecutor,
    personaTtsService: { isAvailable: () => false },
    ...(personaOpportunityDetector ? { personaOpportunityDetector } : {}),
    generateZen: async (input) => {
      calls.zen.push(input);
      if (zenDelayMs) await sleep(zenDelayMs);
      return zen(input, calls.zen.length);
    },
    audioTranscoder: {
      toWav: async (buffer, options) => (toWav ? toWav(buffer, options) : Buffer.from(CONVERTED_WAV)),
    },
    downloadMedia: async (input) => {
      calls.download.push(input);
      if (downloadDelayMs) await sleep(downloadDelayMs);
      return downloadMedia
        ? downloadMedia(input)
        : { ok: true, buffer: ORIGINAL_AUDIO, mimeType: 'audio/ogg; codecs=opus' };
    },
    describeLocalTranscribe: ({ modelPath }) => {
      calls.describe.push(modelPath);
      return describe ? describe({ modelPath }) : { available: true, reason: '', modelPath };
    },
    createLocalTranscribe: ({ modelPath, timeoutMs }) => ({
      transcribe: async (buffer) => {
        calls.transcript.push({ buffer, modelPath, timeoutMs });
        if (transcribeDelayMs) await sleep(transcribeDelayMs);
        return transcriber ? transcriber(buffer) : { ok: true, text: TRANSCRIPT };
      },
    }),
  });
  return { service, calls, messages };
}

async function withLiveLlm(run) {
  const previous = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    await run();
  } finally {
    if (previous === undefined) process.env.FUN_DISABLE_LIVE_LLM = '1';
    else process.env.FUN_DISABLE_LIVE_LLM = previous;
  }
}

function runAudioTurn(harness, { funConfig = baseConfig(), rawMessage, text = '', messageType = 'ptt', scopeKey } = {}) {
  const scope = scopeKey || uniqueGroup();
  const raw = rawMessage || audioRawMessage(scope);
  return harness.service.tryRespond({
    scopeKey: scope,
    authorJid: AUTHOR_JID,
    text,
    messageType,
    rawMessage: raw,
    mentionedJids: [BOT_JID],
    funConfig,
    sock: socket(harness.messages),
    identityMap: createIdentityMap(),
    now: 1_000_000,
  });
}

function assertNoMediaInPayload(call) {
  assert.deepEqual(call.audios, [], 'fallback texto-only não pode carregar input_audio');
  assert.deepEqual(call.images, [], 'fallback texto-only não pode carregar imagem (capability routing)');
}

test('áudio saudável usa a rota remota e NÃO aciona transcrição local', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => 'Entendi o áudio, beleza.' });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.response, 'Entendi o áudio, beleza.');
    assert.equal(result.audioFallback, undefined, 'rota remota saudável não é fallback');
    assert.equal(harness.calls.zen.length, 1);
    assert.equal(harness.calls.zen[0].audios.length, 1);
    assert.match(harness.calls.zen[0].audios[0], /^data:audio\/wav;base64,/);
    assert.match(harness.calls.zen[0].prompt, new RegExp(AUDIO_INPUT_PROMPT.slice(0, 24)));
    assert.equal(harness.calls.transcript.length, 0, 'nenhum trabalho local no caminho saudável');
    assert.equal(harness.calls.describe.length, 1, 'checagem barata de arming acontece 1x no turno');
  });
});

test('falha remota: 1 ASR com os bytes ORIGINAIS e 1 chamada texto-only sem mídia', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502: upstream audio unavailable');
        return 'Churrasco no fim de semana, eu tô dentro.';
      },
    });
    const funConfig = baseConfig({ personaTimeoutMs: 20_000, personaTranscribeTimeoutMs: 12_000 });
    const result = await runAudioTurn(harness, { funConfig });

    assert.equal(result.responded, true);
    assert.equal(result.response, 'Churrasco no fim de semana, eu tô dentro.');
    assert.equal(result.audioFallback, 'text');
    assert.equal(harness.calls.zen.length, 2, 'exatamente 1 tentativa primária + 1 texto-only');
    assert.equal(harness.calls.transcript.length, 1, 'ASR exatamente 1x');
    assert.equal(harness.calls.transcript[0].buffer, ORIGINAL_AUDIO, 'ASR usa os bytes originais já baixados');
    assert.equal(harness.calls.transcript[0].modelPath, MODEL_PATH);
    assert.equal(harness.calls.transcript[0].timeoutMs, 12_000, 'orçamento de ASR vem do config');
    assert.equal(harness.calls.download.length, 1, 'nunca baixa o áudio uma segunda vez');

    const [primary, fallback] = harness.calls.zen;
    assert.equal(primary.audios.length, 1, 'primário tentou a rota remota com áudio');
    assertNoMediaInPayload(fallback);
    assert.match(fallback.prompt, /transcrição automática de um áudio/);
    assert.ok(fallback.prompt.includes(TRANSCRIPT), 'transcrição entra como fala do membro');
    assert.ok(!fallback.prompt.includes(AUDIO_INPUT_PROMPT), 'AUDIO_INPUT_PROMPT é omitido no fallback');
    assert.equal(fallback.model, primary.model, 'mesmo alias efetivo do primário');
    assert.equal(fallback.baseUrl, primary.baseUrl, 'mesmo endpoint do primário');
    assert.equal(fallback.userJid, primary.userJid, 'atribuição de autor preservada');
    assert.equal(fallback.scopeKey, primary.scopeKey, 'atribuição de escopo preservada');
    assert.equal(fallback.redactContent, true, 'fallback texto-only trafega em modo redigido');
    assert.equal(primary.redactContent, true, 'primário protege a memória privada da persona');
    assert.ok(fallback.timeoutMs <= 20_000, 'chamada de fallback é limitada pelo config');
    assert.deepEqual(harness.messages.map((m) => m.text), ['Churrasco no fim de semana, eu tô dentro.']);
  });
});

test('falha de conversão WAV: nenhuma chamada primária de áudio, ASR nos bytes originais', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async () => 'Feito, respondi sem áudio.',
      toWav: async () => { throw new Error('ffmpeg-failed'); },
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.audioFallback, 'text');
    assert.equal(harness.calls.zen.length, 1, 'sem mídia convertida não existe chamada primária de áudio');
    assertNoMediaInPayload(harness.calls.zen[0]);
    assert.match(harness.calls.zen[0].prompt, /transcrição automática de um áudio/);
    assert.equal(harness.calls.transcript.length, 1);
    assert.equal(harness.calls.transcript[0].buffer, ORIGINAL_AUDIO);
    assert.equal(harness.calls.download.length, 1);
  });
});

test('ASR indisponível: sem chamada LLM e mensagem explícita de reenvio em texto', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-timeout-15000ms');
        throw new Error('não deveria existir segunda chamada LLM');
      },
      transcriber: () => ({ ok: false, reason: 'whisper-failed' }),
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.response, AUDIO_FALLBACK_MESSAGES.asrFailed);
    assert.equal(result.audioFallback, 'asr-failed');
    assert.equal(harness.calls.zen.length, 1, 'sem transcrição não há chamada texto-only');
    assert.equal(harness.calls.transcript.length, 1);
    assert.deepEqual(harness.messages.map((m) => m.text), [AUDIO_FALLBACK_MESSAGES.asrFailed]);
  });
});

test('áudio acima do limite de duração pede nota mais curta (mensagem distinta)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async () => { throw new Error('openai-http-500'); },
      transcriber: () => ({ ok: false, reason: 'audio-too-long' }),
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.response, AUDIO_FALLBACK_MESSAGES.audioTooLong);
    assert.notEqual(result.response, AUDIO_FALLBACK_MESSAGES.asrFailed);
    assert.deepEqual(harness.messages.map((m) => m.text), [AUDIO_FALLBACK_MESSAGES.audioTooLong]);
  });
});

test('ASR ok + provedor texto falhou: aviso de provedor (não pede texto de novo)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        throw new Error('openai-timeout-20000ms');
      },
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.response, AUDIO_FALLBACK_MESSAGES.providerFailed);
    assert.equal(result.audioFallback, 'provider-failed');
    assert.equal(harness.calls.zen.length, 2, 'uma única chamada texto-only, sem retry');
    assert.equal(harness.calls.transcript.length, 1, 'transcrição não é repetida');
    assert.deepEqual(harness.messages.map((m) => m.text), [AUDIO_FALLBACK_MESSAGES.providerFailed]);
  });
});

test('200 sem áudio utilizável: sentinela é interceptada antes do dispatch e não vai ao payload', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) return JSON.stringify({ type: 'reply', text: PERSONA_AUDIO_UNHEARD_SENTINEL });
        return 'Agora sim: churrasco no fim de semana.';
      },
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.audioFallback, 'text');
    assert.equal(harness.calls.zen.length, 2, 'sentinela desvia para a contingência uma vez');
    assert.equal(harness.calls.transcript.length, 1);

    const [primary, fallback] = harness.calls.zen;
    assert.ok(primary.system.includes(PERSONA_AUDIO_UNHEARD_SENTINEL), 'diretiva pedida só no primário de áudio');
    assert.ok(!fallback.system.includes(PERSONA_AUDIO_UNHEARD_SENTINEL), 'sentinela não é transportada para o payload texto');
    assert.ok(!fallback.prompt.includes(PERSONA_AUDIO_UNHEARD_SENTINEL));
    assertNoMediaInPayload(fallback);
    assert.deepEqual(
      harness.messages.map((m) => m.text),
      ['Agora sim: churrasco no fim de semana.'],
      'conteúdo do primário não é despachado'
    );
    assert.ok(!harness.messages.some((m) => String(m.text || '').includes(PERSONA_AUDIO_UNHEARD_SENTINEL)));
  });
});

test('resposta genuína sem sentinela permanece intacta (controle positivo)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => 'Ouvi o áudio inteiro e concordo.' });
    const result = await runAudioTurn(harness);

    assert.equal(result.response, 'Ouvi o áudio inteiro e concordo.');
    assert.equal(result.audioFallback, undefined);
    assert.equal(harness.calls.zen.length, 1);
    assert.equal(harness.calls.transcript.length, 0);
  });
});

test('ação externa já tentada no primário bloqueia replay: sem ASR e sem segunda chamada', async () => {
  await withLiveLlm(async () => {
    const toolExecutions = [];
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) return JSON.stringify({ type: 'tool_call', name: 'send_voice', arguments: { text: 'rap do grupo' } });
        // Timeout no follow-up DEPOIS da ação externa: desfecho incerto.
        throw new Error('openai-timeout-15000ms');
      },
      personaToolExecutor: {
        execute: async (call) => {
          toolExecutions.push(call.name);
          return { ok: true, text: 'áudio entregue' };
        },
      },
    });
    const result = await runAudioTurn(harness);

    const interruptedWithNotice = `${AUDIO_FALLBACK_MESSAGES.interrupted}\n\n🛠️ Ferramentas: send_voice ×1`;
    assert.equal(result.responded, true);
    assert.equal(result.response, interruptedWithNotice, 'aviso neutro e resumo da chamada executada');
    assert.equal(result.audioFallback, 'interrupted');
    assert.notEqual(result.response, AUDIO_FALLBACK_MESSAGES.providerFailed);
    assert.deepEqual(toolExecutions, ['send_voice'], 'tool executada só no primário');
    assert.equal(harness.calls.transcript.length, 0, 'sem replay/retranscrição depois de dispatch incerto');
    assert.equal(harness.calls.zen.length, 2, 'primário + follow-up do tool loop; nenhuma chamada nova');
    assert.ok(
      !harness.calls.zen[1].prompt.includes(TRANSCRIPT),
      'nenhuma chamada carrega transcrição depois de ação externa'
    );
    assert.deepEqual(harness.messages.map((m) => m.text), [interruptedWithNotice]);
  });
});

test('fallback desligado por config preserva o comportamento atual (retries com áudio)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => { throw new Error('openai-http-500'); } });
    const result = await runAudioTurn(harness, {
      funConfig: baseConfig({ personaAudioFallbackEnabled: false }),
    });

    assert.equal(result.responded, true);
    assert.equal(result.usedFallback, true, 'volta às FALLBACK_LINES clássicas quando a contingência está off');
    assert.equal(harness.calls.transcript.length, 0);
    assert.equal(harness.calls.zen.length, 4, 'retries antigos continuam valendo');
    assert.ok(harness.calls.zen.every((call) => call.audios.length === 1));
  });
});

test('fallback não armado (sem caminho de modelo) não faz stat nem ASR', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => 'resposta remota.' });
    const result = await runAudioTurn(harness, { funConfig: { personaTranscribeModelPath: '' } });

    assert.equal(result.responded, true);
    assert.equal(result.audioFallback, undefined);
    assert.equal(harness.calls.describe.length, 0, 'sem caminho não há checagem de modelo');
    assert.equal(harness.calls.transcript.length, 0);
    assert.equal(harness.calls.zen[0].audios.length, 1, 'rota remota segue normal');
  });
});

test('modelo ausente no disco (describe.available=false) mantém rota remota e nenhum ASR', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async () => 'resposta remota.',
      describe: () => ({ available: false, reason: 'model-missing', modelPath: MODEL_PATH }),
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.audioFallback, undefined);
    assert.equal(harness.calls.transcript.length, 0);
  });
});

test('turno de texto saudável não toca em nada do fallback de voz', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => 'tudo certo por aqui.' });
    const result = await harness.service.tryRespond({
      scopeKey: uniqueGroup(),
      authorJid: AUTHOR_JID,
      text: 'bot, tudo bem?',
      messageType: 'text',
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_001_000,
    });

    assert.equal(result.responded, true);
    assert.equal(result.response, 'tudo certo por aqui.');
    assert.equal(result.audioFallback, undefined);
    assert.equal(harness.calls.describe.length, 0);
    assert.equal(harness.calls.transcript.length, 0);
    assert.equal(harness.calls.zen[0].redactContent, true, 'turno normal também protege a memória privada');
  });
});

test('turno de imagem mantém o caminho multimodal normal', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async () => 'imagem bonita.',
      downloadMedia: async () => ({ ok: true, buffer: Buffer.from('jpeg-bytes'), mimeType: 'image/jpeg' }),
    });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot olha essa foto',
      messageType: 'image',
      rawMessage: imageRawMessage(scope),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_002_000,
    });

    assert.equal(result.responded, true);
    assert.equal(result.audioFallback, undefined);
    assert.equal(harness.calls.zen[0].images.length, 1);
    assert.equal(harness.calls.transcript.length, 0);
  });
});

test('áudio citado num reply digitado: texto do autor + transcrição como "Em resposta a"', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'Ele falou do churrasco.';
      },
    });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot o que ele falou?',
      messageType: 'text',
      rawMessage: quotedAudioRawMessage(scope),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_003_000,
    });

    assert.equal(result.responded, true);
    assert.equal(result.audioFallback, 'text');
    const fallback = harness.calls.zen[1];
    assertNoMediaInPayload(fallback);
    assert.ok(fallback.prompt.includes('bot o que ele falou?'), 'texto digitado do autor preservado');
    assert.match(fallback.prompt, /Em resposta a:/);
    assert.ok(fallback.prompt.includes(TRANSCRIPT), 'transcrição do áudio citado entra como conteúdo respondido');
    assert.ok(
      fallback.prompt.includes('áudio citado, transcrição automática'),
      'transcrição é conteúdo ATRIBUÍDO (quem enviou o áudio), não fala do autor'
    );
    assert.ok(
      !fallback.prompt.includes(AUDIO_FALLBACK_QUOTED_NO_TEXT_MARKER),
      'com texto real do autor não entra marker de "sem texto"'
    );
    assert.ok(!fallback.prompt.includes(AUDIO_INPUT_PROMPT), 'prompt auxiliar nunca vira utterance');
    assert.equal(harness.calls.transcript[0].buffer, ORIGINAL_AUDIO);
  });
});

test('áudio citado SEM texto real: marker neutro de metadata + transcrição atribuída (sem prompt sintético)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'Entendi o áudio citado.';
      },
    });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: '',
      messageType: 'document',
      rawMessage: documentReplyToAudioRawMessage(scope),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_003_100,
    });

    assert.equal(result.audioFallback, 'text');
    const fallback = harness.calls.zen[1];
    assertNoMediaInPayload(fallback);
    // O prompt composto do turno é AUDIO_INPUT_PROMPT (ctx.text vazio): ele NÃO
    // pode virar fala do autor no fallback.
    assert.ok(
      !fallback.prompt.includes(AUDIO_INPUT_PROMPT),
      `prompt auxiliar vazou como utterance: ${fallback.prompt}`
    );
    assert.ok(!fallback.prompt.includes('Descreva e comente'));
    assert.ok(
      fallback.prompt.includes(`: ${AUDIO_FALLBACK_QUOTED_NO_TEXT_MARKER}`),
      'marker neutro (3ª pessoa) no lugar de utterance inventada'
    );
    assert.match(fallback.prompt, /Em resposta a:/);
    assert.ok(fallback.prompt.includes('áudio citado, transcrição automática'));
    assert.ok(fallback.prompt.includes(TRANSCRIPT));
    // A instrução do áudio citado não pode deslocar o pedido do autor: o marker
    // fica na fala do autor e a transcrição no bloco citado.
    assert.ok(
      fallback.prompt.indexOf(AUDIO_FALLBACK_QUOTED_NO_TEXT_MARKER) < fallback.prompt.indexOf(TRANSCRIPT)
    );
  });
});

test('transcrição longa de áudio citado preserva a cauda além de 500 chars no bloco citado', async () => {
  await withLiveLlm(async () => {
    // ASR "já limitada" na origem (4.000 chars): o limite padrão de 500 da
    // citação textual não pode cortar a cauda silenciosamente.
    const longTranscript = `${'a'.repeat(600)} IMPORTANTE_FINAL_XYZ ${'b'.repeat(200)}`;
    const harness = createHarness({
      transcriber: async () => ({ ok: true, text: longTranscript }),
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'Anotado, o importante é o final.';
      },
    });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot resume o que ele falou',
      messageType: 'text',
      rawMessage: quotedAudioRawMessage(scope),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_030_000,
    });

    assert.equal(result.audioFallback, 'text');
    const fallback = harness.calls.zen[1];
    assertNoMediaInPayload(fallback);
    assert.ok(fallback.prompt.includes('bot resume o que ele falou'), 'pedido do autor preservado');
    assert.ok(fallback.prompt.includes('áudio citado, transcrição automática'), 'atribuição preservada');
    assert.ok(
      fallback.prompt.includes('IMPORTANTE_FINAL_XYZ'),
      `cauda da transcrição além de 500 chars foi perdida: ${fallback.prompt.slice(-260)}`
    );
    const quotedBlock = fallback.prompt.match(/Em resposta a: "([\s\S]*)"$/);
    assert.ok(quotedBlock, 'bloco citado presente');
    assert.ok(quotedBlock[1].length > 700, `bloco citado truncado em ${quotedBlock[1].length} chars`);
    assert.ok(quotedBlock[1].includes('a'.repeat(600)), 'transcrição (limitada na origem) entra inteira');
    assert.ok(fallback.prompt.length > 500);
  });
});

test('citação de TEXTO normal continua limitada a 500 chars (sem ampliar escopo)', async () => {
  await withLiveLlm(async () => {
    const longQuote = `${'Q'.repeat(620)} CAUDA_TEXTO_NORMAL_XYZ`;
    const harness = createHarness({ zen: async () => 'Fechou, respondi o reply.' });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot e sobre isso?',
      messageType: 'text',
      quotedText: longQuote,
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_030_100,
    });

    assert.equal(result.responded, true);
    const prompt = harness.calls.zen[0].prompt;
    const quotedBlock = prompt.match(/Em resposta a: "([\s\S]*)"$/);
    assert.ok(quotedBlock, 'bloco citado presente');
    assert.equal(quotedBlock[1].length, 500, 'citação de texto normal permanece no teto padrão de 500');
    assert.ok(!prompt.includes('CAUDA_TEXTO_NORMAL_XYZ'), 'cauda além do teto padrão não entra');
    assert.ok(quotedBlock[1].startsWith('Q'.repeat(500)));
  });
});

test('áudio próprio com texto/legenda real preserva AMBOS (caption não é descartada)', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'Boa, anotei aqui o que você mandou.';
      },
    });
    const result = await runAudioTurn(harness, {
      text: 'legenda real do áudio',
      messageType: 'ptt',
    });

    assert.equal(result.audioFallback, 'text');
    const fallback = harness.calls.zen[1];
    assert.ok(fallback.prompt.includes('legenda real do áudio'), 'texto real do autor preservado');
    assert.ok(fallback.prompt.includes(TRANSCRIPT), 'transcrição também presente');
    assert.ok(!fallback.prompt.includes(AUDIO_INPUT_PROMPT), 'prompt auxiliar nunca vira utterance');
    assert.ok(
      fallback.prompt.indexOf('legenda real do áudio') < fallback.prompt.indexOf(TRANSCRIPT),
      'legenda (o que o autor escreveu) vem antes da transcrição'
    );
  });
});

test('self-audio com legenda + quote comum longo: quote permanece no teto 500 (sem cap de áudio citado)', async () => {
  await withLiveLlm(async () => {
    const longQuote = `${'W'.repeat(620)} CAUDA_QUOTE_COMUM_XYZ`;
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'Boa, anotei a legenda e o quote.';
      },
    });
    const scope = uniqueGroup();
    const result = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'legenda real do áudio',
      messageType: 'ptt',
      rawMessage: audioRawMessage(scope),
      quotedText: longQuote,
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_030_200,
    });

    assert.equal(result.audioFallback, 'text');
    const fallback = harness.calls.zen[1];
    assert.ok(fallback.prompt.includes('legenda real do áudio'), 'caption preservada');
    assert.ok(fallback.prompt.includes(TRANSCRIPT), 'transcrição preservada na fala do autor');
    const quotedBlock = fallback.prompt.match(/Em resposta a: "([\s\S]*)"$/);
    assert.ok(quotedBlock, 'bloco citado presente');
    assert.equal(quotedBlock[1].length, 500, 'quote comum no fallback de self-audio continua em 500');
    assert.ok(!fallback.prompt.includes('CAUDA_QUOTE_COMUM_XYZ'), 'cauda do quote comum além de 500 não entra');
  });
});

test('download de áudio falhou com fallback armado: resend determinístico, sem LLM e sem 2º download', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async () => { throw new Error('não deveria chamar LLM'); },
      downloadMedia: async () => ({ ok: false, reason: 'download-failed' }),
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.response, AUDIO_FALLBACK_MESSAGES.downloadFailed);
    assert.equal(result.audioFallback, 'download-failed');
    assert.equal(harness.calls.zen.length, 0);
    assert.equal(harness.calls.transcript.length, 0);
    assert.equal(harness.calls.download.length, 1, 'nenhum segundo download');
    assert.deepEqual(harness.messages.map((m) => m.text), [AUDIO_FALLBACK_MESSAGES.downloadFailed]);
  });
});

test('redactContent: mantém status/tokens/model e zera previews/erros; suprime log de conteúdo', async () => {
  const captured = [];
  setLlmMetricsRepository({ recordCall: (row) => captured.push(row) });
  const logLines = [];
  const logFn = (line) => logLines.push(line);
  try {
    const okFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        choices: [{ message: { content: 'resposta do modelo' } }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      }),
      text: async () => '',
    });
    const out = await openaiChatComplete({
      baseUrl: 'http://localhost:20128/v1',
      model: 'bot-zap',
      apiKey: 'test-token',
      prompt: 'TRANSCRICAO_SECRETA_XYZ',
      system: 'sys',
      fetchImpl: okFetch,
      redactContent: true,
      debug: true,
      logFn,
    });

    assert.equal(out, 'resposta do modelo');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].promptPreview, '', 'promptPreview vazio no modo redigido');
    assert.equal(captured[0].responsePreview, '', 'responsePreview vazio no modo redigido');
    assert.equal(captured[0].errorMessage, '');
    assert.equal(captured[0].status, 'success');
    assert.equal(captured[0].model, 'bot-zap');
    assert.equal(captured[0].promptTokens, 11);
    assert.equal(captured[0].completionTokens, 7);
    assert.equal(captured[0].totalTokens, 18);
    assert.ok(!logLines.join(' ').includes('TRANSCRICAO_SECRETA_XYZ'), 'log de debug não ecoa o conteúdo');

    const failFetch = async () => ({
      ok: false,
      status: 502,
      text: async () => 'upstream error echoed TRANSCRICAO_SECRETA_XYZ',
      json: async () => ({}),
    });
    await assert.rejects(() => openaiChatComplete({
      baseUrl: 'http://localhost:20128/v1',
      model: 'bot-zap',
      apiKey: 'test-token',
      prompt: 'TRANSCRICAO_SECRETA_XYZ',
      fetchImpl: failFetch,
      redactContent: true,
      debug: true,
      logFn,
    }));

    assert.equal(captured.length, 2);
    assert.equal(captured[1].promptPreview, '');
    assert.equal(captured[1].errorMessage, '', 'erro que ecoaria o prompt não é persistido');
    assert.equal(captured[1].status, 'error');
    assert.ok(!logLines.join(' ').includes('TRANSCRICAO_SECRETA_XYZ'));

    // Contraste não-vacuoso: sem redactContent o preview continua existindo.
    captured.length = 0;
    logLines.length = 0;
    await openaiChatComplete({
      baseUrl: 'http://localhost:20128/v1',
      model: 'bot-zap',
      apiKey: 'test-token',
      prompt: 'TRANSCRICAO_SECRETA_XYZ',
      fetchImpl: okFetch,
      debug: true,
      logFn,
    });
    assert.equal(captured[0].promptPreview, 'TRANSCRICAO_SECRETA_XYZ');
    assert.ok(logLines.join(' ').includes('TRANSCRICAO_SECRETA_XYZ'), 'debug normal continua registrando o prompt');
  } finally {
    setLlmMetricsRepository(null);
  }
});

// ---------------------------------------------------------------------------
// Correção task-8: autoria do texto, lock de escopo e gate de LLM no caminho
// determinístico. Regressões independentes das demais (sem depender do payload).
// ---------------------------------------------------------------------------

test('lock de escopo: early return de outro turno NÃO libera lock alheio', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'ok';
      },
      transcribeDelayMs: 120,
    });
    const scope = uniqueGroup();
    const audioCtx = (now) => ({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: '',
      messageType: 'ptt',
      rawMessage: audioRawMessage(scope, `ptt-${now}`),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now,
    });

    const turnA = harness.service.tryRespond(audioCtx(1_020_000));
    await sleep(30);
    assert.equal(harness.service._inFlightScopes.has(scope), true, 'turno A deve deter o lock');

    // Early return (in-flight) DEPOIS do claim: não pode apagar o lock de A.
    const turnB = await harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'sem gatilho nenhum',
      messageType: 'text',
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_020_001,
    });
    assert.equal(turnB.responded, false);
    assert.equal(turnB.reason, 'in-flight');
    assert.equal(harness.service._inFlightScopes.has(scope), true, 'lock de A preservado após early return de B');

    // Turno C concorrente precisa ser recusado enquanto A roda.
    const turnC = await harness.service.tryRespond(audioCtx(1_020_002));
    assert.equal(turnC.reason, 'in-flight');

    await turnA;
    assert.equal(harness.service._inFlightScopes.has(scope), false, 'A libera o próprio lock ao terminar');
  });
});

test('lock é adquirido antes dos awaits de mídia: concorrente não duplica ASR/LLM', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({
      zen: async (_input, count) => {
        if (count === 1) throw new Error('openai-http-502');
        return 'ok';
      },
      downloadDelayMs: 80,
    });
    const scope = uniqueGroup();
    const audioCtx = (now) => ({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: '',
      messageType: 'ptt',
      rawMessage: audioRawMessage(scope, `ptt-${now}`),
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now,
    });

    const first = harness.service.tryRespond(audioCtx(1_021_000));
    const second = harness.service.tryRespond(audioCtx(1_021_001));
    const [r1, r2] = await Promise.all([first, second]);
    const reasons = [r1.reason || 'responded', r2.reason || 'responded'];
    assert.ok(reasons.includes('in-flight'), `um turno deve ser recusado: ${reasons}`);
    assert.equal(harness.calls.transcript.length, 1, 'ASR só do turno que adquiriu o lock');
    assert.equal(harness.calls.zen.length, 2, 'um primário + um texto-only, sem duplicação');
  });
});

test('interleaving tryIdleFollowUp × tryRespond: nenhum apaga o lock do outro', async () => {
  await withLiveLlm(async () => {
    const harness = createHarness({ zen: async () => '{"type":"ignore"}', zenDelayMs: 120 });
    const scope = uniqueGroup();

    const idle = harness.service.tryIdleFollowUp({
      scopeKey: scope,
      candidates: [{ messageId: 'm1', text: 'oi pessoal', authorLabel: 'ana' }],
      funConfig: baseConfig(),
      now: 1_022_000,
    });
    await sleep(20);
    assert.equal(harness.service._inFlightScopes.has(scope), true, 'follow-up ocioso detém o lock');

    const turn = harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot eai',
      messageType: 'text',
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_022_001,
    });
    const turnResult = await turn;
    assert.equal(turnResult.reason, 'in-flight');
    assert.equal(
      harness.service._inFlightScopes.has(scope),
      true,
      'tryRespond que saiu cedo não pode apagar o lock do follow-up'
    );

    await idle;
    assert.equal(harness.service._inFlightScopes.has(scope), false, 'follow-up libera o próprio lock');
  });
});

test('avaliação autônoma adiada: turno que esperou no detector NÃO rouba o lock de um mention real', async () => {
  await withLiveLlm(async () => {
    let releaseEvaluation;
    const evaluation = new Promise((resolve) => {
      releaseEvaluation = resolve;
    });
    const harness = createHarness({
      zen: async () => 'Salve, tranquilo por aqui.',
      zenDelayMs: 120,
      personaOpportunityDetector: {
        evaluate: async () => evaluation,
      },
    });
    const scope = uniqueGroup();

    // Turno A: sem gatilho → entra na avaliação autônoma (detector aguarda LLM).
    const autonomousTurn = harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'comentário qualquer sem chamar o bot',
      messageType: 'text',
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_023_000,
    });
    await sleep(20);

    // Turno B: mention real — adquire o lock e mantém até terminar.
    const mentionTurn = harness.service.tryRespond({
      scopeKey: scope,
      authorJid: AUTHOR_JID,
      text: 'bot eai',
      messageType: 'text',
      mentionedJids: [BOT_JID],
      funConfig: baseConfig(),
      sock: socket(harness.messages),
      identityMap: createIdentityMap(),
      now: 1_023_001,
    });
    await sleep(20);
    assert.equal(harness.service._inFlightScopes.has(scope), true, 'mention real detém o lock');

    // Libera a avaliação autônoma A: ela decide agir, mas a rechecagem síncrona
    // antes do claim precisa recusá-la (o lock pertence a B).
    releaseEvaluation({ eligible: true, action: { type: 'text', text: 'ação autônoma indevida' } });
    const autonomousResult = await autonomousTurn;
    assert.equal(autonomousResult.responded, false);
    assert.equal(autonomousResult.reason, 'in-flight');
    assert.equal(
      harness.service._inFlightScopes.has(scope),
      true,
      'turno autônomo recusado não pode apagar o lock do mention'
    );

    const mentionResult = await mentionTurn;
    assert.equal(mentionResult.responded, true);
    assert.equal(harness.calls.zen.length, 1, 'só o turno dono do lock chamou LLM');
    assert.deepEqual(
      harness.messages.map((m) => m.text),
      ['Salve, tranquilo por aqui.'],
      'nenhuma ação autônoma duplicada foi despachada'
    );
    assert.equal(harness.service._inFlightScopes.has(scope), false, 'mention libera o próprio lock');
  });
});

test('gate de LLM: modo econômico preserva comportamento antigo sem LLM/ASR novo', async () => {
  const previous = process.env.FUN_DISABLE_LIVE_LLM;
  process.env.FUN_DISABLE_LIVE_LLM = '1';
  try {
    const harness = createHarness({
      zen: async () => {
        throw new Error('LLM não deveria ser chamada em modo econômico');
      },
      downloadMedia: async () => ({ ok: false, reason: 'download-failed' }),
    });
    const result = await runAudioTurn(harness);

    assert.equal(result.responded, true);
    assert.equal(result.usedFallback, true, 'comportamento antigo (FALLBACK_LINES) preservado');
    assert.equal(result.audioFallback, undefined, 'nada de fallback novo em modo econômico');
    assert.notEqual(result.response, AUDIO_FALLBACK_MESSAGES.downloadFailed);
    assert.equal(harness.calls.zen.length, 0, 'nenhuma chamada LLM');
    assert.equal(harness.calls.transcript.length, 0, 'nenhum ASR');
  } finally {
    if (previous === undefined) delete process.env.FUN_DISABLE_LIVE_LLM;
    else process.env.FUN_DISABLE_LIVE_LLM = previous;
  }
});

test('gate de LLM: master switch zenEnabled=false preserva comportamento antigo sem LLM/ASR novo', async () => {
  await withLiveLlm(async () => {
    let zenCalls = 0;
    const harness = createHarness({
      zen: async () => {
        zenCalls += 1;
        throw new Error('LLM desligada por master switch');
      },
      downloadMedia: async () => ({ ok: false, reason: 'download-failed' }),
    });
    const result = await runAudioTurn(harness, { funConfig: baseConfig({ zenEnabled: false }) });

    assert.equal(result.responded, true);
    assert.equal(result.usedFallback, true, 'comportamento antigo preservado');
    assert.equal(result.audioFallback, undefined);
    assert.notEqual(result.response, AUDIO_FALLBACK_MESSAGES.downloadFailed);
    assert.equal(zenCalls, 0, 'nenhuma chamada LLM');
    assert.equal(harness.calls.transcript.length, 0, 'nenhum ASR');
  });
});

test('config: orçamento de ASR default 90s, 90s explícito preservado e clamps de sanidade', () => {
  assert.equal(PERSONA_TRANSCRIBE_TIMEOUT_MS, 90_000, 'default do wall budget');
  assert.equal(PERSONA_TRANSCRIBE_TIMEOUT_MIN_MS, 5_000);
  assert.equal(PERSONA_TRANSCRIBE_TIMEOUT_MAX_MS, 180_000);

  const defaults = normalizeFunConfig({});
  assert.equal(defaults.personaTranscribeTimeoutMs, 90_000);
  assert.equal(normalizeFunConfig({ personaTranscribeTimeoutMs: 90_000 }).personaTranscribeTimeoutMs, 90_000);
  assert.equal(normalizeFunConfig({ personaTranscribeTimeoutMs: 120_000 }).personaTranscribeTimeoutMs, 120_000);
  assert.equal(
    normalizeFunConfig({ personaTranscribeTimeoutMs: 999_999 }).personaTranscribeTimeoutMs,
    PERSONA_TRANSCRIBE_TIMEOUT_MAX_MS,
    'acima do teto clampa no máximo'
  );
  assert.equal(
    normalizeFunConfig({ personaTranscribeTimeoutMs: 1 }).personaTranscribeTimeoutMs,
    PERSONA_TRANSCRIBE_TIMEOUT_MIN_MS,
    'abaixo do piso clampa no mínimo'
  );
  assert.equal(normalizeFunConfig({ personaAudioFallbackEnabled: false }).personaAudioFallbackEnabled, false);
});
