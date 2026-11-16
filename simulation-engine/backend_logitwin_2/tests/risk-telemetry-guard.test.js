const test = require('node:test');
const assert = require('node:assert/strict');

// Antes de carregar o motor: os arquivos de teste rodam em paralelo e o histórico real não é tocado.
const storage = require('../services/storageService');
storage.persistEvent = () => {};
storage.loadPersistedEvents = () => [];

const simulation = require('../services/simulationService');
const monitor = require('../services/riskMonitorService');

test('telemetria genérica com tipo crítico não abre alerta nem suspende sugestões', t => {
  t.after(() => simulation.stopSimulation());
  simulation.updateConfig({ running: false });
  simulation.resetSimulation();
  for (const [index, eventType] of ['queue.surge', 'gate.unavailable', 'gate.loading_finished'].entries()) {
    for (const gateId of ['GATE_01', 'GATE_02']) {
      const { duplicated } = simulation.ingestTelemetryEvent({ eventId: `EVT-P6-${index}-${gateId}`, eventType, gateId });
      assert.equal(duplicated, false);
    }
  }
  const state = monitor.getRiskState();
  assert.deepEqual(state.alerts.open, []);
  assert.equal(state.recommendations.suspended, false);
  assert.equal(state.gates.length, 5);
  assert.ok(state.gates.every(gate => gate.history.completedVisits === 0));
});

test('telemetria de pico não dispensa a persistência de uma fila que acabou de subir', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => simulation.stopSimulation());
  simulation.updateConfig({ running: false, arrivalProbability: 1, tickMinutes: 5, frequencyMs: 250, seed: 42 });
  simulation.resetSimulation();
  // Doca fora: a fila cresce pelas chegadas normais, sem evento de estresse de fila.
  const gateId = 'GATE_01';
  simulation.triggerStress({ type: 'dock_down', gateId, durationTicks: 1000 });
  simulation.updateConfig({ running: true });
  const queue = () => monitor.getRiskState().gates.find(gate => gate.gateId === gateId).factors.queue.level;
  for (let i = 0; i < 1000 && queue() === 'low'; i += 1) t.mock.timers.tick(250);
  assert.notEqual(queue(), 'low');

  const queueAlerts = () => monitor.getRiskState().alerts.open.filter(alert => alert.gateId === gateId && alert.cause === 'queue');
  assert.equal(queueAlerts().length, 0, 'primeira leitura alta ainda não persistiu');
  simulation.ingestTelemetryEvent({ eventId: 'EVT-P6-PICO', eventType: 'queue.surge', gateId });
  assert.equal(queueAlerts().length, 0, 'telemetria não abre o alerta crítico');
  t.mock.timers.tick(250);
  assert.equal(queueAlerts().length, 1, 'a segunda leitura confirma pela persistência');
  assert.equal(queueAlerts()[0].trigger, 'persistence');
  simulation.updateConfig({ running: false });
});
