const test = require('node:test');
const assert = require('node:assert/strict');
const { classifyRisk } = require('../services/riskService');
const { assessReference } = require('../services/riskReferenceService');
const { parameters, validateRiskParameters } = require('../services/riskParametersService');

const baseInput = (overrides = {}) => ({
  gateId: 'GATE_01', tick: 10, tickMinutes: 5,
  sla: { waitMinutes: 30, maxQueueSize: 6, stayMinutes: 90 },
  measures: { longestWaitMinutes: 10, queueSize: 2, gateAvailable: true, projectedStayMinutes: 40 },
  telemetry: { status: 'healthy', ageMinutes: 0 },
  history: { completedVisits: 30, queueSamples: 100, queueMean: 2, queueStdDev: 1 },
  ...overrides,
});

test('referência é reproduzível: mesma entrada gera resultado idêntico, inclusive após serializar', () => {
  const input = baseInput();
  const first = assessReference(input);
  assert.deepEqual(assessReference(structuredClone(input)), first);
  assert.deepEqual(assessReference(JSON.parse(JSON.stringify(input))), JSON.parse(JSON.stringify(first)));
});

test('referência reaproveita a regra do S02 quando espera, fila ou doca são o pior fator', () => {
  for (const measures of [
    { longestWaitMinutes: 45, queueSize: 1, gateAvailable: true },
    { longestWaitMinutes: 0, queueSize: 9, gateAvailable: true },
    { longestWaitMinutes: 0, queueSize: 0, gateAvailable: false },
    { longestWaitMinutes: 0, queueSize: 0, gateAvailable: true },
  ]) {
    const s02 = classifyRisk(measures, { waitMinutes: 30, maxQueueSize: 6 });
    const result = assessReference(baseInput({ measures: { ...measures, projectedStayMinutes: 0 } }));
    assert.equal(result.score, s02.score);
    assert.equal(result.level, s02.level);
  }
});

test('permanência projetada eleva o risco e é apontada como causa', () => {
  const result = assessReference(baseInput({
    measures: { longestWaitMinutes: 0, queueSize: 1, gateAvailable: true, projectedStayMinutes: 108 },
  }));
  assert.equal(result.score, 120);
  assert.equal(result.level, 'high');
  assert.equal(result.primaryCause, 'stay');
  assert.equal(result.factors.stay.level, 'high');
});

test('confiança segue as faixas validadas e bloqueia alerta automático abaixo de 0,5', () => {
  const full = assessReference(baseInput());
  assert.equal(full.confidence.value, 1);
  assert.equal(full.confidence.band, 'high');
  assert.equal(full.notice, null);

  const noHistory = assessReference(baseInput({ history: { completedVisits: 29 } }));
  assert.ok(noHistory.confidence.value < 0.75);
  assert.equal(noHistory.confidence.band, 'medium');
  assert.equal(noHistory.alertAllowed, true);
  assert.equal(noHistory.notice, 'Confiança média');
  assert.deepEqual(noHistory.confidence.reasons, ['INSUFFICIENT_HISTORY']);

  const low = assessReference(baseInput({ history: { completedVisits: 0 }, telemetry: { status: 'stale', ageMinutes: 1 } }));
  assert.equal(low.status, 'low_confidence');
  assert.ok(low.confidence.value < 0.5);
  assert.equal(low.alertAllowed, false);
  assert.equal(low.notice, 'Baixa confiabilidade');
  assert.deepEqual(low.confidence.reasons, ['INSUFFICIENT_HISTORY', 'STALE_TELEMETRY']);

  const noStay = assessReference(baseInput({ measures: { longestWaitMinutes: 0, queueSize: 0, gateAvailable: true, projectedStayMinutes: null } }));
  assert.equal(noStay.factors.stay, null);
  assert.deepEqual(noStay.confidence.reasons, ['MISSING_STAY_DATA']);
});

test('dados insuficientes sinalizam previsão indisponível, sem score nem alerta', () => {
  const cases = [
    [{ telemetry: { status: 'paused', ageMinutes: 0 } }, 'SOURCE_PAUSED'],
    [{ telemetry: { status: 'error', ageMinutes: 0 } }, 'SOURCE_ERROR'],
    [{ telemetry: { status: 'lost', ageMinutes: 20 } }, 'TELEMETRY_LOST'],
    [{ telemetry: undefined }, 'TELEMETRY_UNKNOWN'],
    [{ telemetry: { status: 'constructor' } }, 'TELEMETRY_UNKNOWN'],
    [{ measures: { longestWaitMinutes: null, queueSize: 0, gateAvailable: true } }, 'INVALID_MEASURES'],
    [{ measures: { longestWaitMinutes: 0, queueSize: -1, gateAvailable: true } }, 'INVALID_MEASURES'],
    [{ measures: undefined }, 'INVALID_MEASURES'],
    [{ sla: { waitMinutes: 0, maxQueueSize: 6 } }, 'INVALID_MEASURES'],
  ];
  for (const [overrides, reason] of cases) {
    const result = assessReference(baseInput(overrides));
    assert.equal(result.status, 'unavailable', reason);
    assert.equal(result.score, null);
    assert.equal(result.level, null);
    assert.equal(result.alertAllowed, false);
    assert.equal(result.notice, 'Previsão indisponível');
    assert.deepEqual(result.confidence.reasons, [reason]);
  }
});

test('parâmetros de risco inválidos falham na validação', () => {
  const valid = () => structuredClone(parameters);
  assert.doesNotThrow(() => validateRiskParameters(valid()));
  const mutations = [
    p => { p.contractVersion = '0.0.0'; },
    p => { p.stayLimitMinutes = 0; },
    p => { p.persistence.minTicks = 1; },
    p => { p.confidence.minimumThreshold = 0.9; },
    p => { p.confidence.penalties.insufficientHistory = 0.1; },
    p => { p.extreme.telemetryLossMinutes = -1; },
    p => { p.adapter.timeoutMs = 0; },
    p => { p.evaluation.targets.minLeadMinutes = 60; },
  ];
  for (const mutate of mutations) {
    const candidate = valid();
    mutate(candidate);
    assert.throws(() => validateRiskParameters(candidate), /Parâmetros de risco inválidos/);
  }
});
