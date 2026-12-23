/**
 * Servico de Desafio Diario do modulo fun.
 *
 * Responsabilidades:
 *  - Lancar um desafio aleatorio por dia em horario aleatorio (por escopo)
 *  - Processar expiracao anunciando resposta correta
 *  - Validar respostas (apenas primeiro acerto ganha)
 *  - Gerar dicas com cooldown progressivo
 *  - Votacao de skip (3 votos)
 *  - Recompensas ponderadas com multiplicador de velocidade
 *  - Ranking duplo (mais rapidos / mais vitorias)
 *  - Estatisticas para o jornal diario (getTodayStats)
 *
 * Tipos de desafio:
 *  - guess_game (adivinhe o jogo em 3 dicas) — LLM com fallback local
 *  - riddle (enigmas estaticos)
 *  - pokemon (Who's That Pokemon — imagem escurecida)
 */

import { RIDDLES } from './data/riddles.js';
import { FALLBACK_GAMES } from './data/guessGameFallback.js';
import { FALLBACK_MOVIES } from './data/moviesFallback.js';
import { FALLBACK_WHO_AM_I } from './data/whoAmIFallback.js';
import { generateMathPuzzle } from './data/mathPuzzleGenerator.js';
import { WORDS_POOL, scrambleWord } from './data/wordsFallback.js';
import { openaiChatComplete } from '../llm/openaiClient.js';
import { resolveZenEndpoint } from '../llm/zenEndpoint.js';
import { resolveZenTaskParams } from '../llm/zenTaskParams.js';
import { isLlmFeatureEnabled, resolveLlmModel } from '../llm/llmGovernance.js';
import { normalizeIdentityKey } from '../utils/identity.js';
import { runInTransaction, txRollback } from '../db/transaction.js';

const CHALLENGE_TYPES = [
  'guess_game',
  'riddle',
  'guess_movie_emoji',
  'who_am_i',
  'math_puzzle',
  'word_scramble',
  'pokemon',
  'who_said_it',
];
const LOCAL_CHALLENGE_TYPES = [
  'guess_game',
  'riddle',
  'guess_movie_emoji',
  'who_am_i',
  'math_puzzle',
  'word_scramble',
];
/** Tipo condicional: só entra no sorteio quando existe quote armazenada no escopo. */
const QUIZ_CHALLENGE_TYPE = 'who_said_it';
/** Janela de "quote recente" pro quiz: o jornal roda às 23:59, o desafio no dia seguinte. */
const QUIZ_QUOTE_MAX_AGE_MS = 36 * 60 * 60_000;
const MAX_HINTS = 3;
const HINT_COOLDOWN_DEFAULT_MS = 10 * 60 * 1000;
const POKEMON_FETCH_TIMEOUT_MS = 5000;

const POKEMON_TYPE_PT = Object.freeze({
  normal: 'normal', fire: 'fogo', water: 'água', electric: 'elétrico', grass: 'planta', ice: 'gelo',
  fighting: 'lutador', poison: 'venenoso', ground: 'terra', flying: 'voador', psychic: 'psíquico',
  bug: 'inseto', rock: 'pedra', ghost: 'fantasma', dragon: 'dragão', dark: 'sombrio', steel: 'aço', fairy: 'fada',
});
const POKEMON_HABITAT_PT = Object.freeze({
  cave: 'caverna', forest: 'floresta', grassland: 'campo', mountain: 'montanha', rare: 'habitat raro',
  rough_terrain: 'terreno acidentado', sea: 'mar', urban: 'cidade', waters_edge: 'beira d’água',
});
const POKEMON_COLOR_PT = Object.freeze({
  black: 'preto', blue: 'azul', brown: 'marrom', gray: 'cinza', green: 'verde', pink: 'rosa',
  purple: 'roxo', red: 'vermelho', white: 'branco', yellow: 'amarelo',
});

function translatePokemonType(value) {
  const key = String(value || '').trim().toLowerCase();
  return POKEMON_TYPE_PT[key] || '';
}

function translatePokemonHabitat(value) {
  const key = String(value || '').trim().toLowerCase();
  return POKEMON_HABITAT_PT[key] || '';
}

function translatePokemonColor(value) {
  const key = String(value || '').trim().toLowerCase();
  return POKEMON_COLOR_PT[key] || '';
}

function formatPokemonGeneration(value) {
  const roman = String(value || '').match(/generation-([ivxlcdm]+)/i)?.[1];
  return roman ? `Geração ${roman.toUpperCase()}` : '';
}

const REWARD_EMOJI = {
  boost_xp: '⭐',
  coins: '🪙',
  daily_bonus: '🎁',
  jackpot: '🎰',
};

const REWARD_LABEL = {
  boost_xp: 'Boost de XP',
  coins: 'Moedas',
  daily_bonus: 'Bonus de Daily',
  jackpot: 'Jackpot',
};

/* ---------- utilidades de normalizacao ---------- */

const ACCENTS = /[\u0300-\u036f]/g;

function stripAccents(s) {
  return String(s || '').normalize('NFD').replace(ACCENTS, '');
}

