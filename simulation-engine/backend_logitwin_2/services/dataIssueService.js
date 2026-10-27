const fs = require('fs');
const path = require('path');
const { createHash } = require('node:crypto');
const { writeJsonAtomic } = require('./storageService');
const { isObject, isText } = require('../validation/primitives');

// P5 / H4: registro rastreável das inconsistências. Complementa a auditoria da P2
// (GET /data-quality), que é recalculada a cada consulta e não guarda histórico.
const DEFAULT_PATH = path.join(__dirname, '../data/data_issues.json');

const ORIGIN_KINDS = Object.freeze({
  SOURCE_AUDIT: 'source_audit',
  TELEMETRY_REJECTED: 'telemetry_rejected',
  TELEMETRY_DUPLICATE: 'telemetry_duplicate',
  EVENT_VALIDATION: 'event_validation',
});

const OPERATION_LABELS = Object.freeze({
  orders: 'consulta de pedidos',
  simulation: 'simulação',
  recommendation: 'sugestões de alocação de contêiner',
  telemetry: 'ingestão de telemetria',
});

const MAX_EXTERNAL_ID_LENGTH = 128;

const registry = { filePath: null, persist: false, issues: new Map() };

// Gravidade derivada do impacto: tira a regra do achismo e acompanha a P2 se o bloqueio mudar.
function severityFor(blockedOperations) {
  if (blockedOperations.some(op => op !== 'recommendation')) return 'high';
  if (blockedOperations.length > 0) return 'medium';
  return 'low';
}

function describeImpact(blockedOperations) {
  if (blockedOperations.length === 0) return 'Nenhuma operação bloqueada; registro informativo.';
  return `Fica fora de: ${blockedOperations.map(op => OPERATION_LABELS[op] ?? op).join(', ')}.`;
}

function issueIdFor(fingerprint) {
  return `ISS-${createHash('sha256').update(fingerprint).digest('hex').slice(0, 12)}`;
}

// ID vindo de fora só é guardado se for um texto curto; o payload em si nunca é guardado.
function safeExternalId(value) {
  return isText(value) && value.length <= MAX_EXTERNAL_ID_LENGTH ? value : null;
}

function copyIssue(issue) {
  return structuredClone(issue);
}

function persist() {
  if (!registry.persist) return;
  try {
    writeJsonAtomic(registry.filePath, [...registry.issues.values()]);
  } catch (error) {
    // Registrar a inconsistência não pode derrubar a simulação nem a ingestão.
    console.error('[data-issues] falha ao gravar o registro:', error.message);
  }
}

function loadIssues(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(stored) || stored.some(issue => !isObject(issue) || !isText(issue.fingerprint))) {
    throw new Error('Registro de inconsistências inválido');
  }
  return stored;
}

// Chamado na subida real do servidor. Sem isso o registro funciona só em memória,
// o que evita que testes que carregam o server.js gravem no arquivo real.
function initDataIssueRegistry({ filePath = process.env.DATA_ISSUES_PATH || DEFAULT_PATH } = {}) {
  registry.filePath = filePath;
  registry.issues = new Map();
  try {
    for (const issue of loadIssues(filePath)) registry.issues.set(issue.fingerprint, issue);
    registry.persist = true;
  } catch (error) {
    // Arquivo corrompido: não sobrescreve o histórico; segue só em memória até alguém corrigir.
    registry.persist = false;
    console.error('[data-issues] registro não carregado; gravação desativada:', error.message);
  }
}

// O mesmo problema detectado de novo (outra inicialização, mesma telemetria) não vira outra ficha:
// atualiza lastDetectedAt e occurrences. A impressão digital também gera um issueId estável.
function registerIssue({ type, origin, entity, reason, blockedOperations = [], details = null, fingerprintParts }) {
  const fingerprint = fingerprintParts.map(part => String(part ?? '')).join('|');
  const now = new Date().toISOString();
  const existing = registry.issues.get(fingerprint);

  if (existing) {
    existing.lastDetectedAt = now;
    existing.occurrences = Math.min(existing.occurrences + 1, Number.MAX_SAFE_INTEGER);
    persist();
    return copyIssue(existing);
  }

  const operations = [...new Set(blockedOperations)];
  const issue = {
    issueId: issueIdFor(fingerprint),
    fingerprint,
    type,
    severity: severityFor(operations),
    entity: { table: entity.table, recordId: entity.recordId ?? null, index: entity.index ?? null, field: entity.field ?? null },
    origin: { kind: origin.kind, source: origin.source, eventId: origin.eventId ?? null },
    reason,
    details,
    impact: { blockedOperations: operations, description: describeImpact(operations) },
    firstDetectedAt: now,
    lastDetectedAt: now,
    occurrences: 1,
    status: 'open',
  };
  registry.issues.set(fingerprint, issue);
  persist();
  return copyIssue(issue);
}

