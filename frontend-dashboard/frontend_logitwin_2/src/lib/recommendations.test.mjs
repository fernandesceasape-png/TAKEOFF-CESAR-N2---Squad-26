import assert from "node:assert/strict";
import test from "node:test";

const lib = await import("./recommendations.ts");

const minimal = (overrides = {}) => ({
  sessionId: "session-1", confidence: "Regra determinística; probabilidade não calibrada.",
  blocked: null, groups: [], warnings: [], history: [],
  ...overrides,
});

// Formato idêntico ao que buildRecommendations + workflow.list() devolvem (opções com distância/ocupação extras).
const deliveryGroup = (overrides = {}) => ({
  id: "delivery:0080099901", label: "Alocação da entrega 0080099901", version: "ae9b9783",
  inputs: { weight: 18.2, material: "FERRO_FUNDIDO_CINZENTO", location: "PATIO_B1" },
  options: [
    { resource: "CNT-01", distance: 3.2, reason: "21.0 t livres; mesmo material e unidade; deslocamento de 3.2 unidades." },
    { resource: "CNT-02", distance: 5, reason: "19.5 t livres; mesmo material e unidade; deslocamento de 5.0 unidades." },
  ],
  reason: null,
  ...overrides,
});
const visitGroup = () => ({
  id: "visit:V-7", label: "Redirecionar V-7 de GATE_01", version: "bb21",
  inputs: { delivery: "0080099902", origin: "GATE_01", risk: "high", forecast: false },
  options: [{ resource: "GATE_03", occupancy: 0, distance: 4, reason: "Doca disponível; fila de 0; deslocamento simulado de 4 unidades." }],
  reason: null,
});
const constrainedGroup = () => ({
  id: "delivery:0080099903", label: "Alocação da entrega 0080099903", version: "cc33", inputs: {}, options: [],
  reason: "Sem contêiner disponível e compatível com peso, material, unidade e local.",
});
const decision = (overrides = {}) => ({
  id: "6f1c0b52-2d1e-4a52-9e5c-0f4d1d7a9a10", sessionId: "session-1", subject: "delivery:0080099901", action: "accept",
  selected: "CNT-01", strategy: "h3-regras-v1", inputs: { weight: 18.2, material: "FERRO_FUNDIDO_CINZENTO", location: "PATIO_B1" },
  alternatives: [{ resource: "CNT-01", reason: "21.0 t livres." }], confidence: "Regra determinística; probabilidade não calibrada.",
  version: "ae9b9783", at: "2026-11-19T10:00:00.000Z", outcome: null,
  ...overrides,
});

test("aceita o payload mínimo válido, com e sem strategy", () => {
  assert.equal(lib.isRecommendationView(minimal()), true);
  assert.equal(lib.isRecommendationView(minimal({ strategy: "h3-regras-v1" })), true);
  assert.equal(lib.isRecommendationView(minimal({ blocked: "Recomendações suspensas por cenário extremo." })), true);
});

test("aceita a resposta completa: grupos com e sem alternativa, avisos e histórico de várias sessões", () => {
  const view = minimal({
    strategy: "h3-regras-v1",
    groups: [deliveryGroup(), visitGroup(), constrainedGroup()],
    warnings: ["CNT-09: possível carga incompleta. Conferir antes da saída."],
    history: [
      decision({ outcome: "completed", observedAt: "2026-11-19T10:05:00.000Z" }),
      decision({ id: "2", sessionId: "session-0", action: "another", outcome: null }),
      decision({ id: "3", action: "change", selected: "CNT-02", outcome: "unsuccessful" }),
    ],
  });
  assert.equal(lib.isRecommendationView(view), true);
});

test("aceita registros antigos do histórico sem estratégia, entradas, alternativas e confiança", () => {
  const { strategy, inputs, alternatives, confidence, ...legacy } = decision();
  assert.equal(lib.isRecommendationView(minimal({ history: [legacy] })), true);
});

test("aceita grupo sem inputs (campo opcional)", () => {
  const { inputs, ...semInputs } = deliveryGroup();
  assert.equal(lib.isRecommendationView(minimal({ groups: [semInputs] })), true);
});

test("recusa o que não é um objeto de resposta", () => {
  for (const value of [undefined, null, "", "texto", 42, true, [], [minimal()]]) {
    assert.equal(lib.isRecommendationView(value), false, `deveria recusar ${JSON.stringify(value)}`);
  }
});

