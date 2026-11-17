const simulation = require('./simulationService');
const { sourceHealth } = require('./operationalStateService');
const { parameters } = require('./riskParametersService');
const { REFERENCE_STRATEGY, assessReference } = require('./riskReferenceService');
const { createQueueStats, addQueueSample, describeQueueStats, queueThreshold, detectExtreme } = require('./riskGuardService');
const { FORECAST_CAUSE, createAlertTracker, alertCausesForBreach } = require('./riskAlertService');
const { runStrategy, validateAdapter } = require('./riskAdapterService');
const { appendRecord, getLogStatus } = require('./riskDecisionLogService');

// P6: liga as peças puras ao motor. A referência determinística é a autoridade sobre alertas
// e suspensão; uma estratégia externa roda só em paralelo, para comparação.
const WATCHDOG_MS = 30000;
const MAX_EPISODES = 50;
const MAX_ACTOR_LENGTH = 120;
const MAX_NOTE_LENGTH = 500;
const HUMAN_DECISION_OWNER = 'coordenacao-logistica';
// P7: resposta humana a um alerta. `dismissed` encerra a resposta; ação pode ser registrada mais de uma vez.
const FEEDBACK_ACTIONS = Object.freeze(['acknowledged', 'dismissed', 'action_taken']);
const FEEDBACK_TRANSITIONS = Object.freeze({
  none: FEEDBACK_ACTIONS,
  acknowledged: Object.freeze(['dismissed', 'action_taken']),
  action_taken: Object.freeze(['action_taken']),
  dismissed: Object.freeze([]),
});

const notificationListeners = new Set();
let monitor = createMonitorState();
let shadowAdapter = null;
let watchdog = null;

function createMonitorState() {
  return {
    tracker: createAlertTracker({ onChange: handleAlertChange }),
    queueStats: new Map(),
    signatures: new Map(),
    lastAssessmentRecordIds: new Map(),
    seenBreaches: new Set(),
    queueBreachOpen: new Set(),
    episode: null,
    episodes: [],
    episodeSequence: 0,
    lastFailureAt: null,
    contingency: { failures: 0, lastFailure: null },
  };
}

function notify(notification) {
  notificationListeners.forEach(listener => {
    try {
      listener(notification);
    } catch (error) {
      console.error('[risk] ouvinte falhou:', error.message);
    }
  });
}

function currentRun() {
  const { sessionId, tick, tickMinutes } = simulation.getRiskInputs();
  return { sessionId, tick, tickMinutes };
}

function handleAlertChange(event, alert) {
  const { sessionId, tick } = currentRun();
  appendRecord('alert', { sessionId, tick, gateId: alert.gateId, strategy: { ...REFERENCE_STRATEGY }, result: { event, alert } });
  notify({ type: `alert.${event}`, sessionId, tick, alert });
}

function describeTelemetry(raw, now, params) {
  const ageMs = Math.max(0, now - Date.parse(raw.lastTickAt));
  const ageMinutes = Number((ageMs / 60000).toFixed(2));
  // Em tempo real, não simulado: quando o motor para, o tempo simulado para junto.
  // A pausa pedida pelo operador não conta como perda de telemetria.
  if (raw.running && ageMinutes >= params.extreme.telemetryLossMinutes) return { status: 'lost', ageMinutes };
  return { status: sourceHealth(raw, now).status, ageMinutes };
}

function statsFor(gateId) {
  if (!monitor.queueStats.has(gateId)) monitor.queueStats.set(gateId, createQueueStats());
  return monitor.queueStats.get(gateId);
}

function buildContext(now, params = parameters) {
  const raw = simulation.getRiskInputs();
  const telemetry = describeTelemetry(raw, now, params);
  const sla = { ...raw.sla, stayMinutes: params.stayLimitMinutes };
  const gates = raw.gates.map(gate => ({
    gateId: gate.gateId,
    tick: raw.tick,
    tickMinutes: raw.tickMinutes,
    sla,
    measures: gate.measures,
    telemetry,
    history: { completedVisits: gate.completedVisits, ...describeQueueStats(statsFor(gate.gateId)) },
  }));
  return { raw, telemetry, gates };
}

const contextForExtreme = context => ({ gates: context.gates, telemetry: context.telemetry });

