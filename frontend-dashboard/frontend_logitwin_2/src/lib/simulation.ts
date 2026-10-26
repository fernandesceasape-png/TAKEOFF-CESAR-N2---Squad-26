import type {
  AlertLatencySample,
  AlertLatencySummary,
  RiskBreakdown,
  SimulationConfig,
  SimulationEvent,
  SimulationGate,
  SimulationNotice,
  SimulationSnapshot,
  SimulationViewState,
} from "../types/simulation";

const MAX_NOTICES = 10;

// GATE_02 -> "Doca 02" (só na exibição; o id do backend não muda)
export function formatGateName(gateId: string): string {
  const match = /^GATE_(\d+)$/.exec(gateId);
  return match ? `Doca ${match[1]}` : gateId;
}

// O backend pode devolver mais de 100 (SLA estourado); na tela o risco vai de 0 a 100.
export function displayRiskPercent(score: number): number {
  return Math.min(Math.max(score, 0), 100);
}

export function initialSimulationState(): SimulationViewState {
  return { gates: [], notices: [], snapshotAt: null, lastSequence: 0, lastEventAt: null };
}

export function hydrateSimulation(
  state: SimulationViewState,
  snapshot: SimulationSnapshot
): SimulationViewState {
  return {
    ...state,
    gates: snapshot.gates,
    snapshotAt: snapshot.generatedAt,
    lastSequence: state.lastSequence,
  };
}

function noticeForEvent(
  event: SimulationEvent,
  previous: SimulationGate | undefined
): SimulationNotice | null {
  const gate = event.gateId ? formatGateName(event.gateId) : "Pátio";
  let text: string | null = null;
  let level: SimulationNotice["level"] = "info";

  if (event.eventType === "gate.unavailable") {
    text = `${gate} indisponível; ${event.queueSize ?? 0} cargas na fila.`;
    level = "critical";
  } else if (event.eventType === "gate.restored") {
    text = `${gate} voltou a operar.`;
  } else if (event.eventType === "queue.surge") {
    text = `Pico de fila na ${gate}: ${event.queueSize ?? 0} cargas esperando.`;
    level = "critical";
  } else if (event.riskLevel === "high" && previous?.riskLevel !== "high") {
    text = `${gate} acima do limite do SLA (${event.queueSize ?? 0} cargas na fila).`;
    level = "critical";
  } else if (event.riskLevel === "medium" && previous?.riskLevel === "low") {
    text = `Atenção: ${gate} perto do limite do SLA (${event.queueSize ?? 0} cargas na fila).`;
    level = "warning";
  }

  return text ? { id: event.eventId, text, level, at: event.emittedAt } : null;
}

export function applySimulationEvent(
  state: SimulationViewState,
  event: SimulationEvent,
  live = false
): SimulationViewState {
  // O replay inicial é histórico; o primeiro snapshot fornece as docas atuais.
  if (!live && state.snapshotAt === null) return state;
  // REST pode ultrapassar o SSE: o estado da doca já chegou, mas o aviso ainda não.
  if (state.snapshotAt && Date.parse(event.emittedAt) <= Date.parse(state.snapshotAt)) {
    if (!live || event.sequence <= state.lastSequence || state.notices.some(n => n.id === event.eventId)) return state;
    const notice = noticeForEvent(event, undefined);
    return { ...state, lastSequence: event.sequence,
      notices: notice ? [notice, ...state.notices].slice(0, MAX_NOTICES) : state.notices };
  }

  if (event.eventType === "simulation.reset") {
    return {
      ...initialSimulationState(),
      snapshotAt: event.emittedAt,
      lastEventAt: event.emittedAt,
      notices: [{ id: event.eventId, text: "Simulação reiniciada.", level: "info", at: event.emittedAt }],
    };
  }

  if (!event.gateId || event.sequence <= state.lastSequence) return state;

  const previous = state.gates.find((gate) => gate.gateId === event.gateId);
  const gate: SimulationGate = {
    gateId: event.gateId,
    status: event.eventType === "gate.unavailable" ? "unavailable"
      : event.eventType === "gate.restored" ? "available"
      : previous?.status ?? "available",
    unavailableTicksLeft: event.eventType === "gate.unavailable"
      ? event.details?.durationTicks ?? 0
      : event.eventType === "gate.restored" ? 0 : previous?.unavailableTicksLeft ?? 0,
    queueSize: event.queueSize ?? previous?.queueSize ?? 0,
    longestWaitMinutes: previous?.longestWaitMinutes ?? 0,
    loadingDeliveryId: event.eventType === "gate.loading_started"
      ? event.deliveryId ?? null
      : event.eventType === "gate.loading_finished" ? null : previous?.loadingDeliveryId ?? null,
    riskLevel: event.riskLevel ?? previous?.riskLevel ?? "low",
    riskScore: event.riskScore ?? previous?.riskScore ?? 0,
  };

  const notice = noticeForEvent(event, previous);
  return {
    ...state,
    gates: previous
      ? state.gates.map((current) => current.gateId === gate.gateId ? gate : current)
      : [...state.gates, gate].sort((a, b) => a.gateId.localeCompare(b.gateId)),
    notices: notice ? [notice, ...state.notices].slice(0, MAX_NOTICES) : state.notices,
    lastSequence: event.sequence,
    lastEventAt: event.emittedAt,
  };
}

