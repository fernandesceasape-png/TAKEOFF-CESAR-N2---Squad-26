"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { buildDataIssuesQuery } from "@/lib/dataIssues";
import type { DataIssueFilters, DataIssuesResponse } from "@/types/dataIssues";

const POLLING_INTERVAL_MS = 60_000;

interface UseDataIssuesReturn {
  data: DataIssuesResponse | null;
  loading: boolean;
  error: string | null;
  refetch: () => void;
}

export function useDataIssues(filters: DataIssueFilters): UseDataIssuesReturn {
  const [data,    setData]    = useState<DataIssuesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  const { query, error: filterError } = buildDataIssuesQuery(filters);

  const fetchData = useCallback(async (silent = false) => {
    if (filterError) {
      setError(filterError);
      setLoading(false);
      return;
    }
    // Troca de filtro cancela a busca anterior: resposta antiga não sobrescreve a nova.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (!silent) setLoading(true);

    try {
      const res = await fetch(`/api/data-issues${query ? `?${query}` : ""}`, {
        headers: { "Cache-Control": "no-cache" },
        signal:  controller.signal,
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const details = Array.isArray(body?.details) ? `: ${body.details.join("; ")}` : "";
        throw new Error(`${body?.error ?? `Erro HTTP ${res.status}`}${details}`);
      }
      setData(body as DataIssuesResponse);
      setError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : "Erro desconhecido";
      setError(message);
      console.error("[useDataIssues]", message);
    } finally {
      if (!controller.signal.aborted && !silent) setLoading(false);
    }
  }, [query, filterError]);

  useEffect(() => {
    fetchData(false);
    const interval = setInterval(() => fetchData(true), POLLING_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      controllerRef.current?.abort();
    };
  }, [fetchData]);

  return { data, loading, error, refetch: () => fetchData(false) };
}
