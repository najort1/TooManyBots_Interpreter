import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { GoogleGenAI } from '@google/genai';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { GEMINI_TTS_MODELS } from '../fun/constants.js';
import {
  createGeminiTtsService,
  normalizeSpeechConfig,
  formatMultiSpeakerPrompt,
  GEMINI_TTS_VOICES,
} from '../fun/services/geminiTtsService.js';
import {
  buildNewsAudioTranscript,
  synthesizeNewsAudio,
  sendNewsAudioWithRetry,
  enforceAudioScriptCap,
} from '../fun/services/news/newsAudio.js';
import { createFunNewsRepository } from '../fun/db/funNewsRepository.js';
import { createFunJournalMessageRepository } from '../fun/db/funJournalMessageRepository.js';
import { createFunSnapshotRepository } from '../fun/db/funSnapshotRepository.js';
import { createNewsService } from '../fun/services/newsService.js';
import { pickCommentatorArchetype } from '../fun/services/news/newsCommentatorService.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

test('geminiTtsService: normalizeSpeechConfig suporta single-speaker e multi-speaker flexível', () => {
  // 1. Single voice default e customizado
  const defaultConf = normalizeSpeechConfig();
  assert.equal(defaultConf.isMultiSpeaker, false);
  assert.equal(defaultConf.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');

  const singleConf = normalizeSpeechConfig({ voiceName: 'Zephyr' });
  assert.equal(singleConf.isMultiSpeaker, false);
  assert.equal(singleConf.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Zephyr');

  // 2. Multi-speaker com array de strings
  const multiArrayStr = normalizeSpeechConfig({ voices: ['Puck', 'Zephyr'] });
  assert.equal(multiArrayStr.isMultiSpeaker, true);
  const speakers1 = multiArrayStr.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs;
  assert.equal(speakers1.length, 2);
  assert.equal(speakers1[0].speaker, 'Speaker 1');
  assert.equal(speakers1[0].voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal(speakers1[1].speaker, 'Speaker 2');
  assert.equal(speakers1[1].voiceConfig.prebuiltVoiceConfig.voiceName, 'Zephyr');

  // 3. Multi-speaker com array de objetos
  const multiArrayObj = normalizeSpeechConfig({
    voices: [
      { speaker: 'Speaker 1', voiceName: 'Fenrir' },
      { speaker: 'Speaker 2', voiceName: 'Aoede' },
    ],
  });
  assert.equal(multiArrayObj.isMultiSpeaker, true);
  const speakers2 = multiArrayObj.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs;
  assert.equal(speakers2[0].speaker, 'Speaker 1');
  assert.equal(speakers2[0].voiceConfig.prebuiltVoiceConfig.voiceName, 'Fenrir');
  assert.equal(speakers2[1].speaker, 'Speaker 2');
  assert.equal(speakers2[1].voiceConfig.prebuiltVoiceConfig.voiceName, 'Aoede');

  // 4. Multi-speaker com mapa de objetos
  const multiMap = normalizeSpeechConfig({
    speakers: {
      'Speaker 1': 'Charon',
      'Speaker 2': 'Kore',
    },
  });
  assert.equal(multiMap.isMultiSpeaker, true);
  const speakers3 = multiMap.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs;
  assert.equal(speakers3.length, 2);
  assert.equal(speakers3[0].voiceConfig.prebuiltVoiceConfig.voiceName, 'Charon');
  assert.equal(speakers3[1].voiceConfig.prebuiltVoiceConfig.voiceName, 'Kore');

  // 5. Array de 1 voz sem forceMultiSpeaker vira single voice
  const singleFromArray = normalizeSpeechConfig({ voices: ['Aoede'] });
  assert.equal(singleFromArray.isMultiSpeaker, false);
  assert.equal(singleFromArray.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, 'Aoede');
});

test('geminiTtsService: formatMultiSpeakerPrompt gera cabeçalhos de áudio, notas do diretor e transcrição', () => {
  const prompt = formatMultiSpeakerPrompt({
    audioProfile: {
      'Speaker 1': 'Main news anchor',
      'Speaker 2': 'Resident comedian',
    },
    directorNote: {
      'Speaker 1': 'Style: Sarcastic. Pace: Fast.',
      'Speaker 2': 'Style: Outraged.',
    },
    scene: 'Late-night radio station at 23:59',
    sampleContext: 'Brazilian Portuguese satirical news podcast',
    transcript: [
      { speaker: 'Speaker 1', tone: 'enthusiastic', text: 'Boa noite grupo!' },
      { speaker: 'Speaker 2', tone: 'angry', text: 'Que palhaçada foi essa hoje?' },
    ],
  });

  assert.match(prompt, /# Audio Profile/);
  assert.match(prompt, /For Speaker 1: Main news anchor/);
  assert.match(prompt, /For Speaker 2: Resident comedian/);
  assert.match(prompt, /# Director's note/);
  assert.match(prompt, /## Scene:/);
  assert.match(prompt, /## Transcript:/);
  assert.match(prompt, /Speaker 1: \[enthusiastic\] Boa noite grupo!/);
  assert.match(prompt, /Speaker 2: \[angry\] Que palhaçada foi essa hoje\?/);
});

test('geminiTtsService: synthesize envia payload multi-speaker e concatena múltiplos parts de áudio', async () => {
  let capturedRequest = null;
  const mockPart1 = Buffer.from('pcm-chunk-1').toString('base64');
  const mockPart2 = Buffer.from('pcm-chunk-2').toString('base64');

  const ttsService = createGeminiTtsService({
    apiKey: 'test-api-key',
    generateClient: () => ({
      models: {
        generateContent: async (request) => {
          capturedRequest = request;
          return {
            candidates: [
              {
                content: {
                  parts: [
                    { inlineData: { data: mockPart1, mimeType: 'audio/L16;rate=24000' } },
                    { inlineData: { data: mockPart2, mimeType: 'audio/L16;rate=24000' } },
                  ],
                },
              },
            ],
          };
        },
      },
    }),
    audioTranscoder: {
      toOggOpus: async (wavBuffer) => {
        // Confirma que o buffer recebido contém os dois chunks concatenados
        assert.ok(wavBuffer.includes(Buffer.from('pcm-chunk-1')));
        assert.ok(wavBuffer.includes(Buffer.from('pcm-chunk-2')));
        return Buffer.from('mock-ogg-opus-multi-speaker');
      },
    },
  });

  assert.equal(ttsService.isAvailable(), true);

  const result = await ttsService.synthesize('Speaker 1: Olá\nSpeaker 2: Opa', {
    voices: [
      { speaker: 'Speaker 1', voiceName: GEMINI_TTS_VOICES.PUCK },
      { speaker: 'Speaker 2', voiceName: GEMINI_TTS_VOICES.ZEPHYR },
    ],
  });

  assert.equal(result.ok, true);
  assert.equal(result.isMultiSpeaker, true);
  assert.equal(result.mimeType, 'audio/ogg; codecs=opus');
  assert.equal(result.buffer.toString(), 'mock-ogg-opus-multi-speaker');

  // Valida que o config enviado ao SDK continha multiSpeakerVoiceConfig
  assert.ok(capturedRequest.config.speechConfig.multiSpeakerVoiceConfig);
  const cfgs = capturedRequest.config.speechConfig.multiSpeakerVoiceConfig.speakerVoiceConfigs;
  assert.equal(cfgs.length, 2);
  assert.equal(cfgs[0].voiceConfig.prebuiltVoiceConfig.voiceName, 'Puck');
  assert.equal(cfgs[1].voiceConfig.prebuiltVoiceConfig.voiceName, 'Zephyr');
});

test('newsAudio: buildNewsAudioTranscript monta roteiro dramático sem formatação bruta de WhatsApp', () => {
  const commentator = {
    name: 'Cachorro Chupetinha',
    title: 'fiscal de vergonha alheia',
    style: 'sarcástico, canino e debochado',
    voiceName: 'Zephyr',
    voiceTone: 'Vocal Smile, high pitched, cynical and sarcastic bark tone',
    catchphrase: 'Au au au, essa vergonha eu não passo nem de coleira!',
  };

  const edition = {
    capa: '*O Grande Escândalo do Pix Falso*',
    intro: 'Eduardo e Lucas passaram a tarde inteira _discutindo_ uma cobrança indevida.',
    comentarista: 'Eu achei tudo um absurdo sem tamanho!',
    detalhes: '• Nos bastidores da redação, a confusão só aumentou com cada print.',
    citacoes: 'Eduardo: “@123 quem vai pagar essa conta?”',
    foreshadow: '_Amanhã o Serasa bate na porta do grupo._',
  };

  const transcriptData = buildNewsAudioTranscript({
    edition,
    commentator,
    conversation: { quiet: false },
    catchphraseEligible: true,
  });

  assert.ok(transcriptData);
  assert.equal(transcriptData.speakers.length, 2);
  assert.equal(transcriptData.speakers[0].speaker, 'Speaker 1');
  assert.equal(transcriptData.speakers[0].voiceName, 'Puck');
  assert.equal(transcriptData.speakers[1].speaker, 'Speaker 2');
  assert.equal(transcriptData.speakers[1].voiceName, 'Zephyr');

  // Garante que a transcrição não possui asteriscos nem underlines
  assert.doesNotMatch(transcriptData.prompt, /\*O Grande/);
  assert.doesNotMatch(transcriptData.prompt, /_discutindo_/);
  assert.match(transcriptData.prompt, /O Grande Escândalo do Pix Falso/);
  // R4: o bordão é EVENTUAL e nunca ganha turno automático — só é falado se o
  // parecer (texto publicado) já o contiver.
  assert.doesNotMatch(transcriptData.prompt, /Au au au, essa vergonha eu não passo nem de coleira!/);
  assert.match(transcriptData.prompt, /Cachorro Chupetinha/);
});

test('newsAudio: buildNewsAudioTranscript lida com edição calma (Plantão do Silêncio)', () => {
  const commentator = {
    name: 'Craque Neto do Zap',
    catchphrase: 'É uma barbaridade!',
    voiceName: 'Fenrir',
  };

  const transcriptData = buildNewsAudioTranscript({
    edition: {},
    commentator,
    conversation: { quiet: true },
    catchphraseEligible: true,
  });

  assert.match(transcriptData.prompt, /Plantão do Silêncio/);
  assert.match(transcriptData.prompt, /Até eu cochilei na redação hoje!/);
  assert.match(transcriptData.prompt, /É uma barbaridade!/);
});

test('newsService: tryPublish sintetiza e retorna áudio multi-voz com a edição do jornal', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 8, 23, 59, 30);

  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'msg-1',
    authorJid: 'marcos@s.whatsapp.net',
    text: 'A aposta de hoje vai dar bom demais.',
    now: now - 8_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'msg-2',
    authorJid: 'felipe@s.whatsapp.net',
    text: 'Vai perder até a cueca de novo.',
    now: now - 6_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'msg-3',
    authorJid: 'marcos@s.whatsapp.net',
    text: 'Confia na call que o green vem.',
    now: now - 4_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'msg-4',
    authorJid: 'felipe@s.whatsapp.net',
    text: 'Não dou dez minutos pro loss chegar.',
    now: now - 2_000,
  });

  let ttsCalled = false;
  let receivedPrompt = '';
  let receivedVoices = null;

  const mockTtsService = {
    isAvailable: () => true,
    synthesize: async (textOrOptions, options = {}) => {
      ttsCalled = true;
      receivedPrompt = typeof textOrOptions === 'string' ? textOrOptions : textOrOptions.text;
      receivedVoices = options.voices || textOrOptions.voices;
      return {
        ok: true,
        buffer: Buffer.from('synthetic-newspaper-audio-ogg'),
        mimeType: 'audio/ogg; codecs=opus',
      };
    },
  };

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    ttsService: mockTtsService,
    getContactDisplayName: (jid) => ({ 'marcos@s.whatsapp.net': 'Marcos', 'felipe@s.whatsapp.net': 'Felipe' })[jid],
    flavorService: {
      async line() {
        return [
          'CAPA: A Ilusão do Green Noturno',
          'INTRO: Marcos tentou convencer o grupo de que sua aposta era infalível.',
          'COMENTARISTA: Eu já vi esse filme e o final é sempre no vermelho!',
          'DETALHES: Felipe previu o desastre iminente enquanto Marcos insistia na sorte.',
          'FORESHADOW: Amanhã saberemos quem ficou sem saldo na carteira.',
        ].join('\n');
      },
      lastProvider: () => 'zen',
    },
  });

  const published = await newsService.tryPublish(
    scope,
    {
      groupNewsEnabled: true,
      groupNewsAudioEnabled: true,
      worldTimezone: 'UTC',
      groupNewsHour: 23,
      groupNewsMinute: 59,
    },
    now
  );

  assert.equal(published.ok, true);
  assert.equal(ttsCalled, true, 'Deveria ter executado a síntese de áudio');
  assert.ok(published.audioBuffer, 'Deveria conter o buffer do áudio');
  assert.equal(published.audioBuffer.toString(), 'synthetic-newspaper-audio-ogg');
  assert.equal(published.audioMimeType, 'audio/ogg; codecs=opus');
  assert.match(receivedPrompt, /A Ilusão do Green Noturno/);
  assert.ok(Array.isArray(receivedVoices) && receivedVoices.length === 2);
  assert.equal(receivedVoices[0].speaker, 'Speaker 1');
  assert.equal(receivedVoices[1].speaker, 'Speaker 2');
});

test('sendNewsAudioWithRetry: recupera com sucesso na 3ª tentativa após 2 falhas de rede', async () => {
  let callCount = 0;
  const mockSock = {
    sendMessage: async (jid, payload) => {
      callCount += 1;
      if (callCount < 3) {
        throw new Error(`Socket timeout temporário na tentativa ${callCount}`);
      }
      return { status: 'sent', jid, payload };
    },
  };

  const delaysLogged = [];
  const fakeSleep = async (ms) => {
    delaysLogged.push(ms);
  };

  const result = await sendNewsAudioWithRetry(
    mockSock,
    '120363test@g.us',
    { audioBuffer: Buffer.from('audio-bytes'), audioMimeType: 'audio/ogg; codecs=opus' },
    { maxAttempts: 3, delays: [10, 20], sleepFn: fakeSleep, logger: { warn: () => {} } }
  );

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 3);
  assert.equal(callCount, 3);
  assert.deepEqual(delaysLogged, [10, 20]);
});

