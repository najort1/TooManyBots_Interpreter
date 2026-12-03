import { normalizeInt } from '../utils/normalization.js';

function safeAverage(total, count) {
  if (!Number.isFinite(total) || !Number.isFinite(count) || count <= 0) return 0;
  return Number((total / count).toFixed(2));
}

function normalizePositiveInt(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  return normalizeInt(value, fallback, {
    min,
    max,
    rounding: 'floor',
    clampMin: false,
    clampMax: true,
  });
}

function toPercentile(sorted, pct) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * pct)));
  return sorted[idx];
}

/**
 * Fila de ingestão por chave (bucket) com concorrência própria.
 *
 * Dois orçamentos de tempo distintos, de propósito:
 *
 * - **Espera** (`taskTimeoutMs`, ou `item.waitTimeoutMs`): começa quando o item
 *   entra na fila, INCLUSIVE enquanto ele aguarda um slot global (semáforo do
 *   chamador, ex. `runtime/commandQueue.js`). Enquanto espera, o item continua
 *   na fila e pode ser removido por `cancelPending(key)`/`item.signal` — nunca
 *   executou nada.
 * - **Execução** (`maxTaskDurationMs`, ou `item.executionTimeoutMs`): só começa
 *   DEPOIS que o item adquiriu o slot global e o handler vai de fato rodar.
 *   Antes disso o relógio nem existe, então um item não "queima" seu orçamento
 *   de execução esperando concorrência do processo inteiro.
 *
 * Para pagar esse adiamento, a fila adquire o slot global ANTES de retirar o
 * item do bucket: se não houver vaga, nada é retirado e nada é contado como
 * iniciado. Um item que expirou ou foi cancelado durante a espera é descartado
 * ali mesmo, liberando a vaga recém-adquirida sem chamar o handler.
 */
