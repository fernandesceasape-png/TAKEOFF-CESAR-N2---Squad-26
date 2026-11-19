"use client";

import { useCallback, useEffect, useState } from "react";

const base = (process.env.NEXT_PUBLIC_SIMULATION_API_URL || "http://localhost:3001").replace(/\/$/, "") + "/recommendations";
const labels = {accept:"Aceitar", ignore:"Ignorar", reject:"Rejeitar", change:"Alterar", another:"Pedir outra sugestão"};
const outcomes = {completed:"Aplicada com sucesso", not_applied:"Não aplicada", unsuccessful:"Aplicada sem sucesso"};
type Group = {id:string; label:string; reason:string|null; version:string; options:{resource:string; reason:string}[]};
type Decision = {id:string; subject:string; selected:string; action:keyof typeof labels; outcome:keyof typeof outcomes|null; at:string};
type View = {sessionId:string; blocked:string|null; confidence:string; groups:Group[]; warnings:string[]; history:Decision[]};
const button = "rounded border px-3 py-1 text-sm hover:bg-slate-100 disabled:opacity-50";

export function RecommendationPanel() {
  const [view,setView] = useState<View|null>(null);
  const [busy,setBusy] = useState(true);
  const [notice,setNotice] = useState("");
  const refresh = useCallback(async () => {
    const response = await fetch(base,{cache:"no-store",signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error();
    setView(await response.json());
  },[]);
  async function run(path?:string, body?:object) {
    setBusy(true);
    setNotice("");
    try {
      if (path) {
        const response = await fetch(base+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
        if (!response.ok) {
          setNotice(response.status === 409 ? "O estado mudou. Revise as sugestões atualizadas." : "A decisão não foi confirmada. Confira o histórico.");
        } else setNotice("Registro salvo no histórico.");
      }
      await refresh();
    } catch {
      setView(null);
      setNotice("Consulta indisponível. Atualize para conferir o estado e o histórico.");
    } finally { setBusy(false); }
  }
  useEffect(() => {
    let active = true;
    void refresh().catch(() => { if (active) setNotice("Não foi possível carregar as recomendações."); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  },[refresh]);
  function decide(g:Group,action:keyof typeof labels,selected:string) {
    void run("/decisions",{sessionId:view?.sessionId,subject:g.id,version:g.version,action,selected});
  }
  return <section className="my-5 rounded-xl border bg-white p-4 text-slate-900" aria-label="Recomendações operacionais">
    <h2 className="text-lg font-semibold">Recomendações operacionais</h2>
    <p className="text-sm">Confira as alternativas antes de decidir. O aceite reserva o recurso nesta simulação.</p>
    <button className={button} disabled={busy} onClick={() => void run()}>Atualizar sugestões</button>
    <p role="status">{notice}</p>
    {view && <>
      <p className="my-2 text-sm">Confiança: {view.confidence}</p>
      {view.blocked && <p role="alert">{view.blocked}</p>}
      <details><summary>Conferência antes da saída ({view.warnings.length})</summary>
        {view.warnings.map(w => <p key={w}>{w}</p>)}</details>
      {!view.groups.length && <p>Nenhuma oportunidade pendente neste momento.</p>}
      {view.groups.map(g => <details className="mt-2 border-t py-2" key={g.id}>
        <summary>{g.label} · {g.options.length} alternativas</summary>
        {g.reason && <p>{g.reason}</p>}
        {g.options.map((o,i) => <div key={o.resource} className="my-2">
          <strong>{o.resource}</strong> · {o.reason}
          <div className="flex flex-wrap gap-2">
            {(i === 0 ? ["accept","ignore","reject","another"] as const : ["change"] as const).map(a =>
              <button key={a} disabled={busy} className={button} onClick={() => decide(g,a,o.resource)}>{labels[a]}</button>)}
          </div></div>)}
      </details>)}
      <details className="mt-2"><summary>Histórico de decisões ({view.history.length})</summary>
        {view.history.map(r => <div key={r.id} className="my-2 border-t py-2">
          <p>{new Date(r.at).toLocaleString("pt-BR")} · {r.subject} · {r.selected} · {labels[r.action]}</p>
          {r.outcome ? <p>Resultado: {outcomes[r.outcome]}</p> : ["accept","change"].includes(r.action) &&
            <div className="flex flex-wrap gap-2"><span>Registrar resultado observado:</span>{(Object.keys(outcomes) as (keyof typeof outcomes)[]).map(k =>
              <button disabled={busy} className={button} key={k} onClick={() => void run("/decisions/"+encodeURIComponent(r.id)+"/outcome",{outcome:k})}>{outcomes[k]}</button>)}</div>}
        </div>)}</details>
    </>}
  </section>;
}
