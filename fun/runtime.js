/**
 * Runtime standalone do bot Fun.
 * Reusa core TMB (Baileys auth/SQLite, parseMessage, sender, contact names)
 * sem carregar fluxos ou config.user.json do interpreter.
 */

import makeWASocket, {
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  makeCacheableSignalKeyStore,
} from 'baileys';
import { Boom } from '@hapi/boom';
import pino from 'pino';
import qrcode from 'qrcode-terminal';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Timeout do probe de IA no boot. `checkZenConnectivity` dispara uma
 * micro-completion real, então valores curtos (1,5 s) davam falso negativo em
 * modelos com latência normal (3-8 s) e jogavam o bot no modo econômico,
 * desligando persona, memória e eventos até o próximo restart.
 * O próprio checkZenConnectivity limita o valor a 10 s — não adianta passar mais.
 */
const ZEN_BOOT_PROBE_TIMEOUT_MS = 10_000;

import { initDb, closeDb, getContactDisplayName, upsertContactDisplayName, getDbDataDir } from '../db/index.js';
import { useSqliteAuthState } from '../db/authState.js';
import { parseMessage } from '../engine/messageParser.js';
import {
  sendTextMessage as sendTextMessageOriginal,
  sendImageMessage as sendImageMessageOriginal,
  sendStickerMessage as sendStickerMessageOriginal,
  sendAudioStickerMessage as sendAudioStickerMessageOriginal,
  sendVideoMessage as sendVideoMessageOriginal,
  sendSocialAlbumMenu as sendSocialAlbumMenuOriginal,
  sendSocialPhotos as sendSocialPhotosOriginal,
} from '../engine/sender.js';
import { createCommandQueueManager } from '../runtime/commandQueue.js';
import { createOutputQueue } from '../runtime/outputQueue.js';
import { resolveCommandQueueRouting } from './commandQueueRouting.js';

let _outputQueueInstance = null;

export function setOutputQueue(q) { _outputQueueInstance = q; }

function enqueueFunOutput(jid, options, send, { propagateError = false } = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  if (!_outputQueueInstance) return send();

  return new Promise((resolve, reject) => {
    const result = _outputQueueInstance.enqueue({
      jid,
      priority: opts.priority || 'reply',
      coalesceKey: opts.coalesceKey || '',
      onCoalesced: () => resolve({ skipped: true, reason: 'output-coalesced' }),
      send: async () => {
        try {
          const sent = await send();
          resolve(sent);
        } catch (error) {
          if (propagateError) {
            reject(error);
            throw error;
          }
          const failure = { skipped: true, reason: String(error?.message || error) };
          resolve(failure);
          throw error;
        }
      },
    });

    if (!result.accepted) {
      resolve({ skipped: true, reason: result.reason || 'output-queue-rejected' });
    }
  });
}

async function sendTextMessage(sock, jid, text, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  return enqueueFunOutput(jid, opts, () => sendTextMessageOriginal(sock, jid, text, { ...opts, skipGuard: true }));
}

async function sendImageMessage(sock, jid, payload, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  return enqueueFunOutput(jid, opts, () => sendImageMessageOriginal(sock, jid, payload, { ...opts, skipGuard: true }));
}

async function sendStickerMessage(sock, jid, buffer, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  return enqueueFunOutput(jid, opts, () => sendStickerMessageOriginal(sock, jid, buffer, { ...opts, skipGuard: true }));
}

async function sendVideoMessage(sock, jid, buffer, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  return enqueueFunOutput(jid, opts, () => sendVideoMessageOriginal(sock, jid, buffer, { ...opts, skipGuard: true }));
}

export async function sendSocialAlbumMenu(sock, jid, payload, options = {}) {
  return enqueueFunOutput(jid, options, () => sendSocialAlbumMenuOriginal(sock, jid, payload, { ...options, skipGuard: true }), { propagateError: true });
}

async function sendSocialPhotos(sock, jid, photos, options = {}) {
  return enqueueFunOutput(jid, options, () => sendSocialPhotosOriginal(sock, jid, photos, { ...options, skipGuard: true }));
}

async function sendAudioStickerMessage(sock, jid, payload, options = {}) {
  const opts = options && typeof options === 'object' ? { ...options } : {};
  return enqueueFunOutput(jid, opts, () => sendAudioStickerMessageOriginal(sock, jid, payload, { ...opts, skipGuard: true }));
}
import { resolveIncomingActorJid } from '../runtime/contactUtils.js';
import { createLidIdentityMigrationService, normalizeIdentityJid } from '../runtime/lidIdentityMigration.js';
import { createInstanceLock } from '../runtime/instanceLock.js';
import { createReconnectController } from '../runtime/reconnectController.js';
import { createFunModule } from './index.js';
import { loadFunUserConfig, resolveEffectiveDataDir } from './config.js';
import { runFunSetupWizard, shouldRunFunWizard } from './wizard.js';
import { startFunDashboardServer } from './dashboard/server.js';
import { extractMentionedJids } from './utils/mentions.js';
import { loadGroupIdentity, resolveContactIdentity } from './utils/identity.js';
import { resolvePersonaMentions } from './utils/personaMentions.js';
import { rememberIncomingStickerAudio } from '../utils/stickerAudioCache.js';
import { syncGroupSubjects, syncGroupSubjectsFromEvents } from './utils/groupNameSync.js';
import { createAuditBus } from './tui/auditBus.js';
import { createRenderer } from './tui/renderer.js';
import { createFunTui } from './tui/index.js';
import { renderAuditPanel } from './tui/panels/auditPanel.js';
import { renderHealthPanel } from './tui/panels/healthPanel.js';
import { renderEconomyPanel } from './tui/panels/economyPanel.js';
import { renderLlmPanel } from './tui/panels/llmPanel.js';
import { renderGroupsPanel } from './tui/panels/groupsPanel.js';
import { getFunCommandCountersByScope } from './commands/router.js';
import { getLlmMetrics, inventTemplateAlert, subscribeLlmCalls } from './llm/llmMetrics.js';
import { resolveZenEndpoint } from './llm/zenEndpoint.js';
import { checkZenConnectivity } from './llm/zenHealthCheck.js';
import { createChildMessage, validateSupervisorCommand } from './runtimeControl.js';

function resolveDisconnectReasonName(statusCode) {
  const entry = Object.entries(DisconnectReason).find(([, code]) => Number(code) === Number(statusCode));
  return entry?.[0] || String(statusCode ?? 'unknown');
}

function extractQuotedMessageId(msg) {
  const queue = [msg?.message || {}]; const seen = new Set();
  while (queue.length) { const node = queue.shift(); if (!node || typeof node !== 'object' || seen.has(node)) continue; seen.add(node);
    const contexts = [node.contextInfo, node.extendedTextMessage?.contextInfo, node.audioMessage?.contextInfo, node.imageMessage?.contextInfo, node.videoMessage?.contextInfo, node.documentMessage?.contextInfo];
    for (const context of contexts) { const id = String(context?.stanzaId || '').trim(); if (id) return id; }
    for (const value of Object.values(node)) if (value && typeof value === 'object') queue.push(value);
  } return '';
}

export function extractQuotedText(msg) {
  const queue = [msg?.message || {}];
  const seen = new Set();

  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);

    const contexts = [
      node.contextInfo,
      node.extendedTextMessage?.contextInfo,
      node.imageMessage?.contextInfo,
      node.videoMessage?.contextInfo,
      node.documentMessage?.contextInfo,
      node.documentWithCaptionMessage?.message?.documentMessage?.contextInfo,
    ];
    for (const context of contexts) {
      const quoted = context?.quotedMessage;
      if (!quoted || typeof quoted !== 'object') continue;
      const text = [
        quoted.conversation,
        quoted.extendedTextMessage?.text,
        quoted.imageMessage?.caption,
        quoted.videoMessage?.caption,
        quoted.documentMessage?.caption,
        quoted.documentWithCaptionMessage?.message?.documentMessage?.caption,
      ].find((value) => String(value || '').trim());
      if (text) return String(text).replace(/[\r\n]+/g, ' ').trim().slice(0, 500);
    }

    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') queue.push(value);
    }
  }

  return '';
}

export function persistFunContactIdentity(contact, {
  identityMap = null,
  source = 'fun-runtime-contact',
  now = Date.now(),
  upsert = upsertContactDisplayName,
} = {}) {
  const { jid, displayName } = resolveContactIdentity(contact, identityMap);
  if (!jid || !displayName || typeof upsert !== 'function') return { jid, displayName, persisted: false };

  const persisted = Boolean(upsert({
    jid,
    displayName,
    source,
    updatedAt: Number(now) || Date.now(),
  }));
  return { jid, displayName, persisted };
}

/**
 * Extrai a identidade de quem enviou uma WAMessage. O histórico do Baileys
 * entrega WAMessage em `messaging-history.set`; ele não passa por
 * `messages.upsert` de tipo `notify`.
 */
