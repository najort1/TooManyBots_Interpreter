import { replyChallenge } from './accept.js';
import { parseAmountFromArgs, resolveUserTarget } from '../../utils/mentions.js';
import { isCanonicalUserJid } from '../../utils/identity.js';
import { nameOf, displayNameOnly } from '../../utils/userLabel.js';
import { renderLeaderboardPng } from '../../formatters/rankCardImage.js';
import { flavorWithLore } from '../../utils/flavorLore.js';
import { fmt } from '../../messages/index.js';

import { pickDealer } from '../../casino/rouletteDealer.js';
import { choiceLabel } from '../../casino/rouletteParser.js';
import { computeStats } from '../../casino/rouletteStats.js';
import { buildResultMessage, buildHelpMessage } from '../../casino/rouletteMessages.js';
import { announceAchievements, checkAndAnnounce } from '../helpers/announceAchievements.js';

function colorLabel(c) {
  if (c === 'red') return 'vermelho';
  if (c === 'black') return 'preto';
  if (c === 'green') return 'verde';
  return String(c || '?');
}

/** Data curta (pt-BR, fuso do grupo) para ressalvas de série histórica. */
function formatDay(ts) {
  const value = Number(ts) || 0;
  if (value <= 0) return '';
  try {
    return new Date(value).toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
  } catch {
    return '';
  }
}

async function fl(flavorService, scenario, vars, loreCtx = {}) {
  return flavorWithLore(flavorService, scenario, vars, loreCtx);
}

export async function handleRouletteCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
  args,
  flavorService,
  groupMemoryService,
  profileService,
}) {
  const loreCtx = {
    groupMemoryService,
    profileService,
    scopeKey,
    userJids: [userJid],
    funConfig,
    limit: Infinity,
  };

  const parsed = casinoService.parseRouletteBet(args);
  if (!parsed.amount || !parsed.choice) {
    await reply(buildHelpMessage(funConfig));
    return { handled: true };
  }

  const result = casinoService.playRoulette({
    userJid,
    scopeKey,
    amount: parsed.amount,
    choice: parsed.choice,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'cooldown') {
      await reply(fmt.cooldown('roleta', result.retryInMs || result.retryIn));
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Aposte entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'roleta' }));
    return { handled: true };
  }

  const dealer = pickDealer(scopeKey);
  const profit = result.payout - result.stake;
  let scenario = 'roulette_lose';
  if (result.win && profit >= 500) {
    scenario = 'roulette_bigwin';
  } else if (result.win) {
    scenario = 'roulette_win';
  } else if (result.laPartage) {
    scenario = 'roulette_lapartage';
  } else if (result.ball === 0) {
    scenario = 'roulette_zero';
  }

  const flavorVars = {
    pick: choiceLabel(result.choice),
    ball: result.ball,
    color: result.color,
    payout: result.payout,
    stake: result.stake,
    refund: result.laPartageRefund,
    dealerName: dealer.name,
    dealerTitle: dealer.title,
  };

  const dealerPhrase = await fl(flavorService, scenario, flavorVars, loreCtx);

  const recentHistory = casinoService.getRouletteRecent(scopeKey, 30);
  const stats = computeStats(recentHistory, scopeKey);

  const msg = buildResultMessage({
    result,
    dealer,
    dealerPhrase,
    stats,
  });

  await reply(msg);

  if (achievementService) {
    try {
      const unlocked = [];
      unlocked.push(
        ...(achievementService.check(
          userJid,
          scopeKey,
          'roulette_spin',
          {
            win: Boolean(result.win),
            ball: result.ball,
            laPartage: Boolean(result.laPartage),
            coins: result.coins,
            recheckCoins: Boolean(result.win),
          },
          funConfig
        ) || [])
      );
      if (Number(result.jackpotHit) > 0) {
        unlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'jackpot_hit',
            {
              jackpotHit: result.jackpotHit,
              coins:
                result.coins != null
                  ? Number(result.coins) + Number(result.jackpotHit)
                  : undefined,
              recheckCoins: true,
            },
            funConfig
          ) || [])
        );
      }
      if (unlocked.length) {
        await announceAchievements({
          achievementService,
          unlocked,
          userJid,
          getContactDisplayName,
          reply,
          funConfig,
        });
      }
    } catch {
      /* ignore */
    }
  }

  return { handled: true, result };
}

