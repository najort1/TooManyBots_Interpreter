/**
 * Fallback estático de personalidades para o Desafio Diário (who_am_i).
 * Figuras históricas, atletas, cientistas, artistas e ícones em 1ª pessoa.
 */
export const FALLBACK_WHO_AM_I = [
  /* ---------- 🔬 Ciência, Invenção & Tecnologia ---------- */
  {
    name: 'Santos Dumont',
    aliases: ['alberto santos dumont', 'santos dumont'],
    intro: 'Minhas criações mudaram os céus do mundo, mas meu coração sempre pertenceu ao Brasil. Quem sou eu?',
    hints: [
      'Atuei no campo da aviação e engenharia no final do século XIX e início do século XX.',
      'Fiquei mundialmente famoso ao pilotar o aeroplano 14-Bis e o Demoiselle em Paris.',
      'Sou amplamente considerado o "Pai da Aviação" no Brasil e nasci em Minas Gerais.',
    ],
  },
  {
    name: 'Marie Curie',
    aliases: ['marie curie', 'curie', 'madame curie'],
    intro: 'Passei minha vida em laboratórios pesquisando a luz misteriosa dos átomos, sem me importar com o perigo que ela trazia.',
    hints: [
      'Fui uma física e química polonesa pioneira no estudo da radioatividade.',
      'Fui a primeira pessoa e única mulher a ganhar dois prêmios Nobel em áreas científicas distintas (Física e Química).',
      'Descobri dois novos elementos químicos: o Polônio e o Rádio.',
    ],
  },
  {
    name: 'Albert Einstein',
    aliases: ['einstein', 'albert einstein'],
    intro: 'Para mim, a imaginação era mais importante que o conhecimento. Mostrei que até o tempo e o espaço são relativos.',
    hints: [
      'Físico teórico de cabelos despenteados que revolucionou a física moderna no início do século XX.',
      'Formulei a famosa equação de equivalência de massa-energia: E = mc².',
      'Ganhei o Prêmio Nobel de Física em 1921 por explicar o efeito fotoelétrico.',
    ],
  },
  {
    name: 'Isaac Newton',
    aliases: ['newton', 'isaac newton', 'sir isaac newton'],
    intro: 'Uma maçã caindo no pomar me inspirou a formular as leis que governam o movimento de tudo na Terra e nos céus.',
    hints: [
      'Físico, matemático e astrônomo inglês do século XVII, autor da monumental obra "Principia".',
      'Formulei as três leis do movimento e a lei da gravitação universal.',
      'Também inventei o telescópio refletor e desenvolvi o cálculo infinitesimal.',
    ],
  },
  {
    name: 'Nikola Tesla',
    aliases: ['tesla', 'nikola tesla'],
    intro: 'Dominava os relâmpagos e sonhava com energia livre e sem fios para toda a humanidade enquanto trabalhava noite adentro.',
    hints: [
      'Engenheiro e inventor sérvio-americano pioneiro do eletromagnetismo moderno.',
      'Fui o grande defensor do sistema de Corrente Alternada (AC) na famosa "Guerra das Correntes".',
      'Criei a bobina que leva meu nome e registrei centenas de patentes fundamentais para o rádio e a robótica.',
    ],
  },
  {
    name: 'Charles Darwin',
    aliases: ['darwin', 'charles darwin'],
    intro: 'A bordo de um veleiro inglês, observei tentilhões e fósseis que me revelaram o grande segredo da árvore da vida.',
    hints: [
      'Naturalista e biólogo britânico do século XIX que viajou pelo mundo a bordo do navio HMS Beagle.',
      'Minha visita às Ilhas Galápagos foi fundamental para consolidar minhas ideias.',
      'Escrevi o clássico "A Origem das Espécies", apresentando ao mundo a teoria da evolução pela seleção natural.',
    ],
  },
  {
    name: 'Ada Lovelace',
    aliases: ['ada lovelace', 'lovelace'],
    intro: 'Filha de poeta, enxerguei na máquina de tear e engrenagens o futuro dos cálculos e criei o primeiro algoritmo da história.',
    hints: [
      'Matemática e escritora inglesa do século XIX, filha do célebre poeta Lord Byron.',
      'Trabalhei com Charles Babbage no projeto pioneiro da Máquina Analítica.',
      'Sou amplamente reconhecida como a primeira programadora de computadores da história.',
    ],
  },
  {
    name: 'Galileu Galilei',
    aliases: ['galileu', 'galileu galilei', 'galileo'],
    intro: 'Apontei minha luneta para a Lua e os planetas, desafiando dogmas ao afirmar que a Terra gira ao redor do Sol.',
    hints: [
      'Físico, astrônomo e matemático italiano do século XVI e XVII, pai da ciência moderna.',
      'Descobri as quatro maiores luas de Júpiter e defendi com coragem o modelo heliocêntrico de Copérnico.',
      'Fui julgado pela Inquisição e a frase "E pur si muove" ("E no entanto, ela se move") é associada à minha história.',
    ],
  },
  {
    name: 'Stephen Hawking',
    aliases: ['stephen hawking', 'hawking'],
    intro: 'Preso a uma cadeira e falando através de uma voz computadorizada, viajei com a mente até as profundezas dos buracos negros.',
    hints: [
      'Físico teórico e cosmólogo britânico contemporâneo que conviveu durante décadas com a ELA.',
      'Descobri que buracos negros emitem radiação térmica (hoje conhecida pelo meu nome).',
      'Escrevi o best-seller mundial "Uma Breve História do Tempo", popularizando a ciência para milhões.',
    ],
  },
  {
    name: 'Steve Jobs',
    aliases: ['steve jobs', 'jobs'],
    intro: 'Comecei em uma garagem da Califórnia e coloquei mil músicas no seu bolso, além da internet inteira na palma da sua mão.',
    hints: [
      'Visionário e cofundador de uma das empresas de tecnologia mais valiosas do mundo.',
      'Famoso por vestir suéter preto de gola alta e conduzir apresentações lendárias no palco.',
      'Liderou a criação do Macintosh, do iPod, do iPad e do primeiro iPhone.',
    ],
  },

  /* ---------- ⚽ Esportes Lendários ---------- */
  {
    name: 'Ayrton Senna',
    aliases: ['ayrton senna', 'senna', 'airton sena'],
    intro: 'Sob a chuva, ninguém conseguia me acompanhar no asfalto. Minha bandeira sempre tremulava no lugar mais alto do pódio.',
    hints: [
      'Fui um dos maiores automobilistas de todos os tempos, tricampeão mundial de Fórmula 1.',
      'Minha rivalidade histórica com o francês Alain Prost marcou época na equipe McLaren.',
      'Meu capacete amarelo com faixas verdes e azuis é um dos maiores símbolos do esporte brasileiro.',
    ],
  },
  {
    name: 'Pelé',
    aliases: ['pele', 'edson arantes do nascimento', 'rei pele'],
    intro: 'Com apenas 17 anos encantei a Suécia e ganhei minha primeira taça mundial. Anotei mais de mil gols com a camisa 10.',
    hints: [
      'Maior jogador de futebol de todos os tempos, conhecido mundialmente como o "Rei do Futebol".',
      'O único atleta da história a vencer três Copas do Mundo (1958, 1962 e 1970).',
      'Passei praticamente toda a minha carreira brilhando com a camisa branca do Santos FC.',
    ],
  },
  {
    name: 'Michael Jordan',
    aliases: ['michael jordan', 'jordan', 'air jordan'],
    intro: 'Parecia que eu podia voar na quadra de basquete partindo da linha do lance livre com a língua de fora rumo à cesta.',
    hints: [
      'Maior jogador de basquete da história da NBA, ícone lendário vestindo a camisa 23 do Chicago Bulls.',
      'Conquistei seis títulos de campeão da NBA e seis prêmios de MVP das Finais.',
      'Minha marca de tênis com o logotipo "Jumpman" é uma das mais famosas do planeta.',
    ],
  },
  {
    name: 'Muhammad Ali',
    aliases: ['muhammad ali', 'cassius clay', 'ali'],
    intro: 'Eu flutuava como uma borboleta e picava como uma abelha no ringue, além de lutar pelos direitos civis fora dele.',
    hints: [
      'Nascido Cassius Clay, fui tricampeão mundial peso-pesado de boxe e um dos maiores ícones esportivos do século XX.',
      'Protagonizei lutas lendárias como "Rumble in the Jungle" contra George Foreman e "Thrilla in Manila" contra Joe Frazier.',
      'Minha recusa em lutar na Guerra do Vietnã e minha oratória poética me tornaram símbolo global de coragem.',
    ],
  },
  {
    name: 'Usain Bolt',
    aliases: ['usain bolt', 'bolt'],
    intro: 'Cruzei a linha de chegada batendo no peito antes de todos e comemorando com o raio mais veloz da história das pistas.',
    hints: [
      'Velocista jamaicano multicampeão olímpico, considerado o homem mais rápido de todos os tempos.',
      'Detenho os recordes mundiais históricos das provas de 100 metros (9,58s) e 200 metros (19,19s).',
      'Minha pose com os braços apontando em diagonal como um raio se tornou conhecida em todo o mundo.',
    ],
  },
  {
    name: 'Marta',
    aliases: ['marta', 'marta silva', 'marta vieira da silva', 'rainha marta'],
    intro: 'Saí do sertão de Alagoas para me tornar a maior artilheira da história das Copas do Mundo, masculina e feminina.',
    hints: [
      'Futebolista brasileira amplamente coroada como a "Rainha do Futebol".',
      'Fui eleita a Melhor Jogadora do Mundo pela FIFA seis vezes (sendo cinco consecutivas).',
      'Vesti a lendária camisa 10 da Seleção Brasileira Feminina em seis edições de Jogos Olímpicos.',
    ],
  },
  {
    name: 'Serena Williams',
    aliases: ['serena williams', 'serena'],
    intro: 'Com saques fulminantes e força inigualável, dominei as quadras de saibro, grama e cimento ao lado da minha irmã.',
    hints: [
      'Tenista norte-americana dominante da era moderna, vencedora de 23 títulos de Grand Slam de simples.',
      'Fui número 1 do mundo por centenas de semanas e conquistei quatro medalhas de ouro olímpicas.',
      'Comecei a treinar nas quadras públicas de Compton, na Califórnia, sob o comando do meu pai.',
    ],
  },
  {
    name: 'Rebeca Andrade',
    aliases: ['rebeca andrade', 'rebeca'],
    intro: 'Ao som do funk "Baile de Favela", saltei e girei no ar para me tornar a maior medalhista olímpica da história do Brasil.',
    hints: [
      'Ginasta artística paulista que superou graves cirurgias no joelho para alcançar o topo do mundo.',
      'Conquistei medalhas de ouro no salto e no solo em edições consecutivas dos Jogos Olímpicos (Tóquio e Paris).',
      'No pódio olímpico de Paris 2024, fui reverenciada com reverência de braços pelas lendas Simone Biles e Jordan Chiles.',
    ],
  },

  /* ---------- 🎵 Música & Canto ---------- */
  {
    name: 'Freddie Mercury',
    aliases: ['freddie mercury', 'mercury'],
    intro: 'Com um alcance vocal de quatro oitavas e um bigode inconfundível, fiz multidões baterem palmas ao ritmo de um hino imortal.',
    hints: [
      'Cantor, compositor e pianista britânico nascido em Zanzibar, lendário vocalista da banda de rock Queen.',
      'Compositor de clássicos absolutos como "Bohemian Rhapsody", "We Are the Champions" e "Don\'t Stop Me Now".',
      'Minha performance épica no festival Live Aid de 1985 em Wembley é considerada a maior apresentação de rock ao vivo.',
    ],
  },
  {
    name: 'Carmen Miranda',
    aliases: ['carmen miranda', 'carmem miranda'],
    intro: 'Com sapatos plataforma e um turbante repleto de frutas tropicais, levei o ritmo e o gingado do samba até a Calçada da Fama.',
    hints: [
      'Cantora e atriz que se tornou o maior símbolo internacional da cultura brasileira nos anos 1940.',
      'Fiquei conhecida internacionalmente como "A Pequena Notável" e "The Brazilian Bombshell".',
      'Gravei sucessos inesquecíveis como "O que é que a baiana tem?" e "Tico-Tico no Fubá".',
    ],
  },
  {
    name: 'Michael Jackson',
    aliases: ['michael jackson', 'rei do pop'],
    intro: 'Deslizei de costas pela pista com um chapéu inclinado e uma luva brilhante de strass, quebrando recordes com o álbum mais vendido do mundo.',
    hints: [
      'Cantor, compositor e dançarino norte-americano consagrado mundialmente como o "Rei do Pop".',
      'Criei o passo de dança "Moonwalk" e lancei o lendário álbum "Thriller" em 1982.',
      'Comecei minha carreira ainda criança liderando os irmãos no grupo The Jackson 5.',
    ],
  },
  {
    name: 'Ludwig van Beethoven',
    aliases: ['beethoven', 'ludwig van beethoven'],
    intro: 'Mesmo perdendo a audição, escutei melodias cósmicas em minha alma e compus hinos triunfantes de alegria para a humanidade.',
    hints: [
      'Compositor e pianista alemão da transição entre os períodos Clássico e Romântico da música erudita.',
      'Minha Quinta Sinfonia começa com as quatro notas mais famosas de toda a história da música.',
      'Compus a Nona Sinfonia (com a famosa "Ode à Alegria") completamente surdo.',
    ],
  },
  {
    name: 'Bob Marley',
    aliases: ['bob marley', 'marley'],
    intro: 'Com meus dreadlocks e uma guitarra de madeira, cantei sobre paz, amor, redenção e revolução nascido na Jamaica.',
    hints: [
      'Cantor e compositor jamaicano, maior expoente mundial do ritmo reggae e da cultura rastafári.',
      'Autor de clássicos planetários como "One Love", "No Woman No Cry" e "Redemption Song".',
      'Liderei o grupo The Wailers e levei uma mensagem de união que ecoa por gerações.',
    ],
  },
  {
    name: 'Elis Regina',
    aliases: ['elis regina', 'elis'],
    intro: 'Minha voz passional, gestos enérgicos e temperamento forte me renderam apelidos de furacão e pimentinha na MPB.',
    hints: [
      'Cantora gaúcha amplamente considerada por críticos como a maior voz feminina da música brasileira.',
      'Gravei com Tom Jobim o antológico álbum "Elis & Tom" em Los Angeles em 1974.',
      'Interpretei de forma visceral canções como "O Bêbado e a Equilibrista", "Águas de Março" e "Como Nossos Pais".',
    ],
  },
  {
    name: 'Raul Seixas',
    aliases: ['raul seixas', 'raulzito', 'raul'],
    intro: 'Apresentei a Sociedade Alternativa, nasci há dez mil anos atrás e me tornei a maior mosca na sopa do rock brasileiro.',
    hints: [
      'Cantor e compositor baiano pioneiro do rock nacional, carinhosamente chamado de "Maluco Beleza".',
      'Fiz uma histórica parceria de composição e ocultismo com o escritor Paulo Coelho.',
      'Autor de sucessos marcantes como "Metamorfose Ambulante", "O Dia em que a Terra Parou" e "Gita".',
    ],
  },
  {
    name: 'Tom Jobim',
    aliases: ['tom jobim', 'antonio carlos jobim', 'jobim'],
    intro: 'Ao piano de Ipanema, juntei a harmonia do jazz à poesia do Rio de Janeiro para criar a melodia brasileira mais tocada do planeta.',
    hints: [
      'Compositor, pianista, arranjador e cantor carioca, um dos maiores pilares da criação da Bossa Nova.',
      'Parceiro inseparável do poeta Vinicius de Moraes em canções eternas.',
      'Compôs "Garota de Ipanema", uma das canções mais gravadas da história da música ocidental.',
    ],
  },

  /* ---------- 📚 Literatura & Filosofia ---------- */
  {
    name: 'Machado de Assis',
    aliases: ['machado de assis', 'machado'],
    intro: 'Com ironia fina e pessimismo elegante, fundei uma academia e fiz até um defunto escrever suas próprias memórias.',
    hints: [
      'Sou um dos maiores escritores da língua portuguesa e o primeiro presidente da Academia Brasileira de Letras.',
      'Escrevi romances marcantes como "Memórias Póstumas de Brás Cubas" e "Quincas Borba".',
      'Minha personagem mais controversa se chama Capitu, famosa pelos "olhos de ressaca".',
    ],
  },
  {
    name: 'William Shakespeare',
    aliases: ['shakespeare', 'william shakespeare', 'o bardo'],
    intro: '"Ser ou não ser, eis a questão." Em versos trágicos e comédias de época, expus a alma humana no palco do Globe Theatre.',
    hints: [
      'Dramaturgo e poeta inglês do século XVI e XVII, conhecido como "O Bardo de Avon".',
      'Escrevi as maiores tragédias teatrais do ocidente, incluindo "Romeu e Julieta", "Macbeth" e "Hamlet".',
      'Minhas peças moldaram para sempre a dramaturgia e a língua inglesa moderna.',
    ],
  },
  {
    name: 'Clarice Lispector',
    aliases: ['clarice lispector', 'clarice'],
    intro: 'Nascida na Ucrânia e acolhida no Recife, mergulhei nas profundezas do fluxo de consciência feminino e no mistério do instante.',
    hints: [
      'Uma das mais influentes escritoras e jornalistas brasileiras do século XX.',
      'Autora de romances inovadores como "A Hora da Estrela", "Perto do Coração Selvagem" e "A Paixão Segundo G.H.".',
      'Meu estilo intimista, enigmático e existencialista fascina leitores e acadêmicos em todo o mundo.',
    ],
  },
  {
    name: 'Fernando Pessoa',
    aliases: ['fernando pessoa', 'pessoa'],
    intro: 'Multipliquei minha alma em vários heterônimos — de Alberto Caeiro a Álvaro de Campos — para sentir tudo de todas as maneiras.',
    hints: [
      'Maior poeta do modernismo português, nascido em Lisboa em 1888.',
      'Criador da revolucionária obra em prosa "O Livro do Desassossego" assinada por Bernardo Soares.',
      'Minha única obra poética em português publicada em vida foi a coletânea épica "Mensagem".',
    ],
  },
  {
    name: 'Friedrich Nietzsche',
    aliases: ['nietzsche', 'friedrich nietzsche'],
    intro: 'Escrevi com um martelo contra as certezas do meu tempo, anunciei a morte de deuses antigos e criei a ideia do Super-homem.',
    hints: [
      'Filósofo, ensaísta e filólogo alemão do século XIX que influenciou profundamente o pensamento moderno.',
      'Autor de livros provocativos como "Assim Falou Zaratustra", "Além do Bem e do Mal" e "Ecce Homo".',
      'Cunhou o célebre conceito do "Amor Fati" e do "Eterno Retorno".',
    ],
  },
  {
    name: 'Monteiro Lobato',
    aliases: ['monteiro lobato', 'lobato'],
    intro: 'Criei um sítio mágico onde uma boneca de pano falava pelos cotovelos, um sabugo de milho era sábio e o folclore ganhava vida.',
    hints: [
      'Escritor e editor paulista pioneiro da literatura infantil no Brasil.',
      'Criador do universo imortal do "Sítio do Picapau Amarelo" e da personagem Emília.',
      'Também criou o personagem caipira Jeca Tatu e foi um fervoroso defensor do petróleo nacional.',
    ],
  },

  /* ---------- 🏛️ Figuras Históricas & Líderes ---------- */
  {
    name: 'Cleopatra',
    aliases: ['cleopatra', 'cleópatra'],
    intro: 'Com inteligência política e domínio de várias línguas, governei o império do Nilo e seduzi os homens mais poderosos de Roma.',
    hints: [
      'Última rainha e faraó do Reino Ptolemaico do Antigo Egito.',
      'Formei alianças amorosas e estratégicas famosas com Júlio César e posteriormente com Marco Antônio.',
      'Segundo a lenda, encerrei minha própria vida permitindo que uma serpente áspide me picasse.',
    ],
  },
  {
    name: 'Zumbi dos Palmares',
    aliases: ['zumbi', 'zumbi dos palmares'],
    intro: 'Nas serras de Alagoas liderei a maior comunidade livre de escravizados das Américas, tornando-me símbolo eterno de resistência.',
    hints: [
      'Último e mais lendário líder do Quilombo dos Palmares no século XVII.',
      'Lutei bravamente contra as investidas coloniais portuguesas e os bandeirantes.',
      'O dia de minha morte (20 de novembro) é celebrado em todo o país como o Dia Nacional da Consciência Negra.',
    ],
  },
  {
    name: 'Julio Cesar',
    aliases: ['julio cesar', 'júlio césar', 'julius caesar'],
    intro: 'Cruzei o rio Rubicão dizendo que a sorte estava lançada, conquistei a Gália e fui traído em pleno Senado de Roma.',
    hints: [
      'Líder militar e estadista romano cuja ascensão e ditadura culminaram na transição da República para o Império.',
      'Famoso por proferir a concisa frase de vitória militar: "Veni, vidi, vici" ("Vim, vi, venci").',
      'Fui assassinado nos Idos de Março de 44 a.C. por senadores conspiradores, incluindo Brutus.',
    ],
  },
  {
    name: 'Joana d\'Arc',
    aliases: ['joana d arc', 'joana d\'arc', 'joana darc'],
    intro: 'Jovem camponesa guiada por vozes sagradas, vesti armadura de cavaleiro para liderar o exército francês antes de arder na fogueira.',
    hints: [
      'Heroína nacional francesa e santa canonizada que atuou na fase final da Guerra dos Cem Anos.',
      'Liderou o levantamento decisivo do cerco inglês à cidade de Orleans com apenas 17 anos.',
      'Foi capturada pelos ingleses e injustamente queimada viva em Rouen sob acusação de heresia.',
    ],
  },
  {
    name: 'Nelson Mandela',
    aliases: ['nelson mandela', 'mandela', 'madiba'],
    intro: 'Passei 27 anos encarcerado em uma cela úmida de ilha sem nunca perder a esperança de ver minha nação livre do preconceito racial.',
    hints: [
      'Líder anti-apartheid, ativista e primeiro presidente negro democraticamente eleito da África do Sul.',
      'Ganhou o Prêmio Nobel da Paz em 1993 por liderar a transição pacífica para o fim da segregação racial.',
      'Conhecido afetuosamente pelo nome de seu clã xhosa: "Madiba".',
    ],
  },
  {
    name: 'Mahatma Gandhi',
    aliases: ['gandhi', 'mahatma gandhi'],
    intro: 'Com túnica simples de tear manual e a força da não violência ativa, libertei meu povo do domínio colonial britânico.',
    hints: [
      'Líder espiritual e político do movimento de independência da Índia.',
      'Desenvolveu a filosofia da "Satyagraha" (resistência pacífica e desobediência civil sem armas).',
      'Liderou a histórica "Marcha do Sal" em 1930 e seu aniversário é o Dia Internacional da Não-Violência.',
    ],
  },
  {
    name: 'Tiradentes',
    aliases: ['tiradentes', 'joaquim jose da silva xavier'],
    intro: 'Alferes e dentista prático, sonhei com a liberdade da minha pátria contra o jugo da Coroa e paguei com a própria vida na forca.',
    hints: [
      'Patrono cívico da nação brasileira e líder mártir da Inconfidência Mineira em Vila Rica.',
      'Foi o único dos conjurados condenado à pena de morte por enforcamento no Rio de Janeiro em 1792.',
      'O dia 21 de abril é feriado nacional em homenagem à minha memória e sacrifício.',
    ],
  },
  {
    name: 'Dom Pedro II',
    aliases: ['dom pedro ii', 'pedro ii', 'd pedro ii'],
    intro: 'Assumi o trono ainda menino e governei um império tropical por quase meio século, apaixonado por livros, ciência e estrelas.',
    hints: [
      'Segundo e último imperador do Império do Brasil, governando de 1840 a 1889.',
      'Patrono das artes, da astronomia e da educação, conhecido por sua sobriedade pessoal e vasta erudição.',
      'Foi deposto pelo golpe militar republicano de 1889 e faleceu exilado em Paris.',
    ],
  },

  /* ---------- 🎨 Artes Visuais & Cinema ---------- */
  {
    name: 'Leonardo da Vinci',
    aliases: ['da vinci', 'leonardo da vinci'],
    intro: 'Pintei o sorriso mais enigmático da história, projetei máquinas voadoras e estudei a anatomia humana séculos à frente do meu tempo.',
    hints: [
      'Maior polímata e mestre do Renascimento italiano, nascido em Florença.',
      'Além de pintor, atuei como inventor, cientista, escultor e arquiteto.',
      'Pintei o afresco de "A Última Ceia" e o retrato mais visitado do Museu do Louvre: a "Mona Lisa".',
    ],
  },
  {
    name: 'Frida Kahlo',
    aliases: ['frida kahlo', 'frida'],
    intro: 'Transformei minhas dores, acidentes e amores intensos em telas repletas de cores vivas e autorretratos inesquecíveis.',
    hints: [
      'Pintora mexicana ícone do surrealismo e do modernismo latino-americano.',
      'Vivi um relacionamento turbulento com o famoso muralista Diego Rivera na icônica "Casa Azul".',
      'Minha sobrancelha marcante e arranjos de flores no cabelo se tornaram símbolos mundiais de arte e resistência.',
    ],
  },
  {
    name: 'Vincent van Gogh',
    aliases: ['van gogh', 'vincent van gogh'],
    intro: 'Pincelei noites estreladas com redemoinhos de tinta amarela e azul, incompreendido em vida mas idolatrado pela eternidade.',
    hints: [
      'Pintor pós-impressionista holandês do século XIX, autor de obras de intensa carga emocional.',
      'Pintei telas lendárias como "A Noite Estrelada", "Girassóis" e "Quarto em Arles".',
      'Mantive uma famosa correspondência de cartas confessionais com meu irmão mais novo, Theo.',
    ],
  },
  {
    name: 'Charlie Chaplin',
    aliases: ['chaplin', 'charlie chaplin', 'carlitos'],
    intro: 'Com bengala, sapatos largos, chapéu-coco e passos desengonçados, fiz o cinema mudo rir e chorar sob as engrenagens dos novos tempos.',
    hints: [
      'Ator, cineasta e compositor britânico, uma das figuras mais importantes da era do cinema clássico.',
      'Criei o eterno personagem do vagabundo "Carlitos" (The Tramp).',
      'Dirigi e estrelei obras-primas como "Tempos Modernos", "O Garoto" e "O Grande Ditador".',
    ],
  },
  {
    name: 'Tarsila do Amaral',
    aliases: ['tarsila do amaral', 'tarsila'],
    intro: 'Com cores caipiras e pés gigantes sob um cacto do sertão, pintei a tela que deu origem ao Manifesto Antropofágico.',
    hints: [
      'Pintora e desenhista paulista, uma das principais figuras da Semana de Arte Moderna de 1922.',
      'Pintei a obra mais valorizada da arte brasileira: o icônico "Abaporu" (1928).',
      'Também pintei o monumental painel social "Operários" retratando a diversidade dos trabalhadores fabris.',
    ],
  },
  {
    name: 'Oscar Niemeyer',
    aliases: ['oscar niemeyer', 'niemeyer'],
    intro: 'Aborreci-me com o ângulo reto e a linha dura dos homens e desenhei catedrais e palácios guiado pelas curvas das montanhas e das mulheres.',
    hints: [
      'Arquiteto brasileiro de renome internacional, pioneiro na exploração plástica do concreto armado.',
      'Principal arquiteto responsável pelos edifícios monumentais da construção de Brasília.',
      'Projetou o Palácio da Alvorada, o Congresso Nacional, a Catedral de Brasília e o Museu de Arte Contemporânea de Niterói.',
    ],
  },
];
