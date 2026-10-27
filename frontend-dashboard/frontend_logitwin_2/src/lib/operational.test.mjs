import test from 'node:test';
import assert from 'node:assert/strict';
const lib = await import('./operational.ts').catch(() => ({}));
const snapshot = (overrides = {}) => ({ sessionId: 'a', revision: 4, generatedAt: '2026-10-24T12:00:00.000Z',
  sequence: 4, source: { status: 'healthy' }, ...overrides });

test('REST gerado antes do evento SSE não retrocede o estado, mesmo com horário de consulta mais novo', () => {
  const current = snapshot();
  const delayed = snapshot({ revision: 5, sequence: 5, generatedAt: '2026-10-24T12:00:01.000Z' });
  assert.equal(lib.acceptOperationalSnapshot(current, delayed, 6), current);
  const caughtUp = { ...delayed, sequence: 6 };
  assert.equal(lib.acceptOperationalSnapshot(current, caughtUp, 6), caughtUp);
});

test('evento ao vivo antes do primeiro snapshot impede hidratação atrasada; nova sessão aceita sequência baixa', () => {
  assert.equal(lib.acceptOperationalSnapshot(null, snapshot(), 5), null);
  const restarted = snapshot({ sessionId: 'b', sequence: 1, revision: 1, generatedAt: '2026-10-24T12:01:00.000Z' });
  assert.equal(lib.acceptOperationalSnapshot(snapshot(), restarted, 200), restarted);
});

test('reconectando permanece distinto de fluxo definitivamente interrompido', () => {
  assert.equal(lib.operationalHealth(snapshot(), 'reconnecting', 1000, 1500), 'reconnecting');
});

test('conciliador usado pelo hook protege evento primeiro, snapshot primeiro e reset com REST em voo', () => {
  assert.equal(typeof lib.createOperationalReconciler, 'function');
  const sync = lib.createOperationalReconciler();
  const old = snapshot();
  sync.receiveSnapshot(old);
  const epoch = sync.generation;
  sync.observeEvent({ sequence: 6, eventType: 'queue.surge', emittedAt: '2026-10-24T12:00:02.000Z' }, true);
  assert.equal(sync.receiveSnapshot(snapshot({ sequence: 5, revision: 5, generatedAt: '2026-10-24T12:00:01.000Z' }), epoch), null);
  const current = snapshot({ sequence: 6, revision: 6, generatedAt: '2026-10-24T12:00:03.000Z' });
  assert.equal(sync.receiveSnapshot(current).snapshot, current);
  assert.equal(sync.observeEvent({ sequence: 6, eventType: 'queue.surge', emittedAt: '2026-10-24T12:00:02.000Z' }, true), true);
  sync.observeEvent({ sequence: 1, eventType: 'simulation.reset', emittedAt: '2026-10-24T12:00:04.000Z' }, true);
  assert.equal(sync.receiveSnapshot(current, epoch), null);
  assert.equal(sync.receiveSnapshot(current), null);
  const reset = snapshot({ sessionId: 'b', sequence: 1, revision: 1, generatedAt: '2026-10-24T12:00:04.000Z' });
  assert.equal(sync.receiveSnapshot(reset).changedSession, true);
  // Mesmo milissegundo: a resposta iniciada na sessão antiga continua inválida.
  assert.equal(sync.receiveSnapshot({ ...current, generatedAt: reset.generatedAt }, epoch), null);
  assert.equal(sync.observeEvent({ sequence: 1, eventType: 'simulation.reset', emittedAt: reset.generatedAt }, true), true);
  assert.ok(sync.receiveSnapshot(reset));
});

