const fs = require("fs");
const path = require("path");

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
    const events = JSON.parse(raw);
    // Ordena por occurredAt para garantir que eventos carregados da fixture obedeçam à linha do tempo
    return events.sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));
  } catch (err) {
    console.error("[storage] Erro ao ler eventos:", err.message);
    return [];
  }
}

function saveAllEvents(events) {
  try {
    ensureStorage();
    // Ordena sempre cronologicamente antes de salvar no JSON
    const sorted = events.sort((a, b) => new Date(a.timestamps?.occurredAt || 0) - new Date(b.timestamps?.occurredAt || 0));
    fs.writeFileSync(STORAGE_PATH, JSON.stringify(sorted, null, 2), "utf-8");
  } catch (err) {
    console.error("[storage] Erro ao salvar lista de eventos:", err.message);
  }
}

function persistEvent(event) {
  try {
    ensureStorage();
    const events = loadPersistedEvents();
    
    // Verifica idempotência: se o eventId já existe, não insere duplicado
    const index = events.findIndex(e => e.eventId === event.eventId);
    if (index !== -1) {
      return events; // Já existe
    }

    events.push(event);
    saveAllEvents(events);
  } catch (err) {
    console.error("[storage] Erro ao persistir evento:", err.message);
  }
}

module.exports = {
  loadPersistedEvents,
  persistEvent,
  saveAllEvents,
};