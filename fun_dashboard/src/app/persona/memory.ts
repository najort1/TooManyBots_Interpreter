import { funApi } from "@/lib/api";

export type Settings = {
  enabled: boolean;
  learningEnabled: boolean;
  reflectionEnabled: boolean;
  maxChars: number;
  contextTokens: number;
  memoryTokens: number;
  retentionDays: number[];
  reflectionIntervalMs: number;
  dailyLimit: number;
};

type Note = { text: string; now: number; confidence?: number; memberJid?: string };
type Version = Note & { id: string };

export type Experience = Version & {
  kind: string;
  messageIds: string[];
  decision: {
    context?: string;
    interpretation?: string;
    emotion?: string;
    intention: string;
    expectation?: string;
    confidence?: number;
    importance: number;
    pending?: string;
    dueAt?: number;
  };
  outcomes: Note[];
  reviews: Note[];
};

export type Memory = {
  settings: Settings;
  globalEnabled: boolean;
  decisions: Experience[];
  nextOffset: number | null;
  state: {
    metrics: { calls?: number; inputTokens?: number; outputTokens?: number; estimatedCalls?: number };
    lessons: (Version & { kind: string; invalidated?: boolean; sources?: string[] })[];
    profiles: Version[];
    intentions: (Version & { dueAt: number; expiresAt: number; done?: boolean })[];
  };
  audit: { op: string; now: number; id?: string }[];
};

export type Action = (op: string, payload?: Record<string, unknown>) => Promise<void>;

export const date = (time: number) => new Date(time).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
export const confidence = (value?: number) => typeof value === "number" ? Math.round(value * 100) + "% de confiança" : "";

const errors: Record<string, string> = {
  unauthorized: "Faça login novamente para acessar a memória.",
  "scope-not-allowed": "O grupo selecionado não está mais disponível.",
  "no-evidence": "Ainda não há interações suficientes para essa reflexão.",
  disabled: "A reflexão está desativada. Confira a configuração da persona e do modelo.",
  busy: "A persona já está refletindo. Aguarde a conclusão.",
  "daily-limit": "A persona atingiu o limite diário de reflexões.",
  "invalid-output": "O modelo não retornou uma reflexão válida.",
  stale: "A memória mudou durante a análise. Atualize a página.",
  "generation-failed": "O modelo não conseguiu concluir a reflexão.",
  "not-found": "O registro não existe mais. Atualize a página.",
  "invalid-input": "Confira os valores e os limites antes de salvar.",
};

export function errorText(error: unknown) {
  if (error instanceof Error) {
    if (error.message.startsWith("rate-limit")) return "Limite de requisições atingido. Aguarde um minuto.";
    if (errors[error.message]) return errors[error.message];
  }
  return "Não foi possível concluir a operação. Verifique a conexão e tente novamente.";
}

export async function exportHistory(scope: string, signal: AbortSignal) {
  const page = (offset: number) => funApi.personaMemory<Memory>(scope, "export", { offset, limit: 500 }, signal);
  const { nextOffset, decisions, ...snapshot } = await page(0);
  let offset = nextOffset;
  const records = new Map(decisions.map(item => [item.id, item]));
  while (offset != null) {
    const more = await page(offset);
    for (const item of more.decisions) records.set(item.id, item);
    if (more.nextOffset !== null && more.nextOffset <= offset) throw new Error("invalid-pagination");
    offset = more.nextOffset;
  }
  if (signal.aborted) return;
  const json = JSON.stringify({ scope, exportedAt: Date.now(), ...snapshot, decisions: [...records.values()] }, null, 2);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
  link.download = "persona-" + scope.split("@")[0] + "-" + Date.now() + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
