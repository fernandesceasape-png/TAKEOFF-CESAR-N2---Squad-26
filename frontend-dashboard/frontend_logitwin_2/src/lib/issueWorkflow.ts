import type { DataIssue, DataIssuesResponse, IssueStatus } from "../types/dataIssues";

export const STATUS_LABELS: Record<IssueStatus, string> = { open: "Aberta", analyzed: "Analisada", resolved: "Resolvida" };
export function availableIssueActions(status: IssueStatus): IssueActionDraft["action"][] {
  return status === "resolved" ? ["reopen"] : status === "analyzed" ? ["analyze", "resolve", "reopen"] : ["analyze", "resolve"];
}
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(text);
const nullableText = (v: unknown) => v === null || typeof v === "string";
const timestamp = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}T.*Z$/.test(v) && Number.isFinite(Date.parse(v));
const status = (v: unknown) => typeof v === "string" && Object.hasOwn(STATUS_LABELS, v);
const count = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 0;

export function isDataIssue(v: unknown): v is DataIssue {
  if (!object(v) || !text(v.issueId) || !text(v.type) || !["high", "medium", "low"].includes(String(v.severity))
    || !status(v.status) || !count(v.version) || Number(v.version) < 1 || !count(v.occurrences) || Number(v.occurrences) < 1
    || !timestamp(v.firstDetectedAt) || !timestamp(v.lastDetectedAt) || !text(v.reason)
    || !(v.details === null || strings(v.details)) || !object(v.entity) || !text(v.entity.table)
    || !nullableText(v.entity.recordId) || !nullableText(v.entity.field) || !(v.entity.index === null || count(v.entity.index))
    || !object(v.origin) || !["source_audit", "telemetry_rejected", "telemetry_duplicate", "event_validation"].includes(String(v.origin.kind))
    || !text(v.origin.source) || !nullableText(v.origin.eventId) || !object(v.impact)
    || !strings(v.impact.blockedOperations) || !text(v.impact.description) || !Array.isArray(v.history)) return false;
  let previous = "open";
  for (const entry of v.history) {
    if (!object(entry) || !["analyze", "resolve", "reopen"].includes(String(entry.action))
      || !text(entry.author) || !text(entry.analysis) || !timestamp(entry.at)
      || entry.fromStatus !== previous || !status(entry.toStatus)) return false;
    if (entry.action === "resolve" && (!text(entry.resolution) || !object(entry.sourceCorrection)
      || !text(entry.sourceCorrection.reference) || !text(entry.sourceCorrection.description))) return false;
    const next = { analyze: "analyzed", resolve: "resolved", reopen: "open" }[entry.action as string];
    if (entry.toStatus !== next) return false;
    previous = String(entry.toStatus);
  }
  return v.status === previous;
}

export function isDataIssuesResponse(v: unknown): v is DataIssuesResponse {
  return object(v) && v.contractVersion === "1.0.0" && timestamp(v.generatedAt)
    && count(v.total) && count(v.matched) && count(v.count)
    && object(v.summary) && ["high", "medium", "low"].every(k => count((v.summary as Record<string, unknown>)[k]))
    && object(v.options) && ["types", "severities", "tables", "origins"].every(k => strings((v.options as Record<string, unknown>)[k]))
    && object(v.registry) && ["persistent", "memory", "degraded"].includes(String(v.registry.status)) && typeof v.registry.writable === "boolean"
    && Array.isArray(v.value) && v.value.every(isDataIssue) && v.count === v.value.length;
}

export interface IssueActionDraft {
  action: "analyze" | "resolve" | "reopen";
  author: string; analysis: string; resolution: string; reference: string; correction: string;
}
export function buildIssueAction(draft: IssueActionDraft, version: number) {
  const author = draft.author.trim(), analysis = draft.analysis.trim();
  if (!author || author.length > 120 || !analysis || analysis.length > 2000) return { body: null, error: "Informe o responsável e a análise dentro dos limites indicados." };
  const sourceCorrection = { reference: draft.reference.trim(), description: draft.correction.trim() };
  if (draft.action === "resolve" && (!draft.resolution.trim() || draft.resolution.length > 2000
    || !sourceCorrection.reference || sourceCorrection.reference.length > 300 || !sourceCorrection.description || sourceCorrection.description.length > 2000)) {
    return { body: null, error: "Informe a resolução, a referência e a descrição da correção aplicada na fonte." };
  }
  return { error: null, body: { action: draft.action, author, analysis, expectedVersion: version,
    ...(draft.action === "resolve" && { resolution: draft.resolution.trim(), sourceCorrection }) } };
}

export function issueActionError(statusCode: number): string {
  if (statusCode === 409) return "A ficha mudou ou a ação não é válida para o status atual. Atualize, confira o histórico e tente novamente.";
  if (statusCode === 400) return "Confira os campos obrigatórios e os limites do formulário.";
  if (statusCode === 404) return "A ficha não foi encontrada. Atualize a consulta.";
  if (statusCode === 403) return "Esta origem não tem permissão para registrar ações.";
  return "Não foi possível confirmar se a ação foi gravada. Atualize e confira o histórico antes de tentar novamente.";
}

export function prepareIssueAction(draft: IssueActionDraft, base: Pick<DataIssue, "version" | "status">, latest: DataIssue) {
  if (base.version !== latest.version || base.status !== latest.status) return { body: null, error: "A ficha mudou durante a edição. Confira o histórico e revise a ação antes de continuar." };
  return buildIssueAction({ ...draft, action: base.status === "resolved" ? "reopen" : draft.action }, base.version);
}

// Só mensagens geradas pelo fluxo chegam ao operador; erros de rede/parser são genéricos.
export async function submitIssueAction(issueId: string, payload: unknown, fetcher: typeof fetch = fetch) {
  try {
    const response = await fetcher(`/api/data-issues/${encodeURIComponent(issueId)}/actions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return { issue: null, error: issueActionError(response.status), conflict: response.status === 409 };
    const body: unknown = await response.json();
    if (!isDataIssue(body)) return { issue: null, error: issueActionError(503), conflict: false };
    return { issue: body, error: null, conflict: false };
  } catch { return { issue: null, error: issueActionError(503), conflict: false }; }
}
