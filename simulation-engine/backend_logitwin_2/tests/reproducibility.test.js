const test = require('node:test');
const assert = require('node:assert/strict');
const simulation = require('../services/simulationService');

test.after(() => simulation.stopSimulation());

function withoutTimestamps(event) {
  const { occurredAt, emittedAt, timestamps, ...rest } = event;
  return rest;
}

function runScenario() {
  simulation.resetSimulation();
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_02', size: 9 });
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_01', durationTicks: 20 });

  return {
    events: simulation.listEvents({ limit: 100 }).value.map(withoutTimestamps),
    gates: simulation.getGatesSnapshot().gates,
  };
}

test('reset com a mesma seed reproduz o cenário com os mesmos campos', () => {
  simulation.stopSimulation();
  simulation.updateConfig({ running: false, seed: 42 });

  const first = runScenario();
  const second = runScenario();

  assert.ok(first.events.length > 0);
  assert.deepEqual(second, first);
});