test("recusa campos obrigatórios ausentes ou do tipo errado no topo da resposta", () => {
  const { groups, ...semGroups } = minimal();
  const { history, ...semHistory } = minimal();
  const { warnings, ...semWarnings } = minimal();
  const { blocked, ...semBlocked } = minimal();
  const { sessionId, ...semSessionId } = minimal();
  const { confidence, ...semConfidence } = minimal();
  const cases = {
    "sem groups": semGroups,
    "groups null": minimal({ groups: null }),
    "groups objeto, não lista": minimal({ groups: {} }),
    "sem history": semHistory,
    "history objeto, não lista": minimal({ history: { 0: decision() } }),
    "history texto": minimal({ history: "[]" }),
    "sem warnings": semWarnings,
    "warnings com item que não é texto": minimal({ warnings: ["ok", 3] }),
    "warnings texto": minimal({ warnings: "aviso" }),
    "sem blocked": semBlocked,
    "blocked número": minimal({ blocked: 1 }),
    "sem sessionId": semSessionId,
    "sessionId número": minimal({ sessionId: 10 }),
    "sem confidence": semConfidence,
    "confidence objeto": minimal({ confidence: { value: 0.8 } }),
    "strategy número": minimal({ strategy: 1 }),
    "strategy null": minimal({ strategy: null }),
  };
  for (const [name, payload] of Object.entries(cases)) {
    assert.equal(lib.isRecommendationView(payload), false, name);
  }
});

test("recusa grupo malformado, mesmo com o resto da resposta válido", () => {
  const { options, ...semOptions } = deliveryGroup();
  const { version, ...semVersion } = deliveryGroup();
  const cases = {
    "grupo null": [null],
    "grupo texto": ["delivery:1"],
    "grupo sem options": [semOptions],
    "options objeto, não lista": [deliveryGroup({ options: {} })],
    "opção sem resource": [deliveryGroup({ options: [{ reason: "x" }] })],
    "opção sem reason": [deliveryGroup({ options: [{ resource: "CNT-01" }] })],
    "opção texto": [deliveryGroup({ options: ["CNT-01"] })],
    "grupo sem version": [semVersion],
    "grupo sem id": [deliveryGroup({ id: undefined })],
    "grupo sem label": [deliveryGroup({ label: 5 })],
    "reason ausente": [deliveryGroup({ reason: undefined })],
    "reason número": [deliveryGroup({ reason: 0 })],
    "inputs lista": [deliveryGroup({ inputs: ["weight"] })],
    "inputs texto": [deliveryGroup({ inputs: "weight" })],
    "inputs null": [deliveryGroup({ inputs: null })],
    "um grupo ruim entre bons": [deliveryGroup(), visitGroup(), { ...constrainedGroup(), options: null }],
  };
  for (const [name, groups] of Object.entries(cases)) {
    assert.equal(lib.isRecommendationView(minimal({ groups })), false, name);
  }
});

test("recusa registro de histórico malformado: ação ou resultado desconhecido, campos ausentes", () => {
  const { id, ...semId } = decision();
  const { at, ...semAt } = decision();
  const cases = {
    "ação desconhecida": decision({ action: "approve" }),
    "ação ausente": decision({ action: undefined }),
    "ação em maiúsculas": decision({ action: "ACCEPT" }),
    "resultado desconhecido": decision({ outcome: "done" }),
    "resultado ausente": decision({ outcome: undefined }),
    "sem id": semId,
    "sessionId número": decision({ sessionId: 1 }),
    "subject ausente": decision({ subject: undefined }),
    "selected ausente": decision({ selected: undefined }),
    "sem at": semAt,
    "at inválido": decision({ at: "ontem" }),
    "registro null": null,
    "registro texto": "accept",
    "strategy número": decision({ strategy: 2 }),
    "confidence número": decision({ confidence: 0.9 }),
    "inputs lista": decision({ inputs: [] }),
    "alternatives objeto": decision({ alternatives: {} }),
    "alternatives com item sem resource": decision({ alternatives: [{ reason: "x" }] }),
  };
  for (const [name, row] of Object.entries(cases)) {
    assert.equal(lib.isRecommendationView(minimal({ history: [row] })), false, name);
  }
  // Um registro ruim invalida a consulta inteira: o painel não deve renderizar histórico parcial.
  assert.equal(lib.isRecommendationView(minimal({ history: [decision(), decision({ action: "approve" })] })), false);
});

