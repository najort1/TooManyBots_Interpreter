import test from 'node:test';
import assert from 'node:assert/strict';
import { initDb } from '../db/index.js';
import { createFunStatsRepository } from '../fun/db/funStatsRepository.js';
import { createFunActionRepository } from '../fun/db/funActionRepository.js';
import { createFunCasinoRepository } from '../fun/db/funCasinoRepository.js';
import { createGameService } from '../fun/services/gameService.js';
import { createCasinoService } from '../fun/services/casinoService.js';
import { handleAcceptCommand, handleDeclineCommand } from '../fun/commands/handlers/accept.js';
import { handleBetCommand } from '../fun/commands/handlers/games.js';
import { handleDiceDuelCommand } from '../fun/commands/handlers/casino.js';
import { FUN_COMMANDS, BET_TTL_MS } from '../fun/constants.js';

await initDb();
const a = '5511999990001@s.whatsapp.net';
const b = '5511999990002@s.whatsapp.net';
const c = '5511999990003@s.whatsapp.net';
const repository = createFunStatsRepository();
const actionRepository = createFunActionRepository();
const gameService = createGameService({ repository, actionRepository });
const casinoService = createCasinoService({
  repository, actionRepository, casinoRepository: createFunCasinoRepository(),
});

for (const [command, propose] of [[FUN_COMMANDS.BET, handleBetCommand], [FUN_COMMANDS.DICE_DUEL, handleDiceDuelCommand]]) {
  test(`${command}: clique vinculado à proposta, destinatário, grupo e saldo atuais`, async () => {
    const scopeKey = command === FUN_COMMANDS.BET ? '120363111111111@g.us' : '120363222222222@g.us';
    for (const userJid of [a, b, c]) repository.addCoins({ userJid, scopeKey, amount: 100, reason: 'seed' });
    const balances = () => [a, b, c].map(jid => repository.getUserStats(jid, scopeKey).coins);
    const ctx = {
      scopeKey, gameService, casinoService, userJid: b, funConfig: { prefix: '!' },
      getContactDisplayName: jid => jid, reply: () => {},
    };
    async function challenge(userJid) {
      let menu;
      const { result } = await propose({
        ...ctx, userJid, args: ['20', 'cara'], mentionedJids: [b],
        replyActions: payload => { menu = payload; },
      });
      assert.equal(menu.ttlMs, BET_TTL_MS);
      assert.match(menu.text, /!aceitar/);
      assert.deepEqual(menu.buttons.map(x => x.command), ['!aceitar', '!recusar']);
      const challengeId = `${result.action.actionType}:${result.action.id}`;
      assert.ok(menu.buttons.every(x => x.actorJid === b && x.challengeId === challengeId));
      return challengeId;
    }
    const obsolete = await challenge(a);
    const first = await challenge(a);
    const second = await challenge(c);
    for (const overrides of [
      { challengeId: obsolete }, { userJid: c }, { scopeKey: 'other@g.us' },
      { effectiveRates: { disabledCommands: [command] } }, { challengeId: 'marry:1' },
    ]) {
      assert.equal((await handleAcceptCommand({ ...ctx, challengeId: first, ...overrides })).result, undefined);
      assert.deepEqual(balances(), [100, 100, 100]);
    }
    repository.addCoins({ userJid: b, scopeKey, amount: -95 });
    assert.equal((await handleAcceptCommand({ ...ctx, challengeId: first })).result, undefined);
    assert.deepEqual(balances(), [100, 5, 100]);
    repository.addCoins({ userJid: b, scopeKey, amount: 95 });
    const accepted = await handleAcceptCommand({ ...ctx, challengeId: first });
    assert.equal(accepted.result.ok, true);
    assert.equal(accepted.result.fromJid, a);
    const after = balances();
    assert.equal(after[2], 100);
    assert.equal(after[0] + after[1], 200);
    assert.equal((await handleAcceptCommand({ ...ctx, challengeId: first })).result, undefined);
    assert.equal((await handleDeclineCommand({ ...ctx, challengeId: obsolete })).result, undefined);
    assert.equal((await handleDeclineCommand({ ...ctx, challengeId: second })).result.fromJid, c);
    assert.deepEqual(balances(), after);
    assert.equal(gameService.peekIncoming(b, scopeKey), null);
    const expired = await challenge(a);
    actionRepository.purgeExpired(Date.now() + BET_TTL_MS + 100);
    assert.equal((await handleAcceptCommand({ ...ctx, challengeId: expired })).result, undefined);
    await challenge(c);
    assert.equal((await handleDeclineCommand(ctx)).result.fromJid, c);
  });
}
