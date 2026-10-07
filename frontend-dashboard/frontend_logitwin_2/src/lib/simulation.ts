import type {
  SimulationConfig,
  SimulationEvent,
  SimulationGate,
  SimulationNotice,
  SimulationSnapshot,
  SimulationViewState,
} from "../types/simulation";

const MAX_NOTICES = 8;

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
    lastSequence: 0,
  };
}

function noticeForEvent(
  event: SimulationEvent,
  previous: SimulationGate | undefined
): SimulationNotice | null {
  const gate = event.gateId ?? "Pátio";
  let text: string | null = null;
  let level: SimulationNotice["level"] = "info";

  if (event.eventType === "gate.unavailable") {
    text = `Doca ${gate} indisponível; fila de ${event.queueSize ?? 0} cargas.`;
    level = "critical";
  } else if (event.eventType === "gate.restored") {
    text = `Doca ${gate} voltou a operar.`;
  } else if (event.eventType === "queue.surge") {
    text = `Gargalo: pico de fila na doca ${gate} (${event.queueSize ?? 0} cargas).`;
    level = "critical";
  } else if (event.riskLevel === "high" && previous?.riskLevel !== "high") {
    text = `Risco alto de SLA na doca ${gate}; fila de ${event.queueSize ?? 0} cargas.`;
    level = "critical";
  } else if (event.riskLevel === "medium" && previous?.riskLevel === "low") {
    text = `Atenção ao SLA da doca ${gate}; fila de ${event.queueSize ?? 0} cargas.`;
    level = "warning";
  }

  return text ? { id: event.eventId, text, level, at: event.emittedAt } : null;
}

export function applySimulationEvent(
  state: SimulationViewState,
  event: SimulationEvent
): SimulationViewState {
  // O stream pode repetir eventos ao reconectar. O snapshot já contém os anteriores.
  if (state.snapshotAt && Date.parse(event.emittedAt) <= Date.parse(state.snapshotAt)) return state;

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
    return `Fila de ${gate.queueSize} cargas para limite de ${config.maxQueueSize}.`;
  }
  return `Espera de ${gate.longestWaitMinutes} min para limite de ${config.slaWaitMinutes} min.`;
}
