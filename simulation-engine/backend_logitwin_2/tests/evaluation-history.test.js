const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Telemetria dos cenários de conflito vai para um arquivo deste teste, nunca para o histórico real.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-history-test-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.SIMULATION_LOG = 'false';

const { runSuite } = require('../services/evaluationSuiteService');
const { trainModel, TRAINING_SCENARIOS } = require('../services/slaForecastEvaluationService');
const history = require('../services/evaluationHistoryService');

const NOW = '2026-11-23T12:00:00.000Z';
const official = history.summarizeForHistory(runSuite({ model: trainModel() }), NOW);

// "Versão nova" pior de verdade: o mesmo modelo treinado só no cenário de fila de 8 cargas.
function worseModel() {
  const model = trainModel(TRAINING_SCENARIOS.filter(scenario => scenario.id === 'treino-fila-8'));
  model.strategy = { id: 'stay-regression', version: '1.1.0-teste' };
  return model;
}

test.after(() => fs.rmSync(TEMP_DIR, { recursive: true, force: true }));

test('resumo para o histórico guarda identidade, métricas por papel e categoria e expectativas falhas', () => {
  assert.equal(official.evaluatedAt, NOW);
  assert.equal(official.reportFile, 'p9-1.0.0__deterministic-reference@1.2.0__stay-regression@1.0.0__p7-2026.11.0.json');
  for (const role of ['reference', 'model']) {
    const strategy = official.strategies[role];
    assert.deepEqual(Object.keys(strategy.categories), ['normal', 'falhas', 'picos', 'extremos', 'conflitos']);
    assert.ok('falseNegatives' in strategy.totals && 'withinTargets' in strategy.totals);
    assert.equal(strategy.checks.failedChecks.length, strategy.checks.failed);
  }
  assert.deepEqual(official.strategies.reference.checks.failedChecks, []);
  assert.equal(official.comparison.scenarios, 20);
});

test('mesma versão comparada consigo: nenhuma regressão nem melhoria', () => {
  const result = history.compareEvaluations(official, structuredClone(official));
  assert.equal(result.comparable, true);
  assert.deepEqual(result.identityChanges, []);
  assert.deepEqual([result.regressions, result.improvements], [[], []]);
});

test('modelo pior é detectado: diz a versão que mudou e onde piorou', () => {
  const worse = history.summarizeForHistory(runSuite({ model: worseModel() }), NOW);
  const result = history.compareEvaluations(official, worse);

  assert.deepEqual(result.identityChanges, [{ field: 'model', before: 'stay-regression@1.0.0', after: 'stay-regression@1.1.0-teste' }]);
  assert.ok(result.regressions.length > 0);
  assert.ok(result.regressions.every(change => change.strategy === 'model'), 'a referência não mudou');
  const found = result.regressions.map(change => `${change.scope}:${change.metric}`);
  for (const expected of ['total:falseNegatives', 'total:falsePositives', 'picos:falseNegatives',
    'expectativa:pico-com-fluxo-normal:allBreachesWarnedInWindow']) {
    assert.ok(found.includes(expected), `${expected} não detectado em ${found.join(', ')}`);
  }

  // No sentido inverso, as mesmas mudanças viram melhorias.
  const back = history.compareEvaluations(worse, official);
  assert.equal(back.regressions.length, 0);
  assert.equal(back.improvements.length, result.regressions.length);
});

test('antecedência que sai da meta e expectativa que volta a passar', () => {
  const before = structuredClone(official);
  const after = structuredClone(official);
  after.strategies.reference.totals.withinTargets.averageLeadMinutes = false;
  before.strategies.model.checks.failedChecks.push('fila-acumulada:noFalsePositives');
  const result = history.compareEvaluations(before, after);
  assert.ok(result.regressions.some(c => c.strategy === 'reference' && c.metric === 'averageLeadMinutesWithinTarget'));
  assert.ok(result.improvements.some(c => c.strategy === 'model' && c.metric === 'fila-acumulada:noFalsePositives'));
});

