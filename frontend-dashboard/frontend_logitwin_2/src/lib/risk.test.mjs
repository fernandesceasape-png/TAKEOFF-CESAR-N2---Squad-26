import test from 'node:test';
import assert from 'node:assert/strict';
const lib = await import('./risk.ts').catch(() => ({}));

const gate = (overrides = {}) => ({
  contractVersion: '1.0.0', strategyId: 'deterministic-reference', strategyVersion: '1.0.0', parametersVersion: 'p6',
  gateId: 'GATE_01', tick: 4, status: 'available', score: 80, level: 'medium', primaryCause: 'queue',
  factors: { wait: { ratio: 0.2, level: 'low' }, queue: { ratio: 0.8, level: 'medium' }, stay: { ratio: 0.4, level: 'low' }, gate_unavailable: null },
  confidence: { value: 0.8, band: 'medium', reasons: ['HISTORY_BELOW_HIGH'] },
  alertAllowed: true, notice: 'Confiança média',
  history: { completedVisits: 20, queueSamples: 40, queueMean: 2, queueStdDev: 1 },
  ...overrides,
});

const episode = (overrides = {}) => ({
  episodeId: 'EXT-12345678-0001', sessionId: 'session-1', status: 'open',
  causes: [{ code: 'TELEMETRY_LOST', ageMinutes: 17 }], openedAtTick: 4, closedAtTick: null,
  openedAt: '2026-11-05T12:00:00.000Z', closedAt: null,
  humanDecision: { status: 'pending', owner: 'coordenacao-logistica', decidedBy: null, decision: null, note: null, decidedAt: null },
  ...overrides,
});

const state = (overrides = {}) => ({
  contractVersion: '1.0.0', parametersVersion: 'p6', sessionId: 'session-1', tick: 4,
  generatedAt: '2026-11-05T12:00:00.000Z',
  strategy: { id: 'deterministic-reference', version: '1.0.0' }, shadowStrategy: null,
  telemetry: { status: 'healthy', ageMinutes: 0 }, gates: [gate()],
  alerts: { open: [], recentlyClosed: [] },
  extreme: { active: false, causes: [], episode: null },
  recommendations: { suspended: false, requiresHumanDecision: false },
  monitor: { lastFailureAt: null, log: { mode: 'memory', degraded: false, records: 0, maxRecords: 2000, droppedRecords: 0 } },
  ...overrides,
});

test('valida a resposta de risco e rejeita cenário extremo sem episódio consistente', () => {
  assert.equal(lib.isRiskStateResponse(state()), true);
  assert.equal(lib.isRiskStateResponse(state({ gates: [gate({ score: null, level: null })] })), true);
  assert.equal(lib.isRiskStateResponse(state({ generatedAt: 'ontem' })), false);
  assert.equal(lib.isRiskStateResponse(state({ extreme: { active: true, causes: [{ code: 'TELEMETRY_LOST' }], episode: episode() } })), true);
  assert.equal(lib.isRiskStateResponse(state({ extreme: { active: true, causes: [], episode: episode({ openedAt: 'ontem' }) } })), false);
  assert.equal(lib.isRiskStateResponse(state({ alerts: { open: [{}], recentlyClosed: [] } })), false);
});

test('descreve as causas do cenário extremo em linguagem operacional', () => {
  assert.match(lib.describeRiskCause({ code: 'QUEUE_OUTLIER', gateId: 'GATE_02', queueSize: 9, threshold: 6 }), /Doca 02.*9 cargas.*limite 6/);
  assert.match(lib.describeRiskCause({ code: 'MULTIPLE_GATES_UNAVAILABLE', gateIds: ['GATE_01', 'GATE_02'] }), /Doca 01, Doca 02/);
  assert.match(lib.describeRiskCause({ code: 'TELEMETRY_LOST', ageMinutes: 17 }), /17 min/);
  assert.equal(lib.alertCauseLabel('gate_unavailable'), 'Doca indisponível');
  assert.equal(lib.telemetryLabel('lost', 17), 'Telemetria perdida há 17 min');
});

