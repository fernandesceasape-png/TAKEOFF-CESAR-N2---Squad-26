"use client";

import { PanelHeader } from "@/components/ui/PanelHeader";
import { useCallback, useEffect, useState } from "react";
import { decisionResources, describePlan, formatTon, groupRecommendationWarnings, isRecommendationView, optionId, recommendationText } from "@/lib/recommendations";
import type {
  RecommendationAction,
  RecommendationDecision as Decision,
  RecommendationGroup as Group,
  RecommendationInputs as Inputs,
  RecommendationOutcome,
  RecommendationView as View,
} from "@/types/recommendations";

const base = (process.env.NEXT_PUBLIC_SIMULATION_API_URL || "http://localhost:3001").replace(/\/$/, "") + "/recommendations";
const labels: Record<RecommendationAction,string> = {accept:"Aceitar", ignore:"Ignorar", reject:"Rejeitar", change:"Alterar", another:"Pedir outra sugestão"};
const outcomes: Record<RecommendationOutcome,string> = {completed:"Aplicada com sucesso", not_applied:"Não aplicada", unsuccessful:"Aplicada sem sucesso"};
const inputLabels: Record<string,string> = {weight:"Peso", material:"Material", unit:"Unidade", location:"Local", delivery:"Entrega", origin:"Origem da visita", risk:"Risco na origem", forecast:"Previsão de risco"};
const riskLabels: Record<string,string> = {low:"baixo", medium:"médio", high:"alto"};
// P10: no plano dividido o botão decide o plano inteiro, não cada contêiner.
const planLabels: Partial<Record<RecommendationAction,string>> = {accept:"Aceitar plano inteiro", change:"Alterar para este plano"};

const button = "rounded border px-3 py-1 text-sm hover:bg-slate-100 disabled:opacity-50";

function formatInput(key:string, value:unknown) {
  if (typeof value === "boolean") return value ? "sim" : "não";
  if (key === "weight" && typeof value === "number") return formatTon(value);
  if (key === "risk") return riskLabels[String(value)] ?? "Não informado";
  return recommendationText(String(value));
}
function subjectLabel(subject:string) {
  if (subject.startsWith("delivery:")) return "Entrega " + subject.slice(9);
  if (subject.startsWith("visit:")) return "Visita " + subject.slice(6);
  return "Registro da operação";
}
function InputsList({inputs}:{inputs?:Inputs}) {
  const entries = Object.entries(inputs ?? {}).filter(([key]) => Object.hasOwn(inputLabels, key));
  if (!entries.length) return <p className="text-xs text-slate-500">Entradas indisponíveis.</p>;
  return <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
    {entries.map(([k,v]) => <div key={k}><dt className="inline text-slate-500">{inputLabels[k]}: </dt><dd className="inline font-medium">{formatInput(k,v)}</dd></div>)}
  </dl>;
}

