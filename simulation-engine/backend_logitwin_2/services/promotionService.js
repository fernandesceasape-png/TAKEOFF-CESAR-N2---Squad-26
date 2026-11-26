const fs = require('fs');
const path = require('path');
const { isObject, isText } = require('../validation/primitives');
const { parameters } = require('./riskParametersService');
const history = require('./evaluationHistoryService');
const { evaluatePromotionReadiness, PROMOTION_TYPES } = require('./promotionGateService');
const { writeJsonAtomic } = require('./storageService');

// P9, itens 3 e 4: porta única para ler a evidência de avaliação, aplicar o gate e
// registrar a decisão de promoção/recalibração. O script `promote-strategy.js` usa
// este serviço; qualquer fluxo programático deve usar `applyPromotion`.
const PROMOTION_LOG_PATH = path.resolve(__dirname, '../data/promotions.json');

function readJson(filePath, label) {
  if (!fs.existsSync(filePath)) throw new Error(`${label} não encontrado: ${filePath}`);
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (error) {
    throw new Error(`${label} inválido: ${filePath} (${error.message})`);
  }
}

function loadReport({ reportPath = null, identity = null, reportsDir = history.AVALIACOES_DIR } = {}) {
  const resolved = reportPath
    ? path.resolve(reportPath)
    : isObject(identity)
      ? path.join(reportsDir, history.reportFileName(identity))
      : null;
  if (!resolved) throw new Error('Informe o relatório da avaliação ou a identidade avaliada.');

  const report = readJson(resolved, 'Relatório de avaliação');
  if (!isObject(report) || !isObject(report.identity) || !isObject(report.totals)) {
    throw new Error(`Relatório de avaliação inválido: ${resolved}`);
  }
  return { report, reportPath: resolved };
}

// Compara o relatório candidato com a última avaliação do mesmo catálogo no histórico.
// Se o relatório já estiver salvo, a base pode ser ele mesmo: nesse caso não há regressão.
function evaluatePromotion({
  reportPath = null,
  identity = null,
  historyPath = history.HISTORY_PATH,
  targets = parameters.evaluation.targets,
  promotionType = 'model',
  targetIdentity = null,
  reportsDir = history.AVALIACOES_DIR,
} = {}) {
  const loaded = loadReport({ reportPath, identity, reportsDir });
  const entries = history.loadHistory(historyPath);
  const evaluatedAt = isText(loaded.report.evaluatedAt) ? loaded.report.evaluatedAt : new Date().toISOString();
  const current = history.summarizeForHistory(loaded.report, evaluatedAt);
  const baseline = history.findBaseline(entries, current.identity);
  const comparison = baseline
    ? history.compareEvaluations(baseline, current)
    : { comparable: false, reason: 'Sem avaliação anterior deste catálogo no histórico.', regressions: [], improvements: [] };

  const result = evaluatePromotionReadiness({
    report: loaded.report,
    comparison,
    targetIdentity,
    targets,
    promotionType,
  });

  return {
    ...result,
    identity: { ...loaded.report.identity },
    reportFile: loaded.reportPath,
    baseline: baseline ? { evaluatedAt: baseline.evaluatedAt, identity: { ...baseline.identity } } : null,
  };
}

function assertPromotion(options) {
  const result = evaluatePromotion(options);
  if (!result.allowed) {
    throw new Error(`Promoção/recalibração bloqueada: ${result.reasons.join('; ')}`);
  }
  return result;
}

// Aplicação programática: a função só roda depois que o gate libera a evidência.
// Serve para quem for trocar a autoridade do modelo/regra sem repetir a checagem.
async function applyPromotion({ apply, ...options } = {}) {
  if (typeof apply !== 'function') throw new Error('applyPromotion exige uma função apply.');
  const result = assertPromotion(options);
  const applied = await apply(result);
  return { ...result, applied };
}

function loadPromotionLog(filePath = PROMOTION_LOG_PATH) {
  if (!fs.existsSync(filePath)) return [];
  const entries = readJson(filePath, 'Registro de promoções');
  if (!Array.isArray(entries)) throw new Error(`Registro de promoções inválido: ${filePath}`);
  return entries;
}

function recordPromotionDecision(result, {
  filePath = PROMOTION_LOG_PATH,
  actor = null,
  note = null,
  decidedAt = new Date().toISOString(),
} = {}) {
  if (!isObject(result) || typeof result.allowed !== 'boolean') {
    throw new Error('Resultado de promoção inválido para registro.');
  }
  if (!PROMOTION_TYPES.includes(result.promotionType)) {
    throw new Error(`Tipo de promoção inválido para registro: ${result.promotionType}`);
  }
  if (actor !== null && !isText(actor)) throw new Error('actor deve ser um texto não vazio quando informado.');
  if (note !== null && !isText(note)) throw new Error('note deve ser um texto não vazio quando informado.');

  const entry = {
    decidedAt,
    allowed: result.allowed,
    promotionType: result.promotionType,
    identity: result.identity ?? null,
    reportFile: result.reportFile ?? null,
    reasons: Array.isArray(result.reasons) ? [...result.reasons] : [],
    actor,
    note,
  };
  const entries = loadPromotionLog(filePath);
  entries.push(entry);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  writeJsonAtomic(filePath, entries);
  return entry;
}

// Usado pelo teste de portão: a versão atual dos parâmetros/referência precisa ter
// uma avaliação salva. Mudar `riskParameters.json` sem salvar a avaliação reprova.
function findLatestEvaluationForIdentity(identity, { historyPath = history.HISTORY_PATH } = {}) {
  if (!isObject(identity)) throw new Error('Identidade da avaliação é obrigatória.');
  return history.loadHistory(historyPath)
    .filter(entry => ['suiteVersion', 'parametersVersion', 'reference'].every(field => entry.identity[field] === identity[field]))
    .sort((a, b) => String(a.evaluatedAt ?? '').localeCompare(String(b.evaluatedAt ?? '')))
    .at(-1) ?? null;
}

module.exports = {
  PROMOTION_LOG_PATH,
  loadReport,
  evaluatePromotion,
  assertPromotion,
  applyPromotion,
  loadPromotionLog,
  recordPromotionDecision,
  findLatestEvaluationForIdentity,
};
