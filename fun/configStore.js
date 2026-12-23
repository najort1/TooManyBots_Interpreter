import crypto from 'node:crypto';
import { validEffortPatch } from './llm/personaEffort.js';
import fs from 'node:fs';
import path from 'node:path';
import {
  getFunUserConfigPath,
  normalizeFunConfig,
  resolveEffectiveDataDir,
} from './config.js';
import { withConfigFileLock } from './configLock.js';
import { DEFAULT_FUN_CONFIG } from './constants.js';
import {
  atomicWriteTextFileSync,
  getProjectRootDir,
  parseEnv,
  readEnvFileMap,
  updateEnvFile,
} from './env.js';

export { withConfigFileLock };

export const SECRET_ENV_ALLOWLIST = Object.freeze([
  'ZEN_API_KEY',
  'OPENROUTER_API_KEY',
  'DEEPSEEK_API_KEY',
  'OPENAI_API_KEY',
  'OLLAMA_API_KEY',
  'LMSTUDIO_API_KEY',
  'GEMINI_API_KEY',
]);

const SECRET_ENV_ALLOWLIST_SET = new Set(SECRET_ENV_ALLOWLIST);

const CONFIG_SECRET_KEYS = new Set([
  'zenApiKey',
  'geminiApiKey',
  'imageGenApiKey',
  'meteredApiKey',
  'youtubeApiKey',
  'tenorApiKey',
  'jobTokenSecret',
  'FUN_DASHBOARD_API_KEY',
  'funDashboardApiKey',
  'dashboardApiKey',
]);

const SECRET_TO_CONFIG_FIELD = Object.freeze({
  ZEN_API_KEY: 'zenApiKey',
  GEMINI_API_KEY: 'geminiApiKey',
});

export const RESTART_REQUIRED_FIELDS = new Set([
  'dataDir',
  'dashboardEnabled',
  'dashboardHost',
  'dashboardPort',
  'dashboardAllowedOrigins',
  'tuiEnabled',
  'tuiRefreshMs',
  'tuiMaxHistory',
  'commandMaxConcurrency',
  'commandFastConcurrency',
  'commandStateConcurrency',
  'commandHeavyConcurrency',
  'commandQueueMax',
  'commandQueueWarnThreshold',
  'outputConcurrency',
  'outputJidGapMs',
  'outputCoalesceDelayMs',
  'outputQueueMax',
  'worldTickMs',
  'stickerFfmpegPath',
]);

const SAFE_CONSOLE_CONFIG_ALLOWLIST = new Set([
  'enabled',
  'prefix',
  'preset',
  'cooldownMs',
  'xpMin',
  'xpMax',
  'dailyXp',
  'dailyCoins',
  'rankLimit',
  'announceLevelUp',
  'mentionUsers',
  'replyQuoted',
  'replyCommandsInPrivate',
  'requireGroupWhitelist',
  'allowDm',
  'dmCommandsOnly',
  'dmMembershipCacheTtlMs',
  'commandExclusive',
  'groupWhitelistJids',
  'disabledCommands',
  'debugMode',
  'logLevel',
  'dataDir',
  'rankCardImage',
  'cardsEnabled',
  'cardPackCost',
  'cardMaxPacksPerOpen',
  'dashboardEnabled',
  'dashboardHost',
  'dashboardPort',
  'dashboardAllowedOrigins',
  'flipMin',
  'flipMax',
  'flipCooldownMs',
  'jobMin',
  'jobMax',
  'jobCooldownMs',
  'luckyMin',
  'luckyMax',
  'luckyCooldownMs',
  'betMin',
  'betMax',
  'bingoMin',
  'bingoMax',
  'casinoMin',
  'casinoMax',
  'tarotEnabled',
  'tarotCooldownMs',
  'gameMaxPrize',
  'zenEnabled',
  'zenBaseUrl',
  'zenModel',
  'qmpZenModel',
  'zenTimeoutMs',
  'zenMaxTokens',
  'zenTemperature',
  'zenSendSamplingParams',
  'zenMaxRetries',
  'llmFeatures',
  'llmModels',
  'personaReasoningEffort',
  'ollamaEnabled',
  'ollamaBaseUrl',
  'ollamaModel',
  'flavorAlways',
  'marketJournalistEnabled',
  'groupEventsEnabled',
  'groupNewsCoverEnabled',
  'groupNewsQmpEnabled',
  'groupNewsSpotlightEnabled',
  'imageGenEnabled',
  'imageGenProvider',
  'imageGenBaseUrl',
  'imageGenModel',
  'imageGenSize',
  'imageGenQuality',
  'imageGenDailyLimit',
  'imageGenTimeoutMs',
  'selfHealEnabled',
  'selfHealDryRun',
  'selfHealIntervalMs',
  'selfHealEvidenceRetentionDays',
  'selfHealMaxItemsPerRun',
  'selfHealMaxCallsPerRun',
  'qmpEnabled',
  'qmpAutoTriggerChance',
  'qmpAutoTriggerCooldownMs',
  'qmpRoundDurationMs',
  'qmpCooldownMs',
  'qmpHeavyEnabled',
  'qmpHeavyEvery',
  'worldAutonomous',
  'worldQuietHoursEnabled',
  'worldQuietHourStart',
  'worldQuietHourEnd',
  'worldTimezone',
  'stickerFfmpegPath',
  'stickerStrategy',
  'tuiEnabled',
]);

