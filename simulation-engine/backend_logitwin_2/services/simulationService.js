const { buildCargoCatalog } = require('./cargoCatalogService');
const { calculateHandlingTicks } = require('./handlingTimeService');
const { EVENT_TYPES, validateEvent } = require('../validation/events');
const { CONTRACT_VERSION } = require('../validation/primitives');
const { DEFAULT_SLA, classifyRisk } = require("./riskService");
const { loadPersistedEvents, persistEvent, saveAllEvents } = require("./storageService");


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

// mulberry32: gerador pseudoaleatório pequeno e determinístico a partir da seed
function buildCargoCatalog() {
  const { vbak_header, lips_items, vekp_units } = data.sap_data_dump;
  const orderById = new Map(vbak_header.map(order => [order.vbeln, order]));
  const containerByDelivery = new Map(vekp_units.map(unit => [unit.vbeln_delivery, unit]));

  return lips_items
    .filter(item => orderById.has(item.vgbel_order))
    .map(item => ({
      gateId: orderById.get(item.vgbel_order).vstel,
      unitId: item.werks,
      orderId: item.vgbel_order,
      deliveryId: item.vbeln_delivery,
      containerId: containerByDelivery.get(item.vbeln_delivery)?.exidv ?? null,
      material: item.matnr,
      weight: item.lfimg,
      weightUnit: item.meins,
    }));
}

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
  const persistedEvents = loadPersistedEvents();
  return {
    tick: 0,
    tickAt: new Date(),
    sequence: persistedEvents.length > 0 ? Math.max(...persistedEvents.map(e => e.sequence || 0)) : 0,
    visitSequence: 0,
    random: createRandom(seed),
    events: persistedEvents,
    gates: new Map(GATE_IDS.map(gateId => [gateId, createGate(gateId)])),
  };
}

function createGate(gateId) {
  return { gateId, available: true, unavailableUntilTick: null, queue: [], loading: null };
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

function emit(eventType, gate, { visit = null, scenario = "normal", details = null, customId = null, customOccurredAt = null, payloadInput = null } = {}) {
  state.sequence += 1;
  const risk = gate ? classifyRisk(measureGate(gate), currentSla()) : null;
  const now = new Date().toISOString();

  const event = {
    contractVersion: CONTRACT_VERSION,
    eventId: `EVT-${String(state.sequence).padStart(6, "0")}`,
    eventId: customId || `EVT-${String(state.sequence).padStart(6, "0")}`,
    sequence: state.sequence,
    eventType,
    timestamps: {
      occurredAt: customOccurredAt || state.tickAt.toISOString(),
      ingestedAt: now,
      emittedAt: now,
    },
    eventData: {
      gateId: gate?.gateId ?? null,
      visitId: visit?.visitId ?? null,
      ...pickCargoFields(visit?.cargo),
      scenario,
      details: details || payloadInput || null,
    },
    processingResult: {
      queueSize: gate ? gate.queue.length : 0,
      waitMinutes: visit?.waitMinutes ?? 0,
      riskLevel: risk?.level ?? "low",
      riskScore: risk?.score ?? 0,
      gateStatus: gate?.available ? "available" : "unavailable",
      processedSuccessfully: true,
    }
  };

  const violations = validateEvent(event);
  if (violations.length) throw new Error(`Evento inválido: ${JSON.stringify(violations)}`);
  state.events.push(event);
  
  // Política para eventos fora de ordem: reordena a lista por occurredAt
  state.events.sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));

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
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw httpError(400, "Payload inválido", ["O corpo da requisição deve ser um objeto JSON"]);
  }

  const errors = [];
  const { eventId, eventType, gateId, occurredAt, details } = payload;

  if (!eventType || typeof eventType !== "string") {
    errors.push("eventType é obrigatório e deve ser uma string");
  }
  if (!gateId || !GATE_IDS.includes(gateId)) {
    errors.push(`gateId é obrigatório e deve ser um de: ${GATE_IDS.join(", ")}`);
  }

  // Idempotência robusta: verifica se o eventId já existe na memória ou no armazenamento persistido
  if (eventId) {
    const existing = state.events.find(e => e.eventId === eventId);
    if (existing) {
      return { event: existing, duplicated: true };
    }
  }

  if (errors.length > 0) {
    throw httpError(400, "Dados de telemetria inválidos", errors);
  }

  const gate = state.gates.get(gateId);
  const event = emit(eventType || EVENT_TYPES.TELEMETRY, gate, {
    scenario: "telemetry",
    payloadInput: details || payload,
    customId: eventId || null,
    customOccurredAt: occurredAt || new Date().toISOString(),
  });

  // Persiste e atualiza a fixture JSON mantendo a ordem correta
  persistEvent(event);
  saveAllEvents(state.events);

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
  state.tickAt = new Date();

  restoreGates();
  generateArrival();
  state.gates.forEach(advanceGate);
}

function runTickSafely() {
  try {
    runTick();
  } catch (error) {
    console.error("[simulation] falha no tick:", error);
  }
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

module.exports = {
  EVENT_TYPES,
  GATE_IDS,
  startSimulation,
  stopSimulation,
  subscribe,
  httpError,
  getConfig,
  updateConfig,
  matchesFilters,
  listEvents,
  ingestTelemetryEvent,
  triggerStress,
  resetSimulation,
  getGatesSnapshot,
};