test('decisão humana é validada e normalizada antes de ir para a API', () => {
  const valid = lib.buildRiskDecisionBody({ decidedBy: '  Ana  ', decision: 'Manter suspensão', note: '  ' });
  assert.deepEqual(valid, { body: { decidedBy: 'Ana', decision: 'Manter suspensão' }, error: null });
  assert.ok(lib.buildRiskDecisionBody({ decidedBy: '', decision: 'x', note: '' }).error);
  assert.ok(lib.buildRiskDecisionBody({ decidedBy: 'Ana', decision: '', note: '' }).error);
  assert.ok(lib.buildRiskDecisionBody({ decidedBy: 'A'.repeat(121), decision: 'x', note: '' }).error);
  assert.ok(lib.buildRiskDecisionBody({ decidedBy: 'Ana', decision: 'x', note: 'n'.repeat(501) }).error);
  assert.equal(lib.riskDecisionError(409), 'Esta decisão já foi registrada. Atualize o painel.');
});

test('envio da decisão devolve o episódio registrado e traduz falhas', async () => {
  let seenUrl = '';
  let seenInit = null;
  const okFetcher = async (url, init) => {
    seenUrl = url;
    seenInit = init;
    return new Response(JSON.stringify(episode({
      humanDecision: { status: 'recorded', owner: 'coordenacao-logistica', decidedBy: 'Ana', decision: 'Manter', note: null, decidedAt: '2026-11-05T12:05:00.000Z' },
    })), { status: 201, headers: { 'Content-Type': 'application/json' } });
  };
  const saved = await lib.submitRiskDecision('EXT-12345678-0001', { decidedBy: 'Ana', decision: 'Manter' }, okFetcher);
  assert.equal(saved.error, null);
  assert.equal(saved.episode.humanDecision.status, 'recorded');
  assert.equal(seenUrl, '/api/risk/extreme-episodes/EXT-12345678-0001/decision');
  assert.equal(shownMethod(seenInit), 'POST');
  assert.deepEqual(JSON.parse(seenInit.body), { decidedBy: 'Ana', decision: 'Manter' });

  const conflict = await lib.submitRiskDecision('EXT-12345678-0001', { decidedBy: 'Ana', decision: 'Manter' }, async () => new Response('{}', { status: 409 }));
  assert.equal(conflict.episode, null);
  assert.match(conflict.error, /já foi registrada/);

  const invalid = await lib.submitRiskDecision('EXT-12345678-0001', { decidedBy: 'Ana', decision: 'Manter' }, async () => new Response('{}', { status: 201 }));
  assert.equal(invalid.episode, null);
  assert.match(invalid.error, /formato inesperado/);
});

function shownMethod(init) {
  return init && init.method;
}

// ---------- P7: previsão do SLA-2 e resposta humana ao alerta ----------

const alert = (overrides = {}) => ({
  alertId: 'ALR-000003', gateId: 'GATE_05', cause: 'sla2_forecast', level: 'high', trigger: 'persistence', status: 'open',
  confidence: 0.7, openedAtTick: 11, escalatedAtTick: null, closedAtTick: null, outcome: 'pending',
  forecast: { minutesToBreach: 35, predictedBreachTick: 18, leadWindow: 'in_window', visitsAtRisk: 1 },
  humanResponse: { status: 'none', entries: [] },
  ...overrides,
});