test('conciliador ignora replay inicial sem bloquear evento ao vivo nem snapshot de recuperação', () => {
  assert.equal(typeof lib.createOperationalReconciler, 'function');
  const sync = lib.createOperationalReconciler();
  const event = { sequence: 20, eventType: 'queue.surge', emittedAt: '2026-10-24T12:00:00.000Z' };
  assert.equal(sync.observeEvent(event, false), false);
  assert.ok(sync.receiveSnapshot(snapshot()));
  const fresh = lib.createOperationalReconciler();
  assert.equal(fresh.observeEvent(event, true), true);
  assert.equal(fresh.receiveSnapshot(snapshot()), null);
  assert.ok(fresh.receiveSnapshot(snapshot({ sequence: 20 })));
});
test('snapshot da nova sessão não retrocede evento recebido depois do reset', () => {
  const sync = lib.createOperationalReconciler();
  sync.receiveSnapshot(snapshot());
  const emittedAt = '2026-10-24T12:01:00.000Z';
  sync.observeEvent({ sequence: 1, eventType: 'simulation.reset', emittedAt }, true);
  sync.observeEvent({ sequence: 2, eventType: 'gate.arrival', emittedAt }, true);
  const delayed = snapshot({ sessionId: 'b', sequence: 1, revision: 1, generatedAt: emittedAt });
  assert.equal(sync.receiveSnapshot(delayed), null);
  assert.equal(sync.receiveSnapshot({ ...delayed, sequence: 2, revision: 2 })?.changedSession, true);
});

test('snapshot atrasado não sobrescreve estado novo; reset troca sessão; duplicata não soma', () => {
  assert.equal(typeof lib.acceptOperationalSnapshot, 'function');
  const current = snapshot();
  assert.equal(lib.acceptOperationalSnapshot(current, snapshot({ revision: 3 })), current);
  assert.equal(lib.acceptOperationalSnapshot(current, snapshot({ sessionId: 'b', generatedAt: '2026-10-24T11:59:59.000Z' })), current);
  const reset = snapshot({ sessionId: 'b', revision: 0, generatedAt: '2026-10-24T12:01:00.000Z' });
  assert.equal(lib.acceptOperationalSnapshot(current, reset), reset);
  assert.equal(lib.acceptOperationalSnapshot(reset, current), reset);
});
test('conexão aberta não mascara snapshot ausente, parado, atrasado ou com erro', () => {
  assert.equal(typeof lib.operationalHealth, 'function');
  assert.equal(lib.operationalHealth(null, 'connected', 0, 1000), 'waiting');
  assert.equal(lib.operationalHealth(snapshot(), 'connected', 1000, 8000), 'stale');
  assert.equal(lib.operationalHealth(snapshot(), 'disconnected', 1000, 1500), 'disconnected');
  assert.equal(lib.operationalHealth(snapshot({ source: { status: 'paused' } }), 'connected', 1000, 1500), 'paused');
  assert.equal(lib.operationalHealth(snapshot({ source: { status: 'error' } }), 'connected', 1000, 1500), 'error');
  assert.equal(lib.operationalHealth(snapshot(), 'connected', 1000, 1500), 'healthy');
});

test('consulta REST recente não mascara stream SSE sem sinal por seis segundos', () => {
  assert.equal(lib.operationalHealth(snapshot(), 'connected', 7900, 8000, 1000), 'stale');
  assert.equal(lib.operationalHealth(snapshot(), 'connected', 7900, 8000, 7900), 'healthy');
});

test('filtros mantêm visitas, cargas e contêineres no mesmo recorte', () => {
  const data = {
    deliveries: [
      { deliveryId: 'd1', orderId: 'p1', gateId: 'GATE_01', unitId: 'u1', status: 'queued' },
      { deliveryId: 'd2', orderId: 'p1', gateId: 'GATE_02', unitId: 'u2', status: 'loading' },
    ],
    visits: [{ visitId: 'v1', deliveryId: 'd1', status: 'queued' },
      { visitId: 'v2', deliveryId: 'd1', status: 'queued' }, { visitId: 'v3', deliveryId: 'd2', status: 'loading' }],
    containers: [{ containerId: 'c1', deliveryId: 'd1' }, { containerId: 'c2', deliveryId: 'd2' }],
  };
  const result = lib.selectOperational(data, { gateId: 'GATE_01', unitId: 'u1', status: 'queued' });
  assert.deepEqual(result.summary, { orders: 1, deliveries: 1, containers: 1, queued: 2, loading: 0, inYard: 2, completed: 0 });
  assert.equal(lib.selectOperational(data, { gateId: 'GATE_01', unitId: 'u2', status: '' }).summary.inYard, 0);
});

test('payload malformado não é aceito como estado operacional', () => {
  for (const value of [null, [], {}, snapshot(), { ...snapshot(), deliveries: 'inválido' }]) {
    assert.equal(lib.isOperationalSnapshot(value), false);
  }
});