export async function handleSlotCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
  args,
  flavorService,
  groupMemoryService,
  profileService,
}) {
  const loreCtx = {
    groupMemoryService,
    profileService,
    scopeKey,
    userJids: [userJid],
    funConfig,
    limit: Infinity,
  };
  const amount = parseAmountFromArgs(args);
  if (!amount) {
    await reply(
      [
        '🎰 *Slot*',
        'Uso: `/slot 15`',
        `Min *${funConfig.casinoMin || 5}* · max *${funConfig.casinoMax || 100}*`,
      ].join('\n')
    );
    return { handled: true };
  }

  const result = casinoService.playSlot({
    userJid,
    scopeKey,
    amount,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'cooldown') {
      await reply(fmt.cooldown('slot', result.retryInMs || result.retryIn));
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Aposte entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'slot' }));
    return { handled: true };
  }

  const flavor = await fl(
    flavorService,
    result.win ? 'slot_win' : 'slot_lose',
    {
      reels: Array.isArray(result.reels) ? result.reels.join(' ') : '',
    },
    loreCtx
  );
  await reply(
    [
      '🎰 *Slot*',
      `${result.reels.join(' · ')}`,
      result.win
        ? `Pagou *x${result.mult}* → *+${result.payout}* coins`
        : `Nada… *−${result.stake}* coins`,
      result.usedCharm ? '✨ Alavanca dourada usada.' : null,
      result.happy > 1 ? `🍸 Happy hour x${result.happy}` : null,
      result.jackpotHit ? `💰 *JACKPOT!* +${result.jackpotHit}` : null,
      `Jackpot: *${result.pot}* · Saldo: *${result.coins}*`,
      flavor,
    ]
      .filter(Boolean)
      .join('\n')
  );
  if (achievementService) {
    try {
      const unlocked = [];
      unlocked.push(
        ...(achievementService.check(
          userJid,
          scopeKey,
          'slot_spin',
          {
            mult: result.mult,
            coins: result.coins,
            recheckCoins: Boolean(result.win),
          },
          funConfig
        ) || [])
      );
      if (Number(result.jackpotHit) > 0) {
        unlocked.push(
          ...(achievementService.check(
            userJid,
            scopeKey,
            'jackpot_hit',
            {
              jackpotHit: result.jackpotHit,
              coins:
                result.coins != null
                  ? Number(result.coins) + Number(result.jackpotHit)
                  : undefined,
              recheckCoins: true,
            },
            funConfig
          ) || [])
        );
      }
      if (unlocked.length) {
        await announceAchievements({
          achievementService,
          unlocked,
          userJid,
          getContactDisplayName,
          reply,
          funConfig,
        });
      }
    } catch {
      /* ignore */
    }
  }
  return { handled: true, result };
}

export async function handleJackpotCommand({ scopeKey, casinoService, reply }) {
  const j = casinoService.getJackpot(scopeKey);
  await reply(
    [
      '💰 *Jackpot do grupo*',
      `Pot atual: *${j.pot}* coins`,
      '_Alimenta com % de cada aposta do cassino. Sorte rara no spin._',
    ].join('\n')
  );
  return { handled: true, pot: j.pot };
}

export async function handleDiceDuelCommand({
  userJid,
  scopeKey,
  casinoService,
  funConfig,
  getContactDisplayName,
  listContacts,
  reply,
  replyActions,
  args,
  mentionedJids,
  quotedParticipant,
  sock,
  identityMap,
}) {
  const amount = parseAmountFromArgs(args);
  const contacts = typeof listContacts === 'function' ? listContacts() : [];
  const resolved = await resolveUserTarget({
    args,
    mentionedJids,
    quotedParticipant,
    excludeJid: userJid,
    identityMap,
    sock,
    groupJid: scopeKey,
    contacts,
  });
  const target = resolved.jid;
  const p = funConfig.prefix || '/';

  if (!amount || !target || !isCanonicalUserJid(target)) {
    await reply(
      [
        '🎲 *Duelo de dados*',
        `Uso: \`${p}dados @pessoa 30\``,
        'Maior d20 leva o pot. Aceite: `/aceitar`',
        `Min *${funConfig.diceDuelMin || 5}* · max *${funConfig.diceDuelMax || 150}*`,
      ].join('\n')
    );
    return { handled: true };
  }

  const result = casinoService.proposeDiceDuel({
    fromJid: userJid,
    toJid: target,
    scopeKey,
    amount,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'invalid-amount') {
      await reply(`Aposte entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ current: result.coins }));
      return { handled: true };
    }
    if (result.reason === 'target-insufficient') {
      await reply(`*${nameOf(getContactDisplayName, target)}* não tem coins suficientes.`);
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'dados' }));
    return { handled: true };
  }

  await replyChallenge({
    result, reply, replyActions, prefix: p,
    text: [
      '🎲 *Desafio de dados*',
      `*${nameOf(getContactDisplayName, userJid)}* desafiou *${nameOf(getContactDisplayName, target)}* por *${result.amount}* coins.`,
      `Por texto, \`${p}aceitar\` ou \`${p}recusar\` responde ao pedido mais recente.`,
      '_Expira em 5 minutos._',
    ].join('\n'),
  });
  return { handled: true, result };
}

