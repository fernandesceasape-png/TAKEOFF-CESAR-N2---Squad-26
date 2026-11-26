const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Telemetria dos cenários de conflito vai para um arquivo deste teste, nunca para o histórico real.
const TEMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'logitwin-suite-test-'));
process.env.TELEMETRY_EVENTS_PATH = path.join(TEMP_DIR, 'telemetry_events.json');
process.env.SIMULATION_LOG = 'false';

const suiteService = require('../services/evaluationSuiteService');
const { ACCEPTANCE_SCENARIOS, LIMIT_SCENARIOS, trainModel } = require('../services/slaForecastEvaluationService');

const REAL_TELEMETRY = path.resolve(__dirname, '../data/telemetry_events.json');
const clone = value => structuredClone(value);
const suite = suiteService.loadSuite();
const model = trainModel();
const scenario = (source, id) => source.scenarios.find(item => item.id === id);

test.after(() => fs.rmSync(TEMP_DIR, { recursive: true, force: true }));

test('catálogo real é válido, versionado e cobre as 5 categorias', () => {
  assert.match(suite.suiteVersion, /^p9-\d+\.\d+\.\d+$/);
  for (const category of suiteService.CATEGORIES) {
    assert.ok(suite.scenarios.some(item => item.category === category), `categoria ${category} sem cenário`);
  }
  // Cada categoria em que avisar é o certo tem um controle sem estouro, contra alarme falso.
  for (const category of ['normal', 'falhas']) {
    assert.ok(suite.scenarios.some(item => item.category === category && item.expect.sla2Breaches === 0), `${category} sem controle`);
  }
});

test('cenários herdados da P7 são idênticos aos da P7', () => {
  const p7 = [...ACCEPTANCE_SCENARIOS, ...LIMIT_SCENARIOS];
  const inherited = suite.scenarios.filter(item => item.origin === 'P7');
  assert.equal(inherited.length, p7.length);
  for (const original of p7) {
    const copy = scenario(suite, original.id);
    assert.ok(copy, `${original.id} ausente do catálogo`);
    for (const field of ['seed', 'arrivalProbability', 'description', 'steps']) {
      assert.deepEqual(copy[field], original[field], `${original.id}.${field}`);
    }
  }
});

test('catálogo roda: cenários válidos, referência cumpre tudo e metas da P1 dentro', () => {
  const telemetryBefore = fs.readFileSync(REAL_TELEMETRY, 'utf8');
  const report = suiteService.runSuite({ suite, model });

  assert.deepEqual(report.identity, {
    suiteVersion: suite.suiteVersion, parametersVersion: 'p7-2026.11.0',
    reference: 'deterministic-reference@1.2.0', model: 'stay-regression@1.0.0',
  });
  assert.equal(report.scenarios.length, suite.scenarios.length);
  assert.equal(report.verdict.scenariosValid, true, JSON.stringify(report.scenarios.flatMap(s => s.checks.filter(c => !c.passed))));
  assert.equal(report.verdict.referencePassed, true, JSON.stringify(report.scenarios.flatMap(s => s.reference.checks.filter(c => !c.passed))));
  assert.deepEqual(report.totals.reference.withinTargets, { falsePositiveRate: true, falseNegativeRate: true, averageLeadMinutes: true });
  assert.deepEqual(Object.keys(report.categories), suiteService.CATEGORIES);
  assert.equal(fs.readFileSync(REAL_TELEMETRY, 'utf8'), telemetryBefore, 'histórico real de telemetria intacto');
});

test('mesma versão, mesmo relatório (determinismo)', () => {
  assert.deepEqual(suiteService.runSuite({ suite, model }), suiteService.runSuite({ suite, model }));
});

test('expectativa errada é detectada: cenário que não testa o que diz e estratégia que falha', () => {
  const tampered = clone(suite);
  scenario(tampered, 'fila-acumulada').expect.sla2Breaches = 3;
  scenario(tampered, 'controle-fila-curta').expect = { forecastAlerts: 'some' };
  const report = suiteService.runSuite({ suite: tampered, model });

  assert.equal(report.verdict.scenariosValid, false);
  assert.equal(report.verdict.referencePassed, false);
  const failures = report.scenarios.flatMap(s => [...s.checks, ...s.reference.checks].filter(c => !c.passed).map(c => `${s.id}:${c.expectation}`));
  assert.deepEqual(failures.sort(), ['controle-fila-curta:forecastAlerts', 'fila-acumulada:sla2Breaches']);
});

test('alerta aberto durante cenário extremo reprova a estratégia', () => {
  // Sem a suspensão, a referência abriria alerta dentro do extremo: o check precisa pegar isso.
  const tampered = clone(suite);
  const extreme = scenario(tampered, 'extremo-duas-docas-fora');
  extreme.expect = { forecastAlerts: 'none' };
  const report = suiteService.runSuite({ suite: tampered, model });
  assert.equal(scenario(report, 'extremo-duas-docas-fora').reference.checks[0].passed, false, 'a referência avisa depois do extremo');
  assert.ok(scenario(report, 'extremo-duas-docas-fora').reference.openedAlerts.every(alert => alert.openedAtTick > 11));
});

test('catálogo inválido é recusado com o motivo', () => {
  const cases = [
    [s => { s.suiteVersion = '1.0'; }, /suiteVersion/],
    [s => { s.scenarios = s.scenarios.filter(item => item.category !== 'conflitos'); }, /categoria conflitos sem cenário/],
    [s => { s.scenarios.push(clone(s.scenarios[0])); }, /id repetido/],
    [s => { s.scenarios[0].category = 'outros'; }, /categoria deve ser/],
    [s => { s.scenarios[0].expect = { acertar: true }; }, /expectativa desconhecida acertar/],
    [s => { s.scenarios[0].expect = {}; }, /ao menos uma expectativa/],
    [s => { scenario(s, 'conflito-doca-ja-parada').expect.stepStatuses = [200]; }, /um status por passo/],
    [s => { s.scenarios[0].steps[0].telemetry = { eventId: 'X' }; }, /stress ou telemetry/],
    [s => { scenario(s, 'falha-telemetria-perdida').faults[0].kind = 'blackout'; }, /falha desconhecida/],
    [s => { scenario(s, 'falha-telemetria-perdida').faults = { kind: 'telemetry_lost' }; }, /faults deve ser uma lista/],
    [s => { scenario(s, 'falha-telemetria-perdida').faults[0].fromTick = 60; }, /falha com fromTick <= toTick dentro da rodada/],
    [s => { s.scenarios[0].steps[0].atTick = 60; }, /atTick de 0 a 59/],
  ];
  for (const [mutate, pattern] of cases) {
    const broken = clone(suite);
    mutate(broken);
    assert.throws(() => suiteService.validateSuite(broken), pattern);
  }
});

test('recusa gravar telemetria no histórico real', () => {
  const previous = process.env.TELEMETRY_EVENTS_PATH;
  const before = fs.readFileSync(REAL_TELEMETRY, 'utf8');
  try {
    for (const value of [undefined, REAL_TELEMETRY]) {
      if (value === undefined) delete process.env.TELEMETRY_EVENTS_PATH; else process.env.TELEMETRY_EVENTS_PATH = value;
      assert.throws(() => suiteService.runSuite({ suite, model }), /TELEMETRY_EVENTS_PATH/);
    }
  } finally {
    process.env.TELEMETRY_EVENTS_PATH = previous;
  }
  assert.equal(fs.readFileSync(REAL_TELEMETRY, 'utf8'), before);
});
