const fs = require('fs');
const path = require('path');
const { createHash } = require('node:crypto');
const { writeJsonAtomic } = require('./storageService');
const { CONTRACT_VERSION, isObject, isText, isTimestamp } = require('../validation/primitives');
const { STATUSES, validateIssueAction, validWorkflow } = require('../validation/issueActions');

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
const SEVERITIES = ['high', 'medium', 'low'];

const registry = { filePath: null, persist: false, degraded: false, issues: new Map() };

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
    registry.degraded = false;
  } catch (error) {
    // Registrar a inconsistência não pode derrubar a simulação nem a ingestão.
    console.error('[data-issues] falha ao gravar o registro:', error.message);
    registry.degraded = true;
  }
}

function isStringArray(value) {
  return Array.isArray(value) && value.every(isText);
}

// Uma ficha carregada do disco também precisa cumprir o contrato. JSON válido
// com campo faltando não pode chegar ao queryDataIssues e derrubar a consulta.
function isStoredIssue(issue) {
  return isObject(issue)
    && isText(issue.issueId)
    && isText(issue.fingerprint)
    && isText(issue.type)
    && SEVERITIES.includes(issue.severity)
    && isObject(issue.entity)
    && isText(issue.entity.table)
    && (issue.entity.recordId === null || typeof issue.entity.recordId === 'string')
    && (issue.entity.index === null || (Number.isSafeInteger(issue.entity.index) && issue.entity.index >= 0))
    && (issue.entity.field === null || typeof issue.entity.field === 'string')
    && isObject(issue.origin)
    && Object.values(ORIGIN_KINDS).includes(issue.origin.kind)
    && isText(issue.origin.source)
    && (issue.origin.eventId === null || typeof issue.origin.eventId === 'string')
    && isText(issue.reason)
    && (issue.details === null || isStringArray(issue.details))
    && isObject(issue.impact)
    && isStringArray(issue.impact.blockedOperations)
    && isText(issue.impact.description)
    && isTimestamp(issue.firstDetectedAt)
    && isTimestamp(issue.lastDetectedAt)
    && Number.isInteger(issue.occurrences)
    && issue.occurrences >= 1
    && validWorkflow(issue);
}

function loadIssues(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const stored = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(stored) || stored.some(issue => !isStoredIssue(issue))) {
    throw new Error('Registro de inconsistências inválido');
  }
  if (new Set(stored.map(issue => issue.issueId)).size !== stored.length
    || new Set(stored.map(issue => issue.fingerprint)).size !== stored.length) throw new Error('Fichas duplicadas no registro');
  return stored.map(issue => ({ ...issue, version: issue.version ?? 1, history: issue.history ?? [] }));
}

