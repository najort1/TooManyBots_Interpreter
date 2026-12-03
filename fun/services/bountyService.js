import { runInTransaction, txRollback } from '../db/transaction.js';
import { LEDGER_FLOW_TYPES } from '../db/funStatsRepository.js';

export function createBountyService({
  bountyRepository,
  statsRepository,
  relationshipRepository = null,
  factionRepository = null,
} = {}) {
  if (!bountyRepository) throw new Error('[fun/bountyService] bountyRepository obrigatório');
  if (!statsRepository) throw new Error('[fun/bountyService] statsRepository obrigatório');

  function createBounty({
    scopeKey,
    issuerJid,
    targetJid,
    amount,
    reason = '',
    ttlMs = 7 * 24 * 60 * 60 * 1000,
    now = Date.now(),
  }) {
    const s = String(scopeKey || '').trim();
    const issuer = String(issuerJid || '').trim();
    const target = String(targetJid || '').trim();
    const rawAmount = Math.floor(Number(amount) || 0);

    if (!s || !issuer || !target) return { ok: false, reason: 'invalid-parameters' };
    if (issuer === target) return { ok: false, reason: 'self-target' };
    if (rawAmount < 10) return { ok: false, reason: 'minimum-amount', min: 10 };

    // Anti-conluio: cônjuge
    if (relationshipRepository) {
      const marriage = relationshipRepository.getMarriage?.(issuer, s);
      if (marriage && marriage.partnerJid === target) {
        return { ok: false, reason: 'spouse-target' };
      }
    }

    // Anti-conluio: mesma facção
    if (factionRepository) {
      const facIssuer = factionRepository.getUserFaction?.(s, issuer);
      const facTarget = factionRepository.getUserFaction?.(s, target);
      if (facIssuer?.faction?.id && facTarget?.faction?.id && facIssuer.faction.id === facTarget.faction.id) {
        return { ok: false, reason: 'same-faction' };
      }
    }

    // Taxa do submundo de 20% (sink econômico deflacionário permanente)
    const netReward = Math.max(1, Math.floor(rawAmount * 0.8));

    return runInTransaction([statsRepository, bountyRepository], () => {
      // Valida saldo dentro da transação
      const stats = statsRepository.getUserStats(issuer, s);
      const balance = Math.max(0, Number(stats?.coins) || 0);
      if (balance < rawAmount) {
        return { ok: false, reason: 'insufficient-balance', required: rawAmount, current: balance };
      }

      // Debita o contratante integralmente, mas com semântica de ledger
      // separada (F04): os 80% do prêmio ficam em CUSTÓDIA (escrow) até o
      // claim/reembolso e os 20% são taxa do submundo — sink real do sistema.
      // Regras de saldo e de prêmio permanecem idênticas.
      const underworldFee = rawAmount - netReward;
      statsRepository.addCoins({
        userJid: issuer,
        scopeKey: s,
        amount: -netReward,
        now,
        reason: 'bounty-collateral',
        flowType: LEDGER_FLOW_TYPES.ESCROW_LOCK,
        counterpartyJid: 'escrow',
      });
      if (underworldFee > 0) {
        statsRepository.addCoins({
          userJid: issuer,
          scopeKey: s,
          amount: -underworldFee,
          now,
          reason: 'bounty-fee',
        });
      }

      const bounty = bountyRepository.createBounty({
        scopeKey: s,
        issuerJid: issuer,
        targetJid: target,
        bountyAmount: netReward,
        reason,
        ttlMs,
        now,
      });

      if (!bounty) {
        return txRollback({ ok: false, reason: 'create-failed' });
      }

      return {
        ok: true,
        bounty,
        totalCharged: rawAmount,
        underworldFee: rawAmount - netReward,
      };
    });
  }

  function claimOnAssault({
    scopeKey,
    hunterJid,
    targetJid,
    stolenCoins = 0,
    now = Date.now(),
  }) {
    const s = String(scopeKey || '').trim();
    const hunter = String(hunterJid || '').trim();
    const target = String(targetJid || '').trim();

    if (!s || !hunter || !target || hunter === target) {
      return { claimed: false, reason: 'invalid-participants' };
    }

    if (Number(stolenCoins) <= 0) {
      return { claimed: false, reason: 'zero-stolen-coins' };
    }

    return runInTransaction([statsRepository, bountyRepository], () => {
      const activeBounties = bountyRepository.getActiveBountiesForTarget(s, target, now);
      if (!activeBounties.length) {
        return { claimed: false, reason: 'no-active-bounty' };
      }

      // Filtra contratos válidos para o caçador (não pode ser quem colocou o contrato, nem cônjuge, nem mesma facção)
      const validBounties = activeBounties.filter((b) => {
        if (b.issuerJid === hunter) return false;
        if (relationshipRepository) {
          const m = relationshipRepository.getMarriage?.(hunter, s);
          if (m && m.partnerJid === target) return false;
        }
        if (factionRepository) {
          const facHunter = factionRepository.getUserFaction?.(s, hunter);
          const facTarget = factionRepository.getUserFaction?.(s, target);
          if (facHunter?.faction?.id && facTarget?.faction?.id && facHunter.faction.id === facTarget.faction.id) {
            return false;
          }
        }
        return true;
      });

      if (!validBounties.length) {
        return { claimed: false, reason: 'no-eligible-bounty' };
      }

      // Regra de Proporcionalidade: Recompensa limitada ao dobro do roubo real
      // O saldo restante do contrato continua aberto na cabeça do procurado!
      const stolen = Math.max(1, Math.floor(Number(stolenCoins) || 0));
      const proportionalCap = Math.max(1, Math.floor(stolen * 2.0));

      let claimedRecord = null;
      for (const b of validBounties) {
        const payout = Math.min(b.bountyAmount, proportionalCap);
        if (typeof bountyRepository.reduceBountyAmount === 'function') {
          const reduction = bountyRepository.reduceBountyAmount({
            id: b.id,
            amountPaid: payout,
            claimedByJid: hunter,
            now,
          });
          if (reduction) {
            claimedRecord = {
              bountyId: b.id,
              rewardAmount: reduction.paid,
              remainingBounty: reduction.remaining,
              fullyClaimed: reduction.fullyClaimed,
              targetJid: target,
              issuerJid: b.issuerJid,
            };
            break;
          }
        } else {
          const claimed = bountyRepository.claimBounty({ id: b.id, claimedByJid: hunter, now });
          if (claimed) {
            claimedRecord = {
              bountyId: b.id,
              rewardAmount: b.bountyAmount,
              remainingBounty: 0,
              fullyClaimed: true,
              targetJid: target,
              issuerJid: b.issuerJid,
            };
            break;
          }
        }
      }

      if (!claimedRecord) {
        return { claimed: false, reason: 'claim-failed' };
      }

      // Paga a recompensa ao caçador — payout da custódia (não emission)
      statsRepository.addCoins({
        userJid: hunter,
        scopeKey: s,
        amount: claimedRecord.rewardAmount,
        now,
        reason: 'bounty-reward',
        flowType: LEDGER_FLOW_TYPES.ESCROW_PAYOUT,
        fromJid: 'escrow',
      });

      return {
        claimed: true,
        ...claimedRecord,
      };
    });
  }

  function cancelBounty({ scopeKey, bountyId, userJid, now = Date.now() }) {
    const s = String(scopeKey || '').trim();
    const query = String(bountyId || '').trim();
    const normalizedUser = String(userJid || '').trim();

    if (!s || !query || !normalizedUser) {
      return { ok: false, reason: 'not-found' };
    }

    return runInTransaction([statsRepository, bountyRepository], () => {
      let targetBounty = null;

      const exact = bountyRepository.getBounty(query);
      if (
        exact &&
        exact.scopeKey === s &&
        exact.status === 'open' &&
        (!exact.expiresAt || exact.expiresAt > now)
      ) {
        if (exact.issuerJid !== normalizedUser) {
          return { ok: false, reason: 'not-owner' };
        }
        targetBounty = exact;
      } else {
        const matches =
          typeof bountyRepository.findActiveBountiesByQuery === 'function'
            ? bountyRepository.findActiveBountiesByQuery({
                scopeKey: s,
                query,
                now,
                limit: 10,
              })
            : [];

        if (!matches.length) {
          return { ok: false, reason: 'not-found' };
        }

        const ownMatches = matches.filter((b) => b.issuerJid === normalizedUser);
        if (ownMatches.length === 0) {
          return { ok: false, reason: 'not-owner' };
        }
        if (ownMatches.length > 1) {
          return {
            ok: false,
            reason: 'ambiguous',
            matches: ownMatches,
          };
        }
        targetBounty = ownMatches[0];
      }

      const cancelled = bountyRepository.cancelBounty({ id: targetBounty.id, now });
      if (!cancelled) {
        return txRollback({ ok: false, reason: 'cancel-failed' });
      }

      // Devolve apenas a quantia líquida (taxa de 20% retida pelo submundo) —
      // reembolso da custódia, não emission.
      statsRepository.addCoins({
        userJid: normalizedUser,
        scopeKey: s,
        amount: targetBounty.bountyAmount,
        now,
        reason: 'bounty-refund',
        flowType: LEDGER_FLOW_TYPES.ESCROW_REFUND,
        fromJid: 'escrow',
      });

      return { ok: true, bountyId: targetBounty.id, refunded: targetBounty.bountyAmount };
    });
  }

  function listActiveBounties(scopeKey, limit = 10, now = Date.now()) {
    return bountyRepository.listActiveBounties(scopeKey, limit, now);
  }

  return {
    createBounty,
    claimOnAssault,
    cancelBounty,
    listActiveBounties,
  };
}
