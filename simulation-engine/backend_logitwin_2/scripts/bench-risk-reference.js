const { assessReference } = require('../services/riskReferenceService');
const { runStrategy } = require('../services/riskAdapterService');

const CALLS = 20000;
const input = {
  gateId: 'GATE_01', tick: 10, tickMinutes: 5,
  sla: { waitMinutes: 30, maxQueueSize: 6, stayMinutes: 90 },
  measures: { longestWaitMinutes: 20, queueSize: 4, gateAvailable: true, projectedStayMinutes: 110, projectedStayElapsedMinutes: 50 },
  telemetry: { status: 'healthy', ageMinutes: 0 },
  history: { completedVisits: 30, queueSamples: 100, queueMean: 2, queueStdDev: 1 },
};

function percentile(sorted, share) {
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))];
}

function measureReference() {
  for (let i = 0; i < CALLS; i += 1) assessReference(input);
  const samples = [];
  for (let i = 0; i < CALLS; i += 1) {
    const start = process.hrtime.bigint();
    assessReference(input);
    samples.push(Number(process.hrtime.bigint() - start) / 1e6);
  }
  samples.sort((a, b) => a - b);
  return { p50: percentile(samples, 0.5), p95: percentile(samples, 0.95), p99: percentile(samples, 0.99), max: samples.at(-1) };
}

async function measureAdapter() {
  const referenceAdapter = {
    strategyId: 'deterministic-reference',
    strategyVersion: '1.1.0',
    assess: current => {
      const result = assessReference(current);
      return {
        contractVersion: '1.0.0', strategyId: result.strategyId, strategyVersion: result.strategyVersion, status: result.status,
        score: result.score, level: result.level, confidence: result.confidence.value, reasons: result.confidence.reasons,
      };
    },
  };
  const latencies = [];
  for (let i = 0; i < 2000; i += 1) latencies.push((await runStrategy(referenceAdapter, input)).latencyMs);
  return { maxMs: Math.max(...latencies), meanMs: latencies.reduce((sum, value) => sum + value, 0) / latencies.length };
}

(async () => {
  const reference = measureReference();
  console.log(`assessReference (ms): p50=${reference.p50.toFixed(4)} p95=${reference.p95.toFixed(4)} p99=${reference.p99.toFixed(4)} max=${reference.max.toFixed(3)}`);
  const adapter = await measureAdapter();
  console.log(`runStrategy (ms, arredondado): média=${adapter.meanMs.toFixed(3)} máx=${adapter.maxMs}`);
})();
