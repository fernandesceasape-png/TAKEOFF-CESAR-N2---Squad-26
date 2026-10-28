const test = require('node:test');
const assert = require('node:assert/strict');
const { validateOperationalData } = require('../validation/operational');
const { buildCargoCatalog } = require('../services/cargoCatalogService');
const { getContainerSuggestions } = require('../services/containerSuggestionService');
const { classifyRisk } = require('../services/riskService');
const { validSource } = require('./fixtures/operational');
const issues = require('../services/dataIssueService');

for (const [name, mutate, code] of [
  ['peso ausente', s => { delete s.lips_items[0].lfimg; }, 'MISSING_VALUE'],
  ['peso nulo', s => { s.lips_items[0].lfimg = null; }, 'NULL_VALUE'],
  ['unidade vazia', s => { s.lips_items[0].meins = ''; }, 'EMPTY_VALUE'],
  ['entrega sem pedido', s => { s.lips_items[0].vgbel_order = 'INEXISTENTE'; }, 'INVALID_REFERENCE'],
  ['duplicata contraditória', s => { s.lips_items.push({ ...s.lips_items[0], lfimg: 9 }); }, 'DUPLICATE_ID'],
  ['pedido inválido em cascata', s => { s.vbak_header[0].vstel = 'GATE_99'; }, 'INVALID_REFERENCE'],
]) test(`P5: ${name} fica rastreável e fora do catálogo de risco e recomendação`, () => {
  const source = validSource(); mutate(source.sap_data_dump);
  const audit = validateOperationalData(source, `P5/${name}`);
  const records = issues.registerAuditReport(audit);
  assert.ok(records.some(i => i.type === code));
  assert.ok(!buildCargoCatalog(source).some(c => c.deliveryId === '0002'));
  const suggestions = getContainerSuggestions(source).suggestions.filter(s => s.delivery.id === '0002');
  assert.ok(suggestions.length);
  assert.ok(suggestions.every(s => s.status === 'blocked_invalid_data' && !s.bestMatch && s.candidates.length === 0));
});

test('P5: associação ambígua impede recomendação e não inventa identidade na simulação', () => {
  const source = validSource();
  source.sap_data_dump.vekp_units.push({ ...source.sap_data_dump.vekp_units[0], exidv: 'OUTRO' });
  const audit = validateOperationalData(source);
  assert.ok(audit.issues.some(i => i.code === 'AMBIGUOUS_ASSOCIATION'));
  assert.equal(getContainerSuggestions(source).totalEligibleContainers, 0);
  assert.equal(buildCargoCatalog(source).find(c => c.deliveryId === '0003').containerId, null);
});

test('P5: excesso de capacidade e local desconhecido nunca produzem candidato viável', () => {
  for (const mutate of [s => { s.vekp_units[0].brgew = 31; }, s => { s.lips_items[1].lgort = 'DESCONHECIDO'; }]) {
    const source = validSource(); mutate(source.sap_data_dump);
    const result = getContainerSuggestions(source);
    assert.equal(result.totalEligibleContainers, 0);
    assert.equal(result.suggestions[0].bestMatch, null);
    assert.equal(result.suggestions[0].candidates.length, 0);
    // Peso da entrega continua válido para a simulação; dados de distância não são substituídos por (0,0).
    assert.ok(buildCargoCatalog(source).some(c => c.deliveryId === '0003' && c.weight === 5));
  }
});

test('P5: fonte ausente e medidas inválidas não são interpretadas como risco normal', () => {
  assert.equal(getContainerSuggestions({}).status, 'invalid_source');
  assert.throws(() => buildCargoCatalog({}), /Fonte operacional inválida/);
  for (const invalid of [null, undefined, NaN, -1, Infinity]) {
    assert.throws(() => classifyRisk({ longestWaitMinutes: invalid, queueSize: 0, gateAvailable: true }), /indisponível/);
  }
});
