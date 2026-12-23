// Apenas a pergunta do membro seleciona atalhos. O modelo não define comandos.
export function personaButtons(question, prefix = '/') {
  const input = String(question || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const buttons = [];
  const add = (title, command) => buttons.push({ title, command: (prefix || '/') + command });
  const ranking = /\b(rank|ranking|placar|classificacao|top)\b/.test(input);
  if (/\b(mais ric[oa]s?|rankcoins|topcoins|mais moedas)\b/.test(input)) add('Mais ricos', 'rankcoins');
  if (/\b(mais fala|fala mais|mais mensagens|rankmessages|topchat)\b/.test(input)) add('Mais mensagens', 'rankmessages');
  if (/\b(meu perfil|meu nivel|meu xp|minhas estatisticas)\b/.test(input)) add('Meu perfil', 'perfil');
  if (/\b(ajuda|menu|comandos|help)\b/.test(input)) add('Ajuda', 'ajuda');
  if (ranking) {
    if (!buttons.length) {
      add('Ranking XP', 'rank');
      add('Mais ricos', 'rankcoins');
      add('Mais mensagens', 'rankmessages');
    } else add('Ranking XP', 'rank');
  }
  return buttons.slice(0, 3);
}
