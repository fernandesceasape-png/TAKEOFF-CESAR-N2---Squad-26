"use client";

import { Fragment, useEffect, useState } from "react";
import { clsx } from "clsx";
import { useDataIssues } from "@/hooks/useDataIssues";
import { DataIssueWorkflow } from "./DataIssueWorkflow";
import { STATUS_LABELS } from "@/lib/issueWorkflow";
import {
  EMPTY_DATA_ISSUE_FILTERS, ORIGIN_LABELS, SEVERITY_LABELS,
  entityLabel, formatRecifeDateTime, hasActiveFilters, tableLabel, typeLabel,
} from "@/lib/dataIssues";
import type { DataIssue, DataIssueFilters, IssueSeverity } from "@/types/dataIssues";

const SEVERITY_STYLES: Record<IssueSeverity, { card: string; badge: string; dot: string }> = {
  high:   { card: "border-red-200 bg-red-50 text-red-800",       badge: "bg-red-100 text-red-700",     dot: "bg-red-500" },
  medium: { card: "border-amber-200 bg-amber-50 text-amber-800", badge: "bg-amber-100 text-amber-800", dot: "bg-amber-500" },
  low:    { card: "border-slate-200 bg-slate-50 text-slate-700", badge: "bg-slate-100 text-slate-600", dot: "bg-slate-400" },
};
const SEVERITIES: IssueSeverity[] = ["high", "medium", "low"];
const RECORD_ID_DEBOUNCE_MS = 400;

