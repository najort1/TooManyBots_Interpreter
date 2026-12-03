/**
 * Renderizador da Edição Diária do Jornal The Group Times (23:59).
 *
 * Transforma fatos e reflexões em uma narrativa jornalística opinativa,
 * sarcástica e fluida, sem listas de tópicos robóticos, sem marcadores
 * mecânicos e sem limites arbitrários de caracteres.
 */

import { isSafeEditorialName, resolveEditorialQuotes } from './newsFacts.js';
import { containsCatchphrase, limitCatchphraseOccurrences } from './newsCommentatorService.js';

function cleanParagraph(text) {
  return String(text || '')
    .split('\n')
    .map((line) => line.replace(/^[-•*]\s*/, '').trim())
    .filter(Boolean)
    .join('\n');
}

function fallbackHeadline(conversation) {
  const headlines = {
    zoeiro: 'Plantão do Deboche: O dia em que a seriedade foi cancelada por unanimidade',
    movimentado: 'Caos Generalizado: A redação pediu água enquanto o grupo empilhava assunto',
    conversado: 'Crônica da Fofoca: Conversas cruzadas, pequenas intrigas e zero resoluções práticas',
    silencioso: 'Plantão do Vácuo Cósmico: Até o bom dia tirou folga da redação',
  };
  return headlines[conversation.mood] || headlines.conversado;
}

function fallbackIntro(conversation) {
  // Sem LLM não há base para afirmar conduta de ninguém: o texto fica no clima
  // observável do dia, sem atribuir ação a pessoas nomeadas.
  const intros = {
    zoeiro: `Se havia alguma chance de debate sério hoje, ela foi enterrada logo nas primeiras horas. O grupo dedicou o expediente à nobre arte de transformar qualquer detalhe em motivo de chacota coletiva.`,
    movimentado: `O expediente na redação foi um teste de resistência para quem tentou acompanhar a linha de raciocínio. O chat operou em ritmo frenético, onde cada notificação parecia inaugurar uma nova crise diplomática ou um capítulo inédito de novela.`,
    conversado: `O dia correu naquele tom clássico de mesa de boteco: assuntos que começaram do nada, renderam comentários apaixonados e terminaram sem ninguém admitir que estava errado. A pauta seguiu com a firmeza de quem não tem pressa de sair do chat.`,
    silencioso: `Um silêncio quase ensurdecedor tomou conta do recinto. Por longas horas, a sensação era de que todos os membros haviam sido abduzidos ou resolveram, coincidentemente, cumprir a jornada de trabalho.`,
  };

  return intros[conversation.mood] || intros.conversado;
}

/**
 * Fallback de DETALHES sem LLM: evidência agregada e cronológica segura.
 *
 * Regra do contrato: NUNCA copiar amostra bruta como citação e NUNCA atribuir
 * efeito/reação não inferível ("rebateu", "jogou lenha"). Só entram fatos do
 * agregado (contagem, faixas de horário, participantes do bloco) + interpretação
 * explicitamente sinalizada como opinião da redação.
 */
