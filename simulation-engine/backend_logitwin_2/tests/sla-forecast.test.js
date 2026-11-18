const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const simulation = require('../services/simulationService');
const monitor = require('../services/riskMonitorService');
const decisionLog = require('../services/riskDecisionLogService');
const { assessReference, PREDICTION_FAILURES } = require('../services/riskReferenceService');
const { FORECAST_CAUSE, createAlertTracker } = require('../services/riskAlertService');
const { parameters, validateRiskParameters } = require('../services/riskParametersService');
const evaluation = require('../services/slaForecastEvaluationService');

// P7: antecedência de 30 a 45 min, proteções, resposta humana e comparação com a referência.

function freshRun(t, config = {}) {
  decisionLog.initDecisionLog({ persist: false });
  t.after(() => { simulation.stopSimulation(); monitor.setShadowAdapter(null); });
  simulation.stopSimulation();
  simulation.updateConfig({ running: false, arrivalProbability: 0, tickMinutes: 5, seed: 42, ...config });
  simulation.resetSimulation();
}

const records = (kind, filter = {}) => decisionLog.queryRecords({ kind, limit: 2000, ...filter }).records;
const gateInputs = gateId => simulation.getRiskInputs().gates.find(gate => gate.gateId === gateId);

const baseInput = (measures = {}, overrides = {}) => ({
  gateId: 'GATE_01', tick: 10, tickMinutes: 5,
  sla: { waitMinutes: 30, maxQueueSize: 6, stayMinutes: 90 },
  measures: { longestWaitMinutes: 0, queueSize: 1, gateAvailable: true, projectedStayMinutes: 40, projectedStayElapsedMinutes: 20, ...measures },
  telemetry: { status: 'healthy', ageMinutes: 0 },
  history: { completedVisits: 30, queueSamples: 100, queueMean: 2, queueStdDev: 1 },
  ...overrides,
});

// ---------- Item 4: antecedência de 30 a 45 min ----------

test('previsão pela fila inteira enxerga o estouro da última carga, não só da próxima', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 6 });
  simulation.runTicks(1);
  const { measures } = gateInputs('GATE_05');
  assert.equal(measures.stayForecast.length, 6, 'uma previsão por visita ativa');
  assert.ok(measures.projectedStayMinutes <= parameters.stayLimitMinutes, 'a projeção da P6 não vê o estouro');
  assert.ok(measures.stayForecast.some(entry => entry.projectedStayMinutes > parameters.stayLimitMinutes));

  const { prediction } = assessReference({ ...baseInput(measures), tick: 1 });
  assert.equal(prediction.basis, 'queue_forecast');
  assert.equal(prediction.breachPredicted, true);
  assert.ok(prediction.visitsAtRisk >= 1);
  assert.equal(prediction.leadWindow, 'too_early', 'ainda cedo demais para alertar');
});

test('a previsão por visita coincide com a permanência real no motor', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_02', size: 3 });
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_02', durationTicks: 6 });
  simulation.runTicks(1);
  const predicted = gateInputs('GATE_02').measures.stayForecast.map(entry => entry.projectedStayMinutes).sort((a, b) => a - b);
  simulation.runTicks(40);
  const real = records('visit_outcome', { gateId: 'GATE_02' }).map(record => record.result.stayMinutes).sort((a, b) => a - b);
  assert.deepEqual(real, predicted);
});

test('cenários de aceite: a referência alerta entre 30 e 45 min antes, sem falso positivo nem negativo', t => {
  t.after(() => simulation.stopSimulation());
  for (const scenario of evaluation.ACCEPTANCE_SCENARIOS) {
    const run = evaluation.runScenario(scenario);
    const metrics = evaluation.evaluateForecasts(run.series.reference, run.breaches, { tickMinutes: run.tickMinutes });
    assert.equal(run.breaches.length > 0, scenario.expectBreach, `${scenario.id}: estouro esperado`);
    assert.equal(metrics.falseNegatives, 0, scenario.id);
    assert.equal(metrics.falsePositives, 0, scenario.id);
    for (const lead of metrics.leads) assert.ok(lead >= 30 && lead <= 45, `${scenario.id}: antecedência ${lead}`);
    if (!scenario.expectBreach) assert.equal(metrics.alerts, 0, `${scenario.id}: controle sem alerta`);

    // O monitor em execução mede a mesma antecedência no registro.
    if (scenario.expectBreach) {
      assert.ok(run.breaches.every(breach => breach.forecastLeadMinutes >= 30 && breach.forecastLeadMinutes <= 45), scenario.id);
      assert.equal(run.monitorOutcomes.leadInWindowRate, 1, scenario.id);
      assert.equal(run.monitorOutcomes.withinTargets.averageLeadMinutes, true, scenario.id);
    }
  }
});

