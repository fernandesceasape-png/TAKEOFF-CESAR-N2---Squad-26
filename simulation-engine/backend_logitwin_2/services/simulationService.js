const { buildCargoCatalog } = require('./cargoCatalogService');
const { calculateHandlingTicks } = require('./handlingTimeService');
const { validateEvent } = require('../validation/events');
const { CONTRACT_VERSION, isTimestamp } = require('../validation/primitives');
const { DEFAULT_SLA, classifyRisk } = require("./riskService");
const { loadPersistedEvents, persistEvent } = require("./storageService");
const { registerRejectedTelemetry, registerDuplicateTelemetry, registerInvalidEvent } = require('./dataIssueService');
const { randomUUID } = require('node:crypto');


const MAX_BUFFERED_EVENTS = 2000;
const LOADING_BASE_MINUTES = 10;
const LOADING_MINUTES_PER_TON = 0.8;

const EVENT_TYPES = Object.freeze({
  RESET: "simulation.reset",
  ARRIVAL: "gate.arrival",
  LOADING_STARTED: "gate.loading_started",
  LOADING_FINISHED: "gate.loading_finished",
  GATE_UNAVAILABLE: "gate.unavailable",
  GATE_RESTORED: "gate.restored",
  QUEUE_SURGE: "queue.surge",
  TELEMETRY: "telemetry.ingested",
});



const DEFAULT_CONFIG = Object.freeze({
  running: true,
  frequencyMs: 1000,
  tickMinutes: 5,
  arrivalProbability: 0.3,
  slaWaitMinutes: DEFAULT_SLA.waitMinutes,
  maxQueueSize: DEFAULT_SLA.maxQueueSize,
  seed: 42,
});

const CONFIG_LIMITS = Object.freeze({
  frequencyMs: { min: 250, max: 60000, integer: true },
  tickMinutes: { min: 1, max: 60, integer: true },
  arrivalProbability: { min: 0, max: 1, integer: false },
  slaWaitMinutes: { min: 1, max: 1440, integer: true },
  maxQueueSize: { min: 1, max: 100, integer: true },
  seed: { min: 0, max: 4294967295, integer: true },
});

const STRESS_TYPES = Object.freeze({
  QUEUE_SURGE: "queue_surge",
  DOCK_DOWN: "dock_down",
});

const STRESS_LIMITS = Object.freeze({
  size: { min: 1, max: 50, fallback: 8 },
  durationTicks: { min: 1, max: 1000, fallback: 20 },
});

const CARGO_CATALOG = buildCargoCatalog();
const GATE_IDS = [...new Set(CARGO_CATALOG.map(cargo => cargo.gateId))].sort();

const config = { ...DEFAULT_CONFIG };
const state = createState(config.seed);
let timer = null;
let unsubscribeLog = null;
const subscribers = new Set();
const tickListeners = new Set();

function createRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let mixed = value;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

function createState(seed) {
  return {
    sessionId: randomUUID(),
    revision: 0,
    lastEventAt: null,
    lastEmittedAt: null,
    lastTickAt: new Date().toISOString(),
    error: null,
    failures: {},
    completedDeliveryIds: new Set(),
    unmappedTelemetry: null,
    finishedThisTick: [],
    tick: 0,
    tickAt: new Date(),
    sequence: 0,
    visitSequence: 0,
    random: createRandom(seed),
    events: [],
    gates: new Map(GATE_IDS.map(gateId => [gateId, createGate(gateId)])),
  };
}

function createGate(gateId) {
  return { gateId, available: true, unavailableUntilTick: null, queue: [], loading: null, completedVisits: 0 };
}

function currentSla() {
  return { waitMinutes: config.slaWaitMinutes, maxQueueSize: config.maxQueueSize };
}

function measureGate(gate) {
  const head = gate.queue[0];
  return {
    longestWaitMinutes: head ? (state.tick - head.arrivedAtTick) * config.tickMinutes : 0,
    queueSize: gate.queue.length,
    gateAvailable: gate.available,
  };
}

