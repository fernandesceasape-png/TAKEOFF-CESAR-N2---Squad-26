const { isObject, isText } = require('../validation/primitives');
const { parameters } = require('./riskParametersService');

const IDENTITY_FIELDS = ['suiteVersion', 'parametersVersion', 'reference', 'model'];
const PROMOTION_TYPES = Object.freeze(['model', 'rules', 'parameters', 'all']);
// "rules" e "parameters" mudam a referência determinística; "model" promove o modelo.
// "all" exige os dois lados, para quando a mudança altera o pacote inteiro.
const ROLES_BY_TYPE = Object.freeze({
  model: ['model'],
  rules: ['reference'],
  parameters: ['reference'],
  all: ['reference', 'model'],
});

function hasValidIdentity(identity) {
  return isObject(identity) && IDENTITY_FIELDS.every(field => isText(identity[field]));
}

function isRate(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isPositiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

function validateTargets(targets) {
  if (!isObject(targets)) return ['metas de avaliação ausentes'];
  const reasons = [];
  if (!isRate(targets.maxFalsePositiveRate)) reasons.push('meta maxFalsePositiveRate inválida');
  if (!isRate(targets.maxFalseNegativeRate)) reasons.push('meta maxFalseNegativeRate inválida');
  if (!isPositiveNumber(targets.minLeadMinutes)) reasons.push('meta minLeadMinutes inválida');
  if (!isPositiveNumber(targets.maxLeadMinutes)) reasons.push('meta maxLeadMinutes inválida');
  if (isPositiveNumber(targets.minLeadMinutes) && isPositiveNumber(targets.maxLeadMinutes)
    && targets.minLeadMinutes > targets.maxLeadMinutes) {
    reasons.push('meta de antecedência invertida (minLeadMinutes > maxLeadMinutes)');
  }
  return reasons;
}

function checkRoleTargets(role, totals, targets) {
  const metrics = totals?.[role];
  const subject = role === 'model' ? 'do modelo' : 'da referência';
  if (!isObject(metrics)) return [`métricas ${subject} ausentes na avaliação`];

  const reasons = [];
  if (typeof metrics.falsePositiveRate !== 'number') {
    reasons.push(`taxa de falso positivo ${subject} ausente na avaliação`);
  } else if (metrics.falsePositiveRate > targets.maxFalsePositiveRate) {
    reasons.push(
      `taxa de falso positivo ${subject} (${metrics.falsePositiveRate}) acima do limite (${targets.maxFalsePositiveRate})`
    );
  }

  if (typeof metrics.falseNegativeRate !== 'number') {
    reasons.push(`taxa de falso negativo ${subject} ausente na avaliação`);
  } else if (metrics.falseNegativeRate > targets.maxFalseNegativeRate) {
    reasons.push(
      `taxa de falso negativo ${subject} (${metrics.falseNegativeRate}) acima do limite (${targets.maxFalseNegativeRate})`
    );
  }

  if (typeof metrics.averageLeadMinutes !== 'number') {
    reasons.push(`antecedência média ${subject} ausente na avaliação`);
  } else if (metrics.averageLeadMinutes < targets.minLeadMinutes || metrics.averageLeadMinutes > targets.maxLeadMinutes) {
    reasons.push(
      `antecedência média ${subject} (${metrics.averageLeadMinutes} min) fora da meta (${targets.minLeadMinutes}–${targets.maxLeadMinutes} min)`
    );
  }

  return reasons;
}

/**
 * Exige avaliação válida, sem regressão e alinhada à identidade alvo
 * antes de promover ou recalibrar modelos, parâmetros ou regras.
 *
 * `promotionType` define qual lado precisa cumprir as metas:
 * - `model`: o modelo promovido precisa ter passado nas expectativas e nas metas;
 * - `rules`/`parameters`: a referência determinística precisa cumprir as metas;
 * - `all`: referência e modelo precisam cumprir as metas.
 *
 * As metas padrão vêm de `config/riskParameters.json`. O chamador pode
 * sobrescrevê-las, mas um conjunto ausente ou inválido bloqueia a promoção.
 */
function evaluatePromotionReadiness({
  report,
  comparison = null,
  targetIdentity = null,
  targets = parameters.evaluation.targets,
  promotionType = 'model',
} = {}) {
  const reasons = [];
  const roles = ROLES_BY_TYPE[promotionType];

  if (!roles) {
    return {
      allowed: false,
      reasons: [`tipo de promoção inválido: ${promotionType} (use ${PROMOTION_TYPES.join(', ')})`],
      promotionType,
      roles: [],
      targets,
    };
  }

  if (!isObject(report)) {
    reasons.push('avaliação obrigatória ausente antes de promover ou recalibrar');
    return { allowed: false, reasons, promotionType, roles, targets };
  }

  const verdict = report.verdict ?? {};
  if (verdict.scenariosValid !== true) {
    reasons.push('cenários do catálogo não validados (verdict.scenariosValid !== true)');
  }
  if (verdict.referencePassed !== true) {
    reasons.push('estratégia de referência falhou expectativas (verdict.referencePassed !== true)');
  }
  if (roles.includes('model') && verdict.modelPassed !== true) {
    reasons.push('modelo falhou expectativas do catálogo (verdict.modelPassed !== true)');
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
  } else if (!Array.isArray(comparison.regressions)) {
    reasons.push('comparação sem lista de regressões');
  } else {
    const relevant = comparison.regressions.filter(change => !change.strategy || roles.includes(change.strategy));
    if (relevant.length > 0) reasons.push(`regressão detectada (${relevant.length} item(ns))`);
  }

  const targetReasons = validateTargets(targets);
  reasons.push(...targetReasons);
  if (targetReasons.length === 0) {
    for (const role of roles) reasons.push(...checkRoleTargets(role, report.totals, targets));
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    promotionType,
    roles,
    targets,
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
  IDENTITY_FIELDS,
  PROMOTION_TYPES,
  ROLES_BY_TYPE,
  validateTargets,
  checkRoleTargets,
  evaluatePromotionReadiness,
  assertPromotionAllowed,
};