test('sendNewsAudioWithRetry: desiste e retorna falha controlada após esgotar 3 tentativas', async () => {
  let callCount = 0;
  const mockSock = {
    sendMessage: async () => {
      callCount += 1;
      throw new Error('Falha permanente de conexão');
    },
  };

  const result = await sendNewsAudioWithRetry(
    mockSock,
    '120363test@g.us',
    { audioBuffer: Buffer.from('audio-bytes'), audioMimeType: 'audio/ogg; codecs=opus' },
    { maxAttempts: 3, delays: [0, 0], sleepFn: async () => {}, logger: { warn: () => {} } }
  );

  assert.equal(result.ok, false);
  assert.equal(callCount, 3);
  assert.match(result.reason, /Falha permanente de conexão/);
});

test('synthesizeNewsAudio: 429 e indisponibilidade avançam para outros modelos sem repetir chamadas', async () => {
  const calls = [];
  const service = createGeminiTtsService({
    apiKey: 'test-api-key',
    audioTranscoder: null,
    generateClient: () => ({ models: { generateContent: async (request) => {
      calls.push(request);
      if (calls.length <= 2) {
        throw Object.assign(new Error('provider error'), { status: calls.length === 1 ? 429 : 404 });
      }
      return { candidates: [{ content: { parts: [
        { inlineData: { data: 'AAA=', mimeType: 'audio/L16;rate=24000' } },
      ] } }] };
    } } }),
  });
  const result = await synthesizeNewsAudio({
    edition: { capa: 'Teste', intro: 'Intro' },
    commentator: { name: 'Doutor Fuxico', voiceName: 'Kore' },
    ttsService: service,
    funConfig: { groupNewsAudioModel: 'gemini-3.8-flash' },
  });

  assert.equal(result.ok, true);
  assert.equal(result.attempts, 3);
  assert.equal(result.model, 'gemini-3.1-flash-tts-preview');
  assert.deepEqual(calls.map(({ model }) => model), GEMINI_TTS_MODELS.slice(0, 3));
  for (const call of calls.slice(0, 2)) {
    assert.deepEqual(call.contents[0].parts.map((part) => [part.speechMetadata.speaker, part.text]),
      result.transcriptData.turns.map(({ speaker, text }) => [speaker, text]));
    assert.match(call.contents[0].parts[1].speechMetadata.style, /relaxado e irônico/);
    assert.equal(call.config.httpOptions.retryOptions.attempts, 1);
  }
  assert.deepEqual(calls[2].contents[0].parts, [{ text: result.transcriptData.prompt }]);
});

