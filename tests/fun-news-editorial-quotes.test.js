import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';

import { initDb } from '../db/index.js';
import { getDb } from '../db/context.js';
import { createFunNewsRepository } from '../fun/db/funNewsRepository.js';
import { createFunJournalMessageRepository } from '../fun/db/funJournalMessageRepository.js';
import { createFunSnapshotRepository } from '../fun/db/funSnapshotRepository.js';
import { createFunNewsQuoteQuizRepository } from '../fun/db/funNewsQuoteQuizRepository.js';
import { createNewsService } from '../fun/services/newsService.js';
import {
  collectDayConversation,
  resolveEditorialQuotes,
  sanitizeJournalLore,
  selectEditorialQuotes,
} from '../fun/services/news/newsFacts.js';
import { parseConversationEdition } from '../fun/services/news/newsLlm.js';
import { renderEdition } from '../fun/services/news/newsRender.js';
import { createFlavorService } from '../fun/llm/flavorService.js';
import { resolveFunConfig } from '../fun/config.js';
import { buildFactTemporalContext, formatDatedFact } from '../fun/utils/factTemporalContext.js';
import { createIdentityMap } from '../fun/utils/identity.js';

await initDb();

function uniqueGroup() {
  return `120363${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 90 + 10)}@g.us`;
}

function message(overrides = {}) {
  return {
    messageId: overrides.messageId || `m-${Math.random().toString(36).slice(2, 8)}`,
    source: 'human',
    authorJid: 'ana@s.whatsapp.net',
    name: 'Ana',
    text: '',
    occurredAt: Date.now(),
    mentionedJids: [],
    ...overrides,
  };
}

const NAMES = {
  'ana@s.whatsapp.net': 'Ana',
  'bia@s.whatsapp.net': 'Bia',
  '174994885714120@lid': 'Rafa',
};

test('editorial pool: curadoria rejeita lixo e admite frase curta não trivial', () => {
  const messages = [
    message({ messageId: 'a', text: 'Ele mentiu na minha cara', occurredAt: 10 }),
    message({ messageId: 'b', text: 'kkkkkkkkkkkkkkk' }),
    message({ messageId: 'c', text: 'sim' }),
    message({ messageId: 'd', text: 'e agora' }),
    message({ messageId: 'e', text: 'https://wa.me/5511999990001' }),
    message({ messageId: 'f', text: 'olha isso https://exemplo.com/noticia' }),
    message({
      messageId: 'g',
      authorJid: 'bia@s.whatsapp.net',
      name: 'Bia',
      text: 'Olha o vídeo https://exemplo.com/noticia que eu comentei ontem sobre o churrasco',
    }),
    message({ messageId: 'h', text: 'Só o print https://wa.me/5511999990001 da conversa de ontem à noite' }),
    message({ messageId: 'i', text: 'meu CPF é 123.456.789-10 e ninguém resolve nada aqui' }),
    message({ messageId: 'j', text: '@5511999990001' }),
    message({
      messageId: 'k',
      authorJid: '174994885714120@lid',
      name: 'Rafa',
      text: 'olha @174994885714120 que disse isso ontem sobre o churrasco',
      mentionedJids: ['174994885714120@lid'],
    }),
    message({ messageId: 'l', source: 'bot', text: 'mensagem do bot com bastante conteúdo elegível' }),
  ];

  const quotes = selectEditorialQuotes(messages, { getContactDisplayName: (jid) => NAMES[jid] });
  const texts = quotes.map((quote) => quote.text);

  assert.ok(texts.includes('Ele mentiu na minha cara'), 'frase curta não trivial passa');
  assert.ok(
    texts.includes('olha Rafa que disse isso ontem sobre o churrasco'),
    'menção embutida vira nome legível (sem JID/@número)'
  );
  assert.ok(
    texts.includes('Olha o vídeo https://exemplo.com/noticia que eu comentei ontem sobre o churrasco'),
    'link sem identificador em frase substantiva é aceito'
  );

  assert.ok(!texts.some((text) => /^k+$/i.test(text)), 'risada pura não é citação');
  assert.ok(!texts.includes('sim'), 'resposta trivial não é citação');
  assert.ok(!texts.some((text) => text.includes('wa.me')), 'link com identificador/curto é rejeitado');
  assert.ok(!texts.some((text) => /@\d{8,20}/.test(text)), 'identificador cru nunca entra no quadro');
  assert.ok(!texts.some((text) => /123\.456\.789-10/.test(text)), 'dado sensível é rejeitado');
  assert.ok(!texts.some((text) => text.includes('mensagem do bot')), 'bot nunca entra no pool editorial');
  assert.ok(!texts.some((text) => text.startsWith('olha isso')), 'link solto não vira citação');

  // Determinístico e estável
  const again = selectEditorialQuotes(messages, { getContactDisplayName: (jid) => NAMES[jid] });
  assert.deepEqual(again.map((quote) => quote.messageId), quotes.map((quote) => quote.messageId));

  // Uma por autor: a segunda frase da Ana não duplica a pessoa.
  const twoFromSameAuthor = [
    message({ messageId: 'x1', text: 'Ele mentiu na minha cara' }),
    message({ messageId: 'x2', text: 'E ainda pediu desculpas de um jeito esquisito' }),
  ];
  assert.equal(selectEditorialQuotes(twoFromSameAuthor).length, 1);
});

