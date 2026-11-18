const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { assessReference, REFERENCE_STRATEGY } = require('../services/riskReferenceService');
const { referenceAdapter, runStrategy, validateAdapter, validateAdapterOutput } = require('../services/riskAdapterService');

const input = () => ({
  gateId: 'GATE_01', tick: 3, tickMinutes: 5,
  sla: { waitMinutes: 30, maxQueueSize: 6, stayMinutes: 90 },
  measures: { longestWaitMinutes: 30, queueSize: 2, gateAvailable: true, projectedStayMinutes: 40 },
  telemetry: { status: 'healthy', ageMinutes: 0 },
  history: { completedVisits: 30 },
});

const output = (overrides = {}) => ({
  contractVersion: '1.0.0', strategyId: 'modelo-teste', strategyVersion: '2.1.0',
  status: 'available', score: 80, level: 'medium', confidence: 0.8, reasons: ['fila crescente'], ...overrides,
});

const adapterReturning = (assess, overrides = {}) => ({ strategyId: 'modelo-teste', strategyVersion: '2.1.0', assess, ...overrides });

test('saída válida identifica a estratégia e a versão, sem acionar o fallback', async () => {
  const run = await runStrategy(adapterReturning(async () => output()), input());
  assert.deepEqual(run.strategy, { id: 'modelo-teste', version: '2.1.0' });
  assert.deepEqual(run.requestedStrategy, run.strategy);
  assert.equal(run.fallback.used, false);
  assert.equal(run.result.score, 80);
  assert.ok(Number.isInteger(run.latencyMs));
});

test('só os campos do contrato atravessam o adaptador', async () => {
  const run = await runStrategy(adapterReturning(() => output({ promptEcho: 'segredo', apiKey: 'x' })), input());
  assert.deepEqual(Object.keys(run.result).sort(),
    ['confidence', 'contractVersion', 'level', 'reasons', 'score', 'status', 'strategyId', 'strategyVersion']);
});

test('timeout aborta a chamada e cai na referência determinística com confiança reduzida', async () => {
  let aborted = false;
  const slow = adapterReturning((_input, { signal }) => new Promise(() => {
    signal.addEventListener('abort', () => { aborted = true; });
  }));
  const run = await runStrategy(slow, input(), { timeoutMs: 10 });
  assert.equal(aborted, true);
  assert.equal(run.fallback.used, true);
  assert.equal(run.fallback.reason, 'timeout');
  assert.deepEqual(run.requestedStrategy, { id: 'modelo-teste', version: '2.1.0' });
  assert.equal(run.strategy.id, 'deterministic-reference');
  assert.equal(run.result.score, assessReference(input()).score);
  assert.equal(run.result.confidence, 0.9);
  assert.deepEqual(run.result.reasons, ['FALLBACK_STRATEGY']);
});

test('erro, síncrono ou assíncrono, cai no fallback sem propagar', async () => {
  for (const assess of [() => { throw new Error('falha'); }, async () => { throw new Error('falha'); }]) {
    const run = await runStrategy(adapterReturning(assess), input());
    assert.equal(run.fallback.reason, 'adapter_error');
    assert.equal(run.fallback.details, null);
    assert.equal(run.strategy.id, 'deterministic-reference');
  }
});

test('saída inválida é recusada e o motivo fica registrado', async () => {
  const invalid = [
    null, 'texto', [], output({ contractVersion: '9.9.9' }), output({ status: 'talvez' }),
    output({ score: -1 }), output({ score: 80.5 }), output({ score: '80' }), output({ level: 'critico' }),
    output({ confidence: 1.5 }), output({ confidence: NaN }), output({ reasons: 'texto' }),
    output({ reasons: Array(11).fill('x') }), output({ reasons: ['x'.repeat(201)] }),
    output({ score: 150, level: 'low' }), output({ score: 20, level: 'high' }), output({ score: 150, level: 'medium' }),
    output({ status: 'unavailable', score: 80, level: 'medium' }),
  ];
  for (const candidate of invalid) {
    const run = await runStrategy(adapterReturning(() => candidate), input());
    assert.equal(run.fallback.reason, 'invalid_output', JSON.stringify(candidate));
    assert.ok(run.fallback.details.length > 0);
    assert.equal(run.strategy.id, 'deterministic-reference');
  }
});

test('versão ou estratégia diferente da declarada é recusada', async () => {
  for (const overrides of [{ strategyVersion: '2.2.0' }, { strategyId: 'outro-modelo' }]) {
    const run = await runStrategy(adapterReturning(() => output(overrides)), input());
    assert.equal(run.fallback.reason, 'strategy_mismatch');
  }
});

test('adaptador recebe uma cópia: mutação não altera a entrada original', async () => {
  const original = input();
  await runStrategy(adapterReturning(received => { received.measures.queueSize = 999; return output(); }), original);
  assert.equal(original.measures.queueSize, 2);
});

test('adaptador sem o contrato é recusado antes de rodar', async () => {
  assert.ok(validateAdapter(null).length > 0);
  assert.equal(validateAdapter({ strategyId: 'a' }).length, 2);
  await assert.rejects(runStrategy({ strategyId: 'a' }, input()), /Adaptador inválido/);
});

test('a referência cumpre o próprio contrato em todas as faixas, inclusive arredondamento e indisponibilidade', async () => {
  const wait = longestWaitMinutes => ({ ...input(), measures: { ...input().measures, longestWaitMinutes, projectedStayMinutes: 0 } });
  for (const scenario of [wait(0), wait(20.85), wait(21), wait(30), wait(30.1), wait(90),
    { ...input(), telemetry: { status: 'paused' } }, { ...input(), measures: null }]) {
    assert.deepEqual(validateAdapterOutput(referenceAdapter.assess(scenario)), []);
    const run = await runStrategy(referenceAdapter, scenario);
    assert.equal(run.fallback.used, false);
    assert.equal(run.strategy.id, 'deterministic-reference');
  }
});

test('o adaptador da referência acompanha a versão atual e o benchmark mede o adaptador, não o fallback', () => {
  assert.equal(referenceAdapter.strategyVersion, REFERENCE_STRATEGY.version);
  const script = path.join(__dirname, '..', 'scripts', 'bench-risk-reference.js');
  const result = spawnSync(process.execPath, [script], { encoding: 'utf8', timeout: 30000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, new RegExp(`${REFERENCE_STRATEGY.id}@${REFERENCE_STRATEGY.version.replaceAll('.', '\.')}`));
  assert.doesNotMatch(result.stderr, /fallback/);
});
