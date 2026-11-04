const { CONTRACT_VERSION, isObject, isText } = require('../validation/primitives');
const { REFERENCE_STRATEGY, assessReference } = require('./riskReferenceService');
const { parameters } = require('./riskParametersService');

// P6: contrato do adaptador de estratégia. Uma estratégia externa (modelo de IA, por exemplo)
// implementa { strategyId, strategyVersion, assess(input, { signal }) }. A saída só é aceita
// depois de validada; qualquer falha cai na referência determinística, com o motivo registrado.
const OUTPUT_STATUSES = Object.freeze(['available', 'low_confidence', 'unavailable']);
const LEVELS = Object.freeze(['low', 'medium', 'high']);
const MAX_REASONS = 10;
const MAX_REASON_LENGTH = 200;
const FALLBACK_REASONS = Object.freeze({
  TIMEOUT: 'timeout',
  ADAPTER_ERROR: 'adapter_error',
  INVALID_OUTPUT: 'invalid_output',
  STRATEGY_MISMATCH: 'strategy_mismatch',
});

function validateAdapter(adapter) {
  const errors = [];
  if (!isObject(adapter)) return ['o adaptador deve ser um objeto'];
  if (!isText(adapter.strategyId)) errors.push('strategyId é obrigatório');
  if (!isText(adapter.strategyVersion)) errors.push('strategyVersion é obrigatório');
  if (typeof adapter.assess !== 'function') errors.push('assess deve ser uma função');
  return errors;
}

// As faixas são inclusivas nas bordas porque o score é arredondado: razão 1,004 é "high" com score 100.
function isLevelCoherent(score, level) {
  if (level === 'high') return score >= 100;
  if (level === 'medium') return score >= 70 && score <= 100;
  return score <= 70;
}

function validateAdapterOutput(output) {
  if (!isObject(output)) return ['a saída deve ser um objeto'];
  const errors = [];
  if (output.contractVersion !== CONTRACT_VERSION) errors.push(`contractVersion deve ser ${CONTRACT_VERSION}`);
  if (!isText(output.strategyId)) errors.push('strategyId é obrigatório');
  if (!isText(output.strategyVersion)) errors.push('strategyVersion é obrigatório');
  if (!OUTPUT_STATUSES.includes(output.status)) errors.push(`status deve ser um de: ${OUTPUT_STATUSES.join(', ')}`);
  if (typeof output.confidence !== 'number' || !(output.confidence >= 0 && output.confidence <= 1)) errors.push('confidence deve estar entre 0 e 1');
  if (!Array.isArray(output.reasons) || output.reasons.length > MAX_REASONS ||
      !output.reasons.every(reason => isText(reason) && reason.length <= MAX_REASON_LENGTH)) {
    errors.push(`reasons deve ter até ${MAX_REASONS} textos de até ${MAX_REASON_LENGTH} caracteres`);
  }
  if (output.status === 'unavailable') {
    if (output.score !== null || output.level !== null) errors.push('previsão indisponível não pode trazer score nem level');
  } else {
    const validScore = Number.isSafeInteger(output.score) && output.score >= 0;
    if (!validScore) errors.push('score deve ser um inteiro não negativo');
    if (!LEVELS.includes(output.level)) errors.push(`level deve ser um de: ${LEVELS.join(', ')}`);
    else if (validScore && !isLevelCoherent(output.score, output.level)) errors.push('level incoerente com score');
  }
  return errors;
}

function referenceToOutput(result) {
  return {
    contractVersion: CONTRACT_VERSION,
    strategyId: result.strategyId,
    strategyVersion: result.strategyVersion,
    status: result.status,
    score: result.score,
    level: result.level,
    confidence: result.confidence.value,
    reasons: result.confidence.reasons,
  };
}

const referenceAdapter = Object.freeze({
  strategyId: REFERENCE_STRATEGY.id,
  strategyVersion: REFERENCE_STRATEGY.version,
  assess: input => referenceToOutput(assessReference(input)),
});

class AdapterRunError extends Error {
  constructor(reason, details) {
    super(reason);
    this.reason = reason;
    this.details = details;
  }
}

async function callWithTimeout(adapter, input, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AdapterRunError(FALLBACK_REASONS.TIMEOUT));
    }, timeoutMs);
  });
  try {
    // Promise.resolve().then também captura exceção síncrona. A cópia protege a entrada registrada.
    const call = Promise.resolve().then(() => adapter.assess(structuredClone(input), { signal: controller.signal }));
    return await Promise.race([call, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Só os campos do contrato atravessam: texto extra de um modelo não chega ao registro.
function pickOutput(output) {
  const { contractVersion, strategyId, strategyVersion, status, score, level, confidence, reasons } = output;
  return { contractVersion, strategyId, strategyVersion, status, score, level, confidence, reasons: [...reasons] };
}

async function runStrategy(adapter, input, { timeoutMs = parameters.adapter.timeoutMs, params = parameters } = {}) {
  const adapterErrors = validateAdapter(adapter);
  if (adapterErrors.length > 0) throw new Error(`Adaptador inválido: ${adapterErrors.join('; ')}`);
  const requested = { id: adapter.strategyId, version: adapter.strategyVersion };
  const startedAt = performance.now();
  try {
    const output = await callWithTimeout(adapter, input, timeoutMs);
    const errors = validateAdapterOutput(output);
    if (errors.length > 0) throw new AdapterRunError(FALLBACK_REASONS.INVALID_OUTPUT, errors);
    if (output.strategyId !== requested.id || output.strategyVersion !== requested.version) {
      throw new AdapterRunError(FALLBACK_REASONS.STRATEGY_MISMATCH, [`recebido ${output.strategyId}@${output.strategyVersion}`]);
    }
    return {
      requestedStrategy: requested,
      strategy: requested,
      fallback: { used: false, reason: null, details: null },
      latencyMs: Math.round(performance.now() - startedAt),
      result: pickOutput(output),
    };
  } catch (error) {
    const reason = error instanceof AdapterRunError ? error.reason : FALLBACK_REASONS.ADAPTER_ERROR;
    const fallback = assessReference({ ...input, usedFallback: true }, params);
    return {
      requestedStrategy: requested,
      strategy: { ...REFERENCE_STRATEGY },
      fallback: { used: true, reason, details: error instanceof AdapterRunError ? error.details ?? null : null },
      latencyMs: Math.round(performance.now() - startedAt),
      result: referenceToOutput(fallback),
    };
  }
}

module.exports = { FALLBACK_REASONS, referenceAdapter, runStrategy, validateAdapter, validateAdapterOutput };
