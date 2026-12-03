/**
 * AR-005 — cobertura histórica do ledger diário (`dailyLedgerSince`).
 *
 * `fun/dashboard/server.js` já devolve `dailyCoverage`
 * (`full | partial | unknown_historical`), `dailyLedgerSince` e `windowStartAt`.
 * Este módulo traduz isso para um aviso de UI SEM inventar dado: quando o
 * servidor não informa `dailyLedgerSince`, nenhuma data é exibida.
 */

export const DAILY_COVERAGE = Object.freeze({
  FULL: "full",
  PARTIAL: "partial",
  UNKNOWN: "unknown_historical",
});

/** Formata o instante de início da cobertura; `null` quando não há dado real. */
export function formatCoverageDate(timestamp) {
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  try {
    return new Date(ts).toLocaleString("pt-BR", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  } catch {
    return null;
  }
}

function normalizeCoverage(value) {
  const v = String(value || "").trim();
  if (v === DAILY_COVERAGE.FULL) return DAILY_COVERAGE.FULL;
  if (v === DAILY_COVERAGE.PARTIAL) return DAILY_COVERAGE.PARTIAL;
  if (v === DAILY_COVERAGE.UNKNOWN) return DAILY_COVERAGE.UNKNOWN;
  return null;
}

/**
 * @param {object} input
 * @param {"full"|"partial"|"unknown_historical"|undefined|null} [input.dailyCoverage]
 * @param {number|null|undefined} [input.dailyLedgerSince] primeiro registro `daily` no ledger
 * @param {number|null|undefined} [input.windowStartAt] início da janela de 24h
 * @returns {{
 *   coverage: "full"|"partial"|"unknown_historical",
 *   tone: "success"|"warn"|"neutral",
 *   label: string,
 *   detail: string,
 *   sinceAt: number|null,
 *   sinceLabel: string|null,
 *   hasDate: boolean,
 * }}
 */
export function describeDailyCoverage({
  dailyCoverage,
  dailyLedgerSince,
  windowStartAt,
} = {}) {
  const sinceRaw = Number(dailyLedgerSince);
  const hasSince = Number.isFinite(sinceRaw) && sinceRaw > 0;
  const sinceAt = hasSince ? sinceRaw : null;
  const sinceLabel = hasSince ? formatCoverageDate(sinceRaw) : null;
  const windowRaw = Number(windowStartAt);
  const windowStart = Number.isFinite(windowRaw) && windowRaw > 0 ? windowRaw : null;

  let coverage = normalizeCoverage(dailyCoverage);
  if (!coverage) {
    // Payload legado sem `dailyCoverage`: deriva do único dado real disponível.
    if (!hasSince) coverage = DAILY_COVERAGE.UNKNOWN;
    else if (windowStart !== null && sinceRaw <= windowStart) coverage = DAILY_COVERAGE.FULL;
    else coverage = DAILY_COVERAGE.PARTIAL;
  }

  if (coverage === DAILY_COVERAGE.FULL) {
    return {
      coverage,
      tone: "success",
      label: "Cobertura histórica completa",
      detail:
        "O ledger diário cobre toda a janela de 24h analisada para emissões e queimas (mint/sink).",
      sinceAt,
      sinceLabel,
      hasDate: sinceLabel !== null,
    };
  }

  if (coverage === DAILY_COVERAGE.PARTIAL && sinceLabel) {
    return {
      coverage,
      tone: "warn",
      label: "Histórico parcial",
      // AR-005 (rev.3): a frase tem de ser inequívoca e não pode sugerir que
      // outros motivos/fluxos foram cortados — o primeiro registro `daily`
      // delimita apenas a cobertura do próprio histórico de lançamentos de
      // `/daily` (o resto do ledger pode ter dados anteriores).
      detail: `O histórico de lançamentos de /daily cobre apenas parte das últimas 24 horas (primeiro registro em ${sinceLabel}).`,
      sinceAt,
      sinceLabel,
      hasDate: true,
    };
  }

  if (coverage === DAILY_COVERAGE.PARTIAL) {
    // Servidor disse "partial" mas não mandou a data: não inventar o marco.
    return {
      coverage: DAILY_COVERAGE.PARTIAL,
      tone: "warn",
      label: "Histórico parcial",
      detail: "O histórico de lançamentos de /daily cobre apenas parte das últimas 24 horas.",
      sinceAt: null,
      sinceLabel: null,
      hasDate: false,
    };
  }

  return {
    coverage: DAILY_COVERAGE.UNKNOWN,
    tone: "neutral",
    label: "Cobertura histórica desconhecida",
    detail:
      "O ledger diário ainda não tem registro de cobertura (`dailyLedgerSince` ausente): o fluxo de 24h pode estar incompleto.",
    sinceAt: null,
    sinceLabel: null,
    hasDate: false,
  };
}

/** Campos que vieram do servidor para o card de fluxo (nunca inventar defaults). */
export function dailyFlowExtras(mintSink24h) {
  const src = mintSink24h && typeof mintSink24h === "object" ? mintSink24h : {};
  const pick = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
  return {
    transfers: src.transfers === undefined ? null : pick(src.transfers),
    escrowLocked: src.escrowLocked === undefined ? null : pick(src.escrowLocked),
    escrowReleased: src.escrowReleased === undefined ? null : pick(src.escrowReleased),
    escrowDelta: src.escrowDelta === undefined ? null : pick(src.escrowDelta),
    dailyTrackedInLedger:
      typeof src.dailyTrackedInLedger === "boolean" ? src.dailyTrackedInLedger : null,
  };
}