let _cachedKnownFunConfigKeys = null;
function getKnownFunConfigKeys() {
  if (_cachedKnownFunConfigKeys) return _cachedKnownFunConfigKeys;
  const normalizedKeys = Object.keys(normalizeFunConfig({ preset: 'custom' }));
  const set = new Set([...normalizedKeys, 'disabledCommands', 'dataDir']);
  for (const secretKey of CONFIG_SECRET_KEYS) {
    set.delete(secretKey);
  }
  _cachedKnownFunConfigKeys = set;
  return _cachedKnownFunConfigKeys;
}

const INTEGER_FIELD_BOUNDS = Object.freeze({
  cooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  xpMin: { min: 1, max: 10_000 },
  xpMax: { min: 1, max: 10_000 },
  dailyXp: { min: 0, max: 1_000_000 },
  dailyCoins: { min: 0, max: 1_000_000 },
  rankLimit: { min: 1, max: 50 },
  dmMembershipCacheTtlMs: { min: 0, max: 60 * 60_000 },
  dashboardPort: { min: 1024, max: 65535 },
  flipMin: { min: 1, max: 100_000 },
  flipMax: { min: 1, max: 100_000 },
  flipCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  jobMin: { min: 1, max: 100_000 },
  jobMax: { min: 1, max: 100_000 },
  jobCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  luckyMin: { min: 1, max: 100_000 },
  luckyMax: { min: 1, max: 100_000 },
  luckyCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  betMin: { min: 1, max: 100_000 },
  betMax: { min: 1, max: 100_000 },
  bingoMin: { min: 1, max: 100_000 },
  bingoMax: { min: 1, max: 100_000 },
  casinoMin: { min: 1, max: 100_000 },
  casinoMax: { min: 1, max: 100_000 },
  crashMin: { min: 1, max: 100_000 },
  crashMax: { min: 1, max: 100_000 },
  divorceCost: { min: 0, max: 100_000 },
  titleMaxLen: { min: 4, max: 40 },
  cardPackCost: { min: 0, max: 100_000 },
  cardMaxPacksPerOpen: { min: 1, max: 20 },
  zenTimeoutMs: { min: 1000, max: 300_000 },
  zenInventTimeoutMs: { min: 1000, max: 300_000 },
  zenMaxTokens: { min: 16, max: 32_768 },
  zenMaxRetries: { min: 0, max: 10 },
  imageGenDailyLimit: { min: 0, max: 10_000 },
  imageGenTimeoutMs: { min: 1000, max: 300_000 },
  selfHealIntervalMs: { min: 10_000, max: 24 * 60 * 60 * 1000 },
  selfHealEvidenceRetentionDays: { min: 1, max: 365 },
  selfHealMaxItemsPerRun: { min: 1, max: 500 },
  selfHealMaxCallsPerRun: { min: 0, max: 200 },
  tarotCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  qmpAutoTriggerCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  qmpRoundDurationMs: { min: 10_000, max: 24 * 60 * 60 * 1000 },
  qmpCooldownMs: { min: 0, max: 24 * 60 * 60 * 1000 },
  qmpHeavyEvery: { min: 1, max: 100 },
  worldQuietHourStart: { min: 0, max: 23 },
  worldQuietHourEnd: { min: 0, max: 23 },
  worldTickMs: { min: 5_000, max: 3_600_000 },
  gameMaxPrize: { min: 10, max: 1_000_000 },
  commandMaxConcurrency: { min: 1, max: 64 },
  commandFastConcurrency: { min: 1, max: 32 },
  commandStateConcurrency: { min: 1, max: 16 },
  commandHeavyConcurrency: { min: 1, max: 8 },
  commandQueueMax: { min: 100, max: 50_000 },
  commandQueueWarnThreshold: { min: 10, max: 50_000 },
  outputConcurrency: { min: 1, max: 32 },
  outputJidGapMs: { min: 0, max: 10_000 },
  outputCoalesceDelayMs: { min: 0, max: 30_000 },
  outputQueueMax: { min: 100, max: 50_000 },
});

const NUMBER_FIELD_BOUNDS = Object.freeze({
  zenTemperature: { min: 0, max: 2 },
  ollamaTemperature: { min: 0, max: 2 },
  qmpAutoTriggerChance: { min: 0, max: 1 },
  jackpotRate: { min: 0, max: 1 },
  casinoHouseEdge: { min: 0, max: 0.5 },
  eventAutoSpawnChance: { min: 0, max: 1 },
  eventTickChance: { min: 0, max: 1 },
  eventHappyWeight: { min: 0, max: 10 },
  eventCrossWeight: { min: 0, max: 10 },
  bridgeDebuffThreshold: { min: 0, max: 1 },
  bridgeDebuffXpMult: { min: 0.1, max: 5 },
  crashGrowthPerSec: { min: 0.01, max: 5 },
  crashMaxMult: { min: 1.1, max: 1000 },
});

