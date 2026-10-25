import type { ConnectionState, OperationalFilters, OperationalSnapshot } from '../types/operational';

export function acceptOperationalSnapshot(current: OperationalSnapshot | null, next: OperationalSnapshot): OperationalSnapshot {
  if (!current) return next;
  if (Date.parse(next.generatedAt) < Date.parse(current.generatedAt)) return current;
  if (next.sessionId === current.sessionId && next.revision < current.revision) return current;
  return next;
}

export function operationalHealth(snapshot: OperationalSnapshot | null, connection: ConnectionState, receivedAt: number, now: number, streamReceivedAt = receivedAt) {
  if (connection === 'disconnected' || connection === 'reconnecting') return 'disconnected';
  if (!snapshot) return 'waiting';
  if (now - receivedAt >= 6000 || now - streamReceivedAt >= 6000) return 'stale';
  return snapshot.source.status;
}

export function selectOperational(snapshot: OperationalSnapshot, filters: OperationalFilters) {
  const deliveries = snapshot.deliveries.filter(d => (!filters.gateId || d.gateId === filters.gateId)
    && (!filters.unitId || d.unitId === filters.unitId) && (!filters.status || d.status === filters.status));
  const ids = new Set(deliveries.map(d => d.deliveryId));
  const visits = snapshot.visits.filter(v => ids.has(v.deliveryId));
  const containers = snapshot.containers.filter(c => ids.has(c.deliveryId));
  return { deliveries, containers, visits, summary: {
    orders: new Set(deliveries.map(d => d.orderId)).size, deliveries: deliveries.length,
    containers: containers.length, queued: visits.filter(v => v.status === 'queued').length,
    loading: visits.filter(v => v.status === 'loading').length, inYard: visits.length,
    completed: deliveries.filter(d => d.status === 'completed').length,
  } };
}

// JSON vindo da rede precisa de validação antes de entrar no estado React.
export function isOperationalSnapshot(value: unknown): value is OperationalSnapshot {
  if (!value || typeof value !== 'object') return false;
  const s = value as OperationalSnapshot;
  const date = (v: unknown) => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const count = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
  const text = (v: unknown) => typeof v === 'string';
  const statuses = ['not_arrived', 'queued', 'loading', 'completed'];
  return text(s.sessionId) && count(s.revision) && count(s.sequence) && date(s.generatedAt)
    && (s.lastEventAt === null || date(s.lastEventAt)) && (s.lastEmittedAt === null || date(s.lastEmittedAt))
    && !!s.source && s.source.kind === 'simulated' && ['healthy', 'paused', 'stale', 'error'].includes(s.source.status)
    && date(s.source.lastTickAt) && (s.source.error === null || text(s.source.error))
    && !!s.config && Number.isFinite(s.config.slaWaitMinutes) && s.config.slaWaitMinutes > 0
    && Number.isFinite(s.config.maxQueueSize) && s.config.maxQueueSize > 0
    && !!s.options && Array.isArray(s.options.gateIds) && s.options.gateIds.every(text)
    && Array.isArray(s.options.unitIds) && s.options.unitIds.every(text)
    && !!s.vehicles && text(s.vehicles.reason)
    && Array.isArray(s.gates) && s.gates.every(g => g && text(g.gateId) && ['available', 'unavailable'].includes(g.status)
      && ['low', 'medium', 'high'].includes(g.riskLevel) && Number.isFinite(g.riskScore) && count(g.queueSize)
      && Number.isFinite(g.longestWaitMinutes) && (g.loadingDeliveryId === null || text(g.loadingDeliveryId)))
    && Array.isArray(s.deliveries) && s.deliveries.every(d => d && text(d.deliveryId) && text(d.orderId)
      && text(d.unitId) && text(d.gateId) && text(d.material) && Number.isFinite(d.weight)
      && text(d.weightUnit) && statuses.includes(d.status) && count(d.activeVisits)
      && (d.containerId === null || text(d.containerId)))
    && Array.isArray(s.visits) && s.visits.every(v => v && text(v.visitId) && text(v.deliveryId)
      && text(v.gateId) && ['queued', 'loading'].includes(v.status) && Number.isFinite(v.waitMinutes))
    && Array.isArray(s.containers) && s.containers.every(c => c && text(c.containerId) && text(c.deliveryId)
      && statuses.includes(c.status) && typeof c.eligibleForRecommendation === 'boolean');
}
