import test from 'node:test';
import assert from 'node:assert/strict';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunNewsRepository } from '../fun/db/funNewsRepository.js';
import { createFunJournalMessageRepository } from '../fun/db/funJournalMessageRepository.js';
import { createFunSnapshotRepository } from '../fun/db/funSnapshotRepository.js';
import { createNewsService, isGroupNewsWindow } from '../fun/services/newsService.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

test('news: isGroupNewsWindow 23:59 e 00:02', () => {
  const cfg = { worldTimezone: 'America/Sao_Paulo', groupNewsHour: 23, groupNewsMinute: 59 };
  assert.equal(typeof isGroupNewsWindow(Date.now(), cfg), 'boolean');
});

test('news: publica conversa do grupo, não placar de eventos, e deduplica', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 2, 23, 59, 30);

  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'one', authorJid: 'ana@s.whatsapp.net', text: 'A fofoca do churrasco começou cedo.', now: now - 10_000 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'two', authorJid: 'bia@s.whatsapp.net', text: 'Eu avisei que isso ia render.', now: now - 5_000 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'three', authorJid: 'ana@s.whatsapp.net', text: 'A pauta continuou e ninguém conseguiu mudar de assunto.', now: now - 2_000 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'four', authorJid: 'bia@s.whatsapp.net', text: 'A churrasqueira segue oficialmente sob investigação.', now: now - 1_000 });

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    flavorService: {
      async line() {
        return [
          'CAPA: Churrasco rende temporada extra',
          'MANCHETES: A pauta do churrasco dominou a tarde.',
          'DETALHES: Ana abriu os trabalhos e Bia confirmou que a história ainda tinha capítulos.',
          'CITACOES: Ana: “A pauta continuou e ninguém conseguiu mudar de assunto.”',
          'FECHO: A churrasqueira segue sob investigação.',
        ].join('\n');
      },
      lastProvider: () => 'zen',
    },
    getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
  });

  const published = await newsService.tryPublish(scope, {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  }, now);

  assert.equal(published.ok, true);
  assert.equal(published.provider, 'llm-enhanced');
  assert.equal(published.messageCount, 4);
  assert.match(published.text, /Churrasco rende temporada extra/);
  // R1: com LLM válido o quadro vem do pool editorial e só da citação validada —
  // não reintroduz citações legadas que o LLM não citou (texto canônico da fonte).
  assert.match(published.text, /Ana: “A pauta continuou e ninguém conseguiu mudar de assunto\.”/);
  assert.doesNotMatch(published.text, /oficialmente/);
  assert.doesNotMatch(published.text, /RANKINGS|coins|cassino|ECONOMIA/i);
  // Efeitos colaterais agora moram no commitEdition (pós-post): snapshot
  // e gate do dia só existem depois do commit.
  assert.equal(newsRepository.getNewsMeta(scope).lastDailyNewsDay, '', 'dia não pode ser marcado antes do commit');
  const commitResult = newsService.commitEdition(scope, published, {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  });
  assert.equal(commitResult.ok, true);
  assert.deepEqual(Object.keys(snapshotRepository.getSnapshot(scope, published.newsDay).payload).sort(), ['mood', 'participantCount', 'timeline', 'totalMessageCount']);

  const again = await newsService.tryPublish(scope, {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  }, now + 15_000);
  assert.equal(again.reason, 'already-today');
});

test('news: parseConversationEdition tolera Markdown em rotulos e strip de nomes nao quebra com safeLines', async () => {
  const { parseConversationEdition } = await import('../fun/services/news/newsLlm.js');

  const conversation = {
    messages: [
      { name: 'Lucas', authorJid: 'lucas@s.whatsapp.net' },
      { name: 'Eduardo', authorJid: 'eduardo@s.whatsapp.net' },
    ],
    quotes: [
      { name: 'Lucas', text: 'Você consegue automodificar seus arquivos?' },
    ],
  };

  // Texto com **CAPA:**, **MANCHETES:**, etc. e com atribuição de nome não suportado (ex: "Desconhecido disse...")
  const rawLlmText = [
    '**CAPA:** O grupo discutiu autoconsciência de bots',
    '**MANCHETES:**',
    '• Lucas levantou a questão sobre IA autoconsciente.',
    '• Desconhecido disse que a resposta era complicada.',
    '**DETALHES:**',
    'Eduardo falou que o bot estava estranho.',
    'Alguemfalou respondeu no final.',
    '**CITAÇÕES:**',
    'Lucas: “Você consegue automodificar seus arquivos?”',
    '**FECHO:**',
    'Amanhã saberemos se o bot aprendeu a pensar.',
  ].join('\n');

  const edition = parseConversationEdition(rawLlmText, conversation);
  assert.ok(edition, 'Deveria fazer o parse com sucesso mesmo com Markdown nos rótulos e atribuições não suportadas');
  assert.match(edition.capa, /O grupo discutiu autoconsciência de bots/);
  assert.match(edition.manchetes, /Lucas levantou a questão/);
  // Garante que stripUnsupportedParticipantAttributions rodou sem lançar ReferenceError
  assert.doesNotMatch(edition.manchetes, /Desconhecido disse/);
});

test('news: extrai mencoes das citacoes e do texto corretamente (incluindo LIDs)', async () => {
  const { extractEditionMentions } = await import('../fun/services/newsService.js');

  const text = [
    '📰 *THE GROUP TIMES*',
    '2026-09-03 · quinta-feira',
    '',
    '*Grupo discute carinha de punheteiro e emprego bugado de bombeiro*',
    '',
    '*FRASES PARA O ARQUIVO*',
    '• Eduardo: “@174994885714120 mo carinha de punheteiro né?”',
    '• Lucas: “@5511999998888 blablabla”',
  ].join('\n');

  const quotes = [
    {
      name: 'Eduardo',
      text: '@174994885714120 mo carinha de punheteiro né?',
      mentionedJids: ['174994885714120@lid'],
    },
  ];

  const mentions = extractEditionMentions(text, quotes);
  assert.ok(Array.isArray(mentions));
  assert.ok(mentions.includes('174994885714120@lid'), 'Deveria conter o LID mencionado');
  assert.ok(mentions.includes('5511999998888@s.whatsapp.net'), 'Deveria conter o PN mencionado');
});

test('news: fora da janela não publica', async () => {
  const newsService = createNewsService({ newsRepository: createFunNewsRepository({ getDatabase: getDb }) });
  const result = await newsService.tryPublish(uniqueGroup(), {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  }, Date.UTC(2026, 8, 2, 12, 0, 0));
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'not-window');
});

