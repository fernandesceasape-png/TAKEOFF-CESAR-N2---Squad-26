"use client";

import { useMemo, useState } from 'react';
import { selectOperational } from '@/lib/operational';
import { formatGateName } from '@/lib/simulation';
import type { CargoStatus, OperationalSnapshot } from '@/types/operational';

const labels: Record<CargoStatus, string> = {
  not_arrived: 'Sem chegada registrada', queued: 'Na fila', loading: 'Em carregamento', completed: 'Liberada na sessão',
};
const appearance: Record<CargoStatus, string> = {
  not_arrived: 'bg-slate-100 text-slate-700', queued: 'bg-amber-100 text-amber-900',
  loading: 'bg-blue-100 text-blue-900', completed: 'bg-emerald-100 text-emerald-900',
};
const healthLabels: Record<string, string> = {
  healthy: 'Fonte atualizada', paused: 'Simulação pausada', stale: 'Dados atrasados', error: 'Erro na fonte',
  disconnected: 'Fluxo interrompido — dados podem estar desatualizados', waiting: 'Aguardando estado operacional',
  reconnecting: 'Reconectando — dados podem estar desatualizados',
};
function formatTime(value: string | null) {
  return value ? new Date(value).toLocaleString('pt-BR', { timeZoneName: 'short' }) : 'Nenhum evento nesta sessão';
}

