import { checkCommandAccess, COMMAND_DISABLED_MESSAGE } from '../catalog.js';
import { ACTION_TYPE, FUN_COMMANDS } from '../../constants.js';
import { nameOf } from '../../utils/userLabel.js';
import { flavorWithLore } from '../../utils/flavorLore.js';
import { fmt } from '../../messages/index.js';
import { tierLabel } from '../../shop/cards.js';
import { announceAchievements, checkAndAnnounce } from '../helpers/announceAchievements.js';

async function flavorItalic(flavorService, scenario, vars) {
  if (!flavorService?.italicLine) return null;
  try {
    return await flavorService.italicLine(scenario, vars);
  } catch {
    return null;
  }
}

const challengeCommands = new Map([
  [ACTION_TYPE.BET_COINFLIP, FUN_COMMANDS.BET],
  [ACTION_TYPE.BET_DICE, FUN_COMMANDS.DICE_DUEL],
]);

export function replyChallenge({ result, reply, replyActions, prefix, text }) {
  const action = result.action;
  if (!replyActions || !action?.id || !challengeCommands.has(action.actionType)) return reply(text);
  const challengeId = `${action.actionType}:${action.id}`;
  const actorJid = action.toJid;
  return replyActions({
    text,
    mentions: [actorJid],
    buttons: [
      { title: 'Aceitar', command: `${prefix}aceitar`, actorJid, challengeId },
      { title: 'Recusar', command: `${prefix}recusar`, actorJid, challengeId },
    ],
    ttlMs: result.expiresInMs,
  });
}

function findPending(gameService, userJid, scopeKey, challengeId) {
  if (challengeId == null) return gameService.peekIncoming(userJid, scopeKey);
  const [actionType, actionId, extra] = String(challengeId).split(':');
  if (!challengeCommands.has(actionType) || !actionId || extra !== undefined) return null;
  return gameService.peekIncoming(userJid, scopeKey, Date.now(), { actionType, actionId });
}

