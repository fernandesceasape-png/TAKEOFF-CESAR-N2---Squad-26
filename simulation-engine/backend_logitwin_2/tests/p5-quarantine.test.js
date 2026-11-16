const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateOperationalData } = require('../validation/operational');
const { buildCargoCatalog } = require('../services/cargoCatalogService');
const { getContainerSuggestions } = require('../services/containerSuggestionService');
const { validSource } = require('./fixtures/operational');
const issues = require('../services/dataIssueService');

function freshRegistry(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-p5-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  issues.initDataIssueRegistry({ filePath: path.join(dir, 'data_issues.json') });
}

test('P5: inconsistência da fonte vira ficha rastreável e bloqueia catálogo e recomendação', t => {
  freshRegistry(t);

  const source = validSource();
  source.sap_data_dump.lips_items[0].lfimg = null;

  const audit = validateOperationalData(source, 'P5/peso-nulo');
  const records = issues.registerAuditReport(audit);
  const issue = records.find(record => record.type === 'NULL_VALUE');

  assert.ok(issue, 'a mutação deve gerar uma ficha NULL_VALUE');
  assert.deepEqual(issue.origin, {
    kind: 'source_audit',
    source: 'P5/peso-nulo',
    eventId: null,
  });
  assert.ok(issue.impact.blockedOperations.includes('recommendation'));
  assert.ok(issue.impact.blockedOperations.includes('simulation'));

  assert.ok(!buildCargoCatalog(source).some(cargo => cargo.deliveryId === '0002'));

  const suggestions = getContainerSuggestions(source)
    .suggestions
    .filter(item => item.delivery.id === '0002');

  assert.ok(suggestions.length, 'a entrega deve continuar listada para mostrar o motivo');
  assert.ok(suggestions.every(item =>
    item.status === 'blocked_invalid_data'
    && item.bestMatch === null
    && item.candidates.length === 0
  ));
});
