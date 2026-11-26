const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluatePromotionReadiness, assertPromotionAllowed } = require('../services/promotionGateService');

function metrics(overrides = {}) {
  return {
    falsePositiveRate: 0.1,
    falseNegativeRate: 0.05,
    averageLeadMinutes: 40,
    ...overrides,
  };
}

function validBaseInput(overrides = {}) {
  return {
    report: {
      identity: {
        suiteVersion: 'p9-1.0.0',
        parametersVersion: 'p7-2026.11.0',
        reference: 'deterministic-reference@1.2.0',
        model: 'stay-regression@1.0.0',
      },
      verdict: {
        scenariosValid: true,
        referencePassed: true,
        modelPassed: true,
      },
      totals: {
        reference: metrics(),
        model: metrics(),
      },
    },
    comparison: {
      comparable: true,
      regressions: [],
    },
    ...overrides,
  };
}

test('permite promoção de modelo quando avaliação é válida, sem regressão e dentro das metas', () => {
  const input = validBaseInput();
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, true, result.reasons.join('; '));
  assert.deepEqual(result.reasons, []);
  assert.doesNotThrow(() => assertPromotionAllowed(input));
});

test('bloqueia quando não há avaliação prévia', () => {
  const result = evaluatePromotionReadiness({});
  assert.equal(result.allowed, false);
  assert.match(result.reasons[0], /avaliação obrigatória ausente/i);
  assert.throws(() => assertPromotionAllowed({}), /Promoção\/recalibração bloqueada/);
});

test('bloqueia quando há regressão na comparação', () => {
  const input = validBaseInput();
  input.comparison = {
    comparable: true,
    regressions: [{ strategy: 'model', scope: 'total', metric: 'falseNegatives', before: 5, after: 7 }],
  };
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /regressão detectada/i.test(r)));
});

test('bloqueia quando identidade alvo diverge da avaliação', () => {
  const input = validBaseInput();
  input.targetIdentity = { parametersVersion: 'p7-2026.12.0' };
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /parametersVersion/i.test(r)));
});

test('bloqueia quando métricas do modelo extrapolam as metas configuradas', () => {
  const input = validBaseInput();
  input.report.totals.model.falseNegativeRate = 0.25;
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /falso negativo.*modelo/i.test(r)));
});

test('bloqueia promoção de modelo que não passou nas expectativas do catálogo', () => {
  const input = validBaseInput();
  input.report.verdict.modelPassed = false;
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /modelo falhou expectativas/i.test(r)));
});

test('recalibrar regras/parâmetros exige a referência dentro das metas, não o modelo em shadow', () => {
  const input = validBaseInput({
    promotionType: 'parameters',
  });
  input.report.verdict.modelPassed = false;
  input.report.totals.model = metrics({ falsePositiveRate: 0.9, falseNegativeRate: 0.9, averageLeadMinutes: 5 });
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, true, result.reasons.join('; '));
  assert.deepEqual(result.roles, ['reference']);
});

test('recalibrar regras/parâmetros bloqueia quando a referência sai das metas', () => {
  const input = validBaseInput({ promotionType: 'rules' });
  input.report.totals.reference.falsePositiveRate = 0.5;
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /falso positivo.*referência/i.test(r)));
});

test('recalibrar parâmetros não bloqueia por regressão que é só do modelo em shadow', () => {
  const input = validBaseInput({ promotionType: 'parameters' });
  input.comparison.regressions = [{ strategy: 'model', scope: 'total', metric: 'falseNegatives', before: 1, after: 2 }];
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, true, result.reasons.join('; '));
});

test('metas ausentes bloqueiam em vez de liberar por omissão', () => {
  const input = validBaseInput({ targets: null });
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /metas de avaliação ausentes/i.test(r)));
});

test('tipo de promoção desconhecido bloqueia', () => {
  const result = evaluatePromotionReadiness(validBaseInput({ promotionType: 'qualquer' }));
  assert.equal(result.allowed, false);
  assert.match(result.reasons[0], /tipo de promoção inválido/i);
});

test('tipo all exige referência e modelo dentro das metas e aprovados', () => {
  const input = validBaseInput({ promotionType: 'all' });
  input.report.totals.reference = metrics({ falsePositiveRate: 0.5 });
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /referência.*falso positivo|falso positivo.*referência/i.test(r)));
});
