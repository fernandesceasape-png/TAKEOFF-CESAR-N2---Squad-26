const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const simulation = require('../services/simulationService');
const monitor = require('../services/riskMonitorService');
const decisionLog = require('../services/riskDecisionLogService');
const { assessReference, REFERENCE_STRATEGY } = require('../services/riskReferenceService');
const { alertCausesForBreach, settlementDeadlineTick } = require('../services/riskAlertService');
const { parameters } = require('../services/riskParametersService');

function freshRun(t, config = {}) {
  decisionLog.initDecisionLog({ persist: false });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => { simulation.stopSimulation(); monitor.setShadowAdapter(null); });
  simulation.updateConfig({ running: false, arrivalProbability: 0, tickMinutes: 5, frequencyMs: 250, seed: 42, ...config });
  simulation.resetSimulation();
}

function ticks(t, count) {
  simulation.updateConfig({ running: true });
  for (let i = 0; i < count; i += 1) t.mock.timers.tick(250);
  simulation.updateConfig({ running: false });
}

const gateState = (state, gateId) => state.gates.find(gate => gate.gateId === gateId);
const records = (kind, filter = {}) => decisionLog.queryRecords({ kind, limit: 2000, ...filter }).records;

test('monitor abre alerta por persistência e registra a entrada que reproduz o resultado', t => {
  freshRun(t);
  // Sem processar a fila, a espera cresce até virar risco sustentado.
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_03', durationTicks: 50 });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_03', size: 2 });
  ticks(t, 8);

  const assessments = records('assessment', { gateId: 'GATE_03' });
  assert.ok(assessments.length > 0);
  for (const record of assessments) {
    assert.deepEqual(record.strategy, { ...REFERENCE_STRATEGY });
    assert.equal(record.parametersVersion, parameters.parametersVersion);
    assert.deepEqual(assessReference(record.input), record.result, 'replay do registro');
  }
  const opened = records('alert', { gateId: 'GATE_03' }).filter(r => r.result.event === 'opened');
  assert.deepEqual(opened.map(r => r.result.alert.cause).sort(), ['gate_unavailable', 'wait']);
  const wait = opened.find(r => r.result.alert.cause === 'wait').result.alert;
  assert.equal(wait.trigger, 'persistence');
  assert.ok(wait.openedAtTick >= 2);

  const state = monitor.getRiskState();
  assert.equal(state.alerts.open.filter(a => a.gateId === 'GATE_03' && a.cause === 'wait').length, 1);
});

test('a mesma seed reproduz avaliações e alertas em duas rodadas', t => {
  const runOnce = () => {
    simulation.updateConfig({ running: false, arrivalProbability: 0.6, tickMinutes: 5, frequencyMs: 250, seed: 7 });
    simulation.resetSimulation();
    const { sessionId } = monitor.getRiskState();
    ticks(t, 120);
    const pick = r => ({ tick: r.tick, gateId: r.gateId, score: r.result.score, level: r.result.level,
      status: r.result.status, factors: r.result.factors, confidence: r.result.confidence });
    return {
      assessments: records('assessment', { sessionId }).map(pick),
      alerts: records('alert', { sessionId }).map(r => ({ tick: r.tick, event: r.result.event, cause: r.result.alert.cause, gateId: r.gateId })),
      visits: records('visit_outcome', { sessionId }).map(r => r.result),
    };
  };
  freshRun(t);
  const first = runOnce();
  const second = runOnce();
  assert.ok(first.assessments.length > 0);
  assert.ok(first.visits.length > 0);
  assert.deepEqual(second, first);
});

test('sem fonte ativa a previsão fica indisponível, mas o fato crítico ainda alerta', t => {
  freshRun(t);
  const state = monitor.getRiskState();
  assert.equal(state.telemetry.status, 'paused');
  assert.equal(state.gates.length, 5);
  assert.ok(state.gates.every(gate => gate.status === 'unavailable' && gate.score === null && gate.notice === 'Previsão indisponível'));

  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_01', durationTicks: 5 });
  const open = monitor.getRiskState().alerts.open;
  assert.equal(open.length, 1);
  assert.equal(open[0].cause, 'gate_unavailable');
  assert.equal(open[0].trigger, 'critical_event');
});