function normalizeAnswer(s) {
  return stripAccents(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseStrictIntAnswer(s) {
  const trimmed = String(s ?? '').trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const num = Number(trimmed);
  if (!Number.isSafeInteger(num)) return null;
  return num === 0 ? 0 : num;
}

export function deduplicateByCanonicalKey(universe) {
  const seen = new Set();
  const deduped = [];
  for (const item of Array.isArray(universe) ? universe : []) {
    const rawKey = item?.key || item?.game || item?.riddle || item?.name || item?.word || '';
    const key = normalizeAnswer(rawKey);
    if (!key) {
      deduped.push(item);
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }
  return deduped;
}

/** filtra ano/edicao/subtitulo: "Call of Duty: Modern Warfare II (2022)" -> "Call of Duty" */
function filterGameName(name) {
  let n = String(name || '').trim();
  n = n.replace(/\s*\(\d{4}\)\s*/g, '').trim();
  n = n.replace(/\s*:\s.*$/, '').trim();
  n = n.replace(/\s+—\s.*$/, '').trim();
  n = n.replace(/\s+-\s.*$/, '').trim();
  return n || String(name || '').trim();
}

/** distancia de Levenshtein O(n*m) */
function levenshteinDistance(a, b) {
  const A = String(a || '');
  const B = String(b || '');
  if (A === B) return 0;
  const n = A.length;
  const m = B.length;
  if (n === 0) return m;
  if (m === 0) return n;
  const prev = new Array(m + 1);
  const curr = new Array(m + 1);
  for (let j = 0; j <= m; j++) prev[j] = j;
  for (let i = 1; i <= n; i++) {
    curr[0] = i;
    for (let j = 1; j <= m; j++) {
      const cost = A.charCodeAt(i - 1) === B.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= m; j++) prev[j] = curr[j];
  }
  return prev[m];
}

function pickOne(arr, random) {
  const r = (random && typeof random === 'function') ? random() : Math.random();
  const list = Array.isArray(arr) ? arr : [];
  if (list.length === 0) return null;
  return list[Math.floor(r * list.length)];
}

function randomInt(min, max, random) {
  const lo = Math.floor(min);
  const hi = Math.floor(max);
  const r = (random && typeof random === 'function') ? random() : Math.random();
  return lo + Math.floor(r * (hi - lo + 1));
}

function dateStrFor(now) {
  const d = new Date(now);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function minutesOfDay(now) {
  const d = new Date(now);
  return d.getHours() * 60 + d.getMinutes();
}

function computeSpeedMultiplier(solveTimeSec, speedCfg) {
  const secs = Number(solveTimeSec) || 0;
  const fastMaxSec = (Number(speedCfg?.fast?.max) || 5) * 60;
  const medMaxSec = (Number(speedCfg?.medium?.max) || 15) * 60;
  const slowMaxSec = (Number(speedCfg?.slow?.max) || 30) * 60;
  if (secs <= fastMaxSec) return Number(speedCfg?.fast?.mult ?? 1.0);
  if (secs <= medMaxSec) return Number(speedCfg?.medium?.mult ?? 0.8);
  if (secs <= slowMaxSec) return Number(speedCfg?.slow?.mult ?? 0.6);
  return Number(speedCfg?.late?.mult ?? 0.4);
}

function formatDuration(ms) {
  if (!ms || ms <= 0) return '0s';
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m${rem > 0 ? ` ${rem}s` : ''}`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function formatSolveTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m} min${rem > 0 ? ` ${rem}s` : ''}`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

/* ---------- factory ---------- */

/**
 * @param {object} deps
 * @param {object} deps.repository        funDailyChallengeRepository
 * @param {object} deps.statsRepository    funStatsRepository (awardXp/addCoins)
 * @param {object} [deps.effectsRepository] funEffectsRepository (setTimedEffect)
 * @param {function} [deps.generateZen]   openai/zen generation
 * @param {function} [deps.generateOllama] ollama generation
 * @param {() => object} deps.getConfig   resolveFunConfig
 * @param {function} [deps.getContactDisplayName]
 * @param {object} [deps.getLogger]
 * @param {function} [deps.random]        fn() -> [0,1)
 */
export function createDailyChallengeService(deps = {}) {
  const repository = deps.repository;
  if (!repository) throw new Error('dailyChallengeService: repository obrigatorio');

  const statsRepository = deps.statsRepository;
  const effectsRepository = deps.effectsRepository;
  const quoteQuizRepository = deps.quoteQuizRepository || null;
  const groupMemoryService = deps.groupMemoryService || null;
  const generateZen = deps.generateZen || openaiChatComplete;
  const pokemonDataCache = new Map();
  const getConfig = deps.getConfig || (() => ({}));
  const getContactDisplayName = deps.getContactDisplayName || (() => 'alguem');
  /** Canoniza identidade (LID ↔ PN) na validação de menção do who_said_it. */
  const identityMap = deps.identityMap || null;
  const logger = deps.getLogger?.() || null;
  const random = deps.random || Math.random;
  const achievementService = deps.achievementService || null;

  const log = (...args) => {
    try {
      logger?.warn?.(...args);
    } catch { /* noop */ }
  };

  function cfg() {
    return getConfig() || {};
  }

  /* ---------- LLM helpers ---------- */

  async function tryLlmJson(taskName, system, userPrompt, scopeKey = '') {
    const c = cfg();
    const task = resolveZenTaskParams(taskName, c);
    const { baseUrl, apiKey } = resolveZenEndpoint(c);
    const model = resolveLlmModel(c, 'dailyChallenge');
    if (typeof generateZen !== 'function' || c.dailyChallengeEnabled === false || !isLlmFeatureEnabled(c, 'dailyChallenge')) return null;
    if (process.env.FUN_DISABLE_LIVE_LLM === '1' && generateZen === openaiChatComplete) return null;
    try {
      const raw = await generateZen({
        task: 'dailyChallenge',
        scopeKey: String(scopeKey || ''),
        baseUrl,
        model,
        system,
        prompt: userPrompt,
        timeoutMs: task.timeoutMs,
        maxTokens: task.maxTokens,
        temperature: task.temperature,
        apiKey,
        sendSamplingParams: c.zenSendSamplingParams === true,
        jsonMode: task.jsonMode,
        jsonOnly: task.jsonOnly,
      });
      if (!raw) return null;
      const text = String(raw).trim();
      const start = text.indexOf('{');
      const end = text.lastIndexOf('}');
      if (start < 0 || end <= start) return null;
      try {
        return JSON.parse(text.slice(start, end + 1));
      } catch {
        return null;
      }
    } catch (err) {
      log({ err: err?.message, task: task.task }, 'dailyChallenge llm json fail');
      return null;
    }
  }

  async function llmText(system, userPrompt, scopeKey = '') {
    const c = cfg();
    const task = resolveZenTaskParams('dailyhint', c);
    if (c.dailyChallengeEnabled === false || !isLlmFeatureEnabled(c, 'dailyChallenge') || typeof generateZen !== 'function') return null;
    if (process.env.FUN_DISABLE_LIVE_LLM === '1' && generateZen === openaiChatComplete) return null;
    const { baseUrl, apiKey } = resolveZenEndpoint(c);
    const model = resolveLlmModel(c, 'dailyChallenge');
    try {
      const raw = await generateZen({
        task: 'dailyChallenge',
        scopeKey: String(scopeKey || ''),
        baseUrl,
        model,
        system,
        prompt: userPrompt,
        timeoutMs: task.timeoutMs,
        maxTokens: task.maxTokens,
        temperature: task.temperature,
        apiKey,
        sendSamplingParams: c.zenSendSamplingParams === true,
      });
      const txt = raw ? String(raw).trim() : '';
      return txt || null;
    } catch (err) {
      log({ err: err?.message, task: task.task }, 'dailyChallenge llm text fail');
      return null;
    }
  }

  /* ---------- selecao de tipo (evita repetir o anterior) ---------- */

  /**
   * Predicate de elegibilidade por tipo. Tipos condicionais (who_said_it)
   * só entram no sorteio quando existe quote de jornal recente no escopo —
   * o filtro acontece no mecanismo de escolha, não como skip pós-hoc.
   */
  function isChallengeTypeEligible(type, scopeKey, now) {
    if (type !== QUIZ_CHALLENGE_TYPE) return true;
    if (!quoteQuizRepository?.getLatestQuote) return false;
    const ts = Number(now) || Date.now();
    try {
      const quote = quoteQuizRepository.getLatestQuote(scopeKey, {
        now: ts,
        sinceMs: ts - QUIZ_QUOTE_MAX_AGE_MS,
      });
      return Boolean(quote?.quoteText && quote?.authorJid);
    } catch {
      return false;
    }
  }

  function pickChallengeType(excludeType, scopeKey = '', now = Date.now()) {
    const pool = CHALLENGE_TYPES.filter((t) => t !== excludeType);
    const eligible = pool.filter((t) => isChallengeTypeEligible(t, scopeKey, now));
    if (eligible.length) return pickOne(eligible, random) || CHALLENGE_TYPES[0];
    // Nada de elegível além dos incondicionais: nunca sorteia tipo sem dados
    const unconditional = pool.filter((t) => t !== QUIZ_CHALLENGE_TYPE);
    return pickOne(unconditional, random) || CHALLENGE_TYPES[0];
  }

  /* ---------- dedup de conteudo ---------- */

  function pickNonRepeating(scopeKey, contentType, universe, memoryLimit) {
    const uniqueUniverse = deduplicateByCanonicalKey(universe);
    const recent = repository.getRecentContent
      ? repository.getRecentContent(scopeKey, contentType, memoryLimit || 30)
      : [];
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));
    const available = uniqueUniverse.filter((item) => {
      const key = normalizeAnswer(item.key || item.game || item.riddle || item.name || item.word || '');
      return !recentSet.has(key);
    });
    let pool = available;
    if (pool.length === 0) {
      const lastFew = new Set(recent.slice(0, Math.min(3, Math.max(1, uniqueUniverse.length - 1))).map(normalizeAnswer));
      const filtered = uniqueUniverse.filter((item) => {
        const key = normalizeAnswer(item.key || item.game || item.riddle || item.name || item.word || '');
        return !lastFew.has(key);
      });
      pool = filtered.length > 0 ? filtered : uniqueUniverse;
    }
    return pickOne(pool, random);
  }

  /* ---------- recompensas ---------- */

  function pickRewardType() {
    const c = cfg();
    const weights = c.dailyChallengeRewardWeights || {
      boost_xp: 40,
      coins: 35,
      daily_bonus: 20,
      jackpot: 5,
    };
    const total = Object.values(weights).reduce((a, b) => a + Number(b || 0), 0);
    if (total <= 0) return 'coins';
    let r = random() * total;
    for (const [type, w] of Object.entries(weights)) {
      r -= Number(w || 0);
      if (r < 0) return type;
    }
    return 'coins';
  }

  function planReward(rewardType, mult) {
    const c = cfg();
    const m = Math.max(0, Number(mult) || 0);
    if (rewardType === 'boost_xp') {
      const dur = Math.round((c.dailyChallengeRewardBoostXpDurationMs || 4 * 3600_000) * m);
      return {
        type: rewardType,
        dur,
        mult: m,
        value: 0,
        label: `${REWARD_LABEL.boost_xp} (${formatDuration(dur)})`,
      };
    }
    if (rewardType === 'coins') {
      const base = randomInt(
        c.dailyChallengeRewardCoinsMin ?? 20,
        c.dailyChallengeRewardCoinsMax ?? 50,
        random
      );
      const amount = Math.max(1, Math.round(base * m));
      return {
        type: rewardType,
        amount,
        value: amount,
        label: `${amount} moedas`,
      };
    }
    if (rewardType === 'daily_bonus') {
      const extraBase = Math.max(0.25, (Number(c.dailyChallengeRewardDailyBonusMultiplier) || 2) - 1);
      const bonusMult = Math.max(1.1, Number((1 + extraBase * m).toFixed(2)));
      return {
        type: rewardType,
        bonusMult,
        value: 0,
        label: `${REWARD_LABEL.daily_bonus} (x${bonusMult.toFixed(2)})`,
      };
    }
    if (rewardType === 'jackpot') {
      const amount = Number(c.dailyChallengeRewardJackpotAmount) || 100;
      return {
        type: rewardType,
        amount,
        value: amount,
        label: `${REWARD_EMOJI.jackpot} Jackpot! ${amount} moedas`,
      };
    }
    return { type: rewardType, value: 0, label: REWARD_LABEL[rewardType] || rewardType };
  }

  function applyPlannedReward(userJid, scopeKey, plan, now = Date.now()) {
    if (plan.type === 'boost_xp') {
      if (effectsRepository?.setTimedEffect) {
        effectsRepository.setTimedEffect({
          userJid,
          scopeKey,
          effectKey: 'xp_boost',
          durationMs: plan.dur,
          payload: { source: 'daily_challenge', mult: plan.mult },
          now,
        });
      }
      return plan;
    }
    if (plan.type === 'coins') {
      if (statsRepository?.addCoins) {
        const res = statsRepository.addCoins({
          userJid,
          scopeKey,
          amount: plan.amount,
          reason: 'daily_challenge',
          now,
        });
        if (!res?.ok) {
          throw new Error('reward-credit-failed');
        }
      }
      return plan;
    }
    if (plan.type === 'daily_bonus') {
      if (effectsRepository?.setTimedEffect) {
        effectsRepository.setTimedEffect({
          userJid,
          scopeKey,
          effectKey: 'daily_bonus',
          durationMs: 36 * 3600_000,
          payload: { multiplier: plan.bonusMult, source: 'daily_challenge' },
          now,
        });
      }
      return plan;
    }
    if (plan.type === 'jackpot') {
      if (statsRepository?.addCoins) {
        const res = statsRepository.addCoins({
          userJid,
          scopeKey,
          amount: plan.amount,
          reason: 'daily_challenge_jackpot',
          now,
        });
        if (!res?.ok) {
          throw new Error('reward-credit-failed');
        }
      }
      return plan;
    }
    return plan;
  }

  /* ---------- agendamento diario ---------- */

  function scheduleToday(scopeKey, now) {
    const c = cfg();
    const startH = Number(c.dailyChallengeStartHour ?? 8);
    const endH = Number(c.dailyChallengeEndHour ?? 20);
    const lo = Math.max(0, Math.min(23, startH)) * 60;
    const hi = Math.max(lo + 30, Math.min(24 * 60 - 1, endH * 60));
    const target = randomInt(lo, hi, random);
    const ds = dateStrFor(now);
    repository.setLaunchSchedule(scopeKey, ds, target);
    return target;
  }

  /* ---------- lancamento ---------- */

  /**
   * Tenta lancar o desafio de hoje se for a hora certa.
   */
  async function tryLaunchToday({ scopeKey, now, sendText, sendImage, sharp }) {
    const c = cfg();
    if (c.dailyChallengeEnabled === false) return { ok: false, reason: 'disabled' };
    if (!scopeKey) return { ok: false, reason: 'no-scope' };

    const ds = dateStrFor(now);
    let sched = repository.getLaunchSchedule(scopeKey, ds);
    if (!sched) {
      scheduleToday(scopeKey, now);
      sched = repository.getLaunchSchedule(scopeKey, ds);
    }
    if (!sched || sched.launched) return { ok: false, reason: 'already-launched' };

    const existing = repository.getActiveChallenge(scopeKey);
    if (existing) {
      if (existing.launchPublishedAt === 0) {
        const result = await retryPendingLaunch({ scopeKey, challenge: existing, now, sendText, sendImage, sharp });
        if (result.ok) repository.markScheduleLaunched(scopeKey, ds);
        return result;
      }
      return { ok: false, reason: 'exists' };
    }

    const minutesNow = minutesOfDay(now);
    if (minutesNow < sched.targetMinute) return { ok: false, reason: 'not-window' };

    const type = pickChallengeType(null, scopeKey, now);
    let result = await launchChallenge({
      scopeKey,
      type,
      now,
      sendText,
      sendImage,
      sharp,
    });
    if (!result?.ok && type === 'pokemon' && !result?.challenge?.id) {
      for (const localType of LOCAL_CHALLENGE_TYPES) {
        result = await launchChallenge({
          scopeKey,
          type: localType,
          now,
          sendText,
          sendImage,
          sharp,
        });
        if (result?.ok) break;
      }
    }
    if (result?.ok) {
      repository.markScheduleLaunched(scopeKey, ds);
    }
    return result;
  }

  async function launchChallenge({ scopeKey, type, now, sendText, sendImage, sharp }) {
    const c = cfg();
    const duration = Number(c.dailyChallengeDurationMs) || 4 * 3600_000;
    const launchedAt = Number(now) || Date.now();
    const expiresAt = launchedAt + duration;
    const ds = dateStrFor(launchedAt);

    let payload = null;
    if (type === 'guess_game') {
      payload = await launchGuessGame(scopeKey, now);
    } else if (type === 'riddle') {
      payload = await launchRiddle(scopeKey, now);
    } else if (type === 'pokemon') {
      payload = await launchPokemon(scopeKey, now, sendImage, sharp);
    } else if (type === 'guess_movie_emoji') {
      payload = await launchGuessMovie(scopeKey, now);
    } else if (type === 'who_am_i') {
      payload = await launchWhoAmI(scopeKey, now);
    } else if (type === 'math_puzzle') {
      payload = await launchMathPuzzle(scopeKey, now);
    } else if (type === 'word_scramble') {
      payload = await launchWordScramble(scopeKey, now);
    } else if (type === 'who_said_it') {
      payload = await launchWhoSaidIt(scopeKey, now);
    } else {
      return { ok: false, reason: 'unknown-type' };
    }
    if (!payload) return { ok: false, reason: 'launch-failed' };

    const answer = payload.answer;
    const data = payload.data || {};
    const id = repository.createChallenge({
      scopeKey,
      type,
      data,
      answer,
      launchedAt,
      expiresAt,
      dateStr: ds,
    });
    if (!id) return { ok: false, reason: 'insert-failed' };

    const challenge = repository.getActiveChallenge(scopeKey);
    const published = await publishLaunchMessage({
      scopeKey,
      type,
      ch: challenge,
      payload,
      expiresAt,
      sendText,
      sendImage,
      image: payload.image || null,
    });
    if (!published.ok) {
      log({ scopeKey, challengeId: id, type, channel: published.channel || null, reason: published.reason }, 'dailyChallenge launch publish failed');
      return { ok: false, reason: 'publish-failed', challenge: { id, type, challengeType: type } };
    }
    repository.markLaunchPublished(id, launchedAt, expiresAt);
    recordPublishedLaunch(challenge, payload, launchedAt);
    return { ok: true, challenge: { id, type, challengeType: type } };
  }

  /* ---------- Guess the Game ---------- */

  function fallbackGameDiversity(recentGames = []) {
    const labels = new Set();
    for (const value of recentGames || []) {
      const game = FALLBACK_GAMES.find((entry) => normalizeAnswer(entry.game) === normalizeAnswer(value));
      if (!game) continue;
      const hints = Array.isArray(game.hints) ? game.hints.join(' ').toLowerCase() : '';
      if (/rpg|dungeon|aventura|herói|heroi/.test(hints)) labels.add('RPG/aventura');
      if (/corrida|carro|velocidade/.test(hints)) labels.add('corrida');
      if (/luta|combate|fatalit/.test(hints)) labels.add('luta');
      if (/puzzle|enigma|cartas/.test(hints)) labels.add('puzzle/cartas');
      if (/terror|horror|assombrad/.test(hints)) labels.add('terror');
      if (/tabuleiro|meeple|cartas/.test(hints)) labels.add('tabuleiro');
      if (/arcade|fliperama/.test(hints)) labels.add('arcade');
      if (/mobile|celular/.test(hints)) labels.add('mobile');
      if (/pc|computador|steam/.test(hints)) labels.add('PC');
      if (/xbox|playstation|nintendo|game boy|console/.test(hints)) labels.add('console');
    }
    return [...labels].slice(0, 8);
  }

  async function tryLlmGuessGame(scopeKey, recentGames = []) {
    const recentList = Array.isArray(recentGames) ? recentGames.slice(0, 200) : [];
    const recentTxt = recentList.length
      ? `\n\nNUNCA repita um jogo desta lista de recentes (normalize sem acentos/maiúsculas):\n${recentList.map((g) => `  - ${g}`).join('\n')}\n`
      : '';
    const diversity = fallbackGameDiversity(recentList);
    const diversityTxt = diversity.length
      ? `\nGêneros/plataformas reconhecidos entre os recentes: ${diversity.join(', ')}. Escolha outro universo quando possível.\n`
      : '';
    const system =
      'Voce e um curador de jogos para um desafio diário de WhatsApp em português brasileiro. ' +
      'Gere UM jogo (eletrônico, de tabuleiro, indie, retrô, AAA, cult, brasileiro ou nicho). ' +
      'REQUSITOS DE VARIEDADE:' +
      '  - Fuja dos óbvios (Minecraft, Fortnite, Call of Duty, GTA, FIFA, Free Fire) salvo raríssima exceção.' +
      '  - Varie o gênero (RPG, plataforma, puzzle, corrida, luta, simulador, estratégia, party, survival, horror, metroidvania, roguelike, visual novel).' +
      '  - Varie a plataforma (PC, console, mobile, arcade, tabletop).' +
      '  - Varie a época (anos 80, 90, 2000, 2010, 2020).' +
      '  - Inclua indies, cult, e jogos brasileiros quando possível.' +
      '  - Seja criativo: jogos incomuns, pouco conhecidos e aclamados pela crítica são BEM-VINDOS.' +
      'REGRAS TÉCNICAS:' +
      '  - O campo "game" deve conter o nome PRINCIPAL (sem ano, sem subtitulo).' +
      '  - O campo "aliases" deve listar 2-5 formas alternativas como os brasileiros chamam.' +
      '  - hint1: sutil; hint2: media; hint3: obvia.' +
      '  - NUNCA inclua o nome do jogo nas dicas.' +
      'Responda APENAS no formato JSON:' +
      ' {"game":"Nome","aliases":["a1","a2"],"hints":["h1","h2","h3"]}' + recentTxt + diversityTxt;
    const user = 'Gere um jogo variado e criativo agora. Evite o óbvio.';
    return tryLlmJson('dailyguess', system, user);
  }

  async function tryLlmRiddle(scopeKey, recentRiddles = []) {
    const recentList = Array.isArray(recentRiddles) ? recentRiddles.slice(0, 200) : [];
    const recentTxt = recentList.length
      ? `\n\nNUNCA repita um enigma desta lista de recentes (normalize sem acentos/pontuação/maiúsculas):\n${recentList.map((r) => `  - ${r}`).join('\n')}\n`
      : '';
    const system =
      'Voce e um criador de enigmas para WhatsApp. Gere UM enigma curto e inteligente em portugues brasileiro. ' +
      'REGRAS: o campo "riddle" deve conter o enigma completo, pronto para ser enviado ao grupo. ' +
      'O campo "answers" deve conter de 1 a 3 respostas aceitas em minusculo, incluindo variacoes comuns. ' +
      'O enigma NAO pode conter a resposta literal, partes obvias da resposta, nem entregar a resposta de forma direta. ' +
      'Evite repetir enigmas muito classicos de forma identica; varie o estilo e o objeto. ' +
      'Responda APENAS no formato JSON: ' +
      '{"riddle":"O que e, o que e?...","answers":["resposta1","resposta2"]}' + recentTxt;
    const user = 'Gere um enigma popular, claro e respondível agora.';
    return tryLlmJson('dailyguess', system, user);
  }

  async function launchGuessGame(scopeKey, now) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.game || 150;
    const recent = repository.getRecentContent(scopeKey, 'game', memoryLimit);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    const llmGame = await tryLlmGuessGame(scopeKey, recent);
    let game = null;
    if (llmGame?.game) {
      const filtered = filterGameName(llmGame.game);
      const filteredNorm = normalizeAnswer(filtered);
      /* Se o LLM retornar um jogo que já saiu recentemente, tenta uma 2a chamada
         antes de cair no fallback local — evita repetição imediata. */
      let candidate = { game: filtered, aliases: (llmGame.aliases || []).map((a) => filterGameName(a) || a).filter(Boolean), hints: Array.isArray(llmGame.hints) ? llmGame.hints.slice(0, MAX_HINTS) : [] };
      if (recentSet.has(filteredNorm)) {
        const retry = await tryLlmGuessGame(scopeKey, recent);
        if (retry?.game) {
          const rNorm = normalizeAnswer(filterGameName(retry.game));
          if (!recentSet.has(rNorm)) {
            candidate = {
              game: filterGameName(retry.game),
              aliases: (retry.aliases || []).map((a) => filterGameName(a) || a).filter(Boolean),
              hints: Array.isArray(retry.hints) ? retry.hints.slice(0, MAX_HINTS) : [],
            };
          }
        }
      }
      game = candidate;
    }
    if (!game || !game.game || recentSet.has(normalizeAnswer(game.game))) {
      const pick = pickNonRepeating(
        scopeKey,
        'game',
        FALLBACK_GAMES.map((g) => ({ ...g, key: g.game })),
        memoryLimit
      );
      if (!pick) return null;
      game = {
        game: pick.game,
        aliases: pick.aliases || [pick.game],
        hints: pick.hints || [],
      };
    }

    const aliases = Array.from(
      new Set([game.game, ...(game.aliases || [])].map(normalizeAnswer).filter(Boolean))
    );
    const answer = normalizeAnswer(game.game);
    const data = {
      game: game.game,
      aliases,
      hints: (game.hints || []).slice(0, MAX_HINTS),
    };

    return {
      answer,
      data,
      recordContent: () => repository.recordContent(scopeKey, 'game', answer),
      kind: 'guess_game',
      title: 'DESAFIO DO DIA — ADIVINHE O JOGO',
      header: '🎯',
      instructions: '3 dicas. Acerte o jogo!',
    };
  }

  /* ---------- Riddle ---------- */

  async function launchRiddle(scopeKey, now) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.riddle || 150;
    const recent = repository.getRecentContent(scopeKey, 'riddle', memoryLimit);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    const llmRiddle = await tryLlmRiddle(scopeKey, recent);
    let riddle = null;
    if (llmRiddle?.riddle) {
      const answers = Array.isArray(llmRiddle.answers)
        ? llmRiddle.answers.map(normalizeAnswer).filter(Boolean)
        : [];
      const riddleNorm = normalizeAnswer(llmRiddle.riddle);
      if (answers.length > 0) {
        let candidate = {
          riddle: String(llmRiddle.riddle || '').trim(),
          answers,
        };
        if (recentSet.has(riddleNorm)) {
          const retry = await tryLlmRiddle(scopeKey, recent);
          if (retry?.riddle) {
            const retryNorm = normalizeAnswer(retry.riddle);
            const retryAnswers = Array.isArray(retry.answers)
              ? retry.answers.map(normalizeAnswer).filter(Boolean)
              : [];
            if (!recentSet.has(retryNorm) && retryAnswers.length > 0) {
              candidate = {
                riddle: String(retry.riddle || '').trim(),
                answers: retryAnswers,
              };
            }
          }
        }
        riddle = candidate;
      }
    }
    if (!riddle || !riddle.riddle || recentSet.has(normalizeAnswer(riddle.riddle))) {
      const pick = pickNonRepeating(
        scopeKey,
        'riddle',
        RIDDLES.map((r) => ({ ...r, key: normalizeAnswer(r.riddle) })),
        memoryLimit
      );
      if (!pick) return null;
      riddle = {
        riddle: pick.riddle,
        answers: (pick.answers || []).map(normalizeAnswer).filter(Boolean),
      };
    }
    const answer = riddle.answers[0] || '';
    const data = { riddle: riddle.riddle, answers: riddle.answers };

    return {
      answer,
      data,
      recordContent: () =>
        repository.recordContent(scopeKey, 'riddle', normalizeAnswer(riddle.riddle || '')),
      kind: 'riddle',
      title: 'DESAFIO DO DIA — ENIGMA',
      header: '🧩',
      instructions: 'Resolva o enigma!',
    };
  }

  /* ---------- Cine Emoji (guess_movie_emoji) ---------- */

  async function tryLlmGuessMovie(scopeKey, recentMovies = []) {
    const recentList = Array.isArray(recentMovies) ? recentMovies.slice(0, 200) : [];
    const recentTxt = recentList.length
      ? `\n\nNUNCA repita um filme desta lista de recentes (normalize sem acentos/maiúsculas):\n${recentList.map((m) => `  - ${m}`).join('\n')}\n`
      : '';
    const system =
      'Voce e um curador de cinema para um desafio diário de WhatsApp em português brasileiro. ' +
      'Gere UM filme ou série muito famoso e reconhecível para adivinhar por emojis. ' +
      'REGRAS:\n' +
      '  - O campo "movie" deve conter o título mais popular no Brasil.\n' +
      '  - O campo "aliases" deve conter 2-4 títulos alternativos (incluindo título original em inglês se houver).\n' +
      '  - O campo "emojis" deve conter de 4 a 6 emojis que resumam cenas, personagens ou a trama.\n' +
      '  - O campo "synopsis" deve conter uma frase curta e enigmática sem dizer nomes dos personagens.\n' +
      '  - O campo "hints" deve ter exatamente 3 dicas: hint1 (década e gênero), hint2 (citação famosa ou ator/diretor), hint3 (forca com tamanho ou curiosidade reveladora).\n' +
      '  - NUNCA inclua o título nas dicas ou na sinopse.\n' +
      'Responda APENAS no formato JSON: ' +
      '{"movie":"Nome","aliases":["a1","a2"],"emojis":"🚢 🧊 💔","synopsis":"Frase...","hints":["h1","h2","h3"]}' + recentTxt;
    const user = 'Gere um filme clássico ou grande sucesso agora. Seja criativo nos emojis.';
    return tryLlmJson('dailyguess', system, user);
  }

  async function launchGuessMovie(scopeKey, now) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.movie || 150;
    const recent = repository.getRecentContent(scopeKey, 'movie', memoryLimit);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    const llmMovie = await tryLlmGuessMovie(scopeKey, recent);
    let movie = null;
    if (llmMovie?.movie) {
      const filtered = filterGameName(llmMovie.movie);
      const filteredNorm = normalizeAnswer(filtered);
      if (!recentSet.has(filteredNorm)) {
        movie = {
          movie: filtered,
          aliases: (llmMovie.aliases || []).map(filterGameName).filter(Boolean),
          emojis: String(llmMovie.emojis || '🎬 🍿 🎥').trim(),
          synopsis: String(llmMovie.synopsis || '').trim(),
          hints: Array.isArray(llmMovie.hints) ? llmMovie.hints.slice(0, MAX_HINTS) : [],
        };
      }
    }

    if (!movie || !movie.movie) {
      const pick = pickNonRepeating(
        scopeKey,
        'movie',
        FALLBACK_MOVIES.map((m) => ({ ...m, key: m.movie })),
        memoryLimit
      );
      if (!pick) return null;
      movie = {
        movie: pick.movie,
        aliases: pick.aliases || [pick.movie],
        emojis: pick.emojis || '🎬 🍿 🎥',
        synopsis: pick.synopsis || '',
        hints: pick.hints || [],
      };
    }

    const aliases = Array.from(
      new Set([movie.movie, ...(movie.aliases || [])].map(normalizeAnswer).filter(Boolean))
    );
    const answer = normalizeAnswer(movie.movie);
    const data = {
      movie: movie.movie,
      aliases,
      emojis: movie.emojis,
      synopsis: movie.synopsis,
      hints: (movie.hints || []).slice(0, MAX_HINTS),
    };

    return {
      answer,
      data,
      recordContent: () => repository.recordContent(scopeKey, 'movie', answer),
      kind: 'guess_movie_emoji',
      title: 'DESAFIO DO DIA — CINE EMOJI',
      header: '🎬',
      instructions: 'Adivinhe o filme pelos emojis!',
    };
  }

  /* ---------- Quem Sou Eu? (who_am_i) ---------- */

  const WHO_AM_I_CATEGORIES = [
    'cientistas, físicos, químicos, matemáticos, astrônomos e inventores geniais',
    'atletas lendários e multicampeões mundiais/olímpicos (futebol, automobilismo, basquete, atletismo, ginástica, tênis, boxe, natação, judô, vôlei)',
    'músicos revolucionários, cantores e compositores clássicos ou do rock/pop/jazz/blues/MPB/samba',
    'grandes líderes históricos, reis, rainhas, imperadores, diplomatas e estrategistas marcantes',
    'escritores aclamados, romancistas, poetas, dramaturgos e filósofos que moldaram o pensamento humano',
    'artistas plásticos, pintores revolucionários, escultores e arquitetos icônicos',
    'ícones do cinema clássico ou moderno, diretores aclamados, cineastas e pioneiros audiovisuais',
    'grandes heróis, pioneiros, exploradores e personalidades célebres da história e cultura do Brasil',
  ];

  const WHO_AM_I_ERAS = [
    'Antiguidade clássica, Grécia/Roma Antiga, Egito ou Idade Média',
    'Renascimento cultural, Grandes Navegações ou Era do Iluminismo',
    'Século XIX (Revolução Científica, Era Vitoriana, Romantismo, Impérios)',
    'Início e meados do Século XX (anos 1900 a 1950, grandes transformações mundiais)',
    'Segunda metade do Século XX (anos 1960 a 1990, efervescência cultural e científica)',
    'Final do Século XX e Século XXI contemporâneo',
  ];

  const WHO_AM_I_REGIONS = [
    'Brasil (ícone nacional da nossa história, cultura, arte, ciência ou esporte)',
    'América Latina (grandes personalidades marcantes de nossos vizinhos)',
    'Europa Ocidental, Oriental ou Nórdica',
    'Ásia ou Oriente Médio (Japão, China, Índia, etc.)',
    'África (grandes líderes, inventores, ativistas ou figuras históricas)',
    'América do Norte',
  ];

  async function tryLlmWhoAmI(scopeKey, recentPeople = [], category = '', era = '', region = '') {
    const recentList = Array.isArray(recentPeople) ? recentPeople.slice(0, 200) : [];
    const recentTxt = recentList.length
      ? `\n\nNUNCA repita nenhuma das seguintes ${recentList.length} personalidades que já saíram em desafios recentes no bot:\n${recentList.map((p) => `  - ${p}`).join('\n')}\n`
      : '';
    const angleDirectives = [
      category ? `CATEGORIA/ÁREA: ${category}` : '',
      era ? `ÉPOCA HISTÓRICA PREFERENCIAL: ${era}` : '',
      region ? `REGIÃO/ORIGEM: ${region}` : '',
    ].filter(Boolean).join('\n');

    const system =
      'Voce e o mestre erudito de um jogo "Quem Sou Eu?" no WhatsApp em português brasileiro. ' +
      'Gere UMA personalidade histórica, esportista, cientista, artista, líder ou figura célebre mundial ou brasileira.\n\n' +
      'DIRETIVAS CRÍTICAS DE ORIGINALIDADE & ANTI-CLICHÊ:\n' +
      '  - O teto de contexto deste bot é amplo (32k). Use a vasta cultura e história da humanidade!\n' +
      '  - PROIBIDO escolher clichês rasos de escola primária (como Pelé, Ayrton Senna, Albert Einstein, Santos Dumont, Leonardo da Vinci, Cleópatra, Isaac Newton, Machado de Assis, Napoleão, Beethoven) a não ser que estritamente solicitado.\n' +
      '  - Escolha figuras fascinantes e respeitadas que qualquer pessoa com cultura geral reconhecerá ao ouvir as dicas, mas que não venham como a primeira resposta óbvia e repetitiva.\n' +
      (angleDirectives ? `\nDIRETRIZES DESTA RODADA:\n${angleDirectives}\n` : '') +
      '\nREGRAS DE FORMATAÇÃO (JSON ESTRITO):\n' +
      '  - "name": Nome principal e mais reconhecível da personalidade.\n' +
      '  - "aliases": Array com 2-5 formas alternativas, apelidos consagrados ou grafias comuns.\n' +
      '  - "intro": Enigma envolvente em 1ª PESSOA ("Eu...") poético e marcante, sem citar o nome ou trechos óbvios da resposta.\n' +
      '  - "hints": Array com exatamente 3 dicas progressivas:\n' +
      '      * hint1 (sutil): época, área de atuação e contexto histórico;\n' +
      '      * hint2 (média): maior feito, obra-prima, descoberta ou conquista memorável;\n' +
      '      * hint3 (reveladora): iniciais, local de nascimento/morte ou curiosidade icônica que fecha o enigma.\n' +
      '  - NUNCA inclua o nome da personalidade nas dicas ou no intro.\n' +
      'Responda APENAS no formato JSON:\n' +
      '{"name":"Nome","aliases":["a1","a2"],"intro":"Em primeira pessoa...","hints":["h1","h2","h3"]}' + recentTxt;

    const user = category
      ? `Gere uma personalidade inesquecível do universo de: ${category} (${era || 'qualquer época'}, ${region || 'qualquer região'}). Seja criativo e fuja dos clichês.`
      : 'Gere uma personalidade fascinante, amplamente reconhecível e criativa agora.';
    return tryLlmJson('dailyguess', system, user);
  }

  async function launchWhoAmI(scopeKey, now) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.person || 200;
    const recent = repository.getRecentContent
      ? repository.getRecentContent(scopeKey, 'person', memoryLimit)
      : [];
    const recentGlobal = repository.getRecentContentGlobal
      ? repository.getRecentContentGlobal('person', memoryLimit)
      : [];
    const promptRecent = Array.from(new Set([...recent, ...recentGlobal])).slice(0, 200);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    const cat1 = pickOne(WHO_AM_I_CATEGORIES, random) || '';
    const era1 = pickOne(WHO_AM_I_ERAS, random) || '';
    const reg1 = pickOne(WHO_AM_I_REGIONS, random) || '';
    let llmPerson = await tryLlmWhoAmI(scopeKey, promptRecent, cat1, era1, reg1);
    let person = null;

    if (llmPerson?.name) {
      const filtered = String(llmPerson.name).trim();
      const filteredNorm = normalizeAnswer(filtered);
      if (!recentSet.has(filteredNorm)) {
        person = {
          name: filtered,
          aliases: (llmPerson.aliases || []).map((a) => String(a).trim()).filter(Boolean),
          intro: String(llmPerson.intro || '').trim(),
          hints: Array.isArray(llmPerson.hints) ? llmPerson.hints.slice(0, MAX_HINTS) : [],
        };
      } else {
        // Retry de LLM com outra categoria e época em caso de colisão
        const otherCats = WHO_AM_I_CATEGORIES.filter((c) => c !== cat1);
        const cat2 = pickOne(otherCats, random) || '';
        const era2 = pickOne(WHO_AM_I_ERAS, random) || '';
        const reg2 = pickOne(WHO_AM_I_REGIONS, random) || '';
        const retryPerson = await tryLlmWhoAmI(scopeKey, promptRecent, cat2, era2, reg2);
        if (retryPerson?.name) {
          const retryFiltered = String(retryPerson.name).trim();
          const retryNorm = normalizeAnswer(retryFiltered);
          if (!recentSet.has(retryNorm)) {
            person = {
              name: retryFiltered,
              aliases: (retryPerson.aliases || []).map((a) => String(a).trim()).filter(Boolean),
              intro: String(retryPerson.intro || '').trim(),
              hints: Array.isArray(retryPerson.hints) ? retryPerson.hints.slice(0, MAX_HINTS) : [],
            };
          }
        }
      }
    }

    if (!person || !person.name) {
      const pick = pickNonRepeating(
        scopeKey,
        'person',
        FALLBACK_WHO_AM_I.map((p) => ({ ...p, key: p.name })),
        memoryLimit
      );
      if (!pick) return null;
      person = {
        name: pick.name,
        aliases: pick.aliases || [pick.name],
        intro: pick.intro || '',
        hints: pick.hints || [],
      };
    }

    const aliases = Array.from(
      new Set([person.name, ...(person.aliases || [])].map(normalizeAnswer).filter(Boolean))
    );
    const answer = normalizeAnswer(person.name);
    const data = {
      name: person.name,
      aliases,
      intro: person.intro,
      hints: (person.hints || []).slice(0, MAX_HINTS),
    };

    return {
      answer,
      data,
      recordContent: () => repository.recordContent(scopeKey, 'person', answer),
      kind: 'who_am_i',
      title: 'DESAFIO DO DIA — QUEM SOU EU?',
      header: '👤',
      instructions: 'Descubra a personalidade misteriosa!',
    };
  }

  /* ---------- Quem disse essa frase? (who_said_it — quote do jornal) ---------- */

  /**
   * Lança o quiz com a última quote do jornal (janela ~36h). Sem quote
   * armazenada devolve null e o mecanismo de escolha nem ofereceria o tipo.
   * Validação espelha who_am_i: match do nome de exibição do autor ou
   * menção (@) ao autor em /responder.
   */
  function launchWhoSaidIt(scopeKey, now) {
    const ts = Number(now) || Date.now();
    let quote = null;
    try {
      quote = quoteQuizRepository?.getLatestQuote?.(scopeKey, {
        now: ts,
        sinceMs: ts - QUIZ_QUOTE_MAX_AGE_MS,
      }) || null;
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge who_said_it quote lookup fail');
      return null;
    }
    if (!quote?.quoteText || !quote?.authorJid) return null;

    const resolvedName = String(getContactDisplayName(quote.authorJid) || '').trim();
    const authorName = resolvedName || quote.authorName || String(quote.authorJid).split('@')[0] || 'alguém';
    const firstName = authorName.split(/\s+/)[0] || authorName;
    const answer = normalizeAnswer(authorName);
    const aliases = Array.from(
      new Set([authorName, firstName, quote.authorName || ''].map(normalizeAnswer).filter(Boolean))
    );
    const initials = authorName
      .split(/\s+/)
      .map((part) => part.charAt(0).toUpperCase())
      .filter(Boolean)
      .join('');

    const data = {
      quoteText: String(quote.quoteText),
      authorJid: String(quote.authorJid),
      authorName,
      dayKey: String(quote.dayKey || ''),
      aliases,
      hints: [
        'A frase saiu na edição de ontem do The Group Times, dita por alguém que participou do dia.',
        `O nome da pessoa começa com “${firstName.charAt(0).toUpperCase()}” e tem ${firstName.length} letras.`,
        initials ? `Iniciais do nome: ${initials}.` : 'Pensa em quem mais roubou a cena ontem.',
      ].slice(0, MAX_HINTS),
    };

    return {
      answer,
      data,
      recordContent: () => {},
      kind: 'who_said_it',
      title: 'QUIZ DO TIMES — QUEM DISSE ESSA FRASE?',
      header: '🧾',
      instructions: 'Descubra quem disse a frase do jornal de ontem!',
    };
  }

  /**
   * who_said_it: aceita a menção (@) direta ao autor da frase, além do nome.
   * LID e PN têm numerações diferentes — canoniza AMBOS os lados pelo
   * identityMap (mesmo mecanismo do resolveVoteTarget do QMP) antes de
   * comparar a parte local; sem mapa injetado, cai no compare cru por local.
   */
  function canonicalMentionLocal(jid) {
    const raw = String(jid || '').trim();
    if (!raw) return '';
    let canonical = raw;
    try {
      canonical = identityMap?.resolve?.(raw) || raw;
    } catch {
      canonical = raw;
    }
    return normalizeIdentityKey(canonical).toLowerCase();
  }

  function isWhoSaidItMention(challenge, mentionedJids = []) {
    const authorLocal = canonicalMentionLocal(challenge?.challengeData?.authorJid);
    if (!authorLocal || !Array.isArray(mentionedJids)) return false;
    return mentionedJids.some((jid) => {
      const local = canonicalMentionLocal(jid);
      return local && local === authorLocal;
    });
  }

  /* ---------- Enigma Matemático (math_puzzle) ---------- */

  async function launchMathPuzzle(scopeKey, now) {
    const puzzle = generateMathPuzzle(random);
    const answer = String(puzzle.answer ?? '').trim();
    const data = {
      problemText: puzzle.problemText,
      hints: puzzle.hints,
      answer: puzzle.answer,
    };

    return {
      answer,
      data,
      recordContent: () => {},
      kind: 'math_puzzle',
      title: 'DESAFIO DO DIA — EQUAÇÃO LÓGICA',
      header: '🧮',
      instructions: 'Resolva a equação e digite o número!',
    };
  }

  /* ---------- Anagrama / Palavra Embaralhada (word_scramble) ---------- */

  const WORD_SCRAMBLE_THEMES = [
    '🍕 Culinária & Gastronomia (pratos típicos, sobremesas, ingredientes marcantes e culinária do mundo)',
    '🦁 Animais Fascinantes (mamíferos, aves, répteis, vida marinha e criaturas exóticas)',
    '🪐 Astronomia & Cosmos (estrelas, nebulosas, corpos celestes e fenômenos espaciais)',
    '💻 Tecnologia & Invenções (computação, engenharia, inovação e conceitos digitais)',
    '🔬 Ciência & Natureza (fenômenos físicos, químicos, biológicos e geológicos)',
    '🇧🇷 Cultura Brasileira (folclore, ritmos, instrumentos, festas e tradições)',
    '🏛️ Mitologia & Civilizações Antigas (monumentos, deuses, criaturas e lendas)',
    '🎸 Música & Artes (instrumentos, movimentos artísticos, cinema e literatura)',
    '⚽ Esportes & Aventura (modalidades olímpicas, esportes radicais e atletismo)',
    '🌍 Geografia & Paisagens (acidentes geográficos, relevo, ilhas e ecossistemas)',
    '🏺 Objetos & Relíquias Curiosas (ferramentas históricas, artefatos e utensílios)',
  ];

  async function tryLlmWordScramble(scopeKey, recentWords = [], theme = '') {
    const recentList = Array.isArray(recentWords) ? recentWords.slice(0, 200) : [];
    const recentTxt = recentList.length
      ? `\n\nNUNCA repita nenhuma das seguintes ${recentList.length} palavras que já foram usadas em desafios recentes no bot:\n${recentList.map((w) => `  - ${w}`).join('\n')}\n`
      : '';
    const themeDirective = theme
      ? `\nTEMA DESTE ANAGRAMA: ${theme}.`
      : '';
    const system =
      'Voce e o mestre de um jogo de Anagrama no WhatsApp em português brasileiro. ' +
      'Gere UMA palavra rica, interessante e desafiadora em português (substantivo comum ou próprio, de 6 a 13 letras, sem espaços nem caracteres especiais).\n\n' +
      'DIRETIVAS DE QUALIDADE & ENTROPIA:\n' +
      '  - Evite palavras curtas demais (< 6 letras) ou palavras monótonas e infantis.\n' +
      '  - Escolha termos com sonoridade marcante e significado interessante, permitindo dicas ricas.\n' +
      '  - Varie amplamente o vocabulário e explore a riqueza da língua portuguesa e dos temas.\n' +
      themeDirective +
      '\nREGRAS TÉCNICAS (JSON ESTRITO):\n' +
      '  - "word": A palavra correta com acentuação padrão em português.\n' +
      '  - "theme": O tema da palavra com emoji (ex: "🍕 Culinária", "🦁 Animais", "🪐 Astronomia", "🇧🇷 Cultura Brasileira").\n' +
      '  - "aliases": Array com 2-4 grafias aceitáveis, sinônimos imediatos ou formas sem acento.\n' +
      '  - "hints": Array com exatamente 3 dicas progressivas:\n' +
      '      * hint1 (conceitual): significado, uso, habitat ou curiosidade fascinante sem entregar a palavra;\n' +
      '      * hint2 (estrutural): letra inicial, letra final e quantidade exata de letras (ex: "A palavra começa com O e termina com O (12 letras)");\n' +
      '      * hint3 (máscara): máscara com letras intercaladas e sublinhados (ex: "Máscara: O R N _ _ _ _ R I N C O.").' +
      '\n\nResponda APENAS no formato JSON:\n' +
      '{"word":"Palavra","theme":"Tema com Emoji","aliases":["palavra","alias2"],"hints":["h1","h2","h3"]}' + recentTxt;
    const user = theme
      ? `Gere uma palavra desafiadora de anagrama para o tema: ${theme}. Fuja de palavras banais.`
      : 'Gere uma palavra rica e desafiadora para o jogo de anagrama agora.';
    return tryLlmJson('dailyguess', system, user);
  }

  async function launchWordScramble(scopeKey, now) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.word || 200;
    const recent = repository.getRecentContent
      ? repository.getRecentContent(scopeKey, 'word', memoryLimit)
      : [];
    const recentGlobal = repository.getRecentContentGlobal
      ? repository.getRecentContentGlobal('word', memoryLimit)
      : [];
    const promptRecent = Array.from(new Set([...recent, ...recentGlobal])).slice(0, 200);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    const theme1 = pickOne(WORD_SCRAMBLE_THEMES, random) || '';
    let llmWord = await tryLlmWordScramble(scopeKey, promptRecent, theme1);
    let chosen = null;

    if (llmWord?.word) {
      const rawWord = String(llmWord.word).trim();
      const norm = normalizeAnswer(rawWord);
      if (rawWord.length >= 5 && rawWord.length <= 16 && !rawWord.includes(' ') && !recentSet.has(norm)) {
        chosen = {
          word: rawWord,
          theme: String(llmWord.theme || theme1 || 'Geral').trim(),
          aliases: (llmWord.aliases || []).map((a) => String(a).trim()).filter(Boolean),
          hints: Array.isArray(llmWord.hints) ? llmWord.hints.slice(0, MAX_HINTS) : [],
        };
      } else {
        // Retry de LLM com outro tema em caso de colisão ou palavra curta/inválida
        const otherThemes = WORD_SCRAMBLE_THEMES.filter((t) => t !== theme1);
        const theme2 = pickOne(otherThemes, random) || '';
        const retryWord = await tryLlmWordScramble(scopeKey, promptRecent, theme2);
        if (retryWord?.word) {
          const retryRaw = String(retryWord.word).trim();
          const retryNorm = normalizeAnswer(retryRaw);
          if (retryRaw.length >= 5 && retryRaw.length <= 16 && !retryRaw.includes(' ') && !recentSet.has(retryNorm)) {
            chosen = {
              word: retryRaw,
              theme: String(retryWord.theme || theme2 || 'Geral').trim(),
              aliases: (retryWord.aliases || []).map((a) => String(a).trim()).filter(Boolean),
              hints: Array.isArray(retryWord.hints) ? retryWord.hints.slice(0, MAX_HINTS) : [],
            };
          }
        }
      }
    }

    if (!chosen || !chosen.word) {
      const pick = pickNonRepeating(
        scopeKey,
        'word',
        WORDS_POOL.map((w) => ({ ...w, key: w.word })),
        memoryLimit
      );
      if (!pick) return null;
      chosen = {
        word: pick.word,
        theme: pick.theme,
        aliases: pick.aliases || [pick.word],
        hints: pick.hints || [],
      };
    }

    const scrambled = scrambleWord(chosen.word, random);
    const aliases = Array.from(
      new Set([chosen.word, ...(chosen.aliases || [])].map(normalizeAnswer).filter(Boolean))
    );
    const answer = normalizeAnswer(chosen.word);
    const data = {
      word: chosen.word,
      theme: chosen.theme,
      scrambled,
      aliases,
      hints: (chosen.hints || []).slice(0, MAX_HINTS),
    };

    return {
      answer,
      data,
      recordContent: () => repository.recordContent(scopeKey, 'word', answer),
      kind: 'word_scramble',
      title: 'DESAFIO DO DIA — ANAGRAMA',
      header: '🔤',
      instructions: 'Desembaralhe as letras e acerte a palavra!',
    };
  }

  /* ---------- Pokemon ---------- */

  async function fetchPokemonSprite(id) {
    const urls = [
      `https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon/${id}.png`,
    ];
    for (const url of urls) {
      try {
        const res = await fetch(url, {
          signal: AbortSignal.timeout(POKEMON_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) continue;
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf && buf.length > 0) return buf;
      } catch { /* tenta proxima */ }
    }
    return null;
  }

  async function fetchPokemonData(id) {
    const key = Math.max(1, Math.floor(Number(id) || 0));
    if (pokemonDataCache.has(key)) return pokemonDataCache.get(key);

    const promise = (async () => {
      try {
        const res = await fetch(`https://pokeapi.co/api/v2/pokemon/${key}`, {
          signal: AbortSignal.timeout(POKEMON_FETCH_TIMEOUT_MS),
        });
        if (!res.ok) return null;
        const pokemon = await res.json();
        const speciesUrl = String(pokemon?.species?.url || '').trim();
        let species = null;
        if (speciesUrl) {
          try {
            const speciesRes = await fetch(speciesUrl, {
              signal: AbortSignal.timeout(POKEMON_FETCH_TIMEOUT_MS),
            });
            if (speciesRes.ok) species = await speciesRes.json();
          } catch {
            // Metadados extras são opcionais; o nome e os tipos ainda servem à dica.
          }
        }
        const typeNames = (pokemon?.types || [])
          .sort((a, b) => Number(a?.slot) - Number(b?.slot))
          .map((entry) => translatePokemonType(entry?.type?.name))
          .filter(Boolean);
        return {
          id: key,
          name: String(pokemon?.name || '').trim(),
          types: typeNames,
          generation: formatPokemonGeneration(species?.generation?.name),
          habitat: translatePokemonHabitat(species?.habitat?.name),
          color: translatePokemonColor(species?.color?.name),
        };
      } catch {
        return null;
      }
    })();
    pokemonDataCache.set(key, promise);
    const data = await promise;
    if (!data) pokemonDataCache.delete(key);
    return data;
  }

  /**
   * Gera o SVG do fundo "explosao" estilo anime (Who's That Pokemon):
   * gradiente vermelho/laranja com um estouro de raios claros no centro.
   */
  function buildBurstSvg(width, height, spikes = 26) {
    const cx = width / 2;
    const cy = height / 2;
    const outerR = Math.max(width, height) * 0.68;
    const innerR = Math.max(width, height) * 0.2;
    const pts = [];
    for (let i = 0; i < spikes * 2; i++) {
      const angle = (Math.PI * i) / spikes - Math.PI / 2;
      const r = i % 2 === 0 ? outerR : innerR;
      pts.push(`${(cx + r * Math.cos(angle)).toFixed(1)},${(cy + r * Math.sin(angle)).toFixed(1)}`);
    }
    const points = pts.join(' ');
    return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stop-color="#ff3131"/>
          <stop offset="100%" stop-color="#ff9224"/>
        </linearGradient>
      </defs>
      <rect width="${width}" height="${height}" fill="url(#bg)"/>
      <polygon points="${points}" fill="#bfe0ff"/>
      <polygon points="${points}" fill="#ffffff" opacity="0.30"/>
    </svg>`;
  }

  /**
   * Constroi a cena completa "Quem e esse Pokemon?": fundo em explosao
   * (estilo anime) com a silhueta navy do pokemon centralizada por cima.
   *
   * IMPORTANTE (correcao do bug do quadrado azul solido):
   * a versao anterior extraia o canal alpha do sprite como imagem em
   * escala de cinza (brilho = forma) e tentava usa-la como mascara num
   * blend 'dest-in'. Esse blend so enxerga TRANSPARENCIA real (canal
   * alpha), nao brilho — como a mascara nao tinha canal alpha, o sharp
   * tratava tudo como 100% opaco e o 'dest-in' preservava o retangulo
   * inteiro, gerando um quadrado solido sem nenhuma forma.
   * Aqui extraimos o alpha binarizado como dado RAW e o anexamos
   * diretamente como o canal alpha real de uma imagem navy solida
   * (joinChannel), entao a transparencia da silhueta e verdadeira e
   * qualquer composite 'over' subsequente respeita a forma do pokemon.
   */
  async function buildPokemonSilhouetteScene(spriteBuf, sharp) {
    const CANVAS_W = 720;
    const CANVAS_H = 420;

    const meta = await sharp(spriteBuf).metadata();
    const width = Math.max(1, Number(meta?.width) || 96);
    const height = Math.max(1, Number(meta?.height) || 96);

    const alphaRaw = await sharp(spriteBuf)
      .ensureAlpha()
      .extractChannel('alpha')
      .threshold(1)
      .raw()
      .toBuffer();

    const navyRgb = await sharp({
      create: {
        width,
        height,
        channels: 3,
        background: { r: 10, g: 14, b: 46 },
      },
    })
      .raw()
      .toBuffer();

    const untrimmed = await sharp(navyRgb, { raw: { width, height, channels: 3 } })
      .joinChannel(alphaRaw, { raw: { width, height, channels: 1 } })
      .png()
      .toBuffer();

    // Corta a margem transparente ao redor do pokemon: os sprites da
    // PokeAPI ficam alinhados numa "linha de chao" comum dentro do frame
    // 96x96, entao a forma visivel raramente esta centralizada no frame
    // (ex.: Pikachu ocupa so ~39x45 dos 96x96). Sem o trim, o que fica
    // centralizado no fundo e o frame inteiro (com a folga), nao o
    // pokemon em si — por isso ele aparecia pequeno e deslocado.
    const trimmed = await sharp(untrimmed).trim().toBuffer();

    const silhouetteSize = Math.round(CANVAS_H * 0.85);
    const silhouette = await sharp(trimmed)
      .resize(silhouetteSize, silhouetteSize, {
        fit: 'contain',
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      })
      .png()
      .toBuffer();

    const burstSvg = buildBurstSvg(CANVAS_W, CANVAS_H);
    const burstBuf = await sharp(Buffer.from(burstSvg)).png().toBuffer();

    return sharp(burstBuf)
      .composite([{ input: silhouette, gravity: 'center' }])
      .png()
      .toBuffer();
  }

  async function launchPokemon(scopeKey, now, sendImage, sharp) {
    const memoryLimit = cfg().dailyChallengeContentMemory?.pokemon || 100;
    const maxGen = Number(cfg().dailyChallengePokemonMaxGen) || 386;
    const recent = repository.getRecentContent(scopeKey, 'pokemon', memoryLimit);
    const recentSet = new Set(recent.map((v) => normalizeAnswer(v)));

    let id = null;
    let name = null;
    let buf = null;
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = randomInt(1, Math.max(1, maxGen), random);
      if (recentSet.has(normalizeAnswer(String(candidate)))) continue;
      const sprite = await fetchPokemonSprite(candidate);
      if (!sprite) continue;
      const pokemonData = await fetchPokemonData(candidate);
      const fetchedName = pokemonData?.name || '';
      if (fetchedName && recentSet.has(normalizeAnswer(fetchedName))) continue;
      id = candidate;
      name = fetchedName || `pokemon-${candidate}`;
      buf = sprite;
      break;
    }

    if (!id || !buf) return null;

    let image = buf;
    if (sharp && typeof sharp === 'function') {
      try {
        image = await buildPokemonSilhouetteScene(buf, sharp);
      } catch (err) {
        log({ err: err?.message }, 'dailyChallenge sharp overlay fail');
        image = buf;
      }
    }

    const pokemonData = await fetchPokemonData(id);
    const answer = normalizeAnswer(name);
    const data = {
      pokemonId: id,
      name,
      types: pokemonData?.types || [],
      generation: pokemonData?.generation || '',
      habitat: pokemonData?.habitat || '',
      color: pokemonData?.color || '',
      hints: [],
    };

    return {
      answer,
      data,
      image,
      recordContent: () => repository.recordContent(scopeKey, 'pokemon', answer),
      kind: 'pokemon',
      title: 'DESAFIO DO DIA — QUEM E ESSE POKEMON?',
      header: '🎮',
      instructions: 'Adivinhe o nome do Pokemon!',
    };
  }

  function payloadFromChallenge(challenge, image = null) {
    const data = challenge?.challengeData || {};
    const type = challenge?.challengeType;
    if (type === 'guess_game') return { data, image, title: 'DESAFIO DO DIA — ADIVINHE O JOGO' };
    if (type === 'riddle') return { data, image, title: 'DESAFIO DO DIA — ENIGMA' };
    if (type === 'pokemon') return { data, image, title: 'DESAFIO DO DIA — QUEM E ESSE POKEMON?' };
    if (type === 'guess_movie_emoji') return { data, image, title: 'DESAFIO DO DIA — CINE EMOJI' };
    if (type === 'who_am_i') return { data, image, title: 'DESAFIO DO DIA — QUEM SOU EU?' };
    if (type === 'math_puzzle') return { data, image, title: 'DESAFIO DO DIA — EQUAÇÃO LÓGICA' };
    if (type === 'word_scramble') return { data, image, title: 'DESAFIO DO DIA — ANAGRAMA' };
    if (type === 'who_said_it') return { data, image, title: 'QUIZ DO TIMES — QUEM DISSE ESSA FRASE?' };
    return { data, image, title: 'DESAFIO DO DIA' };
  }

  function recordPublishedLaunch(challenge, payload, launchedAt) {
    try {
      if (typeof payload?.recordContent === 'function') {
        payload.recordContent();
      } else if (challenge?.challengeType && challenge?.answer && repository?.recordContent) {
        const typeToContentType = {
          guess_game: 'game',
          riddle: 'riddle',
          pokemon: 'pokemon',
          guess_movie_emoji: 'movie',
          who_am_i: 'person',
          word_scramble: 'word',
        };
        const ct = typeToContentType[challenge.challengeType];
        if (ct) {
          repository.recordContent(challenge.scopeKey, ct, challenge.answer);
        }
      }
      if (challenge?.challengeType === 'guess_game' && challenge.id && payload?.data?.hints?.[0]) {
        repository.recordHint(challenge.id, 0, launchedAt, String(payload.data.hints[0]));
      }
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge record published launch fail');
    }
  }

  async function retryPendingLaunch({ scopeKey, challenge, now, sendText, sendImage, sharp }) {
    let image = null;
    if (challenge.challengeType === 'pokemon') {
      const sprite = await fetchPokemonSprite(challenge.challengeData?.pokemonId);
      if (sprite) {
        image = sprite;
        if (typeof sharp === 'function') {
          try { image = await buildPokemonSilhouetteScene(sprite, sharp); } catch { image = sprite; }
        }
      }
    }
    const launchedAt = Number(now) || Date.now();
    const expiresAt = launchedAt + (Number(cfg().dailyChallengeDurationMs) || 4 * 3600_000);
    const payload = payloadFromChallenge(challenge, image);
    const published = await publishLaunchMessage({ scopeKey, type: challenge.challengeType, ch: { ...challenge, launchedAt }, payload, expiresAt, sendText, sendImage, image });
    if (!published.ok) {
      log({ scopeKey, challengeId: challenge.id, type: challenge.challengeType, channel: published.channel || null, attempt: 'retry', reason: published.reason }, 'dailyChallenge pending launch publish failed');
      return { ok: false, reason: 'publish-failed', challenge: { id: challenge.id, type: challenge.challengeType, challengeType: challenge.challengeType } };
    }
    const marked = repository.markLaunchPublished(challenge.id, launchedAt, expiresAt);
    if (!marked.changes) return { ok: false, reason: 'publish-race' };
    recordPublishedLaunch(challenge, payload, launchedAt);
    return { ok: true, challenge: { id: challenge.id, type: challenge.challengeType, challengeType: challenge.challengeType } };
  }

  /* ---------- mensagem de lancamento ---------- */

  async function publishLaunchMessage({
    scopeKey,
    type,
    ch,
    payload,
    expiresAt,
    sendText,
    sendImage,
    image,
  }) {
    if (!sendText && (!sendImage || !image)) return { ok: false, reason: 'no-transport' };
    const durationMin = Math.max(1, Math.round(((expiresAt || 0) - (ch?.launchedAt || 0)) / 60000));
    let body = '';
    if (type === 'guess_game') {
      const firstHint = payload?.data?.hints?.[0];
      const hintBlock = firstHint
        ? `💡 *Dica 1 (de 3):* ${firstHint}\n\n` +
          `Próximas dicas em /dica (1 a cada 10 min).\n\n`
        : `Use /dica para revelar as 3 dicas progressivamente (1 a cada 10 min).\n\n`;
      body =
        `🎯 *${payload.title}*\n\n` +
        hintBlock +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <palpite>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'riddle') {
      body =
        `🧩 *${payload.title}*\n\n` +
        `${payload.data?.riddle || ''}\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <palpite>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'guess_movie_emoji') {
      const emojis = payload?.data?.emojis || '🎬 🍿 🎥';
      const synopsis = payload?.data?.synopsis ? `"${payload.data.synopsis}"\n\n` : '';
      body =
        `🎬 *${payload.title}*\n\n` +
        `Enigma: *${emojis}*\n\n` +
        synopsis +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <filme>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'who_am_i') {
      const intro = payload?.data?.intro || 'Quem sou eu?';
      body =
        `👤 *${payload.title}*\n\n` +
        `"${intro}"\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <nome>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'math_puzzle') {
      const problem = payload?.data?.problemText || '';
      body =
        `🧮 *${payload.title}*\n\n` +
        `${problem}\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <número>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'word_scramble') {
      const theme = payload?.data?.theme || 'Geral';
      const scrambled = payload?.data?.scrambled || '';
      body =
        `🔤 *${payload.title}*\n\n` +
        `Tema: *${theme}*\n` +
        `Letras: *${scrambled}*\n\n` +
        `Desembaralhe as letras e descubra a palavra!\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <palavra>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else if (type === 'who_said_it') {
      const quoteText = payload?.data?.quoteText || '';
      body =
        `🧾 *${payload.title}*\n\n` +
        `“${quoteText}”\n\n` +
        `Essa frase entrou na edição de ontem do The Group Times. Quem foi o autor?\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder @pessoa (ou o nome)\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
    } else {
      const caption =
        `🎮 *${payload.title}*\n\n` +
        `⏳ *Tempo:* ${durationMin} min\n🎁 *Recompensa:* surpresa!\n\n` +
        `💬 *Responda:* /responder <nome>\n💡 *Dica:* /dica\n🔄 *Pular (3 votos):* /trocar desafio`;
      if (sendImage && image) {
        try {
          const result = await sendImage(scopeKey, image, { caption });
          if (!result?.skipped) return { ok: true, channel: 'image' };
          log({ scopeKey, type, channel: 'image', reason: result.reason }, 'dailyChallenge sendImage skipped');
        } catch (err) {
          log({ scopeKey, type, channel: 'image', reason: err?.message }, 'dailyChallenge sendImage fail, caindo pra texto');
        }
      }
      body = caption;
    }
    if (!sendText) return { ok: false, reason: 'no-text-transport' };
    try {
      const result = await sendText(scopeKey, body);
      if (!result?.skipped) return { ok: true, channel: 'text' };
      log({ scopeKey, type, channel: 'text', reason: result.reason }, 'dailyChallenge sendText skipped');
      return { ok: false, reason: result.reason || 'text-skipped', channel: 'text' };
    } catch (err) {
      log({ scopeKey, type, channel: 'text', reason: err?.message }, 'dailyChallenge sendText fail');
      return { ok: false, reason: err?.message || 'text-failed', channel: 'text' };
    }
  }

  /* ---------- expiracao ---------- */

  /**
   * Processa desafios expirados — anuncia resposta + encerra ciclo.
   */
  async function processExpired({ scopeKey, now, sendText, sendImage, sharp }) {
    if (!scopeKey) return { ok: false, reason: 'no-scope' };
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) return { ok: false, reason: 'no-active' };
    if (challenge.launchPublishedAt === 0) return { ok: false, reason: 'pending-publication' };
    if (Number(challenge.expiresAt || 0) > Number(now || Date.now())) {
      return { ok: false, reason: 'not-yet' };
    }
    repository.expireChallenge(challenge.id, now);
    try {
      await sendText?.(
        scopeKey,
        `⏰ *DESAFIO DO DIA — ENCERRADO*\n\n` +
          `Ninguem conseguiu resolver hoje.\n\n` +
          `A resposta correta era: *${displayAnswer(challenge)}*\n\n` +
          `Amanha tem mais! 🎯`
      );
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge processExpired send fail');
    }
    /* Pokemon: revela a imagem colorida ao expirar. */
    if (challenge.challengeType === 'pokemon') {
      await revealPokemonImage(challenge, sendImage, sharp);
    }
    return { ok: true, announced: true };
  }

  /**
   * Força a expiração de um desafio ativo imediatamente, sem depender de timestamps futuros.
   * Suporta anúncio opcional de encerramento e revelação de imagem.
   */
  async function forceExpireChallenge({
    scopeKey,
    now = Date.now(),
    reason = 'forced',
    announce = false,
    sendText,
    sendImage,
    sharp,
  } = {}) {
    if (!scopeKey) return { ok: false, reason: 'no-scope' };
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) return { ok: false, reason: 'no-active' };

    const ts = Number(now) || Date.now();
    repository.expireChallenge(challenge.id, ts);

    let announced = false;
    if (announce) {
      try {
        await sendText?.(
          scopeKey,
          `⏰ *DESAFIO DO DIA — ENCERRADO*\n\n` +
            `Ninguem conseguiu resolver hoje.\n\n` +
            `A resposta correta era: *${displayAnswer(challenge)}*\n\n` +
            `Amanha tem mais! 🎯`
        );
        announced = true;
      } catch (err) {
        log({ err: err?.message }, 'dailyChallenge forceExpireChallenge send fail');
      }
      if (challenge.challengeType === 'pokemon') {
        await revealPokemonImage(challenge, sendImage, sharp);
      }
    }

    return {
      ok: true,
      expired: true,
      challengeId: challenge.id,
      reason,
      announced,
      challenge,
    };
  }

  function displayAnswer(challenge) {
    const t = challenge?.challengeType;
    if (t === 'guess_game') {
      return challenge?.challengeData?.game || challenge?.answer || '';
    }
    if (t === 'riddle') {
      const answers = challenge?.challengeData?.answers || [];
      return answers[0] || challenge?.answer || '';
    }
    if (t === 'pokemon') {
      return challenge?.challengeData?.name || challenge?.answer || '';
    }
    if (t === 'guess_movie_emoji') {
      return challenge?.challengeData?.movie || challenge?.answer || '';
    }
    if (t === 'who_am_i') {
      return challenge?.challengeData?.name || challenge?.answer || '';
    }
    if (t === 'who_said_it') {
      return challenge?.challengeData?.authorName || challenge?.answer || '';
    }
    if (t === 'math_puzzle') {
      return challenge?.challengeData?.answer || challenge?.answer || '';
    }
    if (t === 'word_scramble') {
      return challenge?.challengeData?.word || challenge?.answer || '';
    }
    return challenge?.answer || '';
  }

  /* ---------- resposta (/responder) ---------- */

  async function handleAnswer({
    scopeKey,
    userJid,
    guess,
    now,
    mentionedJids = [],
    getContactDisplayName: gcdn,
    sendImage,
    sharp,
  }) {
    const c = cfg();
    const ts = Number(now) || Date.now();
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) {
      return { ok: false, message: 'Nenhum desafio ativo agora.' };
    }
    if (challenge.status !== 'active') {
      return { ok: false, message: 'O desafio ja foi encerrado! Alguem ja acertou.' };
    }

    if (ts > challenge.expiresAt) {
      return { ok: false, message: 'O desafio ja expirou.' };
    }

    /* anti-spam: cooldown individual de 5s */
    const lastAttempt = repository.getLastAttempt(challenge.id, userJid);
    const cooldownMs = Number(c.dailyChallengeAttemptCooldownMs) || 5000;
    if (lastAttempt && ts - lastAttempt < cooldownMs) {
      const remaining = cooldownMs - (ts - lastAttempt);
      return {
        ok: false,
        message: `Calma! Aguarde ${Math.ceil(remaining / 1000)}s entre tentativas.`,
      };
    }

    /* anti-spam: limite de 30 tentativas por usuario */
    const maxAttempts = Number(c.dailyChallengeMaxAttemptsPerUser) || 30;
    const usedAttempts = repository.countUserAttempts(challenge.id, userJid);
    if (usedAttempts >= maxAttempts) {
      return {
        ok: false,
        message: `Voce ja usou suas ${maxAttempts} tentativas neste desafio.`,
      };
    }

    const normGuess = normalizeAnswer(guess);
    const correct =
      isCorrectGuess(challenge, normGuess, guess) ||
      (challenge.challengeType === QUIZ_CHALLENGE_TYPE && isWhoSaidItMention(challenge, mentionedJids));

    if (!correct) {
      repository.addAttempt({
        challengeId: challenge.id,
        userJid,
        guess: String(guess || ''),
        correct: 0,
        now: ts,
      });
      return { ok: false, message: buildWrongFeedback(challenge, normGuess, guess) };
    }

    /* acertou — apenas primeiro ganha (conclusão + liquidação atômica) */
    const solveTimeMs = Math.max(0, ts - challenge.launchedAt);
    const solveTimeSec = Math.max(0, Math.round(solveTimeMs / 1000));
    const picked = pickRewardType();
    const rewardType = picked === 'boost_xp' && statsRepository?.isXpEnabled?.(scopeKey) === false
      ? 'coins' : picked;
    const mult = computeSpeedMultiplier(solveTimeSec, c.dailyChallengeSpeedBonus);
    const rewardPlan = planReward(rewardType, mult);

    let txResult;
    try {
      txResult = runInTransaction([repository, statsRepository, effectsRepository], () => {
        // A tentativa correta entra na MESMA transação da conclusão + prêmio:
        // se o crédito falhar (rollback), a contagem de tentativas também é
        // revertida e o usuário pode tentar de novo quando o banco recuperar.
        repository.addAttempt({
          challengeId: challenge.id,
          userJid,
          guess: String(guess || ''),
          correct: 1,
          now: ts,
        });
        const claim = repository.completeChallenge(
          challenge.id,
          userJid,
          rewardPlan.type,
          rewardPlan.value || 0,
          solveTimeSec,
          ts
        );
        const changes = claim?.changes ?? (claim?.completed ? 1 : 0);
        if (changes !== 1) {
          txRollback({ won: false, reason: 'already-completed' });
        }
        const applied = applyPlannedReward(userJid, scopeKey, rewardPlan, ts);
        return { won: true, reward: applied };
      });
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge settle fail');
      return {
        ok: false,
        error: true,
        message: 'Erro ao registrar conclusao do desafio. Tente novamente!',
      };
    }

    if (!txResult?.won) {
      return { ok: false, message: 'O desafio ja foi encerrado! Alguem ja acertou.' };
    }

    const reward = txResult.reward;
    const name = (gcdn || getContactDisplayName)(userJid) || 'alguem';

    /* Pokemon: revela a imagem colorida ao acertar. */
    if (challenge.challengeType === 'pokemon') {
      await revealPokemonImage(challenge, sendImage, sharp);
    }

    const unlockedAchievements = _fireAchievementHooks({
      userJid,
      scopeKey,
      solveTimeMs,
      solveTimeSec,
      funConfig: c,
      now: ts,
    });

    return {
      ok: true,
      message:
        `🏆 *PARABENS, ${name}!*\n\n` +
          `Voce acertou o desafio em ${formatSolveTime(solveTimeSec)}!\n` +
          `${REWARD_EMOJI[reward.type] || '🎁'} Recompensa: ${reward.label}\n\n` +
          `📊 Voce foi o mais rapido do dia!`,
      unlockedAchievements,
    };
  }

  function isCorrectGuess(challenge, normGuess, rawGuess) {
    if (challenge?.challengeType === 'math_puzzle') {
      const guessInt = parseStrictIntAnswer(rawGuess !== undefined ? rawGuess : normGuess);
      if (guessInt === null) return false;
      const expectedInt = parseStrictIntAnswer(challenge.answer ?? challenge.challengeData?.answer);
      if (expectedInt !== null && guessInt === expectedInt) return true;
      const data = challenge.challengeData || {};
      if (Array.isArray(data.aliases)) {
        for (const a of data.aliases) {
          const aliasInt = parseStrictIntAnswer(a);
          if (aliasInt !== null && guessInt === aliasInt) return true;
        }
      }
      if (Array.isArray(data.answers)) {
        for (const a of data.answers) {
          const ansInt = parseStrictIntAnswer(a);
          if (ansInt !== null && guessInt === ansInt) return true;
        }
      }
      return false;
    }

    if (!normGuess) return false;
    if (normalizeAnswer(challenge.answer) === normGuess) return true;
    const data = challenge.challengeData || {};
    if (Array.isArray(data.aliases)) {
      for (const a of data.aliases) {
        if (normalizeAnswer(a) === normGuess) return true;
      }
    }
    if (Array.isArray(data.answers)) {
      for (const a of data.answers) {
        if (normalizeAnswer(a) === normGuess) return true;
      }
    }
    return false;
  }

  function buildWrongFeedback(challenge, normGuess, rawGuess) {
    if (challenge?.challengeType === 'math_puzzle') {
      const g = String(rawGuess ?? normGuess ?? '').trim();
      const target = String(displayAnswer(challenge) ?? '').trim();
      if (g === target) return '❌ Resposta incorreta. Tente novamente!';
      const dist = levenshteinDistance(g, target);
      if (dist > 0 && dist <= 1 && g.length === target.length && g.startsWith('-') === target.startsWith('-')) {
        return '🔥 Voce passou muito perto! Tente novamente.';
      }
      return '❌ Resposta incorreta. Tente novamente!';
    }
    const target = normalizeAnswer(displayAnswer(challenge));
    const dist = levenshteinDistance(normGuess, target);
    if (dist > 0 && dist <= 2) {
      return '🔥 Voce passou muito perto! Tente novamente.';
    }
    if (dist > 2 && dist <= 4) {
      return '❄️ Frio... tente de novo.';
    }
    return '❌ Resposta incorreta. Tente novamente!';
  }

  /* ---------- dica (/dica) ---------- */

  async function handleHint({ scopeKey, now, sendImage, sharp }) {
    const c = cfg();
    const ts = Number(now) || Date.now();
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) {
      return { ok: false, message: 'Nenhum desafio ativo agora.' };
    }
    if (challenge.status !== 'active') {
      return { ok: false, message: 'O desafio ja foi encerrado.' };
    }

    const hintsUsed = repository.countHintsUsed(challenge.id);
    if (hintsUsed >= MAX_HINTS) {
      return { ok: false, message: 'Todas as dicas ja foram liberadas!' };
    }

    /* cooldown — 1a dica imediata, demais respeitam 10 min */
    if (hintsUsed > 0) {
      const cooldownMs = Number(c.dailyChallengeHintCooldownMs) || HINT_COOLDOWN_DEFAULT_MS;
      const lastHintTime = repository.getLastHintTime(challenge.id);
      if (lastHintTime && ts - lastHintTime < cooldownMs) {
        const remaining = cooldownMs - (ts - lastHintTime);
        return {
          ok: false,
          message: `Proxima dica em ${formatDuration(remaining)}. Volte mais tarde!`,
        };
      }
    }

    const hintIndex = repository.getLastHintIndex(challenge.id) + 1;

    const text = await buildHintMessage(challenge, hintIndex);

    repository.recordHint(challenge.id, hintIndex, ts, text);

    /* Pokemon: na ULTIMA dica revelamos a imagem colorida (sem escurecer). */
    const isPokemonLastHint =
      challenge.challengeType === 'pokemon' && hintIndex === MAX_HINTS - 1;
    if (isPokemonLastHint) {
      const revealed = await revealPokemonImage(challenge, sendImage, sharp);
      if (revealed) {
        return {
          ok: true,
          message: `💡 *Dica ${hintIndex + 1}*\n\n${text}\n\nRevelacao a seguir! Pokemon mostrado acima.`,
          sentImage: true,
        };
      }
    }

    return { ok: true, message: `💡 *Dica ${hintIndex + 1}*\n\n${text}` };
  }

  /**
   * Baixa o sprite oficial (colorido) do pokemon do desafio e envia como imagem.
   * Usado na revelacao da 3a dica, no acerto e na expiracao.
   * Retorna true quando conseguiu enviar a imagem.
   */
  async function revealPokemonImage(challenge, sendImage, /* sharp */) {
    if (typeof sendImage !== 'function') return false;
    const id = challenge?.challengeData?.pokemonId;
    if (!id) return false;
    try {
      const sprite = await fetchPokemonSprite(id);
      if (!sprite) return false;
      await sendImage(challenge.scopeKey, sprite, { caption: '' });
      return true;
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge reveal pokemon image fail');
      return false;
    }
  }

  async function buildHintMessage(challenge, hintIndex) {
    const type = challenge.challengeType;
    const data = challenge.challengeData || {};
    if (type === 'guess_game') {
      const hints = Array.isArray(data.hints) ? data.hints : [];
      if (hints[hintIndex]) return String(hints[hintIndex]);
      return 'Sem mais dicas pre-definidas para este jogo.';
    }
    if (type === 'riddle') {
      const answer = (data.answers || [])[0] || challenge.answer || '';
      const prior = repository.getHints(challenge.id);
      const system =
        'Voce e o mestre de um jogo de enigmas no WhatsApp. ' +
        'Sua tarefa e dar UMA dica sobre a resposta correta do enigma.\n\n' +
        'REGRAS OBRIGATORIAS:\n' +
        '- NUNCA diga, revele, soletre ou parafraseie diretamente a resposta.\n' +
        '- ABSOLUTAMENTE PROIBIDO usar a palavra da resposta (ou variacoes/derivacoes) em qualquer parte da dica, mesmo dentro de metáforas ou analogias.\n' +
        '- PROIBIDO usar sinonimo obvio da resposta (ex.: resposta "nuvem" -> proibido dizer "nuvem","coberto","fumaça no céu","vapor"; resposta "espada" -> proibido "cortante","lâmina","aço").\n' +
        '- PROIBIDO copiar/reusar palavras-chave do propio enigma — inverta a perspectiva (fale de habit, contexto, origem, categoria ampla) em vez de reformular a mesma metáfora.\n' +
        '- Nao de dicas obvias que entreguem a resposta.\n' +
        '- Nao repita nenhuma dica ja dada (liste-as abaixo e evite conteudo similar).\n' +
        '- A dica deve ser SUTIL, curta (1-2 frases) e progressiva: quanto maior o numero da dica, mais especifica, mas nunca obvia.\n' +
        '- Responda apenas com a dica, sem prefixos como "Dica:" ou "Resposta:".\n' +
        '- Responda em portugues brasileiro.\n' +
        '- ANTES de responder, verifique mentalmente: minha dica contém a palavra resposta ou um sinonimo obvio? Se sim, reescreva.';
      const user =
        `Enigma: ${data.riddle || ''}\n` +
        `Resposta correta (para voce saber, NUNCA revele): ${answer}\n` +
        `Numero desta dica: ${hintIndex + 1}\n` +
        (prior.length
          ? `Dicas JA dadas (NAO repita nem use conteudo similar):\n${prior.map((h) => `  - ${h.text}`).join('\n')}\n`
          : 'Nenhuma dica dada ainda.\n') +
        `De a ${hintIndex + 1}a dica:`;
      const llmHint = await llmText(system, user);
      if (llmHint) return llmHint;
      return 'Pense no que o enigma descreve — algo do cotidiano.';
    }
    if (type === 'pokemon') {
      const answer = data.name || challenge.answer || '';
      const prior = repository.getHints(challenge.id);
      const system =
        'Voce e o mestre de um jogo "Quem e esse Pokemon?" no WhatsApp. ' +
        'Sua tarefa e dar UMA dica sobre o Pokemon sem dizer o nome dele.\n\n' +
        'REGRAS OBRIGATORIAS:\n' +
        '- NUNCA diga, soletre ou revele o nome do Pokemon.\n' +
        '- ABSOLUTAMENTE PROIBIDO usar o nome do Pokemon (ou derivacoes/silabas recognizaveis) em qualquer parte da dica, mesmo dentro de metáforas.\n' +
        '- PROIBIDO usar sinonimo obvio ou descricao literal que entregue a resposta (ex.: se nome e "pikachu", proibido dizer "pikachu","pika","chu","rato eletrico amarelo", "mascara amarela").\n' +
        '- Pode mencionar tipo, habitat, cor, geracao ou caracteristica marcante — mas com SUTILEZA, nunca direto.\n' +
        '- Nao repita nenhuma dica ja dada (liste-as abaixo e evite conteudo similar).\n' +
        '- A dica deve ser curta (1-2 frases) e progressiva: quanto maior o numero da dica, mais especifica, mas nunca obvia.\n' +
        '- Responda apenas com a dica, sem prefixos como "Dica:" ou "Pokemon:".\n' +
        '- Responda em portugues brasileiro.\n' +
        '- ANTES de responder, verifique mentalmente: minha dica contém o nome ou um sinonimo obvio? Se sim, reescreva.';
      const metadata = [
        data.types?.length ? `Tipos reais: ${data.types.join(' e ')}` : '',
        data.generation ? `Geração: ${data.generation}` : '',
        data.habitat ? `Habitat: ${data.habitat}` : '',
        data.color ? `Cor registrada: ${data.color}` : '',
      ].filter(Boolean);
      const user =
        `Pokemon sorteado (para voce saber, NUNCA revele o nome): ${answer}\n` +
        (metadata.length ? `Metadados reais para orientar a dica (não invente além deles):\n${metadata.map((item) => `- ${item}`).join('\n')}\n` : '') +
        `Numero desta dica: ${hintIndex + 1}\n` +
        (prior.length
          ? `Dicas JA dadas (NAO repita nem use conteudo similar):\n${prior.map((h) => `  - ${h.text}`).join('\n')}\n`
          : 'Nenhuma dica dada ainda.\n') +
        `De a ${hintIndex + 1}a dica:`;
      const llmHint = await llmText(system, user);
      if (llmHint) return llmHint;
      return 'Observe a silhueta e as cores.';
    }
    if (
      type === 'guess_movie_emoji' ||
      type === 'who_am_i' ||
      type === QUIZ_CHALLENGE_TYPE ||
      type === 'math_puzzle' ||
      type === 'word_scramble'
    ) {
      const hints = Array.isArray(data.hints) ? data.hints : [];
      if (hints[hintIndex]) return String(hints[hintIndex]);
      return 'Pense bem nas pistas iniciais!';
    }
    return 'Sem dica disponivel para este desafio.';
  }

  /* ---------- skip (/trocar desafio) ---------- */

  async function handleSkipVote({ scopeKey, userJid, now, sendText, sendImage, sharp }) {
    const c = cfg();
    const ts = Number(now) || Date.now();
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) {
      return { ok: false, message: 'Nenhum desafio ativo agora.' };
    }
    if (challenge.status !== 'active') {
      return { ok: false, message: 'O desafio ja foi encerrado.' };
    }

    const inserted = repository.addSkipVote(challenge.id, userJid, ts);
    if (!inserted) {
      const votes = repository.countSkipVotes(challenge.id);
      const required = Number(c.dailyChallengeSkipVotesRequired) || 3;
      return { ok: false, message: `Voce ja votou. Votos: ${votes}/${required}.` };
    }

    const votes = repository.countSkipVotes(challenge.id);
    const required = Number(c.dailyChallengeSkipVotesRequired) || 3;
    if (votes < required) {
      return {
        ok: false,
        message: `🔄 Voto registrado! Faltam ${required - votes} voto(s) para pular.`,
      };
    }

    /* atingiu votos — pula */
    repository.skipChallenge(challenge.id, ts);
    try {
      await sendText?.(
        scopeKey,
        `🔄 *DESAFIO PULADO!*\n\n` +
          `${required} pessoas votaram para pular.\n` +
          `A resposta era: *${displayAnswer(challenge)}*\n\n` +
          `Lancando novo desafio...`
      );
    } catch (err) {
      log({ err: err?.message }, 'dailyChallenge skip announce fail');
    }

    const newType = pickChallengeType(challenge.challengeType, scopeKey, ts);
    const launched = await launchChallenge({
      scopeKey,
      type: newType,
      now: ts,
      sendText,
      sendImage,
      sharp,
    });
    if (launched?.ok) {
      return { ok: true, message: 'Novo desafio lancado!', skipped: true };
    }
    return { ok: false, message: 'Nao foi possivel lancar novo desafio agora.' };
  }

  /* ---------- status / stats ---------- */

  function getStatus(scopeKey) {
    const challenge = repository.getActiveChallenge(scopeKey);
    if (!challenge) return { active: false, challenge: null };
    return { active: true, challenge };
  }

  function getHintCooldownRemaining(challengeId, now) {
    const c = cfg();
    const ts = Number(now) || Date.now();
    const hintsUsed = repository.countHintsUsed(challengeId);
    if (hintsUsed === 0) return 0;
    if (hintsUsed >= MAX_HINTS) return 0;
    const cooldownMs = Number(c.dailyChallengeHintCooldownMs) || HINT_COOLDOWN_DEFAULT_MS;
    const lastTime = repository.getLastHintTime(challengeId);
    if (!lastTime) return 0;
    return Math.max(0, cooldownMs - (ts - lastTime));
  }

  function getTodayStats(scopeKey, now = Date.now()) {
    const c = cfg();
    if (c.dailyChallengeNewsEnabled === false) return null;
    const ds = dateStrFor(now);
    const challenge = repository.getTodayChallenge(scopeKey, ds);
    if (!challenge) return null;
    const stats = repository.getStats(scopeKey);
    const fastest = repository.getFastestLeaderboard(scopeKey, 5);
    const wins = repository.getWinsLeaderboard(scopeKey, 5);
    return {
      date: ds,
      type: challenge.challengeType,
      status: challenge.status,
      solved: challenge.status === 'completed',
      winnerJid: challenge.completedByJid || '',
      winnerName: challenge.completedByJid
        ? getContactDisplayName(challenge.completedByJid)
        : '',
      solveTimeSec: challenge.solveTimeSec || 0,
      answer: displayAnswer(challenge),
      totalSolved: stats.solved || 0,
      fastestSec: stats.fastestSec || 0,
      fastest,
      wins,
    };
  }

  /* ---------- hook de conquistas ---------- */
  function _fireAchievementHooks({
    userJid,
    scopeKey,
    solveTimeMs = null,
    solveTimeSec = null,
    funConfig = {},
    now = Date.now(),
  } = {}) {
    if (!achievementService || !userJid || !scopeKey) return [];
    try {
      return (
        achievementService.check(
          userJid,
          scopeKey,
          'challenge_win',
          { solveTimeMs, solveTimeSec },
          funConfig,
          now
        ) || []
      );
    } catch {
      return [];
    }
  }

  return {
    tryLaunchToday,
    processExpired,
    forceExpireChallenge,
    pickChallengeType,
    launchChallenge,
    handleAnswer,
    handleHint,
    handleSkipVote,
    getStatus,
    getHintCooldownRemaining,
    scheduleToday,
    getTodayStats,
  };
}
