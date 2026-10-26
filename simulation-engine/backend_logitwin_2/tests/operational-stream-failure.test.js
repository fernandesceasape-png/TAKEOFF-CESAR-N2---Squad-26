const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const service = require('../services/operationalStateService');
const simulation = require('../services/simulationService');

test('falha de snapshot/JSON no início, timer ou rajada encerra só o SSE e permite reconexão', { timeout: 10000 }, async t => {
  const original = service.getOperationalState;
  let fault = null;
  t.mock.method(service, 'getOperationalState', () => {
    if (fault === 'read') throw new Error('detalhe interno que não deve chegar ao cliente');
    const snapshot = original();
    if (fault === 'json') snapshot.circular = snapshot;
    return snapshot;
  });
  const app = require('../server');
  simulation.updateConfig({ running: false });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const [stage, failure] of [['initial', 'read'], ['timer', 'read'], ['timer', 'json'], ['burst', 'read']]) {
    fault = stage === 'initial' ? failure : null;
    const controller = new AbortController();
    t.after(() => controller.abort());
    const response = await fetch(`${base}/events/stream?replay=0`, { signal: controller.signal });
    const reader = response.body.getReader();
    let text = '';
    if (stage !== 'initial') {
      while (!text.includes('event: operations')) text += new TextDecoder().decode((await reader.read()).value);
      fault = failure;
      if (stage === 'timer') assert.doesNotThrow(() => t.mock.timers.tick(1000), failure);
      else simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_01', size: 1 });
    }
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += new TextDecoder().decode(chunk.value);
    }
    assert.doesNotMatch(text, /detalhe interno|circular|stack/);
    if (stage === 'initial') assert.doesNotMatch(text, /event: operations/);
    // O timer da conexão encerrada não pode continuar chamando a fonte defeituosa.
    assert.doesNotThrow(() => t.mock.timers.tick(15000));
    fault = null;
    assert.equal((await fetch(`${base}/operations/state`)).status, 200);
    controller.abort();
  }
});
