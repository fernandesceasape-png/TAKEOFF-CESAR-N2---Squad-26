const express = require("express");
const router = express.Router();

const {
  EVENT_TYPES,
  GATE_IDS,
  httpError,
  listEvents,
  matchesFilters,
  subscribe,
} = require("../services/simulationService");

const MAX_EVENTS_LIMIT = 200;
const HEARTBEAT_MS = 15000;
const RETRY_MS = 3000;

// query string sempre chega como texto: converte e valida os limites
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

router.get("/", (req, res) => {
  const filters = parseFilters(req.query);
  const limit = parseInteger(req.query.limit, "limit", { min: 1, max: MAX_EVENTS_LIMIT, fallback: 50 });
  const after = parseInteger(req.query.after, "after", { min: 0, max: Number.MAX_SAFE_INTEGER, fallback: 0 });

  res.json(listEvents({ after, limit, ...filters }));
});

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
  res.write(`retry: ${RETRY_MS}\n\n`);

  const send = event => res.write(`id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`);

  // reconexão: reenvia o que se perdeu; conexão nova: os `replay` mais recentes
  let missed = [];
  if (Number.isInteger(lastEventId) && lastEventId >= 0) {
    missed = listEvents({ after: lastEventId, limit: MAX_EVENTS_LIMIT, ...filters }).value;
  } else if (replay > 0) {
    missed = listEvents({ limit: replay, ...filters }).value;
  }
  missed.forEach(send);

  // o replay e o subscribe rodam no mesmo ciclo síncrono, então nenhum evento escapa entre os dois
  const unsubscribe = subscribe(event => {
    if (matchesFilters(event, filters)) send(event);
  });
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), HEARTBEAT_MS);

  res.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

module.exports = router;
