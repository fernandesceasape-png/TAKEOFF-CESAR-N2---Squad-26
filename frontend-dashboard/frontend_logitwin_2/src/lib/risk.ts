import type {
  RiskAlert,
  RiskAssessment,
  RiskCause,
  RiskConfidence,
  RiskDecisionBody,
  RiskDecisionDraft,
  RiskExtremeEpisode,
  RiskFactor,
  RiskFeedbackAction,
  RiskFeedbackBody,
  RiskFeedbackDraft,
  RiskLevel,
  RiskPrediction,
  RiskResponseStatus,
  RiskStateResponse,
} from "../types/risk";

// Mantém o módulo testável diretamente pelo Node (sem resolução de alias do Next).
function gateName(gateId: string): string {
  const match = /^GATE_(\d+)$/.exec(gateId);
  return match ? `Doca ${match[1]}` : gateId;
}

export function formatRiskDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Recife", day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}

const LEVEL_LABELS: Record<RiskLevel, string> = { low: "Baixo", medium: "Atenção", high: "Alto" };
const CAUSE_LABELS: Record<string, string> = {
  wait: "Espera", queue: "Fila", stay: "Permanência", gate_unavailable: "Doca indisponível",
  sla2_forecast: "Permanência na doca (SLA-2): estouro previsto",
  QUEUE_OUTLIER: "Fila fora do padrão", MULTIPLE_GATES_UNAVAILABLE: "Docas indisponíveis",
  TELEMETRY_LOST: "Telemetria perdida",
};
const TELEMETRY_LABELS: Record<string, string> = {
  healthy: "Telemetria atualizada", stale: "Telemetria atrasada", lost: "Telemetria perdida",
  paused: "Simulação pausada", error: "Erro na fonte",
};

export function riskLevelLabel(level: RiskLevel | null): string {
  return level ? LEVEL_LABELS[level] : "Indisponível";
}

export function alertCauseLabel(cause: string): string {
  return CAUSE_LABELS[cause] ?? "Outra causa";
}

export function telemetryLabel(status: string, ageMinutes = 0): string {
  const label = TELEMETRY_LABELS[status] ?? "Telemetria indisponível";
  return status === "stale" || status === "lost" ? `${label} há ${Math.round(ageMinutes)} min` : label;
}

export function describeRiskCause(cause: RiskCause): string {
  if (cause.code === "QUEUE_OUTLIER") {
    const gate = cause.gateId ? gateName(cause.gateId) : "uma doca";
    const size = cause.queueSize ?? 0;
    const limit = cause.threshold === undefined ? "sem limite calculado" : `limite ${cause.threshold}`;
    return `Fila fora do padrão na ${gate}: ${size} cargas (${limit}).`;
  }
  if (cause.code === "MULTIPLE_GATES_UNAVAILABLE") {
    const gates = cause.gateIds?.map(gateName).join(", ");
    return gates ? `Duas ou mais docas indisponíveis: ${gates}.` : "Duas ou mais docas indisponíveis.";
  }
  if (cause.code === "TELEMETRY_LOST") {
    return `Telemetria sem atualização há ${Math.round(cause.ageMinutes ?? 0)} min.`;
  }
  return CAUSE_LABELS[cause.code] ?? "Outra causa";
}

export function buildRiskDecisionBody(draft: RiskDecisionDraft): { body: RiskDecisionBody | null; error: string | null } {
  const decidedBy = draft.decidedBy.trim();
  const decision = draft.decision.trim();
  const note = draft.note.trim();
  if (!decidedBy) return { body: null, error: "Informe quem está registrando a decisão." };
  if (decidedBy.length > 120) return { body: null, error: "O responsável deve ter no máximo 120 caracteres." };
  if (!decision) return { body: null, error: "Descreva a decisão da coordenação." };
  if (decision.length > 500) return { body: null, error: "A decisão deve ter no máximo 500 caracteres." };
  if (note.length > 500) return { body: null, error: "A observação deve ter no máximo 500 caracteres." };
  return { body: { decidedBy, decision, ...(note ? { note } : {}) }, error: null };
}

export function riskDecisionError(status: number): string {
  if (status === 400) return "Confira os campos da decisão e tente novamente.";
  if (status === 403) return "Esta ação não foi autorizada. Atualize a página e tente novamente.";
  if (status === 404) return "Este episódio não está mais disponível. Atualize o painel.";
  if (status === 409) return "Esta decisão já foi registrada. Atualize o painel.";
  return "Não foi possível registrar a decisão. Tente novamente em alguns instantes.";
}

// P7: o que cada resposta permite depois. Descartar encerra; ação pode ser registrada de novo.
const FEEDBACK_TRANSITIONS: Record<RiskResponseStatus, RiskFeedbackAction[]> = {
  none: ["acknowledged", "dismissed", "action_taken"],
  acknowledged: ["dismissed", "action_taken"],
  action_taken: ["action_taken"],
  dismissed: [],
};
const RESPONSE_LABELS: Record<RiskResponseStatus, string> = {
  none: "Sem resposta", acknowledged: "Reconhecido", dismissed: "Descartado", action_taken: "Ação registrada",
};
const OUTCOME_LABELS: Record<string, string> = {
  pending: "aguardando resultado", confirmed: "SLA estourou", false_positive: "sem estouro (falso positivo)", not_applicable: "",
};