const URL_FIELDS = new Set([
  'zenBaseUrl',
  'ollamaBaseUrl',
  'imageGenBaseUrl',
]);

const MIN_MAX_PAIRS = Object.freeze([
  ['xpMin', 'xpMax'],
  ['flipMin', 'flipMax'],
  ['jobMin', 'jobMax'],
  ['luckyMin', 'luckyMax'],
  ['betMin', 'betMax'],
  ['bingoMin', 'bingoMax'],
  ['casinoMin', 'casinoMax'],
  ['crashMin', 'crashMax'],
]);

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function hasNonEmptyValue(value) {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  return String(value).trim().length > 0;
}

function computeSha256Revision(bufferOrText) {
  const hash = crypto.createHash('sha256').update(bufferOrText).digest('hex');
  return `sha256:${hash}`;
}

function stripConfigSecrets(configObj) {
  if (!isPlainObject(configObj)) return configObj;
  const clone = { ...configObj };
  for (const key of CONFIG_SECRET_KEYS) {
    delete clone[key];
  }
  return clone;
}

function isValidGroupJid(jid) {
  return typeof jid === 'string' && /^[^\s@]+@g\.us$/i.test(jid.trim());
}

function isValidHttpUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || /[\r\n\0]/.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Lê `fun/config.user.json` de modo estrito, sem mascarar JSON inválido como `{}`.
 *
 * @param {string} [configPath]
 * @returns {{ ok: true, exists: boolean, raw: Record<string, any>, revision: string, configPath: string } | { ok: false, reason: 'malformed-json' | 'read-error', parseError: string, configPath: string }}
 */
export function readRawFunConfigStrict(configPath = getFunUserConfigPath()) {
  const resolvedPath = path.resolve(String(configPath || getFunUserConfigPath()));
  if (!fs.existsSync(resolvedPath)) {
    return {
      ok: true,
      exists: false,
      raw: {},
      revision: 'missing',
      configPath: resolvedPath,
    };
  }

  let fileBuffer;
  try {
    fileBuffer = fs.readFileSync(resolvedPath);
  } catch (err) {
    return {
      ok: false,
      reason: 'read-error',
      parseError: err?.message || 'Erro ao ler arquivo de configuração',
      configPath: resolvedPath,
    };
  }

  const rawText = fileBuffer.toString('utf8');
  const parseInput = rawText.charCodeAt(0) === 0xfeff ? rawText.slice(1) : rawText;

  let parsed;
  try {
    parsed = JSON.parse(parseInput);
  } catch (err) {
    return {
      ok: false,
      reason: 'malformed-json',
      parseError: err?.message || 'JSON inválido',
      configPath: resolvedPath,
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      reason: 'malformed-json',
      parseError: 'O JSON raiz da configuração deve ser um objeto',
      configPath: resolvedPath,
    };
  }

  return {
    ok: true,
    exists: true,
    raw: parsed,
    revision: computeSha256Revision(fileBuffer),
    configPath: resolvedPath,
  };
}

function isSqliteModuleLoadError(err) {
  const code = String(err?.code || '');
  const msg = String(err?.message || '');
  return (
    code === 'ERR_DLOPEN_FAILED' ||
    code === 'MODULE_NOT_FOUND' ||
    code === 'ERR_MODULE_NOT_FOUND' ||
    /NODE_MODULE_VERSION|ERR_DLOPEN_FAILED|was compiled against a different Node\.js version|Could not locate the bindings file|Cannot find module/i.test(msg)
  );
}

/**
 * Lê passivamente um arquivo SQLite para verificar existência da chave `creds` em `auth_state`.
 * Tenta primeiro via `better-sqlite3` e faz fallback para `node:sqlite` apenas quando o
 * carregamento/instanciação do módulo nativo falhar (ex.: incompatibilidade de ABI no Electron).
 *
 * @param {string} dbPath
 * @returns {Promise<boolean>}
 */
