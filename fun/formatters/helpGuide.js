import { FUN_COMMAND_ALIASES } from '../constants.js';

/**
 * Ajuda modular do Fun — índice curto + `/ajuda <tema>`.
 * Evita parede de texto no WhatsApp.
 */

function pfx(prefix) {
  return String(prefix || '/');
}

function norm(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9_]/g, '');
}

/** @type {ReadonlyArray<{ id: string, title: string, aliases: string[] }>} */
export const HELP_TOPICS = Object.freeze([
  { id: 'basico', title: 'Básico', aliases: ['basico', 'perfil', 'rank', 'inicio', 'home', 'conquistas', 'badges', 'rankconquistas'] },
  {
    id: 'economia',
    title: 'Economia',
    aliases: [
      'economia',
      'loja',
      'mercado',
      'bolsa',
      'rua',
      'armas',
      'carteira',
      'coins',
      'negocio',
      'negocios',
      'propriedade',
      'propriedades',
      'cartas',
      'cards',
    ],
  },
  {
    id: 'mundo',
    title: 'Mundo & auto',
    aliases: [
      'mundo',
      'automatico',
      'automaticos',
      'auto',
      'relogio',
      'jornal',
      'noticia',
      'noticias',
      'grouptimes',
      'thegrouptimes',
      'quiet',
      'madrugada',
      'passivo',
      'renda',
      'comojoga',
      'explicacao',
      'explicacoes',
      'sistema',
      'world',
      'roles',
    ],
  },
  { id: 'social', title: 'Social', aliases: ['social', 'casar', 'marry', 'ship', 'reacao', 'reacoes', 'kiss', 'hug', 'nsfw', 'h', 'hentai', 'despedir', 'despedida'] },
  { id: 'emprego', title: 'Emprego', aliases: ['emprego', 'trabalho', 'job', 'clt'] },
  { id: 'jogos', title: 'Jogos', aliases: ['jogos', 'games', 'cf', 'aposta', 'desafio', 'responder', 'dica', 'skip'] },
  {
    id: 'cassino',
    title: 'Cassino',
    aliases: ['cassino', 'casino', 'roleta', 'bingo', 'bj', 'crash', 'dados', 'duelo'],
  },
  {
    id: 'zoeira',
    title: 'Zoeira',
    aliases: [
      'zoeira',
      'chaos',
      'fofoca',
      'oraculo',
      'tarot',
      'lore',
      'roast',
      'qmp',
      'maisprovavel',
      'quememaisprovavel',
    ],
  },
  {
    id: 'faccoes',
    title: 'Panelinhas',
    aliases: ['faccoes', 'faccao', 'panelinha', 'panelinhas', 'missao', 'times'],
  },
  { id: 'midia', title: 'Mídia', aliases: ['midia', 'media', 'fig', 'figpack', 'figurinha', 'sticker', 'gerar', 'imaginar', 'imagem', 'tok', 'insta', 'x', 'yt', 'figtok', 'figinsta', 'figx', 'figyt'] },
  { id: 'privado', title: 'Privado', aliases: ['privado', 'dm', 'pv', 'grupo'] },
  { id: 'admin', title: 'Administração', aliases: ['admin', 'administracao', 'adm', 'mod', 'gestao'] },
]);

const TOPIC_BY_ALIAS = (() => {
  const m = new Map();
  for (const t of HELP_TOPICS) {
    for (const a of t.aliases) m.set(a, t.id);
  }
  return m;
})();

export function resolveHelpTopic(token) {
  const t = norm(token);
  if (!t) return null;
  return TOPIC_BY_ALIAS.get(t) || null;
}

function formatIndex(p) {
  return [
    '🎮 *Fun — ajuda*',
    '',
    '*Temas* · digite o nome:',
    `• \`${p}ajuda basico\` · \`${p}ajuda economia\``,
    `• \`${p}ajuda mundo\` · \`${p}ajuda social\``,
    `• \`${p}ajuda emprego\` · \`${p}ajuda jogos\``,
    `• \`${p}ajuda cassino\` · \`${p}ajuda zoeira\``,
    `• \`${p}ajuda panelinha\` · \`${p}ajuda midia\``,
    `• \`${p}ajuda privado\` · \`${p}ajuda admin\``,
    '',
    '*Atalhos do dia*',
    `\`${p}daily\` · \`${p}saldo\` · \`${p}rank\` · \`${p}mercado\``,
    `\`${p}bolsa\` · \`${p}negocio\` · \`${p}cartas\` · \`${p}conquistas\``,
    `\`${p}loja\` · \`${p}cf 20 cara\` · \`${p}fig\``,
    '',
    `_Ex.: \`${p}ajuda mundo\` (o que roda sozinho) · \`${p}ajuda economia\`_`,
  ].join('\n');
}