test('editorial pool: frase curta realmente não trivial passa; assinatura numérica/JID cru é vetada', () => {
  // "Virou ata." tem 10 chars e só 2 palavras de conteúdo: é curta de verdade,
  // não uma frase de 24 chars. Precisa passar mesmo assim.
  const shortNonTrivial = [message({ messageId: 'v1', text: 'Virou ata.' })];
  assert.deepEqual(
    selectEditorialQuotes(shortNonTrivial).map((quote) => quote.text),
    ['Virou ata.']
  );

  // `nameFor` cai no local part quando falta nome de contato: número puro nunca
  // vira autor do quadro (nem no ranking, nem no fallback).
  const numericAuthor = [
    message({
      messageId: 'n1',
      authorJid: '5511999990001@s.whatsapp.net',
      name: '5511999990001',
      text: 'Frase com conteúdo suficiente para o quadro editorial',
    }),
  ];
  assert.deepEqual(selectEditorialQuotes(numericAuthor), []);
  assert.deepEqual(
    selectEditorialQuotes(numericAuthor, { getContactDisplayName: () => '5511999990001' }),
    []
  );
});

test('editorial pool: risada longa seguida de comentário é avaliada sem bloquear a seleção', () => {
  const laughter = 'k'.repeat(120);
  const comment = `${laughter} virou ata`;
  const messages = [
    message({ messageId: 'laugh', text: `${laughter} kkk` }),
    message({ messageId: 'comment', text: comment }),
  ];

  // O prazo do VM interrompe a regex se o filtro voltar a travar de forma síncrona.
  const quotes = runInNewContext('selectEditorialQuotes(messages)', { selectEditorialQuotes, messages }, {
    timeout: 1000,
  });
  assert.deepEqual(quotes.map((quote) => quote.text), [comment]);
});

test('editorial pool: dupla canônica nome+frase de JIDs distintos sai antes do 1-por-autor e do top-N', () => {
  const duplicated = 'Frase idêntica dita pelas duas Anas hoje';
  const messages = [
    message({ messageId: 'd1', authorJid: 'ana1@s.whatsapp.net', name: 'Ana', text: duplicated, occurredAt: 1 }),
    message({ messageId: 'd2', authorJid: 'ana2@s.whatsapp.net', name: 'Ana', text: duplicated, occurredAt: 2 }),
    // Alternativa exclusiva da ana1: entra porque a dupla ambígua foi suprimida
    // ANTES do top-N (a duplicada seria a primeira do ranking).
    message({
      messageId: 'd3',
      authorJid: 'ana1@s.whatsapp.net',
      name: 'Ana',
      text: 'Alternativa exclusiva da Ana sobre o churrasco',
      occurredAt: 3,
    }),
    message({
      messageId: 'd4',
      authorJid: 'bia@s.whatsapp.net',
      name: 'Bia',
      text: 'Ninguém aqui tem paz, só prints e constrangimento!',
      occurredAt: 4,
    }),
  ];

  const quotes = selectEditorialQuotes(messages);
  const texts = quotes.map((quote) => quote.text);
  assert.ok(!texts.includes(duplicated), 'dupla ambígua não pode ser escolhida como se fosse de uma pessoa');
  assert.ok(texts.includes('Alternativa exclusiva da Ana sobre o churrasco'));
  assert.ok(texts.includes('Ninguém aqui tem paz, só prints e constrangimento!'));
  assert.equal(quotes.filter((quote) => quote.authorJid === 'ana1@s.whatsapp.net').length, 1);
});

