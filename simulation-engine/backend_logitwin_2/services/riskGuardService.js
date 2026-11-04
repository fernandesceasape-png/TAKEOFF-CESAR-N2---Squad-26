const { parameters } = require('./riskParametersService');

// P6: detecção de cenário extremo (limites-alertas.md, seção 5). Funções puras.

function createQueueStats() {
  return { samples: 0, mean: 0, m2: 0 };
}

// Média e variância incrementais: memória constante, mesmo em rodadas longas.
function addQueueSample(stats, value) {
  stats.samples += 1;
  const delta = value - stats.mean;
  stats.mean += delta / stats.samples;
  stats.m2 += delta * (value - stats.mean);
  return stats;
}

function describeQueueStats(stats) {
  const stdDev = stats.samples > 1 ? Math.sqrt(stats.m2 / (stats.samples - 1)) : 0;
  return { queueSamples: stats.samples, queueMean: Number(stats.mean.toFixed(4)), queueStdDev: Number(stdDev.toFixed(4)) };
}

// Sem histórico suficiente não há base estatística: retorna null em vez de inventar um limite.
// O piso no SLA de fila evita tratar como "fora do modelo" uma fila que ainda cumpre o SLA,
// caso de gates pouco usados, em que média e desvio ficam perto de zero.
function queueThreshold(history, maxQueueSize, params = parameters) {
  if (!(history?.completedVisits >= params.minimumData.completedVisitsPerGate)) return null;
  if (!(history?.queueSamples >= params.minimumData.queueSamplesPerGate)) return null;
  return Math.max(history.queueMean + params.extreme.queueStdDevs * history.queueStdDev, maxQueueSize);
}

function detectExtreme({ gates, telemetry }, params = parameters) {
  const causes = [];
  for (const { gateId, measures, history, sla } of gates) {
    const threshold = queueThreshold(history, sla.maxQueueSize, params);
    if (threshold !== null && measures.queueSize > threshold) {
      causes.push({ code: 'QUEUE_OUTLIER', gateId, queueSize: measures.queueSize, threshold: Number(threshold.toFixed(2)) });
    }
  }
  const down = gates.filter(gate => gate.measures.gateAvailable === false).map(gate => gate.gateId);
  if (down.length >= params.extreme.unavailableGates) causes.push({ code: 'MULTIPLE_GATES_UNAVAILABLE', gateIds: down });
  if (telemetry?.status === 'lost') causes.push({ code: 'TELEMETRY_LOST', ageMinutes: telemetry.ageMinutes });
  return { active: causes.length > 0, causes };
}

module.exports = { createQueueStats, addQueueSample, describeQueueStats, queueThreshold, detectExtreme };
