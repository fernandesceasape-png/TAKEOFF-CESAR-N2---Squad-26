const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

// Os servidores de teste gravam num arquivo temporário; o histórico real do repositório não pode mudar.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p8-http-'));
const tempFile = path.join(dir, 'history.json');
process.env.RECOMMENDATION_DECISIONS_FILE = tempFile;
const realFile = path.join(__dirname, '../data/recommendation_decisions.json');
const snapshot = () => fs.existsSync(realFile) ? fs.readFileSync(realFile, 'utf8') : null;

const express = require('express');
const app = require('../server');
const data = require('../data/data.json');
const { createRecommendationsRouter } = require('../routes/recommendations');
const { createWorkflow } = require('../services/recommendationDecisions');
const { createRecommendationEvaluator } = require('../services/recommendationService');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

async function listen(handler, t) {
  const server = handler.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return 'http://127.0.0.1:' + server.address().port;
}

test('HTTP real: catálogo cita a P8 e a previsão chega a GET /recommendations', async t => {
  const base = await listen(app, t);
  const index = await (await fetch(base + '/')).json();
  const routes = index.endpoints.map(e => e.method + ' ' + e.path);
  for (const route of ['GET /recommendations', 'POST /recommendations/decisions', 'POST /recommendations/decisions/:id/outcome'])
    assert.ok(routes.includes(route), route + ' ausente em GET /');
  const view = await (await fetch(base + '/recommendations')).json();
  assert.equal(view.blocked, null);
  assert.equal(view.forecast.available, true, 'previsão do servidor não chegou ao caminho da API');
});

test('HTTP: decisão 201, resultado e reserva cruzada com /containers/suggestions', async t => {
  const before = snapshot();
  // Par compatível só em memória: o dump versionado não tem nenhum com a política estrita (ver teste do dump).
  const sample = structuredClone(data);
  const item = sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === '0080099993');
  item.matnr = sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === '0080099888').matnr;
  const workflow = createWorkflow({ file: tempFile, evaluate: createRecommendationEvaluator({ data: sample }) });
  const local = express();
  local.use(express.json());
  local.use('/recommendations', createRecommendationsRouter({ workflow }));
  local.use('/containers', require('../routes/containers'));
  local.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message }));
  const base = await listen(local, t);
  const json = { 'Content-Type': 'application/json' };

  const view = await (await fetch(base + '/recommendations')).json();
  const group = view.groups.find(g => g.id === 'delivery:0080099993');
  assert.equal(group.options[0].resource, 'CONT_998878');

  // O legado usa o data.json real e lê o mesmo histórico (RECOMMENDATION_DECISIONS_FILE).
  const suggestions = async () => (await fetch(base + '/containers/suggestions')).json();
  const offered = async () => (await suggestions()).suggestions.some(s => s.candidates.some(c => c.containerId === 'CONT_998878'));
  assert.ok(await offered());

  const decision = await fetch(base + '/recommendations/decisions', { method: 'POST', headers: json,
    body: JSON.stringify({ sessionId: view.sessionId, subject: group.id, version: group.version, selected: 'CONT_998878', action: 'accept' }) });
  assert.equal(decision.status, 201);
  const row = await decision.json();
  assert.ok(!(await offered()), '/containers/suggestions ainda oferece contêiner reservado pela P8');
  assert.deepEqual((await suggestions()).reservedContainers, ['CONT_998878']);

  const after = await (await fetch(base + '/recommendations')).json();
  assert.ok(after.warnings.some(w => w.startsWith('CONT_998878: alocação aceita')));

  const outcome = await fetch(base + '/recommendations/decisions/' + row.id + '/outcome', { method: 'POST', headers: json,
    body: JSON.stringify({ outcome: 'completed' }) });
  assert.equal(outcome.status, 200);
  assert.equal((await outcome.json()).outcome, 'completed');
  assert.ok(!(await offered()), 'alocação concluída deve manter a reserva na sessão');

  assert.equal(JSON.parse(fs.readFileSync(tempFile, 'utf8')).length, 1);
  assert.equal(snapshot(), before, 'teste gravou em data/recommendation_decisions.json');
});

test('HTTP: plano dividido (P10) é aceito, grava os recursos e reserva todos os contêineres no legado', async t => {
  const before = snapshot();
  fs.writeFileSync(tempFile, '[]'); // o teste anterior deixou CONT_998878 reservado nesta sessão
  t.after(() => fs.writeFileSync(tempFile, '[]'));
  // Entrega de 7 t na SUAPE_P1: nenhum contêiner comporta sozinho (6,5 t e 1,5 t livres); o plano usa os dois.
  const sample = structuredClone(data);
  Object.assign(sample.sap_data_dump.lips_items.find(d => d.vbeln_delivery === '0080099901'), { werks: 'SUAPE_P1', lfimg: 7 });
  const workflow = createWorkflow({ file: tempFile, evaluate: createRecommendationEvaluator({ data: sample }) });
  const local = express();
  local.use(express.json());
  local.use('/recommendations', createRecommendationsRouter({ workflow }));
  local.use('/containers', require('../routes/containers'));
  local.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message }));
  const base = await listen(local, t);
  const json = { 'Content-Type': 'application/json' };

  const view = await (await fetch(base + '/recommendations')).json();
  const group = view.groups.find(g => g.id === 'delivery:0080099901');
  const [plan] = group.options;
  assert.equal(plan.split, true);
  assert.deepEqual(plan.allocations, [{ resource: 'CONT_998878', quantityTon: 6.5 }, { resource: 'CONT_100163', quantityTon: 0.5 }]);

  const decision = await fetch(base + '/recommendations/decisions', { method: 'POST', headers: json,
    body: JSON.stringify({ sessionId: view.sessionId, subject: group.id, version: group.version, selected: plan.resource, action: 'accept' }) });
  assert.equal(decision.status, 201);
  const row = await decision.json();
  assert.equal(row.selected, plan.id);
  assert.deepEqual(row.resources, ['CONT_998878', 'CONT_100163']);

  const suggestions = await (await fetch(base + '/containers/suggestions')).json();
  assert.ok(['CONT_998878', 'CONT_100163'].every(id => suggestions.reservedContainers.includes(id)),
    'o legado deve listar os dois contêineres do plano como reservados');

  const stale = await fetch(base + '/recommendations/decisions', { method: 'POST', headers: json,
    body: JSON.stringify({ sessionId: view.sessionId, subject: group.id, version: group.version, selected: plan.resource, action: 'accept' }) });
  assert.equal(stale.status, 409, 'o plano já aceito não pode ser aceito de novo');
  assert.equal(snapshot(), before, 'teste gravou em data/recommendation_decisions.json');
});

