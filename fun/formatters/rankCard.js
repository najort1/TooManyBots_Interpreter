import { progressInLevel } from '../services/levelCurve.js';
import { DAY_MS } from '../constants.js';
import { nameOf, displayNameOnly, jidLocalPart } from '../utils/userLabel.js';

function shortJid(jid) {
  const local = jidLocalPart(jid);
  if (!local) return '…';
  if (local.length <= 8) return local;
  return `${local.slice(0, 4)}…${local.slice(-4)}`;
}

/**
 * Label no chat: @menção se mentionUsers (ALS / config).
 * Se name já veio formatado (@num), reutiliza.
 */
function displayName(name, userJid) {
  const n = String(name || '').trim();
  if (n.startsWith('@') && /^\@\d{8,20}$/.test(n)) return n;
  if (userJid) return nameOf(() => n, userJid);
  if (n) return n;
  return shortJid(userJid);
}

function formatMsRemaining(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function progressBar(ratio, width = 10) {
  const r = Math.min(1, Math.max(0, Number(ratio) || 0));
  const filled = Math.round(r * width);
  return `${'█'.repeat(filled)}${'░'.repeat(Math.max(0, width - filled))}`;
}

function formatRelative(ts) {
  const t = Number(ts) || 0;
  if (t <= 0) return 'nunca';
  const diff = Date.now() - t;
  if (diff < 0) return 'em breve';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return 'agora';
  const min = Math.floor(sec / 60);
  if (min < 60) return `há ${min}m`;
  const h = Math.floor(min / 60);
  if (h < 48) return `há ${h}h`;
  const d = Math.floor(h / 24);
  if (d < 60) return `há ${d}d`;
  return `há ${Math.floor(d / 30)} mês(es)`;
}

function rankLabel(rank, total) {
  if (rank == null || rank <= 0) return '—';
  const of = total > 0 ? `/${total}` : '';
  return `#${rank}${of}`;
}

function prettyBirthday(birthdayMd) {
  const md = String(birthdayMd || '').trim();
  const m = md.match(/^(\d{2})-(\d{2})$/);
  return m ? `${m[2]}/${m[1]}` : md;
}

/**
 * Linhas de identidade (sem truncar extras — a foto costuma cortar).
 * @param {object|null} customProfile
 * @param {{ emptyHint?: boolean }} [opts]
 */
export function buildIdentityLines(customProfile, { emptyHint = false } = {}) {
  const lines = [];
  const nick = String(customProfile?.nickname || '').trim();
  const bio = String(customProfile?.bio || '').trim();
  const title = String(customProfile?.title || '').trim();
  const bday = prettyBirthday(customProfile?.birthdayMd);
  const extras = String(customProfile?.extras || customProfile?.rawNote || '').trim();

  if (nick) lines.push(`• Apelido: *${nick}*`);
  if (bio) lines.push(`• Conhecido por: ${bio}`);
  if (bday) lines.push(`• Aniversário: *${bday}*`);
  if (title) lines.push(`• Título: _${title}_`);
  if (extras) lines.push(`• Extras: ${extras}`);

  if (!lines.length && emptyHint) {
    lines.push('• Ainda vazio · `/perfil set me chamam de …, niver DD/MM`');
  }
  return lines;
}

/**
 * Bloco de texto só com identidade — enviado junto da foto do /perfil.
 */
export function formatProfileIdentityMessage({
  customProfile = null,
  isSelf = true,
  displayName: name = '',
  userJid = '',
  partnerName = '',
  factionLabel = '',
  favoriteCard = null,
} = {}) {
  const who = displayName(name, userJid);
  const header = isSelf ? '👤 *Sua identidade*' : `👤 *Identidade de* ${who}`;
  const identity = buildIdentityLines(customProfile, { emptyHint: isSelf });
  const lines = [header, ...identity];

  if (partnerName) lines.push(`• Casado(a) com: *${partnerName}*`);
  if (factionLabel) lines.push(`• Panelinha: *${factionLabel}*`);
  if (favoriteCard) {
    const t = Math.min(5, Math.max(1, Math.floor(Number(favoriteCard.tier) || 1)));
    lines.push(
      `• ⭐ Favorita: *${favoriteCard.displayName || favoriteCard.cardName || 'Carta'}* T${t}`
    );
  }

  if (
    identity.length === 1 &&
    identity[0].includes('Ainda vazio') &&
    !partnerName &&
    !factionLabel &&
    !favoriteCard
  ) {
    return lines.join('\n');
  }
  if (!identity.length && !partnerName && !factionLabel && !favoriteCard) {
    return isSelf
      ? `${header}\n• Ainda vazio · \`/perfil set me chamam de …, niver DD/MM\``
      : `${header}\n• Sem dados de identidade.`;
  }
  return lines.join('\n');
}

/**
 * Perfil rico (próprio ou de outro).
 * @param {object} opts
 * @param {boolean} [opts.isSelf]
 * @param {string} [opts.viewerName] — quem pediu (quando vendo outro)
 * @param {object|null} [opts.casino] — { profit, wagered, won, lost, games }
 * @param {string} [opts.factionLabel]
 * @param {number|null} [opts.coinsRank]
 * @param {number|null} [opts.messagesRank]
 * @param {number} [opts.coinsTotal]
 * @param {number} [opts.messagesTotal]
 */
/**
 * Linha legível de Wanted (0–5) + Heat + imunidade.
 * @param {{ wantedLevel?: number, wantedPoints?: number, heat?: number, suspicion?: number, immune?: boolean, immunityUsesLeft?: number, immunityExpiresAt?: number }} police
 */
export function formatPoliceProfileLines(police = null, { now = Date.now() } = {}) {
  if (!police) return [];
  const wantedLevel = Math.min(5, Math.max(0, Math.floor(Number(police.wantedLevel) || 0)));
  const heat = Math.max(0, Math.floor(Number(police.heat) || 0));
  const points = Math.max(0, Math.floor(Number(police.wantedPoints) || 0));
  const suspicion = Number(police.suspicion);
  const immune = Boolean(police.immune);
  const usesLeft = Math.max(0, Math.floor(Number(police.immunityUsesLeft) || 0));
  const expiresAt = Number(police.immunityExpiresAt) || 0;

  const stars =
    wantedLevel > 0 ? '⭐'.repeat(wantedLevel) : 'limpo';
  const lines = [
    `• Wanted: *${stars}*${wantedLevel > 0 ? ` (nv ${wantedLevel}` : ''}${
      wantedLevel > 0 && points > 0 ? ` · ${points} pts)` : wantedLevel > 0 ? ')' : ''
    }`,
    `• Heat: *${heat}*${
      Number.isFinite(suspicion) && suspicion > 0
        ? ` · suspeita ~*${Math.round(suspicion * 100)}%*`
        : ''
    }`,
  ];
  if (immune) {
    const left =
      expiresAt > now ? formatMsRemaining(expiresAt - now) : null;
    lines.push(
      `• 🕶️ Imunidade ativa${usesLeft > 0 ? ` · *${usesLeft}* usos` : ''}${
        left ? ` · ~${left}` : ''
      }`
    );
  }
  return lines;
}

export function formatXpProfile({
  displayName: name,
  userJid,
  stats,
  rank,
  total,
  partnerName,
  activeBuffs = [],
  isSelf = true,
  viewerName = '',
  casino = null,
  factionLabel = '',
  coinsRank = null,
  coinsTotal = 0,
  messagesRank = null,
  messagesTotal = 0,
  employment = null,
  customProfile = null,
  favoriteCard = null,
  /** @type {{ wantedLevel?: number, wantedPoints?: number, heat?: number, suspicion?: number, immune?: boolean, immunityUsesLeft?: number, immunityExpiresAt?: number }|null} */
  police = null,
  /** @type {{ unlockedCount?: number, totalCatalog?: number, totalCount?: number, totalPoints?: number, points?: number, pioneerCount?: number }|null} */
  achievementSummary = null,
}) {
  const xp = Number(stats?.xp) || 0;
  const progress = progressInLevel(xp);
  const level = Number(stats?.level) || progress.level;
  const streak = Number(stats?.dailyStreak) || 0;
  const coins = Number(stats?.coins) || 0;
  const title = String(customProfile?.title || stats?.title || '').trim();
  const messages = Number(stats?.messageCount) || 0;
  const xpAwards = Number(stats?.xpAwardedCount) || 0;
  const who = title
    ? `${displayName(name, userJid)} · _${title}_`
    : displayName(name, userJid);

  const ratio =
    progress.xpForNext > 0 ? progress.xpIntoLevel / progress.xpForNext : 0;
  const bar = progressBar(ratio);

  const header = isSelf
    ? `📊 *Seu perfil* — ${who}`
    : `📊 *Perfil de* ${who}`;

  const lines = [
    header,
    !isSelf && viewerName
      ? `_pedido por ${viewerName}_`
      : null,
    '',
    '*Nível*',
    `• Lv *${level}* · *${xp}* XP`,
    `• ${bar} *${progress.xpIntoLevel}/${progress.xpForNext}*`,
    `• Rank XP *${rankLabel(rank, total)}*`,
    '',
    '*Economia*',
    `• Coins: *${coins}* · rank *${rankLabel(coinsRank, coinsTotal || total)}*`,
    streak > 0
      ? `• Daily streak: *${streak}* · último ${formatRelative(stats?.lastDailyAt)}`
      : `• Daily: ainda sem streak (use \`/daily\`)`,
    employment?.job
      ? `• 💼 ${employment.job.emoji} *${employment.job.name}* · ~*${employment.salary}*c/dia (${employment.workers} no cargo)`
      : isSelf
        ? `• 💼 Sem emprego · \`/emprego\``
        : null,
    '',
    '*Atividade*',
    `• Mensagens: *${messages}* · rank *${rankLabel(messagesRank, messagesTotal || total)}*`,
    `• XP creditado: *${xpAwards}*×`,
    stats?.createdAt
      ? `• No grupo desde: ${formatRelative(stats.createdAt)}`
      : null,
    stats?.lastXpAt
      ? `• Último XP: ${formatRelative(stats.lastXpAt)}`
      : null,
    achievementSummary && typeof achievementSummary === 'object'
      ? (() => {
          const unlocked = Math.max(
            0,
            Math.floor(Number(achievementSummary.unlockedCount) || 0)
          );
          const totalCat = Math.max(
            1,
            Math.floor(
              Number(achievementSummary.totalCatalog ?? achievementSummary.totalCount) || 75
            )
          );
          const pts = Math.max(
            0,
            Math.floor(
              Number(achievementSummary.totalPoints ?? achievementSummary.points) || 0
            )
          );
          const pioneers = Math.max(
            0,
            Math.floor(Number(achievementSummary.pioneerCount) || 0)
          );
          return `🏆 Conquistas: *${unlocked}/${totalCat}* (*${pts} pts* · 👑 *${pioneers}*)`;
        })()
      : null,
  ].filter((l) => l != null);

  if (casino && (casino.games > 0 || casino.wagered > 0)) {
    const profit = Number(casino.profit) || 0;
    const sign = profit > 0 ? '+' : '';
    lines.push(
      '',
      '*Cassino*',
      `• Lucro *${sign}${profit}* · jogos *${Number(casino.games) || 0}*`,
      `• Apostado *${Number(casino.wagered) || 0}* · ganho *${Number(casino.won) || 0}*`
    );
  }

  // Wanted / Heat — sempre no próprio perfil; em outros só se houver ficha
  const policeLines = formatPoliceProfileLines(police);
  const showPolice =
    policeLines.length > 0 &&
    (isSelf ||
      (Number(police?.wantedLevel) || 0) > 0 ||
      (Number(police?.heat) || 0) > 0 ||
      Boolean(police?.immune));
  if (showPolice) {
    lines.push('', '*Polícia / ficha*', ...policeLines);
  }

  const identity = buildIdentityLines(customProfile, { emptyHint: isSelf });
  if (identity.length) {
    lines.push('', '*Identidade*', ...identity);
  }

  const social = [];
  if (partnerName) social.push(`• Casado(a) com: *${partnerName}*`);
  if (factionLabel) social.push(`• Panelinha: *${factionLabel}*`);
  if (favoriteCard) {
    const t = Math.min(5, Math.max(1, Math.floor(Number(favoriteCard.tier) || 1)));
    social.push(
      `• ⭐ Favorita: *${favoriteCard.displayName || favoriteCard.cardName || 'Carta'}* T${t}`
    );
  }
  if (social.length) {
    lines.push('', '*Social*', ...social);
  }

  if (activeBuffs?.length) {
    const labelEffect = (key) => {
      if (key === 'xp_morto') return '☠️ morto (sem XP)';
      if (key === 'xp_boost') return '⚡ boost XP';
      if (key === 'weapons_license') return '🔑 chave armas';
      if (key === 'daily_double') return '🎁 daily 2x';
      if (key === 'daily_bonus') return '🎁 Bônus Daily';
      if (key === 'flip_lucky') return '🔮 amuleto flip';
      if (key === 'bet_shield') return '🛡️ escudo aposta';
      if (key === 'police_immunity') return '🕶️ imunidade policial';
      if (key === 'title') return '🏷️ título';
      return key;
    };
    const bits = activeBuffs.map((e) => {
      const lab = labelEffect(e.effectKey);
      if (e.expiresAt > 0 && e.charges > 0 && e.payload?.useCharges) {
        const left = formatMsRemaining(e.expiresAt - Date.now());
        return `${lab} (${left} · ${e.charges} usos)`;
      }
      if (e.expiresAt > 0) {
        const left = formatMsRemaining(e.expiresAt - Date.now());
        return `${lab} (${left})`;
      }
      if (e.charges > 0) return `${lab}×${e.charges}`;
      return lab;
    });
    lines.push('', '*Buffs / status*', `• ${bits.join(', ')}`);
  }

  if (isSelf) {
    lines.push('', `_Ver outro: \`/perfil @pessoa\` ou responda a msg_`);
  }

  return lines.join('\n');
}

export function formatLeaderboard({ entries, yourRank, yourTotal, limit = 10 }) {
  const lines = [`🏆 *Ranking do grupo* (top ${limit})`, ''];

  if (!entries || entries.length === 0) {
    lines.push('Ainda não há ninguém no ranking.');
    lines.push('Mande mensagens no grupo para ganhar XP!');
    return lines.join('\n');
  }

  for (const entry of entries) {
    const medal =
      entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `${entry.rank}.`;
    // chat: menção; displayName pré-preenchido só como fallback de nome
    const label = nameOf((j) => entry.displayName || displayNameOnly(null, j), entry.userJid);
    const title = String(entry.title || '').trim();
    const labelWithTitle = title ? `${label} · ${title}` : label;
    lines.push(
      `${medal} *${labelWithTitle}* — Lv ${entry.level} · ${entry.xp} XP`
    );
  }

  if (yourRank != null) {
    lines.push('');
    lines.push(`Sua posição: *#${yourRank}*${yourTotal ? `/${yourTotal}` : ''}`);
  }

  return lines.join('\n');
}

/**
 * Ranking semanal do QMP (Quem é Mais Provável?).
 */
export function formatQmpWeeklyLeaderboard({
  entries,
  yourRank,
  yourTotal,
  yourVotes,
  weekKey = '',
  limit = 10,
}) {
  const lines = [
    '👑 *Mais Provável da semana*',
    weekKey ? `Semana \`${weekKey}\` · top ${limit}` : `Top ${limit}`,
    '',
  ];

  if (!entries || entries.length === 0) {
    lines.push('Ainda sem votos esta semana.');
    lines.push('Use `/qmp` e marque alguém no grupo!');
    return lines.join('\n');
  }

  for (const entry of entries) {
    const medal =
      entry.rank === 1 ? '🥇' : entry.rank === 2 ? '🥈' : entry.rank === 3 ? '🥉' : `${entry.rank}.`;
    const label = nameOf((j) => entry.displayName || displayNameOnly(null, j), entry.userJid);
    const votes = Number(entry.votes ?? entry.messageCount ?? entry.xp) || 0;
    lines.push(`${medal} *${label}* — ${votes} voto(s)`);
  }

  if (entries[0]) {
    const crown = nameOf(
      (j) => entries[0].displayName || displayNameOnly(null, j),
      entries[0].userJid
    );
    lines.push('');
    lines.push(`🏆 Em destaque: *${crown}*`);
  }

  if (yourRank != null) {
    lines.push('');
    lines.push(
      `Sua posição: *#${yourRank}*${yourTotal ? `/${yourTotal}` : ''}` +
        (yourVotes != null ? ` · ${yourVotes} voto(s)` : '')
    );
  }

  lines.push('', '_Reseta toda segunda-feira_');
  return lines.join('\n');
}

export function formatDailyResult(result, xpEnabled = true) {
  if (!result?.claimed) {
    if (result?.reason === 'already-claimed') {
      const remaining = Math.max(0, (Number(result.nextClaimAt) || 0) - Date.now());
      return [
        '🎁 *Daily*',
        `Você já resgatou hoje.`,
        `Próximo em *${formatMsRemaining(remaining || DAY_MS)}*.`,
        result.dailyStreak > 0 ? `Streak atual: *${result.dailyStreak}*` : null,
      ]
        .filter(Boolean)
        .join('\n');
    }
    return 'Não foi possível resgatar o daily. Tente de novo.';
  }

  const lines = [
    '🎁 *Daily resgatado!*',
    xpEnabled ? `+*${result.xpGained}* XP${result.coinsGained ? ` · +*${result.coinsGained}* coins` : ''}`
      : `+*${result.coinsGained}* coins`,
    `Streak: *${result.dailyStreak}*`,
    xpEnabled && `Total: Lv *${result.level}* · *${result.xp}* XP`,
  ];
  if (xpEnabled && result.leveledUp) {
    lines.push(`⬆ Level up! *${result.previousLevel}* → *${result.level}*`);
  }
  return lines.filter(Boolean).join('\n');
}

export function formatLevelUp({ displayName: name, userJid, previousLevel, level, xp }) {
  const who = nameOf((j) => name || displayNameOnly(null, j), userJid);
  return [
    `⬆ *Level up!*`,
    `${who}: *${previousLevel}* → *${level}*`,
    `XP total: *${xp}*`,
  ].join('\n');
}

/** @deprecated use formatHelp de helpGuide.js — reexport p/ imports legados */
export { formatHelp } from './helpGuide.js';