export function explainGateRisk(gate: SimulationGate, config: SimulationConfig): string {
  if (gate.status === "unavailable") {
    return `Doca indisponível; ${gate.queueSize} carga(s) aguardando.`;
  }

  const queueRatio = gate.queueSize / config.maxQueueSize;
  const waitRatio = gate.longestWaitMinutes / config.slaWaitMinutes;
  if (gate.riskLevel === "low") {
    return `Dentro do SLA: fila de ${gate.queueSize} e espera máxima de ${gate.longestWaitMinutes} min.`;
  }
  if (queueRatio >= waitRatio) {
    return `Fila de ${gate.queueSize} cargas (limite: ${config.maxQueueSize}).`;
  }
  return `Espera de ${gate.longestWaitMinutes} min (limite: ${config.slaWaitMinutes} min).`;
}

// Espelha services/riskService.js do backend (S02). Mudou lá, mude aqui.
export const RISK_THRESHOLDS = { mediumPercent: 70, highPercent: 100 };

export function explainRiskCalculation(gate: SimulationGate, config: SimulationConfig): RiskBreakdown {
  const queuePercent = Math.round((gate.queueSize / config.maxQueueSize) * 100);
  const waitPercent = Math.round((gate.longestWaitMinutes / config.slaWaitMinutes) * 100);
  const worst = Math.max(queuePercent, waitPercent);
  const dockFloor = gate.status === "unavailable" && worst < RISK_THRESHOLDS.mediumPercent;
  const dominant = dockFloor ? "dock" : queuePercent >= waitPercent ? "queue" : "wait";

  let formula = `fila ${gate.queueSize}/${config.maxQueueSize} = ${queuePercent}% · `
    + `espera ${gate.longestWaitMinutes}/${config.slaWaitMinutes} min = ${waitPercent}% → maior: ${worst}%`;
  if (dockFloor) formula += `; doca parada eleva para ${RISK_THRESHOLDS.mediumPercent}%`;
  return { queuePercent, waitPercent, dominant, formula };
}

export const ALERT_LATENCY_TARGET_MS = 2_000;

export function summarizeAlertLatency(samples: AlertLatencySample[]): AlertLatencySummary {
  if (samples.length === 0) {
    return { count: 0, last: null, worstMs: null, averageMs: null, withinTarget: null };
  }
  const visible = samples.map((sample) => sample.visibleMs);
  const worstMs = Math.max(...visible);
  return {
    count: samples.length,
    last: samples[samples.length - 1],
    worstMs,
    averageMs: Math.round(visible.reduce((sum, ms) => sum + ms, 0) / visible.length),
    withinTarget: worstMs < ALERT_LATENCY_TARGET_MS,
  };
}