test('synthesizeNewsAudio: SDK transmite os speakers no v1beta e não repete HTTP 429', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ path: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.includes('/gemini-3.8-flash-tts:')) {
      res.statusCode = 429;
      res.end(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'Test quota' } }));
      return;
    }
    res.end(JSON.stringify({ candidates: [{ content: { parts: [
      { inlineData: { data: 'AAA=', mimeType: 'audio/L16;rate=24000' } },
    ] } }] }));
  });
  t.after(() => { server.close(); server.closeAllConnections(); });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const result = await synthesizeNewsAudio({
    edition: { capa: 'Teste do SDK' },
    commentator: { name: 'Teste', voiceName: 'Zephyr' },
    ttsService: createGeminiTtsService({
      apiKey: 'test-api-key',
      audioTranscoder: null,
      generateClient: (apiKey) => new GoogleGenAI({ apiKey, httpOptions: { baseUrl } }),
    }),
    funConfig: { groupNewsAudioTimeoutMs: 4_000 },
  });

  assert.equal(result.ok, true);
  assert.equal(result.model, 'gemini-3.8-flash-lite-tts');
  assert.deepEqual(requests.map(({ path }) => path), GEMINI_TTS_MODELS.slice(0, 2)
    .map((model) => `/v1beta/models/${model}:generateContent`));
  for (const { body } of requests) {
    assert.deepEqual(body.generationConfig.responseModalities, ['AUDIO']);
    assert.deepEqual(body.contents[0].parts.map((part) => part.speechMetadata?.speaker),
      result.transcriptData.turns.map(({ speaker }) => speaker));
  }
});

