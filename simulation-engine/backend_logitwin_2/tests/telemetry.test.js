const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// Precisa ser definido antes de carregar o servidor: o storage resolve o caminho na importação.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-telemetry-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');

const app = require('../server');
const simulation = require('../services/simulationService');
const { loadPersistedEvents } = require('../services/storageService');

const STORAGE_PATH = process.env.TELEMETRY_EVENTS_PATH;
const { before, after, beforeEach } = test;

let server;
let base;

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
  fs.writeFileSync(STORAGE_PATH, '[]', 'utf8');

  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  simulation.stopSimulation();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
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

test('rejeição de telemetria fica visível após ingestão válida e só limpa no reset', async () => {
  assert.equal((await postTelemetry(payload({ gateId: 'GATE_99' }))).status, 400);
  assert.equal((await postTelemetry(payload())).status, 201);
  const snapshot = await (await fetch(`${base}/operations/state`)).json();
  assert.equal(snapshot.source.failures[0].kind, 'validation');
  assert.equal(snapshot.source.failures[0].count, 1);
  assert.ok(Date.parse(snapshot.source.failures[0].lastAt));
  simulation.resetSimulation();
  assert.deepEqual((await (await fetch(`${base}/operations/state`)).json()).source.failures, []);
});

test('JSON malformado na ingestão também deixa aviso sem expor o conteúdo', async () => {
  const response = await fetch(`${base}/events/telemetry`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"segredo":',
  });
  assert.equal(response.status, 400);
  const snapshot = await (await fetch(`${base}/operations/state`)).json();
  assert.equal(snapshot.source.failures[0].kind, 'validation');
  assert.doesNotMatch(JSON.stringify(snapshot.source.failures), /segredo/);
});

test('falha de gravação não publica evento nem confirma sucesso; retentativa persiste uma vez', async t => {
  const original = fs.writeFileSync;
  const before = simulation.getOperationalBasis().sequence;
  const received = [];
  const unsubscribe = simulation.subscribe(event => received.push(event));
  t.after(unsubscribe);
  const write = t.mock.method(fs, 'writeFileSync', (file, ...args) => {
    if (String(file).startsWith(STORAGE_PATH)) throw new Error('caminho privado / senha');
    return original(file, ...args);
  });
  const failed = await postTelemetry(payload());
  assert.equal(failed.status, 503);
  assert.doesNotMatch(JSON.stringify(failed.body), /privado|senha/);
  assert.equal(received.length, 0);
  assert.equal(simulation.getOperationalBasis().sequence, before);
  assert.equal(fs.readFileSync(STORAGE_PATH, 'utf8'), '[]');
  write.mock.restore();
  assert.equal((await postTelemetry(payload())).status, 201);
  assert.equal((await postTelemetry(payload())).status, 200);
  assert.equal(received.length, 1);
  assert.equal(loadPersistedEvents().length, 1);
  const snapshot = await (await fetch(`${base}/operations/state`)).json();
  assert.equal(snapshot.source.failures[0].kind, 'persistence');
  assert.doesNotMatch(JSON.stringify(snapshot.source.failures), /privado|senha/);
});

test('arquivo corrompido impede ingestão sem sobrescrever histórico', async () => {
  fs.writeFileSync(STORAGE_PATH, '{incompleto', 'utf8');
  assert.equal((await postTelemetry(payload())).status, 503);
  assert.equal(fs.readFileSync(STORAGE_PATH, 'utf8'), '{incompleto');
  assert.equal(simulation.getOperationalBasis().unmappedTelemetry, null);
});

test('falha ao substituir arquivo preserva eventos anteriores e remove temporário', async t => {
  assert.equal((await postTelemetry(payload({ eventId: 'EVT-SAVED' }))).status, 201);
  const original = fs.readFileSync(STORAGE_PATH, 'utf8');
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('disco indisponível'); });
  assert.equal((await postTelemetry(payload({ eventId: 'EVT-RETRY' }))).status, 503);
  assert.equal(fs.readFileSync(STORAGE_PATH, 'utf8'), original);
  assert.equal(fs.readdirSync(path.dirname(STORAGE_PATH)).filter(name => name.endsWith('.tmp')).length, 0);
  rename.mock.restore();
  assert.equal((await postTelemetry(payload({ eventId: 'EVT-RETRY' }))).status, 201);
  assert.equal(loadPersistedEvents().length, 2);
});
