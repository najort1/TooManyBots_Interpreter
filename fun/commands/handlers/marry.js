import { resolveUserTarget } from '../../utils/mentions.js';
import { isCanonicalUserJid } from '../../utils/identity.js';
import { nameOf } from '../../utils/userLabel.js';
import { flavorWithLore } from '../../utils/flavorLore.js';
import { fmt } from '../../messages/index.js';
import { checkAndAnnounce } from '../helpers/announceAchievements.js';
import { runInTransaction, txRollback } from '../../db/transaction.js';

export async function handleMarryCommand({
  userJid,
  scopeKey,
  relationshipService,
  getContactDisplayName,
  listContacts,
  reply,
  args,
  mentionedJids,
  quotedParticipant,
  sock,
  identityMap,
  funConfig,
  flavorService,
  groupMemoryService,
  profileService,
  achievementService = null,
}) {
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

  if (!target || !isCanonicalUserJid(target)) {
    await reply('Uso: `/marry @pessoa` — a pessoa precisa *aceitar*.');
    return { handled: true };
  }

  const result = relationshipService.proposeMarry({
    userJid,
    partnerJid: target,
    scopeKey,
  });

  const me = nameOf(getContactDisplayName, userJid);
  const other = nameOf(getContactDisplayName, target);
  const p = funConfig?.prefix || '/';

  if (!result.ok) {
    if (result.reason === 'already-married') {
      await reply(`Você já é casado(a) com *${nameOf(getContactDisplayName, result.partnerJid)}*. Use \`/divorce\` primeiro.`);
      return { handled: true };
    }
    if (result.reason === 'partner-married') {
      await reply(`*${other}* já está casado(a).`);
      return { handled: true };
    }
    if (result.reason === 'self-marry') {
      await reply('Não dá pra casar consigo mesmo.');
      return { handled: true };
    }
    await reply(fmt.genericError({ command: 'marry' }));
    return { handled: true };
  }

  const loreCtx = {
    groupMemoryService,
    profileService,
    scopeKey,
    userJids: [userJid, target],
    funConfig,
    limit: Infinity,
  };

  if (result.married && result.reason === 'mutual') {
    const fl = await flavorWithLore(
      flavorService,
      'marry_mutual',
      { a: me, b: other },
      loreCtx
    );
    await reply(
      [`💍 Pedido mútuo! *${me}* e *${other}* se casaram neste grupo!`, fl]
        .filter(Boolean)
        .join('\n')
    );
    if (achievementService) {
      for (const jid of [userJid, target]) {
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
    return { handled: true, result };
  }

  const fl = await flavorWithLore(
    flavorService,
    'marry_propose',
    { me, other },
    loreCtx
  );
  await reply(
    [
      '💍 *Pedido de casamento*',
      `*${me}* pediu *${other}* em casamento!`,
      '',
      `*${other}*, responda:`,
      `• \`${p}aceitar\` — sim 💍`,
      `• \`${p}recusar\` — não 💔`,
      '',
      fl,
      '_Expira em 5 minutos._',
    ]
      .filter(Boolean)
      .join('\n')
  );
  return { handled: true, result };
}

export async function handleDivorceCommand({
  userJid,
  scopeKey,
  relationshipService,
  bondService,
  coinsService,
  repository,
  getContactDisplayName,
  funConfig,
  reply,
  achievementService = null,
  newsService = null,
}) {
  const cost = Math.max(0, Math.floor(Number(funConfig?.divorceCost) || 40));

  // Verifica infidelidade antes de desfazer o casamento
  const existingMarriage = relationshipService.getMarriage?.(userJid, scopeKey);
  let infidelityClaim = null;

  if (existingMarriage?.partnerJid && bondService?.getBondWithDecay) {
    const bond = bondService.getBondWithDecay(scopeKey, userJid, existingMarriage.partnerJid);
    const inf = bond?.flags?.lastInfidelity;
    // Se o adultério aconteceu nas últimas 48 horas
    if (inf && (Date.now() - (inf.at || 0)) < 48 * 60 * 60 * 1000) {
      infidelityClaim = inf;
    }
  }

  const preCheckVictimLitigation = Boolean(
    infidelityClaim && existingMarriage?.partnerJid && infidelityClaim.adultererJid === existingMarriage.partnerJid
  );

  if (!preCheckVictimLitigation && cost > 0 && repository) {
    const bal = coinsService?.getBalance?.(userJid, scopeKey)
      ?? repository.getUserStats(userJid, scopeKey)?.coins
      ?? 0;
    if (bal < cost) {
      await reply(fmt.insufficientBalance({ required: cost, current: bal }));
      return { handled: true };
    }
  }

  const txResult = runInTransaction([repository], () => {
    const divorceResult = relationshipService.divorce({ userJid, scopeKey });
    if (!divorceResult.ok) {
      return { ok: false, reason: 'not-married' };
    }

    const pJid = divorceResult.partnerJid;
    const isVictimLitigation = Boolean(infidelityClaim && infidelityClaim.adultererJid === pJid);

    let bonus = 0;
    let actualFeeCharged = 0;
    if (isVictimLitigation && repository) {
      const adultererStats = repository.getUserStats(pJid, scopeKey);
      const adultererBal = Math.max(0, Number(adultererStats?.coins) || 0);
      const rawBonus = Math.floor(adultererBal * 0.20); // 20% de pensão/indenização
      // Proteção de estabilidade econômica: mínimo 30, máximo 5000 coins, limitado ao saldo real
      bonus = adultererBal > 0 ? Math.min(adultererBal, Math.min(5000, Math.max(30, rawBonus))) : 0;

      if (bonus > 0) {
        // Taxa cartorária de 10% (custas judiciais que queimam moedas como sink deflacionário)
        const courtFee = Math.max(1, Math.floor(bonus * 0.10));
        const netAlimony = bonus - courtFee;

        if (typeof repository.transferCoins === 'function') {
          const xfer = repository.transferCoins({
            fromJid: pJid,
            toJid: userJid,
            scopeKey,
            amount: netAlimony,
            reason: 'divorce-adultery-alimony',
          });
          if (xfer.ok) {
            repository.addCoins({
              userJid: pJid,
              scopeKey,
              amount: -courtFee,
              reason: 'divorce-court-fee-sink',
            });
          } else {
            bonus = 0;
          }
        } else {
          repository.addCoins({
            userJid: pJid,
            scopeKey,
            amount: -bonus,
            reason: 'divorce-adultery-fine',
          });
          repository.addCoins({
            userJid,
            scopeKey,
            amount: netAlimony,
            reason: 'divorce-adultery-alimony',
          });
        }
      }
    } else if (!isVictimLitigation && cost > 0 && repository) {
      const bal = coinsService?.getBalance?.(userJid, scopeKey)
        ?? repository.getUserStats(userJid, scopeKey)?.coins
        ?? 0;
      if (bal < cost) {
        return txRollback({ ok: false, reason: 'insufficient-balance', required: cost, current: bal });
      }
      repository.addCoins({
        userJid,
        scopeKey,
        amount: -cost,
        reason: 'divorce-fee',
      });
      // Valor efetivamente debitado desta conta (não o preço configurado):
      // usado na mensagem para não anunciar taxa que não foi cobrada.
      actualFeeCharged = cost;
    }

    return {
      ok: true,
      result: divorceResult,
      partnerJid: pJid,
      litigationBonus: bonus,
      actualFeeCharged,
    };
  });

  if (!txResult.ok) {
    if (txResult.reason === 'insufficient-balance') {
      await reply(fmt.insufficientBalance({ required: txResult.required, current: txResult.current }));
      return { handled: true };
    }
    await reply('Você não está casado(a) neste grupo.');
    return { handled: true };
  }

  const { result, partnerJid, litigationBonus, actualFeeCharged } = txResult;
  const partner = nameOf(getContactDisplayName, partnerJid);
  const me = nameOf(getContactDisplayName, userJid);

  const balAfter = repository?.getUserStats?.(userJid, scopeKey)?.coins;

  if (litigationBonus > 0) {
    const courtFee = Math.max(1, Math.floor(litigationBonus * 0.10));
    const netAlimony = litigationBonus - courtFee;
    await reply(
      [
        '⚖️💔 *DIVÓRCIO LITIGIOSO POR INFIDELIDADE!*',
        `*${me}* provou o adultério de *${partner}* perante a comunidade!`,
        `Pensão/Indenização líquida: *+${netAlimony}* coins transferidos para *${me}*!`,
        `Custas judiciais retidas pelo cartório: *${courtFee}* coins.`,
        balAfter != null ? `Seu novo saldo: *${balAfter}* coins.` : null,
      ]
        .filter(Boolean)
        .join('\n')
    );
  } else {
    // Só anuncia a taxa quando ela realmente saiu da conta do solicitante.
    const feeLine =
      actualFeeCharged > 0
        ? `Taxa: *−${actualFeeCharged}* coins${balAfter != null ? ` · saldo *${balAfter}*` : ''}`
        : cost > 0
          ? `Taxa: *isento* (custas do litígio)${balAfter != null ? ` · saldo *${balAfter}*` : ''}`
          : null;
    await reply(
      [
        `💔 Divórcio registrado. Adeus, *${partner}*.`,
        feeLine,
      ]
        .filter(Boolean)
        .join('\n')
    );
  }

  try {
    newsService?.log?.(scopeKey, 'divorce', {
      userJid,
      payload: { partner: partner, litigation: litigationBonus > 0 },
    });
  } catch {
    /* ignore */
  }
  if (achievementService) {
    await checkAndAnnounce({
      achievementService,
      userJid,
      scopeKey,
      event: 'divorce',
      ctx: { litigationBonus: Number(litigationBonus || result.litigationBonus || 0) },
      funConfig,
      getContactDisplayName,
      reply,
    });
  }
  return { handled: true, result };
}
