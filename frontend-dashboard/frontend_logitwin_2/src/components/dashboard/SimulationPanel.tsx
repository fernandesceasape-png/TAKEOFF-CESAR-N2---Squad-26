"use client";

import { useSimulation } from "@/hooks/useSimulation";
import { explainGateRisk } from "@/lib/simulation";
import type { RiskLevel, SimulationGate, SimulationNotice } from "@/types/simulation";

const riskAppearance: Record<RiskLevel, { label: string; badge: string; border: string; dot: string }> = {
  low: {
    label: "Baixo · verde",
    badge: "bg-emerald-50 text-emerald-700",
    border: "border-emerald-200",
    dot: "bg-emerald-500",
  },
  medium: {
    label: "Atenção · amarelo",
    badge: "bg-amber-50 text-amber-800",
    border: "border-amber-300",
    dot: "bg-amber-500",
  },
  high: {
    label: "Alto · vermelho",
    badge: "bg-red-50 text-red-700",
    border: "border-red-300",
    dot: "bg-red-500",
  },
};

export function SimulationPanel() {
  const { gates, notices, config, connection, error } = useSimulation();
  const criticalCount = gates.filter((gate) => gate.riskLevel === "high").length;
  const unavailableCount = gates.filter((gate) => gate.status === "unavailable").length;

  return (
    <section aria-label="Monitor de docas e SLA" className="mb-6 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 px-5 py-4 text-white">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">Simulação S02 · SSE</p>
          <h2 className="text-base font-semibold">Docas e risco de SLA em tempo real</h2>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-white/20 px-3 py-1 text-xs font-medium" role="status">
          <span className={`h-2 w-2 rounded-full ${connection === "connected" ? "bg-emerald-400" : "bg-amber-400"}`} />
          {connection === "connected" ? "Conectado" : connection === "reconnecting" ? "Reconectando" : "Conectando"}
        </span>
      </div>

      {error && <p role="alert" className="border-b border-red-200 bg-red-50 px-5 py-3 text-sm text-red-700">{error}</p>}

      <div className="grid gap-6 p-5 xl:grid-cols-[minmax(0,1fr)_300px]">
        <div>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-800">Situação do pátio</h3>
            {gates.length > 0 && (
              <p className="text-xs text-slate-500">
                {criticalCount} com risco alto · {unavailableCount} indisponível(is)
              </p>
            )}
          </div>
          {gates.length === 0 ? (
            <p className="rounded-xl border border-dashed border-slate-300 px-4 py-8 text-center text-sm text-slate-500">
              Aguardando situação das docas do backend.
            </p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3" aria-live="polite">
              {gates.map((gate) => <GateCard key={gate.gateId} gate={gate} explanation={config ? explainGateRisk(gate, config) : "Consultando limites do SLA…"} />)}
            </div>
          )}
        </div>

        <div>
          <h3 className="mb-3 text-sm font-semibold text-slate-800">Avisos e gargalos recentes</h3>
          <div aria-live="polite" aria-relevant="additions" className="space-y-2">
            {notices.length === 0 ? (
              <p className="rounded-xl bg-slate-50 px-4 py-5 text-sm text-slate-500">Nenhum aviso recente. Os eventos aparecerão aqui automaticamente.</p>
            ) : notices.map((notice) => <NoticeRow key={`${notice.id}-${notice.at}`} notice={notice} />)}
          </div>
        </div>
      </div>
    </section>
  );
}

function GateCard({ gate, explanation }: { gate: SimulationGate; explanation: string }) {
  const appearance = riskAppearance[gate.riskLevel];
  return (
    <article className={`rounded-xl border p-4 ${gate.status === "unavailable" ? "border-red-400" : appearance.border}`}>
      <div className="flex items-start justify-between gap-2">
        <h4 className="font-mono text-sm font-bold text-slate-800">{gate.gateId}</h4>
        <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-[10px] font-semibold ${appearance.badge}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${appearance.dot}`} />
          {appearance.label}
        </span>
      </div>
      <p className={`mt-2 text-xs font-semibold ${gate.status === "unavailable" ? "text-red-700" : "text-slate-600"}`}>
        {gate.status === "unavailable" ? "Doca indisponível" : "Doca disponível"}
      </p>
      <p className="mt-2 text-sm text-slate-700">{explanation}</p>
      <div className="mt-3 flex items-center gap-3 border-t border-slate-100 pt-3 text-xs text-slate-500">
        <span>Fila: <strong className="text-slate-800">{gate.queueSize}</strong></span>
        <span>Risco: <strong className="text-slate-800">{gate.riskScore}%</strong></span>
      </div>
    </article>
  );
}

function NoticeRow({ notice }: { notice: SimulationNotice }) {
  const color = notice.level === "critical" ? "border-red-200 bg-red-50 text-red-800"
    : notice.level === "warning" ? "border-amber-200 bg-amber-50 text-amber-900"
    : "border-slate-200 bg-slate-50 text-slate-700";
  const time = new Date(notice.at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return (
    <div className={`rounded-lg border px-3 py-2 text-xs ${color}`}>
      <p className="font-medium">{notice.text}</p>
      <time dateTime={notice.at} className="mt-1 block opacity-70">{time}</time>
    </div>
  );
}
