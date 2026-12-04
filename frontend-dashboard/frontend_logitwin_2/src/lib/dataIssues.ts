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
  vbak_header: "Pedidos",
  lips_items: "Entregas",
  vekp_units: "Contêineres",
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

const FIELD_LABELS: Record<string, string> = {
  vbeln: "Pedido", kunnr: "Cliente", vstel: "Doca", waerk: "Moeda", erdat: "Data de criação",
  vbeln_delivery: "Entrega", vgbel_order: "Pedido de origem", matnr: "Material", meins: "Unidade de medida",
  werks: "Unidade", lgort: "Local de armazenamento", exidv: "Contêiner", vhilm: "Tipo de contêiner",
  gewei: "Unidade de peso", lfimg: "Quantidade da entrega", brgew: "Peso bruto da carga",
  contractVersion: "Versão do contrato", eventType: "Tipo de evento", sequence: "Sequência", eventId: "Identificador do evento",
  occurredAt: "Horário da ocorrência", emittedAt: "Horário de emissão", scenario: "Cenário", gateId: "Doca",
  queueSize: "Fila", riskScore: "Pontuação de risco", riskLevel: "Nível de risco", visitId: "Visita",
  unitId: "Unidade", orderId: "Pedido", deliveryId: "Entrega", material: "Material", containerId: "Contêiner",
  weight: "Peso", weightUnit: "Unidade de peso", waitMinutes: "Tempo de espera", details: "Detalhes",
};

export function fieldLabel(fields: string): string {
  return fields.split(",").map(key => FIELD_LABELS[key] ?? TABLE_LABELS[key] ?? "Campo do registro").join(", ");
}

export function validationMessage(message: string): string {
  if (message.startsWith("eventType é obrigatório")) return "Informe um tipo de evento aceito.";
  if (message.startsWith("gateId é obrigatório")) return "Informe uma doca cadastrada.";
  if (message.startsWith("occurredAt deve ser")) return "Informe o horário da ocorrência em UTC, com milissegundos.";
  const [field, reason] = message.split(": ", 2);
  const label = FIELD_LABELS[field];
  const text = label && reason ? `${label}: ${reason}` : message;
  return text.replace(/Timestamp/g, "Horário").replace(/Gate inválido/g, "Doca inválida")
    .replace(/no reset/g, "ao reiniciar").replace(/YYYY-MM-DD/g, "ano-mês-dia");
}

export const typeLabel = (type: string) => TYPE_LABELS[type] ?? "Outro tipo de inconsistência";
export const tableLabel = (table: string) => TABLE_LABELS[table] ?? "Outra tabela";

export function entityLabel(issue: Pick<DataIssue, "entity">): string {
  const { recordId, index, field } = issue.entity;
  const record = recordId ?? (index !== null ? `linha ${index + 1}` : "sem identificador");
  return field ? `${record} · ${fieldLabel(field)}` : record;
}

export function formatRecifeDateTime(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: DISPLAY_TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
}
