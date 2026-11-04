const express = require("express");
const router = express.Router();
const { getOperationalState } = require('../services/operationalStateService');
const { subscribeRiskNotifications } = require('../services/riskMonitorService');

const {
  EVENT_TYPES,
  GATE_IDS,
  httpError,
  listEvents,
  ingestTelemetryEvent,
  matchesFilters,
  subscribe,
} = require("../services/simulationService");

const MAX_EVENTS_LIMIT = 200;
const HEARTBEAT_MS = 15000;
const RETRY_MS = 3000;

function parseInteger(raw, field, { min, max, fallback }) {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (typeof raw !== "string" || raw.trim() === "" || !Number.isInteger(value) || value < min || value > max) {
    throw httpError(400, "Parâmetro inválido", [`${field} deve ser um inteiro entre ${min} e ${max}`]);
  }
  return value;
}

function parseFilters(query) {
  const { gateId, eventType } = query;
  const errors = [];
  if (gateId !== undefined && !GATE_IDS.includes(gateId)) {
    errors.push(`gateId deve ser um de: ${GATE_IDS.join(", ")}`);
  }
  if (eventType !== undefined && !Object.values(EVENT_TYPES).includes(eventType)) {
    errors.push(`eventType deve ser um de: ${Object.values(EVENT_TYPES).join(", ")}`);
  }
  if (errors.length > 0) throw httpError(400, "Parâmetro inválido", errors);
  return { gateId, eventType };
}

// GET /events - Lista eventos
router.get("/", (req, res) => {
  const filters = parseFilters(req.query);
  const limit = parseInteger(req.query.limit, "limit", { min: 1, max: MAX_EVENTS_LIMIT, fallback: 50 });
  const after = parseInteger(req.query.after, "after", { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });

  res.json(listEvents({ after, limit, ...filters }));
});

// POST /events/telemetry ou POST /events - Ingestão de eventos de telemetria (P3)
const handleTelemetryIngest = (req, res, next) => {
  try {
    const { event, duplicated } = ingestTelemetryEvent(req.body);
    const statusCode = duplicated ? 200 : 201;
    res.status(statusCode).json({
      message: duplicated ? "Evento duplicado ignorado (idempotente)" : "Evento de telemetria recebido com sucesso",
      event,
    });
  } catch (err) {
    next(err);
  }
};

router.post("/telemetry", handleTelemetryIngest);
router.post("/", handleTelemetryIngest);

// GET /events/stream - SSE Stream
router.get("/stream", (req, res) => {
  const filters = parseFilters(req.query);
  const replay = parseInteger(req.query.replay, "replay", { min: 0, max: MAX_EVENTS_LIMIT, fallback: 20 });
  const lastEventHeader = req.get("Last-Event-ID");
  const lastEventId = lastEventHeader ? Number(lastEventHeader) : NaN;

  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  res.flushHeaders();

  let missed = [];
  if (Number.isInteger(lastEventId) && lastEventId >= 0) {
    missed = listEvents({ after: lastEventId, limit: MAX_EVENTS_LIMIT, ...filters }).value;
  } else if (replay > 0) {
    missed = listEvents({ limit: replay, ...filters }).value;
  }

  let closed = false;
  let snapshotPending = false;
  let operationalHeartbeat;
  let heartbeat;
  let unsubscribe = () => {};
  let unsubscribeRisk = () => {};
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(operationalHeartbeat);
    clearInterval(heartbeat);
    unsubscribe();
    unsubscribeRisk();
  };
  res.on('close', cleanup);
  res.on('error', cleanup);
  const writeFrame = buildFrame => {
    if (closed) return false;
    try {
      res.write(buildFrame());
      return true;
    } catch {
      // Headers SSE já enviados: fecha apenas este fluxo e deixa EventSource reconectar.
      // Não envia detalhes internos nem tenta responder JSON sobre um stream aberto.
      cleanup();
      try { res.end(); } catch { res.destroy(); }
      return false;
    }
  };
  const send = event => writeFrame(() => `id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`);
  const sendOperationalState = () => writeFrame(() => `event: operations\ndata: ${JSON.stringify(getOperationalState())}\n\n`);
  if (!writeFrame(() => `retry: ${RETRY_MS}\n\n`)) return;
  for (const event of missed) if (!send(event)) return;
  unsubscribe = subscribe(event => {
    if (closed) return;
    if (matchesFilters(event, filters) && !send(event)) return;
    // A rajada de um tick pode conter chegada + início/fim: publica o estado final coerente.
    if (!snapshotPending) {
      snapshotPending = true;
      queueMicrotask(() => { snapshotPending = false; sendOperationalState(); });
    }
  });
  // P6: alertas e cenários extremos chegam como evento nomeado, sem alterar o `id` do replay.
  unsubscribeRisk = subscribeRiskNotifications(notification => {
    writeFrame(() => `event: risk\ndata: ${JSON.stringify(notification)}\n\n`);
  });
  operationalHeartbeat = setInterval(sendOperationalState, 1000);
  heartbeat = setInterval(() => writeFrame(() => ": heartbeat\n\n"), HEARTBEAT_MS);
  sendOperationalState();
});

module.exports = router;