function pickCargoFields(cargo) {
  return {
    unitId: cargo?.unitId ?? null,
    orderId: cargo?.orderId ?? null,
    deliveryId: cargo?.deliveryId ?? null,
    containerId: cargo?.containerId ?? null,
    material: cargo?.material ?? null,
    weight: cargo?.weight ?? null,
    weightUnit: cargo?.weightUnit ?? null,
  };
}

function emit(eventType, gate, { visit = null, scenario = "normal", details = null, customId = null, customOccurredAt = null, payloadInput = null, beforePublish = null } = {}) {
  const sequence = state.sequence + 1;
  const risk = gate ? classifyRisk(measureGate(gate), currentSla()) : null;
  const now = new Date().toISOString();
  const occurredAt = customOccurredAt || state.tickAt.toISOString();

  const event = {
    contractVersion: CONTRACT_VERSION,
    eventId: customId || `EVT-${String(sequence).padStart(6, "0")}`,
    sequence,
    eventType,

    // Campos planos exigidos pelo validador do P2
    occurredAt,
    emittedAt: now,
    gateId: gate?.gateId ?? null,
    visitId: visit?.visitId ?? null,
    ...pickCargoFields(visit?.cargo),
    queueSize: gate ? gate.queue.length : null,
    waitMinutes: visit?.waitMinutes ?? null,
    riskLevel: risk?.level ?? null,
    riskScore: risk?.score ?? null,
    scenario,
    details: details ?? payloadInput ?? null,

    // Blocos extras da P3: podem continuar existindo
    timestamps: {
      occurredAt,
      ingestedAt: now,
      emittedAt: now,
    },
    eventData: {
      gateId: gate?.gateId ?? null,
      visitId: visit?.visitId ?? null,
      ...pickCargoFields(visit?.cargo),
      scenario,
      details: details ?? payloadInput ?? null,
    },
    processingResult: {
      queueSize: gate ? gate.queue.length : null,
      waitMinutes: visit?.waitMinutes ?? null,
      riskLevel: risk?.level ?? null,
      riskScore: risk?.score ?? null,
      gateStatus: gate?.available ? "available" : "unavailable",
      processedSuccessfully: true,
    },
  };

  // O validador do P2 não aceita scenario "telemetry"; valida só a simulação
  if (scenario !== "telemetry") {
    const violations = validateEvent(event);
    if (violations.length) {
      registerInvalidEvent(event, violations);
      throw new Error(`Evento inválido: ${JSON.stringify(violations)}`);
    }
  }

  // Telemetria só entra na memória/SSE após a confirmação da persistência.
  if (beforePublish) beforePublish(event);
  state.sequence = sequence;
  state.revision += 1;
  if (scenario === 'telemetry') {
    // A ingestão P3 guarda eventos genéricos, sem visita/carga suficiente para mover a operação.
    state.unmappedTelemetry = { eventId: event.eventId, occurredAt, receivedAt: now };
  } else {
    state.lastEventAt = occurredAt;
    state.lastEmittedAt = now;
  }
  state.events.push(event);
  state.events.sort((a, b) => new Date(a.occurredAt || a.timestamps?.occurredAt || 0) - new Date(b.occurredAt || b.timestamps?.occurredAt || 0));

  if (state.events.length > MAX_BUFFERED_EVENTS) {
    state.events = state.events.slice(-MAX_BUFFERED_EVENTS);
  }

  subscribers.forEach(listener => {
    try {
      listener(event);
    } catch (error) {
      console.error("[simulation] listener falhou:", error.message);
    }
  });

  return event;
}

function ingestTelemetryEvent(payload) {
  try {
    return ingestValidatedTelemetry(payload);
  } catch (error) {
    if (error.status === 400) {
      recordSourceFailure('validation');
      registerRejectedTelemetry(payload, error.details);
    }
    throw error;
  }
}