test('editorial pool: PN no texto vira nome via metadata e o autor é canonicalizado (LID)', () => {
  // Runtime grava só o canonical em mentionedJids, mas o texto mantém @PN.
  const identityMap = createIdentityMap();
  identityMap.remember('174994885714120@lid', '5511999990001@s.whatsapp.net');
  const display = { ...NAMES, '5511999990001@s.whatsapp.net': 'Rafa' };

  const quotes = selectEditorialQuotes(
    [
      message({
        messageId: 'p1',
        authorJid: '5511999990001@s.whatsapp.net',
        name: 'Rafa',
        text: 'olha @5511999990001 que disse isso ontem sobre o churrasco',
        mentionedJids: ['174994885714120@lid'],
      }),
    ],
    { getContactDisplayName: (jid) => display[jid], identityMap }
  );

  assert.equal(quotes.length, 1);
  assert.match(quotes[0].text, /olha Rafa que disse isso ontem/);
  assert.ok(!/@\d{8,20}/.test(quotes[0].text), 'nenhum @número sobrevive no quadro');
  assert.equal(quotes[0].redactedMentions, true, 'troca por nome é representação editorial sinalizada');
  assert.equal(quotes[0].authorJid, '174994885714120@lid', 'autor editorial canonicalizado antes de dedupe');

  // Sem metadata que comprove o alias, @número continua rejeitado.
  const withoutMetadata = selectEditorialQuotes(
    [
      message({
        messageId: 'p2',
        text: 'olha @5511999990002 que disse isso ontem sobre o churrasco',
      }),
    ],
    { getContactDisplayName: (jid) => display[jid] }
  );
  assert.deepEqual(withoutMetadata, []);
});

test('editorial pool: @PN só vira nome com alias ATESTADO na própria mensagem (sem fallback global)', () => {
  const pnJid = '5511999990001@s.whatsapp.net';
  const lidJid = '174994885714120@lid';
  const display = { ...NAMES, [pnJid]: 'Rafa' };
  const base = {
    authorJid: pnJid,
    name: 'Rafa',
    text: 'olha @5511999990001 que disse isso ontem sobre o churrasco',
  };

  // (a) metadata comprova o LID desta mensagem → passa e canonicaliza o autor.
  const proven = createIdentityMap();
  proven.remember(lidJid, pnJid);
  const attested = selectEditorialQuotes([message({ ...base, messageId: 'p1', mentionedJids: [lidJid] })], {
    getContactDisplayName: (jid) => display[jid],
    identityMap: proven,
  });
  assert.equal(attested.length, 1);
  assert.match(attested[0].text, /olha Rafa que disse/);
  assert.equal(attested[0].authorJid, lidJid);

  // (b) metadata vazia: contato global conhece o PN, mas a mensagem não atesta
  // o alias → a fala cai (nada de resolver dígito livre contra identityMap).
  const emptyMap = createIdentityMap();
  assert.deepEqual(
    selectEditorialQuotes([message({ ...base, messageId: 'p2', mentionedJids: [lidJid] })], {
      getContactDisplayName: (jid) => display[jid],
      identityMap: emptyMap,
    }),
    []
  );

  // Também sem `mentionedJids` nenhum, mesmo com metadata global completa.
  assert.deepEqual(
    selectEditorialQuotes([message({ ...base, messageId: 'p3', mentionedJids: [] })], {
      getContactDisplayName: (jid) => display[jid],
      identityMap: proven,
    }),
    []
  );

  // (c) a mensagem menciona o LID de OUTRA pessoa → o @PN do Rafa não casa.
  const otherPerson = createIdentityMap();
  const otherLid = '999888777666555@lid';
  otherPerson.remember(otherLid, '5511988887777@s.whatsapp.net');
  assert.deepEqual(
    selectEditorialQuotes([message({ ...base, messageId: 'p4', mentionedJids: [otherLid] })], {
      getContactDisplayName: (jid) => ({ ...display, [otherLid]: 'Outra Pessoa' })[jid],
      identityMap: otherPerson,
    }),
    []
  );
});

test('editorial pool: campo ausente tem compatibilidade defensiva; campo vazio não reintroduz legado', () => {
  const legacy = [{ name: 'Ana', text: 'Frase legada autorizada' }];
  assert.deepEqual(resolveEditorialQuotes({ quotes: legacy }), legacy);
  assert.deepEqual(resolveEditorialQuotes({ editorialQuotes: [], quotes: legacy }), []);
  assert.deepEqual(resolveEditorialQuotes({}), []);
});