async function readSqliteHasAuthCreds(dbPath) {
  let betterSqliteLoadOrInitFailed = false;
  let db = null;
  try {
    const Database = (await import('better-sqlite3')).default;
    db = new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch (err) {
    if (isSqliteModuleLoadError(err)) {
      betterSqliteLoadOrInitFailed = true;
    } else {
      return false;
    }
  }

  if (db) {
    try {
      const hasTable = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_state'")
        .get();
      if (!hasTable) return false;
      const credsRow = db.prepare("SELECT 1 FROM auth_state WHERE key = 'creds'").get();
      return Boolean(credsRow);
    } catch {
      return false;
    } finally {
      try {
        db.close();
      } catch {
        // ignora falha ao fechar handle readonly
      }
    }
  }

  if (!betterSqliteLoadOrInitFailed) {
    return false;
  }

  let syncDb = null;
  try {
    const { DatabaseSync } = await import('node:sqlite');
    syncDb = new DatabaseSync(dbPath, { readOnly: true });
    const hasTable = syncDb
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='auth_state'")
      .get();
    if (!hasTable) return false;
    const credsRow = syncDb.prepare("SELECT 1 FROM auth_state WHERE key = 'creds'").get();
    return Boolean(credsRow);
  } catch {
    return false;
  } finally {
    if (syncDb) {
      try {
        syncDb.close();
      } catch {
        // ignora falha ao fechar handle readonly
      }
    }
  }
}

/**
 * Verifica passivamente se há sessão Baileys salva (SQLite auth_state ou creds.json).
 * Não modifica banco nem cria diretórios.
 *
 * @param {string} dataDir
 * @returns {Promise<boolean>}
 */
export async function hasSavedWhatsAppAuth(dataDir) {
  const resolvedDataDir = path.resolve(String(dataDir || ''));
  if (!resolvedDataDir || !fs.existsSync(resolvedDataDir)) {
    return false;
  }

  const dbCandidates = [
    path.join(resolvedDataDir, 'runtime.db'),
    path.join(resolvedDataDir, 'sessions.db'),
    path.join(resolvedDataDir, 'fun.db'),
  ];

  for (const dbPath of dbCandidates) {
    if (!fs.existsSync(dbPath)) continue;
    if (await readSqliteHasAuthCreds(dbPath)) {
      return true;
    }
  }

  const possibleAuthDirs = [
    path.join(resolvedDataDir, 'baileys_auth'),
    path.join(resolvedDataDir, 'auth_info_baileys'),
    path.join(resolvedDataDir, 'session'),
    path.join(resolvedDataDir, 'auth'),
  ];

  for (const authDir of possibleAuthDirs) {
    if (fs.existsSync(path.join(authDir, 'creds.json'))) {
      return true;
    }
  }

  return false;
}

/**
 * Resolve o caminho do arquivo `.env` alvo do console usando a mesma precedência
 * de `getConsoleConfigView`: `env?.FUN_ENV_PATH` se definido, caso contrário `.env` na raiz.
 *
 * @param {Record<string, string | undefined>} [env]
 * @returns {string}
 */
export function resolveConsoleEnvPath(env = process.env) {
  const override = typeof env?.FUN_ENV_PATH === 'string' ? env.FUN_ENV_PATH.trim() : '';
  if (override) {
    return path.resolve(override);
  }
  return path.join(getProjectRootDir(), '.env');
}

/**
 * Constrói uma visão sanitizada da configuração para o console/dashboard.
 * Nunca expõe chaves secretas ou sufixos de chaves.
 *
 * @param {{ env?: Record<string, string | undefined>, configPath?: string, envPath?: string }} [options]
 */
export async function getConsoleConfigView({
  env = process.env,
  configPath = getFunUserConfigPath(),
  envPath,
} = {}) {
  const strict = readRawFunConfigStrict(configPath);
  const rawConfig = strict.ok ? strict.raw : null;
  const { dataDir, source: dataDirSource } = resolveEffectiveDataDir(env, { config: rawConfig });

  const envFileTarget =
    envPath !== undefined
      ? envPath
      : (typeof env?.FUN_ENV_PATH === 'string' && env.FUN_ENV_PATH.trim()
          ? resolveConsoleEnvPath(env)
          : undefined);
  const envFileMap = readEnvFileMap(envFileTarget);

  const secrets = {};
  for (const envVarName of SECRET_ENV_ALLOWLIST) {
    const fromEnv = hasNonEmptyValue(env?.[envVarName]) || hasNonEmptyValue(envFileMap?.[envVarName]);
    const configField = SECRET_TO_CONFIG_FIELD[envVarName];
    const fromConfig = Boolean(strict.ok && configField && hasNonEmptyValue(strict.raw?.[configField]));

    let source = 'none';
    if (fromEnv) source = 'env';
    else if (fromConfig) source = 'config';

    secrets[envVarName] = {
      configured: fromEnv || fromConfig,
      source,
      envVarName,
    };
  }

  const hasConfigFile = Boolean(strict.ok && strict.exists);
  const hasSavedAuth = await hasSavedWhatsAppAuth(dataDir);
  const groupsSelected = Boolean(
    strict.ok &&
    Array.isArray(strict.raw.groupWhitelistJids) &&
    strict.raw.groupWhitelistJids.length > 0
  );

  const missing = [];
  if (!hasConfigFile) missing.push('config_file');
  const whitelistRequired = strict.ok ? strict.raw.requireGroupWhitelist !== false : true;
  if (whitelistRequired && !groupsSelected) missing.push('group_whitelist');
  if (!hasSavedAuth) missing.push('whatsapp_auth');

  const onboarding = {
    needed: !hasConfigFile || !strict.ok || (whitelistRequired && !groupsSelected),
    pairingNeeded: !hasSavedAuth,
    missing,
    hasConfigFile,
    hasSavedAuth,
    groupsSelected,
  };

  if (!strict.ok) {
    return {
      ok: false,
      reason: strict.reason,
      parseError: strict.parseError,
      exists: true,
      malformed: true,
      revision: null,
      configPath: strict.configPath,
      dataDir,
      dataDirSource,
      values: null,
      secrets,
      onboarding,
    };
  }

  const normalized = normalizeFunConfig(strict.raw);
  const values = stripConfigSecrets(normalized);

  return {
    ok: true,
    exists: strict.exists,
    malformed: false,
    revision: strict.revision,
    configPath: strict.configPath,
    dataDir,
    dataDirSource,
    values,
    secrets,
    onboarding,
  };
}

function validateAndSanitizePatchField(key, value) {
  if (key === 'stickerStrategy') {
    if (value !== 'ladder' && value !== 'adaptive-cbr') {
      return { ok: false, error: 'stickerStrategy deve ser ladder ou adaptive-cbr' };
    }
    return { ok: true, value };
  }

  if (key === 'prefix') {
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
      return { ok: false, error: 'prefix deve ser uma string válida' };
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > 3) {
      return { ok: false, error: 'prefix deve ter entre 1 e 3 caracteres' };
    }
    return { ok: true, value: trimmed };
  }

  if (key === 'preset') {
    if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
      return { ok: false, error: 'preset deve ser uma string válida' };
    }
    const trimmed = value.trim();
    if (trimmed.length > 40) {
      return { ok: false, error: 'preset deve ter no máximo 40 caracteres' };
    }
    return { ok: true, value: trimmed };
  }

  if (key === 'dashboardHost') {
    if (typeof value !== 'string' || /[\r\n\0\s]/.test(value.trim()) || !value.trim()) {
      return { ok: false, error: 'dashboardHost inválido' };
    }
    return { ok: true, value: value.trim() };
  }

  if (key === 'dashboardAllowedOrigins') {
    if (!Array.isArray(value)) {
      return { ok: false, error: 'dashboardAllowedOrigins deve ser um array' };
    }
    const cleaned = [];
    for (const item of value) {
      if (typeof item !== 'string' || !isValidHttpUrl(item)) {
        return { ok: false, error: 'dashboardAllowedOrigins deve conter URLs http/https válidas' };
      }
      cleaned.push(item.trim());
    }
    return { ok: true, value: cleaned };
  }

  if (key === 'groupWhitelistJids') {
    if (!Array.isArray(value)) {
      return { ok: false, error: 'groupWhitelistJids deve ser um array' };
    }
    const cleaned = [];
    const seen = new Set();
    for (const item of value) {
      if (!isValidGroupJid(item)) {
        return { ok: false, error: 'Cada JID em groupWhitelistJids deve terminar com @g.us' };
      }
      const trimmed = item.trim();
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        cleaned.push(trimmed);
      }
    }
    return { ok: true, value: cleaned };
  }

  if (key === 'disabledCommands') {
    if (!Array.isArray(value)) {
      return { ok: false, error: 'disabledCommands deve ser um array de strings' };
    }
    const cleaned = [];
    for (const item of value) {
      if (typeof item !== 'string' || !item.trim() || /[\r\n\0]/.test(item)) {
        return { ok: false, error: 'disabledCommands contém item inválido' };
      }
      cleaned.push(item.trim());
    }
    return { ok: true, value: cleaned };
  }

  if (key === 'llmFeatures') {
    if (!isPlainObject(value)) {
      return { ok: false, error: 'llmFeatures deve ser um objeto' };
    }
    const cleaned = {};
    for (const [featKey, featVal] of Object.entries(value)) {
      if (typeof featVal !== 'boolean') {
        return { ok: false, error: `llmFeatures.${featKey} deve ser booleano` };
      }
      cleaned[featKey] = featVal;
    }
    return { ok: true, value: cleaned };
  }

  if (key === 'personaReasoningEffort') {
    return validEffortPatch(value)
      ? { ok: true, value }
      : { ok: false, error: 'Operação ou nível de esforço inválido' };
  }

  if (key === 'llmModels') {
    if (!isPlainObject(value)) {
      return { ok: false, error: 'llmModels deve ser um objeto' };
    }
    const cleaned = {};
    for (const [modelKey, modelVal] of Object.entries(value)) {
      if (typeof modelVal !== 'string' || /[\r\n\0]/.test(modelVal) || modelVal.trim().length > 160) {
        return { ok: false, error: `llmModels.${modelKey} deve ser uma string válida (<= 160 chars)` };
      }
      cleaned[modelKey] = modelVal.trim();
    }
    return { ok: true, value: cleaned };
  }

  if (key === 'extractionAdapters') {
    if (!isPlainObject(value)) {
      return { ok: false, error: 'extractionAdapters deve ser um objeto' };
    }
    return { ok: true, value };
  }

  if (key === 'cardTierWeights') {
    if (!isPlainObject(value)) {
      return { ok: false, error: 'cardTierWeights deve ser um objeto' };
    }
    const cleaned = {};
    for (const tier of ['1', '2', '3', '4', '5']) {
      if (Object.hasOwn(value, tier)) {
        const num = Number(value[tier]);
        if (!Number.isFinite(num) || num <= 0) {
          return { ok: false, error: `cardTierWeights.${tier} deve ser número positivo` };
        }
        cleaned[tier] = num;
      }
    }
    return { ok: true, value: cleaned };
  }

  if (URL_FIELDS.has(key)) {
    if (!isValidHttpUrl(value)) {
      return { ok: false, error: `${key} deve ser uma URL http/https válida` };
    }
    return { ok: true, value: value.trim() };
  }

  if (Object.hasOwn(INTEGER_FIELD_BOUNDS, key)) {
    const bounds = INTEGER_FIELD_BOUNDS[key];
    if (typeof value !== 'number' || !Number.isInteger(value)) {
      return { ok: false, error: `${key} deve ser um número inteiro` };
    }
    if (value < bounds.min || value > bounds.max) {
      return { ok: false, error: `${key} deve estar entre ${bounds.min} e ${bounds.max}` };
    }
    return { ok: true, value };
  }

  if (Object.hasOwn(NUMBER_FIELD_BOUNDS, key)) {
    const bounds = NUMBER_FIELD_BOUNDS[key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `${key} deve ser um número finito` };
    }
    if (value < bounds.min || value > bounds.max) {
      return { ok: false, error: `${key} deve estar entre ${bounds.min} e ${bounds.max}` };
    }
    return { ok: true, value };
  }

  // Validação baseada no tipo default conhecido
  const defaultVal = DEFAULT_FUN_CONFIG[key];
  if (typeof defaultVal === 'boolean') {
    if (typeof value !== 'boolean') {
      return { ok: false, error: `${key} deve ser booleano` };
    }
    return { ok: true, value };
  }

  if (typeof defaultVal === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return { ok: false, error: `${key} deve ser um número finito` };
    }
    return { ok: true, value };
  }

  if (Array.isArray(defaultVal)) {
    if (!Array.isArray(value)) {
      return { ok: false, error: `${key} deve ser um array` };
    }
    return { ok: true, value };
  }

  if (isPlainObject(defaultVal)) {
    if (!isPlainObject(value)) {
      return { ok: false, error: `${key} deve ser um objeto` };
    }
    return { ok: true, value };
  }

  // Strings conhecidas (ex.: dataDir, zenModel, qmpZenModel, logLevel, worldTimezone, stickerFfmpegPath, etc.)
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
    return { ok: false, error: `${key} deve ser uma string válida` };
  }
  const trimmed = value.trim();
  if ((key === 'zenModel' || key === 'qmpZenModel' || key === 'ollamaModel' || key === 'imageGenModel') && trimmed.length > 160) {
    return { ok: false, error: `${key} deve ter no máximo 160 caracteres` };
  }
  return { ok: true, value: trimmed };
}

