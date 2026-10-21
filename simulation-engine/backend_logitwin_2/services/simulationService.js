const { buildCargoCatalog } = require('./cargoCatalogService');
const { calculateHandlingTicks } = require('./handlingTimeService');
const { EVENT_TYPES, validateEvent } = require('../validation/events');
const { CONTRACT_VERSION } = require('../validation/primitives');
const { DEFAULT_SLA, classifyRisk } = require("./riskService");

const MAX_BUFFERED_EVENTS = 500;

const DEFAULT_CONFIG = Object.freeze({
  running: true,
  frequencyMs: 1000,
  tickMinutes: 5,
  arrivalProbability: 0.3,
  slaWaitMinutes: DEFAULT_SLA.waitMinutes,
  maxQueueSize: DEFAULT_SLA.maxQueueSize,
  seed: 42,
});

// limites aceitos no PUT /simulation/config (contrato, seção 4)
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

// limites aceitos no POST /simulation/stress (contrato, seção 4)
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

function emit(eventType, gate, { visit = null, scenario = "normal", details = null } = {}) {
  state.sequence += 1;
  const risk = gate ? classifyRisk(measureGate(gate), currentSla()) : null;

  const event = {
    contractVersion: CONTRACT_VERSION,
    eventId: `EVT-${String(state.sequence).padStart(6, "0")}`,
    sequence: state.sequence,
    eventType,
    occurredAt: state.tickAt.toISOString(),
    emittedAt: new Date().toISOString(),
    gateId: gate?.gateId ?? null,
    visitId: visit?.visitId ?? null,
    ...pickCargoFields(visit?.cargo),
    queueSize: gate ? gate.queue.length : null,
    waitMinutes: visit?.waitMinutes ?? null,
    riskLevel: risk?.level ?? null,
    riskScore: risk?.score ?? null,
    scenario,
    details,
  };

  const violations = validateEvent(event);
  if (violations.length) throw new Error(`Evento inválido: ${JSON.stringify(violations)}`);
  state.events.push(event);
  if (state.events.length > MAX_BUFFERED_EVENTS) {
    state.events.splice(0, state.events.length - MAX_BUFFERED_EVENTS);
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

// um tick = um passo da simulação; toda a lógica depende só da contagem de ticks e da seed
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
  console.log(
    `[simulation] ${event.eventId} ${event.eventType} gate=${event.gateId ?? "-"} entrega=${event.deliveryId ?? "-"} fila=${event.queueSize ?? "-"} risco=${event.riskLevel ?? "-"}`
  );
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

// a seed só passa a valer no próximo reset
function updateConfig(patch) {
  const errors = validateConfigPatch(patch);
  if (errors.length > 0) throw httpError(400, "Configuração inválida", errors);

  Object.assign(config, patch);
  schedule();
  return getConfig();
}

function matchesFilters(event, { gateId, eventType } = {}) {
  return (!gateId || event.gateId === gateId) && (!eventType || event.eventType === eventType);
}

// com cursor: do mais antigo ao mais novo após `after`; sem cursor: os `limit` mais recentes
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

// as cargas injetadas passam pelo mesmo registerArrival das chegadas normais, sorteadas com state.random()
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

// quem religa o gate é o restoreGates(), chamado a cada tick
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

  // fora do tick: sem isso o occurredAt sairia com o horário do último tick
  const gate = state.gates.get(gateId);
  state.tickAt = new Date();

  return type === STRESS_TYPES.QUEUE_SURGE
    ? injectQueueSurge(gate, size)
    : takeGateDown(gate, durationTicks);
}

// troca o conteúdo do state (que é const); os subscribers ficam fora dele, então o SSE continua conectado
function resetSimulation() {
  Object.assign(state, createState(config.seed));
  emit(EVENT_TYPES.RESET, null, { details: { seed: config.seed } });
  schedule();
  return { seed: config.seed, tick: state.tick, sequence: state.sequence };
}

// mesmo measureGate + classifyRisk dos eventos, para o snapshot e os eventos nunca divergirem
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
  triggerStress,
  resetSimulation,
  getGatesSnapshot,
};