test("aceita todas as ações e resultados que a API define", () => {
  for (const action of ["accept", "ignore", "reject", "change", "another"]) {
    assert.equal(lib.isRecommendationView(minimal({ history: [decision({ action })] })), true, action);
  }
  for (const outcome of [null, "completed", "not_applied", "unsuccessful"]) {
    assert.equal(lib.isRecommendationView(minimal({ history: [decision({ outcome })] })), true, String(outcome));
  }
});

test("resposta de erro da API (corpo sem o formato da view) é recusada, não renderizada", () => {
  assert.equal(lib.isRecommendationView({ error: "Histórico indisponível." }), false);
  assert.equal(lib.isRecommendationView({}), false);
});

test("separa carga incompleta, carregamento, indisponível, alocação e avisos desconhecidos", () => {
  const warnings = [
    "CONT_01: possível carga incompleta. Peso bruto da mercadoria (2.0 t) abaixo da quantidade prevista para a entrega (5.0 t). Conferir antes da saída.",
    "CONT_02: conferência indisponível com a carga na doca; revisar os dados antes da saída.",
    "CONT_03: alocação aceita para 0080099901, sem confirmação de carregamento. Conferir antes da saída.",
    "CONT_04: carregamento da entrega 0080099902 em andamento; etapa incompleta. Conferir antes da saída.",
    "Mensagem nova do backend.",
  ];
  const groups = lib.groupRecommendationWarnings(warnings);
  assert.deepEqual(groups.incomplete, [warnings[0]]);
  assert.deepEqual(groups.unavailable, [warnings[1]]);
  assert.deepEqual(groups.allocation, [warnings[2]]);
  assert.deepEqual(groups.loading, [warnings[3]]);
  assert.deepEqual(groups.other, [warnings[4]]);
  assert.deepEqual(lib.groupRecommendationWarnings([]), { incomplete: [], loading: [], unavailable: [], allocation: [], other: [] });
  assert.equal(lib.recommendationWarningKind("possivel carga incompleta"), "incomplete");
  assert.equal(lib.recommendationWarningKind("etapa incompleta"), "loading");
  assert.equal(lib.recommendationWarningKind("conferencia indisponivel"), "unavailable");
  assert.equal(lib.recommendationWarningKind("sem confirmacao de carregamento"), "allocation");
});

// ---------- P10: plano de alocação dividida ----------

// Formato real do backend (h3-regras-v4) para a entrega 0080099921 do dump.
const splitOption = (overrides = {}) => ({
  id: "plan:CONT_100163+CONT_998878", resource: "CONT_998878 + CONT_100163", split: true, distance: 12.4,
  allocations: [{ resource: "CONT_998878", quantityTon: 6.5 }, { resource: "CONT_100163", quantityTon: 0.5 }],
  reason: "Plano dividido: 6,5 t em CONT_998878 e 0,5 t em CONT_100163.",
  ...overrides,
});
const singleOption = (overrides = {}) => ({
  id: "CONT_100132", resource: "CONT_100132", split: false, distance: 3.2,
  allocations: [{ resource: "CONT_100132", quantityTon: 8.75 }],
  reason: "15,3 t livres; mesma unidade; deslocamento de 3.2 unidades.",
  ...overrides,
});
const splitGroup = () => deliveryGroup({ id: "delivery:0080099921", options: [splitOption()],
  inputs: { weight: 7, material: "COBRE_CATODO_GRAU_A", unit: "SUAPE_P1", location: "COFRE_C1" } });

test("aceita plano dividido, opção simples e sugestão de doca na mesma resposta", () => {
  const view = minimal({ groups: [splitGroup(), deliveryGroup({ options: [singleOption()] }), visitGroup()] });
  assert.equal(lib.isRecommendationView(view), true);
});

test("opção de doca sem id, split e allocations continua válida", () => {
  // As opções de doca não ganharam os campos da P10: exigi-los derrubaria o painel inteiro.
  assert.equal(lib.isRecommendationView(minimal({ groups: [visitGroup()] })), true);
});