test('histórico curto mantém a confiança abaixo da faixa alta, sem bloquear a avaliação', t => {
  freshRun(t);
  ticks(t, 1);
  simulation.updateConfig({ running: true });
  const state = monitor.getRiskState();
  simulation.updateConfig({ running: false });
  assert.equal(state.telemetry.status, 'healthy');
  assert.equal(state.gates.length, 5);
  assert.equal(state.recommendations.suspended, false);
  for (const gate of state.gates) {
    assert.equal(gate.status, 'available');
    assert.equal(gate.confidence.band, 'medium');
    assert.equal(gate.notice, 'Confiança média');
  }
});

test('telemetria parada: fica antiga, depois perdida, e suspende as sugestões até voltar', t => {
  freshRun(t);
  simulation.updateConfig({ running: true });
  const start = Date.parse(monitor.getRiskState().generatedAt);
  const staleAt = start + 60 * 1000;
  const lostAt = start + (parameters.extreme.telemetryLossMinutes + 1) * 60 * 1000;

  const stale = monitor.getRiskState(staleAt);
  assert.equal(stale.telemetry.status, 'stale');
  assert.equal(stale.recommendations.suspended, false);
  assert.equal(stale.gates.length, 5);
  assert.ok(stale.gates.every(gate => gate.confidence.reasons.includes('STALE_TELEMETRY') && gate.alertAllowed === false));

  const lost = monitor.getRiskState(lostAt);
  assert.equal(lost.telemetry.status, 'lost');
  assert.equal(lost.recommendations.suspended, true);
  assert.equal(lost.extreme.causes[0].code, 'TELEMETRY_LOST');
  assert.equal(lost.gates.length, 5);
  assert.ok(lost.gates.every(gate => gate.status === 'unavailable' && gate.alertAllowed === false));
  assert.equal(monitor.getRecommendationSuspension(lostAt).active, true);

  // O limite é configurável: permite testar sem esperar 15 min.
  const short = { ...parameters, extreme: { ...parameters.extreme, telemetryLossMinutes: 0.5 } };
  assert.equal(monitor.getRiskState(start + 60 * 1000, short).telemetry.status, 'lost');

  // O episódio nasce da verificação em tempo real, porque o tick parado não o abriria.
  assert.equal(monitor.getRiskState(lostAt).extreme.episode, null);
  monitor.syncRealtime(lostAt);
  assert.equal(monitor.getRiskState(lostAt).extreme.episode.causes[0].code, 'TELEMETRY_LOST');
  monitor.syncRealtime(start);
  assert.equal(monitor.getRiskState(start).extreme.episode, null);

  // A pausa pedida pelo operador não é perda de telemetria.
  simulation.updateConfig({ running: false });
  const paused = monitor.getRiskState(lostAt);
  assert.equal(paused.telemetry.status, 'paused');
  assert.equal(paused.recommendations.suspended, false);
});

