/**
 * Serviço de Comentarista Residente do Jornal Diário (The Group Times).
 *
 * Responsável por:
 * - Recuperar a persona do comentarista persistida para o grupo (garantindo consistência entre edições).
 * - Inicializar e persistir uma persona carismática caso o grupo ainda não tenha uma.
 * - Enriquecer a voz do comentarista com o vocabulário real e gírias do grupo (via personaStyleDeriver / groupMemoryService).
 * - Fornecer pareceres e ganchos opinativos para a narrativa editorial e para os fallbacks determinísticos.
 */

const COMMENTATOR_ARCHETYPES = [
  {
    name: 'Cachorro Chupetinha',
    title: 'comentarista canino residente e fiscal de vergonha alheia',
    personality: 'latidos de desconfiança, ceticismo com a inteligência humana, acha todo mundo emocionado e ri de qualquer mico',
    catchphrase: 'Au au au, essa vergonha eu não passo nem de coleira!',
    style: 'sarcástico, canino e debochado',
    voiceName: 'Zephyr',
    voiceTone: 'Vocal Smile, high pitched, cynical, playful and sarcastic bark tone',
  },
  {
    name: 'Fiscal do Rolo',
    title: 'auditor sênior de tretas e picaretagens do grupo',
    personality: 'fareja golpe em qualquer conversa amigável, desconfia até de bom dia e acha que tudo termina em golpe ou esquema',
    catchphrase: 'Aqui tem maracutaia, eu sinto o cheiro de longe!',
    style: 'ácido, investigativo e desconfiado',
    voiceName: 'Charon',
    voiceTone: 'Deep, rapid-fire, suspicious, gritty and investigative',
  },
  {
    name: 'Craque Neto do Zap',
    title: 'comentarista indignado de plantão',
    personality: 'indignação teatral, gritaria sincera, acha que falta raça na redação e cobra atitude dos envolvidos',
    catchphrase: 'É uma barbaridade! Cês tão de sacanagem com a minha cara!',
    style: 'enfático, explosivo e histriônico',
    voiceName: 'Fenrir',
    voiceTone: 'Loud, explosive, passionate, outraged and hysterical',
  },
  {
    name: 'Tia da Coxinha',
    title: 'cronista de fuxicos e conselheira duvidosa',
    personality: 'voz mansa, veneno puro nos bastidores, adora um disse-me-disse e finge preocupação com os vacilos alheios',
    catchphrase: 'Não é por falar mal, mas eu avisei que isso não ia prestar...',
    style: 'fofoqueiro, irônico e sorrateiro',
    voiceName: 'Aoede',
    voiceTone: 'Sweet gossip tone, passive-aggressive, conversational and dramatic',
  },
  {
    name: 'Gato Rebaixado',
    title: 'filósofo niilista do grupo',
    personality: 'preguiça cósmica, olha de cima para os mortais, acha o drama do dia uma perda patética de energia',
    catchphrase: 'Miau... tanto esforço pra passar essa vergonha no crédito.',
    style: 'blasé, irônico e desinteressado',
    voiceName: 'Puck',
    voiceTone: 'Lethargic, bored, ironic, slow and dismissive',
  },
  {
    name: 'Doutor Fuxico',
    title: 'psicanalista de boteco e perito em intrigas',
    personality: 'dá diagnósticos absurdos com jargão pomposo para explicar as maiores infantilidades do chat',
    catchphrase: 'O quadro clínico é grave: síndrome de falta de lote pra capinar.',
    style: 'pseudointelectual, zombeteiro e assertivo',
    voiceName: 'Kore',
    voiceTone: 'Pompous, theatrical, pseudo-intellectual, articulate and judgmental',
  },
];

export function pickCommentatorArchetype(random = Math.random) {
  const index = Math.floor(random() * COMMENTATOR_ARCHETYPES.length);
  return { ...COMMENTATOR_ARCHETYPES[index] || COMMENTATOR_ARCHETYPES[0] };
}

/**
 * Templates determinísticos (sem LLM) da pergunta QMP que o comentarista
 * abre ao fim da edição do jornal. Cada arquétipo tem a sua voz; {cargo}
 * vira o título do comentarista e {topico} o clima do dia.
 */