test('news: renderEdition remove limite de caracteres (preserva > 4000 chars) e produz narrativa sem bullets robóticos', async () => {
  const { renderEdition } = await import('../fun/services/news/newsRender.js');

  const conversation = {
    mood: 'conversado',
    timeline: [
      {
        hour: '15:00',
        messageCount: 15,
        participants: ['Ana', 'Bia'],
        sample: [{ name: 'Ana', text: 'Essa conversa vai durar a noite toda.' }],
      },
    ],
    quotes: [],
  };

  // Texto longo com mais de 4500 caracteres
  const longParagraph = 'A investigação editorial continuou dissecando cada declaração com sarcasmo e riqueza de detalhes. '.repeat(50);
  assert.ok(longParagraph.length > 4500);

  const llmBits = {
    capa: 'O Grande Debate Que Parou a Cidade',
    intro: 'A redação acompanhou estarrecida o desenrolar das discussões desta tarde.',
    comentarista: 'Eu achei tudo um absurdo sem tamanho!',
    detalhes: longParagraph,
    foreshadow: 'Amanhã os envolvidos fingirão demência.',
  };

  const rendered = renderEdition(conversation, llmBits, {
    dayLabel: '2026-09-08 · terça-feira',
    commentator: { name: 'Cachorro Chupetinha', title: 'fiscal de vergonha alheia' },
  });

  // Garante que o texto NÃO foi cortado nem truncado
  assert.ok(rendered.length > 4500, `Deveria ter mais de 4500 caracteres, mas teve ${rendered.length}`);
  assert.ok(!rendered.endsWith('…'), 'Não deve terminar com reticências forçadas de truncamento');
  assert.match(rendered, /O Grande Debate Que Parou a Cidade/);
  assert.match(rendered, /PARECER DO ESPECIALISTA \(CACHORRO CHUPETINHA — FISCAL DE VERGONHA ALHEIA\)/);
  assert.match(rendered, /Eu achei tudo um absurdo sem tamanho!/);
  assert.match(rendered, /Amanhã os envolvidos fingirão demência/);

  // Garante que não há bullets robóticos na intro nem nos detalhes
  assert.doesNotMatch(rendered.split('PARECER')[0], /^•/m);

  // Quando maxChars é informado (como o limite de 2500 chars para leitura em 2 min), limita com segurança
  const capped = renderEdition(conversation, llmBits, {
    dayLabel: '2026-09-08 · terça-feira',
    commentator: { name: 'Cachorro Chupetinha', title: 'fiscal de vergonha alheia' },
    maxChars: 2500,
  });
  assert.ok(capped.length <= 2500, `Deveria limitar a 2500 caracteres, mas teve ${capped.length}`);
  assert.match(capped, /O Grande Debate Que Parou a Cidade/);
  assert.match(capped, /PARECER DO ESPECIALISTA/);
});

test('news: parseConversationEdition suporta blocos INTRO, COMENTARISTA e FORESHADOW com comentários opinativos', async () => {
  const { parseConversationEdition } = await import('../fun/services/news/newsLlm.js');

  const conversation = {
    messages: [{ name: 'Eduardo' }, { name: 'Lucas' }],
    quotes: [{ name: 'Lucas', text: 'Quem vai pagar essa conta?' }],
  };

  const raw = [
    'CAPA: A Crônica do Boleto Perdido',
    'INTRO: Eduardo e Lucas protagonizaram mais um espetáculo de desinformação matinal.',
    'COMENTARISTA: Como comentarista canino residente, declaro: essa vergonha eu não passo nem no crédito!',
    'DETALHES: Eduardo tentou culpar o banco, mas a verdade veio à tona logo em seguida com requintes de deboche.',
    'CITACOES: Lucas: “Quem vai pagar essa conta?”',
    'FORESHADOW: Amanhã saberemos se o nome foi parar no Serasa do zap.',
  ].join('\n');

  const parsed = parseConversationEdition(raw, conversation);
  assert.ok(parsed);
  assert.equal(parsed.capa, 'A Crônica do Boleto Perdido');
  assert.match(parsed.intro, /Eduardo e Lucas protagonizaram/);
  assert.match(parsed.comentarista, /Como comentarista canino residente/);
  assert.match(parsed.detalhes, /Eduardo tentou culpar o banco/);
  assert.match(parsed.citacoes, /Lucas: “Quem vai pagar essa conta\?”/);
  assert.match(parsed.foreshadow, /Serasa do zap/);
  // Garante retrocompatibilidade
  assert.equal(parsed.manchetes, parsed.intro);
  assert.equal(parsed.fecho, parsed.foreshadow);
});

test('news: tryPublish de ponta a ponta persiste e reutiliza comentarista consistente no mesmo grupo', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 2, 23, 59, 30);

  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm1',
    authorJid: 'pedro@s.whatsapp.net',
    text: 'Alguém viu a chave do carro?',
    now: now - 8_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm2',
    authorJid: 'joao@s.whatsapp.net',
    text: 'Tá no contato do carro que você esqueceu na rua.',
    now: now - 6_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm3',
    authorJid: 'pedro@s.whatsapp.net',
    text: 'Mentira, eu tenho certeza que guardei na gaveta.',
    now: now - 4_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm4',
    authorJid: 'joao@s.whatsapp.net',
    text: 'Vai lá olhar na rua então, cabeção.',
    now: now - 2_000,
  });

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    getContactDisplayName: (jid) => ({ 'pedro@s.whatsapp.net': 'Pedro', 'joao@s.whatsapp.net': 'João' })[jid],
    flavorService: {
      async line(scenario, vars) {
        assert.equal(scenario, 'group_times');
        assert.ok(vars.commentator, 'Deveria injetar comentarista nas variáveis do LLM');
        assert.ok(vars.commentator.name, 'Comentarista deve ter nome');
        return [
          'CAPA: O Misterioso Caso da Chave Desaparecida',
          'INTRO: Pedro conseguiu perder a chave antes mesmo de ligar o motor.',
          `COMENTARISTA: ${vars.commentator.name} opina: O homem não cuida nem da chave, imagina da vida!`,
          'DETALHES: João não perdoou e entregou que a chave estava no próprio veículo.',
          'FORESHADOW: Amanhã Pedro procurará o próprio carro.',
        ].join('\n');
      },
      lastProvider: () => 'zen',
    },
  });

  const published = await newsService.tryPublish(scope, {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  }, now);

  assert.equal(published.ok, true);
  assert.match(published.text, /O Misterioso Caso da Chave Desaparecida/);
  assert.match(published.text, /PARECER DO ESPECIALISTA/);
  assert.match(published.text, /O homem não cuida nem da chave/);

  // Verifica que o comentarista foi salvo no repositório para esse grupo
  const savedCommentator = newsRepository.getCommentator(scope);
  assert.ok(savedCommentator);
  assert.ok(savedCommentator.name);
  assert.match(published.text, new RegExp(savedCommentator.name, 'i'));

  // Dia 2: publica nova edição no mesmo grupo e garante que o comentarista é o MESMO
  const day2Now = now + 24 * 60 * 60_000;
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm5',
    authorJid: 'pedro@s.whatsapp.net',
    text: 'Achei a chave mas perdi a carteira.',
    now: day2Now - 8_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm6',
    authorJid: 'joao@s.whatsapp.net',
    text: 'Inacreditável a capacidade de perder coisas.',
    now: day2Now - 6_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm7',
    authorJid: 'pedro@s.whatsapp.net',
    text: 'Dessa vez foi na padaria.',
    now: day2Now - 4_000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'm8',
    authorJid: 'joao@s.whatsapp.net',
    text: 'A padaria nem abriu hoje.',
    now: day2Now - 2_000,
  });

  const publishedDay2 = await newsService.tryPublish(scope, {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
  }, day2Now);

  assert.equal(publishedDay2.ok, true);
  assert.match(publishedDay2.text, new RegExp(savedCommentator.name, 'i'), 'Comentarista deve ser o mesmo no dia 2');
});

