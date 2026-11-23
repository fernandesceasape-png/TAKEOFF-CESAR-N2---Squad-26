const simulation = require('./simulationService');
const monitor = require('./riskMonitorService');
const decisionLog = require('./riskDecisionLogService');
const { parameters } = require('./riskParametersService');
const { REFERENCE_STRATEGY, classifyLead } = require('./riskReferenceService');
const { FORECAST_CAUSE, createAlertTracker } = require('./riskAlertService');

// P7: demonstração da antecedência e comparação entre o modelo e a referência determinística.
// Os cenários rodam o motor real com seed fixa e sem timer (simulation.runTicks), então a
// mesma versão do código produz sempre os mesmos números. Treino e teste usam seeds,
// gates e cenários diferentes: o modelo nunca vê os cenários em que é avaliado.

const TICKS_PER_SCENARIO = 60;

// Cenários de aceite (teste). Cada um diz o que deve acontecer com o SLA-2.
const ACCEPTANCE_SCENARIOS = Object.freeze([
  {
    id: 'fila-acumulada', seed: 42, arrivalProbability: 0, expectBreach: true,
    description: 'Chegada de 6 cargas de uma vez no GATE_05, doca funcionando.',
    steps: [{ atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_05', size: 6 } }],
  },
  {
    id: 'doca-fora-com-fila', seed: 42, arrivalProbability: 0, expectBreach: true,
    description: 'GATE_02 fica 12 ticks (60 min) fora com 3 cargas na fila.',
    steps: [
      { atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_02', size: 3 } },
      { atTick: 0, stress: { type: 'dock_down', gateId: 'GATE_02', durationTicks: 12 } },
    ],
  },
  {
    id: 'doca-cai-em-operacao', seed: 42, arrivalProbability: 0, expectBreach: true,
    description: 'GATE_03 cai por 14 ticks (70 min) com uma carga em operação e outra na fila.',
    steps: [
      { atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_03', size: 2 } },
      { atTick: 1, stress: { type: 'dock_down', gateId: 'GATE_03', durationTicks: 14 } },
    ],
  },
  {
    id: 'pico-com-fluxo-normal', seed: 42, arrivalProbability: 0.3, expectBreach: true,
    description: 'Fluxo normal (30% de chegada por tick) mais 5 cargas extras no GATE_04.',
    steps: [{ atTick: 2, stress: { type: 'queue_surge', gateId: 'GATE_04', size: 5 } }],
  },
  {
    id: 'controle-fila-curta', seed: 42, arrivalProbability: 0, expectBreach: false,
    description: 'Controle: 2 cargas no GATE_01. Não deve haver estouro nem alerta de antecedência.',
    steps: [{ atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_01', size: 2 } }],
  },
  {
    id: 'controle-doca-volta-cedo', seed: 42, arrivalProbability: 0, expectBreach: false,
    description: 'Controle: GATE_01 fora por 4 ticks (20 min) com 2 cargas. A doca volta a tempo.',
    steps: [
      { atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_01', size: 2 } },
      { atTick: 0, stress: { type: 'dock_down', gateId: 'GATE_01', durationTicks: 4 } },
    ],
  },
]);

// Cenários-limite: mostram onde nenhuma previsão avisa a tempo. Ficam fora do total de aceite,
// mas entram no relatório para a meta não ser lida como garantia.
const LIMIT_SCENARIOS = Object.freeze([
  {
    id: 'limite-doca-cai-tarde', seed: 42, arrivalProbability: 0, expectBreach: true,
    description: 'GATE_02 com 3 cargas; a doca cai no tick 12 (60 min depois), por 12 ticks. A falha não era previsível antes de acontecer.',
    steps: [
      { atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_02', size: 3 } },
      { atTick: 12, stress: { type: 'dock_down', gateId: 'GATE_02', durationTicks: 12 } },
    ],
  },
]);

// Cenários de treino do modelo: outra seed e outros tamanhos, sem repetir os de aceite.
const TRAINING_SCENARIOS = Object.freeze([
  { id: 'treino-fluxo-normal', seed: 7, arrivalProbability: 0.3, steps: [] },
  { id: 'treino-fila-4', seed: 7, arrivalProbability: 0.2, steps: [{ atTick: 3, stress: { type: 'queue_surge', gateId: 'GATE_01', size: 4 } }] },
  { id: 'treino-fila-8', seed: 11, arrivalProbability: 0, steps: [{ atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_03', size: 8 } }] },
  {
    id: 'treino-doca-fora', seed: 13, arrivalProbability: 0.1,
    steps: [
      { atTick: 0, stress: { type: 'queue_surge', gateId: 'GATE_04', size: 3 } },
      { atTick: 2, stress: { type: 'dock_down', gateId: 'GATE_04', durationTicks: 8 } },
    ],
  },
]);

// ---------- Modelo B: regressão linear sobre a visita, treinada nos cenários de treino ----------

const MODEL_FEATURES = Object.freeze(['queueSizeAtArrival', 'weightTons']);

function solveLinearSystem(matrix, vector) {
  const size = vector.length;
  const rows = matrix.map((row, index) => [...row, vector[index]]);
  for (let col = 0; col < size; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < size; row += 1) if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row;
    if (Math.abs(rows[pivot][col]) < 1e-9) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let row = 0; row < size; row += 1) {
      if (row === col) continue;
      const factor = rows[row][col] / rows[col][col];
      for (let k = col; k <= size; k += 1) rows[row][k] -= factor * rows[col][k];
    }
  }
  return rows.map((row, index) => row[size] / row[index]);
}

// Mínimos quadrados: permanência ≈ b0 + b1 × fila na chegada + b2 × peso. Sem solução, usa a média.
function fitStayModel(visits) {
  if (visits.length === 0) throw new Error('sem visitas para treinar o modelo');
  const xs = visits.map(visit => [1, ...MODEL_FEATURES.map(feature => visit[feature])]);
  const ys = visits.map(visit => visit.stayMinutes);
  const size = xs[0].length;
  const xtx = Array.from({ length: size }, (_, i) => Array.from({ length: size }, (_, j) => xs.reduce((sum, x) => sum + x[i] * x[j], 0)));
  const xty = Array.from({ length: size }, (_, i) => xs.reduce((sum, x, row) => sum + x[i] * ys[row], 0));
  const mean = ys.reduce((sum, y) => sum + y, 0) / ys.length;
  const solved = solveLinearSystem(xtx, xty);
  const coefficients = (solved ?? [mean, 0, 0]).map(value => Number(value.toFixed(4)));
  const predict = visit => coefficients[0] + MODEL_FEATURES.reduce((sum, feature, index) => sum + coefficients[index + 1] * visit[feature], 0);
  const mae = ys.reduce((sum, y, index) => sum + Math.abs(y - predict(visits[index])), 0) / ys.length;
  return {
    strategy: { id: 'stay-regression', version: '1.0.0' },
    features: [...MODEL_FEATURES],
    coefficients,
    fallbackToMean: solved === null,
    training: { visits: visits.length, meanStayMinutes: Number(mean.toFixed(2)), maeMinutes: Number(mae.toFixed(2)) },
    predictStay: predict,
  };
}

// Mesma saída da referência (`prediction`), para as duas passarem pelo mesmo alerta e pela mesma métrica.
function modelPrediction(model, visits, { tick, tickMinutes, stayMinutes }) {
  const atRisk = visits
    .map(visit => ({ ...visit, projected: Math.max(model.predictStay(visit), visit.elapsedMinutes) }))
    .filter(visit => visit.projected > stayMinutes);
  if (atRisk.length === 0) return { breachPredicted: false, minutesToBreach: null, predictedBreachTick: null, visitsAtRisk: 0 };
  const elapsed = Math.max(...atRisk.map(visit => visit.elapsedMinutes));
  const minutesToBreach = Math.max(0, stayMinutes - elapsed);
  return {
    breachPredicted: true,
    minutesToBreach,
    predictedBreachTick: tick + Math.ceil(minutesToBreach / tickMinutes),
    leadWindow: classifyLead(minutesToBreach, parameters),
    visitsAtRisk: atRisk.length,
  };
}

// ---------- Execução dos cenários no motor ----------

const toTons = (weight, unit) => (unit === 'TO' ? weight : null);

// P9: falha de telemetria simulada pelo relógio da avaliação. O monitor real usa a mesma regra
// (describeTelemetry): parada há 1 min fica "stale"; parada há 20 min, com o motor ligado, fica "lost".
const FAULT_CLOCK_OFFSET_MINUTES = Object.freeze({ telemetry_stale: 1, telemetry_lost: 20 });

function clockOffsetMinutes(faults, tick) {
  const active = (faults ?? []).filter(fault => tick >= fault.fromTick && tick <= fault.toTick);
  return Math.max(0, ...active.map(fault => FAULT_CLOCK_OFFSET_MINUTES[fault.kind]));
}

// Passos de cenário: estresse do S02 ou telemetria da P3. Um passo recusado (ex.: 409 de doca já
// parada) não interrompe a rodada; o resultado fica registrado para o cenário poder exigi-lo.
function runStep(step) {
  try {
    if (step.stress) {
      simulation.triggerStress(step.stress);
      return { atTick: step.atTick, kind: 'stress', status: 200 };
    }
    const { duplicated } = simulation.ingestTelemetryEvent(step.telemetry);
    return { atTick: step.atTick, kind: 'telemetry', status: duplicated ? 200 : 201, duplicated };
  } catch (error) {
    return { atTick: step.atTick, kind: step.stress ? 'stress' : 'telemetry', status: error.status ?? 500 };
  }
}

function runScenario(scenario, { model = null, ticks = scenario.ticks ?? TICKS_PER_SCENARIO } = {}) {
  decisionLog.initDecisionLog({ persist: false });
  simulation.stopSimulation();
  simulation.updateConfig({ running: false, arrivalProbability: scenario.arrivalProbability, tickMinutes: 5, seed: scenario.seed });
  simulation.resetSimulation();

  const arrivals = new Map();
  const stayMinutes = parameters.stayLimitMinutes;
  const series = { reference: [], model: [] };
  const ticksObserved = [];
  const stepResults = [];
  const unsubscribe = simulation.subscribe(event => {
    if (event.eventType !== simulation.EVENT_TYPES.ARRIVAL) return;
    arrivals.set(event.visitId, { queueSizeAtArrival: event.queueSize, weightTons: toTons(event.weight, event.weightUnit), gateId: event.gateId });
  });
  // O monitor se inscreve primeiro: quando este ouvinte roda, o tick já foi avaliado.
  const unsubscribeTick = simulation.onTick(() => {
    const raw = simulation.getRiskInputs();
    const state = monitor.getRiskState(Date.now() + clockOffsetMinutes(scenario.faults, raw.tick) * 60000);
    // Em cenário extremo o monitor não abre alerta de antecedência novo; a avaliação aplica o mesmo.
    const forecastSuspended = state.extreme.active;
    ticksObserved.push({ tick: raw.tick, telemetry: state.telemetry.status, extreme: forecastSuspended,
      extremeCauses: state.extreme.causes.map(cause => cause.code),
      unavailableGates: state.gates.filter(gate => gate.status === 'unavailable').length });
    for (const gate of state.gates) {
      const base = { gateId: gate.gateId, tick: raw.tick, alertAllowed: gate.alertAllowed, forecastSuspended };
      series.reference.push({ ...base, prediction: gate.prediction });
      if (!model) continue;
      const active = raw.gates.find(item => item.gateId === gate.gateId).activeVisits
        .map(visit => ({ ...arrivals.get(visit.visitId), elapsedMinutes: visit.stayMinutes }))
        .filter(visit => Number.isFinite(visit.weightTons));
      series.model.push({ ...base, prediction: modelPrediction(model, active, { tick: raw.tick, tickMinutes: raw.tickMinutes, stayMinutes }) });
    }
  });

  try {
    const steps = [...scenario.steps].sort((a, b) => a.atTick - b.atTick);
    for (let tick = 0; tick < ticks; tick += 1) {
      for (const step of steps.filter(item => item.atTick === tick)) stepResults.push(runStep(step));
      simulation.runTicks(1);
    }
  } finally {
    unsubscribe();
    unsubscribeTick();
  }

  const sessionId = simulation.getRiskInputs().sessionId;
  const records = kind => decisionLog.queryRecords({ kind, sessionId, limit: 2000 }).records;
  const breaches = records('breach').filter(record => record.result.sla === 'SLA-2')
    .map(record => ({ gateId: record.gateId, tick: record.tick, visitId: record.result.visitId, forecastLeadMinutes: record.result.forecastLeadMinutes }));
  const visits = records('visit_outcome').map(record => ({ ...arrivals.get(record.result.visitId), stayMinutes: record.result.stayMinutes }))
    .filter(visit => Number.isFinite(visit.weightTons));
  return { scenario, sessionId, tickMinutes: 5, series, breaches, visits, ticksObserved, stepResults,
    monitorOutcomes: decisionLog.getComparison({ sessionId }).outcomes };
}

// ---------- Métricas da P1, iguais para as duas estratégias ----------

const rate = (part, total) => (total > 0 ? Number((part / total).toFixed(4)) : null);

// Aplica a mesma regra de alerta do monitor (gatilho de antecedência + persistência) e compara
// com os estouros reais. Um alerta "cobre" um estouro do mesmo gate que acontece entre a abertura
// e o horário previsto (ou o fechamento, o que vier depois) mais a tolerância de 15 min.
function evaluateForecasts(series, breaches, { tickMinutes, params = parameters, withAlerts = false }) {
  const tracker = createAlertTracker({ params });
  for (const entry of series) {
    const assessment = {
      alertAllowed: entry.alertAllowed,
      factors: { wait: null, queue: null, stay: null, gate_unavailable: null },
      confidence: { value: null },
      prediction: entry.prediction,
    };
    tracker.observe(entry.gateId, assessment, entry.tick, tickMinutes, { forecastSuspended: entry.forecastSuspended ?? false });
  }
  const lastTick = series.reduce((max, entry) => Math.max(max, entry.tick), 0);
  const graceTicks = Math.ceil(params.evaluation.falsePositiveGraceMinutes / tickMinutes);
  const alerts = tracker.trackedAlerts().filter(alert => alert.cause === FORECAST_CAUSE).map(alert => ({
    gateId: alert.gateId, openedAtTick: alert.openedAtTick,
    coverUntilTick: Math.max(alert.closedAtTick ?? lastTick, alert.forecast.predictedBreachTick) + graceTicks,
  }));
  const covers = (alert, breach) => alert.gateId === breach.gateId && alert.openedAtTick <= breach.tick && breach.tick <= alert.coverUntilTick;

  const { targets } = params.evaluation;
  const leads = [];
  let falseNegatives = 0;
  for (const breach of breaches) {
    const covering = alerts.filter(alert => covers(alert, breach));
    const lead = covering.length > 0 ? (breach.tick - Math.min(...covering.map(alert => alert.openedAtTick))) * tickMinutes : null;
    if (lead !== null) leads.push(lead);
    if (lead === null || lead < params.evaluation.falseNegativeMinLeadMinutes) falseNegatives += 1;
  }
  // Alerta que ainda pode ser confirmado depois do fim da rodada não conta como falso positivo.
  const settled = alerts.filter(alert => alert.coverUntilTick < lastTick || breaches.some(breach => covers(alert, breach)));
  const falsePositives = settled.filter(alert => !breaches.some(breach => covers(alert, breach))).length;
  const inWindow = leads.filter(lead => lead >= targets.minLeadMinutes && lead <= targets.maxLeadMinutes).length;
  const averageLeadMinutes = leads.length > 0 ? Number((leads.reduce((sum, lead) => sum + lead, 0) / leads.length).toFixed(1)) : null;
  return {
    alerts: alerts.length,
    alertsSettled: settled.length,
    falsePositives,
    falsePositiveRate: rate(falsePositives, settled.length),
    sla2Breaches: breaches.length,
    falseNegatives,
    falseNegativeRate: rate(falseNegatives, breaches.length),
    leads,
    averageLeadMinutes,
    // Sobre todos os estouros: um estouro sem aviso conta como fora da janela.
    leadInWindowRate: rate(inWindow, breaches.length),
    // P9: abertura de cada alerta, para conferir a suspensão em cenário extremo.
    ...(withAlerts && { openedAlerts: alerts.map(({ gateId, openedAtTick }) => ({ gateId, openedAtTick })) }),
  };
}

function withinTargets(metrics, params = parameters) {
  const { targets } = params.evaluation;
  return {
    falsePositiveRate: metrics.falsePositiveRate === null ? null : metrics.falsePositiveRate <= targets.maxFalsePositiveRate,
    falseNegativeRate: metrics.falseNegativeRate === null ? null : metrics.falseNegativeRate <= targets.maxFalseNegativeRate,
    averageLeadMinutes: metrics.averageLeadMinutes === null ? null
      : metrics.averageLeadMinutes >= targets.minLeadMinutes && metrics.averageLeadMinutes <= targets.maxLeadMinutes,
  };
}

function sumMetrics(items, params = parameters) {
  const total = items.reduce((acc, item) => ({
    alerts: acc.alerts + item.alerts,
    alertsSettled: acc.alertsSettled + item.alertsSettled,
    falsePositives: acc.falsePositives + item.falsePositives,
    sla2Breaches: acc.sla2Breaches + item.sla2Breaches,
    falseNegatives: acc.falseNegatives + item.falseNegatives,
    leads: [...acc.leads, ...item.leads],
  }), { alerts: 0, alertsSettled: 0, falsePositives: 0, sla2Breaches: 0, falseNegatives: 0, leads: [] });
  const { minLeadMinutes, maxLeadMinutes } = params.evaluation.targets;
  const metrics = {
    ...total,
    falsePositiveRate: rate(total.falsePositives, total.alertsSettled),
    falseNegativeRate: rate(total.falseNegatives, total.sla2Breaches),
    averageLeadMinutes: total.leads.length > 0 ? Number((total.leads.reduce((sum, lead) => sum + lead, 0) / total.leads.length).toFixed(1)) : null,
    leadInWindowRate: rate(total.leads.filter(lead => lead >= minLeadMinutes && lead <= maxLeadMinutes).length, total.sla2Breaches),
  };
  return { ...metrics, withinTargets: withinTargets(metrics, params) };
}

function trainModel(scenarios = TRAINING_SCENARIOS) {
  const visits = scenarios.flatMap(scenario => runScenario(scenario).visits);
  return fitStayModel(visits);
}

// Treina o modelo, roda os cenários de aceite e compara as duas estratégias com as metas da P1.
function compareStrategies({ training = TRAINING_SCENARIOS, acceptance = ACCEPTANCE_SCENARIOS, limits = LIMIT_SCENARIOS } = {}) {
  const model = trainModel(training);
  const evaluate = scenario => {
    const run = runScenario(scenario, { model });
    const reference = evaluateForecasts(run.series.reference, run.breaches, { tickMinutes: run.tickMinutes });
    const candidate = evaluateForecasts(run.series.model, run.breaches, { tickMinutes: run.tickMinutes });
    return {
      id: scenario.id, description: scenario.description, expectBreach: scenario.expectBreach,
      sla2Breaches: run.breaches.length, reference, model: candidate,
      monitor: {
        averageLeadMinutes: run.monitorOutcomes.averageLeadMinutes,
        leadInWindowRate: run.monitorOutcomes.leadInWindowRate,
        falseNegatives: run.monitorOutcomes.falseNegatives,
      },
    };
  };
  const scenarios = acceptance.map(evaluate);
  const limitScenarios = limits.map(evaluate);
  simulation.stopSimulation();
  return {
    parametersVersion: parameters.parametersVersion,
    targets: parameters.evaluation.targets,
    forecast: parameters.forecast,
    strategies: {
      reference: { ...REFERENCE_STRATEGY },
      model: { ...model.strategy, features: model.features, coefficients: model.coefficients, fallbackToMean: model.fallbackToMean, training: model.training },
    },
    data: {
      synthetic: true,
      training: training.map(scenario => scenario.id),
      test: acceptance.map(scenario => scenario.id),
      limits: limits.map(scenario => scenario.id),
    },
    scenarios,
    limitScenarios,
    totals: {
      reference: sumMetrics(scenarios.map(item => item.reference)),
      model: sumMetrics(scenarios.map(item => item.model)),
    },
  };
}

module.exports = {
  ACCEPTANCE_SCENARIOS,
  FAULT_CLOCK_OFFSET_MINUTES,
  LIMIT_SCENARIOS,
  TRAINING_SCENARIOS,
  fitStayModel,
  modelPrediction,
  runScenario,
  evaluateForecasts,
  withinTargets,
  sumMetrics,
  trainModel,
  compareStrategies,
};