function clonePlainClean(obj) {
  const stripped = stripConfigSecrets(obj);
  try {
    return structuredClone(stripped);
  } catch {
    return JSON.parse(JSON.stringify(stripped));
  }
}

/**
 * Aplica patch atômico e validado em `fun/config.user.json`, preservando chaves
 * legadas/desconhecidas e segredos existentes sem achatar todos os defaults.
 *
 * @param {object} params
 * @param {string} [params.configPath]
 * @param {Record<string, any>} params.patch
 * @param {string} [params.expectedRevision]
 * @param {string[] | Set<string> | 'allKnown'} [params.allowlist]
 * @param {boolean} [params.allowAllKnown=false]
 * @param {boolean} [params.confirmEmptyWhitelist=false]
 */
export function patchFunUserConfigAtomic({
  configPath = getFunUserConfigPath(),
  patch,
  expectedRevision,
  allowlist,
  allowAllKnown = false,
  confirmEmptyWhitelist = false,
} = {}) {
  const resolvedConfigPath = path.resolve(String(configPath || getFunUserConfigPath()));
  try {
    return withConfigFileLock(resolvedConfigPath, () => {
      const strict = readRawFunConfigStrict(resolvedConfigPath);
      if (!strict.ok) {
        return {
          ok: false,
          reason: 'MALFORMED_CONFIG',
          error: strict.parseError,
          configPath: strict.configPath,
        };
      }

      if (expectedRevision !== undefined && expectedRevision !== strict.revision) {
        return {
          ok: false,
          reason: 'CONFIG_CONFLICT',
          currentRevision: strict.revision,
          expectedRevision,
          configPath: strict.configPath,
        };
      }

      if (!isPlainObject(patch)) {
        return {
          ok: false,
          reason: 'VALIDATION_ERROR',
          fieldErrors: { _root: 'patch deve ser um objeto JSON' },
          rejectedFields: ['_root'],
        };
      }

      let activeAllowlist;
      if (allowlist instanceof Set) {
        activeAllowlist = allowlist;
      } else if (Array.isArray(allowlist)) {
        activeAllowlist = new Set(allowlist);
      } else if (allowAllKnown === true || allowlist === 'allKnown') {
        activeAllowlist = getKnownFunConfigKeys();
      } else {
        activeAllowlist = SAFE_CONSOLE_CONFIG_ALLOWLIST;
      }

      const fieldErrors = {};
      const rejectedFields = [];
      const sanitizedPatch = {};

      for (const key of Object.keys(patch)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
          fieldErrors[key] = 'Chave reservada não permitida';
          rejectedFields.push(key);
          continue;
        }

        if (CONFIG_SECRET_KEYS.has(key) || !activeAllowlist.has(key)) {
          fieldErrors[key] = 'Campo não permitido para alteração via patch de configuração';
          rejectedFields.push(key);
          continue;
        }

        const validated = validateAndSanitizePatchField(key, patch[key]);
        if (!validated.ok) {
          fieldErrors[key] = validated.error;
          rejectedFields.push(key);
          continue;
        }

        sanitizedPatch[key] = validated.value;
      }

      if (rejectedFields.length > 0) {
        return {
          ok: false,
          reason: 'VALIDATION_ERROR',
          fieldErrors,
          rejectedFields,
          configPath: strict.configPath,
        };
      }

      // Guarda de segurança: impedir esvaziamento silencioso de groupWhitelistJids não-vazia
      if (
        Object.hasOwn(sanitizedPatch, 'groupWhitelistJids') &&
        Array.isArray(strict.raw.groupWhitelistJids) &&
        strict.raw.groupWhitelistJids.length > 0 &&
        sanitizedPatch.groupWhitelistJids.length === 0 &&
        confirmEmptyWhitelist !== true
      ) {
        return {
          ok: false,
          reason: 'WHITELIST_EMPTY_CONFIRM_REQUIRED',
          configPath: strict.configPath,
        };
      }

      // Validação cruzada de pares min/max considerando valores existentes
      for (const [minKey, maxKey] of MIN_MAX_PAIRS) {
        if (!Object.hasOwn(sanitizedPatch, minKey) && !Object.hasOwn(sanitizedPatch, maxKey)) {
          continue;
        }
        const effectiveMin = Object.hasOwn(sanitizedPatch, minKey)
          ? sanitizedPatch[minKey]
          : (typeof strict.raw[minKey] === 'number' ? strict.raw[minKey] : DEFAULT_FUN_CONFIG[minKey]);
        const effectiveMax = Object.hasOwn(sanitizedPatch, maxKey)
          ? sanitizedPatch[maxKey]
          : (typeof strict.raw[maxKey] === 'number' ? strict.raw[maxKey] : DEFAULT_FUN_CONFIG[maxKey]);

        if (Number.isFinite(effectiveMin) && Number.isFinite(effectiveMax) && effectiveMin > effectiveMax) {
          return {
            ok: false,
            reason: 'VALIDATION_ERROR',
            fieldErrors: {
              [minKey]: `${minKey} (${effectiveMin}) não pode ser maior que ${maxKey} (${effectiveMax})`,
            },
            rejectedFields: [minKey],
            configPath: strict.configPath,
          };
        }
      }

      const nextRaw = { ...strict.raw };
      for (const [key, value] of Object.entries(sanitizedPatch)) {
        if (['llmFeatures', 'llmModels', 'personaReasoningEffort', 'cardTierWeights'].includes(key) && isPlainObject(value)) {
          nextRaw[key] = {
            ...(isPlainObject(strict.raw[key]) ? strict.raw[key] : {}),
            ...value,
          };
        } else if (key === 'extractionAdapters' && isPlainObject(value)) {
          const existingAdapters = isPlainObject(strict.raw.extractionAdapters) ? strict.raw.extractionAdapters : {};
          const mergedAdapters = { ...existingAdapters };
          for (const [adapterKey, adapterVal] of Object.entries(value)) {
            if (isPlainObject(adapterVal) && isPlainObject(existingAdapters[adapterKey])) {
              mergedAdapters[adapterKey] = { ...existingAdapters[adapterKey], ...adapterVal };
            } else {
              mergedAdapters[adapterKey] = adapterVal;
            }
          }
          nextRaw[key] = mergedAdapters;
        } else {
          nextRaw[key] = value;
        }
      }

      const serialized = `${JSON.stringify(nextRaw, null, 2)}\n`;
      atomicWriteTextFileSync(strict.configPath, serialized);
      const newRevision = computeSha256Revision(Buffer.from(serialized, 'utf8'));

      const savedFields = Object.keys(sanitizedPatch);
      const restartRequiredFields = savedFields.filter((field) => RESTART_REQUIRED_FIELDS.has(field));

      return {
        ok: true,
        revision: newRevision,
        restartRequiredFields,
        savedFields,
        persistedRaw: clonePlainClean(nextRaw),
      };
    });
  } catch (err) {
    if (err?.code === 'CONFIG_LOCK_BUSY') {
      return {
        ok: false,
        code: 'CONFIG_LOCK_BUSY',
        reason: 'CONFIG_LOCK_BUSY',
        configPath: resolvedConfigPath,
      };
    }
    throw err;
  }
}