function topicBasico(p) {
  return [
    '👤 *Básico*',
    '',
    `\`${p}xp\` / \`${p}perfil\` — você · \`${p}perfil @user\``,
    `\`${p}perfil set <texto>\` — apelido, bio, niver, extras (IA extrai)`,
    `\`${p}perfil limpar\` · \`${p}perfil reset @user\` (admin)`,
    `\`${p}rank\` — top XP · \`${p}rankcoins\` — coins`,
    `\`${p}topmsg\` — quem mais fala`,
    `\`${p}daily\` — recompensa diária`,
    `\`${p}coins\` / \`${p}saldo\` · \`${p}pay 50 @user\``,
    `\`${p}conquistas\` — resumo · \`faltam\` · \`secretas\` · \`<categoria>\` · \`info <nome>\``,
    `\`${p}rankconquistas\` — ranking de conquistas e pioneiros`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicEconomia(p) {
  return [
    '💰 *Economia*',
    '',
    '*Loja*',
    `\`${p}loja\` · \`${p}comprar chave_armas\` · \`${p}comprar boost_xp\``,
    '',
    '*Rua & armas*',
    `\`${p}mercado\` · \`${p}armas\` · \`${p}adquirir gasolina\``,
    `\`${p}inventario\` · \`${p}bazar\` · \`${p}vender <id> <preço>\``,
    `\`${p}consertar <id>\` · \`${p}assaltar\` (banco · lojinha · @user)`,
    '',
    '*Bolsa*',
    `\`${p}bolsa\` — cotações · \`${p}carteira\` — suas ações`,
    `\`${p}bolsa comprar bombatech 3\``,
    `\`${p}bolsa vender pato 1\``,
    '_Link no `/bolsa`: gráficos, ATH e o que cada empresa faz (só ver)_',
    '',
    '*Negócios*',
    `\`${p}negocio\` · \`${p}negocio comprar barraca\``,
    `\`${p}coletar\` · \`${p}negocio consertar barraca\``,
    '',
    '*Cartas*',
    `\`${p}cartas\` · \`${p}cartas abrir 1\` (30c/pack)`,
    `\`${p}cartas favoritar <id>\` · \`${p}cartas trocar <id> @user\``,
    `\`${p}cartas vender <id> <preço>\` · compra no \`${p}bazar\``,
    '',
    `_Como o mundo gira sozinho: \`${p}ajuda mundo\`_`,
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

/**
 * Explica o que o bot faz sozinho + lógica leve de economia (sem lista de comandos).
 */
function topicMundo(p) {
  return [
    '🌍 *Mundo & automático*',
    '_O bot age no grupo sem ninguém digitar — exceto madrugada._',
    '',
    '*Relógio do mundo*',
    '• A cada ~45s o bot olha o grupo (preços, eventos, reposição).',
    '• *1h–6h* (horário de Brasília): silêncio — sem notícia de mercado nem evento aleatório.',
    '• Exceção: o *jornal* das 23:59 ainda pode sair (fecha o dia).',
    '',
    '*Mercado de rua*',
    '• Preços de gasolina, armas, etc. *andam sozinhos*.',
    '• De tempos em tempos chega *notícia de bairro* com o que subiu/caiu.',
    '• O texto da notícia acompanha o % real (não inventa alta se caiu).',
    `\`${p}mercado\` · \`${p}bolsa\` pra ver agora.`,
    '',
    '*Negócios (renda passiva)*',
    '• Você compra com coins; o *caixa do negócio enche sozinho* (~15 min).',
    `• O dinheiro *não* cai no saldo até \`${p}coletar\`.`,
    '• Caixa cheio = alvo: assalto em player pode roubar o caixa e danificar o ponto.',
    `• Vida baixa = renda menor → \`${p}negocio consertar <id>\`.`,
    '',
    '*The Group Times*',
    '• Jornal automático ~*23:59* sobre o que a galera conversou durante o dia.',
    '• Manchetes, fofocas que realmente renderam e frases marcantes — sem inventar capítulo.',
    `\`${p}carta <texto>\` — manda carta pra redação; as melhores entram em CARTAS DOS LEITORES (máx. 3/dia).`,
    '• Fora isso é automático — só ler quando o bot postar.',
    '',
    '*Eventos do grupo*',
    '• Trégua / happy hour o *bot sorteia* (surpresa).',
    `\`${p}evento\` só mostra se tem algo rolando.`,
    '• Também identifico rolês anunciados pela galera.',
    `\`${p}roles\` lista os identificados · \`${p}removerrole <id>\` remove um item.`,
    '',
    '*Conquistas*',
    '• Desbloqueiam sozinhas quando você bate a meta.',
    `• O bot anuncia no grupo; lista em \`${p}conquistas\`.`,
    '',
    '*De onde vem coin (visão rápida)*',
    '• Diário, freela, emprego, heist banco/lojinha, vitórias, coleta de negócio.',
    '• Some em loja, mercado, aposta, cassino, assalto falho, divórcio…',
    '• Heist de NPC costuma render *mais* que roubar player.',
    '',
    `*Comandos de economia:* \`${p}ajuda economia\``,
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicSocial(p, nsfwPermitted) {
  const nsfwLine = nsfwPermitted
    ? [
        '*NSFW*',
        `\`${p}anal\` · \`${p}blowjob\` · \`${p}cum\` · \`${p}fuck\` · \`${p}neko\``,
        `\`${p}pussylick\` · \`${p}solo\` · \`${p}solo_male\` · \`${p}yaoi\` · \`${p}yuri\``,
      ]
    : [
        '*NSFW* (apenas grupos que ativaram)',
        `Vote com \`${p}nsfw_enable\` para liberar.`,
      ];
  return [
    '💛 *Social*',
    '',
    `\`${p}marry @user\` → \`${p}aceitar\` / \`${p}recusar\``,
    `\`${p}divorce\` · \`${p}ship @a @b\``,
    '',
    '*NSFW reações*',
    `\`${p}kiss\` · \`${p}hug\` · \`${p}pat\` · \`${p}slap\` · \`${p}cuddle\``,
    `\`${p}bite\` · \`${p}lick\` · \`${p}poke\` · \`${p}handhold\` · \`${p}nom\``,
    `\`${p}highfive\` · \`${p}wave\``,
    '*Memes*',
    `\`${p}happy\` · \`${p}cry\` · \`${p}laugh\` · \`${p}bruh\` · \`${p}sus\``,
    '*Despedidas*',
    `\`${p}despedir @user\` — verso poético de despedida`,
    `\`${p}despedida\` — ranking de despedidas`,
    ...nsfwLine,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicEmprego(p) {
  return [
    '💼 *Emprego*',
    '',
    `\`${p}emprego\` — cargos`,
    `\`${p}emprego bombeiro\` — teste no celular`,
    `\`${p}demitir sim\` — sair · salário no \`${p}daily\``,
    `\`${p}trabalhar\` — freela (à parte do CLT)`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicJogos(p) {
  return [
    '🎲 *Jogos*',
    '',
    `\`${p}cf 20 cara\` — cara ou coroa`,
    `\`${p}sorte\` — chance free`,
    `\`${p}aposta @user 20 cara\` — duelo de moeda`,
    `• Quem recebeu o desafio responde pelos botões ou com \`${p}aceitar\` ou \`${p}recusar\`.`,
    `\`${p}roletarussa\` → \`${p}puxar\` — sem XP 15 min se morrer`,
    '',
    '*Desafio Diário*',
    `\`${p}responder <palpite>\` — responder desafio diário`,
    `\`${p}dica\` — pedir dica do desafio diário`,
    `\`${p}skip\` ou \`${p}trocar desafio\` — votar para pular (3 votos)`,
    `\`${p}desafio status\` — status do desafio ativo`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicCassino(p) {
  return [
    '🎰 *Cassino*',
    '',
    `\`${p}roleta 20 vermelho\` · \`${p}slot 15\` · \`${p}jackpot\``,
    `\`${p}crash 20\` → \`${p}sair\` (cashout)`,
    `\`${p}bj 25\` → \`${p}hit\` / \`${p}stand\``,
    `\`${p}dados @user 30\` — duelo de dados d20`,
    `• Responda pelos botões do duelo ou digite \`${p}aceitar\` ou \`${p}recusar\`.`,
    `\`${p}torneio 20\` · \`${p}rankcassino\``,
    `\`${p}bingo 15\` · \`${p}bingo start\` · \`${p}bingo solo 15\``,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicZoeira(p) {
  return [
    '🤡 *Zoeira*',
    '',
    `\`${p}qmp\` — Quem é Mais Provável? (1 pesada a cada 4 normais)`,
    `\`${p}qmp pesada\` — força modo Amigos de Merda`,
    `\`${p}qmp pular aula\` — pergunta custom · marque alguém pra votar`,
    `\`${p}qmp rank\` — ranking semanal (reseta segunda)`,
    `\`${p}qmp historico\` — últimas rodadas + ganhador`,
    `\`${p}qmp fechar\` — encerra a rodada`,
    `\`${p}tarot minha pergunta\` — tiragem séria de arcanos`,
    `\`${p}cancelar @user\` · \`${p}fofoca @user\``,
    `\`${p}oraculo Vou namorar?\` — IA maluca (≠ tarô sério)`,
    `\`${p}illuminati\` — conspiração aleatória`,
    `\`${p}roast @user\` — humilhação com fatos do bot`,
    `\`${p}lore\` — memória do grupo`,
    `\`${p}esquecelore @user\` · \`${p}esquecelore tudo sim\``,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicFaccoes(p) {
  return [
    '🏴‍☠️ *Panelinhas*',
    '',
    `\`${p}panelinha criar|entrar|sair|doar|rank|info\``,
    `\`${p}panelinha\` — relatório CIA · \`${p}comopanelinha\` — guia`,
    `\`${p}ponte\` · \`${p}missao\` · \`${p}squad\``,
    `\`${p}evento\` — status (trégua/happy o *bot* sorteia)`,
    '',
    `_Alias legado: \`${p}faccao\` (mesmo comando)_`,
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicMidia(p) {
  return [
    '🖼️ *Mídia*',
    '',
    '*Figurinhas*',
    `\`${p}fig\` / \`${p}figurinha\` — vira sticker`,
    '• legenda na mídia *ou* responda a mídia com o comando',
    `\`${p}figaudio\` — figurinha *com som*: mande o vídeo (legenda \`${p}figaudio\`) ou responda um vídeo`,
    `• foto também vale: responda um áudio e use a legenda \`${p}figaudio\` na foto`,
    '',
    '*Pacotes pessoais* — até 5 nomes distintos, 60 figurinhas por pacote',
    `\`${p}figpack criar Memes\` — cria o pacote`,
    `\`${p}figpack add\` — cite a figurinha ou envie em até 2 minutos e escolha o pacote em até 60 s`,
    `\`${p}figpack add Memes\` — salva direto em Memes e detecta o som automaticamente`,
    `\`${p}figpack cancelar\` — cancela a espera pela figurinha`,
    `\`${p}figpack listar\` — mostra seus pacotes e quais figurinhas têm som`,
    `\`${p}figpack tocar 1 Memes\` — envia a figurinha da posição 1 com seu áudio`,
    `\`${p}figpack enviar Memes\` — compartilha o pacote neste chat`,
    `\`${p}figpack remover 1 Memes\` — tira a primeira figurinha`,
    `\`${p}figpack excluir Memes\` — pede confirmação antes de apagar`,
    '',
    '*Vídeos, fotos e figurinhas por link*',
    `• TikTok: \`${p}tok <link>\` ou \`${p}figtok <link>\``,
    `• Instagram: \`${p}insta <link>\` ou \`${p}figinsta <link>\``,
    `• X: \`${p}x <link>\` ou \`${p}figx <link>\``,
    `• YouTube: \`${p}yt <link>\` ou \`${p}figyt <link>\``,
    'Use uma publicação pública. TikTok, Instagram e X também aceitam fotos. Em álbuns, toque nas fotos que quer receber ou escolha Enviar todas.',
    'Em vídeos com som, os comandos de figurinha por link perguntam se você quer a versão com ou sem áudio.',
    'No privado, é preciso ter um grupo em comum com o bot.',
    '',
    '*Geração de imagem*',
    `\`${p}gerar <prompt>\` / \`${p}imaginar <prompt>\` — gera imagem por IA`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicPrivado(p) {
  return [
    '💬 *Privado*',
    '',
    'No PV (se for membro de grupo liberado):',
    '• jogos solo, saldo, daily, rank…',
    `\`${p}grupo\` — escolhe o grupo do privado`,
    `Para mídia por link, basta ter um grupo em comum com o bot. Veja \`${p}ajuda midia\`.`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

function topicAdmin(p) {
  return [
    '🛡️ *Administração de Grupo*',
    '_Comandos exclusivos para administradores do grupo._',
    '',
    '*Gestão de Membros*',
    `\`${p}ban @user\` (ou \`${p}kick\`) — remove membro`,
    `\`${p}promover @user\` (ou \`${p}promote\`) — dá admin`,
    `\`${p}rebaixar @user\` (ou \`${p}demote\`) — remove admin`,
    `\`${p}add 551199999999\` — adiciona número ao grupo`,
    '',
    '*Controle de Mensagens e Configurações*',
    `\`${p}fechar\` (ou \`${p}close\`) — só admins enviam mensagens`,
    `\`${p}abrir\` (ou \`${p}open\`) — todos podem enviar mensagens`,
    `\`${p}trancar\` (ou \`${p}lock\`) — só admins alteram dados do grupo`,
    `\`${p}destrancar\` (ou \`${p}unlock\`) — todos alteram dados do grupo`,
    '',
    `_Voltar: \`${p}ajuda\`_`,
  ].join('\n');
}

const RENDERERS = Object.freeze({
  basico: topicBasico,
  economia: topicEconomia,
  mundo: topicMundo,
  social: (p) => topicSocial(p, false),
  emprego: topicEmprego,
  jogos: topicJogos,
  cassino: topicCassino,
  zoeira: topicZoeira,
  faccoes: topicFaccoes,
  midia: topicMidia,
  privado: topicPrivado,
  admin: topicAdmin,
});

function renderTopic(id, p, nsfwPermitted) {
  if (id === 'social') return topicSocial(p, nsfwPermitted);
  const fn = RENDERERS[id];
  return fn ? fn(p) : null;
}

/**
 * @param {string} [prefix='/']
 * @param {string} [topicToken] — opcional; vazio = índice
 * @param {boolean} [nsfwPermitted=false] — se o grupo liberou NSFW
 */
export function formatHelp(prefix = '/', topicToken = '', nsfwPermitted = false) {
  const p = pfx(prefix);
  const raw = String(topicToken || '').trim();
  if (!raw) return formatIndex(p);

  const id = resolveHelpTopic(raw);
  if (!id || !RENDERERS[id]) {
    return [
      `Não achei o tema *${raw}*.`,
      '',
      formatIndex(p),
    ].join('\n');
  }
  return renderTopic(id, p, nsfwPermitted);
}

let commandTopicIndex = null;

/**
 * Resolve um comando exibido na ajuda para o seu tema, sem manter uma segunda
 * lista de comandos para a persona. O índice é derivado dos próprios textos
 * que o usuário vê em /ajuda.
 */
export function resolveHelpTarget(token) {
  const direct = resolveHelpTopic(token);
  if (direct) return direct;
  const key = norm(String(token || '').replace(/^[/!]+/, ''));
  if (!key) return null;
  if (!commandTopicIndex) {
    commandTopicIndex = new Map();
    const canonicalTopics = new Map();
    for (const topic of HELP_TOPICS) {
      const page = renderTopic(topic.id, '/', false) || '';
      for (const match of page.matchAll(/`\/([a-z0-9_]+)/gi)) {
        const command = norm(match[1]);
        if (!command) continue;
        if (!commandTopicIndex.has(command)) commandTopicIndex.set(command, topic.id);
        const canonical = FUN_COMMAND_ALIASES[command];
        if (canonical && !canonicalTopics.has(canonical)) canonicalTopics.set(canonical, topic.id);
      }
    }
    for (const [alias, canonical] of Object.entries(FUN_COMMAND_ALIASES)) {
      const topic = canonicalTopics.get(canonical);
      if (topic && !commandTopicIndex.has(alias)) {
        commandTopicIndex.set(alias, topic);
      }
    }
  }
  return commandTopicIndex.get(key) || null;
}

/** Índice + lista de ids (testes / debug) */
export function listHelpTopicIds() {
  return HELP_TOPICS.map((t) => t.id);
}
