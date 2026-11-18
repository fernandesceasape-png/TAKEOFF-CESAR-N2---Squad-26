const fs = require('fs');
const path = require('path');
const { writeJsonAtomic } = require('./storageService');
const { isObject, isText, isTimestamp } = require('../validation/primitives');
const { parameters } = require('./riskParametersService');

// P6: entradas, resultados e desfechos da avaliação de risco, para comparar estratégias.
// Como na P5, só grava em disco na subida real; os testes usam memória ou arquivo temporário.
const DEFAULT_PATH = path.join(__dirname, '../data/risk_decisions.json');
const MAX_RECORDS = 2000;
const KINDS = Object.freeze(['assessment', 'alert', 'alert_outcome', 'breach', 'visit_outcome', 'extreme', 'human_decision', 'shadow',
  'alert_feedback', 'contingency']);

const log = { filePath: null, persist: false, degraded: false, records: [], sequence: 0, droppedRecords: 0 };

const FALLBACK_REASONS = Object.freeze(['timeout', 'adapter_error', 'invalid_output', 'strategy_mismatch']);

// O resumo lê estes campos: um registro carregado do disco precisa trazê-los.
function hasReadableResult({ kind, result }) {
  if (kind === 'alert') return isObject(result) && isText(result.event) && isObject(result.alert);
  if (kind === 'alert_outcome') return isObject(result) && isText(result.outcome);
  if (kind === 'breach') return isObject(result) && isText(result.sla);
  if (kind === 'extreme') return isObject(result) && isText(result.event);
  if (kind === 'alert_feedback') return isObject(result) && isText(result.alertId) && isText(result.action);
  if (kind === 'contingency') return isObject(result) && isText(result.stage);
  if (kind === 'shadow') {
    return isObject(result) && isObject(result.requestedStrategy) && isObject(result.result) && isObject(result.fallback)
      && Number.isFinite(result.latencyMs) && (!result.fallback.used || FALLBACK_REASONS.includes(result.fallback.reason));
  }
  return true;
}

function isStoredRecord(record) {
  return isObject(record) && Number.isSafeInteger(record.sequence) && isText(record.recordId)
    && KINDS.includes(record.kind) && isText(record.sessionId) && isTimestamp(record.recordedAt)
    && hasReadableResult(record);
}

function initDecisionLog({ filePath = DEFAULT_PATH, persist = true } = {}) {
  Object.assign(log, { filePath, persist, degraded: false, records: [], sequence: 0, droppedRecords: 0 });
  if (!persist) return;
  try {
    if (!fs.existsSync(filePath)) return;
    const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(stored) || !stored.every(isStoredRecord)) throw new Error('formato inválido');
    log.records = stored.slice(-MAX_RECORDS);
    log.sequence = log.records.reduce((max, record) => Math.max(max, record.sequence), 0);
  } catch (error) {
    // Arquivo corrompido fica preservado para análise: segue só em memória, sem sobrescrevê-lo.
    console.error('[risk-log] registro ignorado:', error.message);
    log.persist = false;
    log.degraded = true;
  }
}

function appendRecord(kind, { sessionId, tick = null, gateId = null, strategy = null, input = null, result = null }) {
  if (!KINDS.includes(kind)) throw new Error(`Tipo de registro desconhecido: ${kind}`);
  log.sequence += 1;
  const record = {
    sequence: log.sequence,
    recordId: `RDL-${String(log.sequence).padStart(8, '0')}`,
    kind, sessionId, tick, gateId, strategy,
    parametersVersion: parameters.parametersVersion,
    recordedAt: new Date().toISOString(),
    input, result,
  };
  log.records.push(record);
  if (log.records.length > MAX_RECORDS) {
    log.records.shift();
    log.droppedRecords += 1;
  }
  if (log.persist) {
    try {
      writeJsonAtomic(log.filePath, log.records);
      log.degraded = false;
    } catch (error) {
      // Registrar a decisão não pode derrubar a simulação.
      console.error('[risk-log] falha ao gravar:', error.message);
      log.degraded = true;
    }
  }
  return structuredClone(record);
}

function queryRecords({ kind, gateId, sessionId, limit = 100 } = {}) {
  const matches = log.records.filter(record => (!kind || record.kind === kind)
    && (!gateId || record.gateId === gateId) && (!sessionId || record.sessionId === sessionId));
  return { total: matches.length, records: structuredClone(matches.slice(-limit)) };
}

function getLogStatus() {
  return {
    mode: log.degraded ? 'degraded' : log.persist ? 'persistent' : 'memory',
    degraded: log.degraded,
    records: log.records.length,
    maxRecords: MAX_RECORDS,
    droppedRecords: log.droppedRecords,
  };
}

function rate(part, total) {
  return total > 0 ? Number((part / total).toFixed(4)) : null;
}

