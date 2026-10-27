import type { SimulationConfig, SimulationGate } from './simulation';

export type CargoStatus = 'not_arrived' | 'queued' | 'loading' | 'completed';
export type ConnectionState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export interface OperationalDelivery {
  deliveryId: string; orderId: string; gateId: string; unitId: string;
  containerId: string | null; material: string; weight: number; weightUnit: string;
  status: CargoStatus; activeVisits: number;
}
export interface OperationalSnapshot {
  contractVersion: string; sessionId: string; revision: number; sequence: number; tick: number;
  generatedAt: string; lastEventAt: string | null; lastEmittedAt: string | null;
  source: {
    kind: 'simulated'; label: string; status: 'healthy' | 'paused' | 'stale' | 'error';
    lastTickAt: string; staleAfterMs: number; error: string | null;
    unmappedTelemetry: { eventId: string; occurredAt: string; receivedAt: string } | null;
    failures?: Array<{ kind: 'validation' | 'persistence' | 'simulation'; message: string; count: number; lastAt: string }>;
  };
  config: SimulationConfig & { running: boolean; frequencyMs: number };
  options: { gateIds: string[]; unitIds: string[]; statuses: CargoStatus[] };
  summary: { orders: number; deliveries: number; containers: number; queued: number; loading: number;
    inYard: number; completedDeliveries: number; occupiedDocks: number; unavailableDocks: number };
  vehicles: { count: number | null; reason: string };
  gates: SimulationGate[];
  visits: Array<{ visitId: string; deliveryId: string; gateId: string; status: 'queued' | 'loading'; waitMinutes: number }>;
  deliveries: OperationalDelivery[];
  orders: Array<{ orderId: string; deliveryIds: string[]; status: 'active' | 'completed' | 'partial' | 'not_arrived' }>;
  containers: Array<{ containerId: string; deliveryId: string; status: CargoStatus; eligibleForRecommendation: boolean }>;
}
export interface OperationalFilters { gateId: string; unitId: string; status: string }
