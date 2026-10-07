const data = require("../data/data.json");
const { DEFAULT_SLA, classifyRisk } = require("./riskService");

const EVENT_TYPES = Object.freeze({
  RESET: "simulation.reset",
  ARRIVAL: "gate.arrival",
  LOADING_STARTED: "gate.loading_started",
  LOADING_FINISHED: "gate.loading_finished",
  GATE_UNAVAILABLE: "gate.unavailable",
  GATE_RESTORED: "gate.restored",
  QUEUE_SURGE: "queue.surge",
});

const MAX_BUFFERED_EVENTS = 500;
const LOADING_BASE_MINUTES = 10;
const LOADING_MINUTES_PER_TON = 0.8;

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

const CARGO_CATALOG = buildCargoCatalog();
const GATE_IDS = [...new Set(CARGO_CATALOG.map(cargo => cargo.gateId))].sort();

const config = { ...DEFAULT_CONFIG };
const state = createState(config.seed);
let timer = null;
let unsubscribeLog = null;
const subscribers = new Set();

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
  const loadingMinutes = LOADING_BASE_MINUTES + cargo.weight * LOADING_MINUTES_PER_TON;
  return Math.max(1, Math.ceil(loadingMinutes / config.tickMinutes));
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

    const limits = CONFIG_LIMITS[field];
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
};
