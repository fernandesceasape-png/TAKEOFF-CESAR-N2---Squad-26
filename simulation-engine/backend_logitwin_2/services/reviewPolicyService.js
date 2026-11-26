const { isObject, isText } = require('../validation/primitives');
const { parameters } = require('./riskParametersService');
const {
  PROMOTION_TYPES,
  validateTargets,
  checkRoleTargets,
  evaluatePromotionReadiness,
} = require('./promotionGateService');

// P9, item 5: gatilhos de revisão e critérios de retorno a uma versão anterior.
// A política é deliberadamente conservadora: a referência é a autoridade por padrão,
// o modelo em shadow pode exigir revisão sem derrubar a operação, e nenhum rollback
// é automático. O serviço classifica a evidência e aponta a versão anterior elegível.
const ACTIONS = Object.freeze({ CONTINUE: 'continue', REVIEW: 'review', ROLLBACK: 'rollback' });
const SEVERITIES = Object.freeze({ NONE: 'none', WARNING: 'warning', CRITICAL: 'critical' });
const DEFAULT_MAX_EVIDENCE_AGE_DAYS = 30;

const TRIGGERS = Object.freeze({
  MISSING_EVIDENCE: 'MISSING_EVIDENCE',
  STALE_EVIDENCE: 'STALE_EVIDENCE',
  INVALID_SCENARIOS: 'INVALID_SCENARIOS',
  REFERENCE_FAILED: 'REFERENCE_FAILED',
  MODEL_FAILED: 'MODEL_FAILED',
  TARGETS_INVALID: 'TARGETS_INVALID',
  TARGET_BREACH: 'TARGET_BREACH',
  REGRESSION: 'REGRESSION',
  NO_BASELINE: 'NO_BASELINE',
  IDENTITY_INVALID: 'IDENTITY_INVALID',
  IDENTITY_MISMATCH: 'IDENTITY_MISMATCH',
  INCIDENT: 'INCIDENT',
  MANUAL_REVIEW: 'MANUAL_REVIEW',
  NO_ROLLBACK_TARGET: 'NO_ROLLBACK_TARGET',
  PROMOTION_BLOCKED: 'PROMOTION_BLOCKED',
  INVALID_TYPE: 'INVALID_TYPE',
});

// O que volta em um rollback: a versão do lado que mudou e quais métricas precisam
// estar saudáveis na versão anterior.
const ROLLBACK_SCOPE = Object.freeze({
  model: { versionField: 'model', roles: ['model'] },
  rules: { versionField: 'reference', roles: ['reference'] },
  parameters: { versionField: 'parametersVersion', roles: ['reference'] },
  all: { versionField: 'model', roles: ['reference', 'model'] },
});

const SEVERITY_ORDER = Object.freeze({ none: 0, warning: 1, critical: 2 });
const CRITICAL_REGRESSION_METRICS = new Set(['falseNegatives', 'falseNegativeRate']);

function makeTrigger(code, severity, action, message) {
  return Object.freeze({ code, severity, action, message });
}

function maxSeverity(current, next) {
  return SEVERITY_ORDER[next] > SEVERITY_ORDER[current] ? next : current;
}

function parseTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function ageInDays(evaluatedAt, nowMs) {
  const evaluatedMs = parseTime(evaluatedAt);
  if (evaluatedMs === null || !Number.isFinite(nowMs)) return null;
  return (nowMs - evaluatedMs) / 86400000;
}

function isCriticalRegression(change) {
  if (CRITICAL_REGRESSION_METRICS.has(change?.metric)) return true;
  return String(change?.metric ?? '').includes('allBreachesWarnedInWindow');
}