function recordAssessmentIfChanged(input, assessment, sessionId) {
  const signature = [assessment.status, assessment.level, assessment.confidence.band, assessment.primaryCause].join('|');
  if (monitor.signatures.get(input.gateId) === signature) return;
  monitor.signatures.set(input.gateId, signature);
  const record = appendRecord('assessment', {
    sessionId, tick: input.tick, gateId: input.gateId, strategy: { ...REFERENCE_STRATEGY }, input, result: assessment,
  });
  monitor.lastAssessmentRecordIds.set(input.gateId, record.recordId);
  runShadow(record, input, assessment);
}

// Falha ou demora da estratégia externa nunca afeta a referência nem o tick.
function runShadow(record, input, assessment) {
  if (!shadowAdapter) return;
  runStrategy(shadowAdapter, input).then(run => {
    appendRecord('shadow', {
      sessionId: record.sessionId, tick: record.tick, gateId: record.gateId, strategy: run.strategy,
      result: { ...run, decisionRecordId: record.recordId, referenceLevel: assessment.level },
    });
  }).catch(error => console.error('[risk] estratégia em paralelo falhou:', error.message));
}

function relevantAlerts(gateId, tick, tickMinutes, causes = null) {
  const graceMinutes = parameters.evaluation.falsePositiveGraceMinutes;
  return monitor.tracker.trackedAlerts().filter(alert => alert.gateId === gateId
    && (!causes || causes.includes(alert.cause)) && alert.openedAtTick <= tick
    && (alert.closedAtTick === null || (tick - alert.closedAtTick) * tickMinutes <= graceMinutes));
}

function settleAlert(alert, outcome, sessionId, tick) {
  alert.outcome = outcome;
  alert.outcomeAtTick = tick;
  appendRecord('alert_outcome', {
    sessionId, tick, gateId: alert.gateId, strategy: { ...REFERENCE_STRATEGY },
    result: { alertId: alert.alertId, cause: alert.cause, outcome, openedAtTick: alert.openedAtTick, closedAtTick: alert.closedAtTick,
      humanResponse: alert.humanResponse.status },
  });
}

// Antecedência do alerta de previsão do SLA-2 (P7): o primeiro ainda válido no gate.
function forecastLead(alerts, tick, tickMinutes) {
  const forecasts = alerts.filter(alert => alert.cause === FORECAST_CAUSE && alert.outcome !== 'false_positive');
  if (forecasts.length === 0) return { forecastLeadMinutes: null, forecastLeadWindow: null };
  const minutes = (tick - Math.min(...forecasts.map(alert => alert.openedAtTick))) * tickMinutes;
  const { minLeadMinutes, maxLeadMinutes } = parameters.evaluation.targets;
  const window = minutes > maxLeadMinutes ? 'too_early' : minutes < minLeadMinutes ? 'too_late' : 'in_window';
  return { forecastLeadMinutes: minutes, forecastLeadWindow: window };
}

function recordBreach({ sla, kind, gateId, visitId, sessionId, tick, tickMinutes }) {
  const key = `${gateId}:${kind}:${visitId}`;
  if (monitor.seenBreaches.has(key)) return;
  monitor.seenBreaches.add(key);
  const alerts = relevantAlerts(gateId, tick, tickMinutes);
  const ownAlerts = alerts.filter(alert => alertCausesForBreach(kind).includes(alert.cause)
    && alert.outcome !== 'false_positive');
  for (const alert of ownAlerts) {
    if (alert.outcome === 'pending') settleAlert(alert, 'confirmed', sessionId, tick);
  }
  // Falso negativo do SLA-2 considera qualquer alerta do gate, não só o de permanência:
  // a coordenação foi avisada com antecedência mesmo quando a causa principal era a fila.
  // Um alerta já julgado falso positivo não serve como aviso para um estouro posterior.
  const warningAlerts = alerts.filter(alert => alert.outcome !== 'false_positive');
  const firstOpenedAt = warningAlerts.length > 0 ? Math.min(...warningAlerts.map(alert => alert.openedAtTick)) : null;
  const alertLeadMinutes = firstOpenedAt === null ? null : (tick - firstOpenedAt) * tickMinutes;
  appendRecord('breach', {
    sessionId, tick, gateId,
    result: { sla, kind, visitId, alertLeadMinutes,
      ...(sla === 'SLA-2' && forecastLead(warningAlerts, tick, tickMinutes)),
      falseNegative: sla === 'SLA-2' && (alertLeadMinutes === null || alertLeadMinutes < parameters.evaluation.falseNegativeMinLeadMinutes) },
  });
}

