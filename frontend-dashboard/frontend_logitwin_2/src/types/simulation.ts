export type RiskLevel = "low" | "medium" | "high";

export interface SimulationGate {
  gateId: string;
  status: "available" | "unavailable";
  unavailableTicksLeft: number;
  queueSize: number;
  longestWaitMinutes: number;
  loadingDeliveryId: string | null;
  riskLevel: RiskLevel;
  riskScore: number;
}

export interface SimulationSnapshot {
  generatedAt: string;
  tick: number;
  running: boolean;
  gates: SimulationGate[];
}

export interface SimulationConfig {
  slaWaitMinutes: number;
  maxQueueSize: number;
}

export interface SimulationEvent {
  eventId: string;
  sequence: number;
  eventType: string;
  occurredAt: string;
  emittedAt: string;
  gateId: string | null;
  deliveryId?: string | null;
  queueSize: number | null;
  riskLevel: RiskLevel | null;
  riskScore: number | null;
  scenario: "normal" | "stress";
  details: { durationTicks?: number; injectedCount?: number } | null;
}

export interface SimulationNotice {
  id: string;
  text: string;
  level: "info" | "warning" | "critical";
  at: string;
}

export interface SimulationViewState {
  gates: SimulationGate[];
  notices: SimulationNotice[];
  snapshotAt: string | null;
  lastSequence: number;
  lastEventAt: string | null;
}

export interface RiskBreakdown {
  queuePercent: number;
  waitPercent: number;
  dominant: "queue" | "wait" | "dock";
  formula: string;
}

export interface AlertLatencySample {
  eventId: string;
  // recebimento no navegador − emittedAt
  transportMs: number;
  // alerta pintado na tela − emittedAt
  visibleMs: number;
}

export interface AlertLatencySummary {
  count: number;
  last: AlertLatencySample | null;
  worstMs: number | null;
  averageMs: number | null;
  withinTarget: boolean | null;
}
