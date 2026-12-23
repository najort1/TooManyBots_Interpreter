import { createIngestionQueue } from './ingestionQueue.js';

const QUEUE_CLASSES = {
  FAST: 'fast',
  STATE: 'state',
  HEAVY: 'heavy',
};

const CLASS_ORDER = [QUEUE_CLASSES.FAST, QUEUE_CLASSES.STATE, QUEUE_CLASSES.HEAVY];

const LLM_BOUND_COMMAND_HEADS = new Set([
  'tarot', 'taro', 'vidente',
  'ship',
  'qmp', 'quememaisprovavel', 'maisprovavel', 'mostlikely',
  'roletarussa', 'roleta_russa', 'russianroulette', 'rr',
  'puxar', 'gatilho', 'pull',
  'cancelar', 'cancelamento', 'cancel',
  'fofoca', 'rumor', 'gossip',
  'oraculo', 'oraculomaldito', 'oraculomaluco', 'perguntamaluca',
  'illuminati', 'iluminati', 'conspiracao', 'teoria',
  'roast', 'zoar', 'humilhar',
  'assaltar', 'assalto', 'roubar', 'assault', 'crime',
  'gerar', 'gerarimagem', 'imagem', 'create', 'imaginar', 'imagine', 'desenhar', 'render',
]);

const PER_ACTOR_LLM_COMMAND_HEADS = new Set([
  'tarot', 'taro', 'vidente',
  'ship',
]);

function commandHead(commandText = '') {
  return String(commandText ?? '')
    .trim()
    .replace(/^\//, '')
    .split(/\s+/, 1)[0]
    ?.toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9_]/g, '') || '';
}

export function isLlmBoundCommand(commandText = '') {
  return LLM_BOUND_COMMAND_HEADS.has(commandHead(commandText));
}

export function isPerActorLlmCommand(commandText = '') {
  return PER_ACTOR_LLM_COMMAND_HEADS.has(commandHead(commandText));
}

function computeClass(commandText = '', messageType = '') {
  const text = String(commandText ?? '').trim().toLowerCase();
  if (!text && !messageType) return QUEUE_CLASSES.FAST;

  if (messageType === 'image' || messageType === 'video' || messageType === 'document' || messageType === 'audio' || messageType === 'album') {
    return QUEUE_CLASSES.HEAVY;
  }

  if (isLlmBoundCommand(text)) {
    return QUEUE_CLASSES.HEAVY;
  }

  const heavyPrefixes = ['fig', 'gif', 'imagine', 'draw', 'img', 'sticker', 'toimg', 'togif', 'llm', 'ia', 'ai'];
  for (const p of heavyPrefixes) {
    if (text.startsWith(p) || text.startsWith('/' + p)) {
      return QUEUE_CLASSES.HEAVY;
    }
  }

  const statePrefixes = [
    'bet', 'aposta', 'roll', 'roleta', 'rival', 'duel', 'duelo',
    'buy', 'comprar', 'sell', 'vender', 'invest', 'investir',
    'vote', 'votar', 'bingo', 'leilao',
    'empresa', 'company', 'negocio',
  ];
  for (const p of statePrefixes) {
    if (text.startsWith(p) || text.startsWith('/' + p)) {
      return QUEUE_CLASSES.STATE;
    }
  }

  return QUEUE_CLASSES.FAST;
}

