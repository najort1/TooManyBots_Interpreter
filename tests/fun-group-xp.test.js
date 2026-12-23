import test from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import { createFunGroupRepository } from '../fun/db/funGroupRepository.js';
import { createFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createXpService } from '../fun/services/xpService.js';
import { routeFunCommand } from '../fun/commands/router.js';
import { formatDailyResult } from '../fun/formatters/rankCard.js';

test('XP por grupo: migra, pausa e retoma sem perder progresso, mensagens ou moedas', (t) => {
  const db = new Database(':memory:');
  t.after(() => db.close());
  db.exec("ATTACH DATABASE ':memory:' AS analytics");
  const deps = { getDatabase: () => db };
  const groups = createFunGroupRepository(deps);
  const stats = createFunStatsRepository(deps);
  const xp = createXpService({ repository: stats });
  const groupJid = '123@g.us';
  const input = { userJid: '55@s.whatsapp.net', scopeKey: groupJid };
  groups.upsertGroupSettings({ groupJid, worldEventsEnabled: false });
  db.exec('ALTER TABLE analytics.fun_group_settings DROP COLUMN xp_enabled');
  assert.equal(groups.resolveEffectiveRates(groupJid).xpEnabled, true);
  const before = xp.awardXp({ ...input, amount: 250 });
  groups.upsertGroupSettings({ groupJid, xpEnabled: false });
  groups.upsertGroupSettings({ groupJid, personaEnabled: false });
  assert.equal(groups.resolveEffectiveRates(groupJid).xpEnabled, false);
  assert.equal(xp.countMessage(input).messageCount, before.messageCount + 1);
  assert.equal(stats.awardXp({ ...input, amount: 99, cooldownMs: 0 }).gained, 0);
  const daily = stats.claimDaily({ ...input, rewardCoins: 50, rewardXp: 150 });
  assert.equal(stats.getUserStats(input.userJid, groupJid).messageCount, before.messageCount + 1);
  assert.equal(daily.coinsGained, 50);
  assert.equal(daily.xp, before.xp);
  assert.equal(daily.level, before.level);
  assert.doesNotMatch(formatDailyResult(daily, false), /XP|Lv|level/i);
  assert.equal(xp.awardXp({ ...input, scopeKey: '456@g.us', amount: 15 }).gained, 15);
  groups.upsertGroupSettings({ groupJid, xpEnabled: true });
  assert.equal(xp.awardXp({ ...input, amount: 15, cooldownMs: 0 }).xp, before.xp + 15);
});

test('XP desligado bloqueia comandos e compra de boost sem cobrar', async () => {
  const replies = [];
  const ctx = {
    funConfig: { prefix: '/' }, effectiveRates: { xpEnabled: false },
    isGroup: true, scopeKey: '123@g.us', reply: async (text) => replies.push(text),
  };
  for (const text of ['/xp', '/perfil', '/rank']) {
    assert.equal((await routeFunCommand({ ...ctx, text })).reason, 'dashboard-disabled');
  }
  await routeFunCommand({ ...ctx, text: '/comprar boost_xp' });
  assert.match(replies.at(-1), /XP desativado/);
});