// Converte o relatório da P2 em fichas; reaproveita códigos, entidade, motivo e bloqueios.
function registerAuditReport(report) {
  return report.issues.map(item => registerIssue({
    type: item.code,
    origin: { kind: ORIGIN_KINDS.SOURCE_AUDIT, source: item.source },
    entity: { table: item.entity, recordId: item.recordId, index: item.index, field: item.field || null },
    reason: item.reason,
    blockedOperations: item.blockedOperations,
    // recordId e index juntos separam IDs duplicados; as operações separam a ambiguidade
    // que a P2 registra uma vez por operação (orders e recommendation) no mesmo campo.
    fingerprintParts: [item.code, item.source, item.entity, item.recordId, item.index, item.field,
      [...item.blockedOperations].sort().join(',')],
  }));
}

function registerRejectedTelemetry(payload, errors) {
  const eventId = safeExternalId(payload?.eventId);
  const messages = Array.isArray(errors) ? errors.filter(isText) : [];
  return registerIssue({
    type: 'INVALID_TELEMETRY',
    origin: { kind: ORIGIN_KINDS.TELEMETRY_REJECTED, source: 'POST /events/telemetry', eventId },
    entity: { table: 'telemetry_events', recordId: eventId },
    reason: 'Telemetria recusada por dados de entrada inválidos.',
    details: messages,
    blockedOperations: ['telemetry'],
    // Sem eventId, agrupa as recusas pelo mesmo conjunto de erros.
    fingerprintParts: ['INVALID_TELEMETRY', eventId ?? [...messages].sort().join(';')],
  });
}

function registerDuplicateTelemetry(eventId) {
  const id = safeExternalId(eventId);
  return registerIssue({
    type: 'DUPLICATE_EVENT',
    origin: { kind: ORIGIN_KINDS.TELEMETRY_DUPLICATE, source: 'POST /events/telemetry', eventId: id },
    entity: { table: 'telemetry_events', recordId: id, field: 'eventId' },
    reason: 'Evento de telemetria recebido novamente; a cópia foi ignorada (ingestão idempotente).',
    fingerprintParts: ['DUPLICATE_EVENT', id],
  });
}

function registerInvalidEvent(event, violations) {
  const fields = [...new Set(violations.map(v => v.field))].sort();
  return registerIssue({
    type: 'INVALID_EVENT',
    origin: { kind: ORIGIN_KINDS.EVENT_VALIDATION, source: 'simulação', eventId: event.eventId },
    entity: { table: 'simulation_events', recordId: event.eventId, field: fields.join(',') || null },
    reason: 'Evento gerado pelo simulador reprovado na validação do contrato; não foi publicado.',
    details: violations.map(v => `${v.field}: ${v.reason}`),
    blockedOperations: ['simulation'],
    // O ID muda a cada evento; o mesmo defeito no mesmo tipo de evento vira uma ficha só.
    fingerprintParts: ['INVALID_EVENT', event.eventType, fields.join(',')],
  });
}

function listDataIssues() {
  return [...registry.issues.values()]
    .sort((a, b) => a.firstDetectedAt.localeCompare(b.firstDetectedAt) || a.issueId.localeCompare(b.issueId))
    .map(copyIssue);
}

module.exports = {
  ORIGIN_KINDS,
  initDataIssueRegistry,
  registerIssue,
  registerAuditReport,
  registerRejectedTelemetry,
  registerDuplicateTelemetry,
  registerInvalidEvent,
  listDataIssues,
  severityFor,
};
