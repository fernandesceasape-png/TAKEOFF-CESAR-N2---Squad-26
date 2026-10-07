const DEFAULT_SLA = Object.freeze({
  waitMinutes: 30,
  maxQueueSize: 6,
});

const MEDIUM_RISK_RATIO = 0.7;
const HIGH_RISK_RATIO = 1;

// riskScore = % do SLA consumido (o pior entre espera e fila); acima de 100 o SLA estourou
function classifyRisk({ longestWaitMinutes, queueSize, gateAvailable }, sla = DEFAULT_SLA) {
  const waitRatio = longestWaitMinutes / sla.waitMinutes;
  const queueRatio = queueSize / sla.maxQueueSize;

  let ratio = Math.max(waitRatio, queueRatio);
  if (!gateAvailable) {
    ratio = Math.max(ratio, MEDIUM_RISK_RATIO);
  }

  return { score: Math.round(ratio * 100), level: toRiskLevel(ratio) };
}

function toRiskLevel(ratio) {
  if (ratio > HIGH_RISK_RATIO) return "high";
  if (ratio >= MEDIUM_RISK_RATIO) return "medium";
  return "low";
}

module.exports = { DEFAULT_SLA, classifyRisk };