test('synthesizeNewsAudio: modelo TTS explícito vem primeiro e cada modelo só é tentado uma vez', async () => {
  const calls = [];
  const preferred = 'gemini-2.5-pro-preview-tts';
  const result = await synthesizeNewsAudio({
    ttsService: {
      isAvailable: () => true,
      synthesize: async (_prompt, { model, maxRetries }) => {
        calls.push(model);
        assert.equal(maxRetries, 0);
        return { ok: false, reason: 'rate-limit-exceeded' };
      },
    },
    funConfig: { groupNewsAudioModel: `models/${preferred}` },
  });
  assert.deepEqual(calls, [preferred, ...GEMINI_TTS_MODELS.filter((model) => model !== preferred)]);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'rate-limit-exceeded');
  assert.equal(result.attempts, GEMINI_TTS_MODELS.length);
});

test('synthesizeNewsAudio: erro permanente não dispara chamadas para outros modelos', async () => {
  let calls = 0;
  const result = await synthesizeNewsAudio({
    ttsService: {
      isAvailable: () => true,
      synthesize: async () => {
        calls += 1;
        throw Object.assign(new Error('invalid request'), { status: 400 });
      },
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'generation-error');
});

test('buildNewsAudioTranscript: âncora introduz nominalmente o comentarista com gancho fluido', () => {
  const commentator = {
    name: 'Doutor Fuxico',
    title: 'psicanalista de boteco',
    voiceName: 'Kore',
    catchphrase: 'O quadro clínico é grave.',
  };

  const transcriptData = buildNewsAudioTranscript({
    edition: {
      capa: 'Plantão do Deboche',
      intro: 'O grupo passou a tarde rindo de memes.',
      comentarista: 'Isso é pura falta de lote pra capinar.',
    },
    commentator,
    conversation: { mood: 'zoeiro' },
  });

  const anchorTurn = transcriptData.turns.find((t) => t.speaker === 'Speaker 1');
  const commentatorTurn = transcriptData.turns.find((t) => t.speaker === 'Speaker 2');

  assert.ok(anchorTurn);
  assert.ok(commentatorTurn);
  // O âncora deve convocar nominalmente o comentarista
  assert.match(anchorTurn.text, /Doutor Fuxico/);
  assert.match(anchorTurn.text, /chamo nosso comentarista residente, Doutor Fuxico/);
  // O comentarista deve responder com actingTone zoeiro
  assert.equal(commentatorTurn.tone, 'debochado e gargalhando');
  assert.match(commentatorTurn.text, /Olha, ouvindo tudo isso eu só digo uma coisa/);
});

test('newsAudio: parecer com bordão não ganha outro turno automático no áudio', () => {
  const commentator = {
    name: 'Doutor Fuxico',
    title: 'psicanalista de boteco',
    voiceName: 'Kore',
    catchphrase: 'O quadro clínico é grave.',
  };

  const withCatch = buildNewsAudioTranscript({
    edition: {
      capa: 'Plantão',
      intro: 'O grupo passou a tarde rindo.',
      comentarista: 'Isso é pura falta de lote pra capinar. O quadro clínico é grave.',
      detalhes: 'Bastidores do dia.',
      foreshadow: 'Fim.',
    },
    commentator,
    conversation: { mood: 'zoeiro' },
    catchphraseEligible: true,
  });
  const occurrences = withCatch.turns.filter((turn) => /O quadro clínico é grave/.test(turn.text)).length;
  assert.equal(occurrences, 1, 'bordão já dito no parecer não deve repetir em turno extra');

  const withoutCatch = buildNewsAudioTranscript({
    edition: {
      capa: 'Plantão',
      intro: 'O grupo passou a tarde rindo.',
      comentarista: 'Isso é pura falta de lote pra capinar.',
      detalhes: 'Bastidores do dia.',
      foreshadow: 'Fim.',
    },
    commentator,
    conversation: { mood: 'zoeiro' },
  });
  assert.ok(
    !withoutCatch.turns.some((turn) => /O quadro clínico é grave/.test(turn.text)),
    'dia não elegível não deve introduzir bordão no áudio'
  );
});

test('newsAudio: bordão que abre o parecer com dois-pontos chega inteiro ao TTS (prosa não é rótulo)', async () => {
  const { parseConversationEdition } = await import('../fun/services/news/newsLlm.js');
  const archetype = pickCommentatorArchetype(() => 0.99);
  assert.equal(archetype.name, 'Doutor Fuxico');
  assert.match(archetype.catchphrase, /^O quadro clínico é grave: /);

  // Formato real: o COMENTARISTA do LLM abre com o bordão (que já tem dois-pontos)
  // e segue com o resto da frase.
  const raw = [
    'CAPA: Plantão do divã',
    'INTRO: O grupo passou o dia diagnosticando os outros.',
    `COMENTARISTA: ${archetype.catchphrase} E o grupo segue sem lote.`,
    'DETALHES: Bastidores do dia.',
    'FECHO: Fim do expediente.',
  ].join('\n');
  const parsed = parseConversationEdition(raw, { messages: [{ name: 'Ana' }], editorialQuotes: [] });
  assert.ok(parsed);
  assert.ok(parsed.comentarista.startsWith(archetype.catchphrase));

  const edition = {
    capa: parsed.capa,
    intro: parsed.intro,
    comentarista: parsed.comentarista,
    detalhes: parsed.detalhes,
    foreshadow: parsed.foreshadow,
  };

  const transcriptData = buildNewsAudioTranscript({
    edition,
    commentator: { ...archetype },
    conversation: { mood: 'zoeiro' },
    catchphraseEligible: true,
  });

  const commentatorTurn = transcriptData.turns.find((turn) => turn.speaker === 'Speaker 2');
  assert.ok(commentatorTurn, 'comentarista precisa ter turno próprio');
  assert.equal(
    commentatorTurn.text.split(archetype.catchphrase).length - 1,
    1,
    'bordão inteiro (com dois-pontos) aparece uma única vez'
  );
  assert.match(commentatorTurn.text, /E o grupo segue sem lote/);
  // Identidade dos speakers preservada.
  assert.equal(transcriptData.speakers.length, 2);
  assert.equal(transcriptData.speakers[0].speaker, 'Speaker 1');
  assert.equal(transcriptData.speakers[1].speaker, 'Speaker 2');

  // Limite continua valendo quando há teto.
  const capped = buildNewsAudioTranscript({
    edition,
    commentator: { ...archetype },
    conversation: { mood: 'zoeiro' },
    catchphraseEligible: true,
    funConfig: { groupNewsAudioMaxChars: 680 },
  });
  const total = capped.turns.reduce((acc, turn) => acc + (turn?.text?.length || 0), 0);
  assert.ok(total <= 680, `áudio com teto deve respeitar 680 chars (teve ${total})`);
});

test('newsService: áudio do fallback não repete seções nem reintroduz quadro de citações ausente', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 8, 23, 59, 30);

  // Mensagens triviais → pool editorial vazio → texto sai SEM quadro de citações.
  const trivial = ['kkkkkkkkkkkkkkk', 'sim', 'ok então', 'boa noite pessoal'];
  trivial.forEach((text, index) => {
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: `t-${index}`,
      authorJid: index % 2 === 0 ? 'ana@s.whatsapp.net' : 'bia@s.whatsapp.net',
      text,
      now: now - (10 - index) * 1000,
    });
  });

  let receivedPrompt = '';
  const mockTtsService = {
    isAvailable: () => true,
    synthesize: async (textOrOptions) => {
      receivedPrompt = typeof textOrOptions === 'string' ? textOrOptions : textOrOptions.text;
      return { ok: true, buffer: Buffer.from('fallback-audio'), mimeType: 'audio/ogg; codecs=opus' };
    },
  };

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    ttsService: mockTtsService,
    getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    flavorService: null,
  });

  const edition = await newsService.composeEdition(
    scope,
    { groupNewsEnabled: true, groupNewsAudioEnabled: true, worldTimezone: 'UTC' },
    now
  );

  assert.ok(edition.audioBuffer, 'áudio do fallback deve continuar funcional');
  assert.doesNotMatch(edition.text, /FRASES PARA O ARQUIVO/);
  // Áudio usa os blocos estruturados: nada de quadro que o texto não exibiu.
  assert.doesNotMatch(receivedPrompt, /FRASES PARA O ARQUIVO/);
  assert.doesNotMatch(receivedPrompt, /E pra registrar no arquivo da redação/);
  // E nada de despejar a edição inteira (com cabeçalho) como INTRO.
  assert.doesNotMatch(receivedPrompt, /THE GROUP TIMES/);
  // Parecer aparece uma única vez (sem duplicar seções).
  const occurrences = receivedPrompt.split('Minha avaliação sincera').length - 1;
  assert.equal(occurrences, 1);
});