export async function handleCrashCommand({
  userJid,
  scopeKey,
  casinoService,
  funConfig,
  reply,
  args,
}) {
  const amount = parseAmountFromArgs(args);
  if (!amount) {
    await reply(
      [
        '🚀 *Crash*',
        'Uso: `/crash 20` — foguete sobe. Use `/sair` pra descer.',
        `Min *${funConfig.crashMin || 5}* · max *${funConfig.crashMax || 80}*`,
      ].join('\n')
    );
    return { handled: true };
  }

  const result = casinoService.startCrash({
    userJid,
    scopeKey,
    amount,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'cooldown') {
      await reply(fmt.cooldown('crash', result.retryInMs || result.retryIn));
      return { handled: true };
    }
    if (result.reason === 'already-flying') {
      await reply('Você já está no foguete. Use `/sair`.');
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Aposte entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'crash' }));
    return { handled: true };
  }

  const sec = Math.round((result.ttlMs || 45000) / 1000);
  await reply(
    [
      '🚀 *Crash — em voo*',
      `Stake *${result.stake}* travada.`,
      `Use \`/sair\` em até *${sec}s* pra descer com o multiplicador do momento.`,
      '_Se passar do crash point, perde tudo._',
    ].join('\n')
  );
  return { handled: true, result };
}

export async function handleCashoutCommand({
  userJid,
  scopeKey,
  casinoService,
  funConfig,
  reply,
  flavorService,
  achievementService = null,
  newsService = null,
  getContactDisplayName,
  groupMemoryService,
  profileService,
}) {
  const result = casinoService.cashoutCrash({ userJid, scopeKey, funConfig });
  if (!result.ok) {
    await reply('Nenhum voo ativo. Use `/crash 20` primeiro.');
    return { handled: true };
  }

  const flavor = await fl(
    flavorService,
    result.crashed ? 'crash_lose' : 'crash_win',
    {
      mult: result.crashed ? result.crashAt : result.currentMult,
    },
    {
      groupMemoryService,
      profileService,
      scopeKey,
      userJids: [userJid],
      funConfig,
      limit: Infinity,
    }
  );
  if (result.crashed) {
    await reply(
      [
        '💥 *Crash!*',
        `Explodiu em *${result.crashAt}x* (você estava em ~${result.currentMult}x).`,
        `Perdeu *−${result.stake}* coins`,
        `Saldo: *${result.coins}*`,
        flavor,
      ]
        .filter(Boolean)
        .join('\n')
    );
    try {
      if ((result.stake || 0) >= 40) {
        newsService?.log?.(scopeKey, 'crash_loss', {
          userJid,
          payload: { amount: result.stake },
        });
      }
    } catch {
      /* ignore */
    }
    if (achievementService) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'crash_loss',
        ctx: { crashPoint: result.crashPoint ?? result.crashAt },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
  } else {
    await reply(
      [
        '🪂 *Cashout*',
        `Desceu em *${result.currentMult}x* (crash era ${result.crashAt}x).`,
        `Recebeu *+${result.payout}* coins`,
        result.happy > 1 ? `🍸 Happy hour x${result.happy}` : null,
        `Saldo: *${result.coins}*`,
        flavor,
      ]
        .filter(Boolean)
        .join('\n')
    );
    try {
      if ((result.payout || 0) > 0) {
        newsService?.log?.(scopeKey, 'casino_win', {
          userJid,
          payload: { amount: result.payout },
        });
      }
    } catch {
      /* ignore */
    }
    if (achievementService) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'crash_win',
        ctx: {
          mult: result.mult ?? result.currentMult,
          coins: result.coins,
          recheckCoins: true,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
  }
  return { handled: true, result };
}

export async function handleBlackjackCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
  args,
}) {
  const amount = parseAmountFromArgs(args);
  if (!amount) {
    await reply(
      [
        '🃏 *Blackjack*',
        'Uso: `/bj 25` → depois `/hit` ou `/stand`',
        `Min *${funConfig.blackjackMin || 5}* · max *${funConfig.blackjackMax || 80}*`,
      ].join('\n')
    );
    return { handled: true };
  }

  const result = casinoService.startBlackjack({
    userJid,
    scopeKey,
    amount,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'cooldown') {
      await reply(fmt.cooldown('blackjack', result.retryInMs || result.retryIn));
      return { handled: true };
    }
    if (result.reason === 'already-playing') {
      await reply('Mão aberta. Use `/hit` ou `/stand`.');
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Aposte entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'blackjack' }));
    return { handled: true };
  }

  if (result.done) {
    await reply(
      [
        '🃏 *Blackjack*',
        `Você: ${casinoService.formatHand(result.player)} (*${result.pTotal}*)`,
        `Dealer: ${casinoService.formatHand(result.dealer)} (*${result.dTotal}*)`,
        result.result === 'blackjack'
          ? `Blackjack! *+${result.payout}* coins`
          : result.result === 'push'
            ? 'Empate — stake devolvida.'
            : `Resultado: *${result.result}*`,
        `Saldo: *${result.coins}*`,
      ].join('\n')
    );
    if (achievementService) {
      const isNaturalBj = result.result === 'blackjack';
      const win = isNaturalBj || result.result === 'win';
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'bj_finish',
        ctx: {
          natural: isNaturalBj,
          win,
          playerTotal: Number(result.pTotal ?? result.playerTotal) || 0,
          coins: result.coins,
          recheckCoins: Boolean(win),
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    return { handled: true, result };
  }

  await reply(
    [
      '🃏 *Blackjack*',
      `Você: ${casinoService.formatHand(result.player)} (*${result.pTotal}*)`,
      `Dealer: ${casinoService.formatHand([result.dealerVisible])} ?`,
      'Comandos: `/hit` · `/stand`',
    ].join('\n')
  );
  return { handled: true, result };
}

export async function handleHitCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
}) {
  const result = casinoService.hitBlackjack({ userJid, scopeKey, funConfig });
  if (!result.ok) {
    await reply('Sem mão aberta. Use `/bj 20`.');
    return { handled: true };
  }
  if (result.done) {
    await reply(
      [
        '🃏 *Estourou*',
        `Você: ${casinoService.formatHand(result.player)} (*${result.pTotal}*)`,
        `−${result.stake} coins · saldo *${result.coins}*`,
      ].join('\n')
    );
    if (achievementService) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'bj_finish',
        ctx: {
          natural: false,
          win: false,
          playerTotal: Number(result.pTotal ?? result.playerTotal) || 0,
          coins: result.coins,
          recheckCoins: false,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    return { handled: true, result };
  }
  await reply(
    [
      '🃏 *Hit*',
      `Você: ${casinoService.formatHand(result.player)} (*${result.pTotal}*)`,
      `Dealer: ${casinoService.formatHand([result.dealerVisible])} ?`,
      '`/hit` ou `/stand`',
    ].join('\n')
  );
  return { handled: true, result };
}

export async function handleStandCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
  flavorService,
  groupMemoryService,
  profileService,
}) {
  const result = casinoService.standBlackjack({ userJid, scopeKey, funConfig });
  if (!result.ok) {
    await reply('Sem mão aberta. Use `/bj 20`.');
    return { handled: true };
  }
  const flavor = await fl(
    flavorService,
    result.result === 'win'
      ? 'bj_win'
      : result.result === 'push'
        ? 'bj_push'
        : 'bj_lose',
    {
      pTotal: result.pTotal,
      dTotal: result.dTotal,
    },
    {
      groupMemoryService,
      profileService,
      scopeKey,
      userJids: [userJid],
      funConfig,
      limit: Infinity,
    }
  );
  const msg =
    result.result === 'win'
      ? `Você ganhou *+${result.payout}* coins`
      : result.result === 'push'
        ? 'Empate — stake devolvida'
        : `Perdeu *−${result.stake}* coins`;
  await reply(
    [
      '🃏 *Stand*',
      `Você: ${casinoService.formatHand(result.player)} (*${result.pTotal}*)`,
      `Dealer: ${casinoService.formatHand(result.dealer)} (*${result.dTotal}*)`,
      msg,
      `Saldo: *${result.coins}*`,
      flavor,
    ]
      .filter(Boolean)
      .join('\n')
  );
  if (achievementService) {
    const win = result.result === 'win';
    await checkAndAnnounce({
      achievementService,
      userJid,
      scopeKey,
      event: 'bj_finish',
      ctx: {
        natural: false,
        win,
        playerTotal: Number(result.pTotal ?? result.playerTotal) || 0,
        coins: result.coins,
        recheckCoins: Boolean(win),
      },
      funConfig,
      getContactDisplayName,
      reply,
    });
  }
  return { handled: true, result };
}