test("recusa plano dividido malformado", () => {
  const invalid = [
    splitOption({ id: 42 }),
    splitOption({ split: "true" }),
    splitOption({ allocations: [] }),
    splitOption({ allocations: "CONT_998878" }),
    splitOption({ allocations: [{ resource: "CONT_998878", quantityTon: 7 }] }),
    splitOption({ allocations: undefined }),
    splitOption({ allocations: [{ resource: "CONT_998878", quantityTon: 0 }, { resource: "CONT_100163", quantityTon: 7 }] }),
    splitOption({ allocations: [{ resource: "CONT_998878", quantityTon: -1 }, { resource: "CONT_100163", quantityTon: 8 }] }),
    splitOption({ allocations: [{ resource: "CONT_998878", quantityTon: "6.5" }, { resource: "CONT_100163", quantityTon: 0.5 }] }),
    splitOption({ allocations: [{ quantityTon: 6.5 }, { resource: "CONT_100163", quantityTon: 0.5 }] }),
  ];
  for (const option of invalid) {
    assert.equal(lib.isRecommendationView(minimal({ groups: [deliveryGroup({ options: [option] })] })), false, JSON.stringify(option));
  }
});

test("histórico aceita decisão com resources (plano) e registro antigo sem resources", () => {
  const plan = decision({ selected: "plan:CONT_100163+CONT_998878", resources: ["CONT_998878", "CONT_100163"], alternatives: [splitOption()] });
  const { resources, ...legacy } = plan;
  assert.equal(lib.isRecommendationView(minimal({ history: [plan, legacy] })), true);
  assert.equal(lib.isRecommendationView(minimal({ history: [decision({ resources: "CONT_998878" })] })), false);
  assert.equal(lib.isRecommendationView(minimal({ history: [decision({ resources: [1] })] })), false);
});

test("id enviado na decisão segue a regra do backend: id da opção, ou o recurso na doca", () => {
  assert.equal(lib.optionId(splitOption()), "plan:CONT_100163+CONT_998878");
  assert.equal(lib.optionId(singleOption()), "CONT_100132");
  assert.equal(lib.optionId(visitGroup().options[0]), "GATE_03");
});

test("identifica o plano dividido", () => {
  assert.equal(lib.isSplitPlan(splitOption()), true);
  assert.equal(lib.isSplitPlan(singleOption()), false);
  assert.equal(lib.isSplitPlan(visitGroup().options[0]), false);
});

test("total do plano em milésimos de tonelada, sem erro de arredondamento", () => {
  assert.equal(lib.planTotalTon(splitOption()), 7);
  const decimals = splitOption({ allocations: [{ resource: "A", quantityTon: 0.1 }, { resource: "B", quantityTon: 0.2 }] });
  assert.equal(lib.planTotalTon(decimals), 0.3);
  assert.equal(lib.planTotalTon(visitGroup().options[0]), null);
});

test("toneladas em pt-BR, de 1 a 3 casas", () => {
  assert.equal(lib.formatTon(6.5), "6,5 t");
  assert.equal(lib.formatTon(7), "7,0 t");
  assert.equal(lib.formatTon(0.125), "0,125 t");
  assert.equal(lib.formatTon(12), "12,0 t");
});

test("descreve o plano com cada contêiner e o total", () => {
  assert.equal(lib.describePlan(splitOption()), "Plano dividido: 6,5 t em CONT_998878 + 0,5 t em CONT_100163 — total 7,0 t.");
  const three = splitOption({ allocations: [
    { resource: "CONT_A", quantityTon: 4 }, { resource: "CONT_B", quantityTon: 8 }, { resource: "CONT_C", quantityTon: 0.25 },
  ] });
  assert.equal(lib.describePlan(three), "Plano dividido: 4,0 t em CONT_A + 8,0 t em CONT_B + 0,25 t em CONT_C — total 12,25 t.");
  assert.equal(lib.describePlan(singleOption()), null);
  assert.equal(lib.describePlan(visitGroup().options[0]), null);
});

test("contêineres de uma decisão: todos do plano, ou o selected no registro antigo", () => {
  assert.deepEqual(lib.decisionResources(decision({ selected: "plan:CONT_100163+CONT_998878", resources: ["CONT_998878", "CONT_100163"] })),
    ["CONT_998878", "CONT_100163"]);
  assert.deepEqual(lib.decisionResources(decision({ selected: "CNT-01" })), ["CNT-01"]);
  assert.deepEqual(lib.decisionResources(decision({ selected: "CNT-01", resources: [] })), ["CNT-01"]);
});