test('cenário extremo suspende sugestões na API, encaminha a decisão humana e registra o desfecho', { timeout: 10000 }, async t => {
  decisionLog.initDecisionLog({ persist: false });
  const app = require('../server');
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { simulation.stopSimulation(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (route, method = 'GET', body) => {
    const response = await fetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  simulation.updateConfig({ running: false, arrivalProbability: 0 });
  simulation.resetSimulation();

  const before = await call('/containers/suggestions');
  assert.equal(before.body.recommendationSuspension.active, false);
  const available = before.body.suggestions.filter(s => s.status === 'recommended');
  assert.ok(available.length > 0);

  const controller = new AbortController();
  t.after(() => controller.abort());
  const stream = await fetch(`${base}/events/stream?replay=0`, { signal: controller.signal });
  const reader = stream.body.getReader();

  await call('/simulation/stress', 'POST', { type: 'dock_down', gateId: 'GATE_01', durationTicks: 50 });
  assert.equal((await call('/containers/suggestions')).body.recommendationSuspension.active, false, 'um gate só não basta');
  await call('/simulation/stress', 'POST', { type: 'dock_down', gateId: 'GATE_02', durationTicks: 50 });

  const state = (await call('/risk/state')).body;
  assert.equal(state.extreme.active, true);
  assert.equal(state.recommendations.suspended, true);
  assert.equal(state.recommendations.requiresHumanDecision, true);
  assert.equal(state.extreme.causes[0].code, 'MULTIPLE_GATES_UNAVAILABLE');
  const { episode } = state.extreme;
  assert.equal(episode.humanDecision.status, 'pending');
  assert.equal(episode.humanDecision.owner, 'coordenacao-logistica');

  let text = '';
  while (!text.includes('extreme.opened')) text += new TextDecoder().decode((await reader.read()).value);
  const frame = text.split('\n\n').find(item => item.startsWith('event: risk') && item.includes('extreme.opened'));
  assert.ok(frame, 'a coordenação é notificada no SSE');
  assert.ok(!frame.includes('\nid:') && !frame.startsWith('id:'), 'não interfere no cursor de replay');
  await reader.cancel(); controller.abort();

  const suspended = (await call('/containers/suggestions')).body;
  assert.equal(suspended.recommendationSuspension.active, true);
  assert.equal(suspended.recommendationSuspension.episodeId, episode.episodeId);
  assert.ok(suspended.suggestions.every(s => s.bestMatch === null && s.candidates.length === 0));
  for (const suggestion of suspended.suggestions) {
    assert.ok(['suspended_extreme_scenario', 'blocked_invalid_data'].includes(suggestion.status));
    assert.ok(suggestion.reason);
  }
  assert.ok(suspended.suggestions.some(s => s.status === 'suspended_extreme_scenario'));

  const route = `/risk/extreme-episodes/${episode.episodeId}/decision`;
  for (const body of [{}, { decidedBy: 'Mariana' }, { decidedBy: ' ', decision: 'x' }, { decidedBy: 'Mariana', decision: 'x', extra: 1 }, { decidedBy: 'M', decision: 'x'.repeat(501) }]) {
    assert.equal((await call(route, 'POST', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await call('/risk/extreme-episodes/NAO-EXISTE/decision', 'POST', { decidedBy: 'Mariana', decision: 'x' })).status, 404);
  const decided = await call(route, 'POST', { decidedBy: 'Mariana', decision: 'Redistribuir manualmente as cargas' });
  assert.equal(decided.status, 201);
  assert.equal(decided.body.humanDecision.status, 'recorded');
  assert.equal((await call(route, 'POST', { decidedBy: 'Outra', decision: 'y' })).status, 409);
  assert.equal(records('human_decision')[0].result.decidedBy, 'Mariana');

  // A decisão humana é registrada, mas não libera sugestões enquanto o cenário continuar.
  assert.equal((await call('/containers/suggestions')).body.recommendationSuspension.active, true);

  const decisions = (await call('/risk/decisions?kind=extreme')).body;
  assert.equal(decisions.records[0].result.event, 'opened');
  assert.equal(decisions.records[0].input.length, 5, 'registra as entradas do cenário para análise posterior');
  for (const query of ['kind=BAD', 'gateId=BAD', 'limit=0', 'limit=', 'limit=abc', 'kind=a&kind=b']) {
    assert.equal((await call(`/risk/decisions?${query}`)).status, 400, query);
  }
  assert.equal((await call('/risk/comparison?sessionId=a&sessionId=b')).status, 400);
  assert.equal((await call('/risk/comparison')).body.outcomes.extremeEpisodes, 1);

  // Ao voltar os gates, o episódio fecha e as sugestões retornam.
  await call('/simulation/config', 'PUT', { running: true, frequencyMs: 250, tickMinutes: 5, arrivalProbability: 0 });
  simulation.resetSimulation();
  await call('/simulation/config', 'PUT', { running: false });
  const after = (await call('/containers/suggestions')).body;
  assert.equal(after.recommendationSuspension.active, false);
  assert.ok(after.suggestions.some(s => s.status === 'recommended'));
  assert.ok(records('extreme').some(r => r.result.event === 'closed' && r.result.reason === 'simulation_reset'));
});

test('episódio fecha sozinho quando o cenário termina', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_01', durationTicks: 1 });
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_02', durationTicks: 1 });
  assert.ok(monitor.getRiskState().extreme.episode);
  ticks(t, 2);
  assert.equal(monitor.getRiskState().extreme.episode, null);
  assert.equal(monitor.getRecommendationSuspension().active, false);
  assert.deepEqual(records('extreme').map(r => r.result.event), ['opened', 'closed']);
});

test('fila fora do histórico vira extremo só com base suficiente e não contamina a própria base', t => {
  freshRun(t, { frequencyMs: 250, tickMinutes: 1 });
  // Carga rápida o bastante para acumular 30 visitas concluídas com fila baixa.
  simulation.updateConfig({ tickMinutes: 60 });
  simulation.resetSimulation();
  for (let i = 0; i < 30; i += 1) {
    simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_04', size: 1 });
    ticks(t, 3);
  }
  const mature = gateState(monitor.getRiskState(), 'GATE_04').history;
  assert.ok(mature.completedVisits >= 30);
  assert.ok(mature.queueSamples >= 30);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_04', size: 20 });
  const state = monitor.getRiskState();
  assert.equal(state.recommendations.suspended, true);
  assert.equal(state.extreme.causes[0].code, 'QUEUE_OUTLIER');
  assert.equal(state.extreme.episode.causes[0].gateId, 'GATE_04');

  const samplesBefore = gateState(state, 'GATE_04').history.queueSamples;
  ticks(t, 1);
  assert.equal(gateState(monitor.getRiskState(), 'GATE_04').history.queueSamples, samplesBefore,
    'a fila anormal fica fora da base estatística');
});

test('estouro do SLA-2 com alerta prévio não conta como falso negativo', t => {
  freshRun(t);
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 7 });
  // Doca fora: nada é processado e o SLA-2 estoura com a fila parada.
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_05', durationTicks: 500 });
  ticks(t, 25);

  const breaches = records('breach', { gateId: 'GATE_05' });
  const stay = breaches.filter(r => r.result.sla === 'SLA-2');
  assert.ok(stay.length > 0);
  assert.ok(stay.every(r => r.result.alertLeadMinutes !== null && r.result.falseNegative === false));
  assert.equal(new Set(stay.map(r => r.result.visitId)).size, stay.length, 'um estouro por visita');
  assert.ok(breaches.some(r => r.result.sla === 'SLA-1' && r.result.kind === 'wait'));
  assert.equal(breaches.filter(r => r.result.kind === 'queue').length, 1, 'fila conta uma vez por episódio');

  const comparison = decisionLog.getComparison({ sessionId: monitor.getRiskState().sessionId });
  assert.ok(comparison.outcomes.sla2Breaches > 0);
  assert.equal(comparison.outcomes.falseNegatives, 0);
  assert.equal(comparison.outcomes.falseNegativeRate, 0);
  assert.equal(comparison.outcomes.withinTargets.falseNegativeRate, true);
  assert.ok(comparison.outcomes.averageLeadMinutes > 0);
  assert.equal(comparison.strategies[0].strategyId, 'deterministic-reference');
});

test('cada estouro confirma o alerta do seu SLA, não o de outro SLA do mesmo gate', t => {
  // Regra pura: espera/fila são SLA-1; permanência e alerta de antecedência (P7) são SLA-2.
  assert.deepEqual(alertCausesForBreach('wait'), ['wait', 'queue']);
  assert.deepEqual(alertCausesForBreach('queue'), ['wait', 'queue']);
  assert.deepEqual(alertCausesForBreach('stay'), ['stay', 'sla2_forecast']);

  freshRun(t);
  // Duas cargas: uma começa a operar, a outra fica na fila. A doca cai depois,
  // então a espera e a permanência crescem sem uma fila acima do SLA.
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_05', size: 2 });
  ticks(t, 1);
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_05', durationTicks: 500 });
  ticks(t, 25);

  const opened = records('alert', { gateId: 'GATE_05' }).filter(r => r.result.event === 'opened');
  assert.ok(opened.some(r => r.result.alert.cause === 'wait'));
  assert.ok(opened.some(r => r.result.alert.cause === 'stay'));

  const breaches = records('breach', { gateId: 'GATE_05' });
  const outcomes = records('alert_outcome', { gateId: 'GATE_05' });
  const waitOutcome = outcomes.find(r => r.result.cause === 'wait');
  const stayOutcome = outcomes.find(r => r.result.cause === 'stay');
  assert.equal(waitOutcome?.result.outcome, 'confirmed');
  assert.equal(stayOutcome?.result.outcome, 'confirmed');
  assert.equal(waitOutcome.tick, breaches.find(r => r.result.kind === 'wait').tick);
  assert.equal(stayOutcome.tick, breaches.find(r => r.result.sla === 'SLA-2').tick);
  assert.notEqual(waitOutcome.tick, stayOutcome.tick, 'a permanência não é desfecho do alerta de espera');
});

test('alerta sem estouro vira falso positivo depois que a tolerância expira', t => {
  // A espera sobe com a doca fora, a fila se resolve antes do SLA e nada estoura.
  freshRun(t);
  simulation.triggerStress({ type: 'dock_down', gateId: 'GATE_01', durationTicks: 5 });
  simulation.triggerStress({ type: 'queue_surge', gateId: 'GATE_01', size: 1 });
  ticks(t, 60);
  const outcomes = records('alert_outcome', { gateId: 'GATE_01' });
  assert.ok(outcomes.length > 0);
  assert.ok(outcomes.every(r => r.result.outcome === 'false_positive'));
  const summary = decisionLog.getComparison({ sessionId: monitor.getRiskState().sessionId }).outcomes;
  assert.equal(summary.falsePositives, outcomes.length);
  assert.equal(summary.falsePositiveRate, 1);
  assert.equal(summary.withinTargets.falsePositiveRate, false);
  assert.equal(summary.visitsCompleted, 1);
  const visit = records('visit_outcome', { gateId: 'GATE_01' })[0].result;
  assert.equal(visit.sla1Breached, false);
  assert.equal(visit.sla2Breached, false);
});

test('estratégia externa roda em paralelo: é identificada e comparada, sem afetar a referência', async t => {
  freshRun(t);
  const seen = [];
  monitor.setShadowAdapter({
    strategyId: 'modelo-teste', strategyVersion: '1.0.0',
    assess: async received => {
      seen.push(received.gateId);
      return { contractVersion: '1.0.0', strategyId: 'modelo-teste', strategyVersion: '1.0.0',
        status: 'available', score: 0, level: 'low', confidence: 0.9, reasons: [] };
    },
  });
  assert.throws(() => monitor.setShadowAdapter({ strategyId: 'x' }), /Adaptador inválido/);
  ticks(t, 1);
  t.mock.timers.reset();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(seen.length, 5);
  const shadow = records('shadow');
  assert.equal(shadow.length, 5);
  assert.deepEqual(shadow[0].strategy, { id: 'modelo-teste', version: '1.0.0' });
  assert.ok(shadow[0].result.decisionRecordId.startsWith('RDL-'));
  const state = monitor.getRiskState();
  assert.deepEqual(state.strategy, { ...REFERENCE_STRATEGY });
  assert.deepEqual(state.shadowStrategy, { id: 'modelo-teste', version: '1.0.0' });

  const item = decisionLog.getComparison({ sessionId: state.sessionId }).strategies.find(s => s.strategyId === 'modelo-teste');
  assert.equal(item.assessments, 5);
  assert.equal(item.compared, 5);
  assert.equal(item.agreementRate, 1);
});

test('estratégia externa com falha não derruba o tick', async t => {
  freshRun(t);
  monitor.setShadowAdapter({ strategyId: 'instavel', strategyVersion: '1.0.0', assess: () => { throw new Error('API fora'); } });
  ticks(t, 2);
  t.mock.timers.reset();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  const state = monitor.getRiskState();
  assert.equal(state.monitor.lastFailureAt, null);
  assert.ok(state.tick >= 2);
  const shadow = records('shadow');
  assert.ok(shadow.length > 0);
  assert.ok(shadow.every(r => r.result.fallback.used && r.result.fallback.reason === 'adapter_error'));
  const item = decisionLog.getComparison({ sessionId: state.sessionId }).strategies.find(s => s.strategyId === 'instavel');
  assert.equal(item.fallbacks.adapter_error, shadow.length);
  assert.equal(item.agreementRate, null);
});

test('registro persiste, recarrega e preserva arquivo corrompido', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-risk-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); decisionLog.initDecisionLog({ persist: false }); });
  const filePath = path.join(dir, 'risk.json');

  decisionLog.initDecisionLog({ filePath });
  const first = decisionLog.appendRecord('visit_outcome', { sessionId: 's1', tick: 1, gateId: 'GATE_01', result: { visitId: 'V1' } });
  assert.equal(JSON.parse(fs.readFileSync(filePath, 'utf8')).length, 1);
  assert.equal(decisionLog.getLogStatus().mode, 'persistent');

  decisionLog.initDecisionLog({ filePath });
  assert.equal(decisionLog.queryRecords().total, 1);
  const second = decisionLog.appendRecord('visit_outcome', { sessionId: 's2', tick: 1, result: { visitId: 'V2' } });
  assert.equal(second.sequence, first.sequence + 1);
  assert.equal(decisionLog.queryRecords({ sessionId: 's2' }).total, 1);

  for (const corrupted of ['{quebrado', '{"a":1}', JSON.stringify([{ ...first, kind: 'alert', result: {} }])]) {
    fs.writeFileSync(filePath, corrupted);
    t.mock.method(console, 'error', () => {});
    decisionLog.initDecisionLog({ filePath });
    assert.equal(decisionLog.getLogStatus().mode, 'degraded');
    decisionLog.appendRecord('visit_outcome', { sessionId: 's3', result: {} });
    assert.equal(fs.readFileSync(filePath, 'utf8'), corrupted, 'não sobrescreve o arquivo corrompido');
  }
});

