import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardHeader } from "@/components/ui/card";
import type { Action, Memory } from "./memory";

const input = "mt-1 block w-full rounded-md border border-zinc-300 bg-transparent px-3 py-2 text-sm dark:border-zinc-700";
const levels = ["Trivial", "Cotidiana", "Relevante", "Marcante", "Fundamental"];
const switches = [
  ["enabled", "Memória das decisões", "Guarda a justificativa das respostas da persona."],
  ["learningEnabled", "Aprendizado", "Permite aprender com as próprias interações."],
  ["reflectionEnabled", "Reflexão automática", "Reavalia experiências quando há novas evidências."],
] as const;

export function Controls({ scope, memory, run }: { scope: string; memory: Memory; run: Action }) {
  const [member, setMember] = useState("");
  const s = memory.settings;
  const members = new Set([...memory.decisions, ...memory.state.lessons, ...memory.state.intentions]
    .map(item => item.memberJid).filter(Boolean));
  function reset(memberJid?: string) {
    const target = memberJid || scope;
    const label = memberJid ? "deste membro neste grupo" : "de todo o grupo";
    const confirm = window.prompt("A memória " + label + " será apagada definitivamente. Digite " + target + " para confirmar.");
    if (confirm !== target) return;
    void run(memberJid ? "resetMember" : "resetGroup", { confirm, memberJid });
  }

  return <>
    <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
      <CardHeader title="Todos os grupos" description="A chave global prevalece sobre os controles de cada grupo." />
      <Button variant="secondary" onClick={() => {
        const action = memory.globalEnabled ? "Desativar" : "Ativar";
        if (window.confirm(action + " a memória da persona em todos os grupos, respeitando as configurações individuais?")) {
          void run("global", { enabled: !memory.globalEnabled });
        }
      }}>{memory.globalEnabled ? "Desativar" : "Ativar"} globalmente</Button>
    </Card>

    <form key={JSON.stringify(s)} onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const number = (key: string) => Number(form.get(key));
      void run("settings", { settings: {
        enabled: form.has("enabled"), learningEnabled: form.has("learningEnabled"), reflectionEnabled: form.has("reflectionEnabled"),
        maxChars: number("maxChars"), contextTokens: number("contextTokens"), memoryTokens: number("memoryTokens"),
        dailyLimit: number("dailyLimit"), reflectionIntervalMs: number("minutes") * 60_000,
        retentionDays: levels.map((_, i) => number("level" + i)),
      } });
    }}>
      <Card className="space-y-5 p-4">
        <CardHeader title="Neste grupo" description={scope} />
        <div className="grid gap-4 lg:grid-cols-3">
          {switches.map(([key, title, detail]) => <label key={key} className="flex cursor-pointer items-start gap-2">
            <input className="mt-1 accent-zinc-700 dark:accent-zinc-200" type="checkbox" name={key} defaultChecked={s[key]} />
            <span className="font-medium">{title}<span className="mt-1 block text-xs font-normal text-zinc-500 dark:text-zinc-400">{detail}</span></span>
          </label>)}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <label>Caracteres por decisão<input required className={input} name="maxChars" type="number" min={100} max={4000} defaultValue={s.maxChars} /></label>
          <label>Contexto total em tokens<input required className={input} name="contextTokens" type="number" min={4096} max={32000} defaultValue={s.contextTokens} /></label>
          <label>Tokens de memória<input required className={input} name="memoryTokens" type="number" min={256} max={16000} defaultValue={s.memoryTokens} /></label>
          <label>Intervalo entre reflexões em minutos<input required className={input} name="minutes" type="number" min={1} max={1440} defaultValue={s.reflectionIntervalMs / 60_000} /></label>
          <label>Reflexões por dia<input required className={input} name="dailyLimit" type="number" min={1} max={100} defaultValue={s.dailyLimit} /></label>
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400">Reserve pelo menos 2.048 tokens do contexto para o restante da conversa.</p>
        <CardHeader title="Retenção em dias" description="Use zero no nível fundamental para preservar essas decisões por tempo indeterminado. Reduzir prazos pode excluir registros antigos." />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {levels.map((label, i) => <label key={label}>{label}
            <input required className={input} name={"level" + i} type="number" min={i === 4 ? 0 : 1} max={3650} defaultValue={s.retentionDays[i]} />
          </label>)}
        </div>
        <Button type="submit">Salvar configurações do grupo</Button>
      </Card>
    </form>

    <Card className="space-y-4 border-red-200 p-4 dark:border-red-900">
      <CardHeader title="Apagar memórias" description="A exclusão é permanente. Exporte o histórico se quiser manter uma cópia." />
      <div className="flex flex-wrap items-end gap-3">
        <label className="grow">Identificador do membro
          <input className={input} list="member-jids" placeholder="JID completo do membro" value={member} onChange={e => setMember(e.target.value)} />
          <datalist id="member-jids">{[...members].map(jid => <option key={jid} value={jid} />)}</datalist>
        </label>
        <Button variant="danger" disabled={!member.trim()} onClick={() => reset(member.trim())}>Apagar deste membro</Button>
        <Button variant="danger" onClick={() => reset()}>Apagar de todo o grupo</Button>
      </div>
    </Card>
  </>;
}