test('news: fallback determinístico gera narrativa opinativa e parecer do comentarista sem bullets mecânicos', async () => {
  const { renderEdition } = await import('../fun/services/news/newsRender.js');
  const { createNewsCommentatorService } = await import('../fun/services/news/newsCommentatorService.js');

  const commentatorService = createNewsCommentatorService();
  const commentator = {
    name: 'Cachorro Chupetinha',
    title: 'fiscal de vergonha alheia',
    catchphrase: 'Au au au, essa vergonha eu não passo nem de coleira!',
  };

  const conversation = {
    mood: 'zoeiro',
    totalMessageCount: 10,
    timeline: [
      {
        hour: '16:00',
        messageCount: 10,
        participants: ['Carlos', 'Daniel'],
        sample: [
          { name: 'Carlos', text: 'Eu avisei que ia dar confusão.' },
          { name: 'Daniel', text: 'Ninguém escuta o bom senso aqui.' },
        ],
      },
    ],
    quotes: [{ name: 'Carlos', text: 'Eu avisei que ia dar confusão.' }],
  };

  const text = renderEdition(conversation, null, {
    dayLabel: '2026-09-08 · terça-feira',
    commentator,
    commentatorService,
    catchphraseEligible: true,
  });

  assert.match(text, /📰 \*THE GROUP TIMES\*/);
  assert.match(text, /Plantão do Deboche/);
  assert.match(text, /PARECER DO ESPECIALISTA \(CACHORRO CHUPETINHA — FISCAL DE VERGONHA ALHEIA\)/);
  assert.match(text, /Au au au, essa vergonha eu não passo nem de coleira!/);
  // DETALHES do fallback: evidência agregada + interpretação sinalizada, sem
  // copiar a amostra bruta como citação nem atribuir reação inventada.
  assert.match(text, /A redação contabilizou 10 mensagens/);
  assert.match(text, /Carlos, Daniel na roda/);
  assert.match(text, /entre os presentes/);
  assert.match(text, /opinião assumida, não fato apurado/);
  assert.doesNotMatch(text, /chamou a atenção dos presentes|rebateu com|jogou mais lenha/);
  // Garante que o corpo da matéria não tem linhas de bullet points
  assert.doesNotMatch(text.split('*FRASES PARA O ARQUIVO*')[0], /\n•\s+\*16:00\*/);
});

test('news: sanitizeGroupTimes limita crônica por padrão para leitura em até 2 minutos e respeita maxLen customizado', async () => {
  const { sanitizeGroupTimes } = await import('../fun/llm/flavorService.js');

  const longChronicle = [
    'CAPA: Escândalo do Zap Sem Fim',
    'INTRO: ' + 'A redação continuou apurando cada fofoca em minúcias. '.repeat(40),
    'COMENTARISTA: ' + 'Achei tudo um absurdo sem tamanho! '.repeat(20),
    'DETALHES: ' + 'Os membros discutiram exaustivamente sem chegar a lugar algum. '.repeat(40),
    'FORESHADOW: Amanhã saberemos o resultado.',
  ].join('\n');

  assert.ok(longChronicle.length > 5000);
  const sanitized = sanitizeGroupTimes(longChronicle);
  assert.ok(sanitized.length <= 3500, `Deveria ter limitado a no máximo 3500 caracteres, mas teve ${sanitized.length}`);
  assert.match(sanitized, /CAPA: Escândalo do Zap Sem Fim/);

  // Quando passado maxLen explicitamente maior, respeita
  const sanitizedCustom = sanitizeGroupTimes(longChronicle, 64000);
  assert.ok(sanitizedCustom.length > 5000);
  assert.match(sanitizedCustom, /FORESHADOW: Amanhã saberemos/);
});

test('news: fallbackDetails usa evidência agregada cronológica, sem repetir amostra bruta', async () => {
  const { renderEdition } = await import('../fun/services/news/newsRender.js');
  const { createNewsCommentatorService } = await import('../fun/services/news/newsCommentatorService.js');

  const conversation = {
    mood: 'zoeiro',
    totalMessageCount: 30,
    timeline: [
      {
        hour: '10:00',
        messageCount: 10,
        participants: ['Lucas'],
        sample: [{ name: 'Lucas', text: 'A santíssima trindade autista KKKKKKKKKKKKK' }],
      },
      {
        hour: '14:00',
        messageCount: 10,
        participants: ['Maximus'],
        sample: [{ name: 'Maximus', text: 'KKKKKKKKKKKKKKKKKKKKKKK eu avisei' }],
      },
      {
        hour: '18:00',
        messageCount: 10,
        participants: ['Digo'],
        sample: [{ name: 'Digo', text: 'Vcs costumam rebolar pra andar em hyrule?' }],
      },
    ],
    quotes: [],
  };

  const commentatorService = createNewsCommentatorService();
  const text = renderEdition(conversation, null, {
    dayLabel: '2026-09-08 · terça-feira',
    commentator: { name: 'Doutor Fuxico', title: 'psicanalista de boteco' },
    commentatorService,
  });

  // NÃO deve conter a frase mecânica do fallback legado
  const matches = [...text.matchAll(/Em dado momento da apuração/gi)];
  assert.equal(matches.length, 0, 'Não deve conter a frase mecânica repetida "Em dado momento da apuração"');

  // Cronologia agregada: ordem dos blocos + participantes reais de cada trecho
  assert.match(text, /A redação contabilizou 30 mensagens/);
  assert.match(text, /O primeiro trecho veio das 10:00, com 10 mensagens e Lucas entre os presentes\./);
  assert.match(text, /Adiante veio das 14:00, com 10 mensagens e Maximus entre os presentes\./);
  assert.match(text, /O último trecho veio das 18:00, com 10 mensagens e Digo entre os presentes\./);
  assert.ok(
    text.indexOf('O primeiro trecho') < text.indexOf('Adiante veio') &&
      text.indexOf('Adiante veio') < text.indexOf('O último trecho'),
    'blocos devem aparecer em ordem cronológica'
  );

  // Literalidade: nenhuma amostra bruta vira citação e nenhuma reação é inventada
  assert.doesNotMatch(text, /A santíssima trindade autista/);
  assert.doesNotMatch(text, /rebateu com|chamou a atenção dos presentes|jogou mais lenha/);
});

