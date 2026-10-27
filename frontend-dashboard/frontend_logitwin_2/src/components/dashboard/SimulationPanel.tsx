"use client";

import { useEffect, useState } from "react";
import { useSimulation } from "@/hooks/useSimulation";
import { OperationalOverview } from './OperationalOverview';
import {
  ALERT_LATENCY_TARGET_MS,
  RISK_THRESHOLDS,
  explainGateRisk,
  summarizeAlertLatency,
  formatGateName,
  displayRiskPercent,
} from "@/lib/simulation";
import type {
  AlertLatencySample,
  RiskLevel,
  SimulationConfig,
  SimulationGate,
  SimulationNotice,
} from "@/types/simulation";

const riskAppearance: Record<RiskLevel, { label: string; badge: string; border: string; dot: string }> = {
  low: {
    label: "Baixo",
    badge: "bg-emerald-50 text-emerald-800",
    border: "border-emerald-200",
    dot: "bg-emerald-500",
  },
  medium: {
    label: "Atenção",
    badge: "bg-amber-50 text-amber-900",
    border: "border-amber-300",
    dot: "bg-amber-500",
  },
  high: {
    label: "Alto",
    badge: "bg-red-50 text-red-800",
    border: "border-red-300",
    dot: "bg-red-500",
  },
};

export function SimulationPanel() {
  const { gates, notices, config, connection, retry, alertLatencies, reportAlertVisible,
    operations, health, queryError, streamError } = useSimulation();
  const criticalCount = gates.filter((gate) => gate.riskLevel === "high").length;
  const unavailableCount = gates.filter((gate) => gate.status === "unavailable").length;

  // Mede depois da pintura: o rAF roda antes do próximo frame e o setTimeout logo após ele.
  useEffect(() => {
    const critical = notices.filter((notice) => notice.level === "critical");
    if (critical.length === 0) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timeout = setTimeout(() => critical.forEach(reportAlertVisible), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timeout);
    };
  }, [notices, reportAlertVisible]);

  return (
    <section
      aria-label="Monitor de docas e SLA"
      className="mb-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 px-4 py-4 text-white sm:px-5">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wider text-slate-300">
            Monitor de docas
          </p>
          <h2 className="text-base font-semibold sm:text-lg">
            Docas e risco de SLA em tempo real
          </h2>
        </div>
        <span
          className="inline-flex items-center gap-2 rounded-full border border-white/20 px-3 py-1 text-xs font-medium"
          role="status"
        >
          <span
            aria-hidden="true"
            className={`h-2 w-2 rounded-full ${connection === "connected" ? "bg-emerald-400" : connection === "disconnected" ? "bg-red-500" : "bg-amber-400"}`}
          />
          {connection === "connected"
            ? "Conectado"
            : connection === "disconnected"
              ? "Desconectado"
              : connection === "reconnecting"
                ? "Reconectando"
                : "Conectando"}
        </span>
      </div>

      {connection === "disconnected" && (
        <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 sm:px-5">
          Não foi possível conectar ao sistema.{" "}
          <button type="button" onClick={retry} className="font-semibold underline">Tente novamente</button>
        </p>
      )}

      <OperationalOverview snapshot={operations} health={health} queryError={queryError} streamError={streamError} retry={retry} />

      <div className="grid gap-6 p-4 sm:p-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex items-center gap-2">
                <h3 className="text-sm font-semibold text-slate-800">Docas — visão geral</h3>
                <RiskInfo config={config} />
              </div>
            {gates.length > 0 && (
              <p className="text-xs text-slate-600">
                {criticalCount} com risco alto · {unavailableCount}{" "}
                indisponível(is)
              </p>
            )}
          </div>
          {gates.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-600">
              Aguardando dados das docas.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {gates.map((gate) => (
                <GateCard key={gate.gateId} gate={gate} config={config} />
              ))}
            </div>
          )}
        </div>

        {/* No celular os avisos vêm antes das docas para o alerta ficar visível sem rolar. */}
        <div className="order-first min-w-0 space-y-6 xl:order-none">
          <div>
            <h3 className="mb-3 text-sm font-semibold text-slate-800">
              Avisos e gargalos recentes
            </h3>
            <div
              role="region"
              aria-label="Avisos recentes"
              aria-live="polite"
              aria-relevant="additions"
              tabIndex={0}
              className="max-h-64 space-y-2 overflow-y-auto pr-1"
            >
              {notices.length === 0 ? (
                <p className="rounded-xl bg-slate-50 px-4 py-5 text-sm text-slate-600">
                  Nenhum aviso recente. Novos avisos aparecem aqui automaticamente.
                </p>
              ) : (
                notices.map((notice) => (
                  <NoticeRow
                    key={`${notice.id}-${notice.at}`}
                    notice={notice}
                  />
                ))
              )}
            </div>
          </div>
          <AlertLatencyCard samples={alertLatencies} />
        </div>
      </div>
    </section>
  );
}

