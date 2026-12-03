const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// P10, item 1: o produto inteiro por HTTP. Todo arquivo gravado vai para um diretório temporário.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-p10-flow-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.RECOMMENDATION_DECISIONS_FILE = path.join(TEMP_DIR, 'recommendation_decisions.json');
process.env.SIMULATION_LOG = 'false';

const REAL_FILES = ['telemetry_events.json', 'recommendation_decisions.json'].map(name => path.join(__dirname, '../data', name));
const snapshot = () => REAL_FILES.map(file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null));
const realBefore = snapshot();

const app = require('../server');
const simulation = require('../services/simulationService');
const { FLOW_STAGES, runFullFlow, measureCriticalEventLatency, measureRestLatency } = require('../services/p10FlowService');
const { LATENCY_TARGET_MS } = require('../services/p10ValidationService');

let server;
let base;

test.before(async () => {
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  simulation.stopSimulation();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  fs.rmSync(TEMP_DIR, { recursive: true, force: true });
});

test('fluxo completo: evento → validação → estado → previsão → alerta → recomendação → decisão', { timeout: 60000 }, async () => {
  const result = await runFullFlow({ base });
  const failed = result.stages.filter(stage => !stage.passed);
  assert.deepEqual(failed.map(stage => `${stage.id}: ${stage.error ?? 'não executada'}`), []);
  assert.deepEqual(result.stages.map(stage => stage.id), FLOW_STAGES.map(([id]) => id), 'as sete etapas, na ordem do card');
  assert.equal(result.passed, true);

  // A cadeia amarra uma etapa na outra: o mesmo gate, o mesmo alerta e a mesma decisão do começo ao fim.
  const { chain } = result;
  for (const key of ['sessionId', 'eventId', 'issueId', 'alertId', 'decisionId']) assert.ok(chain[key], `cadeia sem ${key}`);
  const byId = Object.fromEntries(result.stages.map(stage => [stage.id, stage.evidence]));
  assert.equal(byId.estado.sessionId, chain.sessionId);
  assert.equal(byId.alerta.openAlerts.some(alert => alert.alertId === chain.alertId), true, 'o alerta da previsão está entre os abertos');
  assert.equal(byId.recomendacao.usesForecast, true, 'a recomendação nasce da previsão, não só do risco atual');
  assert.equal(byId.decisao.decisionId, chain.decisionId);
  assert.equal(byId.decisao.selected, byId.recomendacao.options[0], 'aceitar é a primeira sugestão');
});

test('uma etapa que falha interrompe as seguintes em vez de seguir com dados inconsistentes', { timeout: 30000 }, async t => {
  // Backend de mentira: aceita a configuração, mas recusa a telemetria com 500.
  const fake = http.createServer((req, res) => {
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.url === '/events/stream?replay=0') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      return res.write(': ok\n\n');
    }
    if (req.url === '/events/telemetry') return reply(500, { error: 'Erro interno do servidor' });
    return reply(200, { sessionId: 'SESSAO-FALSA' });
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => { fake.closeAllConnections(); fake.close(); });

  const result = await runFullFlow({ base: `http://127.0.0.1:${fake.address().port}` });
  assert.equal(result.passed, false);
  assert.equal(result.stages.length, FLOW_STAGES.length);
  assert.match(result.stages[0].error, /telemetria válida respondeu 500/);
  assert.ok(result.stages.slice(1).every(stage => stage.passed === false && stage.skipped === true), 'as etapas seguintes não rodam');
});

test('sem backend na porta, o fluxo recusa em vez de declarar sucesso', async () => {
  await assert.rejects(runFullFlow({ base: 'http://127.0.0.1:1' }));
});

test('latência: todo evento crítico chega ao cliente em menos de 2 s (SLA-4)', { timeout: 60000 }, async () => {
  const latency = await measureCriticalEventLatency({ base, samples: 25 });
  assert.deepEqual(latency.failures, []);
  assert.equal(latency.summary.count, 25);
  assert.ok(latency.summary.maxMs < LATENCY_TARGET_MS, `pior caso ${latency.summary.maxMs} ms`);
  assert.equal(latency.passed, true);
});

test('latência: as consultas que o dashboard repete respondem em menos de 2 s', { timeout: 60000 }, async () => {
  const rest = await measureRestLatency({ base, rounds: 20 });
  assert.deepEqual(Object.keys(rest.byPath).sort(), ['/operations/state', '/recommendations', '/risk/state', '/simulation/gates']);
  for (const [route, item] of Object.entries(rest.byPath)) {
    assert.equal(item.summary.count, 20, route);
    assert.ok(item.summary.maxMs < LATENCY_TARGET_MS, `${route} pior caso ${item.summary.maxMs} ms`);
  }
  assert.equal(rest.passed, true);
});

test('a validação não gravou nos arquivos reais de dados', () => {
  assert.deepEqual(snapshot(), realBefore);
});