function entryPasses(entry, role, targets) {
  if (entry?.scenariosValid !== true || validateTargets(targets).length > 0) return false;
  const strategy = entry.strategies?.[role];
  if (!isObject(strategy) || !isObject(strategy.totals)) return false;
  const failedChecks = strategy.checks?.failedChecks;
  if (!Array.isArray(failedChecks) || failedChecks.length > 0) return false;

  const totals = strategy.totals;
  return typeof totals.falsePositiveRate === 'number'
    && totals.falsePositiveRate <= targets.maxFalsePositiveRate
    && typeof totals.falseNegativeRate === 'number'
    && totals.falseNegativeRate <= targets.maxFalseNegativeRate
    && typeof totals.averageLeadMinutes === 'number'
    && totals.averageLeadMinutes >= targets.minLeadMinutes
    && totals.averageLeadMinutes <= targets.maxLeadMinutes;
}

// Versão anterior elegível: mesma versão de catálogo, versão diferente no campo que
// está sendo revertido, avaliação anterior e todos os papéis exigidos saudáveis.
function findRollbackTarget(history, currentIdentity, {
  versionField = 'model',
  roles = ['model'],
  targets = parameters.evaluation.targets,
  before = null,
} = {}) {
  if (!Array.isArray(history) || !isObject(currentIdentity) || !isText(currentIdentity.suiteVersion)) {
    return null;
  }
  const beforeMs = parseTime(before);
  const candidates = history
    .filter(entry => isObject(entry?.identity))
    .filter(entry => entry.identity.suiteVersion === currentIdentity.suiteVersion)
    .filter(entry => entry.identity[versionField] !== currentIdentity[versionField])
    .filter(entry => beforeMs === null || (parseTime(entry.evaluatedAt) ?? 0) < beforeMs)
    .filter(entry => roles.every(role => entryPasses(entry, role, targets)))
    .sort((a, b) => String(b.evaluatedAt ?? '').localeCompare(String(a.evaluatedAt ?? '')));

  const target = candidates[0];
  return target ? {
    identity: { ...target.identity },
    evaluatedAt: target.evaluatedAt,
    reportFile: target.reportFile ?? null,
  } : null;
}

function addIncidentTriggers(triggers, incidents) {
  if (!Array.isArray(incidents)) return;
  for (const incident of incidents) {
    if (!isObject(incident)) continue;
    if (incident.severity === 'critical') {
      triggers.push(makeTrigger(
        TRIGGERS.INCIDENT,
        SEVERITIES.CRITICAL,
        ACTIONS.ROLLBACK,
        incident.description || 'incidente crítico registrado'
      ));
    } else if (incident.severity === 'warning') {
      triggers.push(makeTrigger(
        TRIGGERS.INCIDENT,
        SEVERITIES.WARNING,
        ACTIONS.REVIEW,
        incident.description || 'incidente em observação'
      ));
    }
  }
}

function summarizeTriggers(triggers) {
  const rollbackRequired = triggers.some(trigger => trigger.action === ACTIONS.ROLLBACK);
  const reviewRequired = triggers.some(trigger => trigger.action === ACTIONS.REVIEW || trigger.action === ACTIONS.ROLLBACK);
  const severity = triggers.reduce((current, trigger) => maxSeverity(current, trigger.severity), SEVERITIES.NONE);
  const recommendedAction = rollbackRequired
    ? ACTIONS.ROLLBACK
    : reviewRequired
      ? ACTIONS.REVIEW
      : ACTIONS.CONTINUE;
  return { reviewRequired, rollbackRequired, severity, recommendedAction };
}

/**
 * Classifica se uma versão precisa de revisão e se cabe rollback.
 *
 * `authoritativeRole` é `reference` na arquitetura atual. Se um dia o modelo virar
 * autoridade, o chamador passa `model`: aí falha/regressão do modelo vira rollback.
 * `incidents` aceita `{ severity: 'warning' | 'critical', description }`.
 */
