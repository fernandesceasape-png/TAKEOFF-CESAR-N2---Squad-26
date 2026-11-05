const { CONTRACT_VERSION } = require('../validation/primitives');
const { MEDIUM_RISK_RATIO, classifyRisk, toRiskLevel } = require('./riskService');
const { parameters } = require('./riskParametersService');

// P6: referência determinística. Função pura: a mesma entrada e os mesmos parâmetros
// produzem o mesmo resultado, sem relógio, acaso ou estado. O horário e a idade da
// telemetria chegam prontos na entrada, que é registrada para permitir o replay.
const REFERENCE_STRATEGY = Object.freeze({ id: 'deterministic-reference', version: '1.0.0' });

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
    confidence: { value: 0, band: 'low', reasons },
    alertAllowed: false,
    notice: NOTICES.unavailable,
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
    confidence,
    alertAllowed: status === 'available',
    notice: status === 'low_confidence' ? NOTICES.low_confidence
      : confidence.band === 'medium' ? NOTICES.medium_band : null,
  };
}

module.exports = { REFERENCE_STRATEGY, assessReference };
