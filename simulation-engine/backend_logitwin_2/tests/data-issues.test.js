const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');

const issues = require('../services/dataIssueService');
const { validateOperationalData } = require('../validation/operational');
const { validSource } = require('./fixtures/operational');
const realSource = require('../data/data.json');

const REAL_REGISTRY = path.resolve(__dirname, '../data/data_issues.json');
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// Cada teste usa um arquivo temporário próprio; o registro real nunca é tocado.
function freshRegistry(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-issues-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'data_issues.json');
  issues.initDataIssueRegistry({ filePath });
  return filePath;
}
const readFile = filePath => JSON.parse(fs.readFileSync(filePath, 'utf8'));

test('auditoria da amostra real vira 5 fichas OVER_CAPACITY completas e gravadas', t => {
  const filePath = freshRegistry(t);
  issues.registerAuditReport(validateOperationalData(realSource));
  const list = issues.listDataIssues();

  assert.equal(list.length, 5);
  for (const issue of list) {
    assert.match(issue.issueId, /^ISS-[0-9a-f]{12}$/);
    assert.equal(issue.type, 'OVER_CAPACITY');
    assert.equal(issue.severity, 'medium');
    assert.equal(issue.entity.table, 'vekp_units');
    assert.match(issue.entity.recordId, /^CONT_/);
    assert.equal(issue.entity.field, 'brgew');
    assert.deepEqual(issue.origin, { kind: 'source_audit', source: 'data/data.json', eventId: null });
    assert.deepEqual(issue.impact.blockedOperations, ['recommendation']);
    assert.match(issue.impact.description, /sugestões de alocação de contêiner/);
    assert.match(issue.firstDetectedAt, TIMESTAMP);
    assert.equal(issue.firstDetectedAt, issue.lastDetectedAt);
    assert.equal(issue.occurrences, 1);
    assert.equal(issue.status, 'open');
  }
  assert.deepEqual(readFile(filePath).map(i => i.issueId).sort(), list.map(i => i.issueId).sort());
});

test('nova inicialização não duplica fichas: atualiza a última detecção e o contador', async t => {
  const filePath = freshRegistry(t);
  issues.registerAuditReport(validateOperationalData(realSource));
  const first = issues.listDataIssues();
  await new Promise(resolve => setTimeout(resolve, 5));

  issues.initDataIssueRegistry({ filePath }); // simula reiniciar o backend
  issues.registerAuditReport(validateOperationalData(realSource));
  const second = issues.listDataIssues();

  assert.equal(second.length, 5);
  for (const issue of second) {
    const before = first.find(i => i.issueId === issue.issueId);
    assert.ok(before, 'issueId estável entre reinícios');
    assert.equal(issue.occurrences, 2);
    assert.equal(issue.firstDetectedAt, before.firstDetectedAt);
    assert.ok(issue.lastDetectedAt > before.lastDetectedAt);
  }
});

test('H4 cenário 1: entrega sem pedido gera ficha high fora da simulação, consulta e recomendação', t => {
  freshRegistry(t);
  const source = validSource();
  source.sap_data_dump.lips_items[0].vgbel_order = '9999';
  issues.registerAuditReport(validateOperationalData(source, 'fixture-teste'));

  const orphan = issues.listDataIssues().find(i => i.type === 'INVALID_REFERENCE' && i.entity.recordId === '0002');
  assert.ok(orphan);
  assert.equal(orphan.severity, 'high');
  assert.equal(orphan.entity.field, 'vgbel_order');
  assert.equal(orphan.origin.source, 'fixture-teste');
  assert.deepEqual([...orphan.impact.blockedOperations].sort(), ['orders', 'recommendation', 'simulation']);
});

test('IDs duplicados e ambiguidade por operação viram fichas separadas', t => {
  freshRegistry(t);
  const duplicated = validSource();
  duplicated.sap_data_dump.vbak_header.push({ ...duplicated.sap_data_dump.vbak_header[0] });
  const ambiguous = validSource();
  ambiguous.sap_data_dump.vekp_units.push({ ...ambiguous.sap_data_dump.vekp_units[0], exidv: 'OUTRO_CONT' });

  for (const source of [duplicated, ambiguous]) {
    const report = validateOperationalData(source);
    issues.registerAuditReport(report);
  }
  const list = issues.listDataIssues();
  assert.equal(list.filter(i => i.type === 'DUPLICATE_ID' && i.entity.recordId === '0001').length, 2);
  const ambiguity = list.filter(i => i.type === 'AMBIGUOUS_ASSOCIATION' && i.entity.recordId === '0003');
  assert.deepEqual(ambiguity.map(i => i.impact.blockedOperations.join()).sort(), ['orders', 'recommendation']);
  assert.ok(ambiguity.every(i => i.severity === (i.impact.blockedOperations[0] === 'orders' ? 'high' : 'medium')));
});

test('gravidade derivada do impacto', () => {
  assert.equal(issues.severityFor(['simulation']), 'high');
  assert.equal(issues.severityFor(['orders']), 'high');
  assert.equal(issues.severityFor(['telemetry']), 'high');
  assert.equal(issues.severityFor(['orders', 'recommendation']), 'high');
  assert.equal(issues.severityFor(['recommendation']), 'medium');
  assert.equal(issues.severityFor([]), 'low');
});