export async function handleTournamentCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  funConfig,
  getContactDisplayName,
  reply,
  args,
}) {
  const sub = String(args[0] || '').trim().toLowerCase();
  if (sub === 'status' || sub === 'info') {
    const t = casinoService.tournamentStatus(scopeKey);
    if (!t) {
      await reply('Nenhum torneio aberto. Use `/torneio 20` pra entrar/criar.');
      return { handled: true };
    }
    await reply(
      [
        '🏆 *Torneio aberto*',
        `Entrada: *${t.entryFee}* · pot *${t.pot}*`,
        `Jogadores: *${t.players.length}/${funConfig.tournamentSize || 4}*`,
        t.players.map((j, i) => `${i + 1}. ${nameOf(getContactDisplayName, j)}`).join('\n'),
      ].join('\n')
    );
    return { handled: true };
  }

  const fee = parseAmountFromArgs(args);
  const result = casinoService.joinTournament({
    userJid,
    scopeKey,
    entryFee: fee || 0,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'already-in') {
      await reply('Você já está no torneio aberto. `/torneio status`');
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Entrada entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(fmt.insufficientBalance({ required: result.fee, current: result.coins }));
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'torneio' }));
    return { handled: true };
  }

  if (result.finished) {
    const t = result.tournament;
    const b = t.bracket || {};
    await reply(
      [
        '🏆 *Torneio finalizado!*',
        `Pot: *${result.pot}* → 🥇 *${nameOf(getContactDisplayName, result.winnerJid)}*`,
        b.semi1
          ? `Semi1: ${nameOf(getContactDisplayName, b.semi1.a)} ${b.semi1.aRoll} × ${b.semi1.bRoll} ${nameOf(getContactDisplayName, b.semi1.b)}`
          : null,
        b.semi2
          ? `Semi2: ${nameOf(getContactDisplayName, b.semi2.a)} ${b.semi2.aRoll} × ${b.semi2.bRoll} ${nameOf(getContactDisplayName, b.semi2.b)}`
          : null,
        b.final
          ? `Final: ${nameOf(getContactDisplayName, b.final.a)} ${b.final.aRoll} × ${b.final.bRoll} ${nameOf(getContactDisplayName, b.final.b)}`
          : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
    const champJid = result.winnerJid || result.championJid || t?.winnerJid;
    if (achievementService && champJid) {
      await checkAndAnnounce({
        achievementService,
        userJid: champJid,
        scopeKey,
        event: 'tournament_win',
        ctx: { recheckCoins: true },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    return { handled: true, result };
  }

  await reply(
    [
      '🏆 *Entrou no torneio*',
      `Taxa *${result.fee}* · pot *${result.tournament.pot}*`,
      `Faltam *${result.need}* jogador(es) pra começar (4 no total).`,
      `Saldo: *${result.coins}*`,
    ].join('\n')
  );
  return { handled: true, result };
}

function formatProfit(n) {
  const v = Math.floor(Number(n) || 0);
  if (v > 0) return `+${v}`;
  if (v < 0) return `${v}`;
  return '0';
}

function formatBingoResultMessage(result, getContactDisplayName) {
  const drawn = (result.drawn || []).join(', ');
  const fee = Math.max(0, Math.floor(Number(result.entryFee) || 0));
  const lines = [
    '🎱 *Bingo!*',
    `Sorteados (${result.drawn?.length || 0}): ${drawn}`,
    '',
  ];

  if (result.refund) {
    lines.push('Ninguém fechou linha — *entrada devolvida* a todos (lucro 0).');
  } else if (result.tier === 'full') {
    lines.push('🏆 *Cartela cheia!*');
  } else if (result.tier === 'line') {
    lines.push('✨ *Linha!*');
  }

  lines.push('', `💰 *Extrato* (entrada *${fee}* saiu ao entrar na sala)`);
  for (const w of result.winners || []) {
    lines.push(
      `🥇 *${nameOf(getContactDisplayName, w.jid)}* recebeu *${w.payout}* · lucro *${formatProfit(w.profit)}* · saldo *${w.coins ?? '?'}*${w.full ? ' (cheia)' : ''}`
    );
  }
  for (const l of result.losers || []) {
    lines.push(
      `💀 *${nameOf(getContactDisplayName, l.jid)}* perdeu a entrada · *${formatProfit(l.profit)}* · saldo *${l.coins ?? '?'}*`
    );
  }

  if (result.pot != null) {
    const cut = Math.max(0, Math.floor(Number(result.houseCut) || 0));
    lines.push(
      '',
      `Pot *${result.pot}*${cut > 0 ? ` · casa *${cut}*` : ''}${result.happy > 1 ? ` · happy ×${result.happy}` : ''}`
    );
  }

  const players = (result.players || []).slice(0, 6);
  for (const pl of players) {
    lines.push(
      '',
      `*${nameOf(getContactDisplayName, pl.jid)}* (${pl.markedCount}/9)`,
      '```',
      pl.cardText || '',
      '```'
    );
  }

  return lines.filter((l) => l != null).join('\n');
}

/**
 * Parse: /bingo 15 | /bingo solo 10 | /bingo start
 * Tokens "classico" são ignorados (modo depreciado).
 * @returns {{ kind: string, fee: number|null, askedClassic: boolean, rest: string[] }}
 */
function parseBingoArgs(args = []) {
  const tokens = (args || []).map((a) => String(a || '').trim()).filter(Boolean);
  const norm = (t) =>
    t
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

  if (!tokens.length) return { kind: 'join', fee: null, askedClassic: false, rest: [] };

  const head = norm(tokens[0]);
  if (['help', 'ajuda', '?'].includes(head)) {
    return { kind: 'help', fee: null, askedClassic: false, rest: [] };
  }
  if (['status', 'info', 'sala'].includes(head)) {
    return { kind: 'status', fee: null, askedClassic: false, rest: [] };
  }
  if (['cartela', 'card', 'minha'].includes(head)) {
    return { kind: 'cartela', fee: null, askedClassic: false, rest: [] };
  }
  if (['sair', 'leave', 'exit'].includes(head)) {
    return { kind: 'sair', fee: null, askedClassic: false, rest: [] };
  }
  if (['start', 'comecar', 'começar', 'sortear'].includes(head)) {
    return { kind: 'start', fee: null, askedClassic: false, rest: tokens.slice(1) };
  }
  if (['solo', 'sozinho'].includes(head)) {
    return {
      kind: 'solo',
      fee: parseAmountFromArgs(tokens.slice(1)),
      askedClassic: false,
      rest: tokens.slice(1),
    };
  }

  let fee = null;
  let askedClassic = false;
  for (const raw of tokens) {
    const t = norm(raw);
    if (['classico', 'classica', 'classic', 'lento', 'tempo', 'realtime', 'real'].includes(t)) {
      askedClassic = true;
      continue;
    }
    if (['rapido', 'rapida', 'fast', 'quick', 'instant'].includes(t)) {
      continue;
    }
    if (/^\d+$/.test(raw) && fee == null) {
      fee = Number(raw);
    }
  }
  return { kind: 'join', fee, askedClassic, rest: tokens };
}

async function announceBingoWinners({
  achievementService,
  result,
  scopeKey,
  funConfig,
  getContactDisplayName,
  reply,
}) {
  if (!achievementService || !result || result.refund) return;
  const winners = Array.isArray(result.winners) ? result.winners : [];
  if (!winners.length) return;
  const playersCount = Number(result.players?.length) || 0;
  for (const w of winners) {
    if (!w?.jid) continue;
    await checkAndAnnounce({
      achievementService,
      userJid: w.jid,
      scopeKey,
      event: 'bingo_win',
      ctx: {
        full: Boolean(w.full),
        playersCount,
        coins: w.coins,
        recheckCoins: true,
      },
      funConfig,
      getContactDisplayName,
      reply,
    });
  }
}

export async function handleBingoCommand({
  userJid,
  scopeKey,
  casinoService,
  achievementService = null,
  funConfig,
  getContactDisplayName,
  reply,
  args,
}) {
  const p = funConfig.prefix || '/';
  const parsed = parseBingoArgs(args);

  if (parsed.kind === 'help') {
    await reply(
      [
        '🎱 *Mini Bingo* (3×3 · sorteio em 1 mensagem)',
        `• \`${p}bingo 15\` — cria/entra na sala`,
        `• \`${p}bingo\` — entra na sala aberta`,
        `• \`${p}bingo start\` — começa (2+)`,
        `• \`${p}bingo solo 15\` — sozinho vs casa`,
        `• \`${p}bingo status\` · \`${p}bingo cartela\` · \`${p}bingo sair\``,
        `Entrada *${funConfig.bingoMin || 5}*–*${funConfig.bingoMax || 100}*`,
        '',
        '_Modo clássico (bola a bola) foi removido — gerava flood e risco de ban no WhatsApp._',
      ].join('\n')
    );
    return { handled: true };
  }

  if (parsed.kind === 'status') {
    const room = casinoService.bingoStatus(scopeKey);
    if (!room) {
      await reply(`Nenhuma sala. Use \`${p}bingo 15\`.`);
      return { handled: true };
    }
    await reply(
      [
        '🎱 *Sala de bingo*',
        `Entrada *${room.entryFee}* · pot *${room.pot}*`,
        `Jogadores *${room.players.length}/${room.size || funConfig.bingoSize || 4}*`,
        room.players
          .map((pl, i) => `${i + 1}. ${nameOf(getContactDisplayName, pl.jid)}`)
          .join('\n'),
        '',
        `Com 2+ use \`${p}bingo start\` · cheio começa sozinho.`,
      ].join('\n')
    );
    return { handled: true };
  }

  if (parsed.kind === 'cartela') {
    const mine = casinoService.bingoMyCard({ userJid, scopeKey });
    if (!mine.ok) {
      if (mine.reason === 'no-room') {
        await reply('Nenhuma sala aberta.');
        return { handled: true };
      }
      await reply('Você não está nesta sala. Entre com `/bingo 15`.');
      return { handled: true };
    }
    await reply(
      [
        '🎱 *Sua cartela*',
        '```',
        mine.cardText,
        '```',
        `Pot *${mine.room.pot}* · ${mine.room.players.length} jogador(es)`,
      ].join('\n')
    );
    return { handled: true };
  }

  if (parsed.kind === 'sair') {
    const left = casinoService.leaveBingo({ userJid, scopeKey });
    if (!left.ok) {
      if (left.reason === 'no-room') {
        await reply('Nenhuma sala aberta.');
        return { handled: true };
      }
      if (left.reason === 'game-running') {
        await reply('Bingo já começou — não dá pra sair no meio.');
        return { handled: true };
      }
      await reply('Você não está na sala.');
      return { handled: true };
    }
    await reply(
      left.closed
        ? `Saiu do bingo. Entrada *${left.fee}* devolvida. Sala fechada.\nSaldo: *${left.coins}*`
        : `Saiu do bingo. Entrada *${left.fee}* devolvida.\nSaldo: *${left.coins}*`
    );
    return { handled: true, result: left };
  }

  if (parsed.kind === 'start') {
    const result = casinoService.startBingo({ userJid, scopeKey, funConfig });
    if (!result.ok) {
      if (result.reason === 'no-room') {
        await reply(`Nenhuma sala. Crie com \`${p}bingo 15\`.`);
        return { handled: true };
      }
      if (result.reason === 'not-in') {
        await reply('Só quem entrou na sala pode começar.');
        return { handled: true };
      }
      if (result.reason === 'need-players') {
        await reply(`Precisa de *${result.need}* jogadores (agora *${result.have}*).`);
        return { handled: true };
      }
      await reply('Não deu pra começar o bingo.');
      return { handled: true };
    }

    await reply(formatBingoResultMessage(result, getContactDisplayName));
    await announceBingoWinners({
      achievementService,
      result,
      scopeKey,
      funConfig,
      getContactDisplayName,
      reply,
    });
    return { handled: true, result };
  }

  if (parsed.kind === 'solo') {
    const amount = parsed.fee;
    if (!amount) {
      await reply(`Uso: \`${p}bingo solo 15\` (min *${funConfig.bingoMin || 5}*)`);
      return { handled: true };
    }
    const result = casinoService.playBingoSolo({
      userJid,
      scopeKey,
      amount,
      funConfig,
    });
    if (!result.ok) {
      if (result.reason === 'room-open') {
        await reply(
          `Já tem sala multiplayer (pot *${result.room?.pot}*). Entre com \`${p}bingo\` ou \`${p}bingo sair\`.`
        );
        return { handled: true };
      }
      if (result.reason === 'invalid-amount') {
        await reply(`Aposta entre *${result.min}* e *${result.max}*.`);
        return { handled: true };
      }
      if (result.reason === 'insufficient-funds') {
        await reply(`Saldo insuficiente (*${result.coins}*).`);
        return { handled: true };
      }
      if (result.reason === 'cooldown') {
        await reply(`Calma — bingo solo de novo em *${result.retryIn}*.`);
        return { handled: true };
      }
      await reply('Bingo solo falhou.');
      return { handled: true };
    }

    let outcome = 'Sem linha desta vez.';
    if (result.full) outcome = '🏆 *Cartela cheia!*';
    else if (result.hasLine) outcome = '✨ *Linha!*';

    await reply(
      [
        '🎱 *Bingo solo*',
        outcome,
        `Aposta *${result.stake}* → *${result.payout}* (${result.profit >= 0 ? '+' : ''}${result.profit})`,
        `Sorteados: ${(result.drawn || []).join(', ')}`,
        '```',
        result.cardText,
        '```',
        `Saldo: *${result.coins}*`,
      ].join('\n')
    );
    if (achievementService && (result.full || result.hasLine || Number(result.payout) > 0)) {
      await checkAndAnnounce({
        achievementService,
        userJid,
        scopeKey,
        event: 'bingo_win',
        ctx: {
          full: Boolean(result.full),
          playersCount: 1,
          coins: result.coins,
          recheckCoins: true,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    return { handled: true, result };
  }

  // join / create (sempre rápido)
  const result = casinoService.joinBingo({
    userJid,
    scopeKey,
    entryFee: parsed.fee || 0,
    funConfig,
  });

  if (!result.ok) {
    if (result.reason === 'already-in') {
      await reply(`Você já está na sala. \`${p}bingo cartela\` · \`${p}bingo start\` · \`${p}bingo sair\``);
      return { handled: true };
    }
    if (result.reason === 'game-running') {
      await reply('Bingo em andamento — espere terminar.');
      return { handled: true };
    }
    if (result.reason === 'room-full') {
      await reply('Sala cheia — aguarde a próxima.');
      return { handled: true };
    }
    if (result.reason === 'invalid-amount') {
      await reply(`Entrada entre *${result.min}* e *${result.max}* coins.`);
      return { handled: true };
    }
    if (result.reason === 'insufficient-funds') {
      await reply(`Precisa de *${result.fee}* coins. Você tem *${result.coins}*.`);
      return { handled: true };
    }
    await reply('Não entrou no bingo.');
    return { handled: true };
  }

  if (result.finished) {
    await reply(formatBingoResultMessage(result, getContactDisplayName));
    await announceBingoWinners({
      achievementService,
      result,
      scopeKey,
      funConfig,
      getContactDisplayName,
      reply,
    });
    return { handled: true, result };
  }

  const feeNote =
    parsed.fee != null &&
    parsed.fee > 0 &&
    Number(parsed.fee) !== Number(result.fee)
      ? `\n_Sala já existia: taxa da sala é *${result.fee}* (seu *${parsed.fee}* não muda a entrada)._`
      : '';
  const classicNote = parsed.askedClassic
    ? '\n_Modo clássico foi desativado (muitas msgs → risco de ban). Usando sorteio em 1 mensagem._'
    : '';

  await reply(
    [
      '🎱 *Entrou no bingo*',
      `Entrada *−${result.fee}* cobrada agora · pot *${result.room.pot}*`,
      `Jogadores *${result.room.players.length}/${result.room.size || funConfig.bingoSize || 4}* — faltam *${result.need}* pro auto-start`,
      `Com *${result.minStart}+* alguém pode \`${p}bingo start\``,
      '_No start: sorteio de uma vez (sem bola a bola)._',
      feeNote,
      classicNote,
      '',
      '*Sua cartela*',
      '```',
      result.myCardText,
      '```',
      `Saldo agora: *${result.coins}* _(já com a entrada descontada)_`,
    ]
      .filter(Boolean)
      .join('\n')
  );
  return { handled: true, result };
}

export async function handleRankCasinoCommand({
  userJid,
  scopeKey,
  casinoService,
  getContactDisplayName,
  reply,
  replyImage,
  effectiveRates,
  funConfig,
}) {
  const limit = effectiveRates?.rankLimit || funConfig.rankLimit || 10;
  const board = casinoService.rankCasino(scopeKey, limit);
  const mine = casinoService.getUserCasinoStats(userJid, scopeKey);

  if (!board.length) {
    await reply('Ainda sem histórico de cassino neste grupo. Jogue `/roleta` ou `/slot`.');
    return { handled: true };
  }

  // ECON-AR-04: empates antigos de blackjack não gravaram `won`, então o lucro
  // anterior ao corte (`accountingSince`) é parcialmente indeterminado. A
  // estatística histórica NÃO é alterada: só sinalizamos no texto, no card e na
  // legenda. Sem série parcial, a saída fica exatamente como era.
  const accountingSince =
    Number(mine?.accountingSince) ||
    Number(board.find((row) => Number(row?.accountingSince) > 0)?.accountingSince) ||
    0;
  const sinceLabel = formatDay(accountingSince);
  const partialRows = board.filter((row) => row?.historicalPartial);
  const partialMine = Boolean(mine?.historicalPartial);
  const hasPartial = partialRows.length > 0 || partialMine;
  const partialShort = `histórico parcial${sinceLabel ? ` até ${sinceLabel}` : ''}: lucro anterior é indeterminado (empates antigos de blackjack sem \`won\`)`;
  const partialLong = `⚠ *Histórico parcial*${sinceLabel ? ` até ${sinceLabel}` : ''}: o lucro anterior a esse corte é *parcialmente indeterminado* — empates antigos de blackjack não registraram \`won\`. A estatística histórica não foi alterada.`;
  const mark = ' †';

  const lines = ['🃏 *Rank Cassino* (lucro/prejuízo)', ''];
  for (const row of board) {
    const sign = row.profit >= 0 ? '+' : '';
    lines.push(
      `${row.rank}. *${nameOf(getContactDisplayName, row.userJid)}*${row.historicalPartial ? mark : ''} — ${sign}${row.profit} (${row.games} jogos)`
    );
  }
  lines.push(
    '',
    `Você: *${mine.profit >= 0 ? '+' : ''}${mine.profit}* · apostado ${mine.wagered} · ${mine.games} jogos${partialMine ? mark : ''}`
  );
  if (hasPartial) {
    lines.push('', partialLong);
  }

  if (funConfig.rankCardImage !== false && typeof replyImage === 'function') {
    try {
      // O glifo `†` é renderizado pelo card a partir de `historicalPartial`
      // (desenhado ao lado do nome já truncado, nunca engolido pelo corte).
      const enriched = board.map((row) => ({
        ...row,
        displayName: displayNameOnly(getContactDisplayName, row.userJid),
      }));
      const png = renderLeaderboardPng({
        title: 'RANK CASSINO',
        theme: 'casino',
        entries: enriched,
        footer: `VOCE: LUCRO ${mine.profit >= 0 ? '+' : ''}${mine.profit}  ·  APOSTADO ${mine.wagered}  ·  ${mine.games} JOGOS`,
        footerNote: hasPartial
          ? `HISTÓRICO PARCIAL${sinceLabel ? ` ATÉ ${sinceLabel}` : ''}: lucro anterior é indeterminado (empates antigos de blackjack sem won)`
          : '',
      });
      await replyImage(
        png,
        `🃏 Rank cassino · lucro ${mine.profit >= 0 ? '+' : ''}${mine.profit}${hasPartial ? ` · ${partialShort}` : ''}`
      );
      return { handled: true, image: true, board };
    } catch {
      // fallback texto
    }
  }

  await reply(lines.join('\n'));
  return { handled: true, board };
}