// Persona Rafael: consulta, análise e resolução com histórico preservado.
export function DataIssuesPanel() {
  const [filters, setFilters] = useState<DataIssueFilters>(EMPTY_DATA_ISSUE_FILTERS);
  const [recordIdDraft, setRecordIdDraft] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { data, loading, error, refetch } = useDataIssues(filters);

  // Digitar o identificador não dispara uma consulta por tecla.
  useEffect(() => {
    const timer = setTimeout(() => setFilters(previous =>
      previous.recordId === recordIdDraft ? previous : { ...previous, recordId: recordIdDraft }), RECORD_ID_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [recordIdDraft]);

  const setFilter = (key: keyof DataIssueFilters, value: string) => setFilters(previous => ({ ...previous, [key]: value }));
  const clearFilters = () => { setFilters(EMPTY_DATA_ISSUE_FILTERS); setRecordIdDraft(""); };
  const filtered = hasActiveFilters(filters);

  return (
    <section aria-labelledby="data-issues-title" className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="data-issues-title" className="text-base font-bold text-slate-900">Inconsistências de dados</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Análise SAP/AMS · registro rastreável de problemas nos dados e na integração · horários de Recife
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-slate-500">
          {data && !error && <span className="tabular-nums">Mostrando {data.count} de {data.matched}{filtered ? ` (total ${data.total})` : ""}</span>}
          <button type="button" onClick={refetch} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
            Atualizar
          </button>
        </div>
      </header>
      {notice && <p role="status" className="mt-3 text-xs text-green-800">{notice}</p>}
      {data && data.registry.status !== "persistent" && <p role="alert" className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-900">
        {data.registry.status === "degraded" ? "O histórico não está totalmente disponível ou houve falha ao gravar. As fichas exibidas podem estar incompletas; não representam ausência de problemas." : "Registro somente em memória: as detecções não estão sendo gravadas e as ações estão desabilitadas."}
      </p>}

      {/* Resumo por gravidade: clicar filtra por aquela gravidade */}
      <div className="mt-4 grid grid-cols-3 gap-2">
        {SEVERITIES.map(level => {
          const active = filters.severity === level;
          return (
            <button key={level} type="button" aria-pressed={active}
              onClick={() => setFilter("severity", active ? "" : level)}
              className={clsx("rounded-xl border p-3 text-left transition", SEVERITY_STYLES[level].card,
                active ? "ring-2 ring-offset-1 ring-slate-400" : "hover:brightness-95")}>
              <span className="block text-xs font-semibold">{SEVERITY_LABELS[level]}</span>
              <span className="block text-2xl font-bold tabular-nums">{data && !error ? data.summary[level] : "–"}</span>
            </button>
          );
        })}
      </div>

      {/* Filtros (H4 cenário 2: período, tipo, gravidade, entidade) */}
      <div className="mt-4 flex flex-wrap items-end gap-3">
        <SelectFilter label="Status" value={filters.status ?? ""} onChange={value => setFilter("status", value)}
          options={Object.entries(STATUS_LABELS)} />
        <FilterField label="De">
          <input type="date" aria-label="Período: data inicial" value={filters.fromDay}
            onChange={event => setFilter("fromDay", event.target.value)} className={inputClass} />
        </FilterField>
        <FilterField label="Até">
          <input type="date" aria-label="Período: data final" value={filters.toDay}
            onChange={event => setFilter("toDay", event.target.value)} className={inputClass} />
        </FilterField>
        <SelectFilter label="Tipo" value={filters.type} onChange={value => setFilter("type", value)}
          options={(data?.options.types ?? []).map(type => [type, typeLabel(type)])} />
        <SelectFilter label="Gravidade" value={filters.severity} onChange={value => setFilter("severity", value)}
          options={SEVERITIES.map(level => [level, SEVERITY_LABELS[level]])} />
        <SelectFilter label="Tabela" value={filters.table} onChange={value => setFilter("table", value)}
          options={(data?.options.tables ?? []).map(table => [table, tableLabel(table)])} />
        <FilterField label="Registro">
          <input type="search" aria-label="Filtrar por identificador do registro" placeholder="ex.: CONT_998877"
            value={recordIdDraft} onChange={event => setRecordIdDraft(event.target.value)} className={clsx(inputClass, "w-40")} />
        </FilterField>
        <SelectFilter label="Origem" value={filters.origin} onChange={value => setFilter("origin", value)}
          options={(data?.options.origins ?? []).map(origin => [origin, ORIGIN_LABELS[origin] ?? origin])} />
        {(filtered || recordIdDraft) && (
          <button type="button" onClick={clearFilters} className="px-2 py-2 text-sm text-blue-700 underline">Limpar filtros</button>
        )}
      </div>

      <div className="mt-4">
        {error && <div role="alert" className="mb-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
          <p className="font-semibold">Não foi possível consultar as inconsistências.</p>
          <p className="mt-1">{error}</p>
          {data && <p className="mt-1">Última consulta válida: {formatRecifeDateTime(data.generatedAt)}. A exibição foi preservada, mas está desatualizada. Ações ficam indisponíveis até recuperar a consulta.</p>}
          <button type="button" onClick={refetch} className="mt-2 font-semibold underline">Tentar de novo</button>
        </div>}
        {loading && !data && !error ? (
          <p className="flex items-center gap-2 text-sm text-slate-400">
            <span className="w-2 h-2 rounded-full bg-slate-300 animate-pulse" /> Consultando inconsistências…
          </p>
        ) : !data || (error && data.total === 0) ? null : data.total === 0 ? (
          <p className="rounded-xl border border-green-200 bg-green-50 p-4 text-sm text-green-800">
            {data.registry.status === "degraded" ? "Não foi possível recuperar o histórico completo de inconsistências." : "Nenhuma inconsistência registrada até agora."}
          </p>
        ) : data.matched === 0 ? (
          <p className="rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-600">
            Nenhuma inconsistência com estes filtros.{" "}
            <button type="button" onClick={clearFilters} className="text-blue-700 underline">Limpar filtros</button>
          </p>
        ) : (
          <>
            {data.count < data.matched && (
              <p className="mb-2 text-xs text-amber-700">
                Mostrando as {data.count} mais recentes de {data.matched}. Refine os filtros para ver as demais.
              </p>
            )}
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-slate-500">
                  <tr className="border-b border-slate-200">
                    <th className="py-2 pr-3 font-semibold">Gravidade</th>
                    <th className="py-2 pr-3 font-semibold">Tipo</th>
                    <th className="py-2 pr-3 font-semibold">Status</th>
                    <th className="py-2 pr-3 font-semibold">Entidade</th>
                    <th className="py-2 pr-3 font-semibold">Origem</th>
                    <th className="py-2 pr-3 font-semibold">Última detecção</th>
                    <th className="py-2 pr-3 font-semibold text-right">Ocorrências</th>
                    <th className="py-2"><span className="sr-only">Detalhes</span></th>
                  </tr>
                </thead>
                <tbody>
                  {data.value.map(issue => (
                    <IssueRow key={issue.issueId} issue={issue} open={expanded === issue.issueId}
                      onRefresh={refetch}
                      writable={data.registry.writable && !error} onSaved={() => { setNotice("Ação gravada. Consulte o histórico ou filtre por status para acompanhar a ficha."); refetch(); }}
                      onToggle={() => setExpanded(current => current === issue.issueId ? null : issue.issueId)} />
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function IssueRow({ issue, open, onToggle, writable, onSaved, onRefresh }: { issue: DataIssue; open: boolean; onToggle: () => void; writable: boolean; onSaved: () => void; onRefresh: () => void }) {
  const style = SEVERITY_STYLES[issue.severity];
  const detailsId = `issue-details-${issue.issueId}`;
  return (
    <Fragment>
      <tr className="border-b border-slate-100 align-top">
        <td className="py-2 pr-3">
          <span className={clsx("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-semibold", style.badge)}>
            <span className={clsx("w-1.5 h-1.5 rounded-full", style.dot)} />{SEVERITY_LABELS[issue.severity]}
          </span>
        </td>
        <td className="py-2 pr-3">
          <span className="block text-slate-900">{typeLabel(issue.type)}</span>
          <code className="text-[11px] text-slate-400">{issue.type}</code>
        </td>
        <td className="py-2 pr-3 text-slate-700">{STATUS_LABELS[issue.status]}</td>
        <td className="py-2 pr-3">
          <span className="block text-slate-900">{entityLabel(issue)}</span>
          <span className="text-xs text-slate-500">{tableLabel(issue.entity.table)}</span>
        </td>
        <td className="py-2 pr-3 text-slate-700">{ORIGIN_LABELS[issue.origin.kind] ?? issue.origin.kind}</td>
        <td className="py-2 pr-3 tabular-nums text-slate-700">{formatRecifeDateTime(issue.lastDetectedAt)}</td>
        <td className="py-2 pr-3 text-right tabular-nums text-slate-700">{issue.occurrences}</td>
        <td className="py-2">
          <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={detailsId}
            className="text-xs font-semibold text-blue-700 underline">{open ? "Ocultar" : "Detalhes"}</button>
        </td>
      </tr>
      {open && (
        <tr id={detailsId} className="border-b border-slate-100 bg-slate-50">
          <td colSpan={8} className="px-3 py-3">
            <dl className="grid gap-x-6 gap-y-2 text-xs text-slate-700 md:grid-cols-2">
              <Detail term="Motivo">{issue.reason}</Detail>
              <Detail term="Impacto">{issue.impact.description}</Detail>
              <Detail term="Primeira detecção">{formatRecifeDateTime(issue.firstDetectedAt)}</Detail>
              <Detail term="Fonte">
                {issue.origin.source}{issue.origin.eventId && <> · evento <code>{issue.origin.eventId}</code></>}
              </Detail>
              <Detail term="Identificador da ficha"><code>{issue.issueId}</code></Detail>
              {issue.details && issue.details.length > 0 && (
                <Detail term="Erros de validação">
                  <ul className="list-disc pl-4">{issue.details.map(detail => <li key={detail}>{detail}</li>)}</ul>
                </Detail>
              )}
            </dl>
            <DataIssueWorkflow issue={issue} writable={writable} onSaved={onSaved} onRefresh={onRefresh} />
          </td>
        </tr>
      )}
    </Fragment>
  );
}

const inputClass = "mt-1 block rounded-lg border border-slate-300 bg-white p-2 text-sm font-normal";

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="min-w-0 text-xs font-semibold text-slate-700">{label}{children}</label>;
}

function SelectFilter({ label, value, onChange, options }: {
  label: string; value: string; onChange: (value: string) => void; options: [string, string][];
}) {
  return (
    <FilterField label={label}>
      <select aria-label={`Filtrar inconsistências por ${label.toLowerCase()}`} value={value}
        onChange={event => onChange(event.target.value)} className={clsx(inputClass, "max-w-[14rem]")}>
        <option value="">Todas</option>
        {options.map(([optionValue, optionLabel]) => <option key={optionValue} value={optionValue}>{optionLabel}</option>)}
      </select>
    </FilterField>
  );
}

function Detail({ term, children }: { term: string; children: React.ReactNode }) {
  return <div><dt className="font-semibold text-slate-500">{term}</dt><dd className="mt-0.5">{children}</dd></div>;
}