function recordSourceFailure(kind) {
  const messages = {
    validation: 'Telemetria rejeitada: dados de entrada inválidos.',
    persistence: 'Falha no armazenamento da telemetria; a ingestão não foi confirmada.',
    simulation: 'Falha no processamento do simulador; houve estado possivelmente incompleto.',
  };
  if (!Object.hasOwn(messages, kind)) return;
  // Um registro por categoria, sem payload, caminhos ou detalhes internos. Retenção na sessão.
  state.failures[kind] = { kind, message: messages[kind],
    count: Math.min((state.failures[kind]?.count ?? 0) + 1, Number.MAX_SAFE_INTEGER),
    lastAt: new Date().toISOString() };
  state.revision += 1;
}

function accessTelemetryStorage(operation) {
  try { return operation(); } catch (error) {
    recordSourceFailure('persistence');
    console.error('[storage] falha na ingestão:', error);
    throw httpError(503, 'Armazenamento de telemetria indisponível');
  }
}

function ingestValidatedTelemetry(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw httpError(400, "Payload inválido", ["O corpo da requisição deve ser um objeto JSON"]);
  }

  const errors = [];
  const { eventId, eventType, gateId, occurredAt, details } = payload;

  if (!eventType || typeof eventType !== "string" || !Object.values(EVENT_TYPES).includes(eventType)) {
    errors.push(`eventType é obrigatório e deve ser um de: ${Object.values(EVENT_TYPES).join(", ")}`);
  }

  if (occurredAt !== undefined && !isTimestamp(occurredAt)) {
    errors.push("occurredAt deve ser um timestamp ISO UTC válido com milissegundos");
  }

  if (!gateId || !GATE_IDS.includes(gateId)) {
    errors.push(`gateId é obrigatório e deve ser um de: ${GATE_IDS.join(", ")}`);
  }

  if (errors.length > 0) {
    throw httpError(400, "Dados de telemetria inválidos", errors);
  }

  // Idempotência robusta: verifica se o eventId já existe na memória ou no armazenamento persistido
  if (eventId) {
    const existing =
      state.events.find(e => e.eventId === eventId) ||
      accessTelemetryStorage(loadPersistedEvents).find(e => e.eventId === eventId);

    if (existing) {
      registerDuplicateTelemetry(eventId);
      return { event: existing, duplicated: true };
    }
  }

  const gate = state.gates.get(gateId);
  const event = emit(eventType || EVENT_TYPES.TELEMETRY, gate, {
    scenario: "telemetry",
    payloadInput: details || payload,
    customId: eventId || null,
    customOccurredAt: occurredAt || new Date().toISOString(),
    beforePublish: event => accessTelemetryStorage(() => persistEvent(event)),
  });

  return { event, duplicated: false };
}

function registerArrival(gate, cargo, scenario) {
  state.visitSequence += 1;
  const visit = {
    visitId: `VIS-${String(state.visitSequence).padStart(6, "0")}`,
    cargo,
    scenario,
    arrivedAtTick: state.tick,
    waitMinutes: 0,
  };

  gate.queue.push(visit);
  emit(EVENT_TYPES.ARRIVAL, gate, { visit, scenario });
}

function pickRandomCargo(candidates) {
  return candidates[Math.floor(state.random() * candidates.length)];
}

function loadingTicksFor(cargo) {
  return calculateHandlingTicks(cargo.weight, cargo.weightUnit, config.tickMinutes);
}

function startLoading(gate) {
  const visit = gate.queue.shift();
  visit.waitMinutes = (state.tick - visit.arrivedAtTick) * config.tickMinutes;
  gate.loading = { visit, remainingTicks: loadingTicksFor(visit.cargo) };
  emit(EVENT_TYPES.LOADING_STARTED, gate, { visit, scenario: visit.scenario });
}

