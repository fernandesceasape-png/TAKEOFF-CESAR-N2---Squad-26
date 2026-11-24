const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./storageService');

// P9, item 3: métricas de cada avaliação por versão e detecção de regressão.
// O histórico fica no repositório (documentacao/ia-sla/avaliacoes/historico.json), junto do código
// que o gerou. Só avaliações do mesmo catálogo (suiteVersion) são comparáveis: os casos são os mesmos.

const AVALIACOES_DIR = path.resolve(__dirname, '../../../documentacao/ia-sla/avaliacoes');
const HISTORY_PATH = path.join(AVALIACOES_DIR, 'historico.json');
const ROLES = Object.freeze(['reference', 'model']);
const METRICS = Object.freeze(['alertsSettled', 'falsePositives', 'falsePositiveRate', 'sla2Breaches',
  'falseNegatives', 'falseNegativeRate', 'averageLeadMinutes', 'leadInWindowRate', 'withinTargets']);

const identityKey = identity => [identity.suiteVersion, identity.reference, identity.model, identity.parametersVersion].join('__');

function reportFileName(identity) {
  return `${identityKey(identity)}.json`;
}

const pickMetrics = metrics => (metrics ? Object.fromEntries(METRICS.map(name => [name, structuredClone(metrics[name])])) : null);

// Resumo de uma avaliação: o necessário para acompanhar a versão e comparar, sem o relatório inteiro.
function summarizeForHistory(report, evaluatedAt) {
  const strategy = role => ({
    totals: pickMetrics(report.totals[role]),
    categories: Object.fromEntries(Object.entries(report.categories).map(([category, summary]) => [category, pickMetrics(summary[role])])),
    checks: {
      ...report.totals.checks[role],
      failedChecks: report.scenarios.flatMap(s => s[role].checks.filter(c => !c.passed).map(c => `${s.id}:${c.expectation}`)).sort(),
    },
  });
  return {
    evaluatedAt,
    identity: { ...report.identity },
    reportFile: reportFileName(report.identity),
    scenariosValid: report.verdict.scenariosValid,
    strategies: Object.fromEntries(ROLES.map(role => [role, strategy(role)])),
    comparison: { ...report.comparison.summary },
  };
}

function loadHistory(filePath = HISTORY_PATH) {
  if (!fs.existsSync(filePath)) return [];
  const history = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(history) || history.some(entry => !entry?.identity || !entry?.strategies)) {
    throw new Error(`Histórico de avaliações inválido: ${filePath}`);
  }
  // O arquivo é versionado e pode ser editado/mergeado: não confie na ordem física dele.
  return [...history].sort((a, b) => String(a.evaluatedAt ?? '').localeCompare(String(b.evaluatedAt ?? '')));
}

// Mesma identidade substitui a entrada anterior: salvar de novo a mesma versão não duplica a linha.
function upsertHistory(history, entry) {
  const key = identityKey(entry.identity);
  return [...history.filter(item => identityKey(item.identity) !== key), entry]
    .sort((a, b) => a.evaluatedAt.localeCompare(b.evaluatedAt));
}

function saveHistory(history, filePath = HISTORY_PATH) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeJsonAtomic(filePath, history);
}

// Base de comparação: a avaliação mais recente do mesmo catálogo, inclusive com a mesma identidade.
// Mesma identidade e números diferentes também é regressão: o código mudou sem subir a versão.
// A data manda, não a posição no array: o histórico versionado pode chegar fora de ordem após um merge.
function findBaseline(history, identity) {
  return history
    .filter(entry => entry.identity.suiteVersion === identity.suiteVersion)
    .reduce((latest, entry) => (!latest || String(entry.evaluatedAt ?? '') > String(latest.evaluatedAt ?? '') ? entry : latest), null);
}

// Contagens e taxas no mesmo conjunto de casos são comparáveis diretamente; a média entra pela meta.
const RULES = Object.freeze([
  { metric: 'falseNegatives', worseWhen: (before, after) => after > before },
  { metric: 'falsePositives', worseWhen: (before, after) => after > before },
  { metric: 'falseNegativeRate', worseWhen: (before, after) => after > before },
  { metric: 'falsePositiveRate', worseWhen: (before, after) => after > before },
  { metric: 'leadInWindowRate', worseWhen: (before, after) => after < before },
]);

const TARGET_RULES = Object.freeze([
  { metric: 'averageLeadMinutesWithinTarget', field: 'averageLeadMinutes' },
  { metric: 'falseNegativeRateWithinTarget', field: 'falseNegativeRate' },
  { metric: 'falsePositiveRateWithinTarget', field: 'falsePositiveRate' },
]);

function compareMetrics(scope, before, after) {
  const changes = [];
  if (!before || !after) return changes;
  for (const { metric, worseWhen } of RULES) {
    const [a, b] = [before[metric], after[metric]];
    if (a === null || b === null || a === undefined || b === undefined || a === b) continue;
    changes.push({ scope, metric, before: a, after: b, kind: worseWhen(a, b) ? 'regression' : 'improvement' });
  }
  for (const { metric, field } of TARGET_RULES) {
    const [inBefore, inAfter] = [before.withinTargets?.[field], after.withinTargets?.[field]];
    if (typeof inBefore === 'boolean' && typeof inAfter === 'boolean' && inBefore !== inAfter) {
      changes.push({ scope, metric, before: inBefore, after: inAfter, kind: inAfter ? 'improvement' : 'regression' });
    }
  }
  return changes;
}

function compareChecks(before, after) {
  const [wasFailing, isFailing] = [new Set(before.failedChecks), new Set(after.failedChecks)];
  return [
    ...[...isFailing].filter(id => !wasFailing.has(id)).map(id => ({ scope: 'expectativa', metric: id, before: 'ok', after: 'falhou', kind: 'regression' })),
    ...[...wasFailing].filter(id => !isFailing.has(id)).map(id => ({ scope: 'expectativa', metric: id, before: 'falhou', after: 'ok', kind: 'improvement' })),
  ];
}

// Compara a avaliação atual com a base, por papel (referência e modelo), no total, por categoria e por expectativa.
function compareEvaluations(baseline, current) {
  if (!baseline) return { comparable: false, reason: 'Sem avaliação anterior deste catálogo no histórico.', regressions: [], improvements: [] };
  if (baseline.identity.suiteVersion !== current.identity.suiteVersion) {
    return { comparable: false, reason: 'Catálogos diferentes: os casos não são os mesmos.', regressions: [], improvements: [] };
  }
  const identityChanges = ['reference', 'model', 'parametersVersion']
    .filter(field => baseline.identity[field] !== current.identity[field])
    .map(field => ({ field, before: baseline.identity[field], after: current.identity[field] }));
  const changes = ROLES.flatMap(role => {
    const [before, after] = [baseline.strategies[role], current.strategies[role]];
    return [
      ...compareMetrics('total', before.totals, after.totals),
      ...Object.keys(after.categories).flatMap(category => compareMetrics(category, before.categories[category], after.categories[category])),
      ...compareChecks(before.checks, after.checks),
    ].map(change => ({ strategy: role, ...change }));
  });
  return {
    comparable: true,
    baseline: { evaluatedAt: baseline.evaluatedAt, identity: baseline.identity },
    identityChanges,
    regressions: changes.filter(change => change.kind === 'regression'),
    improvements: changes.filter(change => change.kind === 'improvement'),
  };
}

module.exports = {
  AVALIACOES_DIR, HISTORY_PATH, identityKey, reportFileName, summarizeForHistory,
  loadHistory, upsertHistory, saveHistory, findBaseline, compareEvaluations,
};
