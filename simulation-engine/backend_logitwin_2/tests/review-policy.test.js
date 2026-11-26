const test = require('node:test');
const assert = require('node:assert/strict');
const {
  ACTIONS,
  TRIGGERS,
  evaluateReview,
  findRollbackTarget,
} = require('../services/reviewPolicyService');

const NOW = new Date('2026-11-26T12:00:00.000Z');
const TARGETS = Object.freeze({
  maxFalsePositiveRate: 0.2,
  maxFalseNegativeRate: 0.1,
  minLeadMinutes: 30,
  maxLeadMinutes: 45,
});
const BASE_IDENTITY = Object.freeze({
  suiteVersion: 'p9-1.0.0',
  parametersVersion: 'p7-2026.11.0',
  reference: 'deterministic-reference@1.2.0',
  model: 'stay-regression@1.0.0',
});
const CLEAN_COMPARISON = Object.freeze({ comparable: true, regressions: [] });

function metrics(overrides = {}) {
  return {
    falsePositiveRate: 0.1,
    falseNegativeRate: 0.05,
    averageLeadMinutes: 40,
    ...overrides,
  };
}

function report({
  identity = {},
  verdict = {},
  referenceMetrics = {},
  modelMetrics = {},
  evaluatedAt = '2026-11-25T12:00:00.000Z',
} = {}) {
  return {
    identity: { ...BASE_IDENTITY, ...identity },
    evaluatedAt,
    verdict: {
      scenariosValid: true,
      referencePassed: true,
      modelPassed: true,
      ...verdict,
    },
    totals: {
      reference: metrics(referenceMetrics),
      model: metrics(modelMetrics),
    },
  };
}

function historyEntry({
  evaluatedAt,
  identity = {},
  referenceMetrics = {},
  modelMetrics = {},
  referencePassed = true,
  modelPassed = true,
} = {}) {
  return {
    evaluatedAt,
    identity: { ...BASE_IDENTITY, ...identity },
    reportFile: `${evaluatedAt}.json`,
    scenariosValid: true,
    strategies: {
      reference: {
        totals: metrics(referenceMetrics),
        checks: { failedChecks: referencePassed ? [] : ['referencia-falhou'] },
      },
      model: {
        totals: metrics(modelMetrics),
        checks: { failedChecks: modelPassed ? [] : ['modelo-falhou'] },
      },
    },
    comparison: {},
  };
}

test('versão saudável e evidência recente não exige revisão', () => {
  const result = evaluateReview({
    report: report(),
    comparison: CLEAN_COMPARISON,
    targets: TARGETS,
    now: NOW,
  });
  assert.equal(result.reviewRequired, false);
  assert.equal(result.rollbackRequired, false);
  assert.equal(result.recommendedAction, ACTIONS.CONTINUE);
  assert.deepEqual(result.triggers, []);
});

test('modelo em shadow que falha metas exige revisão, não rollback', () => {
  const result = evaluateReview({
    report: report({
      verdict: { modelPassed: false },
      modelMetrics: { falsePositiveRate: 0.5, falseNegativeRate: 0.5 },
    }),
    comparison: CLEAN_COMPARISON,
    targets: TARGETS,
    now: NOW,
  });
  assert.equal(result.reviewRequired, true);
  assert.equal(result.rollbackRequired, false);
  assert.equal(result.recommendedAction, ACTIONS.REVIEW);
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.MODEL_FAILED));
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.TARGET_BREACH));
});

test('falha da referência ao revisar modelo exige revisão, não rollback do modelo', () => {
  const result = evaluateReview({
    report: report({ verdict: { referencePassed: false } }),
    comparison: CLEAN_COMPARISON,
    promotionType: 'model',
    targets: TARGETS,
    now: NOW,
  });
  assert.equal(result.reviewRequired, true);
  assert.equal(result.rollbackRequired, false);
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.REFERENCE_FAILED));
});

test('falha da referência autoritativa exige rollback e aponta versão anterior', () => {
  const previous = historyEntry({
    evaluatedAt: '2026-11-20T12:00:00.000Z',
    identity: { reference: 'deterministic-reference@1.1.0' },
  });
  const result = evaluateReview({
    report: report({
      verdict: { referencePassed: false },
      referenceMetrics: { falsePositiveRate: 0.5 },
    }),
    comparison: CLEAN_COMPARISON,
    promotionType: 'rules',
    targets: TARGETS,
    now: NOW,
    history: [previous],
  });
  assert.equal(result.rollbackRequired, true);
  assert.equal(result.recommendedAction, ACTIONS.ROLLBACK);
  assert.equal(result.rollbackTarget.identity.reference, 'deterministic-reference@1.1.0');
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.REFERENCE_FAILED));
});