test('alerta de antecedência registra o horário previsto e é confirmado pelo estouro', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 6 });
  simulation.runTicks(30);
  const opened = records('alert', { gateId: 'GATE_05' }).filter(r => r.result.event === 'opened' && r.result.alert.cause === FORECAST_CAUSE);
  assert.equal(opened.length, 1);
  const { alert } = opened[0].result;
  assert.equal(alert.trigger, 'persistence');
  assert.ok(alert.forecast.minutesToBreach <= parameters.forecast.alertAtMinutesToBreach);
  assert.ok(Number.isSafeInteger(alert.forecast.predictedBreachTick));

  const breach = records('breach', { gateId: 'GATE_05' }).find(r => r.result.sla === 'SLA-2');
  assert.equal(breach.result.forecastLeadWindow, 'in_window');
  assert.equal(breach.result.forecastLeadMinutes, (breach.tick - alert.openedAtTick) * 5);
  const outcome = records('alert_outcome', { gateId: 'GATE_05' }).find(r => r.result.alertId === alert.alertId);
  assert.equal(outcome.result.outcome, 'confirmed');
});

test('alerta de antecedência sem estouro vira falso positivo após o horário previsto + 15 min', () => {
  // Regra pura, sem motor: a previsão some depois que o alerta abre e nenhum estouro acontece.
  const series = [];
  const predict = (tick, minutesToBreach) => ({ breachPredicted: true, minutesToBreach, predictedBreachTick: tick + minutesToBreach / 5, leadWindow: 'in_window' });
  for (let tick = 1; tick <= 3; tick += 1) series.push({ gateId: 'GATE_01', tick, alertAllowed: true, prediction: predict(tick, 45 - tick * 5) });
  for (let tick = 4; tick <= 30; tick += 1) series.push({ gateId: 'GATE_01', tick, alertAllowed: true, prediction: { breachPredicted: false } });
  const metrics = evaluation.evaluateForecasts(series, [], { tickMinutes: 5 });
  assert.equal(metrics.alerts, 1);
  assert.equal(metrics.falsePositives, 1);
  assert.equal(metrics.falsePositiveRate, 1);
  assert.equal(metrics.falseNegativeRate, null, 'sem estouro, não há taxa de falso negativo');
});

test('estouro sem alerta a tempo conta como falso negativo e antecedência curta fica fora da janela', () => {
  const series = [];
  for (let tick = 1; tick <= 6; tick += 1) {
    const minutesToBreach = tick >= 3 ? Math.max(0, 25 - (tick - 3) * 5) : null;
    series.push({ gateId: 'GATE_02', tick, alertAllowed: true,
      prediction: minutesToBreach === null ? { breachPredicted: false } : { breachPredicted: true, minutesToBreach, predictedBreachTick: tick + minutesToBreach / 5 } });
  }
  const metrics = evaluation.evaluateForecasts(series, [{ gateId: 'GATE_02', tick: 8 }, { gateId: 'GATE_03', tick: 8 }], { tickMinutes: 5 });
  assert.equal(metrics.sla2Breaches, 2);
  assert.equal(metrics.falseNegatives, 2, 'um avisado tarde demais e outro sem alerta');
  assert.deepEqual(metrics.leads, [20]);
  assert.equal(metrics.leadInWindowRate, 0);
});

test('o gatilho da antecedência precisa caber na meta, somada a persistência', () => {
  const valid = () => structuredClone(require('../config/riskParameters.json'));
  assert.doesNotThrow(() => validateRiskParameters(valid()));
  for (const alertAtMinutesToBreach of [50, 35, 0, '40']) {
    const candidate = valid();
    candidate.forecast.alertAtMinutesToBreach = alertAtMinutesToBreach;
    assert.throws(() => validateRiskParameters(candidate), /forecast/, String(alertAtMinutesToBreach));
  }
  const missing = valid();
  delete missing.forecast;
  assert.throws(() => validateRiskParameters(missing), /forecast/);
});

// ---------- Item 5: proteções e contingência ----------

