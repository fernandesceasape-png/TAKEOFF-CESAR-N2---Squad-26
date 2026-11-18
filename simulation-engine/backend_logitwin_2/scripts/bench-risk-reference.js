const { assessReference } = require('../services/riskReferenceService');
const { referenceAdapter, runStrategy } = require('../services/riskAdapterService');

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
  // Adaptador oficial da referência: acompanha a versão atual (REFERENCE_STRATEGY) sem copiar valores aqui.
  const latencies = [];
  for (let i = 0; i < 2000; i += 1) {
    const run = await runStrategy(referenceAdapter, input);
    // Se cair no fallback, a latência medida seria a do caminho de erro, e não a do adaptador.
    if (run.fallback.used) {
      throw new Error(`Benchmark inválido: o adaptador caiu no fallback (${run.fallback.reason}) ${JSON.stringify(run.fallback.details)}`);
    }
    latencies.push(run.latencyMs);
  }
  return { maxMs: Math.max(...latencies), meanMs: latencies.reduce((sum, value) => sum + value, 0) / latencies.length };
}

(async () => {
  console.log(`estratégia: ${referenceAdapter.strategyId}@${referenceAdapter.strategyVersion}`);
  const reference = measureReference();
  console.log(`assessReference (ms): p50=${reference.p50.toFixed(4)} p95=${reference.p95.toFixed(4)} p99=${reference.p99.toFixed(4)} max=${reference.max.toFixed(3)}`);
  const adapter = await measureAdapter();
  console.log(`runStrategy (ms, arredondado): média=${adapter.meanMs.toFixed(3)} máx=${adapter.maxMs}`);
})().catch(error => {
  console.error(error.message);
  process.exit(1);
});
