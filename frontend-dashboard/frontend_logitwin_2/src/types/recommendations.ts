// Contrato da P8 (GET /recommendations). Ver documentacao/api-contracts/recommendations-v1.md.
export type RecommendationAction = "accept" | "ignore" | "reject" | "change" | "another";
export type RecommendationOutcome = "completed" | "not_applied" | "unsuccessful";

// Entradas usadas pela regra (peso, material, local, risco...). Os valores variam por tipo de grupo.
export type RecommendationInputs = Record<string, unknown>;

// P10: quanto da carga vai para cada contêiner.
export interface RecommendationAllocation {
  resource: string;
  quantityTon: number;
}

// Opções de contêiner trazem id, split e allocations (P10); as de doca, só resource e reason.
export interface RecommendationOption {
  id?: string;
  resource: string;
  split?: boolean;
  allocations?: RecommendationAllocation[];
  reason: string;
}

export interface RecommendationGroup {
  id: string;
  label: string;
  reason: string | null;
  version: string;
  inputs?: RecommendationInputs;
  options: RecommendationOption[];
}

export interface RecommendationDecision {
  id: string;
  sessionId: string;
  subject: string;
  selected: string;
  // P10: contêineres reservados pela decisão; um plano dividido reserva todos. Registros antigos não têm.
  resources?: string[];
  action: RecommendationAction;
  outcome: RecommendationOutcome | null;
  at: string;
  strategy?: string;
  inputs?: RecommendationInputs;
  alternatives?: RecommendationOption[];
  confidence?: string;
}

export interface RecommendationView {
  sessionId: string;
  strategy?: string;
  blocked: string | null;
  confidence: string;
  groups: RecommendationGroup[];
  warnings: string[];
  history: RecommendationDecision[];
}