test('news: renderEdition insere gancho de transição jornalística antes do parecer do especialista', async () => {
  const { renderEdition } = await import('../fun/services/news/newsRender.js');

  const conversation = {
    mood: 'zoeiro',
    timeline: [{ participants: ['Eduardo'] }],
    quotes: [],
  };

  const text = renderEdition(conversation, null, {
    dayLabel: '2026-09-08 · terça-feira',
    commentator: { name: 'Doutor Fuxico', title: 'psicanalista de boteco' },
  });

  // Gancho editorial antes do parecer
  assert.match(text, /Para colocar uma lupa sobre esse espetáculo de zoeira/);
  assert.match(text, /🗣️ \*PARECER DO ESPECIALISTA/);
});

test('news: FRASES PARA O ARQUIVO deduplica e limita a no máximo 3 citações literais', async () => {
  const { renderEdition } = await import('../fun/services/news/newsRender.js');

  const conversation = {
    mood: 'conversado',
    timeline: [],
    quotes: [
      { name: 'Ana', text: 'Frase repetida número um.' },
      { name: 'Ana', text: 'Frase repetida número um.' }, // duplicata
      { name: 'Bia', text: 'Frase única número dois.' },
      { name: 'Carlos', text: 'Frase única número três.' },
      { name: 'Daniel', text: 'Frase excedente número quatro.' }, // além de 3
    ],
  };

  const text = renderEdition(conversation, null, {
    dayLabel: '2026-09-08 · terça-feira',
  });

  assert.match(text, /\*FRASES PARA O ARQUIVO\*/);
  const quotesSection = text.split('*FRASES PARA O ARQUIVO*')[1] || '';
  const lines = quotesSection.split('\n').filter((l) => l.startsWith('• '));

  assert.equal(lines.length, 3, 'Deve conter no máximo 3 citações únicas');
  assert.match(lines[0], /Frase repetida número um/);
  assert.match(lines[1], /Frase única número dois/);
  assert.match(lines[2], /Frase única número três/);
  assert.doesNotMatch(quotesSection, /Frase excedente número quatro/);
});

test('news config: resolveFunConfig normaliza groupNewsConcurrency, groupNewsTimeoutMs e groupNewsMaxAttempts', async () => {
  const { resolveFunConfig } = await import('../fun/config.js');

  // Defaults
  const def = resolveFunConfig({});
  assert.equal(def.groupNewsConcurrency, 2);
  assert.equal(def.groupNewsTimeoutMs, 75_000);
  assert.equal(def.groupNewsMaxAttempts, 3);

  // Valores customizados válidos
  const custom = resolveFunConfig({
    groupNewsConcurrency: 4,
    groupNewsTimeoutMs: 90_000,
    groupNewsMaxAttempts: 2,
  });
  assert.equal(custom.groupNewsConcurrency, 4);
  assert.equal(custom.groupNewsTimeoutMs, 90_000);
  assert.equal(custom.groupNewsMaxAttempts, 2);

  // Clamps
  const clamped = resolveFunConfig({
    groupNewsConcurrency: 99,
    groupNewsTimeoutMs: 5_000,
    groupNewsMaxAttempts: 10,
  });
  assert.equal(clamped.groupNewsConcurrency, 10);
  assert.equal(clamped.groupNewsTimeoutMs, 15_000);
  assert.equal(clamped.groupNewsMaxAttempts, 5);
});

test('news LLM: flavorService.line(group_times) tenta até 3x e recupera na 3ª tentativa', async () => {
  const { createFlavorService } = await import('../fun/llm/flavorService.js');
  const { resolveFunConfig } = await import('../fun/config.js');

  const prev = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;

  try {
    let attempts = 0;
    const flavor = createFlavorService({
      getConfig: () =>
        resolveFunConfig({
          zenEnabled: true,
          groupNewsMaxAttempts: 3,
          groupNewsTimeoutMs: 20_000,
        }),
      zenGenerate: async () => {
        attempts += 1;
        if (attempts < 3) {
          throw new Error(`Timeout/erro temporário na tentativa ${attempts}`);
        }
        return [
          'CAPA: Vitória na Terceira Tentativa',
          'INTRO: O grupo finalmente conseguiu a matéria completa após instabilidade.',
          'COMENTARISTA: Eu avisei que no final tudo dava certo!',
          'DETALHES: O repórter investigou e confirmou os acontecimentos.',
          'FORESHADOW: Amanhã tem mais.',
        ].join('\n');
      },
      allowLiveLlm: true,
    });

    const result = await flavor.line('group_times', {
      scopeKey: '120363test@g.us',
      conversation: 'Conversa de teste',
    });

    assert.equal(attempts, 3, 'Deve ter tentado exatamente 3 vezes');
    assert.match(result, /CAPA: Vitória na Terceira Tentativa/);
    assert.equal(flavor.lastProvider('120363test@g.us'), 'zen');
  } finally {
    if (prev !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prev;
    else process.env.FUN_DISABLE_LIVE_LLM = '1';
  }
});

test('news LLM: flavorService.line(group_times) esgota 3 tentativas e cai em fallback gracioso', async () => {
  const { createFlavorService } = await import('../fun/llm/flavorService.js');
  const { resolveFunConfig } = await import('../fun/config.js');

  const prev = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;

  try {
    let attempts = 0;
    const flavor = createFlavorService({
      getConfig: () =>
        resolveFunConfig({
          zenEnabled: true,
          groupNewsMaxAttempts: 3,
          groupNewsTimeoutMs: 20_000,
        }),
      zenGenerate: async () => {
        attempts += 1;
        throw new Error(`Falha persistente na tentativa ${attempts}`);
      },
      allowLiveLlm: true,
    });

    const result = await flavor.line('group_times', {
      scopeKey: '120363fail@g.us',
      conversation: 'Conversa que falhará',
    });

    assert.equal(attempts, 3, 'Deve ter esgotado as 3 tentativas');
    assert.equal(flavor.lastProvider('120363fail@g.us'), 'template');
    assert.match(result, /CAPA:/);
  } finally {
    if (prev !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prev;
    else process.env.FUN_DISABLE_LIVE_LLM = '1';
  }
});

test('news: composeEdition gera texto conciso para leitura em até 2 minutos (<= 2500 chars)', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 8, 23, 59, 30);

  for (let i = 1; i <= 5; i++) {
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: `m${i}`,
      authorJid: `autor${i % 2 + 1}@s.whatsapp.net`,
      text: `Mensagem ${i} do dia com assunto animado para debate`,
      now: now - (10 - i) * 1000,
    });
  }

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    getContactDisplayName: () => 'Autor',
    flavorService: {
      async line() {
        return [
          'CAPA: Título Curto e Provocativo',
          'INTRO: Abertura concisa com comentário afiado sobre as trapalhadas do grupo.',
          'COMENTARISTA: Parecer irônico e bem-humorado do especialista residente.',
          'DETALHES: ' + 'Fofoca detalhada porém sem enrolação. '.repeat(5),
          'FORESHADOW: Fecho cômico pro dia seguinte.',
        ].join('\n');
      },
      lastProvider: () => 'zen',
    },
  });

  const edition = await newsService.composeEdition(scope, {
    groupNewsEnabled: true,
    groupNewsMaxChars: 2500,
  }, now);

  assert.ok(edition);
  assert.ok(edition.text);
  assert.ok(
    edition.text.length <= 2500,
    `Edição deve ter no máximo 2500 caracteres para leitura em até 2 minutos, teve ${edition.text.length}`
  );
  assert.match(edition.text, /📰 \*THE GROUP TIMES\*/);
  assert.match(edition.text, /Título Curto e Provocativo/);
  assert.match(edition.text, /PARECER DO ESPECIALISTA/);
});

