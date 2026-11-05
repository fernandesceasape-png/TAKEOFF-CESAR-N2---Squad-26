const test = require('node:test');
const assert = require('node:assert/strict');
const { createAlertTracker, requiredTicks } = require('../services/riskAlertService');
const { createQueueStats, addQueueSample, describeQueueStats, queueThreshold, detectExtreme } = require('../services/riskGuardService');

const factor = level => (level === 'low' ? { ratio: 0.1, level } : level === 'medium' ? { ratio: 0.8, level } : { ratio: 1.5, level });

const assessment = (queueLevel, { alertAllowed = true, gateDown = false } = {}) => ({
  alertAllowed,
  confidence: { value: alertAllowed ? 0.7 : 0.4 },
  factors: {
    wait: factor('low'), queue: factor(queueLevel), stay: factor('low'),
    gate_unavailable: gateDown ? factor('medium') : null,
  },
});

function run(levels, options) {
  const changes = [];
  const tracker = createAlertTracker({ onChange: (event, alert) => changes.push({ event, level: alert.level, alert }) });
  levels.forEach((level, index) => tracker.observe('GATE_01', assessment(level, options), index + 1, 5));
  return { changes, tracker };
}

test('persistência: [alto, baixo] não alerta e [alto, alto] alerta no segundo tick', () => {
  assert.deepEqual(run(['high', 'low']).changes, []);
  const { changes } = run(['high', 'high']);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].event, 'opened');
  assert.equal(changes[0].alert.openedAtTick, 2);
  assert.equal(changes[0].alert.level, 'high');
  assert.equal(changes[0].alert.cause, 'queue');
});

test('persistência acompanha o tamanho do tick e nunca aceita uma leitura isolada', () => {
  assert.equal(requiredTicks(5), 2);
  assert.equal(requiredTicks(1), 10);
  assert.equal(requiredTicks(60), 2);
});

test('alerta repetido: o risco contínuo não cria um segundo alerta', () => {
  const { changes } = run(Array(20).fill('high'));
  assert.deepEqual(changes.map(change => change.event), ['opened']);
});

test('um novo aviso só sai se o nível subir, e a queda não gera aviso', () => {
  const { changes } = run(['medium', 'medium', 'high', 'high', 'medium', 'high', 'high']);
  assert.deepEqual(changes.map(change => change.event), ['opened', 'escalated']);
  assert.equal(changes[0].level, 'medium');
  assert.equal(changes[1].level, 'high');
});

test('alerta só fecha com a mesma persistência e pode reabrir depois de fechado', () => {
  const flapping = run(['high', 'high', 'low', 'high', 'low', 'high']);
  assert.deepEqual(flapping.changes.map(change => change.event), ['opened']);

  const reopened = run(['high', 'high', 'low', 'low', 'high', 'high']);
  assert.deepEqual(reopened.changes.map(change => change.event), ['opened', 'closed', 'opened']);
  assert.notEqual(reopened.changes[0].alert.alertId, reopened.changes[2].alert.alertId);
});

test('causas diferentes têm alertas independentes no mesmo gate', () => {
  const changes = [];
  const tracker = createAlertTracker({ onChange: (event, alert) => changes.push(alert.cause) });
  const both = { ...assessment('high'), factors: { ...assessment('high').factors, wait: factor('high') } };
  tracker.observe('GATE_01', both, 1, 5);
  tracker.observe('GATE_01', both, 2, 5);
  assert.deepEqual(changes.sort(), ['queue', 'wait']);
  assert.equal(tracker.openAlerts().length, 2);
});

test('sem confiança não há alerta automático, e a contagem recomeça', () => {
  assert.deepEqual(run(['high', 'high', 'high'], { alertAllowed: false }).changes, []);
  const changes = [];
  const tracker = createAlertTracker({ onChange: event => changes.push(event) });
  tracker.observe('GATE_01', assessment('high'), 1, 5);
  tracker.observe('GATE_01', assessment('high', { alertAllowed: false }), 2, 5);
  tracker.observe('GATE_01', assessment('high'), 3, 5);
  assert.deepEqual(changes, []);
  tracker.observe('GATE_01', assessment('high'), 4, 5);
  assert.deepEqual(changes, ['opened']);
});

