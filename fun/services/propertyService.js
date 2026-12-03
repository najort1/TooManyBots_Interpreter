/**
 * Negócios — compra, tick de buffer, coletar, conserto, roubo no assalto.
 */

import {
  getProperty,
  listProperties,
  securityLabel,
} from '../shop/properties.js';
import { runInTransaction, txRollback } from '../db/transaction.js';

export function createPropertyService({
  repository,
  propertyRepository,
  effectsRepository = null,
  random = Math.random,
} = {}) {
  function enabled(funConfig = {}) {
    return funConfig.propertiesEnabled !== false;
  }

  function tickMs(funConfig = {}) {
    return Math.max(
      60_000,
      Math.floor(Number(funConfig.propertyTickMs) || Number(funConfig.economyTickMs) || 15 * 60_000)
    );
  }

  function maxOwned(funConfig = {}, userJid = null, scopeKey = null, now = Date.now()) {
    const base = Math.max(1, Math.floor(Number(funConfig.propertyMaxOwned) || 2));
    if (!userJid || !scopeKey || !effectsRepository) return base;
    const effect = effectsRepository.getEffect(userJid, scopeKey, 'holding_license', now);
    const bonus = effect?.charges ? Math.min(2, effect.charges) : 0;
    return base + bonus;
  }

  function minHealth(funConfig = {}) {
    const raw = funConfig.propertyMinHealthToEarn;
    if (raw === undefined || raw === null || raw === '') return 15;
    const num = Number(raw);
    if (!Number.isFinite(num)) return 15;
    return Math.min(100, Math.max(0, num));
  }

  function effectiveIncome(def, health, funConfig = {}) {
    const h = Number(health) || 0;
    if (h < minHealth(funConfig)) return 0;
    return Math.max(0, Math.floor(def.incomePerTick * (h / 100)));
  }

  function repairCost(def, health) {
    const missing = Math.max(0, 100 - (Number(health) || 0));
    if (missing <= 0) return 0;
    return Math.max(15, Math.floor(def.cost * 0.04 * (missing / 100)));
  }

  function listCatalog() {
    return listProperties();
  }

  function listOwned(scopeKey, userJid) {
    return propertyRepository.listByUser(scopeKey, userJid).map((row) => {
      const def = getProperty(row.propertyType);
      return { ...row, def };
    });
  }

  function buy({ userJid, scopeKey, propertyId, funConfig = {}, now = Date.now() }) {
    if (!enabled(funConfig)) return { ok: false, reason: 'disabled' };
    const def = getProperty(propertyId);
    if (!def) return { ok: false, reason: 'unknown' };

    return runInTransaction([repository, propertyRepository], () => {
      const existing = propertyRepository.getByUserType(scopeKey, userJid, def.id);
      if (existing) return { ok: false, reason: 'already-owned', def };

      const userMax = maxOwned(funConfig, userJid, scopeKey, now);
      const count = propertyRepository.countByUser(scopeKey, userJid);
      if (count >= userMax) {
        return { ok: false, reason: 'max-owned', max: userMax, count };
      }

      const stats =
        repository.getUserStats(userJid, scopeKey) ||
        repository.ensureUserRow(userJid, scopeKey, now);
      const coins = Number(stats.coins) || 0;
      if (coins < def.cost) {
        return { ok: false, reason: 'no-coins', need: def.cost, coins };
      }

      const debited = repository.addCoins({
        userJid,
        scopeKey,
        amount: -def.cost,
        now,
        reason: `property-buy:${def.id}`,
      });
      if (!debited.ok) return txRollback({ ok: false, reason: 'spend-failed' });

      const row = propertyRepository.insert({
        scopeKey,
        userJid,
        propertyType: def.id,
        health: 100,
        bufferCoins: 0,
        lastTickAt: now,
        now,
      });

      return {
        ok: true,
        property: row,
        def,
        coins: repository.getUserStats(userJid, scopeKey)?.coins || 0,
      };
    });
  }

  /**
   * Vende um negócio: remove a propriedade da contagem ativa (libera 1 slot) e
   * credita no saldo do usuário o reembolso base (50% do custo original) somado
   * a 100% do caixa acumulado (`bufferCoins`) ainda não sacado.
   *
   * Lógica de reembolso (documentada):
   *   refund = floor(def.cost * 0.5) + bufferCoins
   *
   * A venda não impacta o sistema de ticks/renda das demais propriedades ativas,
   * o mercado ou outros módulos. Apenas `analytics.fun_properties` e o saldo
   * `fun_user_stats.coins` são afetados.
   *
   * @returns {{ ok: boolean, reason?: string, def?: object, property?: object,
   *            refund?: number, baseRefund?: number, bufferCoins?: number, coins?: number }}
   */
  function sell({ userJid, scopeKey, propertyId, funConfig = {}, now = Date.now() }) {
    if (!enabled(funConfig)) return { ok: false, reason: 'disabled' };
    const def = getProperty(propertyId);
    if (!def) return { ok: false, reason: 'unknown' };

    return runInTransaction([repository, propertyRepository], () => {
      const row = propertyRepository.getByUserType(scopeKey, userJid, def.id);
      if (!row) return { ok: false, reason: 'not-owned', def };

      const baseRefund = Math.floor(def.cost * 0.5);
      const bufferCoins = Math.max(0, Math.floor(Number(row.bufferCoins) || 0));
      const refund = baseRefund + bufferCoins;

      const deleted = propertyRepository.deleteProperty(row.id);
      if (!deleted) return txRollback({ ok: false, reason: 'not-owned', def });

      const credited = repository.addCoins({
        userJid,
        scopeKey,
        amount: refund,
        now,
        reason: `property-sell:${def.id}`,
      });
      if (!credited.ok) return txRollback({ ok: false, reason: 'credit-failed' });

      return {
        ok: true,
        property: row,
        def,
        refund,
        baseRefund,
        bufferCoins,
        coins: repository.getUserStats(userJid, scopeKey)?.coins || 0,
      };
    });
  }

  /**
   * Acumula buffer para todas as props do scope (chamado no economy tick).
   * @returns {{ ticked: number, totalAdded: number }}
   */
  function tickScope(scopeKey, funConfig = {}, now = Date.now()) {
    if (!enabled(funConfig)) return { ticked: 0, totalAdded: 0 };
    const interval = tickMs(funConfig);
    const rows = propertyRepository.listByScope(scopeKey);
    let ticked = 0;
    let totalAdded = 0;
    for (const row of rows) {
      const def = getProperty(row.propertyType);
      if (!def) continue;
      const last = Number(row.lastTickAt) || 0;
      if (last > 0 && now - last < interval) continue;

      // quantos ticks cabem desde last (cap 4 pra não farmar offline infinito)
      const elapsed = last > 0 ? now - last : interval;
      const ticks = Math.min(4, Math.max(1, Math.floor(elapsed / interval)));
      const income = effectiveIncome(def, row.health, funConfig) * ticks;
      if (income <= 0) {
        propertyRepository.setBuffer(row.id, row.bufferCoins, now);
        ticked += 1;
        continue;
      }
      const next = Math.min(def.bufferCap, row.bufferCoins + income);
      const added = next - row.bufferCoins;
      propertyRepository.setBuffer(row.id, next, now);
      ticked += 1;
      totalAdded += added;
    }
    return { ticked, totalAdded };
  }

  function collect({ userJid, scopeKey, funConfig = {}, now = Date.now() }) {
    if (!enabled(funConfig)) return { ok: false, reason: 'disabled' };
    return runInTransaction([repository, propertyRepository], () => {
      const { total, details } = propertyRepository.collectAllBuffers(scopeKey, userJid);
      if (total <= 0) return { ok: false, reason: 'empty', total: 0 };

      const credited = repository.addCoins({
        userJid,
        scopeKey,
        amount: total,
        now,
        reason: 'property-collect',
      });
      if (!credited.ok) return txRollback({ ok: false, reason: 'credit-failed', total: 0 });

      return {
        ok: true,
        total,
        details,
        coins: repository.getUserStats(userJid, scopeKey)?.coins || 0,
      };
    });
  }

  function repair({ userJid, scopeKey, propertyId, funConfig = {}, now = Date.now() }) {
    if (!enabled(funConfig)) return { ok: false, reason: 'disabled' };
    const def = getProperty(propertyId);
    if (!def) return { ok: false, reason: 'unknown' };

    return runInTransaction([repository, propertyRepository], () => {
      const row = propertyRepository.getByUserType(scopeKey, userJid, def.id);
      if (!row) return { ok: false, reason: 'not-owned' };
      if (row.health >= 99.5) return { ok: false, reason: 'full-health', property: row, def };

      const cost = repairCost(def, row.health);
      const stats =
        repository.getUserStats(userJid, scopeKey) ||
        repository.ensureUserRow(userJid, scopeKey, now);
      if ((Number(stats.coins) || 0) < cost) {
        return { ok: false, reason: 'no-coins', need: cost, coins: stats.coins };
      }

      const debited = repository.addCoins({
        userJid,
        scopeKey,
        amount: -cost,
        now,
        reason: `property-repair:${def.id}`,
      });
      if (!debited.ok) return txRollback({ ok: false, reason: 'spend-failed' });

      const updated = propertyRepository.setHealth(row.id, 100);
      return {
        ok: true,
        cost,
        property: updated,
        def,
        coins: repository.getUserStats(userJid, scopeKey)?.coins || 0,
      };
    });
  }

  /**
   * No assalto PvP: rouba do buffer com maior steal potencial.
   * @returns {{ stolen: number, property: object|null, def: object|null, damage: number, source: 'buffer'|'none' }}
   */
  function robBuffer({ targetJid, scopeKey, maxWant = null, now = Date.now() }) {
    void now;
    const owned = propertyRepository.listByUser(scopeKey, targetJid);
    if (!owned.length) {
      return { stolen: 0, property: null, def: null, damage: 0, source: 'none' };
    }

    // escolhe prop com maior buffer * stealRatio
    let best = null;
    for (const row of owned) {
      if (row.bufferCoins <= 0) continue;
      const def = getProperty(row.propertyType);
      if (!def) continue;
      const pot = Math.floor(row.bufferCoins * def.stealRatio);
      if (!best || pot > best.pot) best = { row, def, pot };
    }
    if (!best || best.pot <= 0) {
      return { stolen: 0, property: null, def: null, damage: 0, source: 'none' };
    }

    const wantCap =
      maxWant != null ? Math.max(0, Math.floor(Number(maxWant) || 0)) : best.pot;
    const want = Math.min(best.pot, wantCap, best.row.bufferCoins);
    // variação 70–100% do want
    const steal = Math.max(
      1,
      Math.floor(want * (0.7 + random() * 0.3))
    );
    const taken = propertyRepository.takeFromBuffer(best.row.id, steal);
    const dmg =
      best.def.damageMin +
      Math.floor(random() * Math.max(1, best.def.damageMax - best.def.damageMin + 1));
    const damaged = propertyRepository.applyDamage(best.row.id, dmg);

    return {
      stolen: taken.taken || 0,
      property: damaged || best.row,
      def: best.def,
      damage: dmg,
      source: 'buffer',
    };
  }

  function totalBuffer(scopeKey, userJid) {
    return propertyRepository
      .listByUser(scopeKey, userJid)
      .reduce((s, r) => s + (r.bufferCoins || 0), 0);
  }

  function nukeTopProperty(scopeKey, userJid) {
    const owned = propertyRepository.listByUser(scopeKey, userJid);
    if (!owned.length) return null;
    const sorted = [...owned].sort((a, b) => {
      const defA = getProperty(a.propertyType)?.cost || 0;
      const defB = getProperty(b.propertyType)?.cost || 0;
      return defB - defA;
    });
    const top = sorted[0];
    const def = getProperty(top.propertyType);
    const updated = propertyRepository.setHealth(top.id, 0);
    return { property: updated || { ...top, health: 0 }, def };
  }

  function formatList(scopeKey, userJid, funConfig = {}) {
    const owned = listOwned(scopeKey, userJid);
    const catalog = listCatalog();
    const lines = ['🏪 *Negócios*', ''];

    if (owned.length) {
      lines.push('*Seus*');
      for (const o of owned) {
        const def = o.def;
        if (!def) continue;
        const earn = effectiveIncome(def, o.health, funConfig);
        lines.push(
          `${def.emoji} *${def.name}* · vida ${Math.round(o.health)}% · caixa *${o.bufferCoins}*c (cap ${def.bufferCap}) · +${earn}/tick`
        );
      }
      lines.push('');
    } else {
      lines.push('_Você ainda não tem negócio._', '');
    }

    lines.push('*Catálogo* · `/negocio comprar <id>`');
    for (const def of catalog) {
      const has = owned.some((o) => o.propertyType === def.id);
      lines.push(
        `${def.emoji} \`${def.id}\` *${def.name}* · *${def.cost}*c · +${def.incomePerTick}/tick · sec. ${securityLabel(def.security)}${has ? ' · _seu_' : ''}`
      );
    }
    const userMax = maxOwned(funConfig, userJid, scopeKey);
    lines.push(
      '',
      `_Máx ${userMax} negócios · \`/coletar\` saca o caixa · \`/negocio vender <id>\` · \`/negocio consertar <id>\`_`
    );
    return lines.join('\n');
  }

  return {
    enabled,
    listCatalog,
    listOwned,
    buy,
    sell,
    tickScope,
    collect,
    repair,
    robBuffer,
    totalBuffer,
    nukeTopProperty,
    formatList,
    effectiveIncome,
    repairCost,
    getProperty,
  };
}
