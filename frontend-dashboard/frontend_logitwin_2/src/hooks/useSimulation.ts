"use client";

import { useEffect, useState } from "react";
import {
  applySimulationEvent,
  hydrateSimulation,
  initialSimulationState,
} from "@/lib/simulation";
import type {
  SimulationConfig,
  SimulationEvent,
  SimulationSnapshot,
} from "@/types/simulation";

const API_URL = (process.env.NEXT_PUBLIC_SIMULATION_API_URL || "http://localhost:3001").replace(/\/$/, "");
const SNAPSHOT_INTERVAL_MS = 5_000;

export function useSimulation() {
  const [state, setState] = useState(initialSimulationState);
  const [config, setConfig] = useState<SimulationConfig | null>(null);
  const [connection, setConnection] = useState<"connecting" | "connected" | "reconnecting">("connecting");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let stream: EventSource | null = null;
    let syncing = false;
    let needsResync = false;
    let queuedEvents: SimulationEvent[] = [];
    let initialSyncFailed = false;
    let hasOpened = false;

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
        setError(null);
        initialSyncFailed = false;
      } catch {
        if (!active) return;
        const pending = queuedEvents;
        queuedEvents = [];
        setState((previous) => pending.reduce(applySimulationEvent, previous));
        setError("Não foi possível consultar as docas. Verifique se o backend está na porta 3001.");
        initialSyncFailed = true;
      } finally {
        syncing = false;
        if (active && needsResync) {
          needsResync = false;
          void syncSnapshot();
        }
      }
    }

    function openStream() {
      if (!active) return;
      stream = new EventSource(`${API_URL}/events/stream?replay=20`);
      stream.onopen = () => {
        if (!active) return;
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
        if (syncing) queuedEvents.push(event);
        else setState((previous) => applySimulationEvent(previous, event));

        if (event.eventType === "simulation.reset") {
          if (syncing) needsResync = true;
          else void syncSnapshot();
        }
      };
      stream.onerror = () => {
        if (active) setConnection("reconnecting");
      };
    }

    // O replay do SSE cobre eventos publicados entre o snapshot inicial e a abertura do stream.
    void syncSnapshot().then(openStream);
    const interval = setInterval(() => { void syncSnapshot(); }, SNAPSHOT_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(interval);
      stream?.close();
    };
  }, []);

  return { ...state, config, connection, error };
}