export function RecommendationPanel() {
  const [view,setView] = useState<View|null>(null);
  const [busy,setBusy] = useState(true);
  const [notice,setNotice] = useState("");
  const refresh = useCallback(async () => {
    const response = await fetch(base,{cache:"no-store",signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error();
    const payload: unknown = await response.json();
    if (!isRecommendationView(payload)) throw new Error("INVALID_RESPONSE");
    setView(payload);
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

  // Grupos sem alternativa são restrições, não oportunidades: ficam separados e agrupados pelo motivo.
  const actionable = view?.groups.filter(g => g.options.length > 0) ?? [];
  const constrained = view?.groups.filter(g => g.options.length === 0) ?? [];
  const byReason = new Map<string,Group[]>();
  if (!view?.blocked) for (const g of constrained) {
    const key = g.reason ?? "Sem alternativa viável.";
    byReason.set(key,[...(byReason.get(key) ?? []),g]);
  }
  const currentHistory = view?.history.filter(r => r.sessionId === view.sessionId) ?? [];
  const pastBySession = new Map<string,Decision[]>();
  for (const r of view?.history ?? []) if (r.sessionId !== view?.sessionId) pastBySession.set(r.sessionId,[...(pastBySession.get(r.sessionId) ?? []),r]);
  const pastCount = (view?.history.length ?? 0) - currentHistory.length;
  const warningGroups = groupRecommendationWarnings(view?.warnings ?? []);

  function historyRow(r:Decision, current:boolean) {
    const canRecord = current && !r.outcome && ["accept","change"].includes(r.action);
    // P10: o plano grava todos os contêineres em resources; o selected dele é o id (plan:...).
    const resources = decisionResources(r);
    return <li key={r.id} className="border-t py-2 text-sm">
      <p>{new Date(r.at).toLocaleString("pt-BR")} · {subjectLabel(r.subject)} · {labels[r.action]} → <strong>{recommendationText(resources.join(" + "))}</strong>
        {resources.length > 1 && <span className="text-xs text-slate-600"> (plano dividido)</span>}</p>
      {r.inputs && <InputsList inputs={r.inputs} />}
      {r.alternatives && r.alternatives.length > 0 &&
        <p className="text-xs text-slate-600">Alternativas oferecidas: {r.alternatives.map(a => recommendationText(a.resource)).join(", ")}</p>}
      {(r.strategy || r.confidence) && <details className="mt-1 text-xs text-slate-600">
        <summary>Detalhes técnicos</summary>
        <p>
          {r.strategy ? (/^h3-regras-v\d+$/.test(r.strategy) ? "Regra determinística" : "Estratégia registrada") : ""}
          {r.strategy && r.confidence ? " · " : ""}
          {r.confidence ? `Confiança: ${r.confidence}` : ""}
        </p>
      </details>}
      {r.outcome ? <p>Resultado: {outcomes[r.outcome]}</p> :
        canRecord ? <div className="flex flex-wrap items-center gap-2"><span>Registrar resultado observado:</span>
          {(Object.keys(outcomes) as (keyof typeof outcomes)[]).map(k =>
            <button disabled={busy} className={button} key={k} onClick={() => void run("/decisions/"+encodeURIComponent(r.id)+"/outcome",{outcome:k})}>{outcomes[k]}</button>)}</div> :
        ["accept","change"].includes(r.action) && <p className="text-xs text-slate-600">Resultado não registrado. Decisão de outra sessão: não é possível registrar aqui.</p>}
    </li>;
  }

  return <section className="my-5 rounded-xl border bg-surface p-4 text-slate-900" aria-label="Recomendações operacionais">
    <PanelHeader title="Recomendações operacionais" icon="route" className="-mx-4 -mt-4 mb-4" />
    <p className="text-sm">Confira as alternativas antes de decidir.</p>
    <p className="my-2 rounded border border-slate-300 bg-slate-50 p-2 text-sm font-medium">
      Aceitar apenas reserva a sugestão nesta sessão; a doca não é alterada automaticamente.
    </p>
    <button className={button} disabled={busy} onClick={() => void run()}>Atualizar sugestões</button>
    <p role="status">{notice}</p>
    {view && <>
      {view.blocked && <p role="alert">{view.blocked}</p>}
      <details className="mt-2" open={warningGroups.incomplete.length > 0 || warningGroups.loading.length > 0}>
        <summary>Conferência antes da saída ({view.warnings.length})</summary>
        {!view.warnings.length && <p className="text-sm">Nenhum aviso de saída neste momento.</p>}
        {warningGroups.incomplete.length > 0 && <div role="alert" className="mt-2 rounded border border-red-300 bg-red-50 p-2">
          <p className="text-sm font-medium">Carga possivelmente incompleta</p>
          <ul className="list-disc pl-5 text-sm">
            {warningGroups.incomplete.map((w,i) => <li key={i}>{w}</li>)}
          </ul>
        </div>}
        {warningGroups.loading.length > 0 && <div role="status" className="mt-2 rounded border border-sky-300 bg-sky-50 p-2">
          <p className="text-sm font-medium">Carregamento em andamento</p>
          <ul className="list-disc pl-5 text-sm">
            {warningGroups.loading.map((w,i) => <li key={i}>{w}</li>)}
          </ul>
        </div>}
        {warningGroups.unavailable.length > 0 && <div role="status" className="mt-2 rounded border border-amber-300 bg-amber-50 p-2">
          <p className="text-sm font-medium">Conferência indisponível</p>
          <ul className="list-disc pl-5 text-sm">
            {warningGroups.unavailable.map((w,i) => <li key={i}>{w}</li>)}
          </ul>
        </div>}
        {warningGroups.allocation.length > 0 && <div role="status" className="mt-2 rounded border border-slate-300 bg-slate-50 p-2">
          <p className="text-sm font-medium">Alocação sem confirmação de carregamento</p>
          <ul className="list-disc pl-5 text-sm">
            {warningGroups.allocation.map((w,i) => <li key={i}>{w}</li>)}
          </ul>
        </div>}
        {warningGroups.other.length > 0 && <div role="status" className="mt-2 rounded border border-slate-300 bg-slate-50 p-2">
          <p className="text-sm font-medium">Outros avisos</p>
          <ul className="list-disc pl-5 text-sm">
            {warningGroups.other.map((w,i) => <li key={i}>{w}</li>)}
          </ul>
        </div>}
      </details>

      {view.blocked ? <p className="mt-2 text-sm">{view.groups.length} oportunidade(s) aguardam o fim do bloqueio acima.</p> : <>
        <h3 className="mt-3 font-semibold">Com alternativa para decidir ({actionable.length})</h3>
        {!actionable.length && <p className="text-sm">Nenhuma oportunidade com alternativa neste momento.</p>}
        <ul>
          {actionable.map(g => <li key={g.id} className="mt-2 rounded-lg border border-slate-300 p-3">
            <p className="font-semibold">{recommendationText(g.label)}</p>
            <p className="text-xs text-slate-600">{g.options.length} alternativa(s)</p>
            <InputsList inputs={g.inputs} />
            {g.options.map((o,i) => {
              const plan = describePlan(o);
              return <div key={optionId(o)} className="my-2">
                <p><span className="text-xs uppercase text-slate-500">{i === 0 ? "Sugestão principal" : "Alternativa"}</span> · {plan
                  ? <strong>{plan}</strong>
                  : <><strong>{recommendationText(o.resource)}</strong> · {recommendationText(o.reason)}</>}</p>
                {plan && <p className="text-xs text-slate-600">Nenhum contêiner comporta a carga sozinho. A decisão vale para o plano inteiro e reserva todos os contêineres acima.</p>}
                <div className="flex flex-wrap gap-2">
                  {(i === 0 ? ["accept","ignore","reject","another"] as const : ["change"] as const).map(a =>
                    <button key={a} disabled={busy} className={button} onClick={() => decide(g,a,optionId(o))}>{(plan && planLabels[a]) || labels[a]}</button>)}
                </div></div>;
            })}
          </li>)}
        </ul>

        {constrained.length > 0 && <div className="mt-4 border-t pt-2 text-sm text-slate-700">
          <h3 className="font-semibold">Sem alternativa viável ({constrained.length})</h3>
          <p className="text-xs">Restrição atual, não há ação possível. O motivo vale para cada item abaixo.</p>
          <div className="mt-1 max-h-48 overflow-y-auto">
            {Array.from(byReason.entries()).map(([reason,groups]) => <div key={reason} className="mt-2">
              <p className="text-xs font-medium">{recommendationText(reason)} ({groups.length})</p>
              <p className="text-xs text-slate-500">{groups.map(g => recommendationText(g.label)).join(" · ")}</p>
            </div>)}
          </div>
        </div>}
      </>}

      <h3 className="mt-4 font-semibold">Histórico desta sessão ({currentHistory.length})</h3>
      <p className="text-xs text-slate-600">Só as decisões desta sessão aceitam resultado.</p>
      {!currentHistory.length && <p className="text-sm">Nenhuma decisão registrada nesta sessão.</p>}
      <ul>{currentHistory.map(r => historyRow(r,true))}</ul>

      {pastCount > 0 && <details className="mt-3"><summary>Sessões anteriores ({pastCount}) · somente consulta</summary>
        <p className="text-xs text-slate-600">Ao reiniciar, o histórico é preservado, mas cada sessão tem as próprias reservas. Estas decisões não valem para a sessão atual.</p>
        {Array.from(pastBySession.entries()).map(([sid,rows], index) => <div key={sid} className="mt-2">
          <p className="text-xs font-semibold text-slate-600">Sessão anterior {index + 1} — {new Date(rows[0].at).toLocaleDateString("pt-BR")} ({rows.length})</p>
          <ul>{rows.map(r => historyRow(r,false))}</ul>
        </div>)}
      </details>}
    </>}
  </section>;
}