test('falha ao gravar o registro não derruba quem registra', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p6-risk-'));
  t.after(() => { fs.rmSync(dir, { recursive: true, force: true }); decisionLog.initDecisionLog({ persist: false }); });
  t.mock.method(console, 'error', () => {});
  decisionLog.initDecisionLog({ filePath: path.join(dir, 'inexistente', 'risk.json') });
  assert.doesNotThrow(() => decisionLog.appendRecord('visit_outcome', { sessionId: 's', result: {} }));
  assert.equal(decisionLog.getLogStatus().degraded, true);
  assert.equal(decisionLog.getLogStatus().mode, 'degraded', 'falha de gravação não pode ser exibida como persistente');
});

test('registro tem limite de retenção e informa o descarte', () => {
  decisionLog.initDecisionLog({ persist: false });
  for (let i = 0; i < decisionLog.MAX_RECORDS + 3; i += 1) decisionLog.appendRecord('visit_outcome', { sessionId: 's', result: {} });
  const status = decisionLog.getLogStatus();
  assert.equal(status.records, decisionLog.MAX_RECORDS);
  assert.equal(status.droppedRecords, 3);
});

test('prazo do falso positivo: alerta de previsão usa o estouro previsto e não quebra sem `forecast`', () => {
  assert.equal(settlementDeadlineTick({ cause: 'sla2_forecast', forecast: { predictedBreachTick: 18 }, closedAtTick: 30 }), 18);
  assert.equal(settlementDeadlineTick({ cause: 'sla2_forecast', closedAtTick: 30 }), null, 'sem forecast: sem prazo, sem erro');
  assert.equal(settlementDeadlineTick({ cause: 'sla2_forecast', forecast: null, closedAtTick: null }), null);
  assert.equal(settlementDeadlineTick({ cause: 'stay', closedAtTick: 30 }), 30, 'demais causas seguem o fechamento (P6)');
  assert.equal(settlementDeadlineTick({ cause: 'stay', closedAtTick: null }), null);
});