function GateCard({ gate, config }: { gate: SimulationGate; config: SimulationConfig | null }) {
  const appearance = riskAppearance[gate.riskLevel];
  return (
    <article
      className={`rounded-xl border p-4 ${gate.status === "unavailable" ? "border-red-400" : appearance.border}`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <h4 className="text-sm font-bold text-slate-800">
          {formatGateName(gate.gateId)}
        </h4>
        <span
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${appearance.badge}`}
        >
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${appearance.dot}`}
          />
          {appearance.label}
        </span>
      </div>
      <p
        className={`mt-2 text-xs font-semibold ${gate.status === "unavailable" ? "text-red-700" : "text-slate-600"}`}
      >
        {gate.status === "unavailable"
          ? "Doca indisponível"
          : "Doca disponível"}
      </p>
      <p className="mt-2 text-sm text-slate-700">
        {config ? explainGateRisk(gate, config) : "Carregando…"}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">
        <span>
          Fila: <strong className="text-slate-800">{gate.queueSize}</strong>
        </span>
        <span>
          Risco: <strong className="text-slate-800">{displayRiskPercent(gate.riskScore)}%</strong>
          {gate.riskLevel === "high" && <strong className="text-red-700"> · SLA estourado</strong>}
        </span>
      </div>
    </article>
  );
}

function RiskInfo({ config }: { config: SimulationConfig | null }) {
  const [open, setOpen] = useState(false);
  const waitLimit = config ? `${config.slaWaitMinutes} min` : "o prazo de espera";
  const queueLimit = config ? `${config.maxQueueSize} cargas` : "a fila máxima";

  return (
    <div onKeyDown={(event) => { if (event.key === "Escape") setOpen(false); }}>
    <button
      type="button"
      onClick={() => setOpen((value) => !value)}
      aria-expanded={open}
      aria-label="Como o risco é calculado"
      className="flex h-6 w-6 items-center justify-center rounded-full border border-slate-400 text-xs font-bold text-slate-700 hover:bg-slate-100"
    >
      i
    </button>
    {open && (
      <div role="dialog" aria-label="Como o risco é calculado" className="absolute left-0 z-10 mt-2 w-[min(20rem,calc(100vw-3rem))] space-y-2 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700 shadow-lg">
        <p>
          O risco mostra quanto do limite (SLA) cada doca já usou: vale o maior entre a espera da carga mais
          antiga (limite de {waitLimit}) e o tamanho da fila (limite de {queueLimit}).
        </p>
        <ul className="list-inside list-disc space-y-1">
          <li><span className="font-semibold text-emerald-800">Verde</span>: abaixo de {RISK_THRESHOLDS.mediumPercent}%.</li>
          <li><span className="font-semibold text-amber-900">Amarelo</span>: de {RISK_THRESHOLDS.mediumPercent}% a {RISK_THRESHOLDS.highPercent}%, perto do limite.</li>
          <li><span className="font-semibold text-red-800">Vermelho</span>: limite ultrapassado (SLA estourado).</li>
          <li>Doca parada nunca fica abaixo de amarelo.</li>
        </ul>
        <p className="text-xs text-slate-600">
          <span className="mr-1 rounded-full bg-sky-100 px-2 py-0.5 font-semibold text-sky-900">Regra inicial · não é IA</span>
          O cálculo é uma regra fixa, sem aprendizado. Um modelo de inteligência artificial será avaliado em uma próxima etapa.
        </p>
      </div>
    )}
  </div>
 );
}

function AlertLatencyCard({ samples }: { samples: AlertLatencySample[] }) {
  const summary = summarizeAlertLatency(samples);
  const target = `${ALERT_LATENCY_TARGET_MS / 1000} s`;
  const status = summary.withinTarget === null
    ? { text: "Aguardando um alerta crítico", className: "bg-slate-100 text-slate-700" }
    : summary.withinTarget
      ? { text: `Dentro da meta (< ${target})`, className: "bg-emerald-50 text-emerald-800" }
      : { text: `Acima da meta (≥ ${target})`, className: "bg-red-50 text-red-800" };

  return (
    <div className="rounded-xl border border-slate-200 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-800">Tempo de resposta dos alertas</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${status.className}`}>{status.text}</span>
      </div>
      {summary.last ? (
        <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
          <LatencyStat label="Último" value={summary.last.visibleMs} />
          <LatencyStat label="Média" value={summary.averageMs} />
          <LatencyStat label="Pior" value={summary.worstMs} />
        </dl>
      ) : (
        <p className="mt-2 text-xs text-slate-600">
          Aparece quando houver um alerta crítico. Alertas antigos não entram na conta.
        </p>
      )}
      <p className="mt-3 text-xs text-slate-600">
        Tempo entre o alerta ser gerado e aparecer na tela
        {summary.last && <> · envio do último: {summary.last.transportMs} ms · {summary.count} medição(ões)</>}.
      </p>
    </div>
  );
}

function LatencyStat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-lg bg-slate-50 px-2 py-2">
      <dt className="text-xs text-slate-600">{label}</dt>
      <dd className="font-mono text-sm font-semibold text-slate-800">{value ?? "–"} ms</dd>
    </div>
  );
}

function NoticeRow({ notice }: { notice: SimulationNotice }) {
  const color = notice.level === "critical" ? "border-red-200 bg-red-50 text-red-800"
    : notice.level === "warning" ? "border-amber-200 bg-amber-50 text-amber-900"
    : "border-slate-200 bg-slate-50 text-slate-700";
  const time = new Date(notice.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div className={`rounded-lg border px-3 py-2 text-sm ${color}`}>
      <p className="font-medium">{notice.text}</p>
      <time dateTime={notice.at} className="mt-1 block text-xs">{time}</time>
    </div>
  );
}
