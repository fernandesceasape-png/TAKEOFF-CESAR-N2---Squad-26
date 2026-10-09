"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  applySimulationEvent,
  hydrateSimulation,
  initialSimulationState,
} from "@/lib/simulation";
import type {
  AlertLatencySample,
  SimulationConfig,
  SimulationEvent,
  SimulationNotice,
  SimulationSnapshot,
} from "@/types/simulation";

const API_URL = (process.env.NEXT_PUBLIC_SIMULATION_API_URL || "http://localhost:3001").replace(/\/$/, "");
const SNAPSHOT_INTERVAL_MS = 5_000;
const MAX_LATENCY_SAMPLES = 50;
const MAX_PENDING_ALERTS = 200;
const DISCONNECT_AFTER_MS = 10_000;

interface PendingAlert {
  emittedAt: number;
  receivedAt: number;
}

// Eventos que podem virar aviso crítico (ver noticeForEvent em lib/simulation)
function mayRaiseCriticalAlert(event: SimulationEvent) {
  return event.eventType === "gate.unavailable"
    || event.eventType === "queue.surge"
    || event.riskLevel === "high";
}

export function useSimulation() {
  const [state, setState] = useState(initialSimulationState);
  const [config, setConfig] = useState<SimulationConfig | null>(null);
  const [connection, setConnection] = useState<"connecting" | "connected" | "reconnecting" | "disconnected">("connecting");
  const [alertLatencies, setAlertLatencies] = useState<AlertLatencySample[]>([]);
  // Eventos ao vivo aguardando o alerta aparecer na tela, por eventId
  const pendingAlerts = useRef(new Map<string, PendingAlert>());
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    let stream: EventSource | null = null;
    let syncing = false;
    let needsResync = false;
    let queuedEvents: SimulationEvent[] = [];
    let initialSyncFailed = false;
    let hasOpened = false;
    let streamOpenedAt = Infinity;

    let disconnectTimer: ReturnType<typeof setTimeout> | undefined;

    function clearDisconnectTimer() {
      clearTimeout(disconnectTimer);
      disconnectTimer = undefined;
    }

    // Depois de disparar, o timer continua "armado" de propósito: evita reagendar a cada tentativa falha.
    function scheduleDisconnect() {
      if (disconnectTimer) return;
      disconnectTimer = setTimeout(() => {
        if (active) setConnection("disconnected");
      }, DISCONNECT_AFTER_MS);
    }

    async function syncSnapshot() {
      if (syncing) return;
      syncing = true;
      try {
        const [gatesResponse, configResponse] = await Promise.all([
          fetch(`${API_URL}/simulation/gates`, { cache: "no-store" }),
          fetch(`${API_URL}/simulation/config`, { cache: "no-store" }),
        ]);
        if (!gatesResponse.ok || !configResponse.ok) throw new Error("Backend da simulação indisponível");

        const [snapshot, nextConfig] = await Promise.all([
          gatesResponse.json() as Promise<SimulationSnapshot>,
          configResponse.json() as Promise<SimulationConfig>,
        ]);
        if (!active) return;

        setConfig(nextConfig);
        const pending = queuedEvents;
        queuedEvents = [];
        setState((previous) => pending.reduce(
          applySimulationEvent,
          hydrateSimulation(previous, snapshot)
        ));
        initialSyncFailed = false;
      } catch {
        if (!active) return;
        const pending = queuedEvents;
        queuedEvents = [];
        setState((previous) => pending.reduce(applySimulationEvent, previous));
        initialSyncFailed = true;
      } finally {
        syncing = false;
        if (active && needsResync) {
          needsResync = false;
          void syncSnapshot();
        }
      }
    }

    function trackAlertLatency(event: SimulationEvent) {
      const pending = pendingAlerts.current;
      if (event.eventType === "simulation.reset") pending.clear();

      const receivedAt = Date.now();
      const emittedAt = Date.parse(event.emittedAt);
      // Replay do SSE (emitido antes de conectar) e aba em segundo plano distorcem a medição.
      if (emittedAt < streamOpenedAt || document.visibilityState !== "visible") return;
      if (!mayRaiseCriticalAlert(event)) return;

      pending.set(event.eventId, { emittedAt, receivedAt });
      if (pending.size > MAX_PENDING_ALERTS) pending.delete(pending.keys().next().value!);
    }

    function openStream() {
      if (!active) return;
      stream = new EventSource(`${API_URL}/events/stream?replay=20`);
      stream.onopen = () => {
        if (!active) return;
        streamOpenedAt = Date.now();
        clearDisconnectTimer();
        setConnection("connected");
        if (hasOpened || initialSyncFailed) void syncSnapshot();
        hasOpened = true;
      };
      stream.onmessage = ({ data }) => {
        if (!active) return;
        let event: SimulationEvent;
        try {
          event = JSON.parse(data) as SimulationEvent;
        } catch {
          return;
        }
        trackAlertLatency(event);
        if (syncing) queuedEvents.push(event);
        else setState((previous) => applySimulationEvent(previous, event));

        if (event.eventType === "simulation.reset") {
          if (syncing) needsResync = true;
          else void syncSnapshot();
        }
      };
      stream.onerror = () => {
        if (!active) return;
        // O navegador desistiu de vez: não vai mais tentar sozinho.
        if (stream?.readyState === EventSource.CLOSED) {
          clearDisconnectTimer();
          setConnection("disconnected");
          return;
        }
        // Sem esse "prev", cada tentativa falha (a cada 3 s) tiraria o estado vermelho.
        setConnection((prev) =>
          prev === "disconnected" ? prev : "reconnecting",
        );
        scheduleDisconnect();
      };
    }

    // O replay do SSE cobre eventos publicados entre o snapshot inicial e a abertura do stream.
    void syncSnapshot().then(openStream);
    const interval = setInterval(() => { void syncSnapshot(); }, SNAPSHOT_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(interval);
      stream?.close();
      clearDisconnectTimer();
    };
  }, [attempt]);

  const retry = useCallback(() => {
    setConnection("connecting");
    setAttempt((value) => value + 1); // reexecuta o efeito: fecha o stream antigo e abre um novo
  }, []);

  // Chamado pelo painel depois que o aviso crítico foi pintado na tela.
  const reportAlertVisible = useCallback((notice: SimulationNotice) => {
    const pending = pendingAlerts.current.get(notice.id);
    if (!pending) return;
    pendingAlerts.current.delete(notice.id);

    const sample: AlertLatencySample = {
      eventId: notice.id,
      transportMs: pending.receivedAt - pending.emittedAt,
      visibleMs: Date.now() - pending.emittedAt,
    };
    console.info(`[latência] ${sample.eventId} alerta visível em ${sample.visibleMs} ms (transporte ${sample.transportMs} ms)`);
    setAlertLatencies((previous) => [...previous, sample].slice(-MAX_LATENCY_SAMPLES));
  }, []);

  return { ...state, config, connection, alertLatencies, reportAlertVisible, retry };
}
