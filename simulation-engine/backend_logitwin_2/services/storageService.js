const fs = require("fs");
const path = require("path");

// Aponta diretamente para a pasta data dentro do diretório atual do backend
const DATA_DIR = path.join(__dirname, "../data");
const STORAGE_PATH = path.join(DATA_DIR, "telemetry_events.json");

function ensureStorage() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    if (!fs.existsSync(STORAGE_PATH)) {
      fs.writeFileSync(STORAGE_PATH, JSON.stringify([], null, 2), "utf-8");
    }
  } catch (err) {
    console.error("[storage] Erro ao inicializar armazenamento:", err.message);
  }
}

function loadPersistedEvents() {
  try {
    ensureStorage();
    const raw = fs.readFileSync(STORAGE_PATH, "utf-8");
    return JSON.parse(raw);
  } catch (err) {
    console.error("[storage] Erro ao ler eventos:", err.message);
    return [];
  }
}

function persistEvent(event) {
  try {
    ensureStorage();
    const events = loadPersistedEvents();
    if (!events.some(e => e.eventId === event.eventId)) {
      events.push(event);
      fs.writeFileSync(STORAGE_PATH, JSON.stringify(events, null, 2), "utf-8");
    }
  } catch (err) {
    console.error("[storage] Erro ao persistir evento:", err.message);
  }
}

module.exports = {
  loadPersistedEvents,
  persistEvent,
};