function fallbackDetails(conversation) {
  const timeline = Array.isArray(conversation.timeline) ? conversation.timeline : [];
  const total = Number(conversation.totalMessageCount) || 0;
  const participants = [...new Set(timeline.flatMap((block) => block?.participants || []))]
    .filter((name) => name && name !== 'Bot');

  if (!timeline.length) {
    return 'A redação não reuniu blocos de conversa suficientes para reconstituir a cronologia do dia. O registro honesto fica no agregado: houve movimento, mas nada que sustente uma reconstituição minuto a minuto.';
  }

  const headcount = participants.length
    ? `, com ${participants.slice(0, 4).join(', ')}${participants.length > 4 ? ' e mais gente' : ''} na roda`
    : '';
  const lines = [
    total > 0
      ? `A redação contabilizou ${total} ${total === 1 ? 'mensagem' : 'mensagens'} ao longo do dia${headcount}.`
      : `A redação reconstituiu o dia em ${timeline.length} ${timeline.length === 1 ? 'bloco' : 'blocos'} de conversa${headcount}.`,
  ];

  const blocks = timeline.slice(0, 4);
  const chronology = blocks.map((block, index) => {
    const who = (block?.participants || []).filter((name) => name && name !== 'Bot').slice(0, 3);
    const hour = String(block?.hour || '').trim();
    const count = Number(block?.messageCount) || 0;
    const position = index === 0
      ? 'O primeiro trecho'
      : index === blocks.length - 1
        ? 'O último trecho'
        : 'Adiante';
    const hourPart = hour ? ` veio das ${hour}` : ' veio em seguida';
    const countPart = count ? `, com ${count} ${count === 1 ? 'mensagem' : 'mensagens'}` : '';
    const whoPart = who.length ? ` e ${who.join(', ')} entre os presentes` : '';
    return `${position}${hourPart}${countPart}${whoPart}.`;
  });
  if (chronology.length) lines.push(chronology.join(' '));

  const readings = {
    zoeiro: 'A leitura da redação — opinião assumida, não fato apurado — é que a piada ocupou mais espaço do que qualquer conclusão.',
    movimentado: 'A leitura da redação — opinião assumida, não fato apurado — é que o ritmo acelerado não se converteu em entendimento.',
    conversado: 'A leitura da redação — opinião assumida, não fato apurado — é que o assunto andou em círculos sem desfecho declarado.',
    silencioso: 'A leitura da redação — opinião assumida, não fato apurado — é que o silêncio foi o único consenso do dia.',
  };
  lines.push(readings[conversation?.mood] || readings.conversado);

  return lines.join('\n\n');
}

function getCommentatorLeadIn(mood, commentator) {
  const cName = commentator?.name || 'nosso especialista';
  const leads = {
    zoeiro: `Para colocar uma lupa sobre esse espetáculo de zoeira e medir a vergonha alheia coletiva, a redação intimou ${cName} para a análise técnica:`,
    movimentado: `Diante do ritmo frenético e da sequência interminável de mensagens no chat, passamos a palavra para ${cName} auditar o tumulto:`,
    conversado: `Para dar um parecer sem meias-palavras sobre os rumos dessa prosa de boteco, ouvimos ${cName}:`,
    silencioso: `Nem mesmo o silêncio absoluto escapou do crivo da redação, que convocou ${cName} para avaliar o marasmo do dia:`,
  };
  return leads[mood] || leads.conversado;
}

function fallbackForeshadow(conversation) {
  const foreshadows = {
    zoeiro: 'A redação adverte: a conta da zoeira costuma chegar — às vezes em forma de print esquecido, no primeiro assunto do dia.',
    movimentado: 'Amanhã saberemos se o fôlego continua ou se o cansaço mental vai cobrar seu preço logo pela manhã. A recomendação da casa é tomar café reforçado.',
    conversado: 'Amanhã tem mais capítulo, desde que alguém apareça com uma versão diferente da mesma história para reabrir a discussão.',
    silencioso: 'Amanhã a gente tenta de novo. Com menos paz e mais vontade de tumultuar, se possível.',
  };
  return foreshadows[conversation.mood] || foreshadows.conversado;
}