function summarizeStrategies(records) {
  const byStrategy = new Map();
  const entry = strategy => {
    const key = `${strategy.id}@${strategy.version}`;
    if (!byStrategy.has(key)) {
      byStrategy.set(key, { strategyId: strategy.id, strategyVersion: strategy.version, assessments: 0,
        fallbacks: { timeout: 0, adapter_error: 0, invalid_output: 0, strategy_mismatch: 0 },
        compared: 0, agreements: 0, latencyTotalMs: 0, latencySamples: 0 });
    }
    return byStrategy.get(key);
  };
  for (const record of records) {
    if (record.kind === 'assessment' && record.strategy) entry(record.strategy).assessments += 1;
    if (record.kind !== 'shadow') continue;
    const item = entry(record.result.requestedStrategy);
    item.assessments += 1;
    item.latencyTotalMs += record.result.latencyMs;
    item.latencySamples += 1;
    if (record.result.fallback.used) {
      item.fallbacks[record.result.fallback.reason] += 1;
    } else {
      item.compared += 1;
      if (record.result.result.level === record.result.referenceLevel) item.agreements += 1;
    }
  }
  return [...byStrategy.values()].map(({ latencyTotalMs, latencySamples, ...item }) => ({
    ...item,
    agreementRate: rate(item.agreements, item.compared),
    averageLatencyMs: latencySamples > 0 ? Math.round(latencyTotalMs / latencySamples) : null,
  }));
}

function summarizeOutcomes(records) {
  const { targets } = parameters.evaluation;
  const opened = records.filter(r => r.kind === 'alert' && r.result.event === 'opened' && r.result.alert.trigger === 'persistence');
  const outcomes = records.filter(r => r.kind === 'alert_outcome');
  const falsePositives = outcomes.filter(r => r.result.outcome === 'false_positive').length;
  const stayBreaches = records.filter(r => r.kind === 'breach' && r.result.sla === 'SLA-2');
  const falseNegatives = stayBreaches.filter(r => r.result.falseNegative).length;
  // P7: a antecedência é a do alerta de previsão do SLA-2 (sla2_forecast), como em limites-alertas.md.
  // Registros anteriores à P7 não trazem o campo e ficam de fora.
  const leads = stayBreaches.map(r => r.result.forecastLeadMinutes).filter(Number.isFinite);
  const falsePositiveRate = rate(falsePositives, outcomes.length);
  const falseNegativeRate = rate(falseNegatives, stayBreaches.length);
  const averageLeadMinutes = leads.length > 0 ? Number((leads.reduce((sum, lead) => sum + lead, 0) / leads.length).toFixed(1)) : null;
  return {
    predictiveAlerts: opened.length,
    alertsSettled: outcomes.length,
    alertsPending: Math.max(0, opened.length - outcomes.length),
    falsePositives, falsePositiveRate,
    sla2Breaches: stayBreaches.length,
    falseNegatives, falseNegativeRate,
    averageLeadMinutes,
    breachesWithForecast: leads.length,
    // Sobre todos os estouros do SLA-2: um estouro sem aviso conta como fora da janela.
    leadInWindowRate: rate(stayBreaches.filter(r => r.result.forecastLeadWindow === 'in_window').length, stayBreaches.length),
    humanResponse: summarizeHumanResponse(records, outcomes),
    contingencies: records.filter(r => r.kind === 'contingency').length,
    visitsCompleted: records.filter(r => r.kind === 'visit_outcome').length,
    extremeEpisodes: records.filter(r => r.kind === 'extreme' && r.result.event === 'opened').length,
    humanDecisions: records.filter(r => r.kind === 'human_decision').length,
    targets,
    withinTargets: {
      falsePositiveRate: falsePositiveRate === null ? null : falsePositiveRate <= targets.maxFalsePositiveRate,
      falseNegativeRate: falseNegativeRate === null ? null : falseNegativeRate <= targets.maxFalseNegativeRate,
      averageLeadMinutes: averageLeadMinutes === null ? null
        : averageLeadMinutes >= targets.minLeadMinutes && averageLeadMinutes <= targets.maxLeadMinutes,
    },
  };
}

// Cruza a resposta humana com o desfecho do alerta: um descarte seguido de estouro, por exemplo,
// mostra onde a coordenação discordou do alerta e o SLA estourou mesmo assim.
function summarizeHumanResponse(records, outcomes) {
  const lastAction = new Map();
  for (const record of records) if (record.kind === 'alert_feedback') lastAction.set(record.result.alertId, record.result.action);
  const settled = new Map(outcomes.map(record => [record.result.alertId, record.result.outcome]));
  const byResponse = {};
  for (const response of ['none', 'acknowledged', 'dismissed', 'action_taken']) {
    byResponse[response] = { confirmed: 0, false_positive: 0, pending: 0 };
  }
  const alertIds = new Set([...settled.keys(), ...lastAction.keys()]);
  for (const alertId of alertIds) {
    const response = lastAction.get(alertId) ?? 'none';
    byResponse[response][settled.get(alertId) ?? 'pending'] += 1;
  }
  return {
    responses: lastAction.size,
    byResponse,
    dismissedButConfirmed: byResponse.dismissed.confirmed,
  };
}

function getComparison({ sessionId } = {}) {
  const records = log.records.filter(record => !sessionId || record.sessionId === sessionId);
  return { sessionId: sessionId ?? null, strategies: summarizeStrategies(records), outcomes: summarizeOutcomes(records), log: getLogStatus() };
}

module.exports = { KINDS, MAX_RECORDS, initDecisionLog, appendRecord, queryRecords, getLogStatus, getComparison };
