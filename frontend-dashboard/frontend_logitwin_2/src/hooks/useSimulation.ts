"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import { applySimulationEvent, hydrateSimulation, initialSimulationState } from '@/lib/simulation';
import { createOperationalReconciler, isOperationalSnapshot, operationalHealth } from '@/lib/operational';
import type { ConnectionState, OperationalSnapshot } from '@/types/operational';
import type { AlertLatencySample, SimulationConfig, SimulationEvent, SimulationNotice } from '@/types/simulation';

const API_URL = (process.env.NEXT_PUBLIC_SIMULATION_API_URL || 'http://localhost:3001').replace(/\/$/, '');
const MAX_PENDING_ALERTS = 200;

export function useSimulation(trackingEnabled = true) {
  const [state, setState] = useState(initialSimulationState);
  const [config, setConfig] = useState<SimulationConfig | null>(null);
  const [operations, setOperations] = useState<OperationalSnapshot | null>(null);
  const reconciler = useRef(createOperationalReconciler());
  const [receivedAt, setReceivedAt] = useState(0);
  const [streamReceivedAt, setStreamReceivedAt] = useState(0);
  const [clock, setClock] = useState(0);
  const [queryError, setQueryError] = useState<string | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [connection, setConnection] = useState<ConnectionState>('connecting');
  const [alertLatencies, setAlertLatencies] = useState<AlertLatencySample[]>([]);
  const pendingAlerts = useRef(new Map<string, { emittedAt: number; receivedAt: number }>());
  const alertTracking = useRef(trackingEnabled);
  const [attempt, setAttempt] = useState(0);

  // O painel continua montado quando outra aba está aberta. Nesse intervalo o alerta não
  // está na tela, então ele não pode entrar na medição de tempo até aparecer.
  useEffect(() => {
    alertTracking.current = trackingEnabled;
    if (!trackingEnabled) pendingAlerts.current.clear();
  }, [trackingEnabled]);

  useEffect(() => {
    const clearWhenHidden = () => {
      if (document.visibilityState !== 'visible') pendingAlerts.current.clear();
    };
    document.addEventListener('visibilitychange', clearWhenHidden);
    return () => document.removeEventListener('visibilitychange', clearWhenHidden);
  }, []);

  useEffect(() => {
    let active = true;
    let syncing = false;
    let request: AbortController | null = null;
    let streamOpenedAt = Infinity;
    let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
    const stream = new EventSource(`${API_URL}/events/stream?replay=20`);

    function receiveSnapshot(input: unknown, requestGeneration?: number) {
      if (!isOperationalSnapshot(input)) throw new Error('Resposta operacional inválida');
      const accepted = reconciler.current.receiveSnapshot(input, requestGeneration);
      if (!accepted) return;
      const { changedSession } = accepted;
      setOperations(input);
      setReceivedAt(Date.now());
      setConfig(input.config);
      if (changedSession) { pendingAlerts.current.clear(); setAlertLatencies([]); }
      setState(current => hydrateSimulation(changedSession ? initialSimulationState() : current, {
        generatedAt: input.generatedAt, running: input.config.running, tick: input.tick, gates: input.gates,
      }));
    }

    async function syncSnapshot() {
      if (!active || syncing) return;
      syncing = true;
      const controller = new AbortController();
      const generation = reconciler.current.generation;
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 4000);
      try {
        const response = await fetch(`${API_URL}/operations/state`, { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error('Consulta operacional indisponível');
        const snapshot: unknown = await response.json();
        if (!active) return;
        receiveSnapshot(snapshot, generation);
        setQueryError(null);
      } catch {
        if (active) setQueryError('Falha ao consultar o estado operacional. Exibindo o último estado recebido.');
      } finally {
        clearTimeout(timeout);
        syncing = false;
        request = null;
      }
    }

    stream.addEventListener('operations', event => {
      if (!active) return;
      try {
        receiveSnapshot(JSON.parse((event as MessageEvent<string>).data));
        setStreamReceivedAt(Date.now());
        setStreamError(null);
      } catch {
        setStreamError('Estado recebido com formato inválido. Aguardando recuperação da fonte.');
      }
    });
    stream.onopen = () => {
      if (!active) return;
      streamOpenedAt = Date.now();
      clearTimeout(disconnectTimer);
      disconnectTimer = undefined;
      setConnection('connected');
      void syncSnapshot();
    };
    stream.onmessage = ({ data }) => {
      if (!active) return;
      try {
        const event = JSON.parse(data) as SimulationEvent;
        if (!event || typeof event.eventId !== 'string' || !Number.isSafeInteger(event.sequence)
          || typeof event.eventType !== 'string' || !Number.isFinite(Date.parse(event.emittedAt))) {
          throw new Error('Evento inválido');
        }
        // A telemetria genérica P3 não altera o simulador nem gera alertas operacionais.
        if (event.scenario !== 'normal' && event.scenario !== 'stress') return;
        const emittedAt = Date.parse(event.emittedAt);
        const live = emittedAt >= streamOpenedAt;
        if (!reconciler.current.observeEvent(event, live)) return;
        if (event.eventType === 'simulation.reset') pendingAlerts.current.clear();
        if (emittedAt >= streamOpenedAt && alertTracking.current && document.visibilityState === 'visible'
          && (event.eventType === 'gate.unavailable' || event.eventType === 'queue.surge' || event.riskLevel === 'high')) {
          pendingAlerts.current.set(event.eventId, { emittedAt, receivedAt: Date.now() });
          if (pendingAlerts.current.size > MAX_PENDING_ALERTS) pendingAlerts.current.delete(pendingAlerts.current.keys().next().value!);
        }
        setState(previous => applySimulationEvent(previous, event, live));
      } catch {
        setStreamError('Evento inválido recebido. O último estado consolidado foi preservado.');
      }
    };
    stream.onerror = () => {
      if (!active) return;
      if (stream.readyState === EventSource.CLOSED) {
        clearTimeout(disconnectTimer);
        setConnection('disconnected');
      } else {
        setConnection(previous => previous === 'disconnected' ? previous : 'reconnecting');
        if (!disconnectTimer) disconnectTimer = setTimeout(() => { if (active) setConnection('disconnected'); }, 10000);
      }
    };
    void syncSnapshot();
    const polling = setInterval(() => { void syncSnapshot(); }, 5000);
    const ticking = setInterval(() => setClock(Date.now()), 1000);
    return () => {
      active = false; request?.abort(); stream.close();
      clearInterval(polling); clearInterval(ticking); clearTimeout(disconnectTimer);
    };
  }, [attempt]);

  const retry = useCallback(() => { setConnection('connecting'); setAttempt(value => value + 1); }, []);
  const reportAlertVisible = useCallback((notice: SimulationNotice) => {
    const pending = pendingAlerts.current.get(notice.id);
    if (!pending) return;
    pendingAlerts.current.delete(notice.id);
    // Se a aba/painel foi escondido antes da pintura, o tempo até "aparecer" seria o tempo
    // parado fora da tela. Descarta a amostra em vez de registrar um falso acima da meta.
    if (!alertTracking.current || document.visibilityState !== 'visible') return;
    const sample = { eventId: notice.id, transportMs: pending.receivedAt - pending.emittedAt, visibleMs: Date.now() - pending.emittedAt };
    console.info(`[latência] ${sample.eventId} alerta visível em ${sample.visibleMs} ms (transporte ${sample.transportMs} ms)`);
    setAlertLatencies(previous => [...previous, sample].slice(-50));
  }, []);
  const health = operationalHealth(operations, connection, receivedAt, clock, streamReceivedAt);
  return { ...state, config, connection, operations, health, queryError, streamError, receivedAt,
    alertLatencies, reportAlertVisible, retry };
}