function finishLoading(gate) {
  const { visit } = gate.loading;
  gate.loading = null;
  state.completedDeliveryIds.add(visit.cargo.deliveryId);
  gate.completedVisits += 1;
  state.finishedThisTick.push({
    visitId: visit.visitId, gateId: gate.gateId, deliveryId: visit.cargo.deliveryId,
    waitMinutes: visit.waitMinutes, stayMinutes: (state.tick - visit.arrivedAtTick) * config.tickMinutes,
  });
  emit(EVENT_TYPES.LOADING_FINISHED, gate, { visit, scenario: visit.scenario });
}

function advanceGate(gate) {
  if (!gate.available) return;

  if (gate.loading) {
    gate.loading.remainingTicks -= 1;
    if (gate.loading.remainingTicks <= 0) finishLoading(gate);
  }

  if (!gate.loading && gate.queue.length > 0) startLoading(gate);
}

function restoreGates() {
  state.gates.forEach(gate => {
    if (gate.available || state.tick < gate.unavailableUntilTick) return;
    gate.available = true;
    gate.unavailableUntilTick = null;
    emit(EVENT_TYPES.GATE_RESTORED, gate, { scenario: "stress" });
  });
}

function generateArrival() {
  if (CARGO_CATALOG.length === 0) return;
  if (state.random() >= config.arrivalProbability) return;
  const cargo = pickRandomCargo(CARGO_CATALOG);
  registerArrival(state.gates.get(cargo.gateId), cargo, "normal");
}

function runTick() {
  state.tick += 1;
  state.revision += 1;
  state.tickAt = new Date();
  state.finishedThisTick = [];

  restoreGates();
  generateArrival();
  state.gates.forEach(advanceGate);
  state.lastTickAt = new Date().toISOString();
  state.error = null;
}

function runTickSafely() {
  try {
    runTick();
  } catch (error) {
    state.error = 'Falha no processamento do simulador; o estado pode estar incompleto.';
    recordSourceFailure('simulation');
    console.error("[simulation] falha no tick:", error);
    return;
  }
  notifyTick();
}

function notifyTick() {
  const finished = state.finishedThisTick.map(visit => ({ ...visit }));
  tickListeners.forEach(listener => {
    try {
      listener({ tick: state.tick, finished });
    } catch (error) {
      console.error("[simulation] ouvinte do tick falhou:", error.message);
    }
  });
}

function schedule() {
  clearTimeout(timer);
  timer = null;
  if (!config.running) return;

  timer = setTimeout(() => {
    runTickSafely();
    schedule();
  }, config.frequencyMs);
}

// Avança ticks de forma síncrona, com o motor parado: usado pelos cenários de aceite e pela
// comparação de estratégias (P7), para rodar a mesma seed sem depender de timer.
function runTicks(count) {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('count deve ser um inteiro positivo');
  if (config.running) throw new Error('pare o motor antes de avançar ticks manualmente');
  // Durante o passo o motor conta como ligado, como num tick do timer; nenhum timer é agendado.
  config.running = true;
  try {
    for (let i = 0; i < count; i += 1) runTickSafely();
  } finally {
    config.running = false;
  }
  return state.tick;
}

function logEvent(event) {
  const gId = event.eventData?.gateId ?? event.gateId ?? "-";
  const eType = event.eventType ?? "-";
  const rLevel = event.processingResult?.riskLevel ?? event.riskLevel ?? "-";
  console.log(`[simulation] ${event.eventId} ${eType} gate=${gId} risco=${rLevel}`);
}

function startSimulation() {
  if (!unsubscribeLog && process.env.SIMULATION_LOG !== "false") {
    unsubscribeLog = subscribe(logEvent);
  }
  schedule();
}

function stopSimulation() {
  clearTimeout(timer);
  timer = null;
  unsubscribeLog?.();
  unsubscribeLog = null;
}

function subscribe(listener) {
  subscribers.add(listener);
  return () => subscribers.delete(listener);
}

