const test = require('node:test');
const assert = require('node:assert/strict');
const { validSource } = require('./fixtures/operational');
const { getOrders } = require('../services/dataService');
const simulation = require('../services/simulationService');
const { classifyRisk } = require('../services/riskService');
test.after(() => simulation.stopSimulation());

test('descarga usa peso em toneladas, parâmetros independentes e arredondamento em ticks', () => {
  const { calculateHandlingTime, calculateHandlingTicks } = require('../services/handlingTimeService');
  assert.equal(calculateHandlingTime(20, 'TO'), 26);
  assert.equal(calculateHandlingTicks(20, 'TO', 5), 6);
  assert.equal(calculateHandlingTime(20, 'TO', { baseMinutes: 5, minutesPerTon: 1, weightUnit: 'TO' }), 25);
  for (const value of [undefined, null, '', '20', 0, -1, Infinity, NaN]) assert.throws(() => calculateHandlingTime(value, 'TO'));
  assert.throws(() => calculateHandlingTime(20000, 'KG'));
  assert.throws(() => calculateHandlingTicks(20, 'TO', 0));
  assert.throws(() => calculateHandlingTime(Number.MAX_VALUE, 'TO', { baseMinutes: 10, minutesPerTon: 2, weightUnit: 'TO' }));
});

test('parâmetros inválidos falham explicitamente; não existe fallback de capacidade ou fórmula', () => {
  const { validateParameters } = require('../services/operationalParametersService');
  const parameters = require('../config/operationalParameters.json');
  for (const change of [
    p => p.handlingTime.baseMinutes = null,
    p => p.handlingTime.minutesPerTon = -1,
    p => p.containerCapacityTon.CONT_40_HC = 0,
    p => p.warehouseGrid.ARMAZEM_A1.x = '10',
    p => p.gateIds.push('GATE_01'),
  ]) { const p = structuredClone(parameters); change(p); assert.throws(() => validateParameters(p)); }
});

test('coordenadas extremas são rejeitadas antes de produzir distância infinita', () => {
  const { validateParameters } = require('../services/operationalParametersService');
  const input = structuredClone(require('../config/operationalParameters.json'));
  input.warehouseGrid.ARMAZEM_A1 = { x: 1e308, y: 0 };
  input.warehouseGrid.ARMAZEM_A2 = { x: -1e308, y: 0 };
  assert.throws(() => validateParameters(input), /warehouseGrid/);
});

test('pedidos e catálogo da simulação excluem cargas inválidas e mantêm a origem na auditoria', () => {
  const { buildCargoCatalog } = require('../services/cargoCatalogService');
  const { validateOperationalData } = require('../validation/operational');
  const source = validSource(); source.sap_data_dump.lips_items[0].lfimg = null;
  assert.equal(getOrders(source)[0].entregas.length, 1);
  assert.equal(buildCargoCatalog(source).length, 1);
  assert.ok(validateOperationalData(source).issues.some(i => i.recordId === '0002' && i.field === 'lfimg'));
  assert.throws(() => buildCargoCatalog({}));
});

test('risco inválido não produz cor verde; fila zero válida continua verde e risco pode passar de 100', () => {
  assert.deepEqual(classifyRisk({ longestWaitMinutes: 0, queueSize: 0, gateAvailable: true }), { score: 0, level: 'low' });
  assert.deepEqual(classifyRisk({ longestWaitMinutes: 0, queueSize: 12, gateAvailable: true }), { score: 200, level: 'high' });
  for (const value of [undefined, null, NaN, -1, '0']) assert.throws(() => classifyRisk({ longestWaitMinutes: value, queueSize: 0, gateAvailable: true }));
  assert.throws(() => classifyRisk({ longestWaitMinutes: 1, queueSize: 0, gateAvailable: true }, { waitMinutes: 0, maxQueueSize: 6 }));
});

test('null explícito e campos desconhecidos de estresse são recusados sem gerar eventos', () => {
  simulation.updateConfig({ running: false }); simulation.resetSimulation();
  for (const patch of [{ size: null }, { size: 0 }, { size: '8' }, { typo: 8 }]) {
    assert.throws(() => simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_01', ...patch }), { status: 400 });
  }
  assert.equal(simulation.listEvents().count, 1);
});

test('contrato por tipo aceita reset sem carga e fila zero, exige carga em chegada e timestamp real', () => {
  const { validateEvent } = require('../validation/events');
  simulation.updateConfig({ running: false }); simulation.resetSimulation();
  const reset = simulation.listEvents().value[0];
  assert.deepEqual(validateEvent(reset), []);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_01', size: 1 });
  const events = simulation.listEvents().value;
  for (const event of events) assert.deepEqual(validateEvent(event), []);
  const arrival = events.find(e => e.eventType === 'gate.arrival');
  assert.ok(validateEvent({ ...arrival, weight: null }).some(i => i.field === 'weight'));
  assert.ok(validateEvent({ ...arrival, occurredAt: '2026-02-30T12:00:00.000Z' }).some(i => i.field === 'occurredAt'));
  assert.ok(validateEvent({ ...arrival, gateId: 'GATE_99' }).some(i => i.field === 'gateId'));
  assert.ok(validateEvent({ ...reset, weight: 20 }).some(i => i.field === 'weight'));
  assert.deepEqual(validateEvent({ ...arrival, queueSize: 0, containerId: null, riskScore: 150, riskLevel: 'high' }), []);
});

test('exemplo de evento publicado na documentação passa pelo validador real', () => {
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  const { validateEvent } = require('../validation/events');
  const document = readFileSync(resolve(__dirname, '../../../documentacao/api-contracts/simulation-events.md'), 'utf8');
  const examples = [...document.matchAll(/```json\s+([\s\S]*?)```/g)].map(match => JSON.parse(match[1]));
  const events = examples.filter(example => example.eventId);
  assert.ok(events.length > 0);
  for (const event of events) assert.deepEqual(validateEvent(event), []);
});