export function persistFunMessageIdentity(message, {
  actorJid = '',
  identityMap = null,
  source = 'fun-runtime-message',
  historical = source === 'fun-runtime-history-message',
  now = Date.now(),
  upsert = upsertContactDisplayName,
} = {}) {
  const item = message && typeof message === 'object' ? message : {};
  const key = item.key && typeof item.key === 'object' ? item.key : {};
  if (key.fromMe) return { jid: '', displayName: '', persisted: false };

  if (!historical && identityMap?.learnFromMessageKey?.(key, actorJid) === false) {
    return { jid: '', displayName: '', persisted: false };
  }
  const candidates = key.participant || key.senderJid || key.participantLid || key.senderLid
    ? [key.participant, key.senderJid, key.participantLid, key.participant_lid, key.senderLid, key.sender_lid,
      key.participantAlt, key.participant_alt, key.participantPn, key.participant_pn, key.senderPn, key.sender_pn]
    : [key.remoteJid, key.remote_jid, key.remoteJidAlt, key.remote_jid_alt];
  const ids = [...new Set(candidates.map(normalizeIdentityJid).filter(Boolean))];
  const lids = ids.filter(id => id.endsWith('@lid'));
  if (lids.length > 1) return { jid: '', displayName: '', persisted: false };
  if (historical && !lids.length) return { jid: '', displayName: '', persisted: false };
  return persistFunContactIdentity({
    id: lids[0] || actorJid || ids[0] || '',
    name: item.pushName || item.pushname || '',
  }, {
    identityMap: historical ? null : identityMap,
    source,
    now,
    upsert,
  });
}

/**
 * O Baileys 7 mantém o vínculo LID→PN recebido do WhatsApp. O LID continua
 * sendo a identidade primária; o PN retornado aqui só viabiliza a migração
 * idempotente dos dados legados.
 */
export async function resolveBaileysLidMappings(sock, jids, identityMap = null, isCurrent = () => true) {
  const mapping = sock?.signalRepository?.lidMapping;
  if (typeof mapping?.getPNForLID !== 'function' || !Array.isArray(jids)) return [];
  const mappings = [];
  const seen = new Set();
  for (const raw of jids) {
    const lid = normalizeIdentityJid(raw);
    if (!lid.endsWith('@lid') || seen.has(lid)) continue;
    seen.add(lid);
    try {
      const revision = identityMap?.getRevision?.();
      const pn = normalizeIdentityJid(await mapping.getPNForLID(lid));
      if (!isCurrent()) break;
      if (revision !== identityMap?.getRevision?.()) continue;
      if (!pn.endsWith('@s.whatsapp.net')) continue;
      if (identityMap && !identityMap.remember(lid, pn)) continue;
      mappings.push({ lid, pn });
    } catch {
      // O mapa local pode ainda não estar sincronizado.
    }
  }
  return mappings;
}

// Uma troca de vínculo exige que as duas consultas locais concordem na geração atual.
export async function confirmCachedLidPair(sock, lid, pn, isCurrent = () => true) {
  const mapping = sock?.signalRepository?.lidMapping;
  if (!mapping?.getPNForLID || !mapping?.getLIDForPN || !isCurrent()) return false;
  try {
    const [actualPn, actualLid] = await Promise.all([
      mapping.getPNForLID(lid),
      mapping.getLIDForPN(pn, { useUSync: false }),
    ]);
    return isCurrent() && normalizeIdentityJid(actualPn) === pn && normalizeIdentityJid(actualLid) === lid;
  } catch {
    return false;
  }
}

export function createIdentityCandidateTracker() {
  const candidates = new Map();
  function track(lid, pn) {
    const prior = candidates.get(lid);
    if (prior && prior === candidates.get(pn) && prior.lid === lid && prior.pn === pn) return prior;
    const candidate = { lid, pn };
    candidates.set(lid, candidate);
    candidates.set(pn, candidate);
    return candidate;
  }
  function isCurrent(candidate) {
    return candidates.get(candidate.lid) === candidate && candidates.get(candidate.pn) === candidate;
  }
  return { track, isCurrent, get: jid => candidates.get(jid) };
}

function extractQuotedParticipant(msg) {
  const queue = [msg?.message || {}];
  const seen = new Set();

  while (queue.length) {
    const node = queue.shift();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);

    const contexts = [
      node.contextInfo,
      node.extendedTextMessage?.contextInfo,
      node.audioMessage?.contextInfo,
      node.imageMessage?.contextInfo,
      node.videoMessage?.contextInfo,
      node.documentMessage?.contextInfo,
      node.documentWithCaptionMessage?.message?.documentMessage?.contextInfo,
      node.buttonsResponseMessage?.contextInfo,
      node.templateButtonReplyMessage?.contextInfo,
      node.buttonsMessage?.contextInfo,
      node.listResponseMessage?.contextInfo,
      node.interactiveResponseMessage?.contextInfo,
    ];

    for (const ctx of contexts) {
      const p = String(ctx?.participant || ctx?.participantAlt || ctx?.participantPn || '').trim();
      if (p) return p;
    }

    const nested = [
      node.ephemeralMessage?.message,
      node.viewOnceMessage?.message,
      node.viewOnceMessageV2?.message,
      node.viewOnceMessageV2Extension?.message,
      node.documentWithCaptionMessage?.message,
      node.editedMessage?.message,
    ];
    for (const child of nested) {
      if (child && typeof child === 'object') queue.push(child);
    }
  }

  return '';
}

function isSocketReady(sock) {
  if (!sock) return false;
  if (sock.user?.id || sock.user?.lid || sock.authState?.creds?.me?.id) return true;
  return false;
}

/**
 * Espera conexão aberta com gate acoplado ao socket (sem race).
 * Baileys às vezes demora / falha em "init queries" sem derrubar a sessão.
 */
function createConnectionOpenGate({ timeoutMs = 5 * 60_000 } = {}) {
  let resolved = false;
  let resolveFn = () => {};
  const promise = new Promise((resolve) => {
    resolveFn = resolve;
  });

  const signalOpen = (reason = 'open') => {
    if (resolved) return;
    resolved = true;
    resolveFn({ reason });
  };

  const cancel = (reason = 'cancelled') => {
    if (resolved) return;
    resolved = true;
    resolveFn({ reason, cancelled: true });
  };

  const wait = async (sock) => {
    if (isSocketReady(sock)) {
      signalOpen('already-ready');
      return promise;
    }

    const poll = setInterval(() => {
      if (isSocketReady(sock)) {
        clearInterval(poll);
        signalOpen('poll-ready');
      }
    }, 500);
    poll.unref?.();

    const timer = setTimeout(() => {
      clearInterval(poll);
      if (isSocketReady(sock)) {
        signalOpen('timeout-but-ready');
        return;
      }
      if (!resolved) {
        resolved = true;
        resolveFn({ reason: 'timeout', timedOut: true });
      }
    }, timeoutMs);
    timer.unref?.();

    const result = await promise;
    clearInterval(poll);
    clearTimeout(timer);
    return result;
  };

  return { signalOpen, cancel, wait };
}

/**
 * Resolve os caminhos de runtime (data dir + lock) pela FONTE ÚNICA de
 * precedência (`fun/config.js#resolveEffectiveDataDir`): `TMB_DATA_DIR` >
 * `dataDir` da config > `data/fun/`.
 *
 * Antes desta função o runtime lia `config.dataDir` PRIMEIRO. Com
 * `TMB_DATA_DIR=/a` e `config.dataDir=/b` o bootstrap/banco iam para `/a` e o
 * lock ia para `/b`, permitindo duas instâncias "com lock" escrevendo o mesmo
 * SQLite. Pura de propósito: o teste prova a resolução sem conectar WhatsApp.
 *
 * @param {{ env?: Record<string, string | undefined>, config?: object | null }} [options]
 * @returns {{ dataDir: string, lockPath: string, source: 'env' | 'config' | 'default' }}
 */
export function resolveRuntimeDataPaths({ env = process.env, config = null } = {}) {
  const { dataDir, source } = resolveEffectiveDataDir(env, { config });
  return { dataDir, lockPath: path.join(dataDir, 'fun-runtime.lock'), source };
}

/**
 * Garante que o diretório do lock é o MESMO em que o SQLite foi aberto.
 *
 * `db/index.js` congela o diretório no import; se a config/ambiente pedirem
 * outro caminho, não dá para "consertar" depois sem reabrir o banco — então o
 * boot falha explícito em vez de rodar com lock e banco em pastas diferentes.
 *
 * @param {{ dataDir: string, dbDataDir?: string }} params
 * @returns {{ dataDir: string, dbDataDir: string }}
 */
export function assertRuntimeDataDirAligned({ dataDir, dbDataDir = getDbDataDir() }) {
  const resolvedRuntime = path.resolve(String(dataDir || ''));
  const resolvedDb = path.resolve(String(dbDataDir || ''));
  if (resolvedRuntime !== resolvedDb) {
    throw new Error(
      `[fun] Diretório de dados divergente: lock/SQLite deveriam usar o mesmo caminho. ` +
        `runtime=${resolvedRuntime} banco=${resolvedDb}. ` +
        `Defina TMB_DATA_DIR=${resolvedRuntime} (ou remova "dataDir" da config) e reinicie — ` +
        `rodar com caminhos diferentes faz dois processos deterem o mesmo "lock" em pastas distintas.`
    );
  }
  return { dataDir: resolvedRuntime, dbDataDir: resolvedDb };
}

/**
 * @param {{
 *   config?: object,
 *   skipWizard?: boolean,
 *   managed?: boolean,
 *   onControlEvent?: (msg: object) => (void | Promise<void>),
 *   controlBridge?: object,
 * }} [options]
 */