function onTick(listener) {
  tickListeners.add(listener);
  return () => tickListeners.delete(listener);
}

function httpError(status, message, details) {
  const error = new Error(message);
  error.status = status;
  if (details) error.details = details;
  return error;
}

function getConfig() {
  return { ...config };
}

function validateConfigPatch(patch) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    return ["o corpo deve ser um objeto JSON"];
  }

  const errors = [];
  Object.entries(patch).forEach(([field, value]) => {
    if (field === "running") {
      if (typeof value !== "boolean") errors.push("running deve ser true ou false");
      return;
    }

    const limits = Object.hasOwn(CONFIG_LIMITS, field) ? CONFIG_LIMITS[field] : null;
    if (!limits) {
      errors.push(`campo desconhecido: ${field}`);
      return;
    }

    const isNumber = typeof value === "number" && Number.isFinite(value);
    const hasRightType = isNumber && (!limits.integer || Number.isInteger(value));
    if (!hasRightType || value < limits.min || value > limits.max) {
      const kind = limits.integer ? "um inteiro" : "um número";
      errors.push(`${field} deve ser ${kind} entre ${limits.min} e ${limits.max}`);
    }
  });
  return errors;
}

function updateConfig(patch) {
  const errors = validateConfigPatch(patch);
  if (errors.length > 0) throw httpError(400, "Configuração inválida", errors);

  Object.assign(config, patch);
  state.revision += 1;
  if (patch.running === true) state.lastTickAt = new Date().toISOString();
  schedule();
  return getConfig();
}

function matchesFilters(event, { gateId, eventType } = {}) {
  const eGateId = event.eventData?.gateId ?? event.gateId;
  return (!gateId || eGateId === gateId) && (!eventType || event.eventType === eventType);
}

function listEvents({ after = 0, limit = 50, gateId, eventType } = {}) {
  const cursor = after > state.sequence ? 0 : after;
  const matches = state.events.filter(
    event => event.sequence > cursor && matchesFilters(event, { gateId, eventType })
  );

  const truncated = matches.length > limit;
  const value = cursor > 0 ? matches.slice(0, limit) : matches.slice(-limit);
  const nextAfter = cursor > 0 && truncated ? value.at(-1).sequence : state.sequence;

  return { value, count: value.length, nextAfter };
}

function injectQueueSurge(gate, size) {
  const candidates = CARGO_CATALOG.filter(cargo => cargo.gateId === gate.gateId);

  for (let i = 0; i < size; i += 1) {
    registerArrival(gate, pickRandomCargo(candidates), "stress");
  }

  return emit(EVENT_TYPES.QUEUE_SURGE, gate, {
    scenario: "stress",
    details: { injectedCount: size },
  });
}

function takeGateDown(gate, durationTicks) {
  if (!gate.available) {
    throw httpError(409, `${gate.gateId} já está indisponível`);
  }

  gate.available = false;
  gate.unavailableUntilTick = state.tick + durationTicks;

  return emit(EVENT_TYPES.GATE_UNAVAILABLE, gate, {
    scenario: "stress",
    details: { durationTicks },
  });
}

function readStressNumber(input, field, errors) {
  const { min, max, fallback } = STRESS_LIMITS[field];
  const value = input[field] === undefined ? fallback : input[field];
  if (!Number.isInteger(value) || value < min || value > max) {
    errors.push(`${field} deve ser um inteiro entre ${min} e ${max}`);
  }
  return value;
}

