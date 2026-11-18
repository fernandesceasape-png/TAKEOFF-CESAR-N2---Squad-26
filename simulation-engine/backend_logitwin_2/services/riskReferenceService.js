const crypto = require('crypto');
const { CONTRACT_VERSION, isTimestamp } = require('../validation/primitives');
const { MEDIUM_RISK_RATIO, classifyRisk, toRiskLevel } = require('./riskService');
const { parameters } = require('./riskParametersService');

// P6: referência determinística. Função pura: a mesma entrada e os mesmos parâmetros
// produzem o mesmo resultado, sem relógio, acaso ou estado. O horário e a idade da
// telemetria chegam prontos na entrada, que é registrada para permitir o replay.
// 1.1.0 (P7): acrescenta `prediction` e `inputRef`. Os campos antigos não mudam.
// 1.2.0 (P7): a previsão usa a fila inteira (`measures.stayForecast`), não só a próxima carga,
// e passa por uma validação de saída; previsão incoerente vira indisponível, sem derrubar a avaliação.
const REFERENCE_STRATEGY = Object.freeze({ id: 'deterministic-reference', version: '1.2.0' });

const LEAD_WINDOWS = Object.freeze({ IN_WINDOW: 'in_window', TOO_EARLY: 'too_early', TOO_LATE: 'too_late' });
const INPUT_REF_ALGORITHM = 'sha256-canonical-json';

const TELEMETRY_BLOCKERS = Object.freeze({
  paused: 'SOURCE_PAUSED',
  error: 'SOURCE_ERROR',
  lost: 'TELEMETRY_LOST',
});

const NOTICES = Object.freeze({
  unavailable: 'Previsão indisponível',
  low_confidence: 'Baixa confiabilidade',
  medium_band: 'Confiança média',
});