test('editorial pool: parser valida par autor+frase, usa texto canônico e rejeita invenção/ID cru', () => {
  const conversation = {
    messages: [{ name: 'Ana' }, { name: 'Bia' }],
    editorialQuotes: [
      { name: 'Ana', authorJid: 'ana@s.whatsapp.net', text: 'Eu avisei, mas ninguém escutou!' },
      { name: 'Ana', authorJid: 'ana@s.whatsapp.net', text: 'Segunda frase da mesma pessoa.' },
    ],
  };

  const raw = [
    'CAPA: Manchete',
    'INTRO: Intro da edição com duas frases curtas. E mais uma.',
    'DETALHES: Corpo da apuração com contexto suficiente.',
    'CITACOES: Ana: “Eu avisei, mas ninguém escutou!”',
    'FECHO: Fecho curto.',
  ].join('\n');
  const parsed = parseConversationEdition(raw, conversation);
  assert.equal(
    parsed.citacoes,
    'Ana: “Eu avisei, mas ninguém escutou!”',
    'grafia/pontuação canônica da fonte'
  );

  // Caixa e espaços são tolerados; o texto publicado volta ao canônico.
  const caseOnly = parseConversationEdition(
    raw.replace('Ana: “Eu avisei, mas ninguém escutou!”', 'ANA:   “eu avisei, mas ninguém escutou!”'),
    conversation
  );
  assert.equal(caseOnly.citacoes, 'Ana: “Eu avisei, mas ninguém escutou!”');

  // Pontuação NÃO é tolerada: "Não espera." não casa "Não, espera.".
  const punctuationConversation = {
    messages: [{ name: 'Bia' }],
    editorialQuotes: [{ name: 'Bia', authorJid: 'bia@s.whatsapp.net', text: 'Não espera.' }],
  };
  const punctuationBleed = parseConversationEdition(
    [
      'CAPA: Manchete',
      'INTRO: Intro da edição com duas frases curtas. E mais uma.',
      'DETALHES: Corpo da apuração com contexto suficiente.',
      'CITACOES: Bia: “Não, espera.”',
      'FECHO: Fecho curto.',
    ].join('\n'),
    punctuationConversation
  );
  assert.equal(punctuationBleed.citacoes, '', 'vírgula interna muda o texto-fonte e deve reprovar');

  // Invenção: frase que não existe na fonte não passa.
  const invented = parseConversationEdition(
    raw.replace('Eu avisei, mas ninguém escutou!', 'Ele jurou que nunca mais faz isso'),
    conversation
  );
  assert.equal(invented.citacoes, '');

  // Atribuidor cru (@número) não passa, mesmo com a frase correta.
  const rawId = parseConversationEdition(
    raw.replace('CITACOES: Ana:', 'CITACOES: @5511999990001:'),
    conversation
  );
  assert.equal(rawId.citacoes, '');

  // Sobrenome/"alias" por prefixo não é aceito: só o nome canônico exibível.
  const surname = parseConversationEdition(
    raw.replace('CITACOES: Ana:', 'CITACOES: Ana Paula:'),
    conversation
  );
  assert.equal(surname.citacoes, '');

  // Wrapper/caixa: negrito e maiúsculas são tolerados.
  const wrapper = parseConversationEdition(
    raw.replace('CITACOES: Ana:', 'CITACOES: **ANA**:'),
    conversation
  );
  assert.match(wrapper.citacoes, /Ana: “Eu avisei, mas ninguém escutou!”/);
});

test('editorial pool: saída LLM é validada com no máximo 2 citações (fallback pode usar 3)', () => {
  const conversation = {
    messages: [{ name: 'Ana' }, { name: 'Bia' }, { name: 'Caio' }],
    editorialQuotes: [
      { name: 'Ana', authorJid: 'ana@s.whatsapp.net', text: 'Primeira frase autorizada do dia' },
      { name: 'Bia', authorJid: 'bia@s.whatsapp.net', text: 'Segunda frase autorizada do dia' },
      { name: 'Caio', authorJid: 'caio@s.whatsapp.net', text: 'Terceira frase autorizada do dia' },
    ],
  };
  const raw = [
    'CAPA: Manchete',
    'INTRO: Intro da edição com duas frases curtas. E mais uma.',
    'DETALHES: Corpo da apuração com contexto suficiente.',
    'CITACOES: Ana: “Primeira frase autorizada do dia”',
    'Bia: “Segunda frase autorizada do dia”',
    'Caio: “Terceira frase autorizada do dia”',
    'FECHO: Fecho curto.',
  ].join('\n');
  const lines = parseConversationEdition(raw, conversation).citacoes.split('\n');
  assert.equal(lines.length, 2, 'prompt pede 2 e o parser valida no máximo 2');

  // Fallback determinístico segue podendo exibir até 3.
  const text = renderEdition(
    {
      mood: 'conversado',
      timeline: [{ hour: '10:00', messageCount: 5, participants: ['Ana'], sample: [] }],
      editorialQuotes: conversation.editorialQuotes,
    },
    null,
    { dayLabel: '2026-09-02' }
  );
  assert.equal(text.split('\n').filter((line) => line.startsWith('• ')).length, 3);
});

