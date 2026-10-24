const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { once } = require('node:events');

const app = require('../server');
const simulation = require('../services/simulationService');
const { loadPersistedEvents } = require('../services/storageService');

const STORAGE_PATH = path.resolve(__dirname, '../data/telemetry_events.json');
const { before, after, beforeEach } = test;

let server;
let base;
let originalStorage = null;

function payload(overrides = {}) {
  return {
    eventId: 'EVT-TEST-0001',
    eventType: 'gate.arrival',
    gateId: 'GATE_01',
    occurredAt: '2026-10-23T12:00:00.000Z',
    details: { source: 'telemetry-test' },
    ...overrides,
  };
}

async function postTelemetry(body) {
  const response = await fetch(`${base}/events/telemetry`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  return {
    status: response.status,
    body: await response.json(),
  };
}

before(async () => {
  if (fs.existsSync(STORAGE_PATH)) {
    originalStorage = fs.readFileSync(STORAGE_PATH, 'utf8');
  }

  fs.writeFileSync(STORAGE_PATH, '[]', 'utf8');

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  simulation.stopSimulation();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));

  if (originalStorage === null) {
    if (fs.existsSync(STORAGE_PATH)) fs.unlinkSync(STORAGE_PATH);
  } else {
    fs.writeFileSync(STORAGE_PATH, originalStorage, 'utf8');
  }
});

beforeEach(() => {
  fs.writeFileSync(STORAGE_PATH, '[]', 'utf8');
  simulation.updateConfig({ running: false });
  simulation.resetSimulation();
});

test('payload válido retorna 201 e persiste o evento', async () => {
  const response = await postTelemetry(payload({ eventId: 'EVT-TEST-0001' }));

  assert.equal(response.status, 201);
  assert.equal(response.body.event.eventId, 'EVT-TEST-0001');
  assert.equal(response.body.event.occurredAt, '2026-10-23T12:00:00.000Z');
  assert.ok(response.body.event.timestamps?.ingestedAt);

  const stored = loadPersistedEvents();
  assert.equal(stored.length, 1);
  assert.equal(stored[0].eventId, 'EVT-TEST-0001');
});

test('gateId inválido retorna 400 e não persiste', async () => {
  const response = await postTelemetry(payload({
    eventId: 'EVT-TEST-0002',
    gateId: 'GATE_99',
  }));

  assert.equal(response.status, 400);
  assert.equal(loadPersistedEvents().length, 0);
});

test('eventType ausente retorna 400', async () => {
  const { eventType, ...withoutType } = payload({ eventId: 'EVT-TEST-0003' });
  const response = await postTelemetry(withoutType);

  assert.equal(response.status, 400);
  assert.equal(loadPersistedEvents().length, 0);
});

test('eventType desconhecido retorna 400', async () => {
  const response = await postTelemetry(payload({
    eventId: 'EVT-TEST-0004',
    eventType: 'evento.invalido',
  }));

  assert.equal(response.status, 400);
  assert.equal(loadPersistedEvents().length, 0);
});

test('occurredAt inválido retorna 400', async () => {
  const response = await postTelemetry(payload({
    eventId: 'EVT-TEST-0005',
    occurredAt: '2026-02-30T12:00:00.000Z',
  }));

  assert.equal(response.status, 400);
  assert.equal(loadPersistedEvents().length, 0);
});

test('eventId duplicado retorna 200 e não cria outro evento', async () => {
  const first = await postTelemetry(payload({ eventId: 'EVT-TEST-0006' }));
  assert.equal(first.status, 201);

  const second = await postTelemetry(payload({ eventId: 'EVT-TEST-0006' }));
  assert.equal(second.status, 200);
  assert.equal(second.body.event.eventId, 'EVT-TEST-0006');
  assert.equal(loadPersistedEvents().length, 1);
});

test('evento com occurredAt atrasado entra ordenado', async () => {
  await postTelemetry(payload({
    eventId: 'EVT-TEST-LATE',
    occurredAt: '2026-10-23T10:00:00.000Z',
  }));

  await postTelemetry(payload({
    eventId: 'EVT-TEST-EARLY',
    occurredAt: '2026-10-23T09:00:00.000Z',
  }));

  const ids = simulation
    .listEvents({ limit: 50 })
    .value
    .map(event => event.eventId)
    .filter(id => id.startsWith('EVT-TEST-'));

  assert.deepEqual(ids, ['EVT-TEST-EARLY', 'EVT-TEST-LATE']);
});

test('duplicata depois do reset retorna 200 e não duplica no arquivo', async () => {
  const first = await postTelemetry(payload({ eventId: 'EVT-TEST-0007' }));
  assert.equal(first.status, 201);

  simulation.resetSimulation();

  const second = await postTelemetry(payload({ eventId: 'EVT-TEST-0007' }));
  assert.equal(second.status, 200);
  assert.equal(loadPersistedEvents().length, 1);
});