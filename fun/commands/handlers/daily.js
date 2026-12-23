import { formatDailyResult } from '../../formatters/rankCard.js';
import { announceAchievements, checkAndAnnounce } from '../helpers/announceAchievements.js';
import { runInTransaction } from '../../db/transaction.js';

export async function handleDailyCommand({
  userJid,
  scopeKey,
  dailyService,
  effectsRepository,
  bridgeService,
  socialHooks,
  jobService,
  repository,
  relationshipService = null,
  bondService = null,
  achievementService = null,
  getContactDisplayName,
  funConfig,
  reply,
  effectiveRates,
}) {
  const now = Date.now();
  let rewardCoins = effectiveRates?.dailyCoins ?? funConfig.dailyCoins;
  const xpEnabled = effectiveRates?.xpEnabled !== false;
  let rewardXp = xpEnabled ? (effectiveRates?.dailyXp ?? funConfig.dailyXp) : 0;
  let doubled = false;
  let dailyBonusApplied = false;
  let dailyBonusMult = 0;
  let yachtBonus = false;
  let panelinha = false;
  let marriageBonus = false;

  if (relationshipService && bondService) {
    const marriage = relationshipService.getMarriage?.(userJid, scopeKey);
    if (marriage?.partnerJid) {
      const bond = bondService.getBondWithDecay?.(scopeKey, userJid, marriage.partnerJid, now);
      if (bond && bond.lastInteractionAt && (now - bond.lastInteractionAt) < 48 * 60 * 60 * 1000) {
        rewardCoins = Math.floor(Number(rewardCoins) * 1.15);
        marriageBonus = true;
      }
    }
  }

  if (effectsRepository) {
    const boost = effectsRepository.getEffect(userJid, scopeKey, 'daily_double', now);
    if (boost && boost.charges > 0) {
      rewardCoins = Math.floor((Number(rewardCoins) || 0) * 2);
      doubled = true;
    }
    const dailyBonusEffect = effectsRepository.getEffect(userJid, scopeKey, 'daily_bonus', now);
    if (dailyBonusEffect) {
      dailyBonusMult = Math.max(1.1, Number(dailyBonusEffect.payload?.multiplier) || 1.25);
      rewardCoins = Math.floor((Number(rewardCoins) || 0) * dailyBonusMult);
      dailyBonusApplied = true;
    }
    const yacht = effectsRepository.getEffect(userJid, scopeKey, 'golden_yacht', now);
    if (yacht) {
      const bonusPct = Number(yacht.payload?.dailyBonusPct) || 10;
      rewardCoins = Math.floor(Number(rewardCoins) * (1 + bonusPct / 100));
      yachtBonus = true;
    }
  }

  if (xpEnabled && bridgeService) {
    const bridgeMult = bridgeService.getDailyXpMultiplier(scopeKey, userJid, funConfig, now);
    if (bridgeMult.debuff) {
      rewardXp = Math.max(1, Math.floor(Number(rewardXp) * bridgeMult.mult));
      panelinha = true;
    }
  }

  let xpMorto = false;
  if (xpEnabled && effectsRepository?.isXpBlocked) {
    const dead = effectsRepository.isXpBlocked(userJid, scopeKey, now);
    if (dead.blocked) {
      rewardXp = 0;
      xpMorto = true;
    }
  }

  const result = runInTransaction([repository, effectsRepository], () => {
    const claimResult = dailyService.claimDaily({
      userJid,
      scopeKey,
      now,
      rewardXp,
      rewardCoins,
    });

    if (claimResult?.claimed === true) {
      if (doubled && effectsRepository?.consumeCharge) {
        effectsRepository.consumeCharge(userJid, scopeKey, 'daily_double', now);
      }
      if (dailyBonusApplied && effectsRepository?.clearEffect) {
        effectsRepository.clearEffect(userJid, scopeKey, 'daily_bonus');
      }
    }

    return claimResult;
  });

  let text = formatDailyResult(result, xpEnabled);
  if (result.claimed && doubled) {
    text += '\n⚡ *Daily turbinado* da loja aplicado!';
  }
  if (result.claimed && dailyBonusApplied) {
    text += `\n🎯 *Bônus do Desafio Diário:* x${dailyBonusMult.toFixed(2)} de coins no daily!`;
  }
  if (result.claimed && yachtBonus) {
    text += '\n🛥️ *Iate Dourado:* +10% de bônus de magnata no daily!';
  }
  if (result.claimed && marriageBonus) {
    text += '\n💍 *Fidelidade Conjugal:* +15% de coins por carinho recente com seu amor!';
  }
  if (result.claimed && panelinha) {
    text += '\n💀 Ponte Social baixa: menos XP de daily. Aumente a mistura — veja `/ponte`.';
  }
  if (result.claimed && xpMorto) {
    text += '\n☠️ *Morto na roleta russa:* coins ok, *sem XP* até reviver.';
  }

  // salário de profissão + reset de inatividade
  if (result.claimed && jobService?.applyDailySalary) {
    const pay = jobService.applyDailySalary({ userJid, scopeKey, now });
    if (pay?.paid > 0 && pay.job) {
      text += `\n${pay.job.emoji} *Salário ${pay.job.name}:* +*${pay.paid}*c (${pay.workers} no cargo)`;
      result.coins = pay.coins;
      result.jobSalary = pay.paid;
    }
  }

  // se daily bloqueado (already-claimed), não mexe em missed;
  // inatividade: quando last_daily está velho e user tem emprego (checado em background-ish via perfil ou start)
  if (!result.claimed && result.reason === 'already-claimed' && jobService?.processInactivity) {
    // no-op no claim bloqueado
  }

  // ao falhar claim por already, não demite; demissão por inatividade:
  // se o usuário tem emprego e last_daily_at > 48h sem claim bem-sucedido — processado quando tenta daily após janela
  if (result.claimed === false && jobService?.processInactivity && repository) {
    const stats = repository.getUserStats?.(userJid, scopeKey);
    const last = Number(stats?.lastDailyAt) || 0;
    // se passou > 48h do last daily e está tentando de novo (already or ok path handled)
    if (last > 0 && now - last > 48 * 60 * 60_000) {
      const fire = jobService.processInactivity({
        userJid,
        scopeKey,
        lastDailyAt: last,
        now,
      });
      if (fire?.fired) {
        text += `\n🪪 *Demitido por inatividade* (${fire.jobId}). 3 dias sem daily.`;
      }
    }
  }

  let missionRes = null;
  if (result.claimed && typeof socialHooks?.onDaily === 'function') {
    missionRes = socialHooks.onDaily({ scopeKey, userJid, now, funConfig });
    if (missionRes?.completed) {
      text += '\n🏁 Missão do squad concluída!';
    } else if (missionRes?.updated && missionRes.mission?.progress?.daily) {
      text += '\n🎯 Progresso do squad atualizado.';
    } else if (missionRes?.updated) {
      text += '\n🎯 Daily registrado no squad.';
    }
  }

  await reply(text);
  if (result.claimed && achievementService) {
    if (missionRes?.completed && missionRes.unlockedAchievements?.length) {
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
    await checkAndAnnounce({
      achievementService,
      userJid,
      scopeKey,
      event: 'daily_claim',
      ctx: {
        streak: result.dailyStreak ?? result.streak,
        xpBlocked: Boolean(xpMorto || result.xpBlocked),
        coins: result.coins ?? result.balance,
        recheckCoins: true,
      },
      funConfig,
      getContactDisplayName,
      reply,
    });
  }
  return { handled: true, result };
}
