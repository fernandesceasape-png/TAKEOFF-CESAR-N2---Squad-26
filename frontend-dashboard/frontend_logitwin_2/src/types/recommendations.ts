// Contrato da P8 (GET /recommendations). Ver documentacao/api-contracts/recommendations-v1.md.
export type RecommendationAction = "accept" | "ignore" | "reject" | "change" | "another";
export type RecommendationOutcome = "completed" | "not_applied" | "unsuccessful";

// Entradas usadas pela regra (peso, material, local, risco...). Os valores variam por tipo de grupo.
export type RecommendationInputs = Record<string, unknown>;

export interface RecommendationOption {
  resource: string;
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
