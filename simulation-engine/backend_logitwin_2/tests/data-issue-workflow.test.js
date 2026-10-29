const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const issues = require('../services/dataIssueService');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-workflow-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const filePath = path.join(dir, 'issues.json');
  issues.initDataIssueRegistry({ filePath });
  const issue = issues.registerDuplicateTelemetry('EVT-WORKFLOW');
  return { filePath, issue };
}
const analysis = version => ({ action: 'analyze', expectedVersion: version, author: 'Analista de teste', analysis: 'Duplicata examinada na origem.' });
const resolution = version => ({ action: 'resolve', expectedVersion: version, author: 'Analista de teste',
  analysis: 'Emissor reenviava o mesmo evento.', resolution: 'Emissor corrigido e reenvio conferido.',
  sourceCorrection: { reference: 'CHG-TESTE-01', description: 'Ajustado o emissor na fonte de teste.' } });

test('índice negativo persistido é recusado sem sobrescrever o histórico', t => {
  const { filePath } = setup(t);
  const stored = issues.listDataIssues(); stored[0].entity.index = -1;
  const raw = JSON.stringify(stored); fs.writeFileSync(filePath, raw);
  t.mock.method(console, 'error', () => {});
  issues.initDataIssueRegistry({ filePath });
  assert.equal(issues.queryDataIssues().registry.status, 'degraded');
  assert.equal(issues.queryDataIssues().total, 0);
  assert.equal(fs.readFileSync(filePath, 'utf8'), raw);
});

test('análise e resolução preservam autoria, correção e histórico após reinício', t => {
  const { filePath, issue } = setup(t);
  const analyzed = issues.recordIssueAction(issue.issueId, analysis(issue.version));
  assert.equal(analyzed.status, 'analyzed');
  const resolved = issues.recordIssueAction(issue.issueId, resolution(analyzed.version));
  assert.equal(resolved.status, 'resolved');
  assert.equal(resolved.history.length, 2);
  assert.equal(resolved.history[1].author, 'Analista de teste');
  assert.equal(resolved.history[1].sourceCorrection.reference, 'CHG-TESTE-01');
  assert.match(resolved.history[1].at, /^\d{4}-/);
  assert.equal(issues.queryDataIssues({ status: 'open' }).matched, 0);
  issues.initDataIssueRegistry({ filePath });
  assert.deepEqual(issues.queryDataIssues({ status: 'resolved' }).value[0], resolved);
});

test('concorrência, campos ausentes e transições inválidas não apagam histórico', t => {
  const { issue } = setup(t);
  const analyzed = issues.recordIssueAction(issue.issueId, analysis(issue.version));
  assert.throws(() => issues.recordIssueAction(issue.issueId, resolution(issue.version)), { status: 409 });
  for (const payload of [null, {}, { ...resolution(analyzed.version), author: ' ' },
    { ...resolution(analyzed.version), sourceCorrection: null }, { ...analysis(analyzed.version), status: 'resolved' }]) {
    assert.throws(() => issues.recordIssueAction(issue.issueId, payload), { status: 400 });
  }
  assert.throws(() => issues.recordIssueAction('ISS-missing', analysis(1)), { status: 404 });
  const resolved = issues.recordIssueAction(issue.issueId, resolution(analyzed.version));
  assert.throws(() => issues.recordIssueAction(issue.issueId, analysis(resolved.version)), { status: 409 });
  assert.equal(issues.listDataIssues()[0].history.length, 2);
});

test('nova detecção reabre ficha resolvida, mantém correção e exige nova versão', t => {
  const { issue } = setup(t);
  const resolved = issues.recordIssueAction(issue.issueId, resolution(issue.version));
  const reopened = issues.registerDuplicateTelemetry('EVT-WORKFLOW');
  assert.equal(reopened.issueId, issue.issueId);
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.history[0].resolution, resolved.history[0].resolution);
  assert.equal(reopened.history[1].action, 'reopen');
  assert.equal(reopened.history[1].author, 'Sistema');
  assert.equal(reopened.version, resolved.version + 1);
});

test('falha no disco não confirma nem aplica análise em memória', t => {
  const { filePath, issue } = setup(t);
  const before = fs.readFileSync(filePath, 'utf8');
  t.mock.method(fs, 'renameSync', () => { throw new Error('falha simulada'); });
  t.mock.method(console, 'error', () => {});
  assert.throws(() => issues.recordIssueAction(issue.issueId, analysis(issue.version)), { status: 503 });
  assert.equal(issues.listDataIssues()[0].status, 'open');
  assert.equal(issues.listDataIssues()[0].history.length, 0);
  assert.equal(fs.readFileSync(filePath, 'utf8'), before);
  assert.equal(issues.queryDataIssues().registry.status, 'degraded');
});

test('ficha legada migra sem perder detecção; histórico corrompido bloqueia escrita', t => {
  const { filePath, issue } = setup(t);
  const legacy = issues.listDataIssues()[0];
  delete legacy.version; delete legacy.history;
  fs.writeFileSync(filePath, JSON.stringify([legacy]));
  issues.initDataIssueRegistry({ filePath });
  assert.equal(issues.listDataIssues()[0].version, 1);
  assert.equal(issues.recordIssueAction(issue.issueId, analysis(1)).history.length, 1);
  const broken = issues.listDataIssues()[0]; broken.history[0].author = null;
  const raw = JSON.stringify([broken]); fs.writeFileSync(filePath, raw);
  t.mock.method(console, 'error', () => {});
  issues.initDataIssueRegistry({ filePath });
  const detected = issues.registerDuplicateTelemetry('EVT-WORKFLOW');
  assert.equal(issues.queryDataIssues().registry.status, 'degraded');
  assert.throws(() => issues.recordIssueAction(detected.issueId, analysis(detected.version)), { status: 503 });
  assert.equal(fs.readFileSync(filePath, 'utf8'), raw);
});

test('HTTP registra ação, rejeita origem externa e retorna conflitos sem mutação', async t => {
  const { issue } = setup(t);
  const server = require('../server').listen(0, '127.0.0.1');
  t.after(async () => { server.closeAllConnections(); await new Promise(r => server.close(r)); });
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/data-issues/${issue.issueId}/actions`;
  const post = (body, origin) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin && { Origin: origin }) }, body: JSON.stringify(body) });
  assert.equal((await post(analysis(issue.version), 'https://example.org')).status, 403);
  const ok = await post(analysis(issue.version), 'http://localhost:3000');
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await ok.json()).status, 'analyzed');
  assert.equal((await post(resolution(issue.version))).status, 409);
  assert.equal((await post({})).status, 400);
});

test('resolver ficha não libera contêiner inválido; só fonte corrigida passa na auditoria', t => {
  setup(t);
  const { validSource } = require('./fixtures/operational');
  const { validateOperationalData } = require('../validation/operational');
  const { getContainerSuggestions } = require('../services/containerSuggestionService');
  const source = validSource(); source.sap_data_dump.vekp_units[0].brgew = 31;
  const [issue] = issues.registerAuditReport(validateOperationalData(source));
  issues.recordIssueAction(issue.issueId, resolution(issue.version));
  assert.equal(getContainerSuggestions(source).totalEligibleContainers, 0);
  const [reopened] = issues.registerAuditReport(validateOperationalData(source));
  assert.equal(reopened.status, 'open');
  source.sap_data_dump.vekp_units[0].brgew = 5;
  assert.equal(validateOperationalData(source).issues.length, 0);
  assert.equal(getContainerSuggestions(source).totalEligibleContainers, 1);
  assert.equal(issues.listDataIssues().find(i => i.issueId === issue.issueId).history.length, 2);
});
