"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isRiskStateResponse } from "@/lib/risk";
import type { RiskStateResponse } from "@/types/risk";

const POLLING_INTERVAL_MS = 10_000;
const REQUEST_TIMEOUT_MS = 8_000;
const LOAD_ERROR = "Não foi possível consultar as proteções da IA. Tente novamente em alguns instantes.";

interface UseRiskStateReturn {
  data: RiskStateResponse | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

export function useRiskState(): UseRiskStateReturn {
  const [data, setData] = useState<RiskStateResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const fetchData = useCallback(async (silent = false) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);
    if (!silent) setLoading(true);
    setError(null);

    try {
      const response = await fetch("/api/risk/state", {
        headers: { Accept: "application/json", "Cache-Control": "no-cache" },
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload: unknown = await response.json();
      if (!isRiskStateResponse(payload)) throw new Error("INVALID_RESPONSE");
      setData(payload);
    } catch (err) {
      const aborted = (err as { name?: string } | null)?.name === "AbortError";
      if (!aborted || timedOut) setError(LOAD_ERROR);
    } finally {
      clearTimeout(timeout);
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const interval = setInterval(() => fetchData(true), POLLING_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      controllerRef.current?.abort();
    };
  }, [fetchData]);

  return { data, loading, error, refetch: () => { void fetchData(); } };
}
