// P5 / H4 — registro de inconsistências (contrato: documentacao/api-contracts/data-issues-v1.md)

export type IssueSeverity = "high" | "medium" | "low";
export type IssueOriginKind = "source_audit" | "telemetry_rejected" | "telemetry_duplicate" | "event_validation";

export interface DataIssue {
  issueId: string;
  type: string;
  severity: IssueSeverity;
  entity: { table: string; recordId: string | null; index: number | null; field: string | null };
  origin: { kind: IssueOriginKind; source: string; eventId: string | null };
  reason: string;
  details: string[] | null;
  impact: { blockedOperations: string[]; description: string };
  firstDetectedAt: string;
  lastDetectedAt: string;
  occurrences: number;
  status: "open";
}

export interface DataIssuesResponse {
  contractVersion: string;
  generatedAt: string;
  total: number;
  matched: number;
  count: number;
  summary: Record<IssueSeverity, number>;
  options: { types: string[]; severities: IssueSeverity[]; tables: string[]; origins: IssueOriginKind[] };
  value: DataIssue[];
}

// Filtros como o painel os guarda: período em dias de Recife ("YYYY-MM-DD"), o resto como na API.
export interface DataIssueFilters {
  fromDay: string;
  toDay: string;
  type: string;
  severity: string;
  table: string;
  recordId: string;
  origin: string;
}