test('news: isGroupNewsWindow respeita horários fixos 23:58..00:05 em America/Sao_Paulo (incl. 00:00)', () => {
  const cfg = { worldTimezone: 'America/Sao_Paulo', groupNewsHour: 23, groupNewsMinute: 59 };
  // 2026-09-02 23:58..23:59 e 2026-09-03 00:00..00:05 em America/Sao_Paulo (UTC-3)
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 2, 58, 0), cfg), false, '23:58 deve ser false');
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 2, 59, 0), cfg), true, '23:59 deve ser true');
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 3, 0, 0), cfg), true, '00:00 deve ser true');
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 3, 2, 0), cfg), true, '00:02 deve ser true');
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 3, 4, 0), cfg), true, '00:04 deve ser true');
  assert.equal(isGroupNewsWindow(Date.UTC(2026, 8, 3, 3, 5, 0), cfg), false, '00:05 deve ser false');
});

test('news: tryPublish às 00:02 em America/Sao_Paulo inclui 22:05..23:59:59 do dia anterior e exclui 00:00..00:01', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

  // 2026-09-02 em America/Sao_Paulo (UTC-3)
  const msg2205 = Date.UTC(2026, 8, 3, 1, 5, 0);      // 2026-09-02 22:05:00-03:00
  const msg2358 = Date.UTC(2026, 8, 3, 2, 58, 0);     // 2026-09-02 23:58:00-03:00
  const msg235959 = Date.UTC(2026, 8, 3, 2, 59, 59);  // 2026-09-02 23:59:59-03:00
  // 2026-09-03 em America/Sao_Paulo (UTC-3)
  const msg0000 = Date.UTC(2026, 8, 3, 3, 0, 0);      // 2026-09-03 00:00:00-03:00
  const msg0001 = Date.UTC(2026, 8, 3, 3, 1, 0);      // 2026-09-03 00:01:00-03:00
  const publishAt0002 = Date.UTC(2026, 8, 3, 3, 2, 0); // 2026-09-03 00:02:00-03:00

  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'm2205', authorJid: 'ana@s.whatsapp.net', text: 'Fofoca das dez e cinco da noite.', now: msg2205 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'm2358', authorJid: 'bia@s.whatsapp.net', text: 'Quase meia-noite e o grupo pegando fogo.', now: msg2358 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'm235959', authorJid: 'ana@s.whatsapp.net', text: 'Último segundo do dia com revelação bombástica.', now: msg235959 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'm0000', authorJid: 'bia@s.whatsapp.net', text: 'Mensagem exata da meia-noite do dia seguinte.', now: msg0000 });
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'm0001', authorJid: 'ana@s.whatsapp.net', text: 'Mensagem de um minuto depois da meia-noite.', now: msg0001 });

  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
  });

  const cfg = {
    groupNewsEnabled: true,
    worldTimezone: 'America/Sao_Paulo',
    groupNewsHour: 23,
    groupNewsMinute: 59,
    groupNewsAudioEnabled: false,
    groupNewsCoverEnabled: false,
  };

  const published = await newsService.tryPublish(scope, cfg, publishAt0002);
  assert.equal(published.ok, true);
  assert.equal(published.newsDay, '2026-09-02');
  assert.equal(published.targetNow, Date.UTC(2026, 8, 3, 2, 59, 59, 999));
  assert.match(published.text, /2026-09-02 · quarta-feira/);
  assert.equal(published.messageCount, 3, 'Deve incluir exatamente as 3 mensagens do dia anterior');

  const edition = await newsService.composeEdition(scope, cfg, published.targetNow);
  const collectedTexts = edition.facts.messages.map((m) => m.text);
  assert.equal(collectedTexts.length, 3);
  assert.ok(collectedTexts.some((t) => t.includes('dez e cinco')));
  assert.ok(collectedTexts.some((t) => t.includes('Quase meia-noite')));
  assert.ok(collectedTexts.some((t) => t.includes('Último segundo')));
  assert.ok(!collectedTexts.some((t) => t.includes('dia seguinte')));
  assert.ok(!collectedTexts.some((t) => t.includes('um minuto depois')));
});