test('evento interno inválido: mesmo defeito no mesmo tipo vira uma ficha, sem depender do ID', t => {
  freshRegistry(t);
  const violations = [{ field: 'weight', reason: 'Peso positivo somente nos eventos de carga.' }];
  issues.registerInvalidEvent({ eventId: 'EVT-000010', eventType: 'gate.arrival' }, violations);
  issues.registerInvalidEvent({ eventId: 'EVT-000011', eventType: 'gate.arrival' }, violations);
  issues.registerInvalidEvent({ eventId: 'EVT-000012', eventType: 'gate.loading_started' }, violations);

  const list = issues.listDataIssues();
  assert.equal(list.length, 2);
  const arrival = list.find(i => i.details && i.origin.eventId === 'EVT-000010');
  assert.equal(arrival.occurrences, 2);
  assert.equal(arrival.severity, 'high');
  assert.equal(arrival.origin.kind, 'event_validation');
  assert.deepEqual(arrival.details, ['weight: Peso positivo somente nos eventos de carga.']);
});

test('falha ao gravar não derruba quem registrou e mantém a ficha em memória', t => {
  const filePath = freshRegistry(t);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('disco indisponível'); });
  const log = t.mock.method(console, 'error', () => {});

  assert.doesNotThrow(() => issues.registerDuplicateTelemetry('EVT-FALHA'));
  rename.mock.restore();
  assert.equal(issues.listDataIssues().length, 1);
  assert.ok(log.mock.callCount() >= 1);
  assert.ok(!fs.existsSync(filePath));
  assert.deepEqual(fs.readdirSync(path.dirname(filePath)), [], 'arquivo temporário removido');
});

test('registro corrompido não é sobrescrito e a gravação fica desativada', t => {
  const filePath = freshRegistry(t);
  fs.writeFileSync(filePath, '{ corrompido', 'utf8');
  t.mock.method(console, 'error', () => {});

  issues.initDataIssueRegistry({ filePath });
  issues.registerDuplicateTelemetry('EVT-X');
  assert.equal(fs.readFileSync(filePath, 'utf8'), '{ corrompido');
  assert.equal(issues.listDataIssues().length, 1);
});

test('API: telemetria recusada, JSON quebrado e duplicata viram fichas sem guardar o payload', { timeout: 10000 }, async t => {
  const realBefore = fs.existsSync(REAL_REGISTRY) ? fs.readFileSync(REAL_REGISTRY, 'utf8') : null;
  const app = require('../server');
  const simulation = require('../services/simulationService');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = body => fetch(`${base}/events/telemetry`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

  freshRegistry(t);
  simulation.updateConfig({ running: false });
  simulation.resetSimulation();

  const invalid = { eventId: 'EVT-REJ-1', eventType: 'gate.arrival', gateId: 'GATE_99', segredo: 'NAO-GUARDAR' };
  assert.equal((await post(invalid)).status, 400);
  assert.equal((await post(invalid)).status, 400);
  assert.equal((await post('{ quebrado')).status, 400);
  assert.equal((await post({ eventId: 'x'.repeat(500), eventType: 'nope', gateId: 'GATE_01' })).status, 400);
  // EVT-000001 é o simulation.reset em memória: duplicata sem gravar no histórico de telemetria.
  assert.equal((await post({ eventId: 'EVT-000001', eventType: 'gate.arrival', gateId: 'GATE_01' })).status, 200);
  assert.equal((await post({ eventId: 'EVT-000001', eventType: 'gate.arrival', gateId: 'GATE_01' })).status, 200);

  const list = issues.listDataIssues();
  const rejected = list.find(i => i.origin.eventId === 'EVT-REJ-1');
  assert.equal(rejected.type, 'INVALID_TELEMETRY');
  assert.equal(rejected.origin.kind, 'telemetry_rejected');
  assert.equal(rejected.severity, 'high');
  assert.equal(rejected.occurrences, 2);
  assert.ok(rejected.details.some(d => /gateId/.test(d)));
  assert.doesNotMatch(JSON.stringify(list), /NAO-GUARDAR/);

  const malformed = list.find(i => i.details?.includes('JSON inválido no corpo da requisição'));
  assert.ok(malformed);
  assert.equal(malformed.origin.eventId, null);
  assert.equal(list.find(i => i.details?.some(d => /eventType/.test(d)) && i !== rejected).origin.eventId, null, 'ID longo demais não é guardado');

  const duplicate = list.find(i => i.type === 'DUPLICATE_EVENT');
  assert.equal(duplicate.severity, 'low');
  assert.equal(duplicate.occurrences, 2);
  assert.deepEqual(duplicate.impact.blockedOperations, []);

  simulation.resetSimulation();
  assert.equal(issues.listDataIssues().length, list.length, 'reset da simulação mantém o histórico');

  const realAfter = fs.existsSync(REAL_REGISTRY) ? fs.readFileSync(REAL_REGISTRY, 'utf8') : null;
  assert.equal(realAfter, realBefore, 'testes não alteram o registro real');
});