function triggerStress(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw httpError(400, "Estresse inválido", ["o corpo deve ser um objeto JSON"]);
  }

  const { type, gateId } = input;
  const errors = [];

  const allowed = ['type', 'gateId', type === STRESS_TYPES.QUEUE_SURGE ? 'size' : 'durationTicks'];
  for (const field of Object.keys(input)) if (!allowed.includes(field)) errors.push(`campo desconhecido: ${field}`);

  if (!Object.values(STRESS_TYPES).includes(type)) {
    errors.push(`type deve ser um de: ${Object.values(STRESS_TYPES).join(", ")}`);
  }
  if (!GATE_IDS.includes(gateId)) {
    errors.push(`gateId deve ser um de: ${GATE_IDS.join(", ")}`);
  }

  const size = type === STRESS_TYPES.QUEUE_SURGE ? readStressNumber(input, "size", errors) : null;
  const durationTicks = type === STRESS_TYPES.DOCK_DOWN ? readStressNumber(input, "durationTicks", errors) : null;

  if (errors.length > 0) throw httpError(400, "Estresse inválido", errors);

  const gate = state.gates.get(gateId);
  state.tickAt = new Date();

  return type === STRESS_TYPES.QUEUE_SURGE
    ? injectQueueSurge(gate, size)
    : takeGateDown(gate, durationTicks);
}

function resetSimulation() {
  Object.assign(state, createState(config.seed));
  emit(EVENT_TYPES.RESET, null, { details: { seed: config.seed } });
  schedule();
  return { seed: config.seed, tick: state.tick, sequence: state.sequence };
}

function describeGate(gate) {
  const measures = measureGate(gate);
  const risk = classifyRisk(measures, currentSla());

  return {
    gateId: gate.gateId,
    status: gate.available ? "available" : "unavailable",
    unavailableTicksLeft: gate.available ? 0 : gate.unavailableUntilTick - state.tick,
    queueSize: measures.queueSize,
    longestWaitMinutes: measures.longestWaitMinutes,
    loadingDeliveryId: gate.loading?.visit.cargo.deliveryId ?? null,
    riskLevel: risk.level,
    riskScore: risk.score,
  };
}

function getGatesSnapshot() {
  return {
    generatedAt: new Date().toISOString(),
    tick: state.tick,
    running: config.running,
    gates: [...state.gates.values()].map(describeGate),
  };
}

function getOperationalBasis() {
  const visits = [];
  for (const gate of state.gates.values()) {
    const describeVisit = (visit, status) => ({
      visitId: visit.visitId, ...visit.cargo, status,
      waitMinutes: status === 'queued'
        ? (state.tick - visit.arrivedAtTick) * config.tickMinutes : visit.waitMinutes,
    });
    visits.push(...gate.queue.map(visit => describeVisit(visit, 'queued')));
    if (gate.loading) visits.push(describeVisit(gate.loading.visit, 'loading'));
  }
  return {
    ...getGatesSnapshot(), sessionId: state.sessionId, revision: state.revision,
    sequence: state.sequence, lastEventAt: state.lastEventAt, lastEmittedAt: state.lastEmittedAt,
    lastTickAt: state.lastTickAt, error: state.error, config: getConfig(),
    unmappedTelemetry: state.unmappedTelemetry && { ...state.unmappedTelemetry },
    failures: Object.values(state.failures).map(failure => ({ ...failure })),
    catalog: CARGO_CATALOG.map(cargo => ({ ...cargo })), visits,
    completedDeliveryIds: [...state.completedDeliveryIds],
  };
}

// Permanência projetada (SLA-2) da carga em operação e da próxima da fila: o tempo já
// decorrido mais o que falta, pela fórmula de descarga. null se o peso não permitir o cálculo.
// Devolve também o tempo já decorrido da visita que define a projeção: é ele que permite
// prever quando o SLA-2 estoura (prazo menos o decorrido).
function projectStay(gate) {
  const elapsed = visit => (state.tick - visit.arrivedAtTick) * config.tickMinutes;
  const remaining = gate.loading ? gate.loading.remainingTicks * config.tickMinutes : 0;
  const projections = [];
  if (gate.loading) {
    const elapsedMinutes = elapsed(gate.loading.visit);
    projections.push({ minutes: elapsedMinutes + remaining, elapsedMinutes });
  }
  try {
    if (gate.queue[0]) {
      const elapsedMinutes = elapsed(gate.queue[0]);
      projections.push({ minutes: elapsedMinutes + remaining + loadingTicksFor(gate.queue[0].cargo) * config.tickMinutes, elapsedMinutes });
    }
  } catch {
    return { projectedStayMinutes: null, projectedStayElapsedMinutes: null };
  }
  if (projections.length === 0) return { projectedStayMinutes: 0, projectedStayElapsedMinutes: null };
  const worst = projections.reduce((current, candidate) => (candidate.minutes > current.minutes ? candidate : current));
  return { projectedStayMinutes: worst.minutes, projectedStayElapsedMinutes: worst.elapsedMinutes };
}