test('leadInWindowRate é sobre todos os estouros do SLA-2: estouro sem aviso conta como fora da janela', () => {
  decisionLog.initDecisionLog({ persist: false });
  const breach = (visitId, result) => decisionLog.appendRecord('breach', {
    sessionId: 'S', tick: 20, gateId: 'GATE_02', result: { sla: 'SLA-2', kind: 'stay', visitId, alertLeadMinutes: null, falseNegative: false, ...result },
  });
  breach('V1', { forecastLeadMinutes: 40, forecastLeadWindow: 'in_window' });
  breach('V2', { forecastLeadMinutes: 40, forecastLeadWindow: 'in_window' });
  breach('V3', { forecastLeadMinutes: 40, forecastLeadWindow: 'in_window' });
  breach('V4', { falseNegative: true });
  breach('V5', { falseNegative: true });
  breach('V6', { falseNegative: true });

  const { outcomes } = decisionLog.getComparison({ sessionId: 'S' });
  assert.equal(outcomes.sla2Breaches, 6);
  assert.equal(outcomes.breachesWithForecast, 3);
  assert.equal(outcomes.leadInWindowRate, 0.5, '3 de 6 estouros avisados na janela, e não 3 de 3');
  assert.equal(outcomes.falseNegativeRate, 0.5);
});