test('newsAudio: bordão repetido duas vezes no parecer é falado uma única vez, resto intacto', () => {
  const commentator = {
    name: 'Zé do Zap',
    title: 'comentarista de plantão',
    catchphrase: 'Essa eu não engulo!',
    voiceName: 'Fenrir',
  };
  const edition = {
    capa: 'Manchete do dia',
    intro: 'Intro curta da edição.',
    comentarista:
      'Primeira parte do parecer. Essa eu não engulo! Segunda parte do parecer. Essa eu não engulo!',
    detalhes: 'Detalhes do dia com contexto.',
    foreshadow: 'Fecho do dia.',
  };

  const transcript = buildNewsAudioTranscript({
    edition,
    commentator,
    conversation: { mood: 'conversado' },
    catchphraseEligible: true,
  });
  const spoken = transcript.turns.map((turn) => turn.text).join(' ');
  assert.equal((spoken.split('Essa eu não engulo!').length - 1), 1, 'só uma ocorrência literal');
  assert.match(spoken, /Primeira parte do parecer/);
  assert.match(spoken, /Segunda parte do parecer/);
});

test('newsAudio: sob teto, o bloco de citações sai inteiro antes de a narrativa ser truncada', () => {
  const edition = {
    capa: 'Manchete',
    intro: 'Intro curta.',
    comentarista: 'Parecer curto.',
    detalhes: 'Detalhes do dia com contexto.',
    citacoes: 'Ana: “Primeira frase da citação. Segunda frase da citação.”',
    foreshadow: 'Fecho do dia.',
  };

  const capped = buildNewsAudioTranscript({
    edition,
    conversation: { mood: 'conversado' },
    funConfig: { groupNewsAudioMaxChars: 260 },
  });
  assert.doesNotMatch(capped.prompt, /Primeira frase da citação/, 'citação nunca entra picada');
  assert.doesNotMatch(capped.prompt, /Segunda frase da citação/);
  assert.doesNotMatch(capped.prompt, /arquivo da redação/);
  assert.match(capped.prompt, /Parecer curto/);

  // Sem teto, todas as citações inteiras são narradas (fallback preservado).
  const noCap = buildNewsAudioTranscript({ edition, conversation: { mood: 'conversado' } });
  assert.match(noCap.prompt, /Primeira frase da citação\. Segunda frase da citação\./);
});

