/**
 * Helper de retentativas genérico para promessas.
 *
 * withRetries(maxRetries, attemptFn):
 * - executa attemptFn até `1 + maxRetries` vezes (total = 1 chamada inicial + maxRetries retries).
 * - attemptFn recebe (attemptIndex iniciando em 0, prevFailure) e deve:
 *   - retornar/resolver { ok: true, ...payload } em sucesso,
 *   - retornar/resolver { ok: false, reason, ... } em falha controlada,
 *   - ou throw (capturado e tratado como falha transient, rejeição armazenada em prevFailure.err).
 * - Pode retornar 'break' como reason em prevFailure para parar imediatamente (ex.: provider desabilitado).
 * - Retorna sempre o último resultado (sucesso ou falha final).
 *
 * Não tem delay/backoff — chamadas em série imediatas. Quem chama controla timeouts via budget.
 */

const BREAK = 'break';

function sleepWithSignal(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  if (signal?.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    if (signal) {
      signal.addEventListener?.('abort', onAbort, { once: true });
    }
  });
}

/**
 * @template T
 * @param {number} maxRetries número de retentativas após a primeira chamada.
 * @param {(attempt: number, prevFailure: any, ctx?: { signal?: AbortSignal | null }) => Promise<T> | T} attemptFn
 * @param {{ signal?: AbortSignal | null, backoffMs?: number | ((attempt: number) => number) }} [options]
 * @returns {Promise<T>}
 */
export async function withRetries(maxRetries, attemptFn, options = {}) {
  const signal = options?.signal || null;
  const backoffMs = options?.backoffMs ?? 0;
  const total = Math.max(1, Math.floor(Number(maxRetries) || 0) + 1);
  let last = null;
  let lastErr = null;
  for (let attempt = 0; attempt < total; attempt += 1) {
    if (signal?.aborted) {
      return { ok: false, reason: 'aborted', aborted: true, err: signal.reason };
    }
    try {
      const result = await attemptFn(attempt, last, { signal });
      if (signal?.aborted) {
        return { ok: false, reason: 'aborted', aborted: true, err: signal.reason };
      }
      if (result && result.ok) return result;
      last = result;
      // sinal de parada imediata (provider desabilitado, cfg off)
      if (result && result.reason === BREAK) return result;
      lastErr = null;
    } catch (err) {
      if (signal?.aborted) {
        return { ok: false, reason: 'aborted', aborted: true, err: signal.reason || err };
      }
      last = { ok: false, reason: err?.message || 'throw', err };
      lastErr = err;
    }
    if (attempt + 1 < total) {
      const delay = typeof backoffMs === 'function' ? Number(backoffMs(attempt)) : Number(backoffMs);
      if (Number.isFinite(delay) && delay > 0) {
        await sleepWithSignal(delay, signal);
        if (signal?.aborted) {
          return { ok: false, reason: 'aborted', aborted: true, err: signal.reason };
        }
      }
    }
  }
  // garante retorno de falha consistente
  if (last && typeof last === 'object') return last;
  return { ok: false, reason: lastErr?.message || 'retries-exhausted', err: lastErr };
}

export { BREAK };