// Chamado na subida real do servidor. Sem isso o registro funciona só em memória,
// o que evita que testes que carregam o server.js gravem no arquivo real.
function initDataIssueRegistry({ filePath = process.env.DATA_ISSUES_PATH || DEFAULT_PATH } = {}) {
  registry.filePath = filePath;
  registry.issues = new Map();
  registry.degraded = false;
  try {
    for (const issue of loadIssues(filePath)) registry.issues.set(issue.fingerprint, issue);
    registry.persist = true;
  } catch (error) {
    // Arquivo corrompido: não sobrescreve o histórico; segue só em memória até alguém corrigir.
    registry.persist = false;
    registry.degraded = true;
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
    if (existing.status === 'resolved') {
      existing.history.push({ action: 'reopen', author: 'Sistema', at: now,
        analysis: 'Inconsistência detectada novamente na fonte.', fromStatus: 'resolved', toStatus: 'open' });
      existing.status = 'open';
    }
    existing.version += 1;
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
    version: 1,
    history: [],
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

const QUERY_LIMITS = Object.freeze({ min: 1, max: 200, fallback: 100 });
// Tipo e tabela são validados pelo formato, não por uma lista fixa: um tipo bem formado
// sem fichas no momento devolve lista vazia, sem depender de manter a lista de códigos da P2.
const QUERY_RULES = Object.freeze({
  status: { check: v => STATUSES.includes(v), message: 'status deve ser open, analyzed ou resolved' },
  from: { check: isTimestamp, message: 'from deve ser um timestamp ISO UTC com milissegundos' },
  to: { check: isTimestamp, message: 'to deve ser um timestamp ISO UTC com milissegundos' },
  type: { check: v => /^[A-Z][A-Z_]{0,63}$/.test(v), message: 'type deve ser um código como OVER_CAPACITY' },
  severity: { check: v => SEVERITIES.includes(v), message: `severity deve ser um de: ${SEVERITIES.join(', ')}` },
  table: { check: v => /^[a-z][a-z_]{0,63}$/.test(v), message: 'table deve ser um nome de tabela como vekp_units' },
  recordId: { check: v => v.length <= MAX_EXTERNAL_ID_LENGTH, message: `recordId deve ter até ${MAX_EXTERNAL_ID_LENGTH} caracteres` },
  origin: { check: v => Object.values(ORIGIN_KINDS).includes(v), message: `origin deve ser um de: ${Object.values(ORIGIN_KINDS).join(', ')}` },
  limit: { check: v => /^\d+$/.test(v) && Number(v) >= QUERY_LIMITS.min && Number(v) <= QUERY_LIMITS.max,
    message: `limit deve ser um inteiro entre ${QUERY_LIMITS.min} e ${QUERY_LIMITS.max}` },
});

function badRequest(details) {
  const error = new Error('Filtro de inconsistências inválido');
  error.status = 400;
  error.details = details;
  return error;
}

// Mesmo rigor da P4: parâmetro desconhecido, vazio, repetido ou fora da regra retorna 400.
function parseQuery(query) {
  const errors = [];
  const filters = {};
  for (const [key, value] of Object.entries(query)) {
    const rule = Object.hasOwn(QUERY_RULES, key) ? QUERY_RULES[key] : null;
    if (!rule) errors.push(`parâmetro não suportado: ${key}`);
    else if (typeof value !== 'string' || !value.trim()) errors.push(`${key} deve ter um único valor não vazio`);
    else if (!rule.check(value)) errors.push(rule.message);
    else filters[key] = value;
  }
  if (filters.from && filters.to && filters.from > filters.to) errors.push('from deve ser anterior ou igual a to');
  if (errors.length > 0) throw badRequest(errors);
  return { ...filters, limit: filters.limit ? Number(filters.limit) : QUERY_LIMITS.fallback };
}

// "Ativo no período": começou antes do fim e ainda foi visto depois do início.
function matchesQuery(issue, filters) {
  return (!filters.status || issue.status === filters.status)
    && (!filters.from || issue.lastDetectedAt >= filters.from)
    && (!filters.to || issue.firstDetectedAt <= filters.to)
    && (!filters.type || issue.type === filters.type)
    && (!filters.severity || issue.severity === filters.severity)
    && (!filters.table || issue.entity.table === filters.table)
    && (!filters.recordId || issue.entity.recordId === filters.recordId)
    && (!filters.origin || issue.origin.kind === filters.origin);
}

// O fingerprint é detalhe interno da deduplicação; não faz parte do contrato público.
function publicIssue(issue) {
  const { fingerprint, ...rest } = copyIssue(issue);
  return rest;
}

const distinct = values => [...new Set(values)].sort();

function queryDataIssues(query = {}) {
  const filters = parseQuery(query);
  const all = [...registry.issues.values()];
  const matched = all.filter(issue => matchesQuery(issue, filters)).sort((a, b) =>
    b.lastDetectedAt.localeCompare(a.lastDetectedAt)
    || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity)
    || a.issueId.localeCompare(b.issueId));

  return {
    contractVersion: CONTRACT_VERSION,
    registry: { status: registry.degraded ? 'degraded' : registry.persist ? 'persistent' : 'memory',
      writable: registry.persist },
    generatedAt: new Date().toISOString(),
    total: all.length,
    matched: matched.length,
    count: Math.min(matched.length, filters.limit),
    summary: Object.fromEntries(SEVERITIES.map(level => [level, matched.filter(i => i.severity === level).length])),
    // Opções vêm de todas as fichas, não do recorte, para o filtro poder ser trocado mesmo sem resultado.
    options: {
      types: distinct(all.map(i => i.type)),
      severities: [...SEVERITIES],
      tables: distinct(all.map(i => i.entity.table)),
      origins: distinct(all.map(i => i.origin.kind)),
    },
    value: matched.slice(0, filters.limit).map(publicIssue),
  };
}

function workflowError(status, message, details) {
  return Object.assign(new Error(message), { status, ...(details && { details }) });
}

// Ação humana só é confirmada depois de gravar. O histórico nunca altera a fonte
// nem serve como autorização para ignorar o validador operacional.
function recordIssueAction(issueId, body) {
  const errors = validateIssueAction(body);
  if (errors.length) throw workflowError(400, 'Ação de inconsistência inválida', errors);
  const current = [...registry.issues.values()].find(issue => issue.issueId === issueId);
  if (!current) throw workflowError(404, 'Ficha não encontrada.');
  if (current.version !== body.expectedVersion) throw workflowError(409, 'A ficha mudou. Atualize e confira o histórico antes de salvar novamente.');
  if ((body.action === 'reopen' && current.status === 'open')
    || (body.action !== 'reopen' && current.status === 'resolved')) throw workflowError(409, 'Transição inválida para o status atual da ficha.');
  if (!registry.persist) throw workflowError(503, 'Registro indisponível para gravação.');
  const next = copyIssue(current);
  next.status = { analyze: 'analyzed', resolve: 'resolved', reopen: 'open' }[body.action];
  next.version += 1;
  const entry = { action: body.action, at: new Date().toISOString(), author: body.author.trim(),
    analysis: body.analysis.trim(), fromStatus: current.status, toStatus: next.status };
  if (body.action === 'resolve') {
    entry.resolution = body.resolution.trim();
    entry.sourceCorrection = { reference: body.sourceCorrection.reference.trim(), description: body.sourceCorrection.description.trim() };
  }
  next.history.push(entry);
  const values = [...registry.issues.values()].map(issue => issue === current ? next : issue);
  try { writeJsonAtomic(registry.filePath, values); }
  catch (error) {
    registry.degraded = true;
    console.error('[data-issues] ação não gravada:', error.message);
    throw workflowError(503, 'Não foi possível gravar a ação.');
  }
  registry.issues.set(current.fingerprint, next);
  registry.degraded = false;
  return publicIssue(next);
}

module.exports = {
  recordIssueAction,
  ORIGIN_KINDS,
  initDataIssueRegistry,
  registerIssue,
  registerAuditReport,
  registerRejectedTelemetry,
  registerDuplicateTelemetry,
  registerInvalidEvent,
  listDataIssues,
  queryDataIssues,
  severityFor,
};