test('newsService: citação removida pelo budget do texto não é narrada no áudio', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 8, 23, 59, 30);

  const longQuote = 'Essa história do churrasco rendeu mais do que qualquer assembleia do grupo';
  ['ana', 'bia', 'caio'].forEach((who, index) => {
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: `q-${index}`,
      authorJid: `${who}@s.whatsapp.net`,
      text: `${longQuote} número ${index} e ainda sobrou assunto pro dia seguinte inteiro`,
      now: now - (10 - index) * 1000,
    });
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'q-9',
    authorJid: 'ana@s.whatsapp.net',
    text: 'Fechando o dia com a mesma disposição de sempre',
    now: now - 1000,
  });

  let receivedPrompt = '';
  const mockTtsService = {
    isAvailable: () => true,
    synthesize: async (textOrOptions) => {
      receivedPrompt = typeof textOrOptions === 'string' ? textOrOptions : textOrOptions.text;
      return { ok: true, buffer: Buffer.from('audio'), mimeType: 'audio/ogg; codecs=opus' };
    },
  };

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    ttsService: mockTtsService,
    getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia', 'caio@s.whatsapp.net': 'Caio' })[jid],
    flavorService: null,
  });

  const edition = await newsService.composeEdition(
    scope,
    {
      groupNewsEnabled: true,
      groupNewsAudioEnabled: true,
      worldTimezone: 'UTC',
      groupNewsMaxChars: 1200,
    },
    now
  );

  assert.ok(edition.audioBuffer);
  assert.doesNotMatch(edition.text, /FRASES PARA O ARQUIVO/, 'budget do texto removeu o quadro');
  assert.doesNotMatch(receivedPrompt, /Essa história do churrasco/, 'áudio não narra o que o texto não exibiu');
  assert.doesNotMatch(receivedPrompt, /arquivo da redação/);
});

