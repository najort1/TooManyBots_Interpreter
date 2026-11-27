import { nameOf } from '../../utils/userLabel.js';

/**
 * Anuncia conquistas desbloqueadas de forma best-effort (nunca falha o comando principal).
 *
 * @param {object} params
 * @param {object} params.achievementService
 * @param {Array<object>} params.unlocked
 * @param {string} params.userJid
 * @param {(jid: string) => string} [params.getContactDisplayName]
 * @param {(text: string) => Promise<any>|any} params.reply
 * @param {object} [params.funConfig]
 * @returns {Promise<boolean>}
 */
export async function announceAchievements({
  achievementService,
  unlocked,
  userJid,
  getContactDisplayName,
  reply,
  funConfig = {},
} = {}) {
  try {
    if (!achievementService || !Array.isArray(unlocked) || !unlocked.length) return false;
    if (funConfig?.achievementsEnabled === false) return false;
    if (typeof reply !== 'function') return false;

    const label = nameOf(getContactDisplayName, userJid);
    const text = achievementService.formatAnnounce(unlocked, label);
    if (!text) return false;

    await reply(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Avalia um evento de conquista e anuncia caso haja novos desbloqueios (best-effort).
 *
 * @param {object} params
 * @param {object} params.achievementService
 * @param {string} params.userJid
 * @param {string} params.scopeKey
 * @param {string} params.event
 * @param {object} [params.ctx]
 * @param {object} [params.funConfig]
 * @param {(jid: string) => string} [params.getContactDisplayName]
 * @param {(text: string) => Promise<any>|any} params.reply
 * @param {number} [params.now]
 * @returns {Promise<Array<object>>}
 */
export async function checkAndAnnounce({
  achievementService,
  userJid,
  scopeKey,
  event,
  ctx = {},
  funConfig = {},
  getContactDisplayName,
  reply,
  now = Date.now(),
} = {}) {
  if (!achievementService || funConfig?.achievementsEnabled === false) return [];
  let unlocked = [];
  try {
    unlocked = achievementService.check(userJid, scopeKey, event, ctx, funConfig, now) || [];
  } catch {
    return [];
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
  return unlocked;
}
