const test = require('node:test');
const assert = require('node:assert/strict');
const { validSource } = require('./fixtures/operational');
const { getContainerSuggestions } = require('../services/containerSuggestionService');

test('uma entrega válida conserva zeros do ID e recebe somente candidatos que comportam a carga', () => {
  const result = getContainerSuggestions(validSource());
  assert.equal(result.suggestions[0].delivery.id, '0002');
  assert.equal(result.suggestions[0].bestMatch.containerId, 'CONT_TESTE');
  assert.equal(result.suggestions[0].bestMatch.remainingCapacity, 25);
});

for (const [name, change, code] of [
  ['local desconhecido', d => d.lips_items[0].lgort = 'SEM_MAPA', 'UNKNOWN_LOCATION'],
  ['peso ausente', d => delete d.lips_items[0].lfimg, 'MISSING_VALUE'],
  ['peso nulo', d => d.lips_items[0].lfimg = null, 'NULL_VALUE'],
  ['peso vazio', d => d.lips_items[0].lfimg = '', 'EMPTY_VALUE'],
  ['peso zero operacional', d => d.lips_items[0].lfimg = 0, 'ZERO_WEIGHT'],
  ['peso negativo', d => d.lips_items[0].lfimg = -1, 'INVALID_NUMBER'],
  ['peso textual', d => d.lips_items[0].lfimg = '20', 'INVALID_NUMBER'],
  ['peso infinito', d => d.lips_items[0].lfimg = Infinity, 'INVALID_NUMBER'],
  ['peso fora da faixa numérica segura', d => d.lips_items[0].lfimg = Number.MAX_VALUE, 'INVALID_NUMBER'],
  ['unidade desconhecida', d => d.lips_items[0].meins = 'KG', 'UNSUPPORTED_UNIT'],
  ['pedido inexistente', d => d.lips_items[0].vgbel_order = '9999', 'INVALID_REFERENCE'],
  ['data impossível', d => d.vbak_header[0].erdat = '2026-02-30', 'INVALID_DATE'],
]) {
  test(`${name} não vira sugestão aparentemente viável`, () => {
    const source = validSource(); change(source.sap_data_dump);
    const result = getContainerSuggestions(source);
    assert.equal(result.suggestions[0].bestMatch, null);
    assert.equal(result.suggestions[0].status, 'blocked_invalid_data');
    assert.ok(result.issues.some(issue => issue.code === code), JSON.stringify(result.issues));
  });
}

for (const [name, change, code] of [
  ['tipo desconhecido', d => d.vekp_units[0].vhilm = 'SEM_TIPO', 'UNKNOWN_CONTAINER_TYPE'],
  ['acima da capacidade', d => d.vekp_units[0].brgew = 31, 'OVER_CAPACITY'],
  ['unidade inválida', d => d.vekp_units[0].gewei = 'KG', 'UNSUPPORTED_UNIT'],
  ['referência órfã', d => d.vekp_units[0].vbeln_delivery = '9999', 'INVALID_REFERENCE'],
]) {
  test(`contêiner ${name} é excluído do cálculo com motivo rastreável`, () => {
    const source = validSource(); change(source.sap_data_dump);
    const result = getContainerSuggestions(source);
    assert.equal(result.suggestions[0].bestMatch, null);
    assert.deepEqual(result.suggestions[0].candidates, []);
    assert.ok(result.issues.some(issue => issue.code === code));
  });
}

test('falta de espaço em contêiner válido não é erro de qualidade nem bestMatch', () => {
  const source = validSource(); source.sap_data_dump.lips_items[0].lfimg = 26;
  const result = getContainerSuggestions(source);
  assert.equal(result.suggestions[0].bestMatch, null);
  assert.equal(result.suggestions[0].status, 'no_capacity');
  assert.deepEqual(result.issues, []);
});

test('peso zero de contêiner vazio é permitido; não se confunde com peso ausente', () => {
  const source = validSource(); source.sap_data_dump.vekp_units[0].brgew = 0;
  assert.equal(getContainerSuggestions(source).suggestions[0].bestMatch.remainingCapacity, 30);
});

test('IDs duplicados e associação ambígua não escolhem silenciosamente o primeiro registro', () => {
  const { validateOperationalData } = require('../validation/operational');
  for (const table of ['vbak_header', 'lips_items', 'vekp_units']) {
    const source = validSource(); source.sap_data_dump[table].push({ ...source.sap_data_dump[table][0] });
    const report = validateOperationalData(source);
    assert.ok(report.issues.filter(i => i.code === 'DUPLICATE_ID').length >= 2);
    const suggestions = getContainerSuggestions(source).suggestions;
    assert.ok(suggestions[0], 'a entrega deve continuar listada para mostrar o bloqueio');
    assert.equal(suggestions[0].bestMatch, null);
  }
  const source = validSource();
  source.sap_data_dump.vekp_units.push({ ...source.sap_data_dump.vekp_units[0], exidv: 'OUTRO_CONT' });
  assert.ok(validateOperationalData(source).issues.some(i => i.code === 'AMBIGUOUS_ASSOCIATION'));
});

test('fonte malformada é identificada e não informa sucesso vazio', () => {
  const result = getContainerSuggestions({ sap_data_dump: { lips_items: [] } });
  assert.equal(result.status, 'invalid_source');
  assert.ok(result.issues.some(i => i.code === 'INVALID_SOURCE'));
});

test('auditoria preserva a fixture original e identifica os cinco contêineres acima do limite', () => {
  const { validateOperationalData } = require('../validation/operational');
  const source = require('../data/data.json'); const before = JSON.stringify(source);
  const report = validateOperationalData(source);
  assert.equal(report.issues.filter(i => i.code === 'OVER_CAPACITY').length, 5);
  assert.equal(JSON.stringify(source), before);
  assert.equal(report.entries.lips_items.filter(e => !e.blockedOperations.includes('simulation')).length, 28);
});