export async function startFunBot(options = {}) {
  const managed = Boolean(options.managed);
  const skipWizard = Boolean(options.skipWizard || managed);
  const onControlEvent = typeof options.onControlEvent === 'function' ? options.onControlEvent : null;
  const controlBridge = options.controlBridge || null;
  const startedAt = Date.now();

  function emitControl(type, payload) {
    if (!onControlEvent) return null;
    let msg;
    try {
      msg = createChildMessage(type, payload);
    } catch {
      return null;
    }
    if (!msg) return null;
    try {
      return onControlEvent(msg);
    } catch {
      return null;
    }
  }

  let config = options.config || loadFunUserConfig();
  // Mesma conta do bootstrap (`fun/start.js`) e do SQLite (`db/index.js`).
  const { dataDir, lockPath, source } = resolveRuntimeDataPaths({ config });

  // Emite hello antes de initDb() / connectToWhatsApp().
  emitControl('child:hello', {
    pid: process.pid,
    dataDir,
    startedAt,
    mode: managed ? 'managed' : 'cli',
  });

  const instanceLock = createInstanceLock(lockPath);
  const releaseLock = () => {
    try {
      instanceLock.release();
    } catch {
      // ignore
    }
  };

  let stopWorldClockRef = null;
  let stopLlmKeepAliveRef = null;
  let stopTuiRef = null;
  let shutdownHandler = null;

  const onSigInt = () => {
    if (shutdownHandler) {
      void shutdownHandler({ reason: 'SIGINT', exitProcess: true });
      return;
    }
    try { closeDb(); } catch {}
    releaseLock();
    process.exit(0);
  };
  const onSigTerm = () => {
    if (shutdownHandler) {
      void shutdownHandler({ reason: 'SIGTERM', exitProcess: true });
      return;
    }
    try { closeDb(); } catch {}
    releaseLock();
    process.exit(0);
  };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);
  process.once('exit', () => {
    try { stopWorldClockRef?.(); } catch {}
    try { stopLlmKeepAliveRef?.(); } catch {}
    try { stopTuiRef?.(); } catch {}
    releaseLock();
  });

  try {
    emitControl('child:phase', { phase: 'locking' });
    // Falha ANTES de criar/pegar o lock: nunca deixar um lock órfão apontando
    // para um diretório que o banco não usa.
    assertRuntimeDataDirAligned({ dataDir });
    instanceLock.acquire();
  } catch (err) {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    emitControl('child:error', {
      code: err?.code || 'BOOT_LOCK_FAILED',
      message: String(err?.message || err),
      fatal: true,
    });
    throw err;
  }

  // Baileys no console polui o inquirer — só erros
  // Pino em stderr: evita corromper o painel da TUI no stdout (research.md §3)
  const baileysLogger = pino(
    { level: config.debugMode ? 'info' : 'error' },
    pino.destination(2)
  );
  const logger = baileysLogger;

  try {
    emitControl('child:phase', { phase: 'db-init' });
    await initDb();
  } catch (err) {
    process.removeListener('SIGINT', onSigInt);
    process.removeListener('SIGTERM', onSigTerm);
    releaseLock();
    emitControl('child:error', {
      code: err?.code || 'DB_INIT_FAILED',
      message: String(err?.message || err),
      fatal: true,
    });
    throw err;
  }
  const lidIdentityMigration = createLidIdentityMigrationService({ getLogger: () => logger });
  console.log(`[fun] Banco isolado em: ${dataDir} (origem: ${source})`);
  console.log(
    `[fun] Respostas de comando: ${
      config.replyCommandsInPrivate !== false
        ? 'PRIVADO (exceções: aposta/panelinha/social)'
        : 'GRUPO'
    }`
  );

  const activeAdapters = Object.entries(config.extractionAdapters || {})
    .filter(([_, v]) => v?.enabled)
    .map(([k]) => k);
  if (activeAdapters.length > 0) {
    console.log(`[fun] Adaptadores de extração ativos: ${activeAdapters.join(', ')}`);
  }

  // Auto-probing do endpoint Zen / LLM no boot
  emitControl('child:phase', { phase: 'llm-probe' });
  if (config.zenEnabled === false || process.env.FUN_DISABLE_LIVE_LLM === '1') {
    console.log('[fun] Modo de IA: MODO ECONÔMICO (100% templates estáticos em pt-BR, latência zero)');
  } else {
    try {
      // O probe dispara uma micro-completion real: 1,5 s era curto demais e
      // derrubava modelos com latência normal (3-8 s) para o modo econômico.
      const zenCheck = await checkZenConnectivity(config, { timeoutMs: ZEN_BOOT_PROBE_TIMEOUT_MS });
      if (zenCheck.online) {
        console.log(`[fun] Modo de IA: ONLINE via ${zenCheck.baseUrl} (modelo: ${zenCheck.model})`);
      } else {
        console.log(`[fun] AVISO: Endpoint Zen inacessível em ${zenCheck.baseUrl} (${zenCheck.reason || 'offline'}).`);
        console.log('[fun] Chaveando para MODO ECONÔMICO automático (100% templates offline, latência zero).');
        config = { ...config, zenEnabled: false };
      }
    } catch {
      console.log('[fun] Chaveando para MODO ECONÔMICO automático (100% templates offline).');
      config = { ...config, zenEnabled: false };
    }
  }

  const getConfig = () => config;

  let socketGeneration = 0;
  let currentSocket = null;

  const commandQueue = createCommandQueueManager({
    maxConcurrency: Number(config.commandMaxConcurrency ?? 20),
    fastConcurrency: Number(config.commandFastConcurrency ?? 8),
    stateConcurrency: Number(config.commandStateConcurrency ?? 4),
    heavyConcurrency: Number(config.commandHeavyConcurrency ?? 8),
    maxQueueSize: Number(config.commandQueueMax ?? 20000),
    warnThreshold: Number(config.commandQueueWarnThreshold ?? 2000),
    // Handlers podem aguardar geração de IA e não consomem AbortSignal; a
    // capacidade máxima da fila é o backpressure, não timeout silencioso.
    fastTaskTimeoutMs: 0,
    stateTaskTimeoutMs: 0,
    heavyTaskTimeoutMs: 0,
    fastMaxDurationMs: 0,
    stateMaxDurationMs: 0,
    heavyMaxDurationMs: 0,
  });

  const outputQueue = createOutputQueue({
    globalConcurrency: Number(config.outputConcurrency ?? 8),
    jidGapMs: Number(config.outputJidGapMs ?? 250),
    maxCoalesceDelayMs: Number(config.outputCoalesceDelayMs ?? 1000),
    maxQueueSize: Number(config.outputQueueMax ?? 10000),
  });
  setOutputQueue(outputQueue);

  const pendingIdentityConfirmations = new Map();
  const identityCandidates = createIdentityCandidateTracker();
  const funModule = createFunModule({
    confirmIdentityPair: pair => {
      const candidate = identityCandidates.track(pair.lid, pair.pn);
      const result = pair.needsConfirmation ? { ok: false } : lidIdentityMigration.migratePair(pair);
      if (!result.ok && !pair.confirmedRemap && currentSocket) {
        const sock = currentSocket;
        const generation = socketGeneration;
        const key = pair.lid + '|' + pair.pn + '|' + generation;
        if (!pendingIdentityConfirmations.has(key)) {
          const isCurrent = () => currentSocket === sock && socketGeneration === generation && identityCandidates.isCurrent(candidate);
          const flight = Promise.resolve().then(async () => {
            if (await confirmCachedLidPair(sock, pair.lid, pair.pn, isCurrent) && isCurrent()) {
              funModule.identityMap.remember(pair.lid, pair.pn, { confirmedRemap: true });
            }
          }).finally(() => pendingIdentityConfirmations.delete(key));
          pendingIdentityConfirmations.set(key, flight);
        }
      }
      return result;
    },
    getConfig,
    getLogger: () => logger,
    sendText: sendTextMessage,
    sendImage: sendImageMessage,
    sendSticker: sendStickerMessage,
    sendVideo: sendVideoMessage,
    sendAlbumMenu: sendSocialAlbumMenu,
    sendSocialPhotos,
    sendAudioSticker: sendAudioStickerMessage,
    dispatchPersonaAutonomousAction: async ({ sock, scopeKey, action, quoteSource, messageKey, mentionUsers }) => {
      const priority = 'flavor';
      const coalesceKey = `persona-autonomy:${scopeKey}`;
      const effectiveQuoteSource = action?.targetQuoteSource || quoteSource;
      const effectiveKey = action?.targetKey || action?.targetMessageKey || messageKey || effectiveQuoteSource?.key;
      const quoted = effectiveQuoteSource?.key ? { quoted: effectiveQuoteSource } : undefined;
      if (action?.type === 'text') {
        const { text, mentions } = await resolvePersonaMentions({
          sock, groupJid: scopeKey, text: action.text, identityMap: funModule.identityMap, getContactDisplayName, mentionUsers,
        });
        return sendTextMessage(sock, scopeKey, text, { priority, coalesceKey, mentions, ...(quoted || {}) });
      }
      if (action?.type === 'sticker' || action?.type === 'sticker_buffer') {
        return sendStickerMessage(sock, scopeKey, action.stickerBuffer, { priority, coalesceKey, ...(quoted || {}) });
      }
      if (action?.type === 'react') {
        const targetKey = effectiveKey;
        if (!targetKey || typeof sock?.sendMessage !== 'function') {
          return { skipped: true, reason: 'reaction-target-unavailable' };
        }
        return enqueueFunOutput(scopeKey, { priority, coalesceKey }, () => sock.sendMessage(scopeKey, {
          react: { text: action.emoji, key: targetKey },
        }));
      }
      return { skipped: true, reason: 'unsupported-autonomous-action' };
    },
    getContactDisplayName,
    getSock: () => currentSocket,
  });
  funModule.init();
  funModule.identityMap.restore(lidIdentityMigration.loadAliases());

  function registerLidMapping(mapping, source) {
    const lid = normalizeIdentityJid(mapping?.lid);
    const pn = normalizeIdentityJid(mapping?.pn);
    const ok = funModule.identityMap.remember(lid, pn);
    if (!ok) logger.warn?.({ lid, pn, source }, 'LID mapping deferred');
    return { ok };
  }
  let saveCreds = null;
  let dashboardStarted = false;
  let dashboardServer = null;
  let messagesEnabled = false;
  let hasSocketOpened = false;
  let activeQr = false;
  let shuttingDown = false;
  let shutdownPromise = null;
  let waReadyPollTimer = null;
  let waReadyMaxTimer = null;
  let snapshotTimer = null;
  let unregisterBridge = null;
  let lastWorldTick = null;
  const worldResultsByKind = new Map();
  /** @type {{ stop: () => void } | null} */
  let worldClockHandle = null;
  let worldTickRunning = false;
  /** @type {ReturnType<typeof createConnectionOpenGate> | null} */
  let openGate = null;

  // ─── TUI: estado de conexão + audit bus ───────────────────────
  let connectionState = 'offline';
  let connectionLastReason = null;
  let connectionLastStatusCode = null;
  let dashboardInfo = { enabled: config.dashboardEnabled !== false, started: false, url: null };

  /** Composição do snapshot de conexão consumido pelo renderer. */
  function getConnectionSnapshot() {
    const reconnect = reconnectController.getSnapshot?.() || {};
    return {
      state: connectionState,
      lastReason: connectionLastReason,
      lastStatusCode: connectionLastStatusCode,
      reconnect: {
        pending: Boolean(reconnect.pending),
        nextReconnectAt: reconnect.nextReconnectAt || null,
        currentAttempt: Number(reconnect.currentAttempt) || 0,
        lastDelayMs: reconnect.lastDelayMs || null,
      },
    };
  }
  function getQueuesSnapshot() {
    return {
      command: commandQueue.getSnapshot?.() || {
        totalQueued: 0, totalRunning: 0, totalAccepted: 0, totalRejected: 0, totalCompleted: 0, totalFailed: 0,
      },
      output: outputQueue.getSnapshot?.() || {
        queued: 0, running: 0, accepted: 0, sent: 0, coalesced: 0, failed: 0,
        avgWaitMs: 0, p95WaitMs: 0, acceptedPerSecond: 0,
      },
    };
  }
  function getLlmSnapshot() {
    const m = getLlmMetrics();
    const alert = inventTemplateAlert();
    return {
      byTask: groupByTask(m.counts),
      invent: m.invent,
      alert: alert ? { templateRate: alert.templateRate } : null,
      lastByTask: m.lastByTask,
    };
  }
  function groupByTask(counts) {
    const byTask = {};
    for (const [key, n] of Object.entries(counts || {})) {
      const [task, provider] = key.split(':');
      if (!task) continue;
      byTask[task] = byTask[task] || {};
      byTask[task][provider || 'unknown'] = (byTask[task][provider || 'unknown'] || 0) + n;
    }
    return byTask;
  }

  /**
   * Snapshot de grupos para o painel Grupos — não consulta DB a cada refresh.
   * Usa apenas a whitelist em memória + os contadores de comandos por escopo.
   * @returns {Array<{jid, name, memberCount, topCommands}>}
   */
  function getGroupsSnapshot() {
    const jids = Array.isArray(config.groupWhitelistJids) ? config.groupWhitelistJids : [];
    const counters = getFunCommandCountersByScope();
    return jids.map((jid) => ({
      jid: String(jid),
      name: null, // sem nome amigável aqui — renderer exibe JID truncado
      memberCount: null,
      topCommands: (counters[jid] || []).slice(0, 5),
    }));
  }

  const auditBus = createAuditBus({
    maxHistory: Number(config.tuiMaxHistory) || 200,
    startedAt,
    onEntry: (entry) => emitControl('child:audit', entry),
    sources: {
      getConnection: getConnectionSnapshot,
      getQueues: getQueuesSnapshot,
      getLlm: getLlmSnapshot,
      getWorld: () => ({
        enabled: config.worldAutonomous !== false,
        tickMs: Math.max(15_000, Math.floor(Number(config.worldTickMs) || 45_000)),
        lastTick: lastWorldTick,
        resultsByKind: worldResultsByKind,
      }),
      getDashboard: () => dashboardInfo,
      getGroups: getGroupsSnapshot,
    },
  });
  const unsubscribeLlmCalls = subscribeLlmCalls(auditBus.recordLlmResult);

  function emitWaState(state, { reason = null, statusCode = null } = {}) {
    connectionState = state;
    if (reason !== undefined) connectionLastReason = reason;
    if (statusCode !== undefined) connectionLastStatusCode = statusCode;
    emitControl('child:wa', {
      state: connectionState,
      reason: connectionLastReason,
      statusCode: connectionLastStatusCode,
      reconnect: getConnectionSnapshot().reconnect,
    });
  }

  function emitSnapshot() {
    if (!onControlEvent) return;
    try {
      emitControl('child:snapshot', auditBus.buildSnapshot({ funConfig: config }));
    } catch {
      // ignore snapshot errors
    }
  }

  const tuiRenderer = createRenderer({
    audit: renderAuditPanel,
    health: renderHealthPanel,
    economy: renderEconomyPanel,
    llm: renderLlmPanel,
    groups: renderGroupsPanel,
  });
  const tui = createFunTui({
    bus: auditBus,
    renderer: tuiRenderer,
    funConfig: config,
  });

  /**
   * Relógio do mundo: mercado / happy hour / trégua / restock sem precisar de msg.
   */
  function startWorldClock() {
    stopWorldClock();
    if (config.worldAutonomous === false) {
      console.log('[fun] Relógio do mundo desligado (worldAutonomous=false)');
      return;
    }
    const ms = Math.max(15_000, Math.floor(Number(config.worldTickMs) || 45_000));
    console.log(`[fun] Relógio do mundo a cada ${Math.round(ms / 1000)}s (eventos sem depender de msg)`);

    const runTick = async () => {
      if (worldTickRunning) return;
      if (!messagesEnabled) return;
      const sock = currentSocket;
      if (!sock || !isSocketReady(sock)) return;

      worldTickRunning = true;
      const tickStartedAt = Date.now();
      try {
        // atualiza config em memória (whitelist etc.)
        try {
          config = loadFunUserConfig();
        } catch {
          // mantém config anterior
        }
        const result = await funModule.tickWorldEvents({
          sock,
          sendText: sendTextMessage,
          getContactDisplayName,
        });
        // Tempo de execução (milis) — alimentado no auditor (FR-003, FR-016)
        const tookMs = Date.now() - tickStartedAt;
        const enriched = {
          ...result,
          tookMs,
          skipped: result?.reason === 'quiet-hours' || result?.skipped === true,
        };
        lastWorldTick = {
          at: tickStartedAt,
          fired: Number(enriched.fired) || 0,
          tookMs,
          skipped: Boolean(enriched.skipped),
        };
        if (Array.isArray(enriched.results)) {
          for (const r of enriched.results) {
            if (r?.kind) {
              worldResultsByKind.set(String(r.kind), {
                ok: r.ok == null ? null : Boolean(r.ok),
                at: tickStartedAt,
              });
            }
          }
        }
        try {
          auditBus.recordWorldTick(enriched, tickStartedAt);
          if (managed) emitSnapshot();
        } catch {
          // erros de auditoria nunca podem derrubar o tick
        }
        if (result?.fired > 0) {
          console.log(
            `[fun] Mundo: ${result.fired} anúncio(s) autônomo(s) · ${result.results
              ?.filter((r) => r.ok)
              .map((r) => r.kind)
              .join(', ')}`
          );
        }
      } catch (err) {
        console.warn('[fun] World tick falhou:', String(err?.message || err));
        auditBus.emit({
          category: 'system',
          level: 'error',
          kind: 'world-tick-error',
          scope: null,
          ok: false,
          detail: { reason: String(err?.message || err) },
        });
      } finally {
        worldTickRunning = false;
      }
    };

    worldClockHandle = scheduleWorldClockTimers({
      intervalMs: ms,
      initialDelayMs: 20_000,
      onTick: runTick,
    });
  }

  function stopWorldClock() {
    if (worldClockHandle) {
      worldClockHandle.stop();
      worldClockHandle = null;
    }
  }
  stopWorldClockRef = stopWorldClock;
  stopLlmKeepAliveRef = () => funModule.stopLlmKeepAlive?.();
  stopTuiRef = () => tui.stop();

  /**
   * Dashboard API independente do WhatsApp (QR/ban/logout).
   * Dados vêm do SQLite; mensagens WA só depois da sessão aberta.
   */
  async function ensureDashboard() {
    if (dashboardStarted) return;
    if (!config.dashboardEnabled) {
      console.log('[fun] Dashboard desligado (dashboardEnabled=false)');
      return;
    }
    emitControl('child:phase', { phase: 'dashboard' });
    try {
      dashboardServer = await startFunDashboardServer({
        getConfig,
        updateConfig: (next) => {
          config = next;
        },
        funModule,
        getContactDisplayName,
        getLogger: () => logger,
        getSock: () => currentSocket,
        sendText: sendTextMessage,
        isSocketReady: () => isSocketReady(currentSocket),
      });
      dashboardStarted = true;
      dashboardInfo = {
        enabled: true,
        started: true,
        url: `http://${config.dashboardHost || '127.0.0.1'}:${config.dashboardPort || 8790}`,
      };
      auditBus.emit({
        category: 'system',
        level: 'info',
        kind: 'dashboard',
        scope: null,
        ok: true,
        detail: { url: dashboardInfo.url },
      });
    } catch (err) {
      console.warn('[fun] Dashboard nao iniciou:', String(err?.message || err));
      auditBus.emit({
        category: 'system',
        level: 'warn',
        kind: 'dashboard',
        scope: null,
        ok: false,
        detail: { reason: String(err?.message || err) },
      });
    }
  }

  // API cedo — antes de WA (UI Next não precisa de QR)
  await ensureDashboard();

  // Flavor: Zen (principal). Ollama (fallback local) foi descontinuado.
  const zenOn = config.zenEnabled !== false;
  if (zenOn) {
    const zenEndpoint = resolveZenEndpoint(config);
    console.log(
      `[fun] Flavor LLM: Zen principal → ${zenEndpoint.baseUrl} · model=${zenEndpoint.model}${config.zenSendSamplingParams === false ? ' · sampling=off' : ''} · retries=${Number(config.zenMaxRetries ?? 3)}`
    );
  } else {
    console.log('[fun] Flavor LLM desligado — só templates estáticos');
  }

  const reconnectController = createReconnectController({
    retryOnConnectError: true,
    minDelayMs: 3000,
    maxDelayMs: 60_000,
    backoffMultiplier: 2,
    jitterRatio: 0.2,
    attemptWindowMs: 10 * 60 * 1000,
    maxAttemptsPerWindow: 12,
    cooldownMs: 2 * 60 * 1000,
    onConnectError: (err) => {
      const msg = String(err?.message || err);
      console.error('[fun] Reconexao falhou:', msg);
      emitControl('child:error', {
        code: err?.code || 'RECONNECT_FAILED',
        message: msg,
        fatal: false,
      });
      auditBus.emit({
        category: 'connection',
        level: 'error',
        kind: 'reconnect-error',
        scope: null,
        ok: false,
        detail: { reason: msg },
      });
    },
  });

  function scheduleReconnect(reason, statusCode = 0) {
    if (shuttingDown) return null;
    return reconnectController.schedule({
      reason, statusCode,
      connect: () => shuttingDown ? null : connectToWhatsApp({ isReconnect: true }),
    });
  }

  async function connectWithRecovery(options) {
    const connecting = connectToWhatsApp(options);
    const generation = socketGeneration;
    try {
      return await connecting;
    } catch (error) {
      if (!shuttingDown && generation === socketGeneration) {
        console.error('[fun] Conexão falhou:', String(error?.message || error));
        emitWaState('reconnecting', { reason: 'connect-failed', statusCode: 0 });
        scheduleReconnect('connect-failed');
      }
      return null;
    }
  }

  const dedupCache = new Map();
  const DEDUP_TTL_MS = 4000;
  const DEDUP_MAX_SIZE = 2000;

  function isDuplicateMessage(messageId, remoteJid) {
    const key = `${remoteJid}:${messageId}`;
    const now = Date.now();
    if (dedupCache.has(key)) return true;
    dedupCache.set(key, now);
    if (dedupCache.size > DEDUP_MAX_SIZE) {
      const cutoff = now - DEDUP_TTL_MS;
      for (const [k, ts] of dedupCache) {
        if (ts < cutoff) dedupCache.delete(k);
      }
    }
    return false;
  }

  function extractMessageId(msg) {
    const key = msg?.key && typeof msg.key === 'object' ? msg.key : {};
    return String(key.id ?? key.Id ?? '').trim();
  }

  function extractQueueJid(msg) {
    const key = msg?.key && typeof msg.key === 'object' ? msg.key : {};
    return String(key.remoteJid ?? key.remote_jid ?? '').trim();
  }

  function extractQueueActorJid(msg, chatJid) {
    const key = msg?.key && typeof msg.key === 'object' ? msg.key : {};
    const candidates = [
      key.participant,
      key.participantLid,
      key.participant_lid,
      key.senderJid,
      key.senderLid,
      key.sender_lid,
      key.participantPn,
      key.participant_pn,
      key.senderPn,
      key.sender_pn,
      key.participantAlt,
      key.participant_alt,
      chatJid,
    ].map((jid) => String(jid || '').trim()).filter(Boolean);
    return candidates.find((jid) => jid.endsWith('@lid')) || candidates.find((jid) => jid.endsWith('@s.whatsapp.net')) || candidates[0] || '';
  }

  function extractCommandText(msg) {
    const quick = msg?.message && typeof msg.message === 'object' ? msg.message : {};
    const conv = quick.conversationMessage || quick.conversation || '';
    const ext = quick.extendedTextMessage?.text || '';
    const imgCaption = quick.imageMessage?.caption || '';
    const vidCaption = quick.videoMessage?.caption || '';
    const docCaption = quick.documentMessage?.caption || quick.documentWithCaptionMessage?.message?.documentMessage?.caption || '';
    const albumCaption = quick.albumMessage?.caption || quick.albumMessage?.messages?.[0]?.imageMessage?.caption || '';
    const btn = quick.buttonsResponseMessage?.selectedButtonId || '';
    const list = quick.listResponseMessage?.singleSelectReply?.selectedRowId || '';
    return String(conv || ext || imgCaption || vidCaption || docCaption || albumCaption || btn || list || '').trim();
  }

  function extractMessageType(msg) {
    const quick = msg?.message && typeof msg.message === 'object' ? msg.message : {};
    if (quick.albumMessage) return 'album';
    if (quick.imageMessage) return 'image';
    if (quick.videoMessage) return 'video';
    if (quick.documentMessage || quick.documentWithCaptionMessage) return 'document';
    if (quick.audioMessage) return 'audio';
    if (quick.stickerMessage) return 'sticker';
    return 'text';
  }

  const historyIdentityFetchAtByChat = new Map();

  const hasPersistedDisplayName = (jid) => {
    const raw = String(jid || '').trim();
    const localPart = raw.split('@')[0];
    if (!localPart) return false;
    return [raw, `${localPart}@lid`, `${localPart}@s.whatsapp.net`]
      .some((candidate) => Boolean(getContactDisplayName(candidate)));
  };

  async function hydrateMentionedNamesFromHistory(sock, message, groupJid, mentionedJids) {
    const unresolvedMentions = (mentionedJids || []).filter((jid) => !hasPersistedDisplayName(jid));
    const messageKey = message?.key;
    const messageTimestamp = Number(message?.messageTimestamp || 0);
    const chatJid = String(groupJid || '').trim();
    const lastRequestAt = Number(historyIdentityFetchAtByChat.get(chatJid) || 0);

    if (
      unresolvedMentions.length === 0 ||
      !chatJid.endsWith('@g.us') ||
      !messageKey?.id ||
      !messageKey?.remoteJid ||
      !messageTimestamp ||
      typeof sock?.fetchMessageHistory !== 'function' ||
      Date.now() - lastRequestAt < 5 * 60_000
    ) return false;

    historyIdentityFetchAtByChat.set(chatJid, Date.now());
    if (config.debugMode) {
      console.log('[fun] consulta de histórico para resolver menção', {
        chatJid,
        mentionedJids: unresolvedMentions,
        messageId: messageKey.id,
        messageTimestamp,
      });
    }

    let settle = null;
    const historyResult = new Promise((resolve) => {
      const timeout = setTimeout(() => finish(false), 1_500);
      const finish = (result) => {
        clearTimeout(timeout);
        sock.ev.off('messaging-history.set', onHistory);
        resolve(result);
      };
      const onHistory = ({ messages }) => {
        const isRequestedGroup = Array.isArray(messages) && messages.some(
          (historicalMessage) => historicalMessage?.key?.remoteJid === chatJid
        );
        if (isRequestedGroup) {
          if (config.debugMode) {
            console.log('[fun] histórico recebido para resolver menção', {
              chatJid,
              messageCount: messages.length,
            });
          }
          finish(true);
        }
      };
      settle = finish;
      sock.ev.on('messaging-history.set', onHistory);
    });

    try {
      await sock.fetchMessageHistory(50, messageKey, messageTimestamp);
      return await historyResult;
    } catch {
      if (config.debugMode) {
        console.warn('[fun] não foi possível solicitar histórico para resolver menção', { chatJid });
      }
      settle?.(false);
      return false;
    }
  }

  async function processIncoming({ sock, msg, type }) {
    if (!messagesEnabled) return;
    if (type !== 'notify') return;

    const parsed = parseMessage(msg);
    if (!parsed) return;

    const messageKey = msg?.key || parsed.messageKey || {};
    const identityMap = funModule.identityMap;
    const actorJid = resolveIncomingActorJid(parsed);

    let mentionedJids = extractMentionedJids(msg);
    // A persona precisa do identificador exatamente como ele apareceu no texto
    // para substituir @LID por @Nome. Os demais subsistemas usam o LID
    // resolvido abaixo; o PN só serve como alias durante a migração.
    const rawMentionedJids = [...mentionedJids];
    let quotedParticipant = extractQuotedParticipant(msg);
    const quotedMessageId = extractQuotedMessageId(msg);
    const quotedText = extractQuotedText(msg);

    // Primeiro valida o par observado e qualquer PN previamente associado.
    const generation = socketGeneration;
    const isCurrent = () => currentSocket === sock && socketGeneration === generation;
    identityMap.learnFromMessageKey(messageKey, actorJid);
    const actor = normalizeIdentityJid(actorJid);
    if (actor.endsWith('@s.whatsapp.net') && identityMap.isBlocked(actor)) {
      const mapping = sock?.signalRepository?.lidMapping;
      const candidate = identityCandidates.get(actor);
      const actorCurrent = () => isCurrent() && identityCandidates.get(actor) === candidate;
      try {
        const lid = normalizeIdentityJid(await mapping?.getLIDForPN?.(actor, { useUSync: false }));
        if (!actorCurrent()) return;
        if (lid.endsWith('@lid') && await confirmCachedLidPair(sock, lid, actor, actorCurrent) && actorCurrent()) {
          identityMap.remember(lid, actor, { confirmedRemap: true });
        }
      } catch {
        // Um PN ambíguo permanece bloqueado.
      }
      if (!isCurrent() || identityMap.isBlocked(actor)) return;
    }
    if (String(msg?.pushName || msg?.pushname || '').trim()) {
      try {
        // Em grupos LID, a chave pode não conter PN. Persiste o próprio LID
        // como alias para que uma menção futura ainda encontre o pushName.
        persistFunMessageIdentity(msg, {
          actorJid,
          identityMap,
          source: 'fun-runtime-message',
        });
      } catch {
        // non-fatal
      }
    }

    await resolveBaileysLidMappings(sock, [...mentionedJids, quotedParticipant], identityMap, isCurrent);
    if (!isCurrent()) return;

    const needsIdentityHydration = (jid) => {
      const resolved = identityMap.resolve(jid);
      if (!resolved) return false;
      return !identityMap?.getPn?.(resolved) && !hasPersistedDisplayName(resolved);
    };
    const hasUnresolvedCandidate =
      mentionedJids.some(needsIdentityHydration) ||
      Boolean(quotedParticipant && needsIdentityHydration(quotedParticipant));
    if (parsed.isGroup && hasUnresolvedCandidate) {
      const participants = await loadGroupIdentity(sock, parsed.jid, identityMap);
      for (const participant of participants) {
        persistFunContactIdentity(participant, {
          identityMap,
          source: 'fun-runtime-group-metadata',
        });
      }
    }

    mentionedJids = mentionedJids.map((jid) => identityMap.resolve(jid)).filter(Boolean);
    quotedParticipant = identityMap.resolve(quotedParticipant);

    const hydratedFromHistory = await hydrateMentionedNamesFromHistory(
      sock,
      msg,
      parsed.jid,
      mentionedJids
    );
    if (hydratedFromHistory) {
      mentionedJids = mentionedJids.map((jid) => identityMap.resolve(jid)).filter(Boolean);
      quotedParticipant = identityMap.resolve(quotedParticipant);
    }

    if (config.debugMode) {
      console.log('[fun] msg', {
        chatJid: parsed.jid,
        actorJid: actorJid || null,
        isGroup: parsed.isGroup,
        text: String(parsed.text || '').slice(0, 80),
        mentions: mentionedJids,
        hydratedFromHistory,
        baileysLidMappingCount: baileysLidMappings.length,
        mentionedNamesKnown: mentionedJids.filter(hasPersistedDisplayName).length,
      });
    }

    await funModule.onIncomingMessage({
      sock,
      chatJid: parsed.jid,
      actorJid: actorJid || '',
      isGroup: Boolean(parsed.isGroup),
      text: parsed.text ?? '',
      messageType: parsed.messageType || '',
      mediaMimeType: parsed.mediaMimeType || '',
      messageId: parsed.id || '',
      messageKey: parsed.messageKey || msg?.key,
      mentionedJids,
      rawMentionedJids,
      quotedParticipant,
      quotedMessageId,
      quotedText,
      parsed,
      rawMessage: msg,
    });
  }

  let connectionFlight = null;

  function connectToWhatsApp(options) {
    if (connectionFlight) return connectionFlight;
    const flight = performConnectToWhatsApp(options);
    connectionFlight = flight;
    const clearFlight = () => { if (connectionFlight === flight) connectionFlight = null; };
    void flight.then(clearFlight, clearFlight);
    return flight;
  }

  async function performConnectToWhatsApp({ isReconnect = false } = {}) {
    if (shuttingDown) return null;
    const currentGeneration = ++socketGeneration;
    let socketOpened = false;
    if (activeQr) {
      activeQr = false;
      emitControl('child:qr-clear', { reason: 'rotated' });
    }
    const { state, saveCreds: persistCreds } = useSqliteAuthState();
    saveCreds = persistCreds;

    // Gate por geração de socket (reconnect cria novo gate)
    openGate = createConnectionOpenGate({ timeoutMs: 5 * 60_000 });

    // A revisão publicada no repositório do Baileys pode ficar defasada e causar 405.
    const webVersion = await fetchLatestWaWebVersion({ signal: AbortSignal.timeout(5_000) });
    const { version } = webVersion.isLatest ? webVersion : await fetchLatestBaileysVersion();
    if (shuttingDown || currentGeneration !== socketGeneration) return null;
    const sock = makeWASocket({
      version,
      logger: baileysLogger,
      auth: {
        creds: state.creds,
        keys: makeCacheableSignalKeyStore(state.keys, baileysLogger),
      },
      printQRInTerminal: false,
      browser: ['TMB Fun Bot', 'Chrome', '120.0.0'],
      markOnlineOnConnect: false,
      // A sincronização inicial fornece contatos e mensagens com pushName.
      // Somente as identidades dessas mensagens históricas são consumidas.
      syncFullHistory: true,
      shouldSyncHistoryMessage: () => true,
    });

    currentSocket = sock;

    sock.ev.on('creds.update', () => {
      if (currentGeneration !== socketGeneration) return;
      try {
        saveCreds?.();
      } catch (err) {
        console.error('[fun] Falha ao salvar creds:', String(err?.message || err));
      }
    });

    sock.ev.on('connection.update', (update) => {
      if (currentGeneration !== socketGeneration) return;
      const { connection, lastDisconnect, qr } = update || {};

      if (qr && !shuttingDown) {
        if (activeQr) {
          emitControl('child:qr-clear', { reason: 'rotated' });
        }
        activeQr = true;
        emitControl('child:qr', { qr, generation: currentGeneration });
        if (!managed) {
          console.log('\n[fun] Escaneie este QR com o WhatsApp do bot de divertimento:\n');
          qrcode.generate(qr, { small: true });
          console.log('');
        }
      }

      if (connection === 'connecting') {
        if (!socketOpened && isSocketReady(sock)) {
          emitWaState('auth-loaded-waiting-open', { reason: 'auth-loaded-waiting-open', statusCode: null });
        } else {
          emitWaState('connecting', { reason: null, statusCode: null });
        }
        if (!isReconnect) {
          console.log('[fun] Conectando…');
        }
        auditBus.emit({ category: 'connection', level: 'info', kind: 'connecting', scope: null, ok: null });
      }

      if (connection === 'close') {
        socketOpened = false;
        const statusCode = new Boom(lastDisconnect?.error)?.output?.statusCode;
        const reasonName = resolveDisconnectReasonName(statusCode);
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        const connectionReplaced = statusCode === DisconnectReason.connectionReplaced;

        if (currentSocket === sock) currentSocket = null;
        if (activeQr) {
          activeQr = false;
          emitControl('child:qr-clear', {
            reason: shuttingDown ? 'stopping' : (loggedOut ? 'logged-out' : 'close'),
          });
        }

        if (shuttingDown) {
          emitWaState('offline', { reason: 'stopping', statusCode: Number(statusCode) || 0 });
          return;
        }

        if (!loggedOut && !connectionReplaced) {
          const scheduleResult = scheduleReconnect(reasonName, Number(statusCode) || 0);
          emitWaState('reconnecting', {
            reason: String(reasonName),
            statusCode: Number(statusCode) || 0,
          });
          if (scheduleResult?.scheduled) {
            console.log(
              `[fun] Conexao fechada (${statusCode}/${reasonName}). Reconectando em ${scheduleResult.delayMs}ms.`
            );
          }
          auditBus.emit({
            category: 'connection',
            level: 'warn',
            kind: 'reconnect',
            scope: null,
            ok: false,
            detail: { reason: reasonName, statusCode: Number(statusCode) || 0, delayMs: scheduleResult?.delayMs || null },
          });
          if (managed) emitSnapshot();
        } else {
          reconnectController.close?.();
          if (loggedOut) {
            emitWaState('logged-out', { reason: 'logged-out', statusCode });
            console.log('[fun] Desconectado (logged out). É preciso parear novamente.');
            auditBus.emit({ category: 'connection', level: 'error', kind: 'logged-out', scope: null, ok: false });
          } else {
            emitWaState('offline', { reason: 'connection-replaced', statusCode });
            console.log('[fun] Outro cliente assumiu a sessão do WhatsApp. Reconexão automática suspensa.');
            auditBus.emit({ category: 'connection', level: 'warn', kind: 'connection-replaced', scope: null, ok: false });
          }
          if (managed) emitSnapshot();
        }
        return;
      }

      if (connection === 'open') {
        socketOpened = true;
        reconnectController.reset?.();
        if (activeQr) {
          activeQr = false;
          emitControl('child:qr-clear', { reason: 'open' });
        }
        emitWaState('online', { reason: null, statusCode: null });
        console.log('[fun] Conectado ao WhatsApp.\n');
        messagesEnabled = true;
        funModule.invalidateGroupMembership?.();
        openGate?.signalOpen('connection-open');
        auditBus.emit({ category: 'connection', level: 'ok', kind: 'open', scope: null, ok: true });
        if (managed) emitSnapshot();
      }

      // Alguns estados multi-device marcam user sem emitir open de novo.
      // Reporta `auth-loaded-waiting-open` até `connection === 'open'` confirmar sessão online.
      if (isSocketReady(sock)) {
        if (!socketOpened && connection !== 'open' && connection !== 'close' && connectionState !== 'auth-loaded-waiting-open') {
          emitWaState('auth-loaded-waiting-open', {
            reason: 'auth-loaded-waiting-open',
            statusCode: null,
          });
        }
        openGate?.signalOpen('user-ready');
        // Backfill best-effort: nomes de grupo para o dashboard.
        void syncGroupNamesForWhitelist(sock);
      }
    });

    const syncContacts = (contacts, source) => {
      if (!Array.isArray(contacts)) return 0;
      let persistedCount = 0;
      for (const contact of contacts) {
        const historical = source === 'fun-runtime-history-sync';
        if (historical && !resolveContactIdentity(contact).jid.endsWith('@lid')) continue;
        const result = persistFunContactIdentity(contact, {
          identityMap: historical ? null : funModule.identityMap,
          source,
        });
        if (result.persisted) persistedCount += 1;
      }
      return persistedCount;
    };

    /**
     * Backfill dos nomes de grupo da whitelist. O subject só é obtido via
     * groupMetadata (uma chamada bulk quando o socket suporta), então roda uma
     * vez por conexão, sem bloquear o handler de conexão.
     */
    const groupNameSyncState = { generation: -1, running: false };
    async function syncGroupNamesForWhitelist(activeSocket) {
      if (shuttingDown || currentGeneration !== socketGeneration) return;
      if (!activeSocket || groupNameSyncState.running) return;
      if (groupNameSyncState.generation === currentGeneration) return;

      groupNameSyncState.running = true;
      groupNameSyncState.generation = currentGeneration;
      try {
        const whitelist = Array.isArray(config?.groupWhitelistJids)
          ? config.groupWhitelistJids
          : [];
        const result = await syncGroupSubjects({
          sock: activeSocket,
          jids: whitelist,
          source: 'fun-runtime-group-metadata',
          logger: console,
        });
        if (result.persisted > 0) {
          console.log(
            `[fun] nomes de grupos sincronizados: ${result.persisted}/${result.attempted}`
          );
        }
      } catch (err) {
        // libera nova tentativa na próxima conexão
        groupNameSyncState.generation = -1;
        console.warn(`[fun] sync de nomes de grupos falhou: ${err?.message || err}`);
      } finally {
        groupNameSyncState.running = false;
      }
    }

    const syncHistoricalMessageIdentities = (messages) => {
      if (!Array.isArray(messages)) return 0;
      let persistedCount = 0;
      for (const message of messages) {
        const result = persistFunMessageIdentity(message, {
          identityMap: funModule.identityMap,
          source: 'fun-runtime-history-message',
        });
        if (result.persisted) persistedCount += 1;
      }
      return persistedCount;
    };

    sock.ev.on('messaging-history.set', ({ contacts, messages }) => {
      if (currentGeneration !== socketGeneration) return;
      const contactsPersisted = syncContacts(contacts, 'fun-runtime-history-sync');
      const messagesPersisted = syncHistoricalMessageIdentities(messages);
      if (config.debugMode) {
        console.log('[fun] sincronização de histórico', {
          contactCount: Array.isArray(contacts) ? contacts.length : 0,
          messageCount: Array.isArray(messages) ? messages.length : 0,
          contactsPersisted,
          messagesPersisted,
        });
      }
    });

    sock.ev.on('lid-mapping.update', (mapping) => {
      if (currentGeneration !== socketGeneration) return;
      registerLidMapping(mapping, 'lid-mapping.update');
    });

    sock.ev.on('contacts.upsert', (contacts) => {
      if (currentGeneration !== socketGeneration) return;
      syncContacts(contacts, 'fun-runtime-contacts-upsert');
    });

    sock.ev.on('contacts.update', (contacts) => {
      if (currentGeneration !== socketGeneration) return;
      syncContacts(contacts, 'fun-runtime-contacts-update');
    });

    // Nome de grupo vive em groupMetadata().subject, não nos handlers de contato.
    // Sem isto o dashboard não tem como exibir o nome real do grupo.
    sock.ev.on('groups.upsert', (groups) => {
      if (currentGeneration !== socketGeneration) return;
      syncGroupSubjectsFromEvents(groups, { source: 'fun-runtime-groups-upsert' });
    });

    sock.ev.on('groups.update', (groups) => {
      if (currentGeneration !== socketGeneration) return;
      syncGroupSubjectsFromEvents(groups, { source: 'fun-runtime-groups-update' });
      if (Array.isArray(groups)) {
        for (const g of groups) {
          const gid = String(g?.id || '').trim();
          if (gid.endsWith('@g.us')) {
            funModule.invalidateGroupMembership?.(gid);
          }
        }
      }
    });

    sock.ev.on('group-participants.update', (event) => {
      if (currentGeneration !== socketGeneration) return;
      funModule.onGroupParticipantsUpdate?.(event);
    });

    sock.ev.on('messages.upsert', ({ messages, type: upsertType }) => {
      if (shuttingDown) return;
      if (currentGeneration !== socketGeneration) return;
      if (upsertType !== 'notify') return;
      if (!Array.isArray(messages) || messages.length === 0) return;

      for (const msg of messages) {
        const msgId = extractMessageId(msg);
        const qJid = extractQueueJid(msg);
        if (msgId && qJid && isDuplicateMessage(msgId, qJid)) continue;

        rememberIncomingStickerAudio(qJid, msgId, msg?.message);

        const cmdText = extractCommandText(msg);
        const msgType = extractMessageType(msg);
        const actorJid = extractQueueActorJid(msg, qJid);

        const queueRouting = resolveCommandQueueRouting({
          chatJid: qJid,
          actorJid,
          commandText: cmdText,
          rawMessage: msg,
          commandPrefix: config.prefix,
          stickerStrategy: config.stickerStrategy,
        });
        const enqResult = commandQueue.enqueue({
          key: queueRouting.key,
          serializationKey: queueRouting.serializationKey,
          commandText: cmdText,
          messageType: msgType,
          requiresHeavyWork: queueRouting.requiresHeavyWork,
          priority: msgType === 'image' || msgType === 'video' || msgType === 'document' ? 'low' : 'high',
          payload: { sock, msg, type: upsertType },
          handler: async () => {
            try {
              await processIncoming({ sock, msg, type: upsertType });
            } catch (err) {
              console.error('[fun] Command queue task falhou:', String(err?.message || err));
            }
          },
        });

        if (!enqResult.accepted) {
          auditBus.emit({
            category: 'queue',
            level: 'error',
            kind: 'command-rejected',
            scope: qJid || null,
            ok: false,
            detail: {
              reason: enqResult.reason || 'unknown',
              queueClass: enqResult.queueClass || 'unknown',
            },
          });
          if (config.debugMode) {
            console.warn('[fun] Mensagem rejeitada pela fila:', enqResult.reason, enqResult.queueClass);
          }
        }
      }
    });

    return sock;
  }

  function shutdown({ reason = 'shutdown', timeoutMs = 2000, exitProcess = false } = {}) {
    if (shutdownPromise) return shutdownPromise;

    const shutdownStartedAt = Date.now();
    shuttingDown = true;
    messagesEnabled = false;

    shutdownPromise = (async () => {
      try {
        openGate?.cancel('stopping');
      } catch {
        // ignore
      }
      try {
        reconnectController.close?.({ permanent: true });
      } catch {
        // ignore
      }
      if (snapshotTimer) {
        clearInterval(snapshotTimer);
        snapshotTimer = null;
      }
      if (waReadyPollTimer) {
        clearInterval(waReadyPollTimer);
        waReadyPollTimer = null;
      }
      if (waReadyMaxTimer) {
        clearTimeout(waReadyMaxTimer);
        waReadyMaxTimer = null;
      }
      try {
        stopWorldClock();
      } catch {
        // ignore
      }
      try {
        funModule.stopLlmKeepAlive?.();
      } catch {
        // ignore
      }
      try {
        tui.stop();
      } catch {
        // ignore
      }
      if (activeQr) {
        activeQr = false;
        emitControl('child:qr-clear', { reason: 'stopping' });
      }
      emitControl('child:phase', { phase: 'stopping' });

      // Drena filas de comando e saída respeitando teto máximo de 2000ms.
      const drainCapMs = Math.min(2000, Math.max(0, Number(timeoutMs ?? 2000) || 2000));
      if (drainCapMs > 0) {
        await Promise.race([
          Promise.allSettled([
            Promise.resolve(commandQueue.onIdle?.()),
            Promise.resolve(outputQueue.onIdle?.()),
          ]),
          new Promise((resolve) => {
            const t = setTimeout(resolve, drainCapMs);
            t.unref?.();
          }),
        ]);
      } else {
        await Promise.allSettled([
          Promise.resolve(commandQueue.onIdle?.()),
          Promise.resolve(outputQueue.onIdle?.()),
        ]);
      }

      // Fecha servidor HTTP do dashboard (sem esperar indefinidamente por keep-alive).
      if (dashboardServer) {
        const srv = dashboardServer;
        dashboardServer = null;
        dashboardStarted = false;
        dashboardInfo = { ...dashboardInfo, started: false };
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 500);
          timer.unref?.();
          try {
            srv.closeAllConnections?.();
            srv.close(() => {
              clearTimeout(timer);
              resolve();
            });
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }

      // Fecha socket WA sem logout() para preservar sessão autenticada.
      if (currentSocket) {
        const sockToClose = currentSocket;
        currentSocket = null;
        socketGeneration += 1;
        try {
          sockToClose.end?.(new Error('runtime-shutdown'));
        } catch {
          // ignore
        }
        try {
          sockToClose.ws?.close?.();
        } catch {
          // ignore
        }
      }

      try {
        closeDb();
      } catch {
        // ignore
      }
      unsubscribeLlmCalls();
      releaseLock();

      try {
        unregisterBridge?.();
        unregisterBridge = null;
      } catch {
        // ignore
      }
      process.removeListener('SIGINT', onSigInt);
      process.removeListener('SIGTERM', onSigTerm);

      await Promise.resolve(emitControl('child:shutdown-ack', {
        reason,
        elapsedMs: Date.now() - shutdownStartedAt,
      }));

      if (exitProcess && options.exitOnShutdown !== false) {
        process.exit(0);
      }
    })();

    return shutdownPromise;
  }

  shutdownHandler = shutdown;

  async function handleControlCommand(rawCmd) {
    const validated = validateSupervisorCommand(rawCmd);
    if (!validated.ok) return;
    const cmd = validated.value;

    switch (cmd.type) {
      case 'cmd:shutdown':
        await shutdown({
          reason: cmd.payload?.reason || 'cmd:shutdown',
          timeoutMs: cmd.payload?.timeoutMs ?? 2000,
          exitProcess: managed && options.exitOnShutdown !== false,
        });
        break;
      case 'cmd:reconnect': {
        if (shuttingDown) break;
        try {
          reconnectController.close?.();
          reconnectController.reset?.();
          const reconnectGeneration = ++socketGeneration;
          openGate?.cancel('manual-reconnect');
          if (currentSocket) {
            const oldSock = currentSocket;
            currentSocket = null;
            try { oldSock.end?.(new Error('manual-reconnect')); } catch {}
            try { oldSock.ws?.close?.(); } catch {}
          }
          if (connectionFlight) await connectionFlight.catch(() => {});
          if (shuttingDown || reconnectGeneration !== socketGeneration) break;
          await connectWithRecovery({ isReconnect: true });
        } catch (err) {
          emitControl('child:error', {
            code: err?.code || 'MANUAL_RECONNECT_FAILED',
            message: String(err?.message || err),
            fatal: false,
          });
        }
        break;
      }
      case 'cmd:list-groups': {
        const requestId = cmd.payload?.requestId ?? null;
        const activeSock = currentSocket;
        if (!activeSock || typeof activeSock.groupFetchAllParticipating !== 'function') {
          emitControl('child:groups-list', {
            requestId,
            ok: false,
            groups: [],
            error: 'WhatsApp socket not connected',
          });
          break;
        }
        try {
          const participating = await activeSock.groupFetchAllParticipating();
          const groups = Object.values(participating || {})
            .map((g) => ({
              jid: String(g?.id || ''),
              name: g?.subject != null ? String(g.subject) : null,
              memberCount: Array.isArray(g?.participants)
                ? g.participants.length
                : (Number.isFinite(Number(g?.size)) ? Number(g.size) : null),
            }))
            .filter((g) => g.jid);
          emitControl('child:groups-list', {
            requestId,
            ok: true,
            groups,
            error: null,
          });
        } catch (err) {
          emitControl('child:groups-list', {
            requestId,
            ok: false,
            groups: [],
            error: String(err?.message || err),
          });
        }
        break;
      }
      case 'cmd:reload-config':
        config = loadFunUserConfig();
        funModule.invalidateGroupMembership?.();
        if (managed) emitSnapshot();
        break;
      default:
        break;
    }
  }

  if (controlBridge && typeof controlBridge.registerHandler === 'function') {
    unregisterBridge = controlBridge.registerHandler(handleControlCommand);
  }

  emitControl('child:phase', { phase: 'wa-connecting' });
  console.log('[fun] Iniciando WhatsApp…');
  const sock = await connectWithRecovery();
  const openResult = sock && openGate ? await openGate.wait(sock) : { reason: 'cancelled', cancelled: true };

  if (shuttingDown) {
    return { config, getSocket: () => currentSocket, funModule, stopWorldClock, tui, auditBus, shutdown };
  }

  if (openResult?.timedOut && !isSocketReady(sock) && !isSocketReady(currentSocket)) {
    console.warn(
      '[fun] Ainda sem sessao pronta apos timeout. Se o QR foi escaneado, aguarde ou rode de novo.'
    );
    // Nao mata o processo: deixa wizard manual + mensagens se reconectar
  } else if (openResult?.timedOut) {
    console.warn('[fun] Timeout parcial (init queries do Baileys). Seguindo com a sessao atual…');
  }

  // Pequena folga para group metadata / history
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 1500);
    t.unref?.();
  });

  if (shuttingDown) {
    return { config, getSocket: () => currentSocket, funModule, stopWorldClock, tui, auditBus, shutdown };
  }

  // Wizard (primeira vez ou --setup) — suprimido em managed mode / skipWizard
  const liveSock = currentSocket || sock;
  if (!skipWizard && shouldRunFunWizard(config, process.argv)) {
    console.log('\n========================================');
    console.log('  FUN BOT — setup de grupos');
    console.log('========================================\n');
    try {
      config = await runFunSetupWizard({
        sock: liveSock,
        currentConfig: config,
        force: process.argv.includes('--setup') || process.argv.includes('--wizard'),
      });
    } catch (err) {
      console.warn('[fun] Wizard interrompido:', String(err?.message || err));
      console.warn('[fun] Voce pode editar fun/config.user.json ou rodar: npm run fun -- --setup');
    }
  }

  const whitelist = config.groupWhitelistJids || [];
  console.log('[fun] Bot de divertimento (standalone)');
  console.log(`[fun] Grupos whitelist: ${whitelist.length}`);
  if (whitelist.length === 0 && config.requireGroupWhitelist) {
    console.warn(
      '[fun] Aviso: nenhum grupo selecionado. Rode: npm run fun -- --setup'
    );
  }

  // Dashboard já pode ter subido no boot; garante se falhou antes
  await ensureDashboard();
  messagesEnabled = isSocketReady(currentSocket || sock);
  if (!messagesEnabled) {
    console.warn(
      '[fun] WhatsApp offline (QR/ban/logout). Dashboard API no ar; msgs só após conectar.'
    );
    waReadyPollTimer = setInterval(() => {
      if (isSocketReady(currentSocket)) {
        messagesEnabled = true;
        if (waReadyPollTimer) {
          clearInterval(waReadyPollTimer);
          waReadyPollTimer = null;
        }
        console.log('[fun] Sessao WhatsApp pronta — mensagens habilitadas.');
      }
    }, 3000);
    waReadyPollTimer.unref?.();
    // para o poll se o processo ficar dias no ar sem sessão
    waReadyMaxTimer = setTimeout(() => {
      if (waReadyPollTimer) {
        clearInterval(waReadyPollTimer);
        waReadyPollTimer = null;
      }
      waReadyMaxTimer = null;
    }, 7 * 24 * 60 * 60 * 1000);
    waReadyMaxTimer.unref?.();
  }
  // Eventos do mundo sem “gatilho” de mensagem humana
  startWorldClock();

  if (managed && onControlEvent) {
    snapshotTimer = setInterval(() => {
      emitSnapshot();
    }, 2000);
    snapshotTimer.unref?.();
  }

  // TUI: entra no alternate screen buffer quando TTY + tuiEnabled (suprimida em managed mode)
  // (QR/wizard já terminaram; agora a tela é do painel)
  if (!managed && config.tuiEnabled !== false && process.stdout.isTTY) {
    try {
      tui.start();
    } catch (err) {
      console.warn('[fun] TUI não iniciou:', String(err?.message || err));
    }
  } else if (!managed && config.tuiEnabled === false) {
    console.log('[fun] TUI desligada (tuiEnabled=false) — fallback plain logs');
  }

  emitControl('child:phase', { phase: 'ready' });
  if (managed) emitSnapshot();

  console.log(
    messagesEnabled
      ? '[fun] Pronto. /help · /cf · /bingo · /tarot · /loja · relógio do mundo ON\n'
      : '[fun] API dashboard ativa. Escaneie o QR quando o ban acabar.\n'
  );

  return { config, getSocket: () => currentSocket, funModule, stopWorldClock, tui, auditBus, shutdown };
}

export function scheduleWorldClockTimers({
  intervalMs,
  initialDelayMs = 20_000,
  onTick,
  setIntervalFn = setInterval,
  clearIntervalFn = clearInterval,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  const intervalTimer = setIntervalFn(() => {
    void onTick?.();
  }, intervalMs);
  intervalTimer?.unref?.();

  let initialTimer = setTimeoutFn(() => {
    initialTimer = null;
    void onTick?.();
  }, initialDelayMs);
  initialTimer?.unref?.();

  return {
    stop() {
      if (initialTimer) {
        clearTimeoutFn(initialTimer);
        initialTimer = null;
      }
      clearIntervalFn(intervalTimer);
    },
  };
}