test('editorial pool: mesma dupla atribuída a dois JIDs é ambígua; colisão de primeiro nome não descarta a pessoa', () => {
  const ambiguous = {
    messages: [{ name: 'Ana' }],
    editorialQuotes: [
      { name: 'Ana', authorJid: 'ana1@s.whatsapp.net', text: 'Frase idêntica dita igual' },
      { name: 'Ana', authorJid: 'ana2@s.whatsapp.net', text: 'Frase idêntica dita igual' },
    ],
  };
  const rawAmbiguous = [
    'CAPA: Manchete',
    'INTRO: Intro da edição com duas frases curtas. E mais uma.',
    'DETALHES: Corpo da apuração com contexto suficiente.',
    'CITACOES: Ana: “Frase idêntica dita igual”',
    'FECHO: Fecho curto.',
  ].join('\n');
  assert.equal(parseConversationEdition(rawAmbiguous, ambiguous).citacoes, '');

  // Mesmo primeiro nome, frases distintas: cada par resolve para um JID só.
  const collision = {
    messages: [{ name: 'Ana' }],
    editorialQuotes: [
      { name: 'Ana', authorJid: 'ana1@s.whatsapp.net', text: 'Primeira Ana falou desta forma hoje' },
      { name: 'Ana', authorJid: 'ana2@s.whatsapp.net', text: 'Segunda Ana falou de outro jeito hoje' },
    ],
  };
  const parsed = parseConversationEdition(
    rawAmbiguous.replace('Frase idêntica dita igual', 'Segunda Ana falou de outro jeito hoje'),
    collision
  );
  assert.match(parsed.citacoes, /Segunda Ana falou de outro jeito hoje/);
});

test('render: LLM válido sem citações não exibe quadro; sem LLM o fallback usa o pool editorial', () => {
  const conversation = {
    mood: 'conversado',
    timeline: [{ hour: '10:00–12:00', messageCount: 5, participants: ['Ana'], sample: [] }],
    quotes: [{ name: 'Bia', text: 'Frase legada que NÃO deve aparecer' }],
    editorialQuotes: [{ name: 'Ana', text: 'Frase curada que pode aparecer' }],
  };

  const llmWithoutQuotes = renderEdition(conversation, {
    capa: 'Manchete',
    intro: 'Intro com contexto suficiente.',
    detalhes: 'Detalhes com contexto suficiente.',
    foreshadow: 'Fecho curto.',
  });
  assert.doesNotMatch(llmWithoutQuotes, /FRASES PARA O ARQUIVO/);
  assert.doesNotMatch(llmWithoutQuotes, /Frase legada/);

  const llmEmptyQuotes = renderEdition(
    conversation,
    { capa: 'Manchete', intro: 'Intro com contexto suficiente.', detalhes: 'Detalhes ok.', foreshadow: 'Fim.', citacoes: '' }
  );
  assert.doesNotMatch(llmEmptyQuotes, /FRASES PARA O ARQUIVO/);

  const fallback = renderEdition(conversation, null, { dayLabel: '2026-09-02' });
  assert.match(fallback, /Ana: “Frase curada que pode aparecer”/);
  assert.doesNotMatch(fallback, /Frase legada/);

  // Campo presente e vazio nunca reintroduz o legado.
  const emptyEditorial = renderEdition(
    { ...conversation, editorialQuotes: [] },
    null,
    { dayLabel: '2026-09-02' }
  );
  assert.doesNotMatch(emptyEditorial, /FRASES PARA O ARQUIVO/);
});

