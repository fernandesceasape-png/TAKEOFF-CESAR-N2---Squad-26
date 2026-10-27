import type { ConnectionState, OperationalFilters, OperationalSnapshot } from '../types/operational';
import type { SimulationEvent } from '../types/simulation';

export function acceptOperationalSnapshot(current: OperationalSnapshot | null, next: OperationalSnapshot, latestEventSequence = 0): OperationalSnapshot | null {
  if (!current) return next.sequence < latestEventSequence ? null : next;
  if (Date.parse(next.generatedAt) < Date.parse(current.generatedAt)) return current;
  if (next.sessionId === current.sessionId && (next.revision < current.revision
    || next.sequence < Math.max(current.sequence, latestEventSequence))) return current;
  return next;
}

// Cursor síncrono compartilhado por REST e SSE; independe do agendamento do React.
export function createOperationalReconciler() {
  let current: OperationalSnapshot | null = null;
  let latestSequence = 0;
  let generation = 0;
  let resetAt: string | null = null;
  return {
    get generation() { return generation; },
    observeEvent(event: Pick<SimulationEvent, 'sequence' | 'eventType' | 'emittedAt'>, live: boolean) {
      if (!live && !current) return false;
      if (resetAt && Date.parse(event.emittedAt) < Date.parse(resetAt)) return false;
      if (event.eventType === 'simulation.reset') {
        // O snapshot da nova sessão pode chegar antes da notificação de reset.
        if (current && Date.parse(event.emittedAt) <= Date.parse(current.generatedAt)) return true;
        resetAt = event.emittedAt;
        latestSequence = event.sequence;
        generation += 1;
      } else {
        latestSequence = Math.max(latestSequence, event.sequence);
      }
      return true;
    },
    receiveSnapshot(next: OperationalSnapshot, requestGeneration = generation) {
      // Uma consulta iniciada antes de reset/reinício não pode ressuscitar a sessão antiga.
      if (requestGeneration !== generation) return null;
      if (resetAt && (next.sessionId === current?.sessionId || Date.parse(next.generatedAt) < Date.parse(resetAt)
        || next.sequence < latestSequence)) return null;
      if (acceptOperationalSnapshot(current, next, latestSequence) !== next) return null;
      const changedSession = current !== null && current.sessionId !== next.sessionId;
      if (changedSession) generation += 1;
      latestSequence = changedSession ? next.sequence : Math.max(latestSequence, next.sequence);
      current = next;
      resetAt = null;
      return { snapshot: next, changedSession };
    },
  };
}

export function operationalHealth(snapshot: OperationalSnapshot | null, connection: ConnectionState, receivedAt: number, now: number, streamReceivedAt = receivedAt) {
  if (connection === 'disconnected' || connection === 'reconnecting') return connection;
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
  const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  const statuses = ['not_arrived', 'queued', 'loading', 'completed'];
  return text(s.contractVersion) && text(s.sessionId) && count(s.revision) && count(s.sequence) && count(s.tick) && date(s.generatedAt)
    && (s.lastEventAt === null || date(s.lastEventAt)) && (s.lastEmittedAt === null || date(s.lastEmittedAt))
    && !!s.source && s.source.kind === 'simulated' && ['healthy', 'paused', 'stale', 'error'].includes(s.source.status)
    && date(s.source.lastTickAt) && (s.source.error === null || text(s.source.error))
    && text(s.source.label) && positive(s.source.staleAfterMs)
    && (s.source.failures === undefined || (Array.isArray(s.source.failures) && s.source.failures.length <= 3
      && new Set(s.source.failures.map(f => f?.kind)).size === s.source.failures.length
      && s.source.failures.every(f => f && ['validation', 'persistence', 'simulation'].includes(f.kind)
        && text(f.message) && count(f.count) && f.count > 0 && date(f.lastAt))))
    && (s.source.unmappedTelemetry === null || (!!s.source.unmappedTelemetry
      && text(s.source.unmappedTelemetry.eventId) && date(s.source.unmappedTelemetry.occurredAt)
      && date(s.source.unmappedTelemetry.receivedAt)))
    && !!s.config && typeof s.config.running === 'boolean' && positive(s.config.frequencyMs)
    && positive(s.config.slaWaitMinutes) && positive(s.config.maxQueueSize)
    && !!s.options && Array.isArray(s.options.gateIds) && s.options.gateIds.every(text)
    && Array.isArray(s.options.unitIds) && s.options.unitIds.every(text)
    && Array.isArray(s.options.statuses) && s.options.statuses.every(status => statuses.includes(status))
    && !!s.summary && ['orders', 'deliveries', 'containers', 'queued', 'loading', 'inYard',
      'completedDeliveries', 'occupiedDocks', 'unavailableDocks'].every(key => count(s.summary[key as keyof typeof s.summary]))
    && !!s.vehicles && text(s.vehicles.reason) && (s.vehicles.count === null || count(s.vehicles.count))
    && Array.isArray(s.gates) && s.gates.every(g => g && text(g.gateId) && ['available', 'unavailable'].includes(g.status)
      && ['low', 'medium', 'high'].includes(g.riskLevel) && Number.isFinite(g.riskScore) && count(g.queueSize)
      && count(g.unavailableTicksLeft)
      && Number.isFinite(g.longestWaitMinutes) && (g.loadingDeliveryId === null || text(g.loadingDeliveryId)))
    && Array.isArray(s.deliveries) && s.deliveries.every(d => d && text(d.deliveryId) && text(d.orderId)
      && text(d.unitId) && text(d.gateId) && text(d.material) && Number.isFinite(d.weight)
      && text(d.weightUnit) && statuses.includes(d.status) && count(d.activeVisits)
      && (d.containerId === null || text(d.containerId)))
    && Array.isArray(s.visits) && s.visits.every(v => v && text(v.visitId) && text(v.deliveryId)
      && text(v.gateId) && ['queued', 'loading'].includes(v.status) && Number.isFinite(v.waitMinutes))
    && Array.isArray(s.orders) && s.orders.every(o => o && text(o.orderId) && Array.isArray(o.deliveryIds)
      && o.deliveryIds.every(text) && ['active', 'completed', 'partial', 'not_arrived'].includes(o.status))
    && Array.isArray(s.containers) && s.containers.every(c => c && text(c.containerId) && text(c.deliveryId)
      && statuses.includes(c.status) && typeof c.eligibleForRecommendation === 'boolean');
}