function checkBreaches(gate, raw) {
  const { sessionId, tick, tickMinutes } = raw;
  const stayLimit = parameters.stayLimitMinutes;
  const context = { gateId: gate.gateId, sessionId, tick, tickMinutes };
  for (const visit of gate.activeVisits) {
    if (visit.status === 'queued' && visit.stayMinutes > raw.sla.waitMinutes) {
      recordBreach({ ...context, sla: 'SLA-1', kind: 'wait', visitId: visit.visitId });
    }
    if (visit.stayMinutes > stayLimit) {
      recordBreach({ ...context, sla: 'SLA-2', kind: 'stay', visitId: visit.visitId });
    }
  }
  // A fila acima do limite conta uma vez por episódio, não uma vez por tick.
  if (gate.measures.queueSize > raw.sla.maxQueueSize) {
    if (!monitor.queueBreachOpen.has(gate.gateId)) {
      monitor.queueBreachOpen.add(gate.gateId);
      recordBreach({ ...context, sla: 'SLA-1', kind: 'queue', visitId: `T${tick}` });
    }
  } else {
    monitor.queueBreachOpen.delete(gate.gateId);
  }
}

function recordFinishedVisits(finished, raw) {
  const { sessionId, tick, tickMinutes } = raw;
  for (const visit of finished) {
    const sla1Breached = visit.waitMinutes > raw.sla.waitMinutes;
    const sla2Breached = visit.stayMinutes > parameters.stayLimitMinutes;
    // O estouro pode acontecer no próprio tick em que a carga termina.
    if (sla1Breached) recordBreach({ sla: 'SLA-1', kind: 'wait', gateId: visit.gateId, visitId: visit.visitId, sessionId, tick, tickMinutes });
    if (sla2Breached) recordBreach({ sla: 'SLA-2', kind: 'stay', gateId: visit.gateId, visitId: visit.visitId, sessionId, tick, tickMinutes });
    appendRecord('visit_outcome', { sessionId, tick, gateId: visit.gateId, result: { ...visit, sla1Breached, sla2Breached } });
  }
}

// Falso positivo (limites-alertas.md, seção 2): sem estouro até o horário previsto + 15 min.
// O alerta de antecedência tem horário previsto; os demais ainda usam o fechamento (P6).
function settleExpiredAlerts({ sessionId, tick, tickMinutes }) {
  const graceMinutes = parameters.evaluation.falsePositiveGraceMinutes;
  for (const alert of monitor.tracker.trackedAlerts()) {
    if (alert.outcome !== 'pending') continue;
    const deadlineTick = alert.cause === FORECAST_CAUSE ? alert.forecast.predictedBreachTick : alert.closedAtTick;
    if (deadlineTick !== null && (tick - deadlineTick) * tickMinutes > graceMinutes) {
      settleAlert(alert, 'false_positive', sessionId, tick);
    }
  }
}

function sameCauses(a, b) {
  return JSON.stringify(a.map(cause => cause.code)) === JSON.stringify(b.map(cause => cause.code));
}

function openEpisode(extreme, context) {
  const { sessionId, tick } = context.raw;
  monitor.episodeSequence += 1;
  monitor.episode = {
    episodeId: `EXT-${sessionId.slice(0, 8)}-${String(monitor.episodeSequence).padStart(4, '0')}`,
    sessionId, status: 'open', causes: extreme.causes, openedAtTick: tick, closedAtTick: null,
    openedAt: new Date().toISOString(), closedAt: null,
    humanDecision: { status: 'pending', owner: HUMAN_DECISION_OWNER, decidedBy: null, decision: null, note: null, decidedAt: null },
  };
  monitor.episodes.push(monitor.episode);
  if (monitor.episodes.length > MAX_EPISODES) monitor.episodes.shift();
  // As entradas ficam registradas para análise e retreino (limites-alertas.md, seção 5).
  appendRecord('extreme', { sessionId, tick, strategy: { ...REFERENCE_STRATEGY }, input: context.gates,
    result: { event: 'opened', episode: structuredClone(monitor.episode) } });
  notify({ type: 'extreme.opened', sessionId, tick, episode: structuredClone(monitor.episode) });
}

function closeEpisode(context) {
  const { sessionId, tick } = context.raw;
  Object.assign(monitor.episode, { status: 'closed', closedAtTick: tick, closedAt: new Date().toISOString() });
  const episode = structuredClone(monitor.episode);
  monitor.episode = null;
  appendRecord('extreme', { sessionId, tick, strategy: { ...REFERENCE_STRATEGY }, result: { event: 'closed', episode } });
  notify({ type: 'extreme.closed', sessionId, tick, episode });
}