test('render: budget remove citações inteiras e preserva o fecho', () => {
  const conversation = {
    mood: 'conversado',
    timeline: [{ hour: '10:00', messageCount: 5, participants: ['Ana'], sample: [] }],
    editorialQuotes: [],
  };
  const llmBits = {
    capa: 'a'.repeat(160),
    intro: 'b'.repeat(650),
    comentarista: 'c'.repeat(500),
    detalhes: 'd'.repeat(400),
    citacoes: [
      `Ana: “${'x'.repeat(200)}”`,
      `Bia: “${'y'.repeat(200)}”`,
      `Caio: “${'z'.repeat(200)}”`,
    ].join('\n'),
    foreshadow: 'Fecho inteiro que precisa sobreviver ao corte',
  };
  const text = renderEdition(conversation, llmBits, { maxChars: 2000, dayLabel: '2026-09-02' });
  assert.ok(text.length <= 2000);
  assert.match(text, /Fecho inteiro que precisa sobreviver ao corte/);
  assert.doesNotMatch(text, /FRASES PARA O ARQUIVO/);
  // Nenhuma linha de citação pode sair pela metade.
  for (const line of text.split('\n').filter((entry) => entry.startsWith('• '))) {
    assert.ok(line.endsWith('”'), `citação parcial detectada: ${line.slice(0, 40)}`);
  }
});

test('R2: fala curta vence no pool editorial mas Destaque/quiz/coins seguem o pool legado', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const quizRepository = createFunNewsQuoteQuizRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 2, 23, 59, 30);

  // Ana: fala curta e densa — vence no pool editorial, score legado baixo.
  // Bia: frase longa com exclamação — score legado alto, score editorial menor.
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'ana-1',
    authorJid: 'ana@s.whatsapp.net',
    text: 'Mentira covardia desculpa esfarrapada generalizada',
    now: now - 4000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'bia-1',
    authorJid: 'bia@s.whatsapp.net',
    text: 'Ninguém aqui tem paz, só prints e constrangimento!',
    now: now - 3000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'ana-2',
    authorJid: 'ana@s.whatsapp.net',
    text: 'Tá bom, deixa passar',
    now: now - 2000,
  });
  journalMessageRepository.recordMessage({
    scopeKey: scope,
    messageId: 'bia-2',
    authorJid: 'bia@s.whatsapp.net',
    text: 'Beleza, então se preparem pra ver!',
    now: now - 1000,
  });

  const conversation = collectDayConversation({
    scopeKey: scope,
    now,
    timeZone: 'UTC',
    deps: { journalMessageRepository, snapshotRepository },
    getContactDisplayName: (jid) => NAMES[jid],
  });

  // Política preservada: `quotes` continua na ordem e nos dados de antes.
  assert.equal(conversation.quotes[0].authorJid, 'bia@s.whatsapp.net');
  assert.equal(conversation.quotes[0].text, 'Ninguém aqui tem paz, só prints e constrangimento!');
  // Pool editorial é outro: a fala curta da Ana entra (e vence no score editorial).
  const editorialTop = conversation.editorialQuotes[0];
  assert.equal(editorialTop.authorJid, 'ana@s.whatsapp.net');
  assert.equal(editorialTop.text, 'Mentira covardia desculpa esfarrapada generalizada');
  // A frase longa da Bia também está no pool editorial (é a melhor dela), mas
  // legado/Destaque/quiz seguem usando a `quotes` de sempre.
  assert.ok(
    conversation.editorialQuotes.some(
      (quote) => quote.text === 'Ninguém aqui tem paz, só prints e constrangimento!'
    )
  );

  const coinCredits = [];
  const statsRepository = {
    addCoins: (args) => {
      coinCredits.push(args);
      return { ok: true, balance: args.amount };
    },
  };
  const newsService = createNewsService({
    newsRepository,
    journalMessageRepository,
    snapshotRepository,
    quoteQuizRepository: quizRepository,
    statsRepository,
    getContactDisplayName: (jid) => NAMES[jid],
    flavorService: null,
  });
  const config = {
    groupNewsEnabled: true,
    worldTimezone: 'UTC',
    groupNewsHour: 23,
    groupNewsMinute: 59,
    groupNewsSpotlightCoins: 25,
  };
  const published = await newsService.tryPublish(scope, config, now);
  assert.equal(published.ok, true);
  assert.match(published.text, /Ana: “Mentira covardia desculpa esfarrapada generalizada”/);
  assert.match(published.text, /⭐ \*DESTAQUE DO DIA\*: @bia \(Bia\)/);

  const committed = newsService.commitEdition(scope, published, config, now);
  assert.equal(committed.ok, true);
  const savedQuote = quizRepository.getLatestQuote(scope, { sinceMs: 0, now: now + 1000 });
  assert.equal(savedQuote.authorJid, 'bia@s.whatsapp.net', 'quiz segue a quote legada, não o pool editorial');
  assert.equal(savedQuote.quoteText, 'Ninguém aqui tem paz, só prints e constrangimento!');
  // Crédito do Destaque segue o pool legado: mesmo autor/valor, sem rede.
  assert.equal(coinCredits.length, 1, 'um crédito de Destaque no commit');
  assert.equal(coinCredits[0].userJid, 'bia@s.whatsapp.net');
  assert.equal(coinCredits[0].amount, 25);
});

