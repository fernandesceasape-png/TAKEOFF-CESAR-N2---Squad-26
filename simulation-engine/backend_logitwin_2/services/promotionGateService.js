const { isObject, isText } = require('../validation/primitives');

const IDENTITY_FIELDS = ['suiteVersion', 'parametersVersion', 'reference', 'model'];

function hasValidIdentity(identity) {
  return isObject(identity) && IDENTITY_FIELDS.every(field => isText(identity[field]));
}

function checkTargets(totals, targets) {
  if (!isObject(targets) || !isObject(totals)) return [];
  const reasons = [];
  const modelMetrics = totals.model;
  if (!modelMetrics) return reasons;

  if (
    typeof targets.maxFalsePositiveRate === 'number' &&
    typeof modelMetrics.falsePositiveRate === 'number' &&
    modelMetrics.falsePositiveRate > targets.maxFalsePositiveRate
  ) {
    reasons.push(
      `taxa de falso positivo do modelo (${modelMetrics.falsePositiveRate}) acima do limite (${targets.maxFalsePositiveRate})`
    );
  }

  if (
    typeof targets.maxFalseNegativeRate === 'number' &&
    typeof modelMetrics.falseNegativeRate === 'number' &&
    modelMetrics.falseNegativeRate > targets.maxFalseNegativeRate
  ) {
    reasons.push(
      `taxa de falso negativo do modelo (${modelMetrics.falseNegativeRate}) acima do limite (${targets.maxFalseNegativeRate})`
    );
  }

  if (
    typeof targets.minLeadMinutes === 'number' &&
    typeof targets.maxLeadMinutes === 'number' &&
    typeof modelMetrics.averageLeadMinutes === 'number' &&
    (modelMetrics.averageLeadMinutes < targets.minLeadMinutes ||
      modelMetrics.averageLeadMinutes > targets.maxLeadMinutes)
  ) {
    reasons.push(
      `antecedência média (${modelMetrics.averageLeadMinutes} min) fora da meta (${targets.minLeadMinutes}–${targets.maxLeadMinutes} min)`
    );
  }

  return reasons;
}

/**
 * Exige avaliação válida, sem regressão e alinhada à identidade alvo
 * antes de promover ou recalibrar modelos, parâmetros ou regras.
 */
function evaluatePromotionReadiness({
  report,
  comparison = null,
  targetIdentity = null,
  targets = null,
  requireEvidence = true,
} = {}) {
  const reasons = [];

  if (!isObject(report)) {
    if (requireEvidence) reasons.push('avaliação obrigatória ausente antes de promover ou recalibrar');
    return { allowed: reasons.length === 0, reasons };
  }

  const verdict = report.verdict ?? {};
  if (verdict.scenariosValid !== true) {
    reasons.push('cenários do catálogo não validados (verdict.scenariosValid !== true)');
  }
  if (verdict.referencePassed !== true) {
    reasons.push('estratégia de referência falhou expectativas (verdict.referencePassed !== true)');
  }

  if (!hasValidIdentity(report.identity)) {
    reasons.push('identidade da avaliação incompleta ou inválida');
  } else if (isObject(targetIdentity)) {
    for (const field of IDENTITY_FIELDS) {
      if (isText(targetIdentity[field]) && report.identity[field] !== targetIdentity[field]) {
        reasons.push(
          `identidade divergente em ${field}: esperado "${targetIdentity[field]}", avaliado "${report.identity[field]}"`
        );
      }
    }
  }

  if (!isObject(comparison)) {
    reasons.push('comparação com histórico ausente para validar ausência de regressão');
  } else if (comparison.comparable !== true) {
    reasons.push(`avaliação não comparável com a base: ${comparison.reason ?? 'sem base'}`);
  } else if (Array.isArray(comparison.regressions) && comparison.regressions.length > 0) {
    reasons.push(`regressão detectada (${comparison.regressions.length} item(ns))`);
  }

  reasons.push(...checkTargets(report.totals, targets));

  return {
    allowed: reasons.length === 0,
    reasons,
  };
}

function assertPromotionAllowed(options) {
  const result = evaluatePromotionReadiness(options);
  if (!result.allowed) {
    throw new Error(`Promoção/recalibração bloqueada: ${result.reasons.join('; ')}`);
  }
  return result;
}

module.exports = {
  evaluatePromotionReadiness,
  assertPromotionAllowed,
};