function findStillActiveSecretSources({
  key,
  targetEnvPath,
  env = process.env,
  configPath,
  clear = false,
  writtenValue = '',
  inspectRootEnvFallbacks = false,
}) {
  const stillActiveSources = [];
  const projectRoot = path.resolve(getProjectRootDir());
  const resolvedTarget = path.resolve(targetEnvPath);

  if (inspectRootEnvFallbacks) {
    const siblingCandidates = [
      { label: '.env', filePath: path.join(projectRoot, '.env') },
      { label: '.env.local', filePath: path.join(projectRoot, '.env.local') },
      { label: 'fun/.env', filePath: path.join(projectRoot, 'fun', '.env') },
    ];

    for (const candidate of siblingCandidates) {
      const candidateResolved = path.resolve(candidate.filePath);
      if (candidateResolved === resolvedTarget) continue;
      try {
        const content = fs.readFileSync(candidateResolved, 'utf-8');
        const parsed = parseEnv(content);
        if (hasNonEmptyValue(parsed?.[key])) {
          stillActiveSources.push(candidate.label);
        }
      } catch {
        // ignora arquivo secundário ausente
      }
    }
  }

  const effectiveConfigPath = configPath
    ? path.resolve(String(configPath))
    : (typeof env?.FUN_USER_CONFIG_PATH === 'string' && env.FUN_USER_CONFIG_PATH.trim()
        ? path.resolve(env.FUN_USER_CONFIG_PATH.trim())
        : getFunUserConfigPath());

  const configField = SECRET_TO_CONFIG_FIELD[key];
  if (configField) {
    const strict = readRawFunConfigStrict(effectiveConfigPath);
    if (strict.ok && hasNonEmptyValue(strict.raw?.[configField])) {
      stillActiveSources.push(`config.${configField}`);
    }
  }

  if (hasNonEmptyValue(env?.[key])) {
    const envVal = String(env[key]).trim();
    if (clear === true || envVal !== writtenValue) {
      stillActiveSources.push(`env:${key}`);
    }
  }

  return stillActiveSources;
}