test('aceita alerta com previsão e resposta humana, e também o formato anterior à P7', () => {
  assert.equal(lib.isRiskStateResponse(state({ alerts: { open: [alert()], recentlyClosed: [] } })), true);
  const { forecast, humanResponse, ...legacy } = alert();
  assert.equal(lib.isRiskAlert(legacy), true);
  assert.equal(lib.isRiskAlert(alert({ humanResponse: { status: 'talvez', entries: [] } })), false);
  assert.equal(lib.isRiskAlert(alert({ forecast: { minutesToBreach: 'logo' } })), false);
  assert.equal(lib.isRiskStateResponse(state({ gates: [gate({ prediction: { slaId: 'SLA-2', breachPredicted: true, minutesToBreach: 'x' } })] })), false);
});

test('descreve a previsão do SLA-2 sem inventar horário', () => {
  assert.equal(lib.describePrediction(undefined), 'Indisponível');
  assert.equal(lib.describePrediction({ breachPredicted: null, minutesToBreach: null }), 'Indisponível');
  assert.equal(lib.describePrediction({ breachPredicted: false, minutesToBreach: null }), 'Sem estouro previsto');
  assert.equal(lib.describePrediction({ breachPredicted: true, minutesToBreach: null }), 'Estouro previsto, sem horário');
  assert.equal(lib.describePrediction({ breachPredicted: true, minutesToBreach: 35, predictedBreachTick: 18 }), 'Estoura em 35 min (leitura 18)');
  assert.equal(lib.describePrediction({ breachPredicted: true, minutesToBreach: 0, predictedBreachTick: 20 }), 'Permanência na doca (SLA-2): prazo excedido');
});

test('resposta ao alerta segue a mesma ordem do backend e exige descrição da ação', () => {
  assert.deepEqual(lib.allowedFeedbackActions('none'), ['acknowledged', 'dismissed', 'action_taken']);
  assert.deepEqual(lib.allowedFeedbackActions(undefined), ['acknowledged', 'dismissed', 'action_taken']);
  assert.deepEqual(lib.allowedFeedbackActions('acknowledged'), ['dismissed', 'action_taken']);
  assert.deepEqual(lib.allowedFeedbackActions('dismissed'), []);
  assert.deepEqual(lib.buildAlertFeedbackBody('acknowledged', { actor: ' Mariana ', note: ' ' }), { body: { action: 'acknowledged', actor: 'Mariana' }, error: null });
  assert.ok(lib.buildAlertFeedbackBody('action_taken', { actor: 'Mariana', note: '' }).error);
  assert.ok(lib.buildAlertFeedbackBody('dismissed', { actor: '', note: '' }).error);
  assert.ok(lib.buildAlertFeedbackBody('dismissed', { actor: 'M', note: 'n'.repeat(501) }).error);
});

test('envio da resposta devolve o alerta atualizado e traduz falhas', async () => {
  let seenUrl = '';
  let seenInit = null;
  const answered = alert({ humanResponse: { status: 'acknowledged', entries: [{ action: 'acknowledged', actor: 'Mariana', note: null, tick: 12,
    recordedAt: '2026-11-17T12:00:00.000Z', alertStatus: 'open', outcomeAtResponse: 'pending' }] } });
  const saved = await lib.submitAlertFeedback('ALR-000003', { action: 'acknowledged', actor: 'Mariana' }, async (url, init) => {
    seenUrl = url;
    seenInit = init;
    return new Response(JSON.stringify(answered), { status: 201 });
  });
  assert.equal(saved.error, null);
  assert.equal(saved.alert.humanResponse.status, 'acknowledged');
  assert.equal(seenUrl, '/api/risk/alerts/ALR-000003/feedback');
  assert.deepEqual(JSON.parse(seenInit.body), { action: 'acknowledged', actor: 'Mariana' });

  const conflict = await lib.submitAlertFeedback('ALR-000003', { action: 'dismissed', actor: 'M' }, async () => new Response('{}', { status: 409 }));
  assert.match(conflict.error, /não é mais possível/);
  const offline = await lib.submitAlertFeedback('ALR-000003', { action: 'dismissed', actor: 'M' }, async () => { throw new Error('rede'); });
  assert.match(offline.error, /Verifique a conexão/);
});
