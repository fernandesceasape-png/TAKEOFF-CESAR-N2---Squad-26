const test = require('node:test');
const assert = require('node:assert/strict');

test('falha curta do motor permanece no snapshot mesmo após tick recuperado', t => {
  const risk = require('../services/riskService');
  const original = risk.classifyRisk;
  let failNext = false;
  t.mock.method(risk, 'classifyRisk', (...args) => {
    if (failNext) { failNext = false; throw new Error('erro transitório de teste'); }
    return original(...args);
  });
  const simulation = require('../services/simulationService');
  const { getOperationalState } = require('../services/operationalStateService');
  t.after(() => simulation.stopSimulation());
  t.mock.timers.enable({ apis: ['setTimeout'] });
  simulation.updateConfig({ running: false, frequencyMs: 250, arrivalProbability: 1 });
  simulation.resetSimulation();
  simulation.updateConfig({ running: true });
  failNext = true;
  t.mock.timers.tick(250);
  assert.equal(getOperationalState().source.status, 'error');
  t.mock.timers.tick(250);
  const recovered = getOperationalState();
  assert.equal(recovered.source.status, 'healthy');
  assert.equal(recovered.source.error, null);
  assert.equal(recovered.source.failures[0].kind, 'simulation');
  assert.equal(recovered.source.failures[0].count, 1);
  assert.doesNotMatch(JSON.stringify(recovered.source.failures), /transitório de teste/);
});