function quietEdition(dayLabel, commentator = null, { lettersLines = [], maxChars = Infinity, catchphraseEligible = false } = {}) {
  const lines = [
    '📰 *THE GROUP TIMES*',
    dayLabel,
    '',
    '*Plantão do Silêncio*',
    'O grupo passou o dia em modo economia de palavras. A redação investigou a fundo e concluiu: ninguém reuniu fofoca com densidade suficiente para justificar a abertura dos trabalhos investigativos.',
  ];

  if (commentator) {
    const catchphrase =
      catchphraseEligible && commentator.catchphrase ? ` ${commentator.catchphrase}` : '';
    lines.push(
      '',
      `🗣️ *PARECER DO ESPECIALISTA (${commentator.name.toUpperCase()}):*`,
      `“Até eu cochilei na redação hoje. Ninguém brigou, ninguém passou vergonha... que dia patético!${catchphrase}”`
    );
  }

  lines.push('', '_Amanhã a gente tenta de novo. Com menos paz e mais assunto, por favor._');

  // Correio dos leitores mesmo no silêncio: anexa a seção e as cartas uma a
  // uma enquanto couber no budget da edição.
  if (lettersLines.length > LETTERS_HEADER_LINES) {
    const [, header, ...items] = lettersLines;
    let running = lines.join('\n').length + 1 + header.length;
    const appended = [];
    for (const item of items) {
      const cost = item.length + 1;
      if (Number.isFinite(maxChars) && maxChars > 0 && running + cost > maxChars) break;
      appended.push(item);
      running += cost;
    }
    if (appended.length) {
      lines.push('', header, ...appended);
    }
  }

  // Teto duro também nos caminhos curtos (hardTruncate é hoisted no módulo).
  const quietText = lines.join('\n');
  return Number.isFinite(maxChars) && maxChars > 0 ? hardTruncate(quietText, maxChars) : quietText;
}

/** Teto de caracteres do texto de cada carta exibida na edição. */
const LETTER_MAX_CHARS = 140;
/** Máximo de cartas dos leitores por edição. */
const LETTERS_PER_EDITION = 3;
/** Linhas fixas do bloco de cartas (vazio + cabeçalho) antes das cartas em si. */
const LETTERS_HEADER_LINES = 2;

/**
 * Seção determinística "CARTAS DOS LEITORES" (sem passagem pelo LLM):
 * até 3 cartas do dia, no formato `• "texto" — Nome`. Sem cartas → [].
 */