export function createIngestionQueue({
  concurrency = 8,
  maxQueueSize = 5000,
  warnThreshold = 1000,
  taskTimeoutMs = 0,
  maxTaskDurationMs = 0,
  onWarn = null,
} = {}) {
  const normalizedConcurrency = normalizePositiveInt(concurrency, 8, { min: 1, max: 64 });
  const normalizedMaxQueueSize = normalizePositiveInt(maxQueueSize, 5000, { min: 1, max: 200000 });
  const normalizedWarnThreshold = Math.max(
    1,
    Math.min(normalizedMaxQueueSize, normalizePositiveInt(warnThreshold, 1000, { min: 1, max: normalizedMaxQueueSize }))
  );
  const normalizedTaskTimeout = Math.max(0, normalizePositiveInt(taskTimeoutMs, 0, { min: 0, max: 300000 }));
  const normalizedMaxDuration = Math.max(0, normalizePositiveInt(maxTaskDurationMs, 0, { min: 0, max: 600000 }));

  const buckets = new Map();
  const readyKeys = [];
  const readyKeySet = new Set();
  const idleWaiters = new Set();

  let runningCount = 0;
  let queuedCount = 0;
  let thresholdWarningActive = false;

  const startedAt = Date.now();
  const counters = {
    accepted: 0,
    rejected: 0,
    rejectedTimeout: 0,
    rejectedDuration: 0,
    rejectedAborted: 0,
    started: 0,
    completed: 0,
    failed: 0,
    maxQueuedObserved: 0,
    totalWaitMs: 0,
    totalProcessMs: 0,
  };

  const waitTimeSamples = [];
  const processTimeSamples = [];

  function notifyIdleIfNeeded() {
    if (runningCount > 0 || queuedCount > 0) return;
    for (const resolve of idleWaiters) {
      try {
        resolve();
      } catch {

      }
    }
    idleWaiters.clear();
  }

  function currentSnapshot() {
    const nowTs = Date.now();
    const uptimeSeconds = Math.max(1, (nowTs - startedAt) / 1000);
    const sortedWait = [...waitTimeSamples].sort((a, b) => a - b);
    const sortedProcess = [...processTimeSamples].sort((a, b) => a - b);
    return {
      concurrency: normalizedConcurrency,
      maxQueueSize: normalizedMaxQueueSize,
      warnThreshold: normalizedWarnThreshold,
      taskTimeoutMs: normalizedTaskTimeout,
      maxTaskDurationMs: normalizedMaxDuration,
      queued: queuedCount,
      running: runningCount,
      activeKeys: buckets.size,
      accepted: counters.accepted,
      rejected: counters.rejected,
      rejectedTimeout: counters.rejectedTimeout,
      rejectedDuration: counters.rejectedDuration,
      rejectedAborted: counters.rejectedAborted,
      started: counters.started,
      completed: counters.completed,
      failed: counters.failed,
      maxQueuedObserved: counters.maxQueuedObserved,
      avgWaitMs: safeAverage(counters.totalWaitMs, counters.started),
      avgProcessMs: safeAverage(counters.totalProcessMs, counters.completed + counters.failed + counters.rejectedDuration),
      p50WaitMs: toPercentile(sortedWait, 0.5),
      p95WaitMs: toPercentile(sortedWait, 0.95),
      p99WaitMs: toPercentile(sortedWait, 0.99),
      p50ProcessMs: toPercentile(sortedProcess, 0.5),
      p95ProcessMs: toPercentile(sortedProcess, 0.95),
      p99ProcessMs: toPercentile(sortedProcess, 0.99),
      acceptedPerSecond: Number((counters.accepted / uptimeSeconds).toFixed(2)),
      processedPerSecond: Number(((counters.completed + counters.failed) / uptimeSeconds).toFixed(2)),
      droppedPerSecond: Number((counters.rejected / uptimeSeconds).toFixed(2)),
      startedAt,
      updatedAt: nowTs,
    };
  }

  function maybeWarnThreshold() {
    if (queuedCount >= normalizedWarnThreshold && !thresholdWarningActive) {
      thresholdWarningActive = true;
      if (typeof onWarn === 'function') {
        onWarn(currentSnapshot());
      }
      return;
    }
    if (queuedCount < normalizedWarnThreshold && thresholdWarningActive) {
      thresholdWarningActive = false;
    }
  }

  /** Remove o item da fila liberando os ganchos que ele carrega. */
  function detachItem(item) {
    if (typeof item.cleanup === 'function') {
      try {
        item.cleanup();
      } catch {
        // gancho de limpeza é best-effort
      }
    }
  }

  function isWaitExpired(item, now) {
    if (!(item.waitTimeoutMs > 0)) return false;
    return now - item.queuedAt >= item.waitTimeoutMs;
  }

  /**
   * Retira a chave da fila de prontos (`readyKeys` + `readyKeySet`).
   *
   * É a peça do RODÍZIO ENTRE CHAVES da baseline: a chave é retirada no momento
   * em que uma tarefa dela começa e só volta — sempre no FIM — quando essa
   * tarefa termina (`rescheduleKey` no `finally`). Sem isso a chave com backlog
   * ficava eternamente na cabeça de `readyKeys` e as outras chaves da MESMA
   * fila esperavam o backlog inteiro (starvation intra-classe).
   */
  function detachReadyKey(key) {
    readyKeySet.delete(key);
    const index = readyKeys.indexOf(key);
    if (index >= 0) readyKeys.splice(index, 1);
  }

  /**
   * Próximo item elegível do bucket mais antigo, SEM retirar nada da fila.
   * Retorna `null` quando não há nenhum item válido (descartando os expirados).
   */
  function peekNextItem() {
    while (readyKeys.length > 0) {
      const key = readyKeys[0];
      const bucket = buckets.get(key);
      const bucketLength = (bucket?.high?.length || 0) + (bucket?.low?.length || 0);
      if (!bucket || bucket.active || bucketLength === 0) {
        detachReadyKey(key);
        if (bucket && !bucket.active && bucketLength === 0) {
          buckets.delete(key);
        }
        continue;
      }

      const now = Date.now();
      for (const arr of [bucket.high, bucket.low]) {
        while (arr.length > 0) {
          const item = arr[0];
          if (item.aborted) {
            // Cancelado por `item.signal` enquanto esperava: nunca executa.
            arr.shift();
            queuedCount -= 1;
            counters.rejectedAborted += 1;
            counters.rejected += 1;
            detachItem(item);
            maybeWarnThreshold();
            continue;
          }
          if (isWaitExpired(item, now)) {
            arr.shift();
            queuedCount -= 1;
            counters.rejectedTimeout += 1;
            counters.rejected += 1;
            detachItem(item);
            maybeWarnThreshold();
            continue;
          }
          return { key, item, bucket };
        }
      }

      // Bucket sem itens válidos (tudo expirado/cancelado): sai da fila de prontos.
      detachReadyKey(key);
      if (bucket.high.length + bucket.low.length === 0) {
        buckets.delete(key);
      }
      continue;
    }
    return null;
  }

  /**
   * Retira o item do bucket e TIRA a chave da cabeça da fila de prontos.
   * Chamado só depois de garantir capacidade (e, no modo PULL, a vaga global).
   */
  function takePeekedItem({ key, item, bucket }) {
    const arr = bucket.high[0] === item ? bucket.high : bucket.low;
    const index = arr.indexOf(item);
    if (index < 0) return null;
    arr.splice(index, 1);
    queuedCount -= 1;
    // Rodízio entre chaves: esta chave só volta (no fim) quando o item atual
    // terminar. Uma tarefa ativa por chave continua garantida por `bucket.active`.
    detachReadyKey(key);
    return { key, item, bucket };
  }

  function rescheduleKey(key) {
    if (readyKeySet.has(key)) return;
    const bucket = buckets.get(key);
    if (!bucket) return;
    readyKeySet.add(key);
    readyKeys.push(key);
  }

  /**
   * Retira o próximo item VÁLIDO do bucket mais antigo, descartando cancelados e
   * expirados sem chamar handler. Não mexe em slot global: quem chama decide se
   * já tem vaga (modo PUSH) ou se precisa adquirir (modo PULL).
   *
   * @returns {{ key: string, item: object, bucket: object, now: number } | null}
   */
  function takeNextEligible() {
    for (let guard = 0; guard < 512; guard += 1) {
      const peeked = peekNextItem();
      if (!peeked) {
        notifyIdleIfNeeded();
        return null;
      }

      const taken = takePeekedItem(peeked);
      if (!taken) {
        rescheduleKey(peeked.key);
        return null;
      }

      const now = Date.now();
      // Revalidação final entre a decisão de iniciar e o início do handler: um
      // cancelamento/expiração que chegue nessa janela não executa nada.
      if (taken.item.aborted) {
        counters.rejectedAborted += 1;
        counters.rejected += 1;
        detachItem(taken.item);
        rescheduleKey(taken.key);
        maybeWarnThreshold();
        continue;
      }
      if (isWaitExpired(taken.item, now)) {
        counters.rejectedTimeout += 1;
        counters.rejected += 1;
        detachItem(taken.item);
        rescheduleKey(taken.key);
        maybeWarnThreshold();
        continue;
      }

      return { key: taken.key, item: taken.item, bucket: taken.bucket, now };
    }
    return null;
  }

  /**
   * Inicia UM item já retirado da fila: bookkeeping, orçamento de EXECUÇÃO e o
   * handler. A vaga global (quando existe) já é do item neste ponto.
   */
  function startItem({ key, item, bucket, now }) {
    bucket.active = true;
    runningCount += 1;
    maybeWarnThreshold();
    counters.started += 1;
    const waitMs = Math.max(0, now - item.queuedAt);
    counters.totalWaitMs += waitMs;
    if (waitTimeSamples.length >= 1000) waitTimeSamples.shift();
    waitTimeSamples.push(waitMs);

    // O relógio de execução começa AQUI, quando a vaga global já é nossa.
    const executionBudgetMs = item.executionTimeoutMs > 0
      ? item.executionTimeoutMs
      : normalizedMaxDuration;
    let abortController = null;
    let abortSignal = undefined;
    let abortTimer = null;
    let wasAborted = false;
    function onExternalAbort() {
      wasAborted = true;
      try { abortController?.abort(item.signal?.reason); } catch { /* ignore */ }
    }
    // O item já saiu da fila: o relógio de ESPERA não vale mais nada.
    detachItem(item);
    if (executionBudgetMs > 0) {
      abortController = new AbortController();
      abortSignal = abortController.signal;
      abortTimer = setTimeout(() => {
        wasAborted = true;
        try { abortController.abort(); } catch {}
      }, executionBudgetMs);
      if (item.signal) {
        if (item.signal.aborted) {
          wasAborted = true;
          try { abortController.abort(item.signal.reason); } catch {}
        } else if (typeof item.signal.addEventListener === 'function') {
          item.signal.addEventListener('abort', onExternalAbort, { once: true });
        }
      }
    }

    void (async () => {
      const processStartedAt = Date.now();
      try {
        await item.handler(item.payload, { signal: abortSignal });
        if (wasAborted) {
          counters.rejectedDuration += 1;
          counters.failed += 1;
        } else {
          if (abortTimer) clearTimeout(abortTimer);
          counters.completed += 1;
        }
      } catch {
        if (!wasAborted) {
          if (abortTimer) clearTimeout(abortTimer);
        } else {
          counters.rejectedDuration += 1;
        }
        counters.failed += 1;
      } finally {
        if (abortTimer) clearTimeout(abortTimer);
        if (item.signal && typeof item.signal.removeEventListener === 'function') {
          item.signal.removeEventListener('abort', onExternalAbort);
        }
        const processMs = Math.max(0, Date.now() - processStartedAt);
        counters.totalProcessMs += processMs;
        if (processTimeSamples.length >= 1000) processTimeSamples.shift();
        processTimeSamples.push(processMs);

        runningCount -= 1;
        bucket.active = false;

        const pendingInBucket = bucket.high.length + bucket.low.length;
        if (pendingInBucket > 0) {
          rescheduleKey(key);
        } else {
          buckets.delete(key);
        }

        notifyIdleIfNeeded();
        // Libera a vaga global ANTES de drenar de novo. No modo PUSH a próxima
        // concessão é do scheduler do manager (rodízio entre classes), então
        // esta classe não recupera o slot por conta própria.
        releaseSlot?.();
        scheduleDrain();
      }
    })();
  }

  /**
   * Modo PULL (fila standalone, sem scheduler): adquire a vaga global aqui e só
   * então retira o item — nada sai da fila sem capacidade real.
   */
  function pullDrain() {
    while (runningCount < normalizedConcurrency) {
      const peeked = peekNextItem();
      if (!peeked) {
        notifyIdleIfNeeded();
        return;
      }

      // Sem vaga global: o item continua NA FILA, cancelável e com o relógio de
      // espera correndo. `scheduleDrain` roda de novo quando uma vaga é liberada.
      if (typeof acquireSlot === 'function' && !acquireSlot()) {
        return;
      }

      const taken = takeNextEligible();
      if (!taken) {
        releaseSlot?.();
        notifyIdleIfNeeded();
        return;
      }
      startItem(taken);
    }
  }

  function scheduleDrain() {
    if (typeof notifyScheduler === 'function') {
      // Modo PUSH: a vaga é concedida pelo scheduler do manager, que faz rodízio
      // entre as classes. Aqui apenas sinalizamos que existe trabalho elegível —
      // nenhuma vaga é tomada por conta própria (era o que deixava a classe que
      // terminou se reapropriar do slot indefinidamente sob backlog).
      notifyScheduler();
      return;
    }
    pullDrain();
  }

  /**
   * Modo PUSH: o scheduler JÁ concedeu a vaga global e pede no máximo um item.
   * @returns {boolean} true quando um handler começou (a vaga foi consumida)
   */
  function tryStartGranted() {
    if (typeof notifyScheduler !== 'function') return false;
    if (runningCount >= normalizedConcurrency) return false;
    const taken = takeNextEligible();
    if (!taken) return false;
    startItem(taken);
    return true;
  }

  /** Existe item elegível para iniciar AGORA se houver vaga global? (barato) */
  function hasPendingWork() {
    return runningCount < normalizedConcurrency && readyKeys.length > 0;
  }

  /**
   * @param {object} params
   * @param {string} params.key chave de serialização (ex.: jid)
   * @param {*} [params.payload]
   * @param {Function} params.handler
   * @param {'high'|'low'} [params.priority]
   * @param {number} [params.waitTimeoutMs] orçamento de espera (inclui fila + slot global)
   * @param {number} [params.executionTimeoutMs] orçamento de execução (só após o slot global)
   * @param {AbortSignal} [params.signal] cancelamento externo enquanto espera
   */
  function enqueue({ key, payload, handler, priority = 'high', waitTimeoutMs, executionTimeoutMs, signal }) {
    if (typeof handler !== 'function') {
      throw new Error('ingestion-queue handler is required');
    }

    if (queuedCount >= normalizedMaxQueueSize) {
      counters.rejected += 1;
      return { accepted: false, reason: 'queue-overflow', snapshot: currentSnapshot() };
    }

    const normalizedKey = String(key ?? '').trim() || 'unknown';
    const normalizedPriority = String(priority ?? 'high').trim().toLowerCase() === 'low'
      ? 'low'
      : 'high';

    const noop = () => {};
    const normalizedWaitTimeout = typeof waitTimeoutMs === 'undefined'
      ? normalizedTaskTimeout
      : Math.max(0, normalizePositiveInt(waitTimeoutMs, 0, { min: 0, max: 300000 }));
    const normalizedExecutionTimeout = typeof executionTimeoutMs === 'undefined'
      ? normalizedMaxDuration
      : Math.max(0, normalizePositiveInt(executionTimeoutMs, 0, { min: 0, max: 600000 }));

    if (signal?.aborted) {
      counters.rejectedAborted += 1;
      counters.rejected += 1;
      return { accepted: false, reason: 'aborted', snapshot: currentSnapshot() };
    }

    const bucket = buckets.get(normalizedKey) ?? { high: [], low: [], active: false };
    if (!buckets.has(normalizedKey)) {
      buckets.set(normalizedKey, bucket);
    }

    const item = {
      queuedAt: Date.now(),
      payload,
      handler,
      waitTimeoutMs: normalizedWaitTimeout,
      executionTimeoutMs: normalizedExecutionTimeout,
      signal: signal || null,
      aborted: false,
      cleanup: noop,
    };

    const markAborted = () => {
      item.aborted = true;
      const activeBucket = buckets.get(normalizedKey) || bucket;
      const arr = activeBucket[normalizedPriority];
      const index = arr.indexOf(item);
      if (index >= 0) {
        arr.splice(index, 1);
        queuedCount = Math.max(0, queuedCount - 1);
        counters.rejectedAborted += 1;
        counters.rejected += 1;
        maybeWarnThreshold();
        notifyIdleIfNeeded();
        scheduleDrain();
      }
      detachItem(item);
    };

    const markWaitExpired = () => {
      item.waitExpired = true;
      const activeBucket = buckets.get(normalizedKey) || bucket;
      const arr = activeBucket[normalizedPriority];
      const index = arr.indexOf(item);
      if (index < 0) return; // já saiu da fila (executando ou descartado)
      arr.splice(index, 1);
      queuedCount = Math.max(0, queuedCount - 1);
      counters.rejectedTimeout += 1;
      counters.rejected += 1;
      maybeWarnThreshold();
      detachItem(item);
      notifyIdleIfNeeded();
      // A fila pode ter itens elegíveis atrás deste: não deixa nada parado.
      scheduleDrain();
    };

    const cleanupFns = [];
    if (normalizedWaitTimeout > 0) {
      // O relógio de ESPERA vale inclusive enquanto o item disputa o slot
      // global: ao estourar, ele sai da fila e o handler nunca é chamado.
      const waitTimer = setTimeout(markWaitExpired, normalizedWaitTimeout);
      if (typeof waitTimer.unref === 'function') waitTimer.unref();
      cleanupFns.push(() => clearTimeout(waitTimer));
    }
    if (signal && typeof signal.addEventListener === 'function') {
      const onAbort = () => markAborted();
      signal.addEventListener('abort', onAbort, { once: true });
      cleanupFns.push(() => signal.removeEventListener('abort', onAbort));
      if (signal.aborted) {
        cleanupFns.forEach((fn) => {
          try { fn(); } catch { /* best-effort */ }
        });
        markAborted();
        return { accepted: false, reason: 'aborted', snapshot: currentSnapshot() };
      }
    }
    item.cleanup = () => {
      for (const fn of cleanupFns.splice(0, cleanupFns.length)) {
        try {
          fn();
        } catch {
          // gancho de limpeza é best-effort
        }
      }
    };

    bucket[normalizedPriority].push(item);
    queuedCount += 1;
    counters.accepted += 1;
    counters.maxQueuedObserved = Math.max(counters.maxQueuedObserved, queuedCount);
    maybeWarnThreshold();

    if (!bucket.active) {
      rescheduleKey(normalizedKey);
    }

    scheduleDrain();
    return { accepted: true, snapshot: currentSnapshot() };
  }

  function cancelPending(key) {
    const normalizedKey = String(key ?? '').trim();
    if (!normalizedKey) return 0;
    const bucket = buckets.get(normalizedKey);
    if (!bucket) return 0;
    const count = bucket.high.length + bucket.low.length;
    for (const item of [...bucket.high, ...bucket.low]) detachItem(item);
    bucket.high.length = 0;
    bucket.low.length = 0;
    buckets.delete(normalizedKey);
    readyKeySet.delete(normalizedKey);
    const readyIndex = readyKeys.indexOf(normalizedKey);
    if (readyIndex >= 0) readyKeys.splice(readyIndex, 1);
    queuedCount -= count;
    counters.rejected += count;
    notifyIdleIfNeeded();
    // Cancelar uma chave pode liberar outras chaves desta classe: reavalia para
    // não deixar trabalho elegível parado (nos dois modos, PULL e PUSH).
    scheduleDrain();
    return count;
  }

  function onIdle() {
    if (runningCount === 0 && queuedCount === 0) {
      return Promise.resolve();
    }
    return new Promise(resolve => {
      idleWaiters.add(resolve);
    });
  }

  /**
   * Semáforo GLOBAL opcional, injetado pelo chamador (ex.
   * `createCommandQueueManager`).
   *
   * Dois modos:
   * - **PUSH** (`request`): o scheduler externo decide QUANDO e PARA QUEM
   *   conceder a vaga (rodízio entre classes). A fila só sinaliza que tem
   *   trabalho (`request()`), e o scheduler chama `tryStartGranted()`. É o modo
   *   que impede uma classe com backlog de monopolizar o slot.
   * - **PULL** (`acquire`): a própria fila tenta pegar a vaga de forma síncrona
   *   antes de retirar o item da fila (fila standalone, sem manager).
   *
   * `release` devolve a vaga nos dois modos.
   */
  let acquireSlot = null;
  let releaseSlot = null;
  let notifyScheduler = null;

  function attachGlobalSlot({ acquire, request, release } = {}) {
    acquireSlot = typeof acquire === 'function' ? acquire : null;
    releaseSlot = typeof release === 'function' ? release : null;
    notifyScheduler = typeof request === 'function' ? request : null;
  }

  return {
    enqueue,
    cancelPending,
    onIdle,
    getSnapshot: currentSnapshot,
    attachGlobalSlot,
    /** Modo PUSH: true quando há item elegível e capacidade de classe livre. */
    hasPendingWork,
    /** Modo PUSH: inicia no máximo um item com a vaga já concedida pelo scheduler. */
    tryStartGranted,
    /** Reavalia a fila (usado pelo semáforo global quando libera uma vaga). */
    requestDrain: scheduleDrain,
  };
}