test('newsAudio: buildNewsAudioTranscript limita texto total a no máximo 680 caracteres para garantir áudio < 1m20s', () => {
  const commentator = {
    name: 'Fiscal do Rolo',
    title: 'auditor de confusões',
    voiceName: 'Fenrir',
    catchphrase: 'Aqui tem esquema, eu sinto o cheiro de longe!',
  };

  const edition = {
    capa: 'O Escândalo dos Empréstimos Sem Volta no Grupo do WhatsApp Que Parou a Cidade Inteira',
    intro: 'A apuração jornalística revelou detalhes impressionantes sobre as transações financeiras suspeitas.',
    comentarista: 'Eu analisei os números e digo com toda certeza: a conta nunca vai fechar desse jeito!',
    detalhes: 'Vários membros foram confrontados nos bastidores e ninguém soube explicar o sumiço dos comprovantes.',
    foreshadow: 'Amanhã os cobradores baterão na porta do grupo exigindo explicações.',
  };

  const transcriptData = buildNewsAudioTranscript({
    edition,
    commentator,
    conversation: { mood: 'movimentado' },
    funConfig: { groupNewsAudioMaxChars: 680 },
  });

  const totalChars = transcriptData.turns.reduce((acc, t) => acc + (t?.text?.length || 0), 0);
  assert.ok(
    totalChars <= 680,
    `Total de caracteres falados (${totalChars}) deve ser <= 680 para garantir áudio < 1m20s`
  );
  // Garante que é um podcast enxuto com 3 a 5 turnos
  assert.ok(transcriptData.turns.length >= 3 && transcriptData.turns.length <= 5);
  // Garante que a convocação do comentarista foi 100% preservada e não mutilada
  assert.match(transcriptData.turns[0].text, /Fiscal do Rolo/);
  assert.match(transcriptData.turns[0].text, /chamo nosso comentarista residente, Fiscal do Rolo/);
  // Garante que o áudio não possui reticências destrutivas nem pontuação duplicada
  assert.ok(
    !transcriptData.turns.some((t) => t.text.includes('...')),
    'Nenhum turno deve terminar picotado com reticências'
  );
  assert.ok(
    !transcriptData.turns.some((t) => t.text.includes('..')),
    'Nenhum turno deve conter pontuação duplicada (..)'
  );
});

