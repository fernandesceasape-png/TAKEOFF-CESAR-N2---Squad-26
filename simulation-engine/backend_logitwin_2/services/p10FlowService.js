const { summarizeLatency, checkLatencyTarget, LATENCY_TARGET_MS } = require('./p10ValidationService');

// P10: percorre o produto inteiro só por HTTP, como o dashboard faz. Serve ao script `validate:p10`,
// aos testes e a uma demonstração contra um backend já no ar (`--base`).

const JSON_HEADERS = { 'Content-Type': 'application/json' };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function createClient(base) {
  return async function call(path, { method = 'GET', body } = {}) {
    const startedAt = performance.now();
    const response = await fetch(base + path, {
      method, headers: JSON_HEADERS, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* corpo não JSON fica nulo; o status já diz o que houve */ }
    return { status: response.status, body: json, ms: performance.now() - startedAt };
  };
}

function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

async function waitFor(describe, probe, { timeoutMs = 15000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`tempo esgotado (${timeoutMs} ms) esperando: ${describe}`);
    await sleep(intervalMs);
  }
}

// Lê o SSE guardando o instante exato em que cada quadro chegou, para medir a latência de transporte.
async function openEventStream(base) {
  const controller = new AbortController();
  const response = await fetch(`${base}/events/stream?replay=0`, { signal: controller.signal });
  ensure(response.ok, `GET /events/stream respondeu ${response.status}`);
  const received = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const finished = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        const receivedAt = Date.now();
        buffer += decoder.decode(value, { stream: true });
        for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const name = /^event: (.+)$/m.exec(frame)?.[1] ?? 'message';
          const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
          if (data) received.push({ name, data: JSON.parse(data), receivedAt });
        }
      }
    } catch (error) {
      if (error.name !== 'AbortError') throw error;
    }
  })();
  return { received, close: () => { controller.abort(); return finished; } };
}

const eventLatencyMs = frame => Math.max(0, frame.receivedAt - Date.parse(frame.data.emittedAt));
const isEventFrame = frame => frame.name === 'message' && typeof frame.data.eventType === 'string';

const FLOW_STAGES = Object.freeze([
  ['evento', 'Evento de telemetria entra'],
  ['validacao', 'Validação recusa o dado inválido e registra a ficha'],
  ['estado', 'Estado operacional reflete a fila'],
  ['previsao', 'Previsão do SLA-2 indica estouro'],
  ['alerta', 'Alerta abre e chega pelo SSE'],
  ['recomendacao', 'Recomendação oferece doca alternativa'],
  ['decisao', 'Decisão humana é registrada e fecha o ciclo'],
]);