/**
 * Grava ou remove um segredo permitido exclusivamente no arquivo `.env` de forma atômica.
 * Nunca escreve em `fun/config.user.json` e nunca ecoa o valor do segredo.
 *
 * @param {{ envPath?: string, env?: Record<string, string | undefined>, configPath?: string, key: string, value?: string, clear?: boolean }} params
 */
export function writeEnvSecretAtomic({
  envPath,
  env = process.env,
  configPath,
  key,
  value,
  clear = false,
} = {}) {
  const normalizedKey = String(key || '').trim();
  if (!SECRET_ENV_ALLOWLIST_SET.has(normalizedKey)) {
    return {
      ok: false,
      reason: 'SECRET_KEY_NOT_ALLOWED',
      key: normalizedKey,
    };
  }

  const hasEnvOverride = typeof env?.FUN_ENV_PATH === 'string' && env.FUN_ENV_PATH.trim() !== '';
  const hasExplicitEnvPath =
    envPath !== undefined && envPath !== null && String(envPath).trim() !== '';
  const targetEnvPath = hasExplicitEnvPath
    ? path.resolve(String(envPath).trim())
    : resolveConsoleEnvPath(env);
  const rootEnvPath = path.resolve(path.join(getProjectRootDir(), '.env'));
  const inspectRootEnvFallbacks = !hasEnvOverride && targetEnvPath === rootEnvPath;

  if (clear === true) {
    let fileExists = true;
    try {
      fs.readFileSync(targetEnvPath, 'utf-8');
    } catch (readErr) {
      if (readErr?.code === 'ENOENT') {
        fileExists = false;
      } else {
        throw readErr;
      }
    }

    if (fileExists) {
      updateEnvFile(targetEnvPath, {}, { removeKeys: [normalizedKey] });
    }

    const stillActiveSources = findStillActiveSecretSources({
      key: normalizedKey,
      targetEnvPath,
      env,
      configPath,
      clear: true,
      inspectRootEnvFallbacks,
    });
    const stillConfigured = stillActiveSources.length > 0;
    const warning = stillActiveSources.length > 0
      ? `Chave ${normalizedKey} removida do arquivo alvo, mas ainda está ativa em: ${stillActiveSources.join(', ')}.`
      : null;

    return {
      ok: true,
      key: normalizedKey,
      configured: stillConfigured,
      envPath: targetEnvPath,
      stillActiveSources,
      warning,
    };
  }

  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) {
    return {
      ok: false,
      reason: 'INVALID_SECRET_VALUE',
      key: normalizedKey,
    };
  }

  const trimmedValue = value.trim();
  if (!trimmedValue) {
    return {
      ok: false,
      reason: 'INVALID_SECRET_VALUE',
      key: normalizedKey,
    };
  }

  updateEnvFile(targetEnvPath, { [normalizedKey]: trimmedValue });
  const stillActiveSources = findStillActiveSecretSources({
    key: normalizedKey,
    targetEnvPath,
    env,
    configPath,
    clear: false,
    writtenValue: trimmedValue,
    inspectRootEnvFallbacks,
  });
  const warning = stillActiveSources.length > 0
    ? `Chave ${normalizedKey} salva no arquivo alvo, mas outras fontes ainda estão definidas: ${stillActiveSources.join(', ')}.`
    : null;

  return {
    ok: true,
    key: normalizedKey,
    configured: true,
    envPath: targetEnvPath,
    stillActiveSources,
    warning,
  };
}

export default {
  SECRET_ENV_ALLOWLIST,
  resolveConsoleEnvPath,
  withConfigFileLock,
  readRawFunConfigStrict,
  getConsoleConfigView,
  patchFunUserConfigAtomic,
  writeEnvSecretAtomic,
  hasSavedWhatsAppAuth,
};
