import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunNewsRepository } from '../fun/db/funNewsRepository.js';
import {
  createNewsCommentatorService,
  deriveCommentatorMoodProfile,
  commentatorCatchphraseSeed,
  isCommentatorCatchphraseDay,
} from '../fun/services/news/newsCommentatorService.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

test('newsCommentatorService: resolve e persiste comentarista mantendo consistência no mesmo grupo', () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const commentatorService = createNewsCommentatorService({ newsRepository });

  // 1ª chamada: gera e salva
  const first = commentatorService.resolveCommentator(scope);
  assert.ok(first.name);
  assert.ok(first.title);
  assert.ok(first.catchphrase);

  // Consulta direta ao banco
  const inDb = newsRepository.getCommentator(scope);
  assert.equal(inDb.name, first.name);
  assert.equal(inDb.title, first.title);
  assert.equal(inDb.catchphrase, first.catchphrase);

  // 2ª chamada: deve recuperar EXATAMENTE o mesmo comentarista (consistência entre edições)
  const second = commentatorService.resolveCommentator(scope);
  assert.equal(second.name, first.name);
  assert.equal(second.title, first.title);
  assert.equal(second.catchphrase, first.catchphrase);
});

test('newsCommentatorService: renderCommentatorFallback gera texto opinativo com nome e bordão quando o dia libera', () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const commentatorService = createNewsCommentatorService({ newsRepository });

  const commentator = {
    name: 'Cachorro Chupetinha',
    title: 'fiscal de vergonha alheia',
    catchphrase: 'Au au au, essa vergonha eu não passo nem de coleira!',
    style: 'sarcástico',
  };

  const conversation = {
    mood: 'zoeiro',
    timeline: [{ participants: ['Eduardo'] }],
  };

  const fallback = commentatorService.renderCommentatorFallback(commentator, conversation, {
    catchphraseEligible: true,
  });
  assert.equal(fallback.name, 'Cachorro Chupetinha');
  assert.match(fallback.text, /Eduardo/);
  assert.match(fallback.text, /Au au au, essa vergonha eu não passo nem de coleira!/);
  assert.match(fallback.formatted, /CACHORRO CHUPETINHA/);

  // Dia não elegível: mesmo parecer, SEM bordão obrigatório (política eventual).
  const semBordao = commentatorService.renderCommentatorFallback(commentator, conversation, {
    catchphraseEligible: false,
  });
  assert.doesNotMatch(semBordao.text, /Au au au/);
  assert.match(semBordao.text, /Eduardo/);
});

test('newsCommentatorService: regra do bordão é determinística por (escopo, dia), sem consumir RNG', () => {
  const scope = uniqueGroup();
  const seeds = new Set();
  let eligible = null;
  let ineligible = null;
  for (let offset = 0; offset < 24 && (!eligible || !ineligible); offset += 1) {
    const dayKey = new Date(Date.UTC(2026, 8, 1 + offset)).toISOString().slice(0, 10);
    const decision = isCommentatorCatchphraseDay(scope, dayKey);
    assert.equal(decision, isCommentatorCatchphraseDay(scope, dayKey), 'mesma entrada, mesma decisão');
    seeds.add(commentatorCatchphraseSeed(scope, dayKey));
    if (decision && !eligible) eligible = dayKey;
    if (!decision && !ineligible) ineligible = dayKey;
  }
  assert.ok(eligible, 'deve existir dia elegível para o bordão');
  assert.ok(ineligible, 'deve existir dia não elegível para o bordão');
  assert.ok(seeds.size > 1, 'seed varia por dia (não é constante)');
  // Dias próximos não repetem a decisão de forma degenerada.
  assert.notEqual(eligible, ineligible);
  // Escopo diferente muda a decisão (regra por escopo, não global).
  assert.equal(isCommentatorCatchphraseDay('', '2026-09-01'), false, 'sem escopo/dia não libera bordão');
});