test('newsAudio: enforceAudioScriptCap reduz turnos excedentes mantendo coerência', () => {
  const turns = [
    { speaker: 'Speaker 1', text: 'Texto longo do âncora '.repeat(20) },
    { speaker: 'Speaker 2', text: 'Texto longo do comentarista '.repeat(20) },
  ];

  const capped = enforceAudioScriptCap(turns, 400);
  const total = capped.reduce((acc, t) => acc + t.text.length, 0);
  assert.ok(total <= 400, `Deveria limitar a 400 caracteres, mas teve ${total}`);
});

test('newsAudio: buildNewsAudioTranscript por padrão não limita caracteres e envia o texto completo da notícia', () => {
  const commentator = {
    name: 'Analista Sincero',
    title: 'crítico de plantão',
    voiceName: 'Charon',
    catchphrase: 'Eu avisei antes e ninguém quis escutar!',
  };

  const longIntro = 'Esta é uma introdução longa e detalhada que antes seria descartada ou truncada. '.repeat(10);
  const longParecer = 'O parecer do comentarista é extenso e aprofunda cada aspecto do bate-boca de hoje. '.repeat(10);
  const longDetalhes = 'Os detalhes minuciosos apurados na redação trazem todos os acontecimentos na íntegra. '.repeat(10);
  const longQuotes = 'Ana: “Nunca vi tanta confusão em um só dia.”\nCarlos: “Amanhã eu trago a resposta definitiva.”';
  const longFecho = 'O desfecho promete consequências imprevisíveis para todos os envolvidos nessa história. '.repeat(5);

  const edition = {
    capa: 'Manchete Completa Sem Cortes Arbitrários de Caracteres',
    intro: longIntro,
    comentarista: longParecer,
    detalhes: longDetalhes,
    citacoes: longQuotes,
    foreshadow: longFecho,
  };

  const transcriptData = buildNewsAudioTranscript({
    edition,
    commentator,
    conversation: { mood: 'zoeiro' },
    catchphraseEligible: true,
  });

  const totalChars = transcriptData.turns.reduce((acc, t) => acc + (t?.text?.length || 0), 0);
  // O texto completo deve ultrapassar com folga os limites antigos (ex: 850 ou 1200 caracteres)
  assert.ok(
    totalChars > 2000,
    `Total de caracteres falados (${totalChars}) deve preservar o texto longo (> 2000 chars)`
  );

  // Verifica que todos os blocos foram incluídos na íntegra no prompt
  assert.match(transcriptData.prompt, /Manchete Completa Sem Cortes Arbitrários de Caracteres/);
  assert.match(transcriptData.prompt, /Esta é uma introdução longa e detalhada que antes seria descartada/);
  assert.match(transcriptData.prompt, /O parecer do comentarista é extenso e aprofunda cada aspecto/);
  assert.match(transcriptData.prompt, /Os detalhes minuciosos apurados na redação trazem todos os acontecimentos/);
  assert.match(transcriptData.prompt, /Nunca vi tanta confusão em um só dia/);
  assert.match(transcriptData.prompt, /O desfecho promete consequências imprevisíveis/);
  // Sem turno automático de bordão no áudio (R4): o parecer não contém o literal.
  assert.doesNotMatch(transcriptData.prompt, /Eu avisei antes e ninguém quis escutar/);
});

