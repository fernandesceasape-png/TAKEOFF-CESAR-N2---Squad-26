const test = require('node:test');
const assert = require('node:assert/strict');
const { assessReference, canonicalJson, REFERENCE_STRATEGY, LEAD_WINDOWS } = require('../services/riskReferenceService');
const { parameters } = require('../services/riskParametersService');

const baseInput = (measures = {}, overrides = {}) => ({
  gateId: 'GATE_01', tick: 10, tickMinutes: 5,
  sla: { waitMinutes: 30, maxQueueSize: 6, stayMinutes: 90 },
  measures: { longestWaitMinutes: 0, queueSize: 1, gateAvailable: true, projectedStayMinutes: 40, projectedStayElapsedMinutes: 20, ...measures },
  telemetry: { status: 'healthy', ageMinutes: 0 },
  history: { completedVisits: 30, queueSamples: 100, queueMean: 2, queueStdDev: 1 },
  ...overrides,
});

test('versão da estratégia identifica a referência com previsão pela fila inteira', () => {
  const result = assessReference(baseInput());
  assert.equal(REFERENCE_STRATEGY.version, '1.2.0');
  assert.equal(result.strategyVersion, '1.2.0');
  assert.equal(result.parametersVersion, parameters.parametersVersion);
});

test('sem estouro previsto, a previsão informa que não há estouro', () => {
  const { prediction } = assessReference(baseInput());
  assert.equal(prediction.slaId, 'SLA-2');
  assert.equal(prediction.breachPredicted, false);
  assert.equal(prediction.minutesToBreach, null);
  assert.equal(prediction.leadWindow, null);
});

test('estouro previsto calcula minutos e tick do estouro a partir do decorrido', () => {
  // permanência projetada de 110 min, com 50 min já decorridos: faltam 40 min para o prazo de 90
  const { prediction, primaryCause } = assessReference(baseInput({ projectedStayMinutes: 110, projectedStayElapsedMinutes: 50 }));
  assert.equal(primaryCause, 'stay');
  assert.equal(prediction.breachPredicted, true);
  assert.equal(prediction.minutesToBreach, 40);
  assert.equal(prediction.predictedBreachTick, 10 + 8);
  assert.equal(prediction.leadWindow, LEAD_WINDOWS.IN_WINDOW);
  assert.equal(prediction.predictedBreachAt, null);
});

test('antecedência classifica a janela de 30 a 45 min nas bordas', () => {
  const windowFor = elapsed => assessReference(baseInput({ projectedStayMinutes: 120, projectedStayElapsedMinutes: elapsed })).prediction;
  assert.equal(windowFor(40).leadWindow, LEAD_WINDOWS.TOO_EARLY); // faltam 50
  assert.equal(windowFor(45).leadWindow, LEAD_WINDOWS.IN_WINDOW); // faltam 45
  assert.equal(windowFor(60).leadWindow, LEAD_WINDOWS.IN_WINDOW); // faltam 30
  assert.equal(windowFor(65).leadWindow, LEAD_WINDOWS.TOO_LATE); // faltam 25
});

test('prazo já estourado resulta em zero minuto e fora da janela', () => {
  const { prediction } = assessReference(baseInput({ projectedStayMinutes: 130, projectedStayElapsedMinutes: 100 }));
  assert.equal(prediction.minutesToBreach, 0);
  assert.equal(prediction.predictedBreachTick, 10);
  assert.equal(prediction.leadWindow, LEAD_WINDOWS.TOO_LATE);
});

test('horário previsto em data só existe quando a entrada traz o relógio da operação', () => {
  const input = baseInput({ projectedStayMinutes: 110, projectedStayElapsedMinutes: 50 }, { operationClock: '2026-10-22T10:00:00.000Z' });
  assert.equal(assessReference(input).prediction.predictedBreachAt, '2026-10-22T10:40:00.000Z');
  const invalidClock = baseInput({ projectedStayMinutes: 110, projectedStayElapsedMinutes: 50 }, { operationClock: 'ontem' });
  assert.equal(assessReference(invalidClock).prediction.predictedBreachAt, null);
});

