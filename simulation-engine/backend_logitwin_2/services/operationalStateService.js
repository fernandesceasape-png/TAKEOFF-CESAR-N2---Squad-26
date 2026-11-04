const { getOperationalBasis, httpError } = require('./simulationService');
const { validateOperationalData, canUse } = require('../validation/operational');
const data = require('../data/data.json');

const STATUSES = ['not_arrived', 'queued', 'loading', 'completed'];

// Saúde da fonte, compartilhada entre o estado operacional (P4) e a avaliação de risco (P6).
function sourceHealth({ error, running, lastTickAt, frequencyMs }, now) {
  const staleAfterMs = Math.max(10000, frequencyMs * 3);
  const status = error ? 'error' : !running ? 'paused'
    : now - Date.parse(lastTickAt) >= staleAfterMs ? 'stale' : 'healthy';
  return { status, staleAfterMs };
}

function consolidateState(basis, filters = {}, now = Date.now()) {
  const { catalog, visits, config } = basis;
  const units = [...new Set(catalog.map(c => c.unitId))].sort();
  const gateIds = basis.gates.map(g => g.gateId);
  const allowedFilters = { gateId: gateIds, unitId: units, status: STATUSES };
  for (const [key, value] of Object.entries(filters)) {
    const allowed = Object.hasOwn(allowedFilters, key) ? allowedFilters[key] : null;
    if (!allowed || typeof value !== 'string' || !allowed.includes(value)) {
      throw httpError(400, 'Filtro operacional inválido', [`${key} deve usar um valor cadastrado`]);
    }
  }
  const completed = new Set(basis.completedDeliveryIds);
  const allDeliveries = catalog.map(cargo => {
    const active = visits.filter(v => v.deliveryId === cargo.deliveryId);
    const status = active.some(v => v.status === 'loading') ? 'loading'
      : active.length ? 'queued' : completed.has(cargo.deliveryId) ? 'completed' : 'not_arrived';
    return { ...cargo, status, activeVisits: active.length };
  });
  const deliveries = allDeliveries.filter(d => (!filters.gateId || d.gateId === filters.gateId)
    && (!filters.unitId || d.unitId === filters.unitId) && (!filters.status || d.status === filters.status));
  const deliveryIds = new Set(deliveries.map(d => d.deliveryId));
  const selectedVisits = visits.filter(v => deliveryIds.has(v.deliveryId));
  const selectedGates = basis.gates.filter(g => (!filters.gateId || g.gateId === filters.gateId)
    && (!filters.unitId || catalog.some(c => c.unitId === filters.unitId && c.gateId === g.gateId)));
  const orders = [...new Set(deliveries.map(d => d.orderId))].map(orderId => {
    const items = allDeliveries.filter(d => d.orderId === orderId);
    return { orderId, deliveryIds: items.map(d => d.deliveryId),
      status: items.some(d => d.activeVisits) ? 'active'
        : items.every(d => d.status === 'completed') ? 'completed'
        : items.some(d => d.status === 'completed') ? 'partial' : 'not_arrived' };
  });
  const audit = validateOperationalData(data);
  const containers = audit.entries.vekp_units.filter(e => deliveryIds.has(e.record.vbeln_delivery)).map(e => {
    const delivery = deliveries.find(d => d.deliveryId === e.record.vbeln_delivery);
    return { containerId: e.id, deliveryId: delivery.deliveryId, status: delivery.status,
      eligibleForRecommendation: canUse(e, 'recommendation') };
  });
  const { status, staleAfterMs } = sourceHealth({ error: basis.error, running: config.running,
    lastTickAt: basis.lastTickAt, frequencyMs: config.frequencyMs }, now);
  return {
    contractVersion: '1.0.0', sessionId: basis.sessionId, revision: basis.revision,
    sequence: basis.sequence, tick: basis.tick, generatedAt: new Date(now).toISOString(),
    lastEventAt: basis.lastEventAt, lastEmittedAt: basis.lastEmittedAt,
    source: { kind: 'simulated', label: 'SAP simulado · motor local', status,
      lastTickAt: basis.lastTickAt, staleAfterMs, error: basis.error,
      unmappedTelemetry: basis.unmappedTelemetry, failures: basis.failures ?? [] },
    config, options: { gateIds, unitIds: units, statuses: STATUSES },
    summary: { orders: orders.length, deliveries: deliveries.length, containers: containers.length,
      queued: selectedVisits.filter(v => v.status === 'queued').length,
      loading: selectedVisits.filter(v => v.status === 'loading').length,
      inYard: selectedVisits.length, completedDeliveries: deliveries.filter(d => d.status === 'completed').length,
      occupiedDocks: selectedGates.filter(g => g.loadingDeliveryId !== null).length,
      unavailableDocks: selectedGates.filter(g => g.status === 'unavailable').length },
    vehicles: { count: null, reason: 'A fonte não informa veículos identificados; visitas não equivalem a caminhões cadastrados.' },
    gates: selectedGates, visits: selectedVisits, deliveries, orders, containers,
  };
}

function getOperationalState(filters) { return consolidateState(getOperationalBasis(), filters); }
module.exports = { getOperationalState, consolidateState, sourceHealth };