// O reset encerra a sessão: um episódio aberto não pode sumir do histórico sem desfecho.
function closeEpisodeOnReset() {
  if (!monitor.episode) return;
  const episode = { ...structuredClone(monitor.episode), status: 'closed', closedAt: new Date().toISOString() };
  appendRecord('extreme', { sessionId: episode.sessionId, tick: episode.openedAtTick, strategy: { ...REFERENCE_STRATEGY },
    result: { event: 'closed', reason: 'simulation_reset', episode } });
  notify({ type: 'extreme.closed', sessionId: episode.sessionId, reason: 'simulation_reset', episode });
}

function syncExtreme(context) {
  const extreme = detectExtreme(contextForExtreme(context));
  if (extreme.active && !monitor.episode) {
    openEpisode(extreme, context);
  } else if (extreme.active && !sameCauses(monitor.episode.causes, extreme.causes)) {
    monitor.episode.causes = extreme.causes;
    const { sessionId, tick } = context.raw;
    appendRecord('extreme', { sessionId, tick, strategy: { ...REFERENCE_STRATEGY }, input: context.gates,
      result: { event: 'updated', episode: structuredClone(monitor.episode) } });
    notify({ type: 'extreme.updated', sessionId, tick, episode: structuredClone(monitor.episode) });
  } else if (!extreme.active && monitor.episode) {
    closeEpisode(context);
  }
}

// A fila durante um pico fora do normal não entra na base: inflaria a média e o desvio
// justamente do cenário que eles devem detectar.
function sampleQueues(context) {
  for (const gate of context.gates) {
    const threshold = queueThreshold(gate.history, gate.sla.maxQueueSize);
    if (threshold === null || gate.measures.queueSize <= threshold) addQueueSample(statsFor(gate.gateId), gate.measures.queueSize);
  }
}

// Contingência (P7): a falha num gate não interrompe os outros. O gate fica sem previsão naquele
// tick, a contagem de persistência recomeça (nenhum alerta automático abre com dado quebrado) e a
// falha vai para o registro.
function recordContingency(stage, { sessionId, tick, gateId = null }, error) {
  const failure = { stage, gateId, tick, message: String(error?.message ?? error).slice(0, 200), at: new Date().toISOString() };
  monitor.lastFailureAt = failure.at;
  monitor.contingency.failures += 1;
  monitor.contingency.lastFailure = failure;
  console.error(`[risk] contingência em ${stage}${gateId ? ` (${gateId})` : ''}:`, failure.message);
  try {
    appendRecord('contingency', { sessionId, tick, gateId, strategy: { ...REFERENCE_STRATEGY }, result: failure });
  } catch (logError) {
    console.error('[risk] falha ao registrar contingência:', logError.message);
  }
}

const UNAVAILABLE_ASSESSMENT = Object.freeze({ alertAllowed: false, factors: null, prediction: null });

function assessGate(input, raw, forecastSuspended) {
  try {
    const assessment = assessReference(input);
    monitor.tracker.observe(input.gateId, assessment, raw.tick, raw.tickMinutes, { forecastSuspended });
    recordAssessmentIfChanged(input, assessment, raw.sessionId);
  } catch (error) {
    monitor.tracker.observe(input.gateId, UNAVAILABLE_ASSESSMENT, raw.tick, raw.tickMinutes);
    recordContingency('assessment', { sessionId: raw.sessionId, tick: raw.tick, gateId: input.gateId }, error);
  }
}

function handleTick({ finished }) {
  try {
    const context = buildContext(Date.now());
    const { raw } = context;
    // Cenário extremo fica fora do modelo: o alerta de antecedência não abre enquanto ele dura.
    // Se nem dá para saber se o cenário é extremo, vale o lado seguro: suspende.
    let forecastSuspended = true;
    try {
      forecastSuspended = detectExtreme(contextForExtreme(context)).active;
    } catch (error) {
      recordContingency('extreme_check', raw, error);
    }
    for (const input of context.gates) assessGate(input, raw, forecastSuspended);
    for (const gate of raw.gates) {
      try {
        checkBreaches(gate, raw);
      } catch (error) {
        recordContingency('breach_check', { sessionId: raw.sessionId, tick: raw.tick, gateId: gate.gateId }, error);
      }
    }
    recordFinishedVisits(finished, raw);
    settleExpiredAlerts(raw);
    syncExtreme(context);
    sampleQueues(context);
  } catch (error) {
    let run = { sessionId: 'unknown', tick: null };
    try {
      run = currentRun();
    } catch {
      // Sem como ler o motor, a contingência ainda fica registrada sem sessão.
    }
    recordContingency('tick', run, error);
  }
}