export function OperationalOverview({ snapshot, health, queryError, streamError, retry }: {
  snapshot: OperationalSnapshot | null; health: string; queryError: string | null; streamError: string | null; retry: () => void;
}) {
  const [filters, setFilters] = useState({ gateId: '', unitId: '', status: '' });
  const selected = useMemo(() => snapshot ? selectOperational(snapshot, filters) : null, [snapshot, filters]);
  const degraded = ['stale', 'error', 'disconnected', 'reconnecting'].includes(health) || !!queryError || !!streamError;
  return (
    <div className="border-b border-slate-200 p-4 sm:p-5" aria-label="Estado operacional consolidado">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-semibold text-slate-900">Operação consolidada</h3>
          <p className="text-xs text-slate-600">SAP simulado · dados locais · estado da sessão atual</p>
        </div>
        <p role="status" className={`rounded-lg px-3 py-2 text-sm font-semibold ${degraded ? 'bg-red-50 text-red-800' : health === 'healthy' ? 'bg-emerald-50 text-emerald-800' : 'bg-amber-50 text-amber-900'}`}>
          {health === 'reconnecting' || health === 'disconnected' ? healthLabels[health]
            : queryError ? 'Falha na consulta operacional' : streamError ? 'Erro no fluxo de dados' : healthLabels[health]}
        </p>
      </div>
      {(degraded || snapshot?.source.unmappedTelemetry) && (
        <div role="alert" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {queryError && <p>{queryError}</p>}
          {streamError && <p>{streamError}</p>}
          {snapshot?.source.error && <p>{snapshot.source.error}</p>}
          {['stale', 'disconnected', 'reconnecting'].includes(health) && <p>O último estado continua visível. Os indicadores não confirmam a situação atual enquanto a fonte não se recuperar.</p>}
          {snapshot?.source.unmappedTelemetry && <p>Há telemetria externa registrada sem mapeamento operacional. O estado abaixo representa o simulador; esse registro não movimentou cargas ou docas.</p>}
          {degraded && <button type="button" onClick={retry} className="mt-2 font-semibold underline">Reconectar e consultar novamente</button>}
        </div>
      )}
      {!!snapshot?.source.failures?.length && (
        <div role="status" className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">Falhas registradas nesta sessão</p>
          <ul className="mt-1 space-y-1">
            {snapshot.source.failures.map(failure => <li key={failure.kind}>
              {failure.message} Ocorrências: {failure.count}. Última: {formatTime(failure.lastAt)}
            </li>)}
          </ul>
          <p className="mt-2 text-xs">Este histórico permanece após a recuperação. A situação atual da fonte aparece acima. Reiniciar a simulação ou o servidor limpa este histórico.</p>
        </div>
      )}
      {snapshot && selected ? <>
        <dl className="mt-3 grid gap-2 text-xs text-slate-600 md:grid-cols-3">
          <div><dt className="font-semibold">Horário do último evento operacional</dt><dd>{formatTime(snapshot.lastEventAt)}</dd></div>
          <div><dt className="font-semibold">Horário da consulta do estado</dt><dd>{formatTime(snapshot.generatedAt)}</dd></div>
          <div><dt className="font-semibold">Último sinal do motor</dt><dd>{formatTime(snapshot.source.lastTickAt)}</dd></div>
        </dl>
        <div className="my-4 flex flex-wrap items-end gap-3">
          {(['gateId', 'unitId', 'status'] as const).map(key => <label key={key} className="min-w-0 text-xs font-semibold text-slate-700">
            {key === 'gateId' ? 'Doca' : key === 'unitId' ? 'Unidade' : 'Situação da carga'}
            <select aria-label={key === 'gateId' ? 'Filtrar operação por doca' : key === 'unitId' ? 'Filtrar operação por unidade' : 'Filtrar operação por situação'}
              value={filters[key]} onChange={event => setFilters(previous => ({ ...previous, [key]: event.target.value }))}
              className="mt-1 block max-w-full rounded-lg border border-slate-300 bg-surface p-2 text-sm font-normal">
              <option value="">Todas</option>
              {(key === 'gateId' ? snapshot.options.gateIds : key === 'unitId' ? snapshot.options.unitIds : Object.keys(labels)).map(value =>
                <option key={value} value={value}>{key === 'gateId' ? formatGateName(value) : key === 'status' ? labels[value as CargoStatus] : value}</option>)}
            </select>
          </label>)}
          <button type="button" onClick={() => setFilters({ gateId: '', unitId: '', status: '' })} className="rounded-lg px-3 py-2 text-sm text-blue-700 underline">Limpar filtros</button>
        </div>
        <p className="mb-2 text-xs text-slate-500">Indicadores no filtro atual. Pátio conta visitas ativas; uma carga pode ter mais de uma visita na simulação.</p>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-7">
          {([['Pedidos', selected.summary.orders], ['Cargas', selected.summary.deliveries], ['Contêineres', selected.summary.containers],
            ['Visitas no pátio', selected.summary.inYard], ['Visitas na fila', selected.summary.queued],
            ['Em carregamento', selected.summary.loading], ['Cargas liberadas', selected.summary.completed]] as const).map(([label, value]) =>
            <div key={label} className="rounded-xl bg-slate-50 p-3"><dt className="text-xs text-slate-600">{label}</dt><dd className="text-xl font-bold tabular-nums text-slate-900">{value}</dd></div>)}
        </dl>
        <p className="mt-2 text-xs text-slate-600"><strong>Veículos: não informados.</strong> {snapshot.vehicles.reason}</p>
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-semibold text-slate-800">Cargas, pedidos e contêineres ({selected.deliveries.length})</summary>
          <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-slate-200" tabIndex={0} role="region" aria-label="Cargas da operação">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-slate-100 text-slate-700"><tr>{['Entrega / pedido', 'Doca / unidade', 'Carga', 'Contêiner', 'Situação'].map(h => <th key={h} className="p-3">{h}</th>)}</tr></thead>
              <tbody>{selected.deliveries.map(d => {
                const container = selected.containers.find(c => c.containerId === d.containerId);
                return <tr key={d.deliveryId} className="border-t border-slate-100">
                  <td className="p-3 font-mono">{d.deliveryId}<span className="block text-slate-500">Pedido {d.orderId}</span></td>
                  <td className="p-3">{formatGateName(d.gateId)}<span className="block text-slate-500">{d.unitId}</span></td>
                  <td className="p-3">{d.material}<span className="block text-slate-500">{d.weight} {d.weightUnit}</span></td>
                  <td className="p-3">{d.containerId ?? 'Sem vínculo identificável'}{container && !container.eligibleForRecommendation && <span className="block text-amber-800">Bloqueado para novas sugestões</span>}</td>
                  <td className="p-3"><span className={`inline-block rounded px-2 py-1 ${appearance[d.status]}`}>{labels[d.status]}</span>{d.activeVisits > 0 && <span className="mt-1 block text-slate-500">{d.activeVisits} visita(s) ativa(s)</span>}</td>
                </tr>;
              })}</tbody>
            </table>
            {selected.deliveries.length === 0 && <p className="p-4 text-slate-600">Nenhuma carga corresponde aos filtros.</p>}
          </div>
        </details>
      </> : <p className="mt-4 text-sm text-slate-600">Aguardando dados para apresentar os indicadores.</p>}
    </div>
  );
}