export function allowedFeedbackActions(status: RiskResponseStatus | undefined): RiskFeedbackAction[] {
  return FEEDBACK_TRANSITIONS[status ?? "none"] ?? [];
}

export function responseLabel(status: RiskResponseStatus | undefined): string {
  return RESPONSE_LABELS[status ?? "none"];
}

export function outcomeLabel(outcome: string): string {
  return OUTCOME_LABELS[outcome] ?? "Resultado indisponível";
}

export function describePrediction(prediction: RiskPrediction | undefined): string {
  if (!prediction || prediction.breachPredicted === null) return "Indisponível";
  if (!prediction.breachPredicted) return "Sem estouro previsto";
  if (prediction.minutesToBreach === null) return "Estouro previsto, sem horário";
  if (prediction.minutesToBreach === 0) return "Permanência na doca (SLA-2): prazo excedido";
  return `Estoura em ${prediction.minutesToBreach} min (leitura ${prediction.predictedBreachTick})`;
}

export function buildAlertFeedbackBody(action: RiskFeedbackAction, draft: RiskFeedbackDraft): { body: RiskFeedbackBody | null; error: string | null } {
  const actor = draft.actor.trim();
  const note = draft.note.trim();
  if (!actor) return { body: null, error: "Informe quem está respondendo ao alerta." };
  if (actor.length > 120) return { body: null, error: "O responsável deve ter no máximo 120 caracteres." };
  if (note.length > 500) return { body: null, error: "A observação deve ter no máximo 500 caracteres." };
  if (action === "action_taken" && !note) return { body: null, error: "Descreva a ação tomada." };
  return { body: { action, actor, ...(note ? { note } : {}) }, error: null };
}

export function alertFeedbackError(status: number): string {
  if (status === 400) return "Confira os campos da resposta e tente novamente.";
  if (status === 403) return "Esta ação não foi autorizada. Atualize a página e tente novamente.";
  if (status === 404) return "Este alerta não está mais disponível. Atualize o painel.";
  if (status === 409) return "Esta resposta não é mais possível para o alerta. Atualize o painel.";
  return "Não foi possível registrar a resposta. Tente novamente em alguns instantes.";
}

