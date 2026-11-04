const DEFAULT_SLA = Object.freeze({
  waitMinutes: 30,
  maxQueueSize: 6,
});

const MEDIUM_RISK_RATIO = 0.7;
const HIGH_RISK_RATIO = 1;

// riskScore = % do SLA consumido (o pior entre espera e fila); acima de 100 o SLA estourou
function classifyRisk({ longestWaitMinutes, queueSize, gateAvailable }, sla = DEFAULT_SLA) {
  if (!Number.isFinite(longestWaitMinutes) || longestWaitMinutes < 0 ||
      !Number.isSafeInteger(queueSize) || queueSize < 0 || typeof gateAvailable !== 'boolean' ||
      !Number.isFinite(sla?.waitMinutes) || sla.waitMinutes <= 0 ||
      !Number.isSafeInteger(sla?.maxQueueSize) || sla.maxQueueSize <= 0) {
    throw new Error('Risco indisponível: medidas ou limites de SLA inválidos.');
  }
  const waitRatio = longestWaitMinutes / sla.waitMinutes;
  const queueRatio = queueSize / sla.maxQueueSize;

  let ratio = Math.max(waitRatio, queueRatio);
  if (!gateAvailable) {
    ratio = Math.max(ratio, MEDIUM_RISK_RATIO);
  }

  const score = Math.round(ratio * 100);
  if (!Number.isSafeInteger(score)) throw new Error('Risco calculado fora da faixa numérica segura.');
  return { score, level: toRiskLevel(ratio) };
}

function toRiskLevel(ratio) {
  if (ratio > HIGH_RISK_RATIO) return "high";
  if (ratio >= MEDIUM_RISK_RATIO) return "medium";
  return "low";
}

module.exports = { DEFAULT_SLA, MEDIUM_RISK_RATIO, classifyRisk, toRiskLevel };
