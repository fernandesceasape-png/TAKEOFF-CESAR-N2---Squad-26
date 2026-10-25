const test = require('node:test');
const assert = require('node:assert/strict');
const simulation = require('../services/simulationService');

test('snapshot operacional acompanha fila, carregamento, liberação e reset sem inventar veículos', async t => {
  assert.equal(typeof simulation.getOperationalBasis, 'function');
  const { getOperationalState } = require('../services/operationalStateService');
  t.after(() => simulation.stopSimulation());
  simulation.updateConfig({ running: false, arrivalProbability: 0, tickMinutes: 60, frequencyMs: 250 });
  simulation.resetSimulation();
  const empty = getOperationalState();
  assert.equal(empty.source.kind, 'simulated');
  assert.equal(empty.source.status, 'paused');
  assert.equal(empty.vehicles.count, null);
  assert.equal(empty.summary.inYard, 0);
  assert.equal(empty.deliveries.length, 28);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_01', size: 2 });
  const queue = getOperationalState();
  assert.equal(queue.summary.queued, 2);
  assert.equal(queue.summary.inYard, 2);
  assert.equal(new Set(queue.visits.map(v => v.visitId)).size, 2);
  assert.ok(queue.lastEventAt);
  assert.ok(queue.orders.some(o => o.status === 'active'));
  const byGate = getOperationalState({ gateId: 'GATE_02' });
  assert.equal(byGate.summary.inYard, 0);
  assert.ok(byGate.deliveries.every(d => d.gateId === 'GATE_02'));
  assert.throws(() => getOperationalState({ gateId: 'INVALID' }), /Filtro/);
  simulation.updateConfig({ running: true });
  await new Promise(resolve => setTimeout(resolve, 300));
  const loading = getOperationalState();
  assert.equal(loading.summary.loading, 1);
  assert.equal(loading.summary.queued, 1);
  assert.equal(loading.source.status, 'healthy');
  await new Promise(resolve => setTimeout(resolve, 550));
  simulation.updateConfig({ running: false });
  const finished = getOperationalState();
  assert.equal(finished.summary.inYard, 0);
  assert.ok(finished.summary.completedDeliveries > 0);
  assert.ok(finished.revision > queue.revision);
  simulation.resetSimulation();
  const reset = getOperationalState();
  assert.notEqual(reset.sessionId, empty.sessionId);
  assert.equal(reset.summary.completedDeliveries, 0);
});

test('filtros e saúde: limite exato de atraso, pausa e erro têm significado distinto', () => {
  assert.equal(typeof simulation.getOperationalBasis, 'function');
  const { consolidateState } = require('../services/operationalStateService');
  const basis = simulation.getOperationalBasis();
  const now = Date.parse('2026-10-24T12:00:30.000Z');
  basis.lastTickAt = '2026-10-24T12:00:00.000Z';
  basis.config = { ...basis.config, running: true, frequencyMs: 1000 };
  assert.equal(consolidateState(basis, {}, now).source.status, 'stale');
  basis.lastTickAt = new Date(now).toISOString();
  assert.equal(consolidateState(basis, {}, now).source.status, 'healthy');
  basis.error = 'Falha no processamento';
  assert.equal(consolidateState(basis, {}, now).source.status, 'error');
  basis.error = null;
  basis.config.running = false;
  assert.equal(consolidateState(basis, {}, now).source.status, 'paused');
  assert.throws(() => consolidateState(basis, { status: 'inventado' }, now), /Filtro/);
  assert.throws(() => consolidateState(basis, { constructor: 'x' }, now), /Filtro/);
  assert.throws(() => consolidateState(basis, { gateId: ['GATE_01'] }, now), /Filtro/);
});

test('filtrar entregas concluídas não conclui um pedido ainda parcial', () => {
  const { consolidateState } = require('../services/operationalStateService');
  const basis = simulation.getOperationalBasis();
  const cargo = basis.catalog[0];
  basis.catalog = [cargo, { ...cargo, deliveryId: 'OUTRA_ENTREGA' }];
  basis.visits = [];
  basis.completedDeliveryIds = [cargo.deliveryId];
  const result = consolidateState(basis, { status: 'completed' });
  assert.equal(result.deliveries.length, 1);
  assert.equal(result.orders[0].status, 'partial');
  assert.equal(result.orders[0].deliveryIds.length, 2);
});

test('SSE inclui estado coerente e reconexão preserva o estado sem contar a fila duas vezes', { timeout: 10000 }, async t => {
  const { once } = require('node:events');
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  simulation.updateConfig({ running: false }); simulation.resetSimulation();
  const before = await (await fetch(`${base}/operations/state`)).json();
  const controller = new AbortController(); t.after(() => controller.abort());
  const response = await fetch(`${base}/events/stream?replay=0`, { signal: controller.signal });
  const reader = response.body.getReader();
  let buffered = '';
  async function until(predicate) {
    while (true) {
      const parts = buffered.split('\n\n'); buffered = parts.pop();
      for (const frame of parts) {
        const line = frame.split('\n').find(l => l.startsWith('data: '));
        if (line && predicate(frame, JSON.parse(line.slice(6)))) return JSON.parse(line.slice(6));
      }
      const chunk = await reader.read();
      assert.equal(chunk.done, false);
      buffered += new TextDecoder().decode(chunk.value);
    }
  }
  await until(frame => frame.startsWith('event: operations'));
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_02', size: 3 });
  const pushed = await until((frame, value) => frame.startsWith('event: operations') && value.summary.queued === 3);
  const queried = await (await fetch(`${base}/operations/state`)).json();
  assert.deepEqual(pushed.visits, queried.visits);
  assert.equal(queried.sessionId, before.sessionId);
  assert.equal(queried.summary.inYard, 3);
  for (const query of ['gateId=BAD', 'constructor=x', 'unitId=', 'status=BAD', 'gateId=GATE_01&gateId=GATE_02']) {
    assert.equal((await fetch(`${base}/operations/state?${query}`)).status, 400, query);
  }
  const units = queried.options.unitIds;
  const filtered = await (await fetch(`${base}/operations/state?unitId=${units[0]}`)).json();
  assert.ok(filtered.deliveries.every(d => d.unitId === units[0]));
  await reader.cancel(); controller.abort();
  const retry = new AbortController(); t.after(() => retry.abort());
  const reconnected = await fetch(`${base}/events/stream?replay=0`, {
    headers: { 'Last-Event-ID': String(before.sequence) }, signal: retry.signal,
  });
  const retryReader = reconnected.body.getReader();
  const text = new TextDecoder().decode((await retryReader.read()).value);
  assert.match(text, /gate.arrival/);
  assert.match(text, /event: operations/);
  assert.equal((await (await fetch(`${base}/operations/state`)).json()).summary.inYard, 3);
  await retryReader.cancel(); retry.abort();
});