function handleSimulationEvent(event) {
  if (event.eventType === simulation.EVENT_TYPES.RESET) {
    closeEpisodeOnReset();
    monitor = createMonitorState();
    return;
  }
  // Telemetria genérica não movimenta a operação (P4): não pode abrir alerta crítico.
  if (event.scenario !== 'stress') return;
  const cause = event.eventType === simulation.EVENT_TYPES.QUEUE_SURGE ? 'queue'
    : event.eventType === simulation.EVENT_TYPES.GATE_UNAVAILABLE ? 'gate_unavailable' : null;
  if (!cause) return;
  try {
    const context = buildContext(Date.now());
    const input = context.gates.find(gate => gate.gateId === event.gateId);
    monitor.tracker.raiseCritical(event.gateId, cause, assessReference(input), context.raw.tick);
    syncExtreme(context);
  } catch (error) {
    monitor.lastFailureAt = new Date().toISOString();
    console.error('[risk] falha ao tratar evento crítico:', error);
  }
}

// O tick para justamente quando a telemetria se perde: esta verificação independe dele.
function syncRealtime(now = Date.now()) {
  syncExtreme(buildContext(now));
}

function getRiskState(now = Date.now(), params = parameters) {
  const context = buildContext(now, params);
  const extreme = detectExtreme(contextForExtreme(context), params);
  return {
    contractVersion: params.contractVersion,
    parametersVersion: params.parametersVersion,
    sessionId: context.raw.sessionId,
    tick: context.raw.tick,
    generatedAt: new Date(now).toISOString(),
    strategy: { ...REFERENCE_STRATEGY },
    shadowStrategy: shadowAdapter && { id: shadowAdapter.strategyId, version: shadowAdapter.strategyVersion },
    telemetry: context.telemetry,
    gates: context.gates.map(input => ({
      ...assessReference(input, params),
      history: input.history,
      lastAssessmentRecordId: monitor.lastAssessmentRecordIds.get(input.gateId) ?? null,
    })),
    alerts: { open: monitor.tracker.openAlerts(), recentlyClosed: monitor.tracker.closedAlerts().slice(-20) },
    extreme: { ...extreme, episode: monitor.episode && structuredClone(monitor.episode) },
    recommendations: { suspended: extreme.active, requiresHumanDecision: extreme.active },
    monitor: { lastFailureAt: monitor.lastFailureAt, contingency: structuredClone(monitor.contingency), log: getLogStatus() },
  };
}

// Calculada na hora, sem efeito colateral: a suspensão vale mesmo antes de o episódio ser aberto.
function getRecommendationSuspension(now = Date.now(), params = parameters) {
  const context = buildContext(now, params);
  const extreme = detectExtreme(contextForExtreme(context), params);
  return {
    active: extreme.active,
    causes: extreme.causes,
    episodeId: extreme.active ? monitor.episode?.episodeId ?? null : null,
    humanDecision: extreme.active ? monitor.episode?.humanDecision.status ?? 'pending' : null,
  };
}

function recordHumanDecision(episodeId, payload) {
  const errors = [];
  const allowed = ['decidedBy', 'decision', 'note'];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw simulation.httpError(400, 'Decisão inválida', ['o corpo deve ser um objeto JSON']);
  }
  for (const field of Object.keys(payload)) if (!allowed.includes(field)) errors.push(`campo desconhecido: ${field}`);
  const { decidedBy, decision, note = null } = payload;
  const isShortText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
  if (!isShortText(decidedBy, MAX_ACTOR_LENGTH)) errors.push(`decidedBy deve ter de 1 a ${MAX_ACTOR_LENGTH} caracteres`);
  if (!isShortText(decision, MAX_NOTE_LENGTH)) errors.push(`decision deve ter de 1 a ${MAX_NOTE_LENGTH} caracteres`);
  if (note !== null && !isShortText(note, MAX_NOTE_LENGTH)) errors.push(`note deve ter de 1 a ${MAX_NOTE_LENGTH} caracteres`);
  if (errors.length > 0) throw simulation.httpError(400, 'Decisão inválida', errors);

  const episode = monitor.episodes.find(item => item.episodeId === episodeId);
  if (!episode) throw simulation.httpError(404, 'Episódio não encontrado');
  if (episode.humanDecision.status !== 'pending') throw simulation.httpError(409, 'Decisão já registrada para este episódio');

  const { sessionId, tick } = currentRun();
  Object.assign(episode.humanDecision, { status: 'recorded', decidedBy, decision, note, decidedAt: new Date().toISOString() });
  appendRecord('human_decision', { sessionId, tick, result: { episodeId, ...episode.humanDecision } });
  return structuredClone(episode);
}