// P7: permanência prevista de cada visita ativa, simulando a fila em ordem (FIFO) com a mesma
// regra do tick: a doca fora não processa até `unavailableUntilTick`, a carga em operação
// termina quando os ticks restantes chegam a zero e a próxima começa no mesmo tick. Chegadas
// novas entram no fim da fila e não mudam o horário das visitas que já estão no gate.
// null se o peso de alguma carga não permitir o cálculo.
function forecastStays(gate) {
  try {
    const entries = [];
    let loading = gate.loading ? { visit: gate.loading.visit, remaining: gate.loading.remainingTicks } : null;
    const queue = gate.queue.map(visit => ({ visit, ticks: loadingTicksFor(visit.cargo) }));
    const downUntil = gate.available ? null : gate.unavailableUntilTick;
    const limit = (downUntil ?? state.tick) + queue.reduce((sum, item) => sum + item.ticks, 0) + (loading?.remaining ?? 0) + 2;
    for (let tick = state.tick + 1; (loading || queue.length > 0) && tick <= limit; tick += 1) {
      if (downUntil !== null && tick < downUntil) continue;
      if (loading) {
        loading.remaining -= 1;
        if (loading.remaining <= 0) {
          entries.push({ visit: loading.visit, finishTick: tick });
          loading = null;
        }
      }
      if (!loading && queue.length > 0) {
        const next = queue.shift();
        loading = { visit: next.visit, remaining: next.ticks };
      }
    }
    return entries.map(({ visit, finishTick }) => ({
      elapsedMinutes: (state.tick - visit.arrivedAtTick) * config.tickMinutes,
      projectedStayMinutes: (finishTick - visit.arrivedAtTick) * config.tickMinutes,
    }));
  } catch {
    return null;
  }
}

function getRiskInputs() {
  return {
    sessionId: state.sessionId,
    tick: state.tick,
    tickMinutes: config.tickMinutes,
    running: config.running,
    frequencyMs: config.frequencyMs,
    error: state.error,
    lastTickAt: state.lastTickAt,
    sla: currentSla(),
    gates: [...state.gates.values()].map(gate => ({
      gateId: gate.gateId,
      completedVisits: gate.completedVisits,
      measures: { ...measureGate(gate), ...projectStay(gate), stayForecast: forecastStays(gate) },
      activeVisits: [
        ...gate.queue.map(visit => ({ visit, status: 'queued' })),
        ...(gate.loading ? [{ visit: gate.loading.visit, status: 'loading' }] : []),
      ].map(({ visit, status }) => ({
        visitId: visit.visitId, status,
        stayMinutes: (state.tick - visit.arrivedAtTick) * config.tickMinutes,
      })),
    })),
  };
}

module.exports = {
  EVENT_TYPES,
  GATE_IDS,
  startSimulation,
  stopSimulation,
  subscribe,
  onTick,
  httpError,
  getConfig,
  updateConfig,
  matchesFilters,
  listEvents,
  ingestTelemetryEvent,
  recordSourceFailure,
  triggerStress,
  resetSimulation,
  runTicks,
  getGatesSnapshot,
  getOperationalBasis,
  getRiskInputs,
};
