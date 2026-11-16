const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

test('API mantém pedidos, SSE e cenários válidos, expõe auditoria e recusa entradas sem efeitos', { timeout: 10000 }, async t => {
  const app = require('../server');
  const simulation = require('../services/simulationService');
  const { validateEvent } = require('../validation/events');
  assert.equal(typeof app.listen, 'function');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, method = 'GET', body) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  const orders = await call('/orders');
  assert.equal(orders.status, 200); assert.equal(orders.body.length, 11);
  const quality = await call('/data-quality');
  assert.equal(quality.status, 200); assert.equal(quality.body.issues.length, 5);
  const suggestions = await call('/containers/suggestions');
  assert.equal(suggestions.status, 200);
  assert.ok(suggestions.body.suggestions.length > 0);
  assert.ok(suggestions.body.suggestions.every(s => s.bestMatch === null || s.bestMatch.fits));
  assert.equal((await call('/sap/status')).status, 200);
  await call('/simulation/config', 'PUT', { running: false });
  await call('/simulation/reset', 'POST');
  for (const body of [{ size: null }, { size: -1 }, { size: '8' }, { unexpected: true }]) {
    const bad = await call('/simulation/stress', 'POST', { type: 'queue_surge', gateId: 'GATE_01', ...body });
    assert.equal(bad.status, 400); assert.ok(bad.body.details.length);
  }
  for (const body of [{ running: 'false' }, { tickMinutes: null }, { constructor: 1 }, JSON.parse('{"__proto__":1}')]) {
    assert.equal((await call('/simulation/config', 'PUT', body)).status, 400);
  }
  assert.equal((await call('/events')).body.count, 1);
  assert.equal((await call('/events?limit=')).status, 400);
  const malformed = await fetch(base + '/simulation/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400); assert.match((await malformed.json()).error, /JSON/);
  assert.equal(malformed.headers.get('x-contract-version'), '1.0.0');

  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(base + '/events/stream?replay=0', { signal: controller.signal });
  assert.match(stream.headers.get('content-type'), /text\/event-stream/);
  const reader = stream.body.getReader();
  const stress = await call('/simulation/stress', 'POST', { type: 'queue_surge', gateId: 'GATE_01', size: 1 });
  assert.equal(stress.status, 200);
  let text = '';
  while (!text.includes('queue.surge')) text += new TextDecoder().decode((await reader.read()).value);
  // Eventos nomeados P4 têm outro contrato; os eventos normais P2 continuam válidos.
  const frames = text.split('\n\n');
  assert.ok(frames.some(frame => frame.startsWith('event: operations')));
  const streamed = frames.filter(frame => !frame.startsWith('event: operations'))
    .flatMap(frame => frame.split('\n').filter(line => line.startsWith('data: ')))
    .map(line => JSON.parse(line.slice(6)));
  assert.ok(streamed.some(e => e.eventType === 'gate.arrival'));
  streamed.forEach(e => assert.deepEqual(validateEvent(e), []));
  await reader.cancel(); controller.abort();

  assert.equal((await call('/simulation/stress', 'POST', { type: 'dock_down', gateId: 'GATE_01', durationTicks: 1 })).status, 200);
  assert.equal((await call('/simulation/stress', 'POST', { type: 'dock_down', gateId: 'GATE_01' })).status, 409);
  await call('/simulation/config', 'PUT', { running: true, frequencyMs: 250, tickMinutes: 60, arrivalProbability: 0 });
  // Exercita ticks reais: restauração, início e conclusão da carga no motor.
  await new Promise(resolve => setTimeout(resolve, 900));
  await call('/simulation/config', 'PUT', { running: false });
  const events = (await call('/events')).body.value;
  for (const type of ['gate.restored', 'gate.loading_started', 'gate.loading_finished']) assert.ok(events.some(e => e.eventType === type), type);
  events.forEach(e => assert.deepEqual(validateEvent(e), []));
  const gates = (await call('/simulation/gates')).body.gates;
  assert.equal(gates.length, 5);
  assert.equal(gates.find(g => g.gateId === 'GATE_01').status, 'available');
});