function findAlert(alertId) {
  const alert = monitor.tracker.trackedAlerts().find(item => item.alertId === alertId);
  if (!alert) throw simulation.httpError(404, 'Alerta não encontrado');
  return alert;
}

function getAlert(alertId) {
  return structuredClone(findAlert(alertId));
}

// P7: reconhecimento, descarte ou ação humana sobre um alerta. O desfecho (confirmado ou falso
// positivo) é anotado depois pelo monitor, e o resumo cruza os dois em GET /risk/comparison.
function recordAlertFeedback(alertId, payload) {
  const errors = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw simulation.httpError(400, 'Resposta inválida', ['o corpo deve ser um objeto JSON']);
  }
  for (const field of Object.keys(payload)) if (!['action', 'actor', 'note'].includes(field)) errors.push(`campo desconhecido: ${field}`);
  const { action, actor, note = null } = payload;
  const isShortText = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
  if (!FEEDBACK_ACTIONS.includes(action)) errors.push(`action deve ser um de: ${FEEDBACK_ACTIONS.join(', ')}`);
  if (!isShortText(actor, MAX_ACTOR_LENGTH)) errors.push(`actor deve ter de 1 a ${MAX_ACTOR_LENGTH} caracteres`);
  if (note !== null && !isShortText(note, MAX_NOTE_LENGTH)) errors.push(`note deve ter de 1 a ${MAX_NOTE_LENGTH} caracteres`);
  if (action === 'action_taken' && note === null) errors.push('note é obrigatório em action_taken: descreva a ação');
  if (errors.length > 0) throw simulation.httpError(400, 'Resposta inválida', errors);

  const alert = findAlert(alertId);
  const current = alert.humanResponse.status;
  if (!FEEDBACK_TRANSITIONS[current].includes(action)) {
    throw simulation.httpError(409, `Resposta ${action} não permitida após ${current}`);
  }
  const { sessionId, tick } = currentRun();
  const entry = { action, actor, note, tick, recordedAt: new Date().toISOString(),
    alertStatus: alert.status, outcomeAtResponse: alert.outcome };
  alert.humanResponse.status = action;
  alert.humanResponse.entries.push(entry);
  appendRecord('alert_feedback', { sessionId, tick, gateId: alert.gateId, strategy: { ...REFERENCE_STRATEGY },
    result: { alertId, cause: alert.cause, ...entry } });
  notify({ type: 'alert.feedback', sessionId, tick, alert: structuredClone(alert) });
  return structuredClone(alert);
}

function setShadowAdapter(adapter) {
  if (adapter !== null) {
    const errors = validateAdapter(adapter);
    if (errors.length > 0) throw new Error(`Adaptador inválido: ${errors.join('; ')}`);
  }
  shadowAdapter = adapter;
}

function subscribeRiskNotifications(listener) {
  notificationListeners.add(listener);
  return () => notificationListeners.delete(listener);
}

function startRiskMonitor() {
  if (watchdog) return;
  watchdog = setInterval(() => {
    try {
      syncRealtime();
    } catch (error) {
      monitor.lastFailureAt = new Date().toISOString();
      console.error('[risk] falha na verificação de telemetria:', error);
    }
  }, WATCHDOG_MS);
  watchdog.unref();
}

function stopRiskMonitor() {
  clearInterval(watchdog);
  watchdog = null;
}

simulation.subscribe(handleSimulationEvent);
simulation.onTick(handleTick);

module.exports = {
  FEEDBACK_ACTIONS,
  getAlert,
  recordAlertFeedback,
  getRiskState,
  getRecommendationSuspension,
  recordHumanDecision,
  setShadowAdapter,
  subscribeRiskNotifications,
  syncRealtime,
  startRiskMonitor,
  stopRiskMonitor,
};