test('newsService: bordão do comentarista aparece no texto só nos dias liberados pela regra (escopo, dia)', async () => {
  const { createNewsService } = await import('../fun/services/newsService.js');
  const { createFunJournalMessageRepository } = await import('../fun/db/funJournalMessageRepository.js');
  const { createFunSnapshotRepository } = await import('../fun/db/funSnapshotRepository.js');

  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const commentatorService = createNewsCommentatorService({ newsRepository, random: () => 0 });
  const commentator = commentatorService.resolveCommentator(uniqueGroup(), { now: Date.now() });
  assert.ok(commentator.catchphrase);

  const baseNow = Date.UTC(2026, 8, 2, 23, 59, 30);
  // Escolhe, no mesmo escopo, um dia elegível e um não elegível.
  const scope = uniqueGroup();
  let eligibleDay = null;
  let plainDay = null;
  for (let offset = 0; offset < 36 && (!eligibleDay || !plainDay); offset += 1) {
    const now = baseNow + offset * 24 * 60 * 60_000;
    const dayKey = new Date(now).toISOString().slice(0, 10);
    if (isCommentatorCatchphraseDay(scope, dayKey)) {
      if (!eligibleDay) eligibleDay = { now, dayKey };
    } else if (!plainDay) {
      plainDay = { now, dayKey };
    }
  }
  assert.ok(eligibleDay && plainDay, 'a regra precisa oferecer um dia de cada tipo');

  async function composeOn(now) {
    for (let index = 0; index < 5; index += 1) {
      journalMessageRepository.recordMessage({
        scopeKey: scope,
        messageId: `m-${new Date(now).toISOString().slice(0, 10)}-${index}`,
        authorJid: index % 2 === 0 ? 'ana@s.whatsapp.net' : 'bia@s.whatsapp.net',
        text: `Mensagem ${index} com assunto suficiente para o dia render pauta editorial.`,
        now: now - (10 - index) * 1000,
      });
    }
    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      commentatorService,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
      flavorService: null,
    });
    return service.composeEdition(scope, { groupNewsEnabled: true, worldTimezone: 'UTC' }, now);
  }

  const eligibleEdition = await composeOn(eligibleDay.now);
  const plainEdition = await composeOn(plainDay.now);
  assert.match(eligibleEdition.text, new RegExp(`PARECER DO ESPECIALISTA`));
  assert.ok(
    eligibleEdition.text.includes(commentator.catchphrase),
    'dia liberado deve trazer o bordão no texto'
  );
  assert.ok(
    !plainEdition.text.includes(commentator.catchphrase),
    'dia não liberado não pode trazer bordão automático'
  );
});

test('deriveCommentatorMoodProfile: modula humor e tom cênico preservando a voz-base Gemini', () => {
  const base = {
    name: 'Doutor Fuxico',
    title: 'psicanalista de boteco',
    voiceName: 'Kore',
    voiceTone: 'Pompous, pseudo-intellectual',
    style: 'pseudointelectual e zombeteiro',
    catchphrase: 'Falta lote pra capinar.',
  };

  // 1. Clima zoeiro
  const zoeiro = deriveCommentatorMoodProfile(base, 'zoeiro');
  assert.equal(zoeiro.voiceName, 'Kore', 'Voz base deve permanecer intacta');
  assert.equal(zoeiro.actingTone, 'debochado e gargalhando');
  assert.match(zoeiro.voiceTone, /giggling/i);
  assert.match(zoeiro.style, /deboche total/i);

  // 2. Clima movimentado
  const movimentado = deriveCommentatorMoodProfile(base, 'movimentado');
  assert.equal(movimentado.voiceName, 'Kore');
  assert.equal(movimentado.actingTone, 'agitado e histriônico');
  assert.match(movimentado.voiceTone, /fast-paced/i);

  // 3. Clima conversado
  const conversado = deriveCommentatorMoodProfile(base, 'conversado');
  assert.equal(conversado.voiceName, 'Kore');
  assert.equal(conversado.actingTone, 'relaxado e irônico');
  assert.match(conversado.voiceTone, /relaxed/i);

  // 4. Clima silencioso
  const silencioso = deriveCommentatorMoodProfile(base, 'silencioso');
  assert.equal(silencioso.voiceName, 'Kore');
  assert.equal(silencioso.actingTone, 'indignado com o marasmo');
  assert.match(silencioso.voiceTone, /yawning/i);
});

test('newsCommentatorService: enriquece e persiste registro legado que não possuía voz gravada', () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const commentatorService = createNewsCommentatorService({ newsRepository });

  // Insere manualmente um comentarista legado sem voiceName
  newsRepository.saveCommentator(scope, {
    name: 'Craque Neto do Zap',
    title: 'comentarista indignado',
    personality: 'grita muito',
    catchphrase: 'É uma barbaridade!',
    style: 'explosivo',
    voiceName: null,
    voiceTone: null,
  });

  const resolved = commentatorService.resolveCommentator(scope);
  assert.equal(resolved.name, 'Craque Neto do Zap');
  assert.equal(resolved.voiceName, 'Fenrir', 'Deveria inferir a voz Fenrir do arquétipo Craque Neto');
  assert.ok(resolved.voiceTone);

  // Consulta novamente no banco para certificar que a persistência foi consolidada
  const inDb = newsRepository.getCommentator(scope);
  assert.equal(inDb.voiceName, 'Fenrir');
  assert.ok(inDb.voiceTone);
});

