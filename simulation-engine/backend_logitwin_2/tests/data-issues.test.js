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

test('JSON válido com ficha incompleta não derruba a consulta', t => {
  const filePath = freshRegistry(t);
  const content = '[{"fingerprint":"x"}]';
  fs.writeFileSync(filePath, content, 'utf8');
  const log = t.mock.method(console, 'error', () => {});

  issues.initDataIssueRegistry({ filePath });

  assert.doesNotThrow(() => issues.queryDataIssues({}));
  assert.equal(issues.queryDataIssues({}).total, 0);
  assert.equal(fs.readFileSync(filePath, 'utf8'), content);
  assert.ok(log.mock.callCount() >= 1);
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

// ── Item 2: consulta com filtros ─────────────────────────────────────────────
function issueFixture(id, overrides = {}) {
  return {
    issueId: `ISS-${id.padStart(12, '0')}`, fingerprint: `fixture|${id}`, type: 'OVER_CAPACITY', severity: 'medium',
    entity: { table: 'vekp_units', recordId: `CONT_${id}`, index: 0, field: 'brgew' },
    origin: { kind: 'source_audit', source: 'data/data.json', eventId: null },
    reason: 'teste', details: null, impact: { blockedOperations: ['recommendation'], description: 'teste' },
    firstDetectedAt: '2026-10-20T12:00:00.000Z', lastDetectedAt: '2026-10-20T12:00:00.000Z',
    occurrences: 1, status: 'open', ...overrides,
  };
}
// Datas controladas: grava as fichas num arquivo temporário e carrega como numa subida.
function loadFixtures(t, fixtures) {
  const filePath = freshRegistry(t);
  fs.writeFileSync(filePath, JSON.stringify(fixtures), 'utf8');
  issues.initDataIssueRegistry({ filePath });
}
const ids = result => result.value.map(i => i.entity.recordId);

test('consulta sem filtro: tudo, mais recente primeiro, com resumo, opções e sem fingerprint', t => {
  loadFixtures(t, [
    issueFixture('1', { lastDetectedAt: '2026-10-21T00:00:00.000Z' }),
    issueFixture('2', { severity: 'high', type: 'INVALID_TELEMETRY', entity: { table: 'telemetry_events', recordId: 'EVT-1', index: null, field: null },
      origin: { kind: 'telemetry_rejected', source: 'POST /events/telemetry', eventId: 'EVT-1' }, lastDetectedAt: '2026-10-25T00:00:00.000Z' }),
    issueFixture('3', { severity: 'low', lastDetectedAt: '2026-10-23T00:00:00.000Z' }),
  ]);
  const result = issues.queryDataIssues({});
  assert.equal(result.contractVersion, '1.0.0');
  assert.match(result.generatedAt, TIMESTAMP);
  assert.deepEqual([result.total, result.matched, result.count], [3, 3, 3]);
  assert.deepEqual(ids(result), ['EVT-1', 'CONT_3', 'CONT_1']);
  assert.deepEqual(result.summary, { high: 1, medium: 1, low: 1 });
  assert.deepEqual(result.options, { types: ['INVALID_TELEMETRY', 'OVER_CAPACITY'], severities: ['high', 'medium', 'low'],
    tables: ['telemetry_events', 'vekp_units'], origins: ['source_audit', 'telemetry_rejected'] });
  assert.ok(result.value.every(i => !('fingerprint' in i)));
});

test('H4 cenário 2: cada filtro sozinho e combinados por E', t => {
  loadFixtures(t, [
    issueFixture('1'),
    issueFixture('2', { severity: 'high', type: 'INVALID_REFERENCE', entity: { table: 'lips_items', recordId: '0002', index: 0, field: 'vgbel_order' } }),
    issueFixture('3', { severity: 'high', type: 'INVALID_TELEMETRY', entity: { table: 'telemetry_events', recordId: 'EVT-9', index: null, field: null },
      origin: { kind: 'telemetry_rejected', source: 'POST /events/telemetry', eventId: 'EVT-9' } }),
  ]);
  assert.deepEqual(ids(issues.queryDataIssues({ type: 'OVER_CAPACITY' })), ['CONT_1']);
  assert.deepEqual(ids(issues.queryDataIssues({ severity: 'high' })).sort(), ['0002', 'EVT-9']);
  assert.deepEqual(ids(issues.queryDataIssues({ table: 'lips_items' })), ['0002']);
  assert.deepEqual(ids(issues.queryDataIssues({ recordId: 'CONT_1' })), ['CONT_1']);
  assert.deepEqual(ids(issues.queryDataIssues({ origin: 'telemetry_rejected' })), ['EVT-9']);
  assert.deepEqual(ids(issues.queryDataIssues({ severity: 'high', table: 'lips_items' })), ['0002']);
  const none = issues.queryDataIssues({ severity: 'low', table: 'lips_items' });
  assert.deepEqual([none.matched, none.count, none.value.length], [0, 0, 0]);
  assert.equal(none.options.types.length, 3, 'opções completas mesmo sem resultado');
  assert.deepEqual(none.summary, { high: 0, medium: 0, low: 0 });
  assert.equal(issues.queryDataIssues({ type: 'ZERO_WEIGHT' }).matched, 0, 'tipo bem formado sem fichas: lista vazia, não 400');
});

test('período = ativo no período: começou antes do fim e foi visto depois do início', t => {
  loadFixtures(t, [
    issueFixture('antes', { firstDetectedAt: '2026-10-10T00:00:00.000Z', lastDetectedAt: '2026-10-12T00:00:00.000Z' }),
    issueFixture('atravessa', { firstDetectedAt: '2026-10-20T00:00:00.000Z', lastDetectedAt: '2026-10-27T00:00:00.000Z' }),
    issueFixture('dentro', { firstDetectedAt: '2026-10-25T10:00:00.000Z', lastDetectedAt: '2026-10-25T11:00:00.000Z' }),
    issueFixture('depois', { firstDetectedAt: '2026-10-28T00:00:00.000Z', lastDetectedAt: '2026-10-28T00:00:00.000Z' }),
  ]);
  const day25 = { from: '2026-10-25T03:00:00.000Z', to: '2026-10-26T02:59:59.999Z' };
  assert.deepEqual(ids(issues.queryDataIssues(day25)).sort(), ['CONT_atravessa', 'CONT_dentro']);
  assert.deepEqual(ids(issues.queryDataIssues({ from: '2026-10-27T00:00:00.000Z' })).sort(), ['CONT_atravessa', 'CONT_depois']);
  assert.deepEqual(ids(issues.queryDataIssues({ to: '2026-10-12T00:00:00.000Z' })), ['CONT_antes'], 'limites inclusivos');
});

test('limit corta a lista mas mantém matched e resumo do recorte inteiro', t => {
  loadFixtures(t, Array.from({ length: 5 }, (_, i) => issueFixture(String(i), { lastDetectedAt: `2026-10-2${i}T00:00:00.000Z` })));
  const result = issues.queryDataIssues({ limit: '2' });
  assert.deepEqual([result.total, result.matched, result.count, result.value.length], [5, 5, 2, 2]);
  assert.equal(result.summary.medium, 5);
  assert.deepEqual(ids(result), ['CONT_4', 'CONT_3']);
});

test('API GET /data-issues: filtros válidos, no-store e 400 com details para entradas inválidas', { timeout: 10000 }, async t => {
  const app = require('../server');
  const simulation = require('../services/simulationService');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  loadFixtures(t, [issueFixture('1'), issueFixture('2', { severity: 'high' })]);

  const ok = await fetch(`${base}/data-issues?severity=high`);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('x-contract-version'), '1.0.0');
  assert.deepEqual(ids(await ok.json()), ['CONT_2']);

  for (const [query, pattern] of [
    ['foo=1', /não suportado: foo/], ['severity=', /único valor não vazio/], ['severity=high&severity=low', /único valor/],
    ['severity=critical', /severity deve ser/], ['from=2026-10-25', /from deve ser um timestamp/],
    ['from=2026-10-26T00:00:00.000Z&to=2026-10-25T00:00:00.000Z', /anterior ou igual/],
    ['type=over%20capacity', /type deve ser/], ['table=VEKP', /table deve ser/], [`recordId=${'x'.repeat(129)}`, /até 128/],
    ['origin=sap', /origin deve ser/], ['limit=0', /limit deve ser/], ['limit=201', /limit deve ser/], ['limit=1.5', /limit deve ser/],
  ]) {
    const response = await fetch(`${base}/data-issues?${query}`);
    const body = await response.json();
    assert.equal(response.status, 400, query);
    assert.equal(body.error, 'Filtro de inconsistências inválido');
    assert.ok(body.details.some(d => pattern.test(d)), `${query}: ${JSON.stringify(body.details)}`);
  }
  const endpoints = (await (await fetch(`${base}/`)).json()).endpoints.map(e => e.path);
  assert.ok(endpoints.includes('/data-issues'));
});
