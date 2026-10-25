import test from 'node:test';
import assert from 'node:assert/strict';
const lib = await import('./operational.ts').catch(() => ({}));
const snapshot = (overrides = {}) => ({ sessionId: 'a', revision: 4, generatedAt: '2026-10-24T12:00:00.000Z',
  source: { status: 'healthy' }, ...overrides });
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