function evaluateReview({
  report = null,
  comparison = null,
  promotionType = 'model',
  targetIdentity = null,
  targets = parameters.evaluation.targets,
  authoritativeRole = 'reference',
  now = new Date(),
  maxEvidenceAgeDays = DEFAULT_MAX_EVIDENCE_AGE_DAYS,
  incidents = [],
  manualReview = false,
  history = [],
} = {}) {
  const triggers = [];
  const scope = ROLLBACK_SCOPE[promotionType];
  if (!scope) {
    triggers.push(makeTrigger(
      TRIGGERS.INVALID_TYPE,
      SEVERITIES.CRITICAL,
      ACTIONS.REVIEW,
      `tipo de promoção inválido: ${promotionType} (use ${PROMOTION_TYPES.join(', ')})`
    ));
    const promotion = evaluatePromotionReadiness({ report, comparison, targetIdentity, targets, promotionType });
    return {
      ...summarizeTriggers(triggers),
      promotionType,
      roles: [],
      triggers,
      rollbackTarget: null,
      promotion: { allowed: promotion.allowed, reasons: promotion.reasons },
    };
  }

  const roles = scope.roles;
  const reportObject = isObject(report) ? report : null;
  const identity = reportObject?.identity;
  const nowMs = now instanceof Date ? now.getTime() : parseTime(now);

  if (!reportObject) {
    triggers.push(makeTrigger(
      TRIGGERS.MISSING_EVIDENCE,
      SEVERITIES.CRITICAL,
      ACTIONS.REVIEW,
      'avaliação obrigatória ausente para revisar a versão'
    ));
  } else {
    if (reportObject.verdict?.scenariosValid !== true) {
      triggers.push(makeTrigger(
        TRIGGERS.INVALID_SCENARIOS,
        SEVERITIES.CRITICAL,
        ACTIONS.REVIEW,
        'cenários do catálogo não foram validados'
      ));
    }
    if (reportObject.verdict?.referencePassed !== true) {
      const referenceIsUnderReview = roles.includes('reference') && authoritativeRole === 'reference';
      triggers.push(makeTrigger(
        TRIGGERS.REFERENCE_FAILED,
        SEVERITIES.CRITICAL,
        referenceIsUnderReview ? ACTIONS.ROLLBACK : ACTIONS.REVIEW,
        'referência determinística falhou expectativas'
      ));
    }
    if (roles.includes('model') && reportObject.verdict?.modelPassed !== true) {
      const authoritative = authoritativeRole === 'model';
      triggers.push(makeTrigger(
        TRIGGERS.MODEL_FAILED,
        authoritative ? SEVERITIES.CRITICAL : SEVERITIES.WARNING,
        authoritative ? ACTIONS.ROLLBACK : ACTIONS.REVIEW,
        'modelo falhou expectativas do catálogo'
      ));
    }

    if (!isObject(identity) || !isText(identity.suiteVersion) || !isText(identity.parametersVersion)
      || !isText(identity.reference) || !isText(identity.model)) {
      triggers.push(makeTrigger(
        TRIGGERS.IDENTITY_INVALID,
        SEVERITIES.CRITICAL,
        ACTIONS.REVIEW,
        'identidade da avaliação incompleta ou inválida'
      ));
    } else if (isObject(targetIdentity)) {
      for (const field of ['suiteVersion', 'parametersVersion', 'reference', 'model']) {
        if (isText(targetIdentity[field]) && identity[field] !== targetIdentity[field]) {
          triggers.push(makeTrigger(
            TRIGGERS.IDENTITY_MISMATCH,
            SEVERITIES.CRITICAL,
            ACTIONS.REVIEW,
            `identidade divergente em ${field}: esperado "${targetIdentity[field]}", avaliado "${identity[field]}"`
          ));
        }
      }
    }

    const targetErrors = validateTargets(targets);
    if (targetErrors.length > 0) {
      triggers.push(makeTrigger(
        TRIGGERS.TARGETS_INVALID,
        SEVERITIES.CRITICAL,
        ACTIONS.REVIEW,
        `metas de avaliação inválidas: ${targetErrors.join('; ')}`
      ));
    } else {
      for (const role of roles) {
        const issues = checkRoleTargets(role, reportObject.totals, targets);
        if (issues.length > 0) {
          const authoritative = role === authoritativeRole;
          triggers.push(makeTrigger(
            TRIGGERS.TARGET_BREACH,
            authoritative ? SEVERITIES.CRITICAL : SEVERITIES.WARNING,
            authoritative ? ACTIONS.ROLLBACK : ACTIONS.REVIEW,
            issues.join('; ')
          ));
        }
      }
    }

    const relevantRoles = new Set(roles);
    if (!isObject(comparison) || comparison.comparable !== true || !Array.isArray(comparison.regressions)) {
      triggers.push(makeTrigger(
        TRIGGERS.NO_BASELINE,
        SEVERITIES.WARNING,
        ACTIONS.REVIEW,
        'sem comparação válida com a versão anterior'
      ));
    } else {
      const relevant = comparison.regressions.filter(change => !change?.strategy || relevantRoles.has(change.strategy));
      if (relevant.length > 0) {
        const authoritativeRegression = relevant.some(change => change.strategy === authoritativeRole);
        const critical = authoritativeRegression || relevant.some(isCriticalRegression);
        triggers.push(makeTrigger(
          TRIGGERS.REGRESSION,
          critical ? SEVERITIES.CRITICAL : SEVERITIES.WARNING,
          authoritativeRegression ? ACTIONS.ROLLBACK : ACTIONS.REVIEW,
          `regressão detectada: ${relevant.map(change => `${change.strategy ?? '?'}/${change.scope ?? '?'}/${change.metric ?? '?'}`).join(', ')}`
        ));
      }
    }

    const age = ageInDays(reportObject.evaluatedAt, nowMs);
    if (age === null) {
      triggers.push(makeTrigger(
        TRIGGERS.STALE_EVIDENCE,
        SEVERITIES.WARNING,
        ACTIONS.REVIEW,
        'avaliação sem data válida para provar atualidade'
      ));
    } else if (age > maxEvidenceAgeDays) {
      triggers.push(makeTrigger(
        TRIGGERS.STALE_EVIDENCE,
        SEVERITIES.WARNING,
        ACTIONS.REVIEW,
        `avaliação com ${age.toFixed(1)} dias; limite de ${maxEvidenceAgeDays} dias`
      ));
    }
  }

  addIncidentTriggers(triggers, incidents);
  if (manualReview) {
    triggers.push(makeTrigger(
      TRIGGERS.MANUAL_REVIEW,
      SEVERITIES.WARNING,
      ACTIONS.REVIEW,
      'revisão solicitada manualmente'
    ));
  }

  const promotion = evaluatePromotionReadiness({
    report: reportObject,
    comparison,
    targetIdentity,
    targets,
    promotionType,
  });
  if (!promotion.allowed && triggers.length === 0) {
    triggers.push(makeTrigger(
      TRIGGERS.PROMOTION_BLOCKED,
      SEVERITIES.WARNING,
      ACTIONS.REVIEW,
      promotion.reasons.join('; ')
    ));
  }

  const summary = summarizeTriggers(triggers);
  let rollbackTarget = null;
  if (summary.rollbackRequired) {
    rollbackTarget = reportObject && isObject(identity)
      ? findRollbackTarget(history, identity, {
        versionField: scope.versionField,
        roles,
        targets,
        before: reportObject.evaluatedAt ?? null,
      })
      : null;
    if (!rollbackTarget) {
      triggers.push(makeTrigger(
        TRIGGERS.NO_ROLLBACK_TARGET,
        SEVERITIES.CRITICAL,
        ACTIONS.REVIEW,
        'rollback necessário, mas nenhuma versão anterior elegível foi encontrada'
      ));
    }
  }

  return {
    ...summarizeTriggers(triggers),
    promotionType,
    roles,
    triggers,
    rollbackTarget,
    promotion: { allowed: promotion.allowed, reasons: promotion.reasons },
  };
}

module.exports = {
  ACTIONS,
  SEVERITIES,
  TRIGGERS,
  ROLLBACK_SCOPE,
  DEFAULT_MAX_EVIDENCE_AGE_DAYS,
  findRollbackTarget,
  evaluateReview,
};