test('evento crítico alerta na hora, sem duplicar nem entrar na taxa de falso positivo', () => {
  const changes = [];
  const tracker = createAlertTracker({ onChange: (event, alert) => changes.push({ event, alert }) });
  const down = assessment('low', { gateDown: true });
  tracker.raiseCritical('GATE_01', 'gate_unavailable', down, 1);
  tracker.raiseCritical('GATE_01', 'gate_unavailable', down, 1);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].alert.trigger, 'critical_event');
  assert.equal(changes[0].alert.outcome, 'not_applicable');
  tracker.observe('GATE_01', down, 2, 5);
  assert.equal(tracker.openAlerts().length, 1);
  // A doca voltou: não é pico, fecha sem esperar a persistência.
  tracker.observe('GATE_01', assessment('low'), 3, 5);
  assert.equal(tracker.openAlerts().length, 0);
  // Pico de fila dentro do limite não é crítico.
  tracker.raiseCritical('GATE_02', 'queue', assessment('low'), 3);
  assert.equal(tracker.openAlerts().length, 0);
});

const SLA = { waitMinutes: 30, maxQueueSize: 6 };
const gate = (gateId, queueSize, history = {}, gateAvailable = true) => ({
  gateId, sla: SLA, history, measures: { queueSize, gateAvailable, longestWaitMinutes: 0 },
});
const MATURE = { completedVisits: 30, queueSamples: 100, queueMean: 4, queueStdDev: 2 };

test('estatística incremental da fila coincide com o cálculo direto', () => {
  const values = [1, 2, 2, 3, 8];
  const stats = values.reduce((acc, value) => addQueueSample(acc, value), createQueueStats());
  const mean = values.reduce((a, b) => a + b) / values.length;
  const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1);
  const described = describeQueueStats(stats);
  assert.equal(described.queueSamples, 5);
  assert.equal(described.queueMean, Number(mean.toFixed(4)));
  assert.equal(described.queueStdDev, Number(Math.sqrt(variance).toFixed(4)));
});

test('extremo por fila: exige acima de média + 3 desvios e histórico mínimo', () => {
  assert.equal(queueThreshold(MATURE, 6), 10);
  assert.equal(detectExtreme({ gates: [gate('G1', 10, MATURE)], telemetry: { status: 'healthy' } }).active, false);
  const extreme = detectExtreme({ gates: [gate('G1', 11, MATURE)], telemetry: { status: 'healthy' } });
  assert.equal(extreme.active, true);
  assert.equal(extreme.causes[0].code, 'QUEUE_OUTLIER');
  // Sem histórico não há base estatística, por maior que seja a fila (ela segue como risco alto).
  assert.equal(detectExtreme({ gates: [gate('G1', 50, { completedVisits: 29, queueSamples: 100 })] }).active, false);
  assert.equal(detectExtreme({ gates: [gate('G1', 50, { completedVisits: 30, queueSamples: 29 })] }).active, false);
});

test('extremo por fila: gate pouco usado não dispara enquanto a fila cumpre o SLA', () => {
  const quiet = { completedVisits: 30, queueSamples: 100, queueMean: 0.1, queueStdDev: 0.3 };
  assert.equal(detectExtreme({ gates: [gate('G1', 6, quiet)] }).active, false);
  assert.equal(detectExtreme({ gates: [gate('G1', 7, quiet)] }).active, true);
});

test('extremo por disponibilidade: dois gates fora ao mesmo tempo, um só não basta', () => {
  assert.equal(detectExtreme({ gates: [gate('G1', 0, {}, false), gate('G2', 0)] }).active, false);
  const extreme = detectExtreme({ gates: [gate('G1', 0, {}, false), gate('G2', 0, {}, false)] });
  assert.deepEqual(extreme.causes, [{ code: 'MULTIPLE_GATES_UNAVAILABLE', gateIds: ['G1', 'G2'] }]);
});

test('extremo por telemetria perdida', () => {
  const extreme = detectExtreme({ gates: [gate('G1', 0)], telemetry: { status: 'lost', ageMinutes: 16 } });
  assert.deepEqual(extreme.causes, [{ code: 'TELEMETRY_LOST', ageMinutes: 16 }]);
  assert.equal(detectExtreme({ gates: [gate('G1', 0)], telemetry: { status: 'stale', ageMinutes: 1 } }).active, false);
});
