/**
 * Dicionário temático de palavras para o Desafio Diário de Anagrama (word_scramble).
 * Cada entrada possui tema, palavra correta, sinonimos/aliases e dicas progressivas.
 */

export const WORDS_POOL = [
  /* ---------- 🍕 Culinária & Sabores ---------- */
  {
    theme: '🍕 Culinária',
    word: 'Parmegiana',
    aliases: ['parmegiana', 'bife a parmegiana'],
    hints: [
      'Prato clássico feito com filé empanado, coberto com queijo derretido e muito molho de tomate.',
      'A palavra começa com a letra P e termina com a letra A (10 letras).',
      'Máscara: P A _ _ E _ _ _ N A.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Strogonoff',
    aliases: ['strogonoff', 'estrogonofe', 'strogonof'],
    hints: [
      'Prato de origem russa muito popular no Brasil, servido com creme de leite, cogumelos e batata palha.',
      'A palavra começa com S e termina com F (10 letras).',
      'Máscara: S T _ _ G _ _ _ F F.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Brigadeiro',
    aliases: ['brigadeiro'],
    hints: [
      'O doce de festa infantil mais tradicional do Brasil, feito com leite condensado e chocolate.',
      'A palavra começa com B e termina com O (10 letras).',
      'Máscara: B R _ _ A _ _ I R O.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Tapioca',
    aliases: ['tapioca'],
    hints: [
      'Iguaria indígena feita a partir da fécula da mandioca aquecida na frigideira, muito popular no café da manhã nordestino.',
      'A palavra começa com T e termina com A (7 letras).',
      'Máscara: T A _ _ O _ A.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Moqueca',
    aliases: ['moqueca', 'moqueca baiana', 'moqueca capixaba'],
    hints: [
      'Cozido tradicional de peixe ou frutos do mar preparado em panela de barro, disputado entre baianos e capixabas.',
      'A palavra começa com M e termina com A (7 letras).',
      'Máscara: M O _ _ E _ A.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Feijoada',
    aliases: ['feijoada', 'feijoada completa'],
    hints: [
      'Prato nacional brasileiro à base de feijão preto e carnes suínas, servido tradicionalmente às quartas e sábados.',
      'A palavra começa com F e termina com A (8 letras).',
      'Máscara: F E I _ _ _ D A.',
    ],
  },
  {
    theme: '🍕 Culinária',
    word: 'Acaraje',
    aliases: ['acaraje', 'acarajé'],
    hints: [
      'Bolinho de feijão-fradinho frito em azeite de dendê e recheado com vatapá, caruru e camarão seco.',
      'A palavra começa com A e termina com E (7 letras).',
      'Máscara: A C A _ _ _ E.',
    ],
  },

  /* ---------- 🦁 Animais & Natureza ---------- */
  {
    theme: '🦁 Animais',
    word: 'Ornitorrinco',
    aliases: ['ornitorrinco'],
    hints: [
      'Mamífero semi-aquático da Austrália que bota ovos e possui bico achatado parecido com o de um pato.',
      'A palavra começa com O e termina com O (12 letras).',
      'Máscara: O R N _ _ _ _ R I N C O.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Camaleao',
    aliases: ['camaleao', 'camaleão'],
    hints: [
      'Réptil conhecido pela habilidade de mudar de cor e movimentar os olhos em direções independentes.',
      'A palavra começa com C e termina com O (8 letras).',
      'Máscara: C A M _ _ _ A O.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Golfinho',
    aliases: ['golfinho'],
    hints: [
      'Mamífero marinho altamente inteligente que se comunica por estalidos e salta graciosamente fora da água.',
      'A palavra começa com G e termina com O (8 letras).',
      'Máscara: G O L _ _ _ H O.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Tamandua',
    aliases: ['tamandua', 'tamanduá', 'tamandua bandeira'],
    hints: [
      'Mamífero desdentado nativo das Américas conhecido por sua longa língua pegajosa usada para caçar formigas e cupins.',
      'A palavra começa com T e termina com A (8 letras).',
      'Máscara: T A M _ _ _ U A.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Flamingo',
    aliases: ['flamingo'],
    hints: [
      'Ave pernalta de plumagem cor-de-rosa ou avermelhada que costuma descansar apoiada em apenas uma perna.',
      'A palavra começa com F e termina com O (8 letras).',
      'Máscara: F L A _ _ _ G O.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Pinguim',
    aliases: ['pinguim'],
    hints: [
      'Ave marinha que não voa no ar, mas nada com maestria nas águas geladas do hemisfério sul com seu visual de fraque.',
      'A palavra começa com P e termina com M (7 letras).',
      'Máscara: P I N _ _ _ M.',
    ],
  },
  {
    theme: '🦁 Animais',
    word: 'Tartaruga',
    aliases: ['tartaruga'],
    hints: [
      'Réptil protegido por uma carapaça rígida, famoso pela longevidade e por colocar ovos nas areias da praia.',
      'A palavra começa com T e termina com A (9 letras).',
      'Máscara: T A R _ _ _ _ G A.',
    ],
  },

  /* ---------- 🏛️ Mitologia & História ---------- */
  {
    theme: '🏛️ Mitologia',
    word: 'Minotauro',
    aliases: ['minotauro'],
    hints: [
      'Criatura mitológica grega com corpo de homem e cabeça de touro que habitava o labirinto de Creta.',
      'A palavra começa com M e termina com O (9 letras).',
      'Máscara: M I N _ _ _ _ R O.',
    ],
  },
  {
    theme: '🏛️ Mitologia',
    word: 'Centauro',
    aliases: ['centauro'],
    hints: [
      'Ser mitológico metade homem da cintura para cima e metade cavalo da cintura para baixo.',
      'A palavra começa com C e termina com O (8 letras).',
      'Máscara: C E N _ _ _ R O.',
    ],
  },
  {
    theme: '🏛️ Mitologia',
    word: 'Esfinge',
    aliases: ['esfinge'],
    hints: [
      'Monstro mitológico com cabeça humana e corpo de leão que desafiava viajantes com enigmas mortais.',
      'A palavra começa com E e termina com E (7 letras).',
      'Máscara: E S F _ _ _ E.',
    ],
  },
  {
    theme: '🏛️ Mitologia',
    word: 'Quimera',
    aliases: ['quimera'],
    hints: [
      'Besta fabulosa da mitologia grega que cuspia fogo e combinava partes de leão, cabra e serpente.',
      'A palavra começa com Q e termina com A (7 letras).',
      'Máscara: Q U I _ _ _ A.',
    ],
  },
  {
    theme: '🏛️ História',
    word: 'Gladiador',
    aliases: ['gladiador'],
    hints: [
      'Combatente armado que lutava para entreter o público nas arenas e no Coliseu de Roma Antiga.',
      'A palavra começa com G e termina com R (9 letras).',
      'Máscara: G L A _ _ _ _ O R.',
    ],
  },
  {
    theme: '🏛️ História',
    word: 'Sarcofago',
    aliases: ['sarcofago', 'sarcófago'],
    hints: [
      'Urna funerária ou túmulo de pedra ricamente esculpido onde repousavam nobres e faraós egípcios.',
      'A palavra começa com S e termina com O (9 letras).',
      'Máscara: S A R _ _ _ _ G O.',
    ],
  },

  /* ---------- 💻 Tecnologia & Ciência ---------- */
  {
    theme: '💻 Tecnologia',
    word: 'Algoritmo',
    aliases: ['algoritmo'],
    hints: [
      'Sequência finita e ordenada de instruções para resolver um problema ou executar uma tarefa computacional.',
      'A palavra começa com A e termina com O (9 letras).',
      'Máscara: A L G _ _ _ _ M O.',
    ],
  },
  {
    theme: '💻 Tecnologia',
    word: 'Criptografia',
    aliases: ['criptografia'],
    hints: [
      'Técnica matemática de codificar informações para proteger a privacidade e a segurança dos dados.',
      'A palavra começa com C e termina com A (12 letras).',
      'Máscara: C R I P _ _ _ _ A F I A.',
    ],
  },
  {
    theme: '💻 Tecnologia',
    word: 'Processador',
    aliases: ['processador', 'cpu'],
    hints: [
      'Circuito integrado central de um computador que executa instruções e cálculos lógicos em nanossegundos.',
      'A palavra começa com P e termina com R (11 letras).',
      'Máscara: P R O _ _ _ _ _ D O R.',
    ],
  },
  {
    theme: '🔬 Ciência',
    word: 'Gravidade',
    aliases: ['gravidade'],
    hints: [
      'Força de atração mútua entre massas no universo que mantém nossos pés no chão e planetas em órbita.',
      'A palavra começa com G e termina com E (9 letras).',
      'Máscara: G R A _ _ _ _ D E.',
    ],
  },
  {
    theme: '🔬 Ciência',
    word: 'Fotossintese',
    aliases: ['fotossintese', 'fotossíntese'],
    hints: [
      'Processo biológico em que plantas convertem luz solar, água e gás carbônico em glicose e oxigênio.',
      'A palavra começa com F e termina com E (12 letras).',
      'Máscara: F O T O _ _ _ _ T E S E.',
    ],
  },
  {
    theme: '🔬 Ciência',
    word: 'Microscopio',
    aliases: ['microscopio', 'microscópio'],
    hints: [
      'Instrumento óptico que amplia imagens de objetos minúsculos que não podem ser vistos a olho nu.',
      'A palavra começa com M e termina com O (11 letras).',
      'Máscara: M I C _ _ _ _ _ P I O.',
    ],
  },

  /* ---------- 🪐 Astronomia & Espaço ---------- */
  {
    theme: '🪐 Astronomia',
    word: 'Supernova',
    aliases: ['supernova'],
    hints: [
      'Explosão cataclísmica e brilhante que marca a fase final da vida de uma estrela de grande massa.',
      'A palavra começa com S e termina com A (9 letras).',
      'Máscara: S U P _ _ _ _ V A.',
    ],
  },
  {
    theme: '🪐 Astronomia',
    word: 'Asteroide',
    aliases: ['asteroide', 'asteróide'],
    hints: [
      'Corpo rochoso e metálico que orbita o Sol, muito comum entre as órbitas de Marte e Júpiter.',
      'A palavra começa com A e termina com E (9 letras).',
      'Máscara: A S T _ _ _ _ D E.',
    ],
  },
  {
    theme: '🪐 Astronomia',
    word: 'Galaxia',
    aliases: ['galaxia', 'galáxia'],
    hints: [
      'Gigantesco sistema de milhões ou bilhões de estrelas, gás e poeira unidos pela gravidade (como a Via Láctea).',
      'A palavra começa com G e termina com A (7 letras).',
      'Máscara: G A L _ _ _ A.',
    ],
  },
  {
    theme: '🪐 Astronomia',
    word: 'Telescopio',
    aliases: ['telescopio', 'telescópio'],
    hints: [
      'Instrumento que permite observar e fotografar objetos astronômicos distantes no espaço sideral.',
      'A palavra começa com T e termina com O (10 letras).',
      'Máscara: T E L _ _ _ _ P I O.',
    ],
  },
  {
    theme: '🪐 Astronomia',
    word: 'Constelacao',
    aliases: ['constelacao', 'constelação'],
    hints: [
      'Agrupamento aparente de estrelas no céu noturno ao qual a humanidade deu nomes e formas imaginárias.',
      'A palavra começa com C e termina com O (11 letras).',
      'Máscara: C O N _ _ _ _ _ C A O.',
    ],
  },

  /* ---------- 🇧🇷 Cultura Brasileira ---------- */
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Capoeira',
    aliases: ['capoeira'],
    hints: [
      'Expressão cultural brasileira que mistura arte marcial, esporte, música e dança em uma roda.',
      'A palavra começa com C e termina com A (8 letras).',
      'Máscara: C A P _ _ _ R A.',
    ],
  },
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Berimbau',
    aliases: ['berimbau'],
    hints: [
      'Instrumento musical de corda única preso a um arco de madeira e uma cabaça, alma da roda de capoeira.',
      'A palavra começa com B e termina com U (8 letras).',
      'Máscara: B E R _ _ _ A U.',
    ],
  },
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Pandeiro',
    aliases: ['pandeiro'],
    hints: [
      'Instrumento de percussão com platinelas em volta, fundamental no samba, no choro e no pagode.',
      'A palavra começa com P e termina com O (8 letras).',
      'Máscara: P A N _ _ _ R O.',
    ],
  },
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Cavaquinho',
    aliases: ['cavaquinho', 'cavaco'],
    hints: [
      'Pequeno instrumento de cordas dedilhadas de 4 cordas de aço, rei do samba e das rodas de pagode.',
      'A palavra começa com C e termina com O (10 letras).',
      'Máscara: C A V _ _ _ _ N H O.',
    ],
  },
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Frevo',
    aliases: ['frevo'],
    hints: [
      'Ritmo e dança frenética do carnaval de Pernambuco executada com sombrinhas coloridas e passos acrobáticos.',
      'A palavra começa com F e termina com O (5 letras).',
      'Máscara: F R _ _ O.',
    ],
  },
  {
    theme: '🇧🇷 Cultura Brasileira',
    word: 'Maracatu',
    aliases: ['maracatu'],
    hints: [
      'Manifestação folclórica e ritmo percussivo afro-brasileiro marcado pelo cortejo real e tambores de alfaias.',
      'A palavra começa com M e termina com U (8 letras).',
      'Máscara: M A R _ _ _ T U.',
    ],
  },

  /* ---------- 🌿 Geografia & Natureza ---------- */
  {
    theme: '🌿 Natureza',
    word: 'Cachoeira',
    aliases: ['cachoeira', 'cascata', 'queda d água'],
    hints: [
      'Queda d’água espetacular formada quando um rio despenca verticalmente de um penhasco rochoso.',
      'A palavra começa com C e termina com A (9 letras).',
      'Máscara: C A C _ _ _ _ R A.',
    ],
  },
  {
    theme: '🌿 Natureza',
    word: 'Cordilheira',
    aliases: ['cordilheira'],
    hints: [
      'Vasta cadeia contínua de montanhas colossais, como a dos Andes ou do Himalaia.',
      'A palavra começa com C e termina com A (11 letras).',
      'Máscara: C O R _ _ _ _ _ E I R A.',
    ],
  },
  {
    theme: '🌿 Natureza',
    word: 'Tempestade',
    aliases: ['tempestade'],
    hints: [
      'Fenômeno meteorológico intenso caracterizado por ventos fortes, chuva torrencial, relâmpagos e trovões.',
      'A palavra começa com T e termina com E (10 letras).',
      'Máscara: T E M _ _ _ _ A D E.',
    ],
  },
  {
    theme: '🌿 Natureza',
    word: 'Arcoiris',
    aliases: ['arcoiris', 'arco-íris', 'arco iris'],
    hints: [
      'Fenômeno óptico multicolorido formado no céu pela refração da luz solar nas gotas de chuva.',
      'A palavra começa com A e termina com S (8 letras).',
      'Máscara: A R C _ _ _ I S.',
    ],
  },
  {
    theme: '🌿 Natureza',
    word: 'Labirinto',
    aliases: ['labirinto'],
    hints: [
      'Estrutura complexa de caminhos interligados e encruzilhadas projetada para confundir quem tenta encontrar a saída.',
      'A palavra começa com L e termina com O (9 letras).',
      'Máscara: L A B _ _ _ _ T O.',
    ],
  },

  /* ---------- 🎸 Música, Cinema & Artes ---------- */
  {
    theme: '🎬 Cinema',
    word: 'Claquete',
    aliases: ['claquete'],
    hints: [
      'Objeto de filmagem que bate para sincronizar áudio e vídeo e identificar número da cena e tomada.',
      'A palavra começa com C e termina com E (8 letras).',
      'Máscara: C L A _ _ _ T E.',
    ],
  },
  {
    theme: '🎸 Música',
    word: 'Saxofone',
    aliases: ['saxofone', 'sax'],
    hints: [
      'Instrumento musical de sopro feito de latão, com palheta simples, consagrado no jazz e no blues.',
      'A palavra começa com S e termina com E (8 letras).',
      'Máscara: S A X _ _ _ N E.',
    ],
  },
  {
    theme: '🎸 Música',
    word: 'Orquestra',
    aliases: ['orquestra', 'orquestra sinfonica'],
    hints: [
      'Grande agrupamento de músicos instrumentistas guiados pela batuta de um maestro ou regente.',
      'A palavra começa com O e termina com A (9 letras).',
      'Máscara: O R Q _ _ _ _ R A.',
    ],
  },
  {
    theme: '🎸 Música',
    word: 'Partitura',
    aliases: ['partitura'],
    hints: [
      'Documento impresso ou manuscrito que registra uma obra musical usando notas, compassos e pausas no pentagrama.',
      'A palavra começa com P e termina com A (9 letras).',
      'Máscara: P A R _ _ _ _ R A.',
    ],
  },
  {
    theme: '🎨 Artes',
    word: 'Escultura',
    aliases: ['escultura'],
    hints: [
      'Arte de transformar blocos de mármore, argila ou bronze em figuras tridimensionais expressivas.',
      'A palavra começa com E e termina com A (9 letras).',
      'Máscara: E S C _ _ _ _ R A.',
    ],
  },

  /* ---------- ⚽ Esportes & Lazer ---------- */
  {
    theme: '⚽ Esportes',
    word: 'Alpinismo',
    aliases: ['alpinismo', 'montanhismo', 'escalada'],
    hints: [
      'Prática esportiva desafiadora de escalar montanhas altas e penhascos íngremes usando cordas e mosquetões.',
      'A palavra começa com A e termina com O (9 letras).',
      'Máscara: A L P _ _ _ _ M O.',
    ],
  },
  {
    theme: '⚽ Esportes',
    word: 'Maratona',
    aliases: ['maratona'],
    hints: [
      'Prova clássica de corrida de longa distância com o percurso exato de 42,195 quilômetros.',
      'A palavra começa com M e termina com A (8 letras).',
      'Máscara: M A R _ _ _ N A.',
    ],
  },
  {
    theme: '⚽ Esportes',
    word: 'Velocidade',
    aliases: ['velocidade'],
    hints: [
      'Grandeza física que mede o deslocamento em relação ao tempo, e a obsessão de pilotos e velocistas.',
      'A palavra começa com V e termina com E (10 letras).',
      'Máscara: V E L _ _ _ _ A D E.',
    ],
  },
];

/**
 * Embaralha as letras da palavra usando Fisher-Yates,
 * garantindo que a versão embaralhada não seja idêntica à palavra original.
 */
export function scrambleWord(word, randomFn = Math.random) {
  const clean = String(word || '').trim();
  const letters = clean.toUpperCase().split('');
  if (letters.length <= 1) return clean.toUpperCase();

  const upperClean = clean.toUpperCase();
  const hasDistinctLetters = new Set(letters).size >= 2;
  const r = typeof randomFn === 'function' ? randomFn : Math.random;
  let arr = [...letters];
  let attempts = 0;

  do {
    arr = [...letters];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    attempts++;
  } while (hasDistinctLetters && arr.join('') === upperClean && attempts < 10);

  if (hasDistinctLetters && arr.join('') === upperClean) {
    const rotated = [...letters.slice(1), letters[0]];
    if (rotated.join('') !== upperClean) {
      arr = rotated;
    } else {
      const idx = letters.findIndex((ch) => ch !== letters[0]);
      if (idx > 0) {
        [arr[0], arr[idx]] = [arr[idx], arr[0]];
      }
    }
  }

  return arr.join(' • ');
}