export function createCommandQueueManager({
  maxConcurrency = 8,
  globalConcurrency = undefined,
  fastConcurrency = 4,
  stateConcurrency = 2,
  heavyConcurrency = 1,
  maxQueueSize = 5000,
  warnThreshold = 1000,
  fastTaskTimeoutMs = 15000,
  stateTaskTimeoutMs = 30000,
  heavyTaskTimeoutMs = 60000,
  fastMaxDurationMs = 10000,
  stateMaxDurationMs = 30000,
  heavyMaxDurationMs = 120000,
  onWarn = null,
} = {}) {
  const queues = {};
  const classConfigs = {
    fast: {
      concurrency: Math.max(1, fastConcurrency),
      maxQueueSize: Math.max(1, Math.ceil(maxQueueSize * 0.5)),
      warnThreshold: Math.max(1, Math.ceil(warnThreshold * 0.5)),
      taskTimeoutMs: Math.max(0, fastTaskTimeoutMs),
      maxTaskDurationMs: Math.max(0, fastMaxDurationMs),
    },
    state: {
      concurrency: Math.max(1, stateConcurrency),
      maxQueueSize: Math.max(1, Math.ceil(maxQueueSize * 0.3)),
      warnThreshold: Math.max(1, Math.ceil(warnThreshold * 0.3)),
      taskTimeoutMs: Math.max(0, stateTaskTimeoutMs),
      maxTaskDurationMs: Math.max(0, stateMaxDurationMs),
    },
    heavy: {
      concurrency: Math.max(1, heavyConcurrency),
      maxQueueSize: Math.max(1, Math.ceil(maxQueueSize * 0.2)),
      warnThreshold: Math.max(1, Math.ceil(warnThreshold * 0.2)),
      taskTimeoutMs: Math.max(0, heavyTaskTimeoutMs),
      maxTaskDurationMs: Math.max(0, heavyMaxDurationMs),
    },
  };

  const totalConcurrencyLimit = Math.max(
    1,
    Math.floor(Number(globalConcurrency ?? maxConcurrency) || 1)
  );
  let globalActive = 0;
  let schedulerRunning = false;
  let schedulerPending = false;
  let rotationCursor = 0;

  /**
   * Fila de classes em RODÍZIO. O cursor avança a cada vaga concedida, então a
   * próxima concessão começa na classe SEGUINTE à que acabou de receber.
   *
   * Antes, cada classe tentava pegar a vaga por conta própria (pull): a classe
   * que terminava reaproveitava a vaga de forma síncrona e, com backlog
   * sustentado e teto global, as irmãs nunca eram atendidas. Aqui a decisão é
   * única e rotativa — nenhuma classe pode monopolizar o semáforo, mantendo os
   * limites por classe e a serialização por chave intactos.
   */
  function grantNextSlot() {
    for (let step = 0; step < CLASS_ORDER.length; step += 1) {
      const index = (rotationCursor + step) % CLASS_ORDER.length;
      const queue = queues[CLASS_ORDER[index]];
      if (!queue?.hasPendingWork?.()) continue;

      // Concede ANTES de iniciar: a fila consome a vaga dentro de
      // `tryStartGranted()`; se não conseguir começar (item cancelado/expirado
      // na janela) ou lançar, a vaga é devolvida e o rodízio continua.
      globalActive += 1;
      rotationCursor = (index + 1) % CLASS_ORDER.length;
      let started = false;
      try {
        started = queue.tryStartGranted();
      } finally {
        if (!started) globalActive -= 1;
      }
      if (started) return true;
    }
    return false;
  }

  function runScheduler() {
    let guard = 0;
    while (globalActive < totalConcurrencyLimit) {
      if (guard++ > 4096) break; // trava contra loop patológico
      if (!grantNextSlot()) break;
    }
  }

  /**
   * Acorda o scheduler. Roda de forma síncrona (como o pull antigo) para não
   * atrasar o primeiro item, mas com guarda de reentrância: uma concessão nunca
   * dispara o scheduler dentro dele mesmo.
   */
  function wakeScheduler() {
    if (schedulerRunning) {
      schedulerPending = true;
      return;
    }
    schedulerRunning = true;
    try {
      runScheduler();
    } finally {
      schedulerRunning = false;
    }
    if (schedulerPending) {
      schedulerPending = false;
      wakeScheduler();
    }
  }

  function releaseGlobalSlot() {
    globalActive = Math.max(0, globalActive - 1);
    wakeScheduler();
  }

  const serialQueues = new Map();

  function runSerial(serialKey, fn) {
    const prev = serialQueues.get(serialKey) || Promise.resolve();
    const next = prev.then(
      () => fn(),
      () => fn()
    );
    const cleanup = next.catch(() => {}).then(() => {
      if (serialQueues.get(serialKey) === cleanup) {
        serialQueues.delete(serialKey);
      }
    });
    serialQueues.set(serialKey, cleanup);
    return next;
  }

  for (const klass of CLASS_ORDER) {
    const cfg = classConfigs[klass];
    queues[klass] = createIngestionQueue({
      concurrency: cfg.concurrency,
      maxQueueSize: cfg.maxQueueSize,
      warnThreshold: cfg.warnThreshold,
      taskTimeoutMs: cfg.taskTimeoutMs,
      maxTaskDurationMs: cfg.maxTaskDurationMs,
      onWarn: onWarn ? () => onWarn(klass) : null,
    });
    // O semáforo global é do MANAGER (soma das classes) e o gerencia em RODÍZIO:
    // a fila só sinaliza trabalho (`request`) e o manager chama
    // `tryStartGranted()` na classe da vez. A fila só retira um item do bucket
    // quando a vaga já é dela, então o relógio de execução nunca começa enquanto
    // o item espera concorrência do processo inteiro.
    queues[klass].attachGlobalSlot({
      request: wakeScheduler,
      release: releaseGlobalSlot,
    });
  }

  function enqueue({
    key,
    payload,
    handler,
    priority = 'high',
    commandText = '',
    messageType = '',
    requiresHeavyWork = false,
    serializationKey = '',
    waitTimeoutMs,
    executionTimeoutMs,
    signal,
  }) {
    const klass = requiresHeavyWork ? QUEUE_CLASSES.HEAVY : computeClass(commandText, messageType);
    const queue = queues[klass];

    const normalizedSerialKey = String(serializationKey ?? '').trim();
    const wrappedHandler = normalizedSerialKey
      ? (p, ctx) => runSerial(normalizedSerialKey, () => handler(p, ctx))
      : handler;

    const result = queue.enqueue({
      key,
      payload,
      handler: wrappedHandler,
      priority,
      waitTimeoutMs,
      executionTimeoutMs,
      signal,
    });
    return {
      accepted: result.accepted,
      reason: result.accepted ? null : result.reason,
      queueClass: klass,
      serialKey: normalizedSerialKey || null,
      snapshot: result.snapshot,
    };
  }

  function cancelPending(key) {
    let total = 0;
    for (const klass of CLASS_ORDER) {
      total += queues[klass].cancelPending(key);
    }
    return total;
  }

  function resolveQueue(klass) {
    return queues[klass] || null;
  }

  function getSnapshot() {
    const snapshots = {};
    let totalQueued = 0;
    let totalRunning = 0;
    let totalAccepted = 0;
    let totalRejected = 0;
    let totalCompleted = 0;
    let totalFailed = 0;

    for (const klass of CLASS_ORDER) {
      const s = queues[klass].getSnapshot();
      snapshots[klass] = s;
      totalQueued += s.queued;
      totalRunning += s.running;
      totalAccepted += s.accepted;
      totalRejected += s.rejected;
      totalCompleted += s.completed;
      totalFailed += s.failed;
    }

    return {
      queues: snapshots,
      totalQueued,
      totalRunning,
      totalAccepted,
      totalRejected,
      totalCompleted,
      totalFailed,
      globalActive,
      totalConcurrencyLimit,
      updatedAt: Date.now(),
    };
  }

  async function onIdle() {
    const promises = CLASS_ORDER.map(klass => queues[klass].onIdle());
    await Promise.all(promises);
  }

  return {
    enqueue,
    cancelPending,
    resolveQueue,
    getSnapshot,
    onIdle,
    computeClass,
    QUEUE_CLASSES,
  };
}
