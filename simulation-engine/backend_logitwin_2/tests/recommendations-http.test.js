const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// O servidor de teste grava num arquivo temporário; o histórico real do repositório não pode mudar.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p8-http-'));
const tempFile = path.join(dir, 'history.json');
process.env.RECOMMENDATION_DECISIONS_FILE = tempFile;
const realFile = path.join(__dirname, '../data/recommendation_decisions.json');
const snapshot = () => fs.existsSync(realFile) ? fs.readFileSync(realFile, 'utf8') : null;

test('HTTP: decisão 201, resultado, reserva cruzada e catálogo citam a P8', async t => {
  const before = snapshot();
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const json = { 'Content-Type': 'application/json' };

  const index = await (await fetch(base + '/')).json();
  const routes = index.endpoints.map(e => e.method + ' ' + e.path);
  for (const route of ['GET /recommendations', 'POST /recommendations/decisions', 'POST /recommendations/decisions/:id/outcome'])
    assert.ok(routes.includes(route), route + ' ausente em GET /');

  const view = await (await fetch(base + '/recommendations')).json();
  assert.equal(view.blocked, null);
  assert.equal(view.forecast.available, true, 'previsão do servidor não chegou ao caminho da API');
  const group = view.groups.find(g => g.id === 'delivery:0080099993');
  assert.equal(group.options[0].resource, 'CONT_998878');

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