test('previsão incoerente fica indisponível com o motivo, sem mudar o risco', () => {
  const ok = assessReference(baseInput({ stayForecast: [{ elapsedMinutes: 50, projectedStayMinutes: 100 }] }));
  assert.equal(ok.prediction.minutesToBreach, 40);
  const cases = [
    [{ stayForecast: [{ elapsedMinutes: 50, projectedStayMinutes: 30 }] }, PREDICTION_FAILURES.INVALID_FORECAST],
    [{ stayForecast: [{ elapsedMinutes: -5, projectedStayMinutes: 100 }] }, PREDICTION_FAILURES.INVALID_FORECAST],
    [{ stayForecast: 'muito' }, PREDICTION_FAILURES.INVALID_FORECAST],
    [{ stayForecast: null }, PREDICTION_FAILURES.NO_STAY_DATA],
  ];
  for (const [measures, reason] of cases) {
    const result = assessReference(baseInput(measures));
    assert.equal(result.prediction.breachPredicted, null, JSON.stringify(measures));
    assert.equal(result.prediction.minutesToBreach, null);
    assert.equal(result.prediction.unavailableReason, reason);
    assert.equal(result.score, ok.score, 'o risco não depende da previsão');
    assert.equal(result.alertAllowed, ok.alertAllowed);
  }
});

test('erro ao calcular a previsão cai na contingência, e a avaliação segue', () => {
  const broken = { ...parameters, evaluation: {} };
  const result = assessReference(baseInput({ stayForecast: [{ elapsedMinutes: 50, projectedStayMinutes: 100 }] }), broken);
  assert.equal(result.status, 'available');
  assert.equal(result.prediction.unavailableReason, PREDICTION_FAILURES.PREDICTION_ERROR);
  assert.equal(result.prediction.breachPredicted, null);
});

test('previsão indisponível ou sem confiança não abre alerta de antecedência', () => {
  const tracker = createAlertTracker();
  const due = { breachPredicted: true, minutesToBreach: 35, predictedBreachTick: 20, leadWindow: 'in_window' };
  const assessment = (prediction, alertAllowed = true) => ({
    alertAllowed, prediction, confidence: { value: 0.9 }, factors: { wait: null, queue: null, stay: null, gate_unavailable: null },
  });
  tracker.observe('GATE_01', assessment(due), 1, 5);
  tracker.observe('GATE_01', assessment({ breachPredicted: null, minutesToBreach: null }), 2, 5);
  tracker.observe('GATE_01', assessment(due), 3, 5);
  tracker.observe('GATE_01', assessment(due, false), 4, 5);
  tracker.observe('GATE_01', assessment(due), 5, 5);
  assert.equal(tracker.openAlerts().length, 0, 'leituras alternadas nunca completam a persistência');
  tracker.observe('GATE_01', assessment(due), 6, 5);
  assert.equal(tracker.openAlerts()[0].cause, FORECAST_CAUSE);
});

test('cenário extremo suspende novos alertas de antecedência, mas mantém o já aberto', () => {
  const tracker = createAlertTracker();
  const due = { breachPredicted: true, minutesToBreach: 35, predictedBreachTick: 20, leadWindow: 'in_window' };
  const assessment = { alertAllowed: true, prediction: due, confidence: { value: 0.9 }, factors: { wait: null, queue: null, stay: null, gate_unavailable: null } };
  for (let tick = 1; tick <= 4; tick += 1) tracker.observe('GATE_01', assessment, tick, 5, { forecastSuspended: true });
  assert.equal(tracker.openAlerts().length, 0);
  tracker.observe('GATE_02', assessment, 1, 5);
  tracker.observe('GATE_02', assessment, 2, 5);
  tracker.observe('GATE_02', assessment, 3, 5, { forecastSuspended: true });
  assert.equal(tracker.openAlerts().filter(alert => alert.gateId === 'GATE_02').length, 1);
});

test('no motor, dois gates fora suspendem o alerta de antecedência e o estouro vira falso negativo registrado', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_02', size: 3 });
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_02', durationTicks: 30 });
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_01', durationTicks: 30 });
  simulation.runTicks(25);
  assert.ok(records('extreme').some(r => r.result.event === 'opened'));
  assert.equal(records('alert').filter(r => r.result.alert.cause === FORECAST_CAUSE).length, 0);
  const breach = records('breach', { gateId: 'GATE_02' }).find(r => r.result.sla === 'SLA-2');
  assert.equal(breach.result.forecastLeadMinutes, null);
});