const NEWS_QMP_TEMPLATES = {
  'Cachorro Chupetinha': [
    'O {cargo} late a verdade: quem é mais provável de virar meme amanhã depois de {topico}?',
    'O {cargo} cheira o grupo e pergunta: quem é mais provável de pagar mico internacional com {topico}?',
  ],
  'Fiscal do Rolo': [
    'O {cargo} quer saber: quem é mais provável de estar por trás de alguma maracutaia envolvendo {topico}?',
    'Auditoria aberta pelo {cargo}: quem é mais provável de fechar negócio escuso depois de {topico}?',
  ],
  'Craque Neto do Zap': [
    'O {cargo} explodiu no ar: quem é mais provável de faltar com raça amanhã depois de {topico}?',
    'O {cargo} quer saber com indignação: quem é mais provável de dar show de irregularidade em {topico}?',
  ],
  'Tia da Coxinha': [
    'O {cargo} pergunta bem baixinho: quem é mais provável de virar fofoca amanhã depois de {topico}?',
    'O {cargo} quer saber, só entre nós: quem é mais provável de aprontar e fingir que foi outro em {topico}?',
  ],
  'Gato Rebaixado': [
    'O {cargo} boceja e pergunta: quem é mais provável de gastar energia de graça com {topico} de novo?',
    'O {cargo}, de cima do muro, quer saber: quem é mais provável de levar {topico} mais a sério que o necessário?',
  ],
  'Doutor Fuxico': [
    'O {cargo} dá o diagnóstico: quem é mais provável de apresentar sintomas agudos de {topico} amanhã?',
    'O {cargo} abre o prontuário: quem é mais provável de recair direto em {topico}?',
  ],
  default: [
    'O {cargo} quer saber: quem é mais provável de virar meme amanhã depois de {topico}?',
  ],
};

const NEWS_QMP_MOOD_TOPICS = {
  zoeiro: 'a zoeira de hoje',
  movimentado: 'o tumulto de hoje',
  conversado: 'a prosa infinita de hoje',
  silencioso: 'o marasmo de hoje',
};

/**
 * Monta a pergunta QMP do jornal de forma determinística (sem chamada LLM),
 * na voz do arquétipo do comentarista e ancorada no clima do dia.
 */
export function buildNewsQmpQuestion(commentator, conversation = {}, random = Math.random) {
  const name = String(commentator?.name || '').trim();
  const templates = NEWS_QMP_TEMPLATES[name] || NEWS_QMP_TEMPLATES.default;
  const topic = NEWS_QMP_MOOD_TOPICS[String(conversation?.mood || '').trim()] || NEWS_QMP_MOOD_TOPICS.conversado;
  const template = templates.length
    ? templates[Math.floor(((typeof random === 'function' ? random() : Math.random()) || 0) * templates.length) % templates.length]
    : templates[0];
  const cargo = String(commentator?.title || 'comentarista residente').trim();
  return String(template).replace('{cargo}', cargo).replace('{topico}', topic);
}

/**
 * Anúncio curto da enquete aberta pelo jornal (postado após a edição).
 */
export function formatNewsQmpAnnouncement(question, commentator = null) {
  const byline = commentator?.name
    ? commentator.title
      ? `_pelo ${commentator.name} (${commentator.title})_`
      : `_pelo ${commentator.name}_`
    : null;
  return [
    '📊 *ENQUETE DA REDAÇÃO*',
    byline,
    '',
    `*${question}*`,
    '',
    'Mencione *uma pessoa* pra votar (ou `/qmp @pessoa`).',
  ]
    .filter((line) => line !== null)
    .join('\n');
}

/**
 * Modula a atuação e o tom do comentarista de acordo com o clima (mood) do grupo,
 * preservando estritamente a voz-base (voiceName) que identifica o personagem.
 */
