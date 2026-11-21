const fs = require("fs");
const path = require("path");
const { randomUUID } = require('node:crypto');

const DATA_DIR = path.join(__dirname, "../data");
// A variável permite que cada arquivo de teste use um histórico temporário e não
// dispute o data/telemetry_events.json com os demais processos da suíte.
const STORAGE_PATH = process.env.TELEMETRY_EVENTS_PATH
  ? path.resolve(process.env.TELEMETRY_EVENTS_PATH)
  : path.join(DATA_DIR, "telemetry_events.json");
const STORAGE_DIR = path.dirname(STORAGE_PATH);

function ensureStorage() {
  if (!fs.existsSync(STORAGE_DIR)) {
    fs.mkdirSync(STORAGE_DIR, { recursive: true });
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

// Substitui o arquivo só depois de concluir a gravação; falhas chegam ao chamador.
function writeJsonAtomic(filePath, value) {
  const temporaryPath = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporaryPath, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'wx' });
    fs.renameSync(temporaryPath, filePath);
  } finally {
    if (fs.existsSync(temporaryPath)) fs.unlinkSync(temporaryPath);
  }
}

function saveAllEvents(events) {
  ensureStorage();
  const sorted = [...events].sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));
  writeJsonAtomic(STORAGE_PATH, sorted);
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
  writeJsonAtomic,
};