test('nomes herdados de Object não passam por locais ou tipos cadastrados', () => {
  for (const value of ['__proto__', 'constructor', 'toString']) {
    const source = validSource(); source.sap_data_dump.lips_items[0].lgort = value;
    assert.equal(getContainerSuggestions(source).suggestions[0].status, 'blocked_invalid_data');
    const other = validSource(); other.sap_data_dump.vekp_units[0].vhilm = value;
    assert.equal(getContainerSuggestions(other).suggestions[0].bestMatch, null);
  }
});

test('tipo de contêiner malformado fica em quarentena sem derrubar a auditoria', () => {
  const { validateOperationalData } = require('../validation/operational');
  const source = validSource();
  source.sap_data_dump.vekp_units[0].vhilm = { toString: null };
  const report = validateOperationalData(source);
  assert.ok(report.issues.some(i => i.field === 'vhilm' && i.code === 'INVALID_TYPE'));
  assert.equal(getContainerSuggestions(source).suggestions[0].bestMatch, null);
});

test('localização de tipo inválido não chega à consulta do painel como objeto ou número', () => {
  const { getOrders } = require('../services/dataService');
  const { buildCargoCatalog } = require('../services/cargoCatalogService');
  for (const value of [42, { zone: 'A' }, ['ARMAZEM_A1'], null, undefined]) {
    const source = validSource(); source.sap_data_dump.lips_items[0].lgort = value;
    assert.equal(getOrders(source)[0].entregas[0].local, null);
    assert.equal(buildCargoCatalog(source).length, 2);
    assert.equal(getContainerSuggestions(source).suggestions[0].status, 'blocked_invalid_data');
  }
});

test('contêiner em KG não torna ambígua a associação utilizável da mesma entrega', () => {
  const { validateOperationalData } = require('../validation/operational');
  const { getOrders } = require('../services/dataService');
  const { buildCargoCatalog } = require('../services/cargoCatalogService');
  const source = validSource();
  source.sap_data_dump.vekp_units.push({ ...source.sap_data_dump.vekp_units[0], exidv: 'CONT_KG', gewei: 'KG' });
  const report = validateOperationalData(source);
  assert.ok(report.issues.some(i => i.recordId === 'CONT_KG' && i.code === 'UNSUPPORTED_UNIT'));
  assert.ok(!report.issues.some(i => i.code === 'AMBIGUOUS_ASSOCIATION'));
  assert.equal(getOrders(source)[0].entregas.find(e => e.deliveryId === '0003').container, 'CONT_TESTE');
  assert.equal(getContainerSuggestions(source).suggestions[0].bestMatch.containerId, 'CONT_TESTE');
  assert.equal(buildCargoCatalog(source).find(e => e.deliveryId === '0003').containerId, 'CONT_TESTE');
});

test('duas associações utilizáveis bloqueiam consulta e recomendação, sem impedir simulação por peso', () => {
  const { validateOperationalData } = require('../validation/operational');
  const { getOrders } = require('../services/dataService');
  const { buildCargoCatalog } = require('../services/cargoCatalogService');
  const source = validSource();
  source.sap_data_dump.vekp_units.push({ ...source.sap_data_dump.vekp_units[0], exidv: 'OUTRO_CONT' });
  const report = validateOperationalData(source);
  const delivery = report.entries.lips_items.find(e => e.id === '0003');
  assert.deepEqual([...delivery.blockedOperations].sort(), ['orders', 'recommendation']);
  assert.equal(getOrders(source)[0].entregas.some(e => e.deliveryId === '0003'), false);
  assert.equal(getContainerSuggestions(source).totalEligibleContainers, 0);
  const cargo = buildCargoCatalog(source).find(e => e.deliveryId === '0003');
  assert.equal(cargo.weight, 5);
  assert.equal(cargo.containerId, null);
  source.sap_data_dump.vekp_units.reverse();
  assert.equal(buildCargoCatalog(source).find(e => e.deliveryId === '0003').containerId, null);
});

test('ambiguidade respeita a elegibilidade de cada operação', () => {
  const { validateOperationalData } = require('../validation/operational');
  const source = validSource();
  source.sap_data_dump.vekp_units.push({ ...source.sap_data_dump.vekp_units[0], exidv: 'CONT_EXCESSO', brgew: 31 });
  const report = validateOperationalData(source);
  const delivery = report.entries.lips_items.find(e => e.id === '0003');
  assert.deepEqual(delivery.blockedOperations, ['orders']);
  assert.equal(getContainerSuggestions(source).suggestions[0].bestMatch.containerId, 'CONT_TESTE');
});

test('quarentena não desfaz vínculo da fonte nem recoloca entrega alocada como pendente', () => {
  const result = getContainerSuggestions(require('../data/data.json'));
  const assigned = ['0080099887', '0080099911', '0080099961', '0080099962', '0080099981'];
  assert.equal(result.totalPendingDeliveries, 16);
  assert.equal(result.totalEligibleContainers, 7);
  assert.equal(result.suggestions.filter(s => s.bestMatch).length, 11);
  assert.equal(result.issues.filter(i => i.code === 'OVER_CAPACITY').length, 5);
  for (const id of assigned) assert.ok(!result.suggestions.some(s => s.delivery.id === id));
  for (const id of ['0080099901', '0080099902']) {
    assert.equal(result.suggestions.find(s => s.delivery.id === id).status, 'no_capacity');
  }
});