test('news: virada do dia preserva dedup already-today e idempotência do crédito durável do Destaque', async () => {
  const cfg = {
    groupNewsEnabled: true,
    worldTimezone: 'America/Sao_Paulo',
    groupNewsHour: 23,
    groupNewsMinute: 59,
    groupNewsAudioEnabled: false,
    groupNewsCoverEnabled: false,
    groupNewsSpotlightCoins: 50,
  };
  const at2359 = Date.UTC(2026, 8, 3, 2, 59, 30); // 2026-09-02 23:59:30-03:00
  const at0002 = Date.UTC(2026, 8, 3, 3, 2, 0);  // 2026-09-03 00:02:00-03:00

  // Parte 1: commit às 23:59 faz tryPublish às 00:02 retornar already-today
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'd1', authorJid: 'ana@s.whatsapp.net', text: 'Assunto longo que rendeu o dia inteiro sem parar.', now: at2359 - 5000 });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: () => 'Ana',
    });
    const first = await service.tryPublish(scope, cfg, at2359);
    assert.equal(first.ok, true);
    assert.equal(first.newsDay, '2026-09-02');
    const committed = service.commitEdition(scope, first, cfg, at2359);
    assert.equal(committed.ok, true);

    const retryAt0002 = await service.tryPublish(scope, cfg, at0002);
    assert.equal(retryAt0002.ok, false);
    assert.equal(retryAt0002.reason, 'already-today');
  }

  // Parte 2: crédito durável às 23:59 + falha em setNewsDay -> retry às 00:02 não duplica moedas
  {
    const scope = uniqueGroup();
    const realNewsRepo = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 's1', authorJid: '5511999990001@s.whatsapp.net', text: 'Frase marcante do dia para ganhar destaque merecido!', now: at2359 - 5000 });

    let creditCalls = 0;
    const coinCalls = [];
    const statsRepository = {
      addCoins({ userJid, scopeKey, amount, now, reason }) {
        creditCalls += 1;
        coinCalls.push({ userJid, scopeKey, amount, now, reason });
        return { ok: true, coins: 50 * creditCalls };
      },
    };
    const savedQuotes = [];
    const quoteQuizRepository = {
      saveTopQuote(payload) { savedQuotes.push(payload); },
      pruneOlderThan() {},
    };

    const failingMetaRepo = {
      ...realNewsRepo,
      setNewsDay() {
        throw new Error('falha simulada no setNewsDay');
      },
    };

    const service1 = createNewsService({
      newsRepository: failingMetaRepo,
      journalMessageRepository,
      snapshotRepository,
      statsRepository,
      quoteQuizRepository,
      getContactDisplayName: () => 'Ana',
    });
    const pub1 = await service1.tryPublish(scope, cfg, at2359);
    assert.equal(pub1.ok, true);
    const com1 = service1.commitEdition(scope, pub1, cfg, at2359);
    assert.equal(com1.ok, false);
    assert.equal(com1.reason, 'set-news-day-failed');
    assert.equal(creditCalls, 1);

    // Simula restart (nova instância) e retry às 00:02 com setNewsDay funcional
    const service2 = createNewsService({
      newsRepository: realNewsRepo,
      journalMessageRepository,
      snapshotRepository,
      statsRepository,
      quoteQuizRepository,
      getContactDisplayName: () => 'Ana',
    });
    const pub2 = await service2.tryPublish(scope, cfg, at0002);
    assert.equal(pub2.ok, true);
    assert.equal(pub2.newsDay, '2026-09-02');
    const com2 = service2.commitEdition(scope, pub2, cfg, at0002);
    assert.equal(com2.ok, true);
    assert.equal(creditCalls, 1, 'Não deve duplicar moedas no retry às 00:02');
    assert.equal(savedQuotes.at(-1)?.dayKey, '2026-09-02');
    assert.equal(savedQuotes.at(-1)?.now, Date.UTC(2026, 8, 3, 2, 59, 59, 999));
    assert.ok(snapshotRepository.getSnapshot(scope, '2026-09-02'));
  }
});

test('news: groupNewsHour=0 às 00:02 NÃO retrocede para o dia anterior', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

  const at0002 = Date.UTC(2026, 8, 3, 3, 2, 0); // 2026-09-03 00:02:00-03:00
  journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'g0', authorJid: 'ana@s.whatsapp.net', text: 'Mensagem logo após a meia-noite.', now: at0002 - 30_000 });

  const service = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    getContactDisplayName: () => 'Ana',
  });

  const published = await service.tryPublish(scope, {
    groupNewsEnabled: true,
    worldTimezone: 'America/Sao_Paulo',
    groupNewsHour: 0,
    groupNewsMinute: 0,
    groupNewsAudioEnabled: false,
    groupNewsCoverEnabled: false,
  }, at0002);

  assert.equal(published.ok, true);
  assert.equal(published.newsDay, '2026-09-03');
  assert.equal(published.targetNow, at0002);
  assert.equal(published.messageCount, 1);
});

test('news: dayBoundsInTimeZone e tryPublish tratam saltos e dobras de meia-noite em DST', async () => {
  const { dayBoundsInTimeZone } = await import('../fun/services/news/newsFacts.js');

  // 1) America/New_York: spring forward (23h) e fall back (25h) com endpoints UTC exatos
  const nySpring = dayBoundsInTimeZone(Date.UTC(2026, 2, 8, 15, 0, 0), 'America/New_York');
  assert.equal(nySpring.since, Date.UTC(2026, 2, 8, 5, 0, 0));
  assert.equal(nySpring.until, Date.UTC(2026, 2, 9, 4, 0, 0));
  assert.equal(nySpring.until - nySpring.since, 23 * 60 * 60_000);

  const nyFall = dayBoundsInTimeZone(Date.UTC(2026, 10, 1, 15, 0, 0), 'America/New_York');
  assert.equal(nyFall.since, Date.UTC(2026, 10, 1, 4, 0, 0));
  assert.equal(nyFall.until, Date.UTC(2026, 10, 2, 5, 0, 0));
  assert.equal(nyFall.until - nyFall.since, 25 * 60 * 60_000);

  // 2) Meia-noite inexistente: America/Havana (2026-03-08) e America/Sao_Paulo (2018-11-04)
  const havana = dayBoundsInTimeZone(Date.UTC(2026, 2, 8, 12, 0, 0), 'America/Havana');
  assert.equal(havana.since, Date.UTC(2026, 2, 8, 5, 0, 0));

  const sp2018Prev = dayBoundsInTimeZone(Date.UTC(2018, 10, 3, 15, 0, 0), 'America/Sao_Paulo');
  assert.equal(sp2018Prev.until, Date.UTC(2018, 10, 4, 3, 0, 0));
  const sp2018 = dayBoundsInTimeZone(Date.UTC(2018, 10, 4, 15, 0, 0), 'America/Sao_Paulo');
  assert.equal(sp2018.since, Date.UTC(2018, 10, 4, 3, 0, 0));

  // 3) Meia-noite inexistente: America/Santiago 2026-09-05 -> 2026-09-06 (salto 23:59:59 -> 01:00:00)
  const santiagoPrev = dayBoundsInTimeZone(Date.UTC(2026, 8, 5, 15, 0, 0), 'America/Santiago');
  assert.equal(santiagoPrev.until, Date.UTC(2026, 8, 6, 4, 0, 0));
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
    const msg2358Local = Date.UTC(2026, 8, 6, 3, 58, 0);
    const publish235930Local = Date.UTC(2026, 8, 6, 3, 59, 30);
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'scl1', authorJid: 'ana@s.whatsapp.net', text: 'Mensagem às 23:58 antes do salto de Santiago.', now: msg2358Local });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: () => 'Ana',
    });
    const pub = await service.tryPublish(scope, {
      groupNewsEnabled: true,
      worldTimezone: 'America/Santiago',
      groupNewsHour: 23,
      groupNewsMinute: 59,
      groupNewsAudioEnabled: false,
      groupNewsCoverEnabled: false,
    }, publish235930Local);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2026-09-05');
    assert.equal(pub.messageCount, 1);
  }

  // 4) Meia-noite repetida: Asia/Amman 2021-10-29 (00:00 em 21:00Z e 22:00Z)
  const amman = dayBoundsInTimeZone(Date.UTC(2021, 9, 29, 12, 0, 0), 'Asia/Amman');
  assert.equal(amman.since, Date.UTC(2021, 9, 28, 21, 0, 0));
  for (const publishAt of [Date.UTC(2021, 9, 28, 21, 2, 0), Date.UTC(2021, 9, 28, 22, 2, 0)]) {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'amm1', authorJid: 'ana@s.whatsapp.net', text: 'Fofoca antes da dobra de Amã.', now: Date.UTC(2021, 9, 28, 20, 30, 0) });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: () => 'Ana',
    });
    const pub = await service.tryPublish(scope, {
      groupNewsEnabled: true,
      worldTimezone: 'Asia/Amman',
      groupNewsHour: 23,
      groupNewsMinute: 59,
      groupNewsAudioEnabled: false,
      groupNewsCoverEnabled: false,
    }, publishAt);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2021-10-28');
    assert.equal(pub.targetNow, Date.UTC(2021, 9, 28, 20, 59, 59, 999));
    assert.equal(pub.messageCount, 1);
  }
});