// Percorre evento → validação → estado → previsão → alerta → recomendação → decisão.
// Para na primeira etapa que falha: as seguintes dependem dela e entram como não executadas.
async function runFullFlow({ base, timeoutMs = 15000, surgeGateId = 'GATE_01' }) {
  const call = createClient(base);
  const stages = [];
  const chain = {};
  let failed = false;

  async function stage([id, title], run) {
    if (failed) return stages.push({ id, title, passed: false, skipped: true, elapsedMs: 0 });
    const startedAt = Date.now();
    try {
      const evidence = await run();
      stages.push({ id, title, passed: true, elapsedMs: Date.now() - startedAt, evidence });
    } catch (error) {
      failed = true;
      stages.push({ id, title, passed: false, elapsedMs: Date.now() - startedAt, error: error.message });
    }
  }

  // Cenário fixo e reproduzível; o tick de 500 ms deixa a fila durar tempo suficiente para as etapas.
  ensure((await call('/simulation/config', { method: 'PUT', body: { running: false, arrivalProbability: 0, frequencyMs: 500, tickMinutes: 5, seed: 42 } })).status === 200, 'não foi possível configurar a simulação');
  ensure((await call('/simulation/reset', { method: 'POST' })).status === 200, 'não foi possível reiniciar a simulação');
  const stream = await openEventStream(base);
  try {
    chain.sessionId = (await call('/operations/state')).body.sessionId;
    const gateOf = state => state.gates.find(gate => gate.gateId === surgeGateId);

    await stage(FLOW_STAGES[0], async () => {
      const eventId = `EVT-P10-${Date.now()}`;
      const response = await call('/events/telemetry', { method: 'POST', body: { eventId, eventType: 'gate.arrival', gateId: surgeGateId, occurredAt: new Date().toISOString(), details: { source: 'validate-p10' } } });
      ensure(response.status === 201, `telemetria válida respondeu ${response.status}, esperado 201`);
      const listed = (await call('/events?limit=200')).body.value.some(event => event.eventId === eventId);
      ensure(listed, 'o evento aceito não apareceu em GET /events');
      chain.eventId = eventId;
      return { eventId, status: response.status, sequence: response.body.event.sequence, emittedAt: response.body.event.emittedAt };
    });

    await stage(FLOW_STAGES[1], async () => {
      const eventId = `EVT-P10-INVALIDO-${Date.now()}`;
      const response = await call('/events/telemetry', { method: 'POST', body: { eventId, eventType: 'gate.arrival', gateId: 'GATE_99' } });
      ensure(response.status === 400 && response.body.details?.length > 0, `telemetria inválida respondeu ${response.status}, esperado 400 com detalhes`);
      ensure(!(await call('/events?limit=200')).body.value.some(event => event.eventId === eventId), 'evento inválido foi publicado');
      const issues = (await call('/data-issues?origin=telemetry_rejected&limit=200')).body;
      const issue = issues.value?.find(item => item.origin.eventId === eventId);
      ensure(issue, 'a ficha de inconsistência não foi registrada em GET /data-issues');
      const failures = (await call('/operations/state')).body.source.failures ?? [];
      const validation = failures.find(item => item.kind === 'validation');
      ensure(validation?.count >= 1, 'a falha de validação não apareceu em source.failures');
      chain.issueId = issue.issueId;
      return { status: response.status, details: response.body.details, issueId: issue.issueId, severity: issue.severity, validationFailures: validation.count };
    });

    await stage(FLOW_STAGES[2], async () => {
      ensure((await call('/simulation/config', { method: 'PUT', body: { running: true } })).status === 200, 'não foi possível ligar a simulação');
      const surge = await call('/simulation/stress', { method: 'POST', body: { type: 'queue_surge', gateId: surgeGateId, size: 8 } });
      ensure(surge.status === 200, `queue_surge respondeu ${surge.status}`);
      const state = await waitFor(`fila no ${surgeGateId} e fonte saudável`, async () => {
        const current = (await call('/operations/state')).body;
        return gateOf(current).queueSize >= 1 && current.source.status === 'healthy' ? current : null;
      }, { timeoutMs });
      chain.sessionId = state.sessionId;
      return { sessionId: state.sessionId, revision: state.revision, tick: state.tick, gateId: surgeGateId, queueSize: gateOf(state).queueSize, riskLevel: gateOf(state).riskLevel, queuedVisits: state.summary.queued, source: state.source.status };
    });

    let forecastAlert;
    await stage(FLOW_STAGES[3], async () => {
      const risk = await waitFor(`alerta sla2_forecast aberto no ${surgeGateId}`, async () => {
        const current = (await call('/risk/state')).body;
        return current.alerts.open.some(alert => alert.gateId === surgeGateId && alert.cause === 'sla2_forecast') ? current : null;
      }, { timeoutMs });
      forecastAlert = risk.alerts.open.find(alert => alert.gateId === surgeGateId && alert.cause === 'sla2_forecast');
      ensure(forecastAlert.forecast && Number.isFinite(forecastAlert.forecast.predictedBreachTick), 'o alerta de previsão não traz predictedBreachTick');
      chain.alertId = forecastAlert.alertId;
      return { alertId: forecastAlert.alertId, strategy: risk.strategy, parametersVersion: risk.parametersVersion, minutesToBreach: forecastAlert.forecast.minutesToBreach, predictedBreachTick: forecastAlert.forecast.predictedBreachTick, leadWindow: forecastAlert.forecast.leadWindow, confidence: forecastAlert.confidence };
    });

    await stage(FLOW_STAGES[4], async () => {
      const open = (await call('/risk/state')).body.alerts.open.filter(alert => alert.gateId === surgeGateId);
      ensure(open.length > 0 && open.every(alert => alert.status === 'open' && alert.humanResponse.status === 'none'), 'os alertas abertos deveriam aguardar resposta humana');
      const notification = await waitFor('notificação de risco no SSE', async () => stream.received.find(frame => frame.name === 'risk' && frame.data.type === 'alert.opened' && frame.data.alert.gateId === surgeGateId), { timeoutMs: 5000 });
      const critical = stream.received.find(frame => isEventFrame(frame) && frame.data.eventType === 'queue.surge');
      ensure(critical, 'o evento queue.surge não chegou pelo SSE');
      const latencyMs = eventLatencyMs(critical);
      chain.criticalEventLatencyMs = latencyMs;
      return { openAlerts: open.map(alert => ({ alertId: alert.alertId, cause: alert.cause, level: alert.level, trigger: alert.trigger })), sseNotification: notification.data.type, criticalEvent: critical.data.eventId, criticalEventLatencyMs: latencyMs };
    });

    let group;
    let recommendation;
    await stage(FLOW_STAGES[5], async () => {
      recommendation = await waitFor(`grupo de redirecionamento do ${surgeGateId} com alternativa`, async () => {
        const view = (await call('/recommendations')).body;
        group = view.groups.find(item => item.id.startsWith('visit:') && item.inputs.origin === surgeGateId && item.options.length > 0);
        return view.blocked === null && view.forecast.available && group ? view : null;
      }, { timeoutMs });
      ensure(recommendation.forecast.atRiskGateIds.includes(surgeGateId), `a previsão do servidor não marcou o ${surgeGateId} em risco`);
      ensure(group.inputs.forecast === true, 'o grupo não usa a previsão como motivo');
      return { groupId: group.id, label: group.label, originRisk: group.inputs.risk, usesForecast: group.inputs.forecast, options: group.options.map(option => option.resource), best: group.options[0].reason, strategy: recommendation.strategy, confidence: recommendation.confidence };
    });

    await stage(FLOW_STAGES[6], async () => {
      const selected = group.options[0].resource;
      const decision = await call('/recommendations/decisions', { method: 'POST', body: { sessionId: recommendation.sessionId, subject: group.id, version: group.version, selected, action: 'accept' } });
      ensure(decision.status === 201, `decisão respondeu ${decision.status}, esperado 201`);
      const row = decision.body;
      chain.decisionId = row.id;
      chain.decisionRow = row;
      const after = (await call('/recommendations')).body;
      ensure(after.history[0]?.id === row.id, 'a decisão não ficou no topo do histórico');
      ensure(after.groups.filter(item => item.id.startsWith('visit:')).every(item => !item.options.some(option => option.resource === selected)), `${selected} continua sendo oferecido depois de reservado`);
      const feedback = await call(`/risk/alerts/${forecastAlert.alertId}/feedback`, { method: 'POST', body: { action: 'action_taken', actor: 'operador-p10', note: `Visita redirecionada para ${selected} (decisão ${row.id})` } });
      ensure(feedback.status === 201 && feedback.body.humanResponse.status === 'action_taken', `resposta ao alerta respondeu ${feedback.status}`);
      const outcome = await call(`/recommendations/decisions/${row.id}/outcome`, { method: 'POST', body: { outcome: 'completed' } });
      ensure(outcome.status === 200 && outcome.body.outcome === 'completed', `resultado respondeu ${outcome.status}`);
      return { decisionId: row.id, action: row.action, selected, reservedAfterDecision: true, alertResponse: feedback.body.humanResponse.status, outcome: outcome.body.outcome };
    });
  } finally {
    await call('/simulation/config', { method: 'PUT', body: { running: false } });
    await stream.close();
  }
  return { passed: stages.length === FLOW_STAGES.length && stages.every(item => item.passed), stages, chain };
}