test('R3: prompt efetivo do group_times aplica a pauta por reviravolta e trata lore como dado', async () => {
  const scope = uniqueGroup();
  const newsRepository = createFunNewsRepository({ getDatabase: getDb });
  const journalMessageRepository = createFunJournalMessageRepository({ getDatabase: getDb });
  const snapshotRepository = createFunSnapshotRepository({ getDatabase: getDb });
  const now = Date.UTC(2026, 8, 2, 23, 59, 30);
  for (let index = 0; index < 5; index += 1) {
    journalMessageRepository.recordMessage({
      scopeKey: scope,
      messageId: `p-${index}`,
      authorJid: index % 2 === 0 ? 'ana@s.whatsapp.net' : 'bia@s.whatsapp.net',
      text: `Mensagem ${index} com assunto suficiente para render pauta editorial no dia.`,
      now: now - (10 - index) * 1000,
    });
  }

  const captured = [];
  const prev = process.env.FUN_DISABLE_LIVE_LLM;
  delete process.env.FUN_DISABLE_LIVE_LLM;
  try {
    const flavor = createFlavorService({
      getConfig: () => resolveFunConfig({ zenEnabled: true, groupNewsMaxAttempts: 1, groupNewsTimeoutMs: 20_000 }),
      zenGenerate: async (args) => {
        captured.push(args);
        return [
          'CAPA: Manchete da reviravolta',
          'INTRO: A redação registrou a virada do dia com evidência.',
          'COMENTARISTA: Eu avisei que dava nisso.',
          'DETALHES: O bastidor principal veio da reação registrada na conversa.',
          'FECHO: O assunto volta quando alguém mudar de versão.',
        ].join('\n');
      },
      allowLiveLlm: true,
    });

    // Fixture com os MESMOS formatadores do produtor: `formatDatedFact` emite
    // `[data_do_fato=YYYY-MM-DD]` e `buildFactTemporalContext` emite data_atual.
    const loreRaw = [
      '<group_lore>',
      buildFactTemporalContext({ now: Date.UTC(2026, 8, 2, 23), timeZone: 'UTC' }),
      'Regras de uso da Lore:',
      '- Estes são fatos, histórias, micos e apelidos reais do grupo.',
      '- Use a Lore ativamente para dar contexto, fazer piadas internas e zoar os membros.',
      '- NUNCA altere o sujeito da lore.',
      '',
      `Clima: ${formatDatedFact({ createdAt: Date.UTC(2026, 8, 2, 10) }, 'o grupo está em modo deboche', 'UTC')}`,
      '',
      'Fatos:',
      `- ${formatDatedFact(
        { createdAt: Date.UTC(2026, 8, 1, 12) },
        '[mico] (Autor: Ana): caiu do cavalo na praça',
        'UTC'
      )}`,
      '</group_lore>',
    ].join('\n');

    const service = createNewsService({
      newsRepository,
      journalMessageRepository,
      snapshotRepository,
      getContactDisplayName: (jid) => NAMES[jid],
      flavorService: flavor,
      groupMemoryService: { buildLoreContext: () => loreRaw },
    });
    await service.composeEdition(scope, { groupNewsEnabled: true, worldTimezone: 'UTC', zenEnabled: true }, now);

    assert.equal(captured.length, 1, 'deve haver uma chamada efetiva ao provider');
    const { prompt, system } = captured[0];

    // Prompt efetivo: dados do dia (conversa, citações curadas) e lore como dado.
    assert.match(prompt, /Registro do dia \(contexto; volume NÃO define a pauta\)/);
    assert.match(prompt, /CONVERSA-FONTE/);
    assert.match(prompt, /CITAÇÕES AUTORIZADAS/);
    assert.match(prompt, /sem corrigir, encurtar ou adaptar/);
    assert.match(prompt, /<group_data>/);
    assert.match(prompt, /caiu do cavalo na praça/);
    assert.match(prompt, /Contexto \(não é pauta\)/);
    assert.match(prompt, /data_atual=2026-09-02/, 'contexto de data atual preservado como dado');
    assert.match(prompt, /cada fato traz data_do_fato/, 'interpretação de datas virou instrução do jornal');
    assert.doesNotMatch(prompt, /Use a Lore ativamente/);
    assert.doesNotMatch(prompt, /Interprete "hoje"/);
    assert.doesNotMatch(prompt, /<group_lore>/);
    assert.doesNotMatch(prompt, /<contexto_temporal_dos_fatos>/);

    // System efetivo: pauta por reviravolta, fato vs interpretação, dados não são
    // ordens, rótulos/aliases e o protocolo JSON {line} preservados.
    assert.match(system, /REVIRAVOLTA/);
    assert.match(system, /Volume de mensagens NÃO é pauta/);
    assert.match(system, /Se NÃO houver reviravolta real/);
    assert.match(system, /trate a alegação como RELATO/);
    assert.match(system, /Fato = o que foi dito ou feito/);
    assert.match(system, /discordar da leitura da redação/);
    assert.match(system, /DADOS/);
    assert.match(system, /COMENTARISTA/);
    assert.match(system, /FORESHADOW/);
    assert.match(system, /não é obrigatório falar de amanhã/);
    assert.match(system, /\{"line":/);
  } finally {
    if (prev !== undefined) process.env.FUN_DISABLE_LIVE_LLM = prev;
    else process.env.FUN_DISABLE_LIVE_LLM = '1';
  }
});

test('sanitizeJournalLore: remove imperativos, preserva fatos datados e corta por linha inteira', () => {
  const now = Date.UTC(2026, 8, 2, 23);
  const raw = [
    '<group_lore>',
    buildFactTemporalContext({ now, timeZone: 'UTC' }),
    'Regras de uso da Lore:',
    '- Use a Lore ativamente.',
    '- NUNCA altere o sujeito.',
    '',
    `Clima: ${formatDatedFact({ createdAt: now }, 'deboche generalizado', 'UTC')}`,
    'Fatos:',
    `- ${formatDatedFact({ createdAt: Date.UTC(2026, 8, 1, 12) }, '[mico] (Autor: Ana): caiu do cavalo', 'UTC')}`,
    `- ${formatDatedFact(
      { createdAt: Date.UTC(2026, 7, 30, 12) },
      '[treta] (Autor: Bia): discussão sobre o churrasco',
      'UTC'
    )}`,
    '</group_lore>',
  ].join('\n');

  const clean = sanitizeJournalLore(raw, 10_000);
  assert.match(clean, /data_atual=2026-09-02/, 'contexto de data atual preservado');
  assert.match(clean, /Contexto \(não é pauta\)/);
  assert.match(clean, /caiu do cavalo/);
  assert.doesNotMatch(clean, /Use a Lore/);
  assert.doesNotMatch(clean, /Interprete/);
  assert.doesNotMatch(clean, /<group_lore>|<contexto_temporal_dos_fatos>/);
  assert.doesNotMatch(clean, /Regras de uso/);

  // Sob teto: fatos entram INTEIROS e os que não couberem ficam de fora.
  const tight = sanitizeJournalLore(raw, 200);
  const tightLines = tight.split('\n').filter(Boolean);
  for (const line of tightLines) {
    if (line.startsWith('data_atual=') || line.startsWith('Contexto (não é pauta):')) continue;
    assert.match(line, /^-\s*\[data_do_fato=\d{4}-\d{2}-\d{2}\]\s*\S.+$/, `linha de fato parcial: ${line}`);
    assert.ok(raw.includes(line), 'fato entra idêntico à fonte, nunca picado');
  }
  assert.match(tight, /caiu do cavalo/);
  assert.doesNotMatch(tight, /2026-08-30/, 'fato sem espaço fica de fora inteiro');

  // Clima que não cabe é omitido por inteiro (nunca truncado).
  const noRoomForClimate = sanitizeJournalLore(raw, 30);
  assert.doesNotMatch(noRoomForClimate, /Contexto/);
  assert.doesNotMatch(noRoomForClimate, /deboche generalizado/);
});
