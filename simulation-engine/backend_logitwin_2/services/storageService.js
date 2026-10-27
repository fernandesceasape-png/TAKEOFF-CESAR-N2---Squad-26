const fs = require("fs");
const path = require("path");
const { randomUUID } = require('node:crypto');

const DATA_DIR = path.join(__dirname, "../data");
const STORAGE_PATH = path.join(DATA_DIR, "telemetry_events.json");

function ensureStorage() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(STORAGE_PATH)) {
    fs.writeFileSync(STORAGE_PATH, JSON.stringify([], null, 2), "utf-8");
  }
}

function loadPersistedEvents() {
  ensureStorage();
  const raw = fs.readFileSync(STORAGE_PATH, "utf-8");
  const events = JSON.parse(raw);
  if (!Array.isArray(events) || events.some(event => !event || typeof event !== 'object' || Array.isArray(event))) {
    throw new Error('Histórico de telemetria inválido');
  }
  // Ordena por occurredAt para garantir que eventos carregados da fixture obedeçam à linha do tempo
  return events.sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));
}

function saveAllEvents(events) {
  ensureStorage();
  const temporaryPath = `${STORAGE_PATH}.${randomUUID()}.tmp`;
  try {
    const sorted = [...events].sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));
    // Substitui o histórico só depois de concluir a gravação; falhas chegam ao chamador.
    fs.writeFileSync(temporaryPath, JSON.stringify(sorted, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporaryPath, STORAGE_PATH);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

function persistEvent(event) {
  ensureStorage();
  const events = loadPersistedEvents();

  // Verifica idempotência: se o eventId já existe, não insere duplicado
  const index = events.findIndex(e => e.eventId === event.eventId);
  if (index !== -1) {
    return events; // Já existe
  }

  events.push(event);
  saveAllEvents(events);
}

module.exports = {
  loadPersistedEvents,
  persistEvent,
  saveAllEvents,
};