test('R4: 3 oráculos (prompt/texto/áudio) do bordão eventual + duas ocorrências viram uma', async () => {
  const { createNewsService } = await import('../fun/services/newsService.js');
  const { createFunJournalMessageRepository } = await import('../fun/db/funJournalMessageRepository.js');
  const { createFunSnapshotRepository } = await import('../fun/db/funSnapshotRepository.js');
  const { createFlavorService } = await import('../fun/llm/flavorService.js');
  const { resolveFunConfig } = await import('../fun/config.js');

  const CATCHPHRASE = 'Bordão canônico do Zé!';
  const commentator = {
    name: 'Zé do Zap',
    title: 'comentarista de plantão',
    personality: 'sarcástico e direto',
    catchphrase: CATCHPHRASE,
  };
  const commentatorService = {
    resolveCommentator: () => commentator,
    // Fallback ancorado nunca acrescenta bordão fora da política.
    renderCommentatorFallback: () => ({
      text: 'Parecer ancorado sem bordão.',
      formatted: '🗣️ *PARECER DO ESPECIALISTA (ZÉ DO ZAP):*\n“Parecer ancorado sem bordão.”',
    }),
  };

  const now = Date.UTC(2026, 8, 8, 23, 59, 30);
  const dayKey = new Date(now).toISOString().slice(0, 10);
  const baseNow = now - 60_000;

  function scopeFor(eligible) {
    for (let attempt = 0; attempt < 500; attempt += 1) {
      const scope = uniqueGroup();
      if (isCommentatorCatchphraseDay(scope, dayKey) === eligible) return scope;
    }
    throw new Error('não encontrei escopo com a elegibilidade desejada');
  }

  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

  const occurrences = (text) => String(text || '').split(CATCHPHRASE).length - 1;

  async function runScenario({ eligible, parecer }) {
    const scope = scopeFor(eligible);
    for (let index = 0; index < 5; index += 1) {
      journalMessageRepository.recordMessage({
        scopeKey: scope,
        messageId: `r4-${scope.slice(-6)}-${index}`,
        authorJid: index % 2 === 0 ? 'ana@s.whatsapp.net' : 'bia@s.whatsapp.net',
        text: `Mensagem ${index} com assunto suficiente para render pauta editorial no dia.`,
        now: baseNow + index * 1000,
      });
    }

    let promptSeen = '';
    const flavorService = createFlavorService({
      getConfig: () => resolveFunConfig({ zenEnabled: true, groupNewsMaxAttempts: 1, groupNewsTimeoutMs: 20_000 }),
      zenGenerate: async ({ prompt }) => {
        promptSeen = prompt;
        return [
          'CAPA: Manchete do dia com evidência',
          'INTRO: A redação registrou o dia com evidência suficiente.',
          `COMENTARISTA: ${parecer}`,
          'DETALHES: O bastidor veio da reação registrada na conversa do grupo.',
          'FECHO: O assunto volta quando alguém mudar de versão.',
        ].join('\n');
      },
      allowLiveLlm: true,
    });

    let audioPrompt = '';
    const ttsService = {
      isAvailable: () => true,
      synthesize: async (textOrOptions) => {
        audioPrompt = typeof textOrOptions === 'string' ? textOrOptions : textOrOptions.text;
        return { ok: true, buffer: Buffer.from('audio-r4'), mimeType: 'audio/ogg; codecs=opus' };
      },
    };

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      commentatorService,
      ttsService,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
      flavorService,
    });
    const edition = await service.composeEdition(
      scope,
      { groupNewsEnabled: true, groupNewsAudioEnabled: true, worldTimezone: 'UTC', zenEnabled: true },
      now
    );
    return { prompt: promptSeen, text: edition.text, audioPrompt };
  }

  const prev = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    // (a) dia INELEGÍVEL + LLM repete o literal: 0/0/0.
    const ineligible = await runScenario({
      eligible: false,
      parecer: `Eu já disse e repito: ${CATCHPHRASE}`,
    });
    assert.equal(occurrences(ineligible.prompt), 0, 'prompt inelegível não recebe o bordão');
    assert.equal(occurrences(ineligible.text), 0, 'texto não publica bordão fora da política');
    assert.equal(occurrences(ineligible.audioPrompt), 0, 'áudio não fala bordão fora da política');
    assert.match(ineligible.text, /Parecer ancorado sem bordão\./);

    // (b) dia ELEGÍVEL + LLM omite: prompt 1, texto 0, áudio 0 (sem turno automático).
    const omitted = await runScenario({
      eligible: true,
      parecer: 'O parecer avaliou o dia sem repetir frase de efeito.',
    });
    assert.equal(occurrences(omitted.prompt), 1, 'prompt elegível oferece o bordão');
    assert.equal(occurrences(omitted.text), 0, 'texto só publica se o LLM usou');
    assert.equal(occurrences(omitted.audioPrompt), 0, 'áudio não ganha turno automático');

    // (c) dia ELEGÍVEL + LLM usa legitimamente: 1/1/1.
    const used = await runScenario({
      eligible: true,
      parecer: `Olha o tamanho disso: ${CATCHPHRASE}`,
    });
    assert.equal(occurrences(used.prompt), 1);
    assert.equal(occurrences(used.text), 1);
    assert.equal(occurrences(used.audioPrompt), 1);

    // (d) duas ocorrências literais no parecer: só uma sobrevive no texto e no áudio.
    const duplicated = await runScenario({
      eligible: true,
      parecer: `Primeira parte do parecer. ${CATCHPHRASE} Segunda parte. ${CATCHPHRASE}`,
    });
    assert.equal(occurrences(duplicated.text), 1, 'texto mantém uma única ocorrência');
    assert.equal(occurrences(duplicated.audioPrompt), 1, 'áudio mantém uma única ocorrência');
    assert.match(duplicated.text, /Primeira parte do parecer/);
    assert.match(duplicated.text, /Segunda parte/);
  } finally {
    if (prev !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prev;
    else process.env.FUN_DISABLE_LIVE_LLM = '1';
  }
});