test('falha no tick inteiro fica registrada como contingência e o motor segue no tick seguinte', t => {
  freshRun(t);
  const original = simulation.getRiskInputs;
  t.mock.method(simulation, 'getRiskInputs', () => {
    const raw = original();
    const broken = raw.gates.find(gate => gate.gateId === 'GATE_03');
    Object.defineProperty(broken, 'measures', { get() { throw new Error('leitura corrompida'); } });
    return raw;
  });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 6 });
  assert.doesNotThrow(() => simulation.runTicks(3));
  const contingency = records('contingency');
  assert.ok(contingency.length >= 1);
  assert.equal(contingency[0].result.stage, 'tick');
  t.mock.restoreAll();
  simulation.runTicks(1);
  assert.ok(records('assessment', { gateId: 'GATE_05' }).length > 0, 'os outros gates seguem avaliados');
  assert.ok(monitor.getRiskState().monitor.contingency.failures >= 1);
});

test('erro na avaliação de um gate só afeta aquele gate', t => {
  freshRun(t);
  const original = simulation.getRiskInputs;
  t.mock.method(simulation, 'getRiskInputs', () => {
    const raw = original();
    const broken = raw.gates.find(gate => gate.gateId === 'GATE_03');
    broken.measures = { ...broken.measures, get queueSize() { throw new Error('medida corrompida'); } };
    return raw;
  });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 6 });
  simulation.runTicks(2);
  const failures = records('contingency');
  assert.ok(failures.some(r => r.result.stage === 'assessment' && r.gateId === 'GATE_03'));
  assert.ok(records('assessment', { gateId: 'GATE_05' }).length > 0, 'os outros gates seguem avaliados');
  assert.equal(records('assessment', { gateId: 'GATE_03' }).length, 0);
});

test('avanço manual de ticks recusa o motor ligado e contagem inválida', t => {
  freshRun(t);
  assert.throws(() => simulation.runTicks(0), /inteiro positivo/);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  simulation.updateConfig({ running: true });
  assert.throws(() => simulation.runTicks(1), /pare o motor/);
  simulation.updateConfig({ running: false });
});

// ---------- Item 6: resposta humana e resultado posterior ----------

test('resposta humana ao alerta: valida, segue a ordem e cruza com o desfecho', { timeout: 10000 }, async t => {
  decisionLog.initDecisionLog({ persist: false });
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  simulation.stopSimulation();
  simulation.updateConfig({ running: false, arrivalProbability: 0, tickMinutes: 5, seed: 42 });
  simulation.resetSimulation();
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 6 });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_04', size: 6 });
  simulation.runTicks(12);

  const open = (await call('/risk/state')).body.alerts.open.filter(alert => alert.cause === FORECAST_CAUSE);
  assert.equal(open.length, 2);
  const [first, second] = open;
  assert.equal(first.humanResponse.status, 'none');
  const route = id => `/risk/alerts/${id}/feedback`;

  for (const body of [{}, { action: 'acknowledged' }, { action: 'ok', actor: 'Mariana' }, { action: 'acknowledged', actor: ' ' },
    { action: 'acknowledged', actor: 'Mariana', extra: 1 }, { action: 'action_taken', actor: 'Mariana' },
    { action: 'dismissed', actor: 'Mariana', note: 'x'.repeat(501) }]) {
    assert.equal((await call(route(first.alertId), 'POST', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call(route('ALR-NAO-EXISTE'), 'POST', { action: 'acknowledged', actor: 'Mariana' })).status, 404);
  assert.equal((await call('/risk/alerts/ALR-NAO-EXISTE')).status, 404);

  const acknowledged = await call(route(first.alertId), 'POST', { action: 'acknowledged', actor: 'Mariana' });
  assert.equal(acknowledged.status, 201);
  assert.equal(acknowledged.body.humanResponse.status, 'acknowledged');
  assert.equal((await call(route(first.alertId), 'POST', { action: 'acknowledged', actor: 'Mariana' })).status, 409);
  const acted = await call(route(first.alertId), 'POST', { action: 'action_taken', actor: 'Mariana', note: 'Chamou equipe extra para o GATE_05' });
  assert.equal(acted.status, 201);
  assert.equal((await call(route(first.alertId), 'POST', { action: 'dismissed', actor: 'Mariana' })).status, 409);

  assert.equal((await call(route(second.alertId), 'POST', { action: 'dismissed', actor: 'Carlos', note: 'Fila deve andar sozinha' })).status, 201);
  assert.equal((await call(route(second.alertId), 'POST', { action: 'action_taken', actor: 'Carlos', note: 'x' })).status, 409);

  // O resultado posterior: os dois gates estouram o SLA-2 depois da resposta.
  simulation.runTicks(20);
  const detail = (await call(`/risk/alerts/${first.alertId}`)).body;
  assert.equal(detail.outcome, 'confirmed');
  assert.deepEqual(detail.humanResponse.entries.map(entry => entry.action), ['acknowledged', 'action_taken']);
  assert.equal(detail.humanResponse.entries[1].note, 'Chamou equipe extra para o GATE_05');
  assert.equal(detail.humanResponse.entries[0].outcomeAtResponse, 'pending');

  const feedback = records('alert_feedback');
  assert.equal(feedback.length, 3);
  assert.ok(feedback.every(record => record.result.alertId && record.result.actor));
  const outcome = records('alert_outcome').find(record => record.result.alertId === second.alertId);
  assert.equal(outcome.result.humanResponse, 'dismissed');

  const summary = (await call('/risk/comparison')).body.outcomes.humanResponse;
  assert.equal(summary.responses, 2);
  assert.equal(summary.byResponse.action_taken.confirmed, 1);
  assert.equal(summary.byResponse.dismissed.confirmed, 1);
  assert.equal(summary.dismissedButConfirmed, 1, 'descarte seguido de estouro fica visível');
});

