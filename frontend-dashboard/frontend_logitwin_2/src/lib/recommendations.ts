import type {
  RecommendationAction,
  RecommendationDecision,
  RecommendationGroup,
  RecommendationOption,
  RecommendationOutcome,
  RecommendationView,
} from "../types/recommendations";

// Mantém o módulo testável diretamente pelo Node (sem resolução de alias do Next).
const ACTIONS: readonly RecommendationAction[] = ["accept", "ignore", "reject", "change", "another"];
const OUTCOMES: readonly RecommendationOutcome[] = ["completed", "not_applied", "unsuccessful"];

export type RecommendationWarningKind = "incomplete" | "loading" | "unavailable" | "allocation" | "other";

export interface RecommendationWarningGroups {
  incomplete: string[];
  loading: string[];
  unavailable: string[];
  allocation: string[];
  other: string[];
}

// A API manda os avisos como texto operacional. A classificação serve só para a tela
// separar o que exige alerta do que é conferência pendente; nenhuma regra de peso é refeita aqui.
const WARNING_PATTERNS: ReadonlyArray<readonly [RecommendationWarningKind, RegExp]> = [
  // O alerta de divergência de peso tem precedência se uma mensagem combinar os dois sinais.
  ["incomplete", /poss[ií]vel carga incompleta/i],
  ["loading", /etapa incompleta/i],
  ["unavailable", /confer[êe]ncia indispon[íi]vel/i],
  ["allocation", /sem confirma[çc][ãa]o de carregamento/i],
];

// A tradução é apenas visual. Identificadores de recursos e decisões seguem intactos na API.
export function recommendationText(text: string): string {
  return text
    .replace(/quarentena(?: P2| \(P2\))/gi, "quarentena")
    .replace(/decisões da P8(?: nesta sessão)?/gi, "decisões desta sessão")
    .replace(/GATE_(\d+)/g, "Doca $1")
    .replace(/Entrega em loading/g, "Entrega em carregamento")
    .replace(/Entrega em completed/g, "Entrega liberada")
    .replace(/fora do grid/g, "fora da grade");
}

export function recommendationWarningKind(message: string): RecommendationWarningKind {
  const rule = WARNING_PATTERNS.find(([, pattern]) => pattern.test(message));
  return rule ? rule[0] : "other";
}

export function groupRecommendationWarnings(warnings: readonly string[]): RecommendationWarningGroups {
  const groups: RecommendationWarningGroups = { incomplete: [], loading: [], unavailable: [], allocation: [], other: [] };
  for (const warning of warnings) groups[recommendationWarningKind(warning)].push(warning);
  return groups;
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTimestamp = (value: unknown) => isText(value) && Number.isFinite(Date.parse(value));
const isAction = (value: unknown): value is RecommendationAction => ACTIONS.includes(value as RecommendationAction);
const isOutcome = (value: unknown): value is RecommendationOutcome => OUTCOMES.includes(value as RecommendationOutcome);
const isTextList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

// A API acrescenta campos próprios (distância, ocupação) às opções; só os que a tela lê são exigidos.
const isOption = (value: unknown): value is RecommendationOption => isRecord(value) && isText(value.resource) && isText(value.reason);
const isOptionList = (value: unknown): value is RecommendationOption[] => Array.isArray(value) && value.every(isOption);

function isGroup(value: unknown): value is RecommendationGroup {
  return isRecord(value) && isText(value.id) && isText(value.label) && isText(value.version)
    && (value.reason === null || isText(value.reason))
    && (value.inputs === undefined || isRecord(value.inputs))
    && isOptionList(value.options);
}

// Registros antigos podem não ter estratégia, entradas, alternativas ou confiança; o resto é obrigatório.
function isDecision(value: unknown): value is RecommendationDecision {
  return isRecord(value) && isText(value.id) && isText(value.sessionId) && isText(value.subject) && isText(value.selected)
    && isAction(value.action) && (value.outcome === null || isOutcome(value.outcome)) && isTimestamp(value.at)
    && (value.strategy === undefined || isText(value.strategy))
    && (value.inputs === undefined || isRecord(value.inputs))
    && (value.alternatives === undefined || isOptionList(value.alternatives))
    && (value.confidence === undefined || isText(value.confidence));
}

export function isRecommendationView(value: unknown): value is RecommendationView {
  return isRecord(value) && isText(value.sessionId) && isText(value.confidence)
    && (value.strategy === undefined || isText(value.strategy))
    && (value.blocked === null || isText(value.blocked))
    && Array.isArray(value.groups) && value.groups.every(isGroup)
    && isTextList(value.warnings)
    && Array.isArray(value.history) && value.history.every(isDecision);
}
