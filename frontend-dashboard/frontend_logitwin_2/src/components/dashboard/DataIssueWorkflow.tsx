"use client";

import { useState } from "react";
import type { DataIssue } from "@/types/dataIssues";
import { formatRecifeDateTime } from "@/lib/dataIssues";
import { prepareIssueAction, submitIssueAction, availableIssueActions, STATUS_LABELS, type IssueActionDraft } from "@/lib/issueWorkflow";

const emptyDraft: IssueActionDraft = { action: "analyze", author: "", analysis: "", resolution: "", reference: "", correction: "" };

export function DataIssueWorkflow({ issue, writable, onSaved, onRefresh }: { issue: DataIssue; writable: boolean; onSaved: () => void; onRefresh: () => void }) {
  const [draft, setDraft] = useState(emptyDraft);
  const [base, setBase] = useState({ version: issue.version, status: issue.status });
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const action = base.status === "resolved" ? "reopen" : draft.action;
  const changed = base.version !== issue.version || base.status !== issue.status;
  const stale = conflict || changed;
  const update = (key: keyof IssueActionDraft, value: string) => setDraft(previous => ({ ...previous, [key]: value }));
  async function save(event: React.FormEvent) {
    event.preventDefault();
    if (stale) return;
    const result = prepareIssueAction(draft, base, issue);
    if (result.error) { setError(result.error); return; }
    setSaving(true); setError(null);
    try {
      const response = await submitIssueAction(issue.issueId, result.body);
      if (response.error || !response.issue) {
        setError(response.error);
        if (response.conflict) { setConflict(true); onRefresh(); }
        return;
      }
      const body = response.issue;
      setBase({ version: body.version, status: body.status });
      setDraft({ ...emptyDraft, author: draft.author });
      onSaved();
    } finally { setSaving(false); }
  }

  return <div className="mt-4 border-t border-slate-200 pt-4">
    <h3 className="text-sm font-bold text-slate-900">Tratamento da inconsistência · {STATUS_LABELS[issue.status]}</h3>
    <p className="mt-1 text-xs text-slate-600">A resolução registra o tratamento e a correção informada. Ela não modifica a fonte nem libera dados reprovados na validação.</p>
    <h4 className="mt-3 text-xs font-semibold text-slate-800">Histórico de análise e resolução</h4>
    {issue.history.length === 0 ? <p className="mt-1 text-xs text-slate-500">Ainda não há ações registradas.</p> :
      <ol className="mt-2 space-y-2">{issue.history.map((entry, index) => <li key={`${entry.at}-${index}`} className="rounded-lg border border-slate-200 bg-surface p-3 text-xs">
        <p className="font-semibold">{STATUS_LABELS[entry.fromStatus]} → {STATUS_LABELS[entry.toStatus]} · {entry.author} · {formatRecifeDateTime(entry.at)}</p>
        <p className="mt-1 whitespace-pre-wrap break-words">Análise: {entry.analysis}</p>
        {entry.resolution && <p className="mt-1 whitespace-pre-wrap break-words">Resolução: {entry.resolution}</p>}
        {entry.sourceCorrection && <p className="mt-1 whitespace-pre-wrap break-words">Correção na fonte: {entry.sourceCorrection.description}<br />Referência: {entry.sourceCorrection.reference}</p>}
      </li>)}</ol>}
    {!writable && <p role="alert" className="mt-3 text-xs text-amber-800">O registro não está disponível para gravação. O histórico precisa ser recuperado antes de registrar ações.</p>}
    {stale && <div role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
      A ficha mudou durante a edição. Confira o histórico antes de continuar. Seu rascunho foi preservado.
      {conflict && !changed && <button type="button" onClick={onRefresh} className="ml-2 font-semibold underline">Atualizar ficha</button>}
      <button type="button" disabled={saving || !writable || (conflict && !changed)} className="ml-2 font-semibold underline" onClick={() => {
        setBase({ version: issue.version, status: issue.status });
        setDraft(previous => ({ ...previous, action: "analyze" })); setError(null); setConflict(false);
      }}>Conferi o histórico; revisar ação</button>
    </div>}
    <form onSubmit={save} className="mt-3">
      <fieldset disabled={saving || !writable || stale} className="grid gap-3 disabled:opacity-60 sm:grid-cols-2">
        <label className="text-xs font-semibold">Ação
          <select value={action} onChange={e => update("action", e.target.value)} className={fieldClass}>
            {availableIssueActions(base.status).map(value => <option key={value} value={value}>{({ analyze: "Registrar análise", resolve: "Registrar resolução", reopen: "Reabrir" })[value]}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold">Responsável (informado pelo analista)
          <input required maxLength={120} value={draft.author} onChange={e => update("author", e.target.value)} className={fieldClass} />
        </label>
        <label className="text-xs font-semibold sm:col-span-2">Análise ou motivo
          <textarea required maxLength={2000} rows={3} value={draft.analysis} onChange={e => update("analysis", e.target.value)} className={fieldClass} />
        </label>
        {action === "resolve" && <>
          <label className="text-xs font-semibold sm:col-span-2">Resolução
            <textarea required maxLength={2000} rows={2} value={draft.resolution} onChange={e => update("resolution", e.target.value)} className={fieldClass} />
          </label>
          <label className="text-xs font-semibold">Referência da correção na fonte (chamado, revisão ou evidência)
            <input required maxLength={300} value={draft.reference} onChange={e => update("reference", e.target.value)} className={fieldClass} />
          </label>
          <label className="text-xs font-semibold">Correção aplicada na fonte
            <textarea required maxLength={2000} rows={2} value={draft.correction} onChange={e => update("correction", e.target.value)} className={fieldClass} />
          </label>
        </>}
        <p className="text-xs text-slate-500 sm:col-span-2">Informe somente dados necessários à análise, sem senhas ou informações pessoais. A autoria é declarada neste ambiente local.</p>
        <button type="submit" className="justify-self-start rounded-lg bg-blue-700 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-800">{saving ? "Salvando…" : "Salvar ação"}</button>
      </fieldset>
      {error && <p role="alert" className="mt-2 text-xs text-red-700">{error}</p>}
    </form>
  </div>;
}
const fieldClass = "mt-1 block w-full rounded-lg border border-slate-300 bg-surface p-2 text-sm font-normal";
