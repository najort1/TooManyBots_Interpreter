/**
 * Fallback estático de filmes por emojis para o Desafio Diário (guess_movie_emoji).
 * Usado quando o LLM está desabilitado ou falha na geração.
 */
export const FALLBACK_MOVIES = [
  {
    movie: 'Titanic',
    aliases: ['o titanic', 'titanic'],
    emojis: '🚢 🧊 💔 🏊‍♂️ 💎',
    synopsis: 'Um romance proibido em alto mar que colidiu com o destino antes de chegar ao porto.',
    hints: [
      'Lançado no final da década de 1990; drama épico e romance histórico.',
      'Frase marcante: "Eu sou o rei do mundo!"',
      'Dirigido por James Cameron, estrelado por Leonardo DiCaprio e Kate Winslet.',
    ],
  },
  {
    movie: 'O Senhor dos Anéis',
    aliases: ['senhor dos aneis', 'o senhor dos aneis', 'lord of the rings', 'lotr'],
    emojis: '🧙‍♂️ 💍 🌋 🧝‍♂️ 🗡️',
    synopsis: 'Um pequeno herói viaja por terras perigosas para destruir um artefato sombrio no fogo.',
    hints: [
      'Trilogia de fantasia épica lançada no início dos anos 2000.',
      'Um mago de barba branca e chapéu pontudo lidera uma comitiva de bravos guerreiros.',
      'A trama central gira em torno de destruir um anel dourado na Montanha da Perdição.',
    ],
  },
  {
    movie: 'Matrix',
    aliases: ['o matrix', 'matrix', 'the matrix'],
    emojis: '💊 🕶️ 💻 🟢 🥋',
    synopsis: 'Um programador descobre que o mundo real é uma ilusão digital controlada por inteligências artificiais.',
    hints: [
      'Ficção científica revolucionária do final dos anos 90 com estética cyberpunk verde.',
      'O protagonista recebe a escolha entre tomar a pílula azul ou a pílula vermelha.',
      'Keanu Reeves desvia de balas em câmera lenta vestindo um sobretudo preto.',
    ],
  },
  {
    movie: 'Jurassic Park',
    aliases: ['parque dos dinossauros', 'jurassic park', 'o parque dos dinossauros'],
    emojis: '🦖 🏝️ 🚙 🧬 ⚡',
    synopsis: 'Cientistas recriam predadores extintos em uma ilha isolada, mas o sistema de segurança falha.',
    hints: [
      'Clássico dos anos 90 dirigido por Steven Spielberg.',
      'O DNA pré-histórico foi extraído de mosquitos fossilizados em âmbar.',
      'Um Tiranossauro Rex caça visitantes em jipes durante uma tempestade tropical.',
    ],
  },
  {
    movie: 'O Rei Leão',
    aliases: ['rei leao', 'o rei leao', 'the lion king'],
    emojis: '🦁 👑 🌅 🐗 🐒',
    synopsis: 'Um jovem herdeiro da savana precisa superar a perda do pai e recuperar seu reino usurpado.',
    hints: [
      'Animação lendária da Disney de 1994 com trilha de Elton John.',
      'Filosofia sem preocupações: "Hakuna Matata".',
      'O tio malvado Scar conspira contra Mufasa para roubar a Pedra do Reino.',
    ],
  },
  {
    movie: 'De Volta Para o Futuro',
    aliases: ['de volta para o futuro', 'back to the future', 'de volta pro futuro'],
    emojis: '⚡ 🚗 🔥 ⏰ 🛹',
    synopsis: 'Um adolescente viaja décadas no tempo em um carro esportivo modificado por um cientista excêntrico.',
    hints: [
      'Comédia de ficção científica dos anos 80 estrelando Marty McFly.',
      'Para a viagem no tempo funcionar, o veículo precisa alcançar 88 milhas por hora.',
      'O carro é um DeLorean equipado com um capacitor de fluxo desenvolvido pelo Dr. Brown.',
    ],
  },
  {
    movie: 'Up: Altas Aventuras',
    aliases: ['up', 'up altas aventuras', 'altas aventuras'],
    emojis: '🎈 🏠 👴 👦 🐕',
    synopsis: 'Um velhinho rabugento amarra milhares de balões em sua casa para voar até um paraíso na América do Sul.',
    hints: [
      'Aclamada animação da Pixar lançada em 2009.',
      'O idoso ganha a companhia indesejada de um escoteiro persistente chamado Russell.',
      'Eles encontram um cachorro falante que se distrai facilmente com esquilos.',
    ],
  },
  {
    movie: 'Harry Potter',
    aliases: ['harry potter', 'hp', 'a pedra filosofal'],
    emojis: '⚡ 🧙 👓 🦉 🚂',
    synopsis: 'Um menino órfão descobre no aniversário de 11 anos que é bruxo e é convidado para um castelo mágico.',
    hints: [
      'Série de filmes baseada nos livros de J.K. Rowling.',
      'O protagonista tem uma cicatriz em forma de raio na testa e estuda na casa Grifinória.',
      'Ele embarca para Hogwarts na plataforma 9 ¾ da estação de trem.',
    ],
  },
  {
    movie: 'Vingadores: Ultimato',
    aliases: ['vingadores ultimato', 'os vingadores ultimato', 'avengers endgame', 'ultimato'],
    emojis: '🦸 🧤 💎 ⏳ 🔨',
    synopsis: 'Após metade do universo ser dizimada, os heróis sobreviventes viajam no tempo para desfazer a catástrofe.',
    hints: [
      'O maior blockbuster da Marvel Studios, lançado em 2019.',
      'Frase emocionante: "Eu te amo três mil."',
      'O Homem de Ferro usa as Joias do Infinito e diz: "Eu sou o Homem de Ferro".',
    ],
  },
  {
    movie: 'O Auto da Compadecida',
    aliases: ['o auto da compadecida', 'auto da compadecida'],
    emojis: '🌵 🍞 🐕 🥖 ⚖️',
    synopsis: 'Dois sertanejos espertos sobrevivem a cangaceiros, coronéis e chegam até o julgamento divino no além.',
    hints: [
      'Obra-prima do cinema e literatura brasileira baseada na peça de Ariano Suassuna.',
      'João Grilo e Chicó são os dois melhores amigos protagonistas no sertão paraibano.',
      'Frase clássica de Chicó: "Não sei, só sei que foi assim!".',
    ],
  },
  {
    movie: 'Cidade de Deus',
    aliases: ['cidade de deus', 'cidade de deus o filme'],
    emojis: '📷 🔫 🏃‍♂️ 🐔 🏙️',
    synopsis: 'Um jovem morador de uma favela carioca busca se tornar fotógrafo em meio à guerra do tráfico nos anos 70.',
    hints: [
      'Um dos filmes brasileiros mais premiados e aclamados internacionalmente.',
      'Frase famosa: "Dadinho o c*ralho, meu nome agora é Zé Pequeno!".',
      'O protagonista e narrador da história se chama Buscapé.',
    ],
  },
  {
    movie: 'Star Wars',
    aliases: ['star wars', 'guerra nas estrelas', 'o imperio contra ataca', 'uma nova esperanca'],
    emojis: '🌌 ⚔️ 🤖 🛸 🪐',
    synopsis: 'Uma aliança rebelde luta contra um império galáctico opressor liderado por um vilão de máscara preta.',
    hints: [
      'A franquia de ópera espacial mais influente da história do cinema.',
      'Cavaleiros empunham sabres de luz coloridos e manipulam uma energia mística chamada A Força.',
      'Frase icônica do cinema: "Não, eu sou seu pai!".',
    ],
  },
  {
    movie: 'Piratas do Caribe',
    aliases: ['piratas do caribe', 'pirates of the caribbean', 'a maldicao do perola negra'],
    emojis: '🏴‍☠️ ⚓ 🪙 🦜 🗡️',
    synopsis: 'Um capitão excêntrico busca recuperar seu navio lendário de piratas amaldiçoados pela lua cheia.',
    hints: [
      'Franquia de aventura marítima da Disney estrelada por Johnny Depp.',
      'O navio mais rápido dos sete mares se chama Pérola Negra.',
      'O protagonista sempre pergunta por que o rum acabou e se chama Capitão Jack Sparrow.',
    ],
  },
  {
    movie: 'Clube da Luta',
    aliases: ['clube da luta', 'fight club'],
    emojis: '🧼 🥊 👔 🏢 👥',
    synopsis: 'Um homem insone conhece um vendedor de sabão misterioso e juntos criam uma organização secreta.',
    hints: [
      'Filme cult dos anos 90 dirigido por David Fincher estrelando Brad Pitt.',
      'A primeira regra absoluta é: você não fala sobre isso.',
      'O protagonista descobre que Tyler Durden e ele são a mesma pessoa.',
    ],
  },
  {
    movie: 'Interestelar',
    aliases: ['interestelar', 'interstellar'],
    emojis: '🚀 🪐 🌽 🕳️ ⏳',
    synopsis: 'Com a Terra à beira da extinção, pilotos viajam por um buraco de minhoca em busca de um novo lar para a humanidade.',
    hints: [
      'Ficção científica existencial de Christopher Nolan lançada em 2014.',
      'A relatividade do tempo faz com que cada hora em um planeta aquático equivalha a 7 anos na Terra.',
      'O astronauta Cooper tenta se comunicar com a filha Murph através da estante de livros.',
    ],
  },
  {
    movie: 'Shrek',
    aliases: ['shrek', 'o shrek'],
    emojis: '🧅 💚 🏰 🫏 🐉',
    synopsis: 'Um monstro verde antissocial precisa resgatar uma princesa de uma torre para ter seu pântano de volta.',
    hints: [
      'Animação cômica e paródia de contos de fadas da DreamWorks lançada em 2001.',
      'O protagonista explica que ogros são como cebolas: têm camadas.',
      'Ele viaja acompanhado de um Burro falante que se apaixona por um Dragão fêmea.',
    ],
  },
];
