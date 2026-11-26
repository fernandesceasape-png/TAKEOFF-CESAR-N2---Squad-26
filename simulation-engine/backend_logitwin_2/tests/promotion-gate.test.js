const test = require('node:test');
const assert = require('node:assert/strict');
const { evaluatePromotionReadiness, assertPromotionAllowed } = require('../services/promotionGateService');

function validBaseInput() {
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
        modelPassed: false,
      },
      totals: {
        model: {
          falsePositiveRate: 0.1,
          falseNegativeRate: 0.05,
          averageLeadMinutes: 40,
        },
      },
    },
    comparison: {
      comparable: true,
      regressions: [],
    },
    targets: {
      maxFalsePositiveRate: 0.2,
      maxFalseNegativeRate: 0.1,
      minLeadMinutes: 30,
      maxLeadMinutes: 45,
    },
  };
}

test('permite promoção ou recalibração quando avaliação é válida, sem regressão e dentro das metas', () => {
  const result = evaluatePromotionReadiness(validBaseInput());
  assert.equal(result.allowed, true);
  assert.deepEqual(result.reasons, []);
  assert.doesNotThrow(() => assertPromotionAllowed(validBaseInput()));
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

test('bloqueia quando métricas extrapolam as metas configuradas', () => {
  const input = validBaseInput();
  input.report.totals.model.falseNegativeRate = 0.25;
  const result = evaluatePromotionReadiness(input);
  assert.equal(result.allowed, false);
  assert.ok(result.reasons.some(r => /falso negativo/i.test(r)));
});