// ---------- Item 7: modelo contra referência, com as metas da P1 ----------

test('regressão recupera coeficientes conhecidos e cai na média sem solução', () => {
  const visits = [];
  for (let queue = 1; queue <= 5; queue += 1) {
    for (const weight of [5, 10, 20]) visits.push({ queueSizeAtArrival: queue, weightTons: weight, stayMinutes: 10 + 15 * queue + 0.8 * weight });
  }
  const model = evaluation.fitStayModel(visits);
  assert.deepEqual(model.coefficients, [10, 15, 0.8]);
  assert.equal(model.training.maeMinutes, 0);
  const constant = evaluation.fitStayModel([{ queueSizeAtArrival: 1, weightTons: 5, stayMinutes: 20 }, { queueSizeAtArrival: 1, weightTons: 5, stayMinutes: 30 }]);
  assert.equal(constant.fallbackToMean, true);
  assert.equal(constant.predictStay({ queueSizeAtArrival: 9, weightTons: 40 }), 25);
});

test('comparação: dados de teste separados, mesmas métricas e limites da P1 para as duas estratégias', { timeout: 30000 }, t => {
  t.after(() => simulation.stopSimulation());
  const report = evaluation.compareStrategies();
  const trainingIds = new Set(report.data.training);
  assert.ok(report.data.test.every(id => !trainingIds.has(id)), 'nenhum cenário de teste no treino');
  assert.equal(report.data.synthetic, true);
  assert.deepEqual(report.targets, parameters.evaluation.targets);
  assert.equal(report.strategies.model.fallbackToMean, false);

  const { reference, model } = report.totals;
  assert.equal(reference.sla2Breaches, model.sla2Breaches, 'os mesmos estouros reais para as duas');
  assert.deepEqual(reference.withinTargets, { falsePositiveRate: true, falseNegativeRate: true, averageLeadMinutes: true });
  assert.ok(model.falseNegativeRate > reference.falseNegativeRate, 'o modelo não sabe que a doca está fora');

  // A taxa na janela é sobre todos os estouros: o modelo avisa só parte deles e não pode mostrar 100%.
  const inWindow = lead => lead >= parameters.evaluation.targets.minLeadMinutes && lead <= parameters.evaluation.targets.maxLeadMinutes;
  for (const totals of [reference, model]) {
    assert.equal(totals.leadInWindowRate, Number((totals.leads.filter(inWindow).length / totals.sla2Breaches).toFixed(4)));
  }
  assert.equal(reference.leadInWindowRate, 1);
  assert.ok(model.leadInWindowRate < 1, 'o modelo deixou estouros sem aviso na janela');

  // O cenário-limite fica fora do total e mostra onde a referência também falha.
  const limit = report.limitScenarios[0];
  assert.equal(limit.reference.falseNegatives, 1);
  assert.equal(limit.reference.leadInWindowRate, 0);

  // Reprodutível: a mesma versão produz os mesmos números.
  assert.deepEqual(evaluation.compareStrategies().totals, report.totals);
});
