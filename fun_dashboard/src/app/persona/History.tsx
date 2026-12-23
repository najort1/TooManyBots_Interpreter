import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import { confidence, date, type Action, type Experience, type Memory } from "./memory";

const hint = "text-xs text-zinc-500 dark:text-zinc-400";
const labels: Record<string, string> = {
  direct: "Resposta direta", autonomous: "Autônoma", followup: "Retomada", follow_up: "Retomada",
  settings: "Configurações do grupo", global: "Chave global", delete: "Exclusão de decisão",
  correct: "Correção", invalidate: "Invalidação", restore: "Restauração",
  resetGroup: "Limpeza do grupo", resetMember: "Limpeza de membro", reflect: "Reflexão",
  preference: "Preferência", opinion: "Opinião", lesson: "Aprendizado", hypothesis: "Hipótese",
  behavior: "Comportamento", fact: "Fato", interpretation: "Interpretação",
};

export function Entry({ item, run }: { item: Experience; run: Action }) {
  const d = item.decision;
  return <Card className="p-4">
    <details>
      <summary className="cursor-pointer">
        <span className="ml-1 mr-2 font-medium">{labels[item.kind] || item.kind}</span>
        <span className={hint}>{date(item.now)} · {item.memberJid || "Grupo"}</span>
        <div className="mt-2 line-clamp-2 whitespace-pre-wrap">{item.text}</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <Badge tone={d.importance >= 4 ? "warn" : "neutral"}>Importância {d.importance}/5</Badge>
          <Badge>{item.outcomes.length} resultados</Badge>
          <Badge>{item.reviews.length} revisões</Badge>
        </div>
      </summary>
      <dl className="mt-4 grid gap-2 border-t border-zinc-200 pt-4 sm:grid-cols-[9rem_1fr] dark:border-zinc-800">
        {[
          ["Mensagem completa", item.text], ["Contexto", d.context], ["Interpretação", d.interpretation],
          ["Intenção", d.intention], ["Emoção", d.emotion], ["Expectativa", d.expectation],
          ["Confiança", confidence(d.confidence)], ["Intenção futura", d.pending], ["Prazo", d.dueAt && date(d.dueAt)],
          ["Decisão", item.id], ["Mensagens", item.messageIds.join(", ")],
        ].map(([label, value]) => value ? <div className="contents" key={label}>
          <dt className="font-medium">{label}</dt><dd className="whitespace-pre-wrap">{value}</dd>
        </div> : null)}
      </dl>
      {[...item.outcomes.map(n => ({ ...n, label: "Resultado" })), ...item.reviews.map(n => ({ ...n, label: "Reavaliação" }))]
        .sort((a, b) => a.now - b.now).map((n, i) => <div className="mt-3 border-l-2 border-zinc-300 pl-3 dark:border-zinc-700" key={i}>
          <p className={hint}>{n.label} · {date(n.now)} {n.memberJid} {confidence(n.confidence)}</p>
          <p className="mt-1">{n.text}</p>
        </div>)}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="secondary" size="sm" onClick={() => {
          const text = window.prompt("Adicione a interpretação corrigida. A versão original será preservada.")?.trim();
          if (text) void run("correct", { id: item.id, text });
        }}>Corrigir interpretação</Button>
        <Button variant="danger" size="sm" onClick={() => {
          if (window.confirm("Excluir esta experiência da memória do grupo?")) void run("delete", { id: item.id });
        }}>Excluir experiência</Button>
      </div>
    </details>
  </Card>;
}

export function Evolution({ memory, run, now }: { memory: Memory; run: Action; now: number }) {
  const { profiles, intentions, lessons } = memory.state;
  return <>
    <Card className="space-y-3 p-4">
      <CardHeader title="Autobiografia e versões da personalidade" description="A identidade central permanece a mesma. Estas versões descrevem a evolução no grupo." />
      {!profiles.length && <p className={hint}>Nenhuma versão consolidada.</p>}
      {profiles.slice().reverse().map((p, i) => <div key={p.id} className="space-y-2 border-t border-zinc-200 pt-3 dark:border-zinc-800">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={i === 0 ? "success" : "neutral"}>{i === 0 ? "Atual" : "Versão anterior"}</Badge>
          <span className={hint}>{date(p.now)}</span>
          {i > 0 && <Button variant="secondary" size="sm" onClick={() => {
            if (window.confirm("Restaurar a personalidade de " + date(p.now) + "?")) void run("restore", { id: p.id });
          }}>Restaurar</Button>}
        </div>
        <p className="whitespace-pre-wrap">{p.text}</p>
      </div>)}
    </Card>
    <Card className="space-y-3 p-4">
      <CardHeader title="Aprendizados e preferências" description="As preferências individuais aparecem com o identificador do membro." />
      {!lessons.length && <p className={hint}>Sem aprendizados consolidados.</p>}
      {lessons.slice().reverse().map(item => <div className="space-y-1 border-t border-zinc-200 pt-3 dark:border-zinc-800" key={item.id}>
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{labels[item.kind] || item.kind || "Aprendizado"}</Badge>
          <span className={hint}>{item.memberJid || "Grupo"} · {date(item.now)} {confidence(item.confidence)}</span>
          {item.invalidated ? <Badge tone="warn">Invalidado</Badge> :
            <Button variant="secondary" size="sm" onClick={() => {
              if (window.confirm("Impedir o uso deste aprendizado?")) void run("invalidate", { id: item.id });
            }}>Invalidar</Button>}
        </div>
        <p>{item.text}</p>
        {!!item.sources?.length && <p className={hint}>Decisões relacionadas · {item.sources.join(", ")}</p>}
      </div>)}
    </Card>
    <Card className="space-y-3 p-4">
      <CardHeader title="Intenções futuras" />
      {!intentions.length && <p className={hint}>Sem intenções registradas.</p>}
      {intentions.map(item => <div key={item.id}>
        <Badge>{item.done ? "Concluída" : item.expiresAt <= now ? "Vencida" : "Pendente"}</Badge>
        <span className={"ml-2 " + hint}>{item.memberJid || "Grupo"} · {date(item.dueAt)}</span>
        <p className="mt-1">{item.text}</p>
      </div>)}
    </Card>
  </>;
}

export function Audit({ memory }: { memory: Memory }) {
  return <Card className="space-y-3 p-4">
    <CardHeader title="Ações administrativas recentes" />
    {!memory.audit.length && <p className={hint}>Nenhuma ação registrada.</p>}
    {memory.audit.slice().sort((a, b) => b.now - a.now).map((entry, i) => <p key={i}>
      <span className={hint}>{date(entry.now)} · </span>{labels[entry.op] || entry.op} <span className={hint}>{entry.id}</span>
    </p>)}
  </Card>;
}