test('modelo autoritativo que falha exige rollback para versão saudável', () => {
  const previous = historyEntry({
    evaluatedAt: '2026-11-20T12:00:00.000Z',
    identity: { model: 'stay-regression@0.9.0' },
  });
  const result = evaluateReview({
    report: report({
      verdict: { modelPassed: false },
      modelMetrics: { falsePositiveRate: 0.5 },
    }),
    comparison: CLEAN_COMPARISON,
    promotionType: 'model',
    authoritativeRole: 'model',
    targets: TARGETS,
    now: NOW,
    history: [previous],
  });
  assert.equal(result.rollbackRequired, true);
  assert.equal(result.rollbackTarget.identity.model, 'stay-regression@0.9.0');
});

test('regressão na referência exige rollback; no modelo shadow exige revisão', () => {
  const previous = historyEntry({
    evaluatedAt: '2026-11-20T12:00:00.000Z',
    identity: { reference: 'deterministic-reference@1.1.0' },
  });
  const referenceResult = evaluateReview({
    report: report(),
    comparison: {
      comparable: true,
      regressions: [{ strategy: 'reference', scope: 'total', metric: 'falseNegatives', before: 0, after: 1 }],
    },
    promotionType: 'parameters',
    targets: TARGETS,
    now: NOW,
    history: [previous],
  });
  assert.equal(referenceResult.rollbackRequired, true);

  const modelResult = evaluateReview({
    report: report(),
    comparison: {
      comparable: true,
      regressions: [{ strategy: 'model', scope: 'total', metric: 'falseNegatives', before: 0, after: 1 }],
    },
    promotionType: 'model',
    targets: TARGETS,
    now: NOW,
  });
  assert.equal(modelResult.rollbackRequired, false);
  assert.equal(modelResult.reviewRequired, true);
  assert.ok(modelResult.triggers.some(trigger => trigger.code === TRIGGERS.REGRESSION));
});

test('evidência vencida exige revisão', () => {
  const result = evaluateReview({
    report: report({ evaluatedAt: '2026-10-01T12:00:00.000Z' }),
    comparison: CLEAN_COMPARISON,
    targets: TARGETS,
    now: NOW,
    maxEvidenceAgeDays: 30,
  });
  assert.equal(result.reviewRequired, true);
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.STALE_EVIDENCE));
});

test('incidente crítico exige rollback', () => {
  const previous = historyEntry({
    evaluatedAt: '2026-11-20T12:00:00.000Z',
    identity: { model: 'stay-regression@0.9.0' },
  });
  const result = evaluateReview({
    report: report(),
    comparison: CLEAN_COMPARISON,
    targets: TARGETS,
    now: NOW,
    incidents: [{ severity: 'critical', description: 'falha em produção' }],
    history: [previous],
  });
  assert.equal(result.rollbackRequired, true);
  assert.equal(result.rollbackTarget.identity.model, 'stay-regression@0.9.0');
});

test('sem versão anterior elegível, rollback não inventa destino', () => {
  const result = evaluateReview({
    report: report({ verdict: { referencePassed: false } }),
    comparison: CLEAN_COMPARISON,
    promotionType: 'parameters',
    targets: TARGETS,
    now: NOW,
    history: [],
  });
  assert.equal(result.rollbackRequired, true);
  assert.equal(result.rollbackTarget, null);
  assert.ok(result.triggers.some(trigger => trigger.code === TRIGGERS.NO_ROLLBACK_TARGET));
});

test('findRollbackTarget escolhe a versão anterior saudável mais recente', () => {
  const history = [
    historyEntry({
      evaluatedAt: '2026-11-01T12:00:00.000Z',
      identity: { model: 'stay-regression@0.1.0' },
    }),
    historyEntry({
      evaluatedAt: '2026-11-10T12:00:00.000Z',
      identity: { model: 'stay-regression@0.2.0' },
      modelMetrics: { falsePositiveRate: 0.5 },
    }),
    historyEntry({
      evaluatedAt: '2026-11-15T12:00:00.000Z',
      identity: { model: 'stay-regression@0.3.0' },
    }),
  ];
  const target = findRollbackTarget(
    history,
    { ...BASE_IDENTITY, model: 'stay-regression@0.4.0' },
    {
      versionField: 'model',
      roles: ['model'],
      targets: TARGETS,
      before: '2026-11-25T12:00:00.000Z',
    }
  );
  assert.equal(target.identity.model, 'stay-regression@0.3.0');
});
