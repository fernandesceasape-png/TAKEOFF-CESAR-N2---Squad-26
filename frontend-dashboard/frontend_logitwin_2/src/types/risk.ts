export type RiskLevel = "low" | "medium" | "high";
export type RiskConfidenceBand = "high" | "medium" | "low";
export type RiskAssessmentStatus = "available" | "low_confidence" | "unavailable";
export type RiskAlertOutcome = "pending" | "confirmed" | "false_positive" | "not_applicable";
export type RiskAlertTrigger = "persistence" | "critical_event";

export interface RiskFactor {
  ratio: number;
  level: RiskLevel;
}

export interface RiskConfidence {
  value: number;
  band: RiskConfidenceBand;
  reasons: string[];
}

export interface RiskHistory {
  completedVisits: number;
  queueSamples: number;
  queueMean: number;
  queueStdDev: number;
}

export interface RiskAssessment {
  contractVersion: string;
  strategyId: string;
  strategyVersion: string;
  parametersVersion: string;
  gateId: string;
  tick: number;
  status: RiskAssessmentStatus;
  score: number | null;
  level: RiskLevel | null;
  primaryCause: string | null;
  factors: Record<string, RiskFactor | null> | null;
  confidence: RiskConfidence;
  alertAllowed: boolean;
  notice: string | null;
  history: RiskHistory;
}

export interface RiskCause {
  code: string;
  gateId?: string;
  gateIds?: string[];
  queueSize?: number;
  threshold?: number;
  ageMinutes?: number;
}

export interface RiskAlert {
  alertId: string;
  gateId: string;
  cause: string;
  level: RiskLevel;
  trigger: RiskAlertTrigger;
  status: "open" | "closed";
  confidence: number | null;
  openedAtTick: number;
  escalatedAtTick: number | null;
  closedAtTick: number | null;
  outcome: RiskAlertOutcome;
}

export interface RiskHumanDecision {
  status: "pending" | "recorded";
  owner: string;
  decidedBy: string | null;
  decision: string | null;
  note: string | null;
  decidedAt: string | null;
}

export interface RiskExtremeEpisode {
  episodeId: string;
  sessionId: string;
  status: "open" | "closed";
  causes: RiskCause[];
  openedAtTick: number;
  closedAtTick: number | null;
  openedAt: string;
  closedAt: string | null;
  humanDecision: RiskHumanDecision;
}

export interface RiskStateResponse {
  contractVersion: string;
  parametersVersion: string;
  sessionId: string;
  tick: number;
  generatedAt: string;
  strategy: { id: string; version: string };
  shadowStrategy: { id: string; version: string } | null;
  telemetry: { status: string; ageMinutes: number };
  gates: RiskAssessment[];
  alerts: { open: RiskAlert[]; recentlyClosed: RiskAlert[] };
  extreme: { active: boolean; causes: RiskCause[]; episode: RiskExtremeEpisode | null };
  recommendations: { suspended: boolean; requiresHumanDecision: boolean };
  monitor: {
    lastFailureAt: string | null;
    log: { mode: string; degraded: boolean; records: number; maxRecords: number; droppedRecords: number };
  };
}

export interface RiskDecisionDraft {
  decidedBy: string;
  decision: string;
  note: string;
}

export interface RiskDecisionBody {
  decidedBy: string;
  decision: string;
  note?: string;
}