type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export async function submitAlertFeedback(
  alertId: string,
  body: RiskFeedbackBody,
  fetcher: Fetcher = fetch,
): Promise<{ alert: RiskAlert | null; error: string | null }> {
  try {
    const response = await fetcher(`/api/risk/alerts/${encodeURIComponent(alertId)}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) return { alert: null, error: alertFeedbackError(response.status) };
    const data: unknown = await response.json();
    if (!isRiskAlert(data)) return { alert: null, error: "A resposta do servidor veio em formato inesperado. Atualize o painel." };
    return { alert: data, error: null };
  } catch {
    return { alert: null, error: "Não foi possível registrar a resposta. Verifique a conexão e tente novamente." };
  }
}

export async function submitRiskDecision(
  episodeId: string,
  body: RiskDecisionBody,
  fetcher: Fetcher = fetch,
): Promise<{ episode: RiskExtremeEpisode | null; error: string | null }> {
  try {
    const response = await fetcher(`/api/risk/extreme-episodes/${encodeURIComponent(episodeId)}/decision`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    if (!response.ok) return { episode: null, error: riskDecisionError(response.status) };
    const data: unknown = await response.json();
    if (!isRiskExtremeEpisode(data)) {
      return { episode: null, error: "A resposta do servidor veio em formato inesperado. Atualize o painel." };
    }
    return { episode: data, error: null };
  } catch {
    return { episode: null, error: "Não foi possível registrar a decisão. Verifique a conexão e tente novamente." };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isNullableInteger = (value: unknown) => value === null || isInteger(value);
const isTimestamp = (value: unknown) => isText(value) && Number.isFinite(Date.parse(value));
const isLevel = (value: unknown): value is RiskLevel => value === "low" || value === "medium" || value === "high";
const isFactor = (value: unknown): value is RiskFactor => isRecord(value) && isNumber(value.ratio) && isLevel(value.level);
const isConfidence = (value: unknown): value is RiskConfidence => isRecord(value)
  && isNumber(value.value) && (value.band === "high" || value.band === "medium" || value.band === "low")
  && Array.isArray(value.reasons) && value.reasons.every(isText);

function isRiskAssessment(value: unknown): value is RiskAssessment {
  return isRecord(value) && isText(value.gateId) && isInteger(value.tick)
    && (value.status === "available" || value.status === "low_confidence" || value.status === "unavailable")
    && (value.score === null || isNumber(value.score)) && (value.level === null || isLevel(value.level))
    && (value.primaryCause === null || isText(value.primaryCause))
    && (value.factors === null || (isRecord(value.factors) && Object.values(value.factors).every(factor => factor === null || isFactor(factor))))
    && isConfidence(value.confidence) && typeof value.alertAllowed === "boolean"
    && (value.notice === null || isText(value.notice))
    && (value.prediction === undefined || (isRecord(value.prediction) && (value.prediction.minutesToBreach === null || isNumber(value.prediction.minutesToBreach))))
    && isRecord(value.history) && isInteger(value.history.completedVisits) && isInteger(value.history.queueSamples)
    && isNumber(value.history.queueMean) && isNumber(value.history.queueStdDev);
}

function isRiskCause(value: unknown): value is RiskCause {
  return isRecord(value) && isText(value.code)
    && (value.gateId === undefined || isText(value.gateId))
    && (value.gateIds === undefined || (Array.isArray(value.gateIds) && value.gateIds.every(isText)))
    && (value.queueSize === undefined || isNumber(value.queueSize))
    && (value.threshold === undefined || isNumber(value.threshold))
    && (value.ageMinutes === undefined || isNumber(value.ageMinutes));
}

const FEEDBACK_ACTIONS = ["acknowledged", "dismissed", "action_taken"];
const isHumanResponse = (value: unknown) => isRecord(value)
  && (value.status === "none" || FEEDBACK_ACTIONS.includes(value.status as string))
  && Array.isArray(value.entries) && value.entries.every(entry => isRecord(entry)
    && FEEDBACK_ACTIONS.includes(entry.action as string) && isText(entry.actor) && (entry.note === null || isText(entry.note))
    && isInteger(entry.tick) && isTimestamp(entry.recordedAt));

export function isRiskAlert(value: unknown): value is RiskAlert {
  return isRecord(value) && (value.humanResponse === undefined || isHumanResponse(value.humanResponse))
    && (value.forecast === undefined || (isRecord(value.forecast) && isNumber(value.forecast.minutesToBreach) && isInteger(value.forecast.predictedBreachTick))) && isText(value.alertId) && isText(value.gateId) && isText(value.cause) && isLevel(value.level)
    && (value.trigger === "persistence" || value.trigger === "critical_event")
    && (value.status === "open" || value.status === "closed")
    && (value.confidence === null || isNumber(value.confidence))
    && isInteger(value.openedAtTick) && isNullableInteger(value.escalatedAtTick) && isNullableInteger(value.closedAtTick)
    && (value.outcome === "pending" || value.outcome === "confirmed" || value.outcome === "false_positive" || value.outcome === "not_applicable");
}

export function isRiskExtremeEpisode(value: unknown): value is RiskExtremeEpisode {
  if (!isRecord(value) || !isText(value.episodeId) || !isText(value.sessionId)
    || (value.status !== "open" && value.status !== "closed")
    || !Array.isArray(value.causes) || !value.causes.every(isRiskCause)
    || !isInteger(value.openedAtTick) || !isNullableInteger(value.closedAtTick)
    || !isTimestamp(value.openedAt) || !(value.closedAt === null || isTimestamp(value.closedAt))
    || !isRecord(value.humanDecision)) return false;
  const decision = value.humanDecision;
  return (decision.status === "pending" || decision.status === "recorded")
    && isText(decision.owner)
    && (decision.decidedBy === null || isText(decision.decidedBy))
    && (decision.decision === null || isText(decision.decision))
    && (decision.note === null || isText(decision.note))
    && (decision.decidedAt === null || isTimestamp(decision.decidedAt));
}

export function isRiskStateResponse(value: unknown): value is RiskStateResponse {
  if (!isRecord(value) || !isText(value.contractVersion) || !isText(value.parametersVersion)
    || !isText(value.sessionId) || !isInteger(value.tick) || !isTimestamp(value.generatedAt)
    || !isRecord(value.strategy) || !isText(value.strategy.id) || !isText(value.strategy.version)
    || !(value.shadowStrategy === null || (isRecord(value.shadowStrategy) && isText(value.shadowStrategy.id) && isText(value.shadowStrategy.version)))
    || !isRecord(value.telemetry) || !isText(value.telemetry.status) || !isNumber(value.telemetry.ageMinutes)
    || !Array.isArray(value.gates) || !value.gates.every(isRiskAssessment)
    || !isRecord(value.alerts) || !Array.isArray(value.alerts.open) || !value.alerts.open.every(isRiskAlert)
    || !Array.isArray(value.alerts.recentlyClosed) || !value.alerts.recentlyClosed.every(isRiskAlert)
    || !isRecord(value.extreme) || typeof value.extreme.active !== "boolean"
    || !Array.isArray(value.extreme.causes) || !value.extreme.causes.every(isRiskCause)
    || !(value.extreme.episode === null || isRiskExtremeEpisode(value.extreme.episode))
    || !isRecord(value.recommendations) || typeof value.recommendations.suspended !== "boolean"
    || typeof value.recommendations.requiresHumanDecision !== "boolean"
    || !isRecord(value.monitor) || !(value.monitor.lastFailureAt === null || isTimestamp(value.monitor.lastFailureAt))
    || !isRecord(value.monitor.log) || !isText(value.monitor.log.mode)) return false;
  const log = value.monitor.log;
  return typeof log.degraded === "boolean" && isInteger(log.records) && isInteger(log.maxRecords) && isInteger(log.droppedRecords);
}
