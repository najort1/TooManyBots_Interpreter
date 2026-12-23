"use client";

import { useEffect, useRef, useState } from "react";
import { Download, RefreshCw, Sparkles } from "lucide-react";
import { AppShell, useDashboardScope } from "@/components/layout/AppShell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { funApi } from "@/lib/api";
import { Controls } from "./Controls";
import { Audit, Entry, Evolution } from "./History";
import { errorText, exportHistory, type Action, type Memory } from "./memory";

const tabs = ["Decisões", "Evolução", "Configurações", "Auditoria"];
const limit = 30;

function Panel({ scope }: { scope: string }) {
  const [tab, setTab] = useState(tabs[0]);
  const [memory, setMemory] = useState<Memory>();
  const [offset, setOffset] = useState(0);
  const [pending, setPending] = useState("list");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [now, setNow] = useState(0);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    funApi.personaMemory<Memory>(scope, "list", { limit }, controller.signal)
      .then(data => {
        if (!controller.signal.aborted) {
          setMemory(data);
          setNow(Date.now());
        }
      })
      .catch(e => { if (!controller.signal.aborted) setError(errorText(e)); })
      .finally(() => { if (!controller.signal.aborted) setPending(""); });
    return () => controller.abort();
  }, [scope]);

  const run: Action = async (op, payload = {}) => {
    const signal = active.current?.signal;
    if (!signal || signal.aborted || pending) return;
    setPending(op);
    setError("");
    setNotice("");
    try {
      if (op === "export") {
        await exportHistory(scope, signal);
        setNotice("Exportação em JSON preparada. Guarde o arquivo em local privado.");
        return;
      }
      const next = Number(payload.offset ?? (op.startsWith("reset") ? 0 : offset));
      if (op === "reflect") {
        const result = await funApi.personaMemory<{ lessons: number; reviews: number }>(scope, op, {}, signal);
        setNotice("Reflexão concluída · " + result.lessons + " aprendizados e " + result.reviews + " revisões.");
      }
      const data = await funApi.personaMemory<Memory>(scope, op === "reflect" ? "list" : op, { ...payload, limit, offset: next }, signal);
      setMemory(data);
      setOffset(next);
      setNow(Date.now());
      if (op !== "reflect" && op !== "list") setNotice("Alteração salva.");
    } catch (e) {
      if (!signal.aborted) setError(errorText(e));
    } finally {
      if (!signal.aborted) setPending("");
    }
  };

  const metrics = memory?.state.metrics;
  const enabled = memory?.settings.enabled && memory.globalEnabled;
  return <fieldset disabled={!!pending} aria-busy={!!pending} className="min-w-0 space-y-4 text-sm [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center gap-2">
      {memory && <Badge tone={enabled ? "success" : "warn"}>{enabled ? "Memória ativa" : memory.globalEnabled ? "Pausada neste grupo" : "Pausada globalmente"}</Badge>}
      <span className="grow text-xs text-zinc-500 dark:text-zinc-400">{scope}</span>
      <Button size="sm" variant="secondary" onClick={() => run("list", { offset: 0 })}><RefreshCw size={14} />Atualizar</Button>
      <Button size="sm" variant="secondary" disabled={!memory} onClick={() => run("export")}><Download size={14} />Exportar histórico</Button>
      <Button size="sm" disabled={!enabled || !memory?.settings.learningEnabled} onClick={() => run("reflect")}><Sparkles size={14} />Refletir agora</Button>
    </div>
    {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
    {(pending || notice) && <p role="status" className="text-sm">{pending ? (pending === "reflect" ? "Analisando experiências…" : "Processando…") : notice}</p>}
    {memory && <>
      <Card className="grid grid-cols-2 gap-4 p-4 sm:grid-cols-4">
        {[
          ["Tokens de entrada", metrics?.inputTokens], ["Tokens de saída", metrics?.outputTokens],
          ["Chamadas ao modelo", metrics?.calls], ["Chamadas com estimativa", metrics?.estimatedCalls],
        ].map(([label, value]) => <div key={label}>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">{label}</p>
          <p className="mt-1 text-xl font-semibold tabular-nums">{(value ?? 0).toLocaleString("pt-BR")}</p>
        </div>)}
      </Card>
      <nav aria-label="Memória" className="flex flex-wrap gap-1">
        {tabs.map(name => <Button key={name} size="sm" variant={tab === name ? "primary" : "ghost"} aria-pressed={tab === name} onClick={() => setTab(name)}>{name}</Button>)}
      </nav>
      {tab === "Decisões" && <>
        {!memory.decisions.length && <Card className="p-8 text-center text-zinc-500">Nenhuma decisão nesta página. As justificativas aparecem depois que a persona envia uma resposta com intenção registrada.</Card>}
        {memory.decisions.map(item => <Entry key={item.id} item={item} run={run} />)}
        {(offset > 0 || memory.nextOffset !== null) && <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="secondary" disabled={!offset} onClick={() => run("list", { offset: Math.max(0, offset - limit) })}>Mais recentes</Button>
          Página {offset / limit + 1}
          <Button variant="secondary" disabled={memory.nextOffset === null} onClick={() => run("list", { offset: memory.nextOffset })}>Mais antigas</Button>
        </div>}
      </>}
      {tab === "Evolução" && <Evolution memory={memory} run={run} now={now} />}
      {tab === "Configurações" && <Controls memory={memory} run={run} scope={scope} />}
      {tab === "Auditoria" && <Audit memory={memory} />}
    </>}
  </fieldset>;
}

export default function PersonaPage() {
  const { active, loading } = useDashboardScope();
  const [refresh, setRefresh] = useState(0);
  return <AppShell title="Memória da persona" subtitle="Decisões e aprendizados privados do grupo" onRefresh={() => setRefresh(v => v + 1)}>
    {active ? <Panel key={active.jid + "/" + refresh} scope={active.jid} /> :
      <Card className="p-6 text-sm">{loading ? "Carregando grupos…" : "Selecione um grupo para consultar a memória."}</Card>}
  </AppShell>;
}
