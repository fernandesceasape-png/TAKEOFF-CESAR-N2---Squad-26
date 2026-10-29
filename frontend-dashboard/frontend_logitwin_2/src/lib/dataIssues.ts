import type { DataIssue, DataIssueFilters, IssueOriginKind, IssueSeverity } from "../types/dataIssues";

export const EMPTY_DATA_ISSUE_FILTERS: DataIssueFilters = {
  fromDay: "", toDay: "", type: "", severity: "", table: "", recordId: "", origin: "",
};

// Operação em Suape: grava em UTC e exibe em America/Recife (UTC−3 fixo, sem horário de verão).
export const DISPLAY_TIME_ZONE = "America/Recife";
const RECIFE_OFFSET_HOURS = 3;

// Dia civil de Recife → intervalo UTC inclusivo aceito pela API.
export function recifeDayRange(day: string): { from: string; to: string } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  const [year, month, date] = match.slice(1).map(Number);
  const start = new Date(Date.UTC(year, month - 1, date, RECIFE_OFFSET_HOURS));
  // Rejeita datas inexistentes (ex.: 31/02), que o Date.UTC rolaria para o mês seguinte.
  if (start.getUTCMonth() !== month - 1 || start.getUTCDate() !== date) return null;
  const end = new Date(Date.UTC(year, month - 1, date + 1, RECIFE_OFFSET_HOURS) - 1);
  return { from: start.toISOString(), to: end.toISOString() };
}

// Monta a query string; filtro vazio não vai para a URL. Período inválido não chega à API.
export function buildDataIssuesQuery(filters: DataIssueFilters): { query: string; error: string | null } {
  const params = new URLSearchParams();
  const from = filters.fromDay ? recifeDayRange(filters.fromDay) : null;
  const to = filters.toDay ? recifeDayRange(filters.toDay) : null;
  if ((filters.fromDay && !from) || (filters.toDay && !to)) return { query: "", error: "Data inválida no período." };
  if (from && to && from.from > to.to) return { query: "", error: "A data inicial deve ser anterior ou igual à final." };
  if (from) params.set("from", from.from);
  if (to) params.set("to", to.to);
  for (const key of ["type", "severity", "table", "origin", "status"] as const) if (filters[key]) params.set(key, filters[key]);
  const recordId = filters.recordId.trim();
  if (recordId) params.set("recordId", recordId);
  return { query: params.toString(), error: null };
}

export function hasActiveFilters(filters: DataIssueFilters): boolean {
  return Object.values(filters).some(value => value.trim() !== "");
}

export const SEVERITY_LABELS: Record<IssueSeverity, string> = { high: "Alta", medium: "Média", low: "Baixa" };

export const ORIGIN_LABELS: Record<IssueOriginKind, string> = {
  source_audit: "Auditoria da fonte SAP",
  telemetry_rejected: "Telemetria recusada",
  telemetry_duplicate: "Telemetria duplicada",
  event_validation: "Validação de evento",
};

const TABLE_LABELS: Record<string, string> = {
  vbak_header: "Pedidos (VBAK)",
  lips_items: "Entregas (LIPS)",
  vekp_units: "Contêineres (VEKP)",
  telemetry_events: "Telemetria",
  simulation_events: "Eventos da simulação",
};

const TYPE_LABELS: Record<string, string> = {
  OVER_CAPACITY: "Acima da capacidade",
  INVALID_REFERENCE: "Referência inválida",
  AMBIGUOUS_ASSOCIATION: "Associação ambígua",
  DUPLICATE_ID: "Identificador duplicado",
  UNKNOWN_LOCATION: "Local desconhecido",
  UNKNOWN_CONTAINER_TYPE: "Tipo de contêiner desconhecido",
  UNSUPPORTED_UNIT: "Unidade não suportada",
  UNSUPPORTED_CURRENCY: "Moeda não suportada",
  MISSING_VALUE: "Campo ausente",
  NULL_VALUE: "Campo nulo",
  EMPTY_VALUE: "Campo vazio",
  ZERO_WEIGHT: "Peso zero",
  INVALID_TYPE: "Tipo de dado inválido",
  INVALID_NUMBER: "Número inválido",
  INVALID_DATE: "Data inválida",
  INVALID_RECORD: "Registro inválido",
  INVALID_SOURCE: "Fonte inválida",
  INVALID_TELEMETRY: "Telemetria inválida",
  DUPLICATE_EVENT: "Evento duplicado",
  INVALID_EVENT: "Evento inválido",
};

// Código desconhecido aparece como veio: o analista ainda consegue pesquisá-lo.
export const typeLabel = (type: string) => TYPE_LABELS[type] ?? type;
export const tableLabel = (table: string) => TABLE_LABELS[table] ?? table;

export function entityLabel(issue: Pick<DataIssue, "entity">): string {
  const { recordId, index, field } = issue.entity;
  const record = recordId ?? (index !== null ? `linha ${index + 1}` : "sem identificador");
  return field ? `${record} · ${field}` : record;
}

export function formatRecifeDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: DISPLAY_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}