// Latência de transporte dos eventos críticos (SLA-4): `recebimento no cliente − emittedAt`.
// A pintura na tela é medida pelo dashboard (requisitos-tempo.md); aqui fica a parte do backend.
async function measureCriticalEventLatency({ base, samples = 25, timeoutMs = 2500 }) {
  const call = createClient(base);
  await call('/simulation/config', { method: 'PUT', body: { running: false, arrivalProbability: 0, frequencyMs: 500, tickMinutes: 5, seed: 42 } });
  await call('/simulation/reset', { method: 'POST' });
  await call('/simulation/config', { method: 'PUT', body: { running: true } });
  const stream = await openEventStream(base);
  const gates = ['GATE_01', 'GATE_02', 'GATE_03', 'GATE_04', 'GATE_05'];
  const latencies = [];
  const failures = [];
  try {
    for (let index = 0; index < samples; index += 1) {
      const gateId = gates[index % gates.length];
      // Primeiro uma rodada de dock_down (uma por doca, sem repetir doca parada); depois picos de fila.
      const body = index < gates.length
        ? { type: 'dock_down', gateId, durationTicks: 2 }
        : { type: 'queue_surge', gateId, size: 1 };
      const eventType = body.type === 'dock_down' ? 'gate.unavailable' : 'queue.surge';
      const seen = stream.received.length;
      const response = await call('/simulation/stress', { method: 'POST', body });
      if (response.status !== 200) { failures.push(`${body.type} ${gateId} respondeu ${response.status}`); continue; }
      try {
        const frame = await waitFor(`${eventType} de ${gateId}`, async () => stream.received.slice(seen).find(item => isEventFrame(item) && item.data.eventType === eventType && item.data.gateId === gateId), { timeoutMs, intervalMs: 5 });
        latencies.push(eventLatencyMs(frame));
      } catch (error) {
        failures.push(error.message);
      }
    }
  } finally {
    await call('/simulation/config', { method: 'PUT', body: { running: false } });
    await stream.close();
  }
  const summary = summarizeLatency(latencies);
  return { summary, ...checkLatencyTarget(summary), requested: samples, failures, passed: failures.length === 0 && checkLatencyTarget(summary).passed };
}

const REST_PATHS = Object.freeze(['/simulation/gates', '/operations/state', '/risk/state', '/recommendations']);

// Latência das consultas REST que o dashboard repete (reconciliação a cada 5 s).
async function measureRestLatency({ base, rounds = 30, paths = REST_PATHS }) {
  const call = createClient(base);
  const result = {};
  for (const path of paths) {
    const samples = [];
    for (let round = 0; round < rounds; round += 1) {
      const response = await call(path);
      if (response.status !== 200) throw new Error(`GET ${path} respondeu ${response.status}`);
      samples.push(response.ms);
    }
    const summary = summarizeLatency(samples);
    result[path] = { summary, ...checkLatencyTarget(summary) };
  }
  return { byPath: result, passed: Object.values(result).every(item => item.passed), targetMs: LATENCY_TARGET_MS };
}

module.exports = {
  FLOW_STAGES,
  createClient,
  waitFor,
  openEventStream,
  runFullFlow,
  measureCriticalEventLatency,
  measureRestLatency,
};