function buildLettersLines(letters) {
  const lines = [];
  for (const letter of (Array.isArray(letters) ? letters : []).slice(0, LETTERS_PER_EDITION)) {
    const text = String(letter?.text || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const short = text.length > LETTER_MAX_CHARS ? `${text.slice(0, LETTER_MAX_CHARS - 1).trim()}…` : text;
    const name = String(letter?.name || '').trim() || 'Anônimo';
    lines.push(`• “${short}” — ${name}`);
  }
  return lines.length ? ['', '*📬 CARTAS DOS LEITORES*', ...lines] : [];
}

function normalizeConversation(conversation) {
  return {
    mood: conversation?.mood || 'conversado',
    timeline: Array.isArray(conversation?.timeline) ? conversation.timeline : [],
    totalMessageCount: Number(conversation?.totalMessageCount) || 0,
    quotes: Array.isArray(conversation?.quotes) ? conversation.quotes : [],
    editorialQuotes: Array.isArray(conversation?.editorialQuotes) ? conversation.editorialQuotes : null,
  };
}

function dedupeQuoteLines(lines) {
  const seen = new Set();
  const output = [];
  for (const raw of lines) {
    const clean = String(raw || '').replace(/^[•-]\s*/, '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(clean);
    if (output.length >= 3) break;
  }
  return output;
}

/**
 * Quadro do fallback (sem LLM): só o pool EDITORIAL curado. Campo
 * `editorialQuotes` ausente (fixtures/chamadas legadas) cai em `quotes` por
 * compatibilidade; presente e vazio devolve vazio (nunca reintroduz o legado).
 */
function fallbackQuoteLines(conversation) {
  return dedupeQuoteLines(
    resolveEditorialQuotes(conversation)
      .filter((quote) => isSafeEditorialName(quote?.name) && quote?.text)
      .map((quote) => `${quote.name}: “${String(quote.text).replace(/\s+/g, ' ').trim()}”`)
  );
}

function llmQuoteLines(llmBits) {
  if (!llmBits?.citacoes) return [];
  return dedupeQuoteLines(String(llmBits.citacoes).split('\n'));
}

function anchoredCommentatorOpinion(commentator, catchphraseEligible) {
  const catchphrase =
    catchphraseEligible && commentator?.catchphrase ? ` ${commentator.catchphrase}` : '';
  return `Analisei os fatos de hoje e afirmo com convicção: a vergonha alheia foi além da conta.${catchphrase}`;
}

/**
 * Resolve os blocos textuais da edição antes da diagramação. O MESMO resultado
 * alimenta o texto publicado e o roteiro de áudio — assim o áudio do fallback
 * não repete seções nem reintroduz citações que o texto não exibiu.
 */
export function resolveEditionParts(
  conversation,
  llmBits,
  { commentator = null, commentatorService = null, catchphraseEligible = false } = {}
) {
  const safeConversation = normalizeConversation(conversation);
  const hasLlm = Boolean(llmBits && typeof llmBits === 'object');

  const headline = hasLlm && llmBits.capa ? cleanParagraph(llmBits.capa) : fallbackHeadline(safeConversation);
  const introRaw = hasLlm ? llmBits.intro || llmBits.manchetes : '';
  const intro = introRaw ? cleanParagraph(introRaw) : fallbackIntro(safeConversation);

  let commentatorText = '';
  let commentatorBlock = '';
  const formatCommentatorBlock = (text) => {
    const cName = commentator?.name || 'Comentarista Residente';
    const cTitle = commentator?.title ? ` — ${commentator.title}` : '';
    return `🗣️ *PARECER DO ESPECIALISTA (${cName.toUpperCase()}${cTitle.toUpperCase()}):*\n“${text}”`;
  };
  // Dia inelegível: se o LLM repetiu o bordão LITERAL canônico, o bloco inteiro
  // é rejeitado (fallback ancorado assume) — sem editar o sentido do resto e sem
  // alegar detecção de paráfrase.
  const llmCommentatorRaw = hasLlm && llmBits.comentarista ? cleanParagraph(llmBits.comentarista) : '';
  const llmCommentatorUsesCatchphrase =
    Boolean(llmCommentatorRaw) &&
    !catchphraseEligible &&
    containsCatchphrase(llmCommentatorRaw, commentator?.catchphrase);
  if (llmCommentatorRaw && !llmCommentatorUsesCatchphrase) {
    // Dia elegível: no máximo UMA ocorrência literal sobrevive, preservando o
    // restante do parecer exatamente como veio.
    commentatorText = catchphraseEligible
      ? limitCatchphraseOccurrences(llmCommentatorRaw, commentator?.catchphrase, 1)
      : llmCommentatorRaw;
    commentatorBlock = formatCommentatorBlock(commentatorText);
  } else if (commentatorService?.renderCommentatorFallback && commentator) {
    const fallback = commentatorService.renderCommentatorFallback(commentator, safeConversation, {
      catchphraseEligible,
    });
    commentatorText = String(fallback?.text || '').trim();
    commentatorBlock = String(fallback?.formatted || '').trim();
  } else if (commentator?.name) {
    commentatorText = anchoredCommentatorOpinion(commentator, catchphraseEligible);
    commentatorBlock = formatCommentatorBlock(commentatorText);
  }

  const detalhesRaw = hasLlm ? llmBits.detalhes : '';
  const detalhes = detalhesRaw ? cleanParagraph(detalhesRaw) : fallbackDetails(safeConversation);

  // Com LLM válido, o quadro é o que ele entregou (validado no parser): se
  // omitiu/veio vazio, NÃO há seção. Só o caminho sem LLM usa a curadoria.
  const quoteLines = hasLlm ? llmQuoteLines(llmBits) : fallbackQuoteLines(safeConversation);

  const foreshadowRaw = hasLlm ? llmBits.foreshadow || llmBits.fecho : '';
  const foreshadow = foreshadowRaw ? cleanParagraph(foreshadowRaw) : fallbackForeshadow(safeConversation);

  return {
    mood: safeConversation.mood,
    hasLlm,
    headline,
    intro,
    commentatorText,
    commentatorBlock,
    detalhes,
    quoteLines,
    foreshadow,
  };
}

export function renderEdition(
  conversation,
  llmBits,
  {
    dayLabel = '',
    commentator = null,
    commentatorService = null,
    maxChars = Infinity,
    qmpResult = null,
    letters = null,
    parts = null,
    catchphraseEligible = false,
    layout = null,
  } = {}
) {
  // `layout` é um sink opcional: devolve as citações que SOBREVIVERAM ao budget
  // do texto, para o áudio narrar exatamente o que foi publicado (sem regex).
  const finish = (text, quotes) => {
    if (layout && typeof layout === 'object') {
      layout.quoteLines = Array.isArray(quotes) ? quotes.slice() : [];
    }
    return text;
  };

  // Cartas são computadas antes dos caminhos curtos: entram até na edição silenciosa.
  const lettersLines = buildLettersLines(letters);
  if (conversation?.quiet) {
    return finish(quietEdition(dayLabel, commentator, { lettersLines, maxChars, catchphraseEligible }), []);
  }

  const safeConversation = normalizeConversation(conversation);

  if (!safeConversation.timeline.length && conversation?.society?.despedidas) {
    const top = conversation.society.topFarewellUsers?.[0];
    const who = top ? String(top.jid || '').split('@')[0] : 'alguém';
    const farewellText = [
      '📰 *THE GROUP TIMES*',
      dayLabel,
      '',
      '*Plantão Social: Cerimônia de Despedidas*',
      `O expediente registrou nada menos que ${conversation.society.despedidas} despedidas solenes. ${who} levou o protocolo tão a sério que parecia encerramento de ano letivo.`,
      '',
      '_A redação deseja boa sorte e paciência a quem insiste em dizer tchau sem ir embora de verdade._',
    ].join('\n');
    return finish(
      Number.isFinite(maxChars) && maxChars > 0 ? hardTruncate(farewellText, maxChars) : farewellText,
      []
    );
  }

  // Blocos resolvidos uma única vez: o mesmo resultado vai para o texto e para
  // o roteiro de áudio (evita áudio do fallback repetindo seções/citações).
  const resolved = parts || resolveEditionParts(safeConversation, llmBits, {
    commentator,
    commentatorService,
    catchphraseEligible,
  });

  const headline = resolved.headline;
  const intro = resolved.intro;
  const commentatorBlock = resolved.commentatorBlock;
  const detalhes = resolved.detalhes;
  const quotesList = resolved.quoteLines;
  const foreshadow = resolved.foreshadow;

  // Enquete da redação: resultado da rodada QMP aberta pelo jornal na edição anterior.
  let qmpLine = '';
  if (qmpResult?.prompt && qmpResult?.winner && Number(qmpResult?.votes) > 0) {
    const prompt = String(qmpResult.prompt).replace(/\s+/g, ' ').trim();
    const shortPrompt = prompt.length > 140 ? `${prompt.slice(0, 139).trim()}…` : prompt;
    const votes = Math.max(1, Math.floor(Number(qmpResult.votes)));
    qmpLine = `📊 *Enquete da redação*: ${shortPrompt} — veredito: ${qmpResult.winner} (${votes} ${votes === 1 ? 'voto' : 'votos'})`;
  }

  const assemble = (detalhesText, currentQuotes, currentLetters, currentQmpLine) => {
    const parts = [
      '📰 *THE GROUP TIMES*',
      dayLabel,
      '',
      `*${headline}*`,
      '',
      intro,
    ];

    if (commentatorBlock) {
      const leadIn = getCommentatorLeadIn(safeConversation.mood, commentator);
      parts.push('', leadIn, '', commentatorBlock);
    }

    if (detalhesText) {
      parts.push('', detalhesText);
    }

    if (currentQuotes.length) {
      parts.push('', '*FRASES PARA O ARQUIVO*', ...currentQuotes.map((q) => `• ${q}`));
    }

    if (currentLetters.length) {
      parts.push(...currentLetters);
    }

    if (currentQmpLine) {
      parts.push('', currentQmpLine);
    }

    if (foreshadow) {
      parts.push('', `_${foreshadow}_`);
    }

    return parts.join('\n').trim();
  };

  // Cascade de budget: encolhe os detalhes (comportamento de casa), solta as
  // cartas (da última pra primeira, depois a seção inteira), a linha da enquete
  // e por fim as citações — sempre INTEIRAS, nunca um trecho entre aspas como se
  // fosse literal. O fecho é preservado quando couber.
  let currentDetalhes = detalhes;
  let currentQuotes = quotesList;
  let currentLetters = lettersLines;
  let currentQmp = qmpLine;
  let fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);

  const overBudget = () => Number.isFinite(maxChars) && maxChars > 0 && fullText.length > maxChars;

  if (overBudget()) {
    const excess = fullText.length - maxChars;
    if (currentDetalhes.length > excess + 80) {
      currentDetalhes = cleanParagraph(currentDetalhes.slice(0, Math.max(80, currentDetalhes.length - excess - 20))) + '…';
      fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
    }

    while (overBudget() && currentLetters.length > LETTERS_HEADER_LINES) {
      currentLetters = currentLetters.slice(0, -1);
      fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
    }
    if (overBudget() && currentLetters.length) {
      currentLetters = [];
      fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
    }

    if (overBudget() && currentQmp) {
      currentQmp = '';
      fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
    }

    // Citações são o quadro mais descartável: sai a última, depois as demais,
    // depois a seção inteira. Zero corte parcial de frase literal.
    while (overBudget() && currentQuotes.length) {
      currentQuotes = currentQuotes.slice(0, -1);
      fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
    }

    // Último recurso antes do corte duro: encolhe os detalhes até o fecho caber
    // inteiro (o fecho nunca deve ser picotado). Se nem isso couber, solta os
    // detalhes inteiros.
    if (overBudget() && currentDetalhes) {
      const withoutDetalhes = assemble('', currentQuotes, currentLetters, currentQmp);
      const room = maxChars - withoutDetalhes.length - 2;
      if (room >= 80) {
        currentDetalhes = `${cleanParagraph(currentDetalhes.slice(0, room - 1)).trim()}…`;
        fullText = assemble(currentDetalhes, currentQuotes, currentLetters, currentQmp);
      } else if (room >= 0) {
        currentDetalhes = '';
        fullText = withoutDetalhes;
      }
    }
  }

  // Teto DURO de segurança: intro (650), comentarista (500), quotes (3×220) e
  // foreshadow (250) não entram na cascata — quando tudo vem cheio do parser,
  // só o corte final garante o groupNewsMaxChars. Corte elegante: último \n ou
  // espaço antes do limite + reticências.
  if (overBudget()) {
    fullText = hardTruncate(fullText, maxChars);
    currentQuotes = currentQuotes.filter((q) => fullText.includes(`• ${q}`));
  }

  return finish(fullText, currentQuotes);
}

/**
 * Truncamento duro e elegante: corta em no máximo maxChars-1 chars, preferindo
 * o último \n/espaço (sem perder mais de ~40% do trecho) e fechando com "…".
 */
function hardTruncate(text, maxChars) {
  const limit = Math.max(1, Math.floor(maxChars) - 1);
  const body = String(text || '');
  if (body.length <= limit) return body;
  const cut = body.slice(0, limit);
  const lastBreak = Math.max(cut.lastIndexOf('\n'), cut.lastIndexOf(' '));
  const trimmed = lastBreak > limit * 0.6 ? cut.slice(0, lastBreak) : cut;
  return `${trimmed.replace(/\s+$/, '')}…`;
}