// JSON com chaves ordenadas: a mesma entrada gera o mesmo texto, também após serializar.
function canonicalJson(value) {
  if (value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value).sort().filter(key => value[key] !== undefined)
      .map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

// Liga o resultado à entrada que o gerou: quem tem o registro da entrada confere o hash.
function referenceInput(input) {
  return { algorithm: INPUT_REF_ALGORITHM, hash: crypto.createHash('sha256').update(canonicalJson(input)).digest('hex') };
}

const NO_PREDICTION = Object.freeze({
  slaId: 'SLA-2', breachPredicted: null, minutesToBreach: null, predictedBreachTick: null, predictedBreachAt: null,
  leadWindow: null, visitsAtRisk: null, basis: null, unavailableReason: null,
});

const PREDICTION_FAILURES = Object.freeze({
  NO_STAY_DATA: 'NO_STAY_DATA',
  NO_ELAPSED_TIME: 'NO_ELAPSED_TIME',
  INVALID_FORECAST: 'INVALID_FORECAST',
  PREDICTION_ERROR: 'PREDICTION_ERROR',
  ASSESSMENT_UNAVAILABLE: 'ASSESSMENT_UNAVAILABLE',
});

const unavailablePrediction = reason => ({ ...NO_PREDICTION, unavailableReason: reason });

function isForecastEntry(entry) {
  return entry !== null && typeof entry === 'object'
    && Number.isFinite(entry.elapsedMinutes) && entry.elapsedMinutes >= 0
    && Number.isFinite(entry.projectedStayMinutes) && entry.projectedStayMinutes >= entry.elapsedMinutes;
}

// Visitas cuja permanência prevista passa do prazo. Com `stayForecast` (fila inteira, 1.2.0) vale a
// visita que estoura primeiro: a de maior tempo decorrido. Sem ele, a projeção da P6 (carga em
// operação e próxima da fila). Uma entrada incoerente invalida a previsão inteira: melhor não
// prever do que prever errado.
function breachCandidates(measures, stayMinutes) {
  if (Object.hasOwn(measures, 'stayForecast')) {
    const forecast = measures.stayForecast;
    if (forecast === null) return { failure: PREDICTION_FAILURES.NO_STAY_DATA };
    if (!Array.isArray(forecast) || !forecast.every(isForecastEntry)) return { failure: PREDICTION_FAILURES.INVALID_FORECAST };
    const atRisk = forecast.filter(entry => entry.projectedStayMinutes > stayMinutes);
    const elapsed = atRisk.length > 0 ? Math.max(...atRisk.map(entry => entry.elapsedMinutes)) : null;
    return { basis: 'queue_forecast', visitsAtRisk: atRisk.length, elapsed };
  }
  if (!(measures.projectedStayMinutes > stayMinutes)) return { basis: 'next_in_queue', visitsAtRisk: 0, elapsed: null };
  const elapsed = measures.projectedStayElapsedMinutes;
  if (!(Number.isFinite(elapsed) && elapsed >= 0)) return { basis: 'next_in_queue', visitsAtRisk: 1, elapsed: null, failure: PREDICTION_FAILURES.NO_ELAPSED_TIME };
  return { basis: 'next_in_queue', visitsAtRisk: 1, elapsed };
}

function classifyLead(minutesToBreach, params) {
  const { minLeadMinutes, maxLeadMinutes } = params.evaluation.targets;
  if (minutesToBreach > maxLeadMinutes) return LEAD_WINDOWS.TOO_EARLY;
  if (minutesToBreach < minLeadMinutes) return LEAD_WINDOWS.TOO_LATE;
  return LEAD_WINDOWS.IN_WINDOW;
}

// Estouro previsto do SLA-2 (permanência): prazo menos o tempo já decorrido da visita que
// estoura primeiro. O horário vem em ticks e em minutos de operação; só vira data quando a
// entrada traz o relógio da operação (`operationClock`), porque a função não lê o relógio.
function predictBreach(input, factors, params) {
  const { measures, sla, tick, tickMinutes } = input;
  const candidates = breachCandidates(measures, sla.stayMinutes);
  if (candidates.failure === PREDICTION_FAILURES.NO_STAY_DATA || candidates.failure === PREDICTION_FAILURES.INVALID_FORECAST) {
    return unavailablePrediction(candidates.failure);
  }
  if (!factors?.stay && candidates.basis === 'next_in_queue') return unavailablePrediction(PREDICTION_FAILURES.NO_STAY_DATA);
  const { basis, visitsAtRisk, elapsed } = candidates;
  if (visitsAtRisk === 0) return { ...NO_PREDICTION, breachPredicted: false, visitsAtRisk, basis };

  const hasClock = elapsed !== null && Number.isSafeInteger(tick) && Number.isFinite(tickMinutes) && tickMinutes > 0;
  if (!hasClock) {
    return { ...NO_PREDICTION, breachPredicted: true, visitsAtRisk, basis, unavailableReason: PREDICTION_FAILURES.NO_ELAPSED_TIME };
  }

  const minutesToBreach = Math.max(0, sla.stayMinutes - elapsed);
  return {
    slaId: 'SLA-2',
    breachPredicted: true,
    minutesToBreach,
    predictedBreachTick: tick + Math.ceil(minutesToBreach / tickMinutes),
    predictedBreachAt: isTimestamp(input.operationClock)
      ? new Date(Date.parse(input.operationClock) + minutesToBreach * 60000).toISOString() : null,
    leadWindow: classifyLead(minutesToBreach, params),
    visitsAtRisk,
    basis,
    unavailableReason: null,
  };
}

// Validação de saída: a previsão que vai para o alerta precisa ser coerente com o tick e o prazo.
function isCoherentPrediction(prediction, input) {
  if (prediction.breachPredicted !== true || prediction.minutesToBreach === null) return true;
  return Number.isFinite(prediction.minutesToBreach) && prediction.minutesToBreach >= 0
    && prediction.minutesToBreach <= input.sla.stayMinutes
    && Number.isSafeInteger(prediction.predictedBreachTick) && prediction.predictedBreachTick >= input.tick
    && Object.values(LEAD_WINDOWS).includes(prediction.leadWindow);
}

// Contingência: erro ou saída incoerente na previsão não derruba a avaliação de risco.
// A previsão fica indisponível com o motivo, e o alerta de antecedência não abre com ela.
function safePrediction(input, factors, params) {
  try {
    const prediction = predictBreach(input, factors, params);
    return isCoherentPrediction(prediction, input) ? prediction : unavailablePrediction(PREDICTION_FAILURES.INVALID_FORECAST);
  } catch {
    return unavailablePrediction(PREDICTION_FAILURES.PREDICTION_ERROR);
  }
}

function toFactor(ratio) {
  return { ratio, level: toRiskLevel(ratio) };
}

function buildFactors(measures, sla) {
  const stay = measures.projectedStayMinutes;
  const hasStay = Number.isFinite(stay) && stay >= 0 && Number.isFinite(sla.stayMinutes) && sla.stayMinutes > 0;
  return {
    wait: toFactor(measures.longestWaitMinutes / sla.waitMinutes),
    queue: toFactor(measures.queueSize / sla.maxQueueSize),
    stay: hasStay ? toFactor(stay / sla.stayMinutes) : null,
    gate_unavailable: measures.gateAvailable ? null : toFactor(MEDIUM_RISK_RATIO),
  };
}

function worstFactor(factors) {
  return Object.entries(factors)
    .filter(([, factor]) => factor !== null)
    .reduce((worst, [cause, factor]) => (factor.ratio > worst.ratio ? { cause, ratio: factor.ratio } : worst),
      { cause: null, ratio: -1 });
}

function assessConfidence({ history, telemetry, usedFallback }, factors, params) {
  const { penalties, highThreshold, minimumThreshold } = params.confidence;
  const reasons = [];
  let value = 1;
  const reduce = (penalty, code) => { value -= penalty; reasons.push(code); };
  if (!(history?.completedVisits >= params.minimumData.completedVisitsPerGate)) reduce(penalties.insufficientHistory, 'INSUFFICIENT_HISTORY');
  if (telemetry.status === 'stale') reduce(penalties.staleTelemetry, 'STALE_TELEMETRY');
  if (factors.stay === null) reduce(penalties.missingData, 'MISSING_STAY_DATA');
  if (usedFallback) reduce(penalties.fallbackStrategy, 'FALLBACK_STRATEGY');
  value = Math.max(0, Number(value.toFixed(2)));
  const band = value >= highThreshold ? 'high' : value >= minimumThreshold ? 'medium' : 'low';
  return { value, band, reasons };
}

function unavailableResult(input, params, factors, reasons) {
  return {
    contractVersion: CONTRACT_VERSION,
    strategyId: REFERENCE_STRATEGY.id,
    strategyVersion: REFERENCE_STRATEGY.version,
    parametersVersion: params.parametersVersion,
    gateId: input?.gateId ?? null,
    tick: input?.tick ?? null,
    status: 'unavailable',
    score: null,
    level: null,
    primaryCause: null,
    factors,
    prediction: unavailablePrediction(PREDICTION_FAILURES.ASSESSMENT_UNAVAILABLE),
    confidence: { value: 0, band: 'low', reasons },
    alertAllowed: false,
    notice: NOTICES.unavailable,
    inputRef: referenceInput(input),
  };
}

function assessReference(input, params = parameters) {
  let factors;
  try {
    // Mantém a regra do S02 como validação e base: espera, fila e disponibilidade.
    classifyRisk(input.measures, input.sla);
    factors = buildFactors(input.measures, input.sla);
  } catch {
    return unavailableResult(input, params, null, ['INVALID_MEASURES']);
  }

  const telemetryStatus = input.telemetry?.status;
  if (Object.hasOwn(TELEMETRY_BLOCKERS, telemetryStatus ?? '')) {
    return unavailableResult(input, params, factors, [TELEMETRY_BLOCKERS[telemetryStatus]]);
  }
  if (telemetryStatus !== 'healthy' && telemetryStatus !== 'stale') {
    return unavailableResult(input, params, factors, ['TELEMETRY_UNKNOWN']);
  }

  const { cause, ratio } = worstFactor(factors);
  const confidence = assessConfidence(input, factors, params);
  const status = confidence.band === 'low' ? 'low_confidence' : 'available';
  const score = Math.round(ratio * 100);
  return {
    contractVersion: CONTRACT_VERSION,
    strategyId: REFERENCE_STRATEGY.id,
    strategyVersion: REFERENCE_STRATEGY.version,
    parametersVersion: params.parametersVersion,
    gateId: input.gateId,
    tick: input.tick,
    status,
    score,
    level: toRiskLevel(ratio),
    primaryCause: toRiskLevel(ratio) === 'low' ? null : cause,
    factors,
    prediction: safePrediction(input, factors, params),
    confidence,
    alertAllowed: status === 'available',
    notice: status === 'low_confidence' ? NOTICES.low_confidence
      : confidence.band === 'medium' ? NOTICES.medium_band : null,
    inputRef: referenceInput(input),
  };
}

module.exports = { REFERENCE_STRATEGY, LEAD_WINDOWS, PREDICTION_FAILURES, assessReference, canonicalJson, classifyLead };