export function deriveCommentatorMoodProfile(commentator, mood = 'conversado') {
  const base = commentator || pickCommentatorArchetype();
  const safeMood = String(mood || 'conversado').toLowerCase();

  const moodModifiers = {
    zoeiro: {
      styleNote: 'em clima de deboche total, rindo dos micos e tirando sarro',
      toneModifier: 'giggling, amused, highly sarcastic, mocking tone with light chuckles',
      actingTone: 'debochado e gargalhando',
      leadInPrefix: 'Para colocar a lupa nesse espetáculo de zoeira e medir a vergonha alheia coletiva, a redação intimou',
    },
    movimentado: {
      styleNote: 'em ritmo elétrico, apressado e cobrando postura dos envolvidos',
      toneModifier: 'fast-paced, breathless, urgent, agitated, expressive and theatrical',
      actingTone: 'agitado e histriônico',
      leadInPrefix: 'Diante da avalanche frenética de mensagens e do caos instaurado no chat, passamos a palavra para',
    },
    conversado: {
      styleNote: 'em tom descontraído de mesa de boteco, comentando a fofoca sem pressa',
      toneModifier: 'relaxed, conversational, smooth, slow-tempo, ironic and casual',
      actingTone: 'relaxado e irônico',
      leadInPrefix: 'Para dar aquele parecer sem meias-palavras sobre os rumos dessa prosa de boteco, ouvimos',
    },
    silencioso: {
      styleNote: 'bocejando de tédio, indignado com a falta de assunto e cobrando agitação',
      toneModifier: 'lethargic, yawning, annoyed by inactivity, dry, bored and deadpan',
      actingTone: 'indignado com o marasmo',
      leadInPrefix: 'Nem mesmo o silêncio absoluto escapou da auditoria da redação, que convocou',
    },
  };

  const modifier = moodModifiers[safeMood] || moodModifiers.conversado;
  const baseTone = base.voiceTone || 'Sarcastic, comedic, lively and expressive';
  const baseStyle = base.style || 'sarcástico e debochado';

  return {
    ...base,
    mood: safeMood,
    actingTone: modifier.actingTone,
    leadInPrefix: modifier.leadInPrefix,
    style: `${baseStyle} (${modifier.styleNote})`,
    voiceTone: `${baseTone}, ${modifier.toneModifier}`,
    voiceName: base.voiceName || 'Zephyr',
  };
}

/**
 * Regra determinística do bordão por (escopo, dia).
 *
 * Não consome RNG: o mesmo gerador alimenta a pergunta QMP, então sortear o
 * bordão mudaria a enquete do dia. Hash estável de `escopo|dia` → o bordão
 * aparece em ~1/3 dos dias, sempre o mesmo naquele dia para texto e áudio.
 */