test('news: data civil não monotônica (America/St_Johns 2009-11-01 e Antarctica/Casey 2010-03-04/05)', async () => {
  const { dayBoundsInTimeZone } = await import('../fun/services/news/newsFacts.js');

  // Antarctica/Casey 2010-03-04/05: garante invariante since <= now < until
  for (const ts of [
    Date.UTC(2010, 2, 4, 15, 0, 0),
    Date.UTC(2010, 2, 4, 16, 30, 0),
    Date.UTC(2010, 2, 4, 19, 0, 0),
  ]) {
    const b = dayBoundsInTimeZone(ts, 'Antarctica/Casey');
    assert.ok(b.since <= ts && ts < b.until, `Antarctica/Casey violou since <= now < until em ${new Date(ts).toISOString()}`);
  }

  // America/St_Johns 2009-11-01:
  // 02:30:00Z = 01/11 00:00, 02:31:00Z = 31/10 23:01, 03:30:00Z = 01/11 00:00
  const t023030 = Date.UTC(2009, 10, 1, 2, 30, 30);
  const t023200 = Date.UTC(2009, 10, 1, 2, 32, 0);
  const t033200 = Date.UTC(2009, 10, 1, 3, 32, 0);

  const b1 = dayBoundsInTimeZone(t023030, 'America/St_Johns');
  assert.equal(b1.since, Date.UTC(2009, 10, 1, 2, 30, 0));
  assert.ok(b1.since <= t023030 && t023030 < b1.until);

  const b2 = dayBoundsInTimeZone(t023200, 'America/St_Johns');
  assert.equal(b2.until, Date.UTC(2009, 10, 1, 3, 30, 0));
  assert.ok(b2.since <= t023200 && t023200 < b2.until);

  const b3 = dayBoundsInTimeZone(t033200, 'America/St_Johns');
  assert.equal(b3.since, Date.UTC(2009, 10, 1, 2, 30, 0));
  assert.ok(b3.since <= t033200 && t033200 < b3.until);

  const cfg = {
    groupNewsEnabled: true,
    worldTimezone: 'America/St_Johns',
    groupNewsHour: 23,
    groupNewsMinute: 59,
    groupNewsAudioEnabled: false,
    groupNewsCoverEnabled: false,
  };

  // Caso A: tryPublish às 02:30:30Z (primeira 00:00:30 de 01/11) + composeEdition direto
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'stj-prev', authorJid: 'ana@s.whatsapp.net', text: 'Fofoca de Halloween ainda em 31/10.', now: Date.UTC(2009, 10, 1, 2, 0, 0) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'stj-blip', authorJid: 'bia@s.whatsapp.net', text: 'Mensagem da primeira meia-noite de 01/11.', now: Date.UTC(2009, 10, 1, 2, 30, 10) });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });

    // composeEdition direto às 02:30:30Z inclui a mensagem de 02:30:10Z (01/11)
    const directEdition = await service.composeEdition(scope, cfg, t023030);
    assert.equal(directEdition.messageCount, 1);
    assert.ok(directEdition.facts.messages.some((m) => m.text.includes('primeira meia-noite')));

    // tryPublish às 02:30:30Z publica 2009-10-31 com targetNow <= now, excluindo 02:30:10Z
    const pub = await service.tryPublish(scope, cfg, t023030);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2009-10-31');
    assert.equal(pub.targetNow, Date.UTC(2009, 10, 1, 2, 29, 59, 999));
    assert.ok(pub.targetNow <= t023030);
    assert.equal(pub.messageCount, 1);

    const com = service.commitEdition(scope, pub, cfg, t023030);
    assert.equal(com.ok, true);
    const snap = snapshotRepository.getSnapshot(scope, '2009-10-31');
    assert.ok(snap && snap.createdAt <= t023030);
  }

  // Caso B: tryPublish às 03:32:00Z (segunda 00:02 de 01/11) exclui 02:30:10Z e inclui hora repetida 02:35Z
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'stj-oct1', authorJid: 'ana@s.whatsapp.net', text: 'Fofoca normal de 31/10.', now: Date.UTC(2009, 10, 1, 2, 0, 0) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'stj-nov-blip', authorJid: 'bia@s.whatsapp.net', text: 'Intrusa da primeira meia-noite de 01/11.', now: Date.UTC(2009, 10, 1, 2, 30, 10) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'stj-oct-rep', authorJid: 'ana@s.whatsapp.net', text: 'Fofoca da hora repetida de 31/10.', now: Date.UTC(2009, 10, 1, 2, 35, 0) });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });

    const pub = await service.tryPublish(scope, cfg, t033200);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2009-10-31');
    assert.equal(pub.targetNow, Date.UTC(2009, 10, 1, 3, 29, 59, 999));
    assert.ok(pub.targetNow <= t033200);
    assert.equal(pub.messageCount, 2, 'Deve incluir as 2 mensagens de 31/10 e excluir a intrusa de 01/11');

    const edition = await service.composeEdition(scope, cfg, pub.targetNow);
    const texts = edition.facts.messages.map((m) => m.text);
    assert.ok(texts.some((t) => t.includes('Fofoca normal')));
    assert.ok(texts.some((t) => t.includes('hora repetida')));
    assert.ok(!texts.some((t) => t.includes('Intrusa')));
  }

  // Caso C (AR-003): 51 intrusas de 01/11 em 02:30:10..40Z + 1 válida de 31/10 em 02:35Z com readLimit=50
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    for (let i = 0; i < 51; i += 1) {
      journalMessageRepository.recordMessage({
        scopeKey: scope,
        messageId: `ar003-intr-${i}`,
        authorJid: 'bia@s.whatsapp.net',
        text: `Intrusa ${i} da primeira meia-noite de 01/11.`,
        now: Date.UTC(2009, 10, 1, 2, 30, 10) + i * 500,
      });
    }
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: 'ar003-valid',
      authorJid: 'ana@s.whatsapp.net',
      text: 'Única mensagem válida de 31/10 na hora repetida.',
      now: Date.UTC(2009, 10, 1, 2, 35, 0),
    });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });

    const cfgLimit50 = { ...cfg, groupNewsMessageReadLimit: 50 };
    const pub = await service.tryPublish(scope, cfgLimit50, t033200);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2009-10-31');
    assert.equal(pub.messageCount, 1);

    const edition = await service.composeEdition(scope, cfgLimit50, pub.targetNow);
    assert.equal(edition.facts.quiet, true);
    assert.equal(edition.facts.totalMessageCount, 1);
    assert.equal(edition.facts.messages.length, 1);
    assert.ok(edition.facts.messages[0].text.includes('Única mensagem válida'));
    assert.ok(!edition.facts.messages.some((m) => m.text.includes('Intrusa')));

    const com = service.commitEdition(scope, pub, cfgLimit50, t033200);
    assert.equal(com.ok, true);
    const snap = snapshotRepository.getSnapshot(scope, '2009-10-31');
    assert.equal(snap.payload.totalMessageCount, 1);
  }

  // Caso D (QA-003): 55 msgs de 31/10 antes de 02:30Z + 1 intrusa em 02:30:10Z + 1 válida em 02:35Z com readLimit=50
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    for (let i = 0; i < 55; i += 1) {
      journalMessageRepository.recordMessage({
        scopeKey: scope,
        messageId: `qa003-oct-${i}`,
        authorJid: 'ana@s.whatsapp.net',
        text: `Fofoca ${i} de 31/10 antes da transição.`,
        now: Date.UTC(2009, 10, 1, 1, 0, 0) + i * 1000,
      });
    }
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: 'qa003-intr',
      authorJid: 'bia@s.whatsapp.net',
      text: 'Intrusa solitária da primeira meia-noite de 01/11.',
      now: Date.UTC(2009, 10, 1, 2, 30, 10),
    });
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: 'qa003-oct-rep',
      authorJid: 'ana@s.whatsapp.net',
      text: 'Fofoca válida da hora repetida às 02:35Z.',
      now: Date.UTC(2009, 10, 1, 2, 35, 0),
    });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });

    const cfgLimit50 = { ...cfg, groupNewsMessageReadLimit: 50 };
    const pub = await service.tryPublish(scope, cfgLimit50, t033200);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2009-10-31');
    assert.equal(pub.messageCount, 56, 'Deve contar exatamente as 56 mensagens de 31/10 sem a intrusa');

    const edition = await service.composeEdition(scope, cfgLimit50, pub.targetNow);
    assert.equal(edition.facts.totalMessageCount, 56);
    assert.ok(!edition.facts.messages.some((m) => m.text.includes('Intrusa')));
    assert.ok(edition.facts.messages.some((m) => m.text.includes('02:35Z')));
  }
});