test('taxa de falso positivo piora mesmo com a mesma contagem', () => {
  const before = structuredClone(official);
  const after = structuredClone(official);
  const beforeTotals = before.strategies.model.totals;
  const afterTotals = after.strategies.model.totals;
  beforeTotals.falsePositives = 1;
  beforeTotals.alertsSettled = 10;
  beforeTotals.falsePositiveRate = 0.1;
  beforeTotals.withinTargets.falsePositiveRate = true;
  afterTotals.falsePositives = 1;
  afterTotals.alertsSettled = 4;
  afterTotals.falsePositiveRate = 0.25;
  afterTotals.withinTargets.falsePositiveRate = false;

  const metrics = history.compareEvaluations(before, after).regressions
    .filter(change => change.strategy === 'model').map(change => change.metric);
  assert.ok(metrics.includes('falsePositiveRate'), 'a taxa piorou, ainda que a contagem não');
  assert.ok(metrics.includes('falsePositiveRateWithinTarget'), 'a taxa saiu da meta da P1');
});

test('sem base ou com catálogo diferente não há comparação', () => {
  assert.equal(history.compareEvaluations(null, official).comparable, false);
  const otherSuite = structuredClone(official);
  otherSuite.identity.suiteVersion = 'p9-2.0.0';
  assert.match(history.compareEvaluations(otherSuite, official).reason, /Catálogos diferentes/);
  assert.equal(history.findBaseline([otherSuite], official.identity), null);
});

test('histórico: mesma identidade substitui, ordem por data e gravação com leitura', () => {
  const older = { ...structuredClone(official), evaluatedAt: '2026-11-01T00:00:00.000Z' };
  const otherModel = structuredClone(official);
  otherModel.identity.model = 'stay-regression@0.9.0';
  otherModel.evaluatedAt = '2026-10-01T00:00:00.000Z';
  const entries = history.upsertHistory(history.upsertHistory([older, otherModel], official), structuredClone(official));
  assert.deepEqual(entries.map(e => e.identity.model), ['stay-regression@0.9.0', 'stay-regression@1.0.0']);
  assert.equal(history.findBaseline(entries, official.identity).evaluatedAt, NOW);

  const filePath = path.join(TEMP_DIR, 'historico.json');
  history.saveHistory(entries, filePath);
  assert.deepEqual(history.loadHistory(filePath), entries);
  fs.writeFileSync(filePath, '[{"sem":"identidade"}]');
  assert.throws(() => history.loadHistory(filePath), /Histórico de avaliações inválido/);
  assert.deepEqual(history.loadHistory(path.join(TEMP_DIR, 'nao-existe.json')), []);
});

test('base e leitura usam a data, não a ordem física do histórico', () => {
  const older = { ...structuredClone(official), evaluatedAt: '2026-11-01T00:00:00.000Z' };
  const newer = { ...structuredClone(official), evaluatedAt: '2026-11-23T12:00:00.000Z' };

  // O merge pode deixar a entrada mais nova antes da mais antiga no arquivo.
  assert.equal(history.findBaseline([newer, older], official.identity).evaluatedAt, newer.evaluatedAt);

  const filePath = path.join(TEMP_DIR, 'historico-fora-de-ordem.json');
  fs.writeFileSync(filePath, JSON.stringify([newer, older]));
  assert.deepEqual(history.loadHistory(filePath).map(entry => entry.evaluatedAt), [older.evaluatedAt, newer.evaluatedAt]);
});

// Portão de regressão: a avaliação atual não pode piorar em relação à última versão gravada no repositório.
// Mudou a IA de propósito e melhorou? Rode `npm run evaluate:suite -- --save` e versione o histórico.
test('avaliação atual não regride em relação ao histórico versionado', () => {
  const baseline = history.findBaseline(history.loadHistory(), official.identity);
  assert.ok(baseline, 'histórico versionado sem avaliação deste catálogo');
  const result = history.compareEvaluations(baseline, official);
  assert.deepEqual(result.regressions, [], 'a IA piorou: veja npm run evaluate:suite -- --check');
});