export function commentatorCatchphraseSeed(scopeKey, dayKey) {
  const input = `${String(scopeKey || '')}|${String(dayKey || '')}`;
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function isCommentatorCatchphraseDay(scopeKey, dayKey) {
  if (!scopeKey || !dayKey) return false;
  return commentatorCatchphraseSeed(scopeKey, dayKey) % 3 === 0;
}

function normalizeForCompare(text) {
  return String(text || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detecta o bordão LITERAL canônico no texto (caixa/espaços tolerados,
 * pontuação preservada). Não é detecção de paráfrase: só o literal conta.
 */
export function containsCatchphrase(text, catchphrase) {
  const base = String(catchphrase || '').trim();
  if (!base) return false;
  const escaped = base
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  return new RegExp(escaped, 'iu').test(String(text || ''));
}

/**
 * Mantém no máximo `max` ocorrências LITERAIS do bordão, preservando o
 * restante do texto intacto (remove só as repetições, sem reescrever sentido).
 */
export function limitCatchphraseOccurrences(text, catchphrase, max = 1) {
  const body = String(text || '');
  const base = String(catchphrase || '').trim();
  if (!base) return body;
  const escaped = base
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
  let seen = 0;
  return body
    .replace(new RegExp(escaped, 'giu'), (match) => {
      seen += 1;
      return seen <= max ? match : '';
    })
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .trim();
}

export function createNewsCommentatorService({
  newsRepository = null,
  personaService = null,
  groupMemoryService = null,
  socialMemoryService = null,
  random = Math.random,
} = {}) {
  /**
   * Obtém ou inicializa a persona do comentarista consistente para o grupo.
   */
  function resolveCommentator(scopeKey, { now = Date.now(), mood = null } = {}) {
    const s = String(scopeKey || '').trim();
    if (!s) {
      const fresh = pickCommentatorArchetype(random);
      return mood ? deriveCommentatorMoodProfile(fresh, mood) : fresh;
    }

    const existing = newsRepository?.getCommentator?.(s);
    if (existing?.name) {
      let needsSave = false;
      if (!existing.voiceName || !existing.voiceTone) {
        const match = COMMENTATOR_ARCHETYPES.find((a) => a.name.toLowerCase() === existing.name.toLowerCase());
        existing.voiceName = existing.voiceName || match?.voiceName || 'Zephyr';
        existing.voiceTone = existing.voiceTone || match?.voiceTone || 'Sarcastic, comedic and expressive';
        needsSave = true;
      }
      if (needsSave) {
        newsRepository?.saveCommentator?.(s, existing, now);
      }
      return mood ? deriveCommentatorMoodProfile(existing, mood) : existing;
    }

    // Cria nova persona persistente
    const archetype = pickCommentatorArchetype(random);

    // Enriquecimento opcional com estilo ou lore do grupo
    try {
      const styleBlock = personaService?.buildStyleBlock?.(s);
      if (styleBlock && !archetype.style.includes('vocabulário')) {
        archetype.style = `${archetype.style} (sintonizado com as gírias locais)`;
      }
    } catch {
      // tolerância a falha na leitura de estilo
    }

    const saved = newsRepository?.saveCommentator?.(s, archetype, now) || archetype;
    return mood ? deriveCommentatorMoodProfile(saved, mood) : saved;
  }

  /**
   * Parecer opinativo do comentarista para o fallback determinístico.
   *
   * Só usa evidência agregada (clima, contagem, participantes dos blocos): não
   * atribui reação/efeito a ninguém. O bordão é EVENTUAL — entra apenas quando a
   * política (escopo, dia) libera, e nunca duplicado no texto.
   */
  function renderCommentatorFallback(
    commentator,
    conversation,
    { catchphraseEligible = false } = {}
  ) {
    const mood = conversation?.mood || 'conversado';
    const c = deriveCommentatorMoodProfile(commentator, mood);
    const participants = [
      ...new Set(
        (Array.isArray(conversation?.timeline) ? conversation.timeline : [])
          .flatMap((block) => block?.participants || [])
          .filter((name) => name && name !== 'Bot')
      ),
    ];
    const total = Number(conversation?.totalMessageCount) || 0;
    const cast = participants.slice(0, 2).join(' e ');
    const volume = total > 0 ? `${total} ${total === 1 ? 'mensagem' : 'mensagens'}` : 'o movimento do dia';

    const observations = {
      zoeiro: `Teve ${volume}${cast ? `, com ${cast} no meio da bagunça` : ''}. A redação pode chamar de noite histórica; eu chamo de vergonha bem distribuída. Ninguém ali parecia disposto a levar algo a sério.`,
      movimentado: `Foram ${volume}${cast ? `, com ${cast} em cena` : ''}. Se a redação falar em avanço, eu discordo: houve ritmo, não entendimento.`,
      conversado: `O grupo gastou ${volume}${cast ? ` e ${cast} sustentou a prosa` : ''}. Minha avaliação sincera, e é opinião: assunto não faltou, desfecho é outra história.`,
      silencioso: 'Nem grilo cantou hoje. A redação chama de paz; eu chamo de abandono de posto.',
    };

    const base = observations[mood] || observations.conversado;
    const alreadyThere =
      Boolean(c.catchphrase) && normalizeForCompare(base).includes(normalizeForCompare(c.catchphrase));
    const text =
      catchphraseEligible && c.catchphrase && !alreadyThere ? `${base} ${c.catchphrase}` : base;

    return {
      name: c.name,
      title: c.title,
      text,
      formatted: `🗣️ *PARECER DO ESPECIALISTA (${c.name.toUpperCase()} — ${c.title.toUpperCase()}):*\n“${text}”`,
    };
  }

  return {
    resolveCommentator,
    renderCommentatorFallback,
    pickCommentatorArchetype,
    deriveCommentatorMoodProfile,
  };
}