test('news: AR-004 partição exata por transições de offset (Pacific/Guam 1969, Goose_Bay 2010, Casey 2010)', async () => {
  const { daySegmentsInTimeZone } = await import('../fun/services/news/newsFacts.js');

  // 1) Pacific/Guam 1969-01-26: segmentos exatos independente do instante now no dia
  const expectedGuam = [
    { since: Date.UTC(1969, 0, 25, 13, 0, 0), until: Date.UTC(1969, 0, 25, 13, 1, 0) },
    { since: Date.UTC(1969, 0, 25, 14, 0, 0), until: Date.UTC(1969, 0, 26, 14, 0, 0) },
  ];
  for (const ts of [
    Date.UTC(1969, 0, 25, 13, 0, 30),
    Date.UTC(1969, 0, 25, 20, 1, 0),
    Date.UTC(1969, 0, 26, 13, 59, 0),
  ]) {
    assert.deepEqual(daySegmentsInTimeZone(ts, 'Pacific/Guam'), expectedGuam);
  }

  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'guam-v1', authorJid: 'ana@s.whatsapp.net', text: 'Mensagem válida do blip em Guam.', now: Date.UTC(1969, 0, 25, 13, 0, 30) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'guam-i1', authorJid: 'bia@s.whatsapp.net', text: 'Intrusa 1 de 25/01 na lacuna.', now: Date.UTC(1969, 0, 25, 13, 10, 0) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'guam-i2', authorJid: 'bia@s.whatsapp.net', text: 'Intrusa 2 de 25/01 na lacuna.', now: Date.UTC(1969, 0, 25, 13, 45, 0) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'guam-v2', authorJid: 'ana@s.whatsapp.net', text: 'Mensagem válida das 06:00 em Guam.', now: Date.UTC(1969, 0, 25, 20, 0, 0) });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });
    const pub = await service.tryPublish(scope, {
      groupNewsEnabled: true,
      worldTimezone: 'Pacific/Guam',
      groupNewsHour: 6,
      groupNewsMinute: 1,
      groupNewsAudioEnabled: false,
      groupNewsCoverEnabled: false,
    }, Date.UTC(1969, 0, 25, 20, 1, 0));
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '1969-01-26');
    assert.equal(pub.messageCount, 2);
  }

  // 2) America/Goose_Bay 2010-11-07: segmentos idênticos às 10:01Z e 10:02Z e coleta sem intrusas de 06/11
  const goose1001 = Date.UTC(2010, 10, 7, 10, 1, 0);
  const goose1002 = Date.UTC(2010, 10, 7, 10, 2, 0);
  assert.deepEqual(
    daySegmentsInTimeZone(goose1001, 'America/Goose_Bay'),
    daySegmentsInTimeZone(goose1002, 'America/Goose_Bay')
  );
  {
    const scope = uniqueGroup();
    const newsRepository = createFunNewsRepository({ getDatabase: getDb });
    const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
    const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });

    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'gb-v1', authorJid: 'ana@s.whatsapp.net', text: 'Válida no blip de Goose Bay.', now: Date.UTC(2010, 10, 7, 3, 0, 30) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'gb-i1', authorJid: 'bia@s.whatsapp.net', text: 'Intrusa de 06/11 na lacuna.', now: Date.UTC(2010, 10, 7, 3, 30, 0) });
    journalMessageRepository.recordMessage({ scopeKey: scope, messageId: 'gb-v2', authorJid: 'ana@s.whatsapp.net', text: 'Válida às 06:00 em Goose Bay.', now: Date.UTC(2010, 10, 7, 10, 0, 0) });

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => ({ 'ana@s.whatsapp.net': 'Ana', 'bia@s.whatsapp.net': 'Bia' })[jid],
    });
    const pub = await service.tryPublish(scope, {
      groupNewsEnabled: true,
      worldTimezone: 'America/Goose_Bay',
      groupNewsHour: 6,
      groupNewsMinute: 1,
      groupNewsAudioEnabled: false,
      groupNewsCoverEnabled: false,
    }, goose1001);
    assert.equal(pub.ok, true);
    assert.equal(pub.newsDay, '2010-11-07');
    assert.equal(pub.messageCount, 2);
  }

  // 3) Antarctica/Casey 2010-03-04 às 2010-03-03T15:00Z
  assert.deepEqual(
    daySegmentsInTimeZone(Date.UTC(2010, 2, 3, 15, 0, 0), 'Antarctica/Casey'),
    [
      { since: Date.UTC(2010, 2, 3, 13, 0, 0), until: Date.UTC(2010, 2, 4, 13, 0, 0) },
      { since: Date.UTC(2010, 2, 4, 15, 0, 0), until: Date.UTC(2010, 2, 4, 16, 0, 0) },
    ]
  );
});