export async function handleAcceptCommand({
  userJid,
  scopeKey,
  challengeId,
  relationshipService,
  gameService,
  casinoService,
  cardService = null,
  getContactDisplayName,
  reply,
  socialHooks,
  funConfig,
  effectiveRates,
  flavorService,
  groupMemoryService,
  profileService,
  achievementService = null,
  newsService = null,
}) {
  const pending = findPending(gameService, userJid, scopeKey, challengeId);
  if (!pending) {
    await reply(challengeId ? 'Esse desafio expirou ou já foi resolvido.' : 'Não há pedido ou aposta esperando você.');
    return { handled: true };
  }

  const command = challengeCommands.get(pending.actionType);
  const disabledCommands = effectiveRates?.disabledCommands || funConfig?.disabledCommands;
  if (command && checkCommandAccess({ command, disabledCommands }).disabled) {
    await reply(COMMAND_DISABLED_MESSAGE);
    return { handled: true };
  }

  if (pending.actionType === ACTION_TYPE.MARRY) {
    const result = relationshipService.acceptMarry({ userJid, scopeKey });
    if (!result.ok) {
      if (result.reason === 'already-married' || result.reason === 'partner-married') {
        await reply('Não foi possível casar — alguém já está casado(a).');
        return { handled: true };
      }
      await reply(fmt.genericError({ command: 'aceitar' }));
      return { handled: true };
    }
    if (typeof socialHooks?.onSocialPair === 'function') {
      socialHooks.onSocialPair({
        scopeKey,
        fromJid: result.fromJid,
        toJid: result.toJid,
        kind: 'marry',
        funConfig,
      });
    }
    const a = nameOf(getContactDisplayName, result.fromJid);
    const b = nameOf(getContactDisplayName, result.toJid);
    const fl = await flavorWithLore(
      flavorService,
      'marry_accept',
      { a, b },
      {
        groupMemoryService,
        profileService,
        scopeKey,
        userJids: [result.fromJid, result.toJid],
        funConfig,
        limit: Infinity,
      }
    );
    await reply(
      [`💍 *Casamento confirmado!*`, `*${a}* ❤️ *${b}*`, fl].filter(Boolean).join('\n')
    );
    if (achievementService) {
      for (const jid of [result.fromJid, result.toJid]) {
        if (!jid) continue;
        await checkAndAnnounce({
          achievementService,
          userJid: jid,
          scopeKey,
          event: 'marry',
          ctx: {},
          funConfig,
          getContactDisplayName,
          reply,
        });
      }
    }
    try {
      newsService?.log?.(scopeKey, 'marry', {
        userJid: result.fromJid,
        payload: { a, b },
      });
    } catch {
      /* ignore */
    }
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.BET_COINFLIP) {
    const result = gameService.acceptBet({ userJid, scopeKey, actionId: pending.id });
    if (!result.ok) {
      if (result.reason === 'a-insufficient') {
        await reply('Quem desafiou não tem coins suficientes agora.');
        return { handled: true };
      }
      if (result.reason === 'b-insufficient') {
        await reply(`Você não tem coins suficientes (precisa de *${pending.payload?.amount || '?'}*).`);
        return { handled: true };
      }
      await reply('Aposta expirada ou inválida.');
      return { handled: true };
    }

    let missionLine = null;
    let missionRes = null;
    if (typeof socialHooks?.onSocialPair === 'function') {
      const hook = socialHooks.onSocialPair({
        scopeKey,
        fromJid: result.fromJid,
        toJid: result.toJid,
        kind: 'bet',
        funConfig,
      });
      missionRes = hook?.mission || null;
      if (hook?.mission?.completed) {
        missionLine = '🏁 Squad completou a missão mista! Recompensas enviadas.';
      } else if (hook?.eventBonus) {
        missionLine = `⚡ Evento: +${hook.eventBonus.bonusCoins} coins cross-panelinha`;
      }
    }

    const challengerPick = pending.payload?.choice || '?';
    const oppPick = challengerPick === 'cara' ? 'coroa' : 'cara';
    const winnerName = nameOf(getContactDisplayName, result.winnerJid);
    const loserName = nameOf(getContactDisplayName, result.loserJid);
    const fl = await flavorItalic(flavorService, 'bet_result', {
      winner: winnerName,
      loser: loserName,
      side: result.side,
    });
    await reply(
      [
        '🪙 *Cara ou coroa — resultado*',
        `*${nameOf(getContactDisplayName, result.fromJid)}* era *${challengerPick}* · *${nameOf(getContactDisplayName, result.toJid)}* era *${oppPick}*`,
        `Saiu: *${result.side}*`,
        `🏆 Vencedor: *${winnerName}* (pot *${result.pot}*)`,
        `💀 Perdeu: *${loserName}*`,
        result.shieldRefund
          ? `🛡️ Escudo devolveu *${result.shieldRefund}* coins ao perdedor`
          : null,
        `Saldo vencedor: *${result.winnerCoins}*`,
        missionLine,
        fl,
      ]
        .filter(Boolean)
        .join('\n')
    );
    if (achievementService && result.winnerJid) {
      await checkAndAnnounce({
        achievementService,
        userJid: result.winnerJid,
        scopeKey,
        event: 'pvp_bet_win',
        ctx: {
          winnerJid: result.winnerJid,
          loserJid: result.loserJid,
          coins: result.winnerCoins,
          recheckCoins: true,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    if (achievementService && missionRes?.completed && missionRes.unlockedAchievements?.length) {
      for (const entry of missionRes.unlockedAchievements) {
        if (!entry?.userJid || !entry?.unlocked?.length) continue;
        await announceAchievements({
          achievementService,
          unlocked: entry.unlocked,
          userJid: entry.userJid,
          getContactDisplayName,
          reply,
          funConfig,
        });
      }
    }
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.BET_DICE) {
    if (!casinoService) {
      await reply('Duelo de dados indisponível.');
      return { handled: true };
    }
    const result = casinoService.acceptDiceDuel({ userJid, scopeKey, actionId: pending.id });
    if (!result.ok) {
      if (result.reason === 'a-insufficient') {
        await reply('Quem desafiou não tem coins suficientes agora.');
        return { handled: true };
      }
      if (result.reason === 'b-insufficient') {
        await reply(`Você não tem coins suficientes (precisa de *${pending.payload?.amount || '?'}*).`);
        return { handled: true };
      }
      await reply('Desafio expirado ou inválido.');
      return { handled: true };
    }
    if (result.tie) {
      await reply(
        [
          '🎲 *Dados — empate*',
          `*${nameOf(getContactDisplayName, result.fromJid)}* tirou *${result.aRoll}* · *${nameOf(getContactDisplayName, result.toJid)}* tirou *${result.bRoll}*`,
          'Stake devolvida aos dois.',
        ].join('\n')
      );
      return { handled: true, result };
    }
    await reply(
      [
        '🎲 *Dados — resultado*',
        `*${nameOf(getContactDisplayName, result.fromJid)}* tirou *${result.aRoll}*`,
        `*${nameOf(getContactDisplayName, result.toJid)}* tirou *${result.bRoll}*`,
        `🏆 *${nameOf(getContactDisplayName, result.winnerJid)}* leva pot *${result.pot}*`,
        `Saldo vencedor: *${result.winnerCoins}*`,
      ].join('\n')
    );
    if (achievementService && result.winnerJid) {
      await checkAndAnnounce({
        achievementService,
        userJid: result.winnerJid,
        scopeKey,
        event: 'dice_duel_win',
        ctx: {
          winnerJid: result.winnerJid,
          loserJid: result.loserJid,
          coins: result.winnerCoins,
          recheckCoins: true,
        },
        funConfig,
        getContactDisplayName,
        reply,
      });
    }
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.CARD_TRADE) {
    const p = funConfig?.prefix || '/';
    const offerName = pending.payload?.offerCardName || 'carta';
    const offerTier = pending.payload?.offerTier;
    await reply(
      [
        '🔄 *Troca de cartas*',
        `*${nameOf(getContactDisplayName, pending.fromJid)}* oferece *${offerName}*${offerTier ? ` ${tierLabel(offerTier)}` : ''}.`,
        `Pra aceitar, envie uma carta sua:`,
        `\`${p}cartas trocar <seu id>\``,
        `_Ids em \`${p}cartas\`_`,
      ].join('\n')
    );
    return { handled: true };
  }

  await reply('Não entendi o pedido pendente. Tente de novo.');
  return { handled: true };
}

export async function handleDeclineCommand({
  userJid,
  scopeKey,
  challengeId,
  relationshipService,
  gameService,
  casinoService,
  cardService = null,
  getContactDisplayName,
  reply,
}) {
  const pending = findPending(gameService, userJid, scopeKey, challengeId);
  if (!pending) {
    await reply(challengeId ? 'Esse desafio expirou ou já foi resolvido.' : 'Não há pedido ou aposta esperando você.');
    return { handled: true };
  }

  if (pending.actionType === ACTION_TYPE.MARRY) {
    const result = relationshipService.declineMarry({ userJid, scopeKey });
    if (!result.ok) {
      await reply('Pedido expirado ou inválido.');
      return { handled: true };
    }
    await reply(
      `💔 *${nameOf(getContactDisplayName, result.toJid)}* recusou o pedido de *${nameOf(getContactDisplayName, result.fromJid)}*.`
    );
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.BET_COINFLIP) {
    const result = gameService.declineBet({ userJid, scopeKey, actionId: pending.id });
    if (!result.ok) {
      await reply('Aposta expirada ou inválida.');
      return { handled: true };
    }
    await reply(
      `🪙 *${nameOf(getContactDisplayName, result.toJid)}* recusou a aposta de *${result.amount}* coins de *${nameOf(getContactDisplayName, result.fromJid)}*.`
    );
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.BET_DICE) {
    const result = casinoService?.declineDiceDuel?.({ userJid, scopeKey, actionId: pending.id }) || {
      ok: false,
    };
    if (!result.ok) {
      await reply('Desafio expirado ou inválido.');
      return { handled: true };
    }
    await reply(
      `🎲 *${nameOf(getContactDisplayName, result.toJid)}* recusou o desafio de *${result.amount}* coins de *${nameOf(getContactDisplayName, result.fromJid)}*.`
    );
    return { handled: true, result };
  }

  if (pending.actionType === ACTION_TYPE.CARD_TRADE) {
    const result = cardService?.declineTrade?.({ userJid, scopeKey }) || { ok: false };
    if (!result.ok) {
      await reply('Troca expirada ou inválida.');
      return { handled: true };
    }
    await reply(
      `🔄 *${nameOf(getContactDisplayName, result.toJid)}* recusou a troca de *${nameOf(getContactDisplayName, result.fromJid)}*${result.cardName ? ` (*${result.cardName}*)` : ''}.`
    );
    return { handled: true, result };
  }

  await reply('Não entendi o pedido pendente.');
  return { handled: true };
}