test('estouro previsto sem tempo decorrido não inventa horário', () => {
  const { prediction } = assessReference(baseInput({ projectedStayMinutes: 110, projectedStayElapsedMinutes: undefined }));
  assert.equal(prediction.breachPredicted, true);
  assert.equal(prediction.minutesToBreach, null);
  assert.equal(prediction.predictedBreachTick, null);
  assert.equal(prediction.leadWindow, null);
});

test('permanência incalculável deixa a previsão em branco e reduz a confiança', () => {
  const result = assessReference(baseInput({ projectedStayMinutes: null, projectedStayElapsedMinutes: null }));
  assert.equal(result.prediction.breachPredicted, null);
  assert.ok(result.confidence.reasons.includes('MISSING_STAY_DATA'));
});

test('previsão indisponível mantém a mesma estrutura, sem horário', () => {
  const result = assessReference(baseInput({}, { telemetry: { status: 'lost', ageMinutes: 20 } }));
  assert.equal(result.status, 'unavailable');
  assert.equal(result.prediction.breachPredicted, null);
  assert.ok(result.inputRef.hash);
});

test('a previsão não altera score, nível nem causa dos campos já existentes', () => {
  const withElapsed = assessReference(baseInput({ projectedStayMinutes: 108 }));
  const withoutElapsed = assessReference(baseInput({ projectedStayMinutes: 108, projectedStayElapsedMinutes: undefined }));
  for (const field of ['score', 'level', 'primaryCause', 'status', 'confidence', 'alertAllowed']) {
    assert.deepEqual(withElapsed[field], withoutElapsed[field], field);
  }
});

test('inputRef é estável, não depende da ordem das chaves e muda com a entrada', () => {
  const input = baseInput();
  const reordered = JSON.parse(JSON.stringify({ ...input, measures: Object.fromEntries(Object.entries(input.measures).reverse()) }));
  const original = assessReference(input).inputRef;
  assert.equal(original.algorithm, 'sha256-canonical-json');
  assert.match(original.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(assessReference(reordered).inputRef, original);
  assert.notDeepEqual(assessReference(baseInput({ queueSize: 2 })).inputRef, original);
});

test('o hash da entrada registrada confere com o inputRef do resultado', () => {
  const input = baseInput({ projectedStayMinutes: 110, projectedStayElapsedMinutes: 50 });
  const stored = JSON.parse(JSON.stringify(input));
  assert.deepEqual(assessReference(stored).inputRef, assessReference(input).inputRef);
  assert.equal(canonicalJson({ b: 1, a: [undefined, { d: undefined, c: 2 }] }), '{"a":[null,{"c":2}],"b":1}');
});

// Integração com o motor: a medida de decorrido chega à referência e o registro liga resultado e entrada.
const simulation = require('../services/simulationService');
const monitor = require('../services/riskMonitorService');
const decisionLog = require('../services/riskDecisionLogService');

test('no motor, a previsão usa o decorrido da visita e o registro aponta para a entrada', t => {
  decisionLog.initDecisionLog({ persist: false });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => simulation.stopSimulation());
  simulation.updateConfig({ running: false, arrivalProbability: 0, tickMinutes: 5, frequencyMs: 250, seed: 42 });
  simulation.resetSimulation();
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_03', durationTicks: 50 });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_03', size: 2 });

  simulation.updateConfig({ running: true });
  for (let i = 0; i < 20; i += 1) t.mock.timers.tick(250);
  simulation.updateConfig({ running: false });

  const recorded = decisionLog.queryRecords({ kind: 'assessment', gateId: 'GATE_03', limit: 2000 }).records;
  assert.ok(recorded.length > 0);
  for (const record of recorded) {
    assert.deepEqual(assessReference(record.input).inputRef, record.result.inputRef);
  }

  const withElapsed = recorded.filter(record => Number.isFinite(record.input.measures.projectedStayElapsedMinutes));
  assert.ok(withElapsed.length > 0, 'o motor informa o decorrido da visita projetada');
  const state = monitor.getRiskState();
  const gate = state.gates.find(item => item.gateId === 'GATE_03');
  assert.equal(gate.lastAssessmentRecordId, recorded.at(-1).recordId);
  assert.equal(gate.strategyVersion, '1.2.0');
  assert.ok(gate.prediction && gate.inputRef.hash);
});