const fullSnapshot = () => ({
  ...snapshot(), contractVersion: '1.0.0', tick: 1, lastEventAt: null, lastEmittedAt: null,
  source: { kind: 'simulated', label: 'SAP simulado', status: 'healthy', lastTickAt: '2026-10-24T12:00:00.000Z',
    staleAfterMs: 10000, error: null, unmappedTelemetry: null },
  config: { running: true, frequencyMs: 1000, slaWaitMinutes: 30, maxQueueSize: 6 },
  options: { gateIds: ['GATE_01'], unitIds: ['u1'], statuses: ['not_arrived', 'queued', 'loading', 'completed'] },
  summary: { orders: 1, deliveries: 1, containers: 1, queued: 1, loading: 0, inYard: 1,
    completedDeliveries: 0, occupiedDocks: 0, unavailableDocks: 0 },
  vehicles: { count: null, reason: 'Fonte sem veículos' },
  gates: [{ gateId: 'GATE_01', status: 'available', unavailableTicksLeft: 0, queueSize: 1,
    longestWaitMinutes: 0, loadingDeliveryId: null, riskLevel: 'low', riskScore: 17 }],
  deliveries: [{ deliveryId: 'd1', orderId: 'p1', gateId: 'GATE_01', unitId: 'u1', containerId: 'c1',
    material: 'Carga', weight: 10, weightUnit: 'TO', status: 'queued', activeVisits: 1 }],
  visits: [{ visitId: 'v1', deliveryId: 'd1', gateId: 'GATE_01', status: 'queued', waitMinutes: 0 }],
  orders: [{ orderId: 'p1', deliveryIds: ['d1'], status: 'active' }],
  containers: [{ containerId: 'c1', deliveryId: 'd1', status: 'queued', eligibleForRecommendation: true }],
});

test('validação cobre configuração, telemetria, contagens e pedidos antes de renderizar', () => {
  assert.equal(lib.isOperationalSnapshot(fullSnapshot()), true);
  const telemetry = fullSnapshot();
  telemetry.source.unmappedTelemetry = { eventId: 't1', occurredAt: telemetry.generatedAt, receivedAt: telemetry.generatedAt };
  assert.equal(lib.isOperationalSnapshot(telemetry), true);
  for (const [path, invalid] of [
    ['config.running', 'true'], ['config.frequencyMs', 0], ['config.frequencyMs', '1000'],
    ['source.unmappedTelemetry', {}], ['source.unmappedTelemetry', { eventId: 't1', occurredAt: 'inválido', receivedAt: telemetry.generatedAt }],
    ['source.staleAfterMs', -1], ['source.label', {}], ['summary.queued', -1], ['summary.loading', '1'],
    ['summary', null], ['orders', null], ['orders', [{ orderId: 'p1', deliveryIds: null, status: 'active' }]],
    ['orders', [{ orderId: 'p1', deliveryIds: ['d1'], status: 'inventado' }]],
    ['tick', -1], ['contractVersion', null], ['vehicles.count', -1], ['options.statuses', ['inventado']],
    ['gates.0.unavailableTicksLeft', -1],
  ]) {
    const value = fullSnapshot();
    const keys = path.split('.'); const key = keys.pop();
    const parent = keys.reduce((obj, segment) => obj[segment], value);
    parent[key] = invalid;
    assert.equal(lib.isOperationalSnapshot(value), false, path);
  }
});

test('histórico de falhas é opcional para compatibilidade, mas validado quando presente', () => {
  const value = fullSnapshot();
  const failure = { kind: 'validation', count: 1, message: 'Telemetria rejeitada', lastAt: value.generatedAt };
  value.source.failures = [failure];
  assert.equal(lib.isOperationalSnapshot(value), true);
  for (const invalid of [null, {}, [null], [failure, failure], [{ ...failure, count: 0 }],
    [{ ...failure, count: '1' }], [{ ...failure, kind: 'qualquer' }], [{ ...failure, lastAt: 'inválido' }]]) {
    assert.equal(lib.isOperationalSnapshot({ ...value, source: { ...value.source, failures: invalid } }), false);
  }
});
