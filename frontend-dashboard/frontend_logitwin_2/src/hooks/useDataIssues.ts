"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { buildDataIssuesQuery } from "@/lib/dataIssues";
import { isDataIssuesResponse } from "@/lib/issueWorkflow";
import type { DataIssueFilters, DataIssuesResponse } from "@/types/dataIssues";

const POLLING_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 8_000;

const LOAD_ERROR = "Tente novamente em alguns instantes.";
const TIMEOUT_ERROR = "O sistema demorou para responder. Tente novamente em alguns instantes.";
const NETWORK_ERROR = "Verifique sua internet e tente novamente.";

// Evita exibir "Failed to fetch", "Backend indisponível" ou "Erro HTTP 500".
const TECHNICAL_MESSAGE = /backend|http|fetch|failed|indispon[ií]vel/i;

function friendlyMessage(message: string): string {
  const text = message.trim();
  return text && !TECHNICAL_MESSAGE.test(text) ? text : LOAD_ERROR;
}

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
      controllerRef.current?.abort();
      controllerRef.current = null;
      setError(filterError);
      setLoading(false);
      return;
    }

    // Troca de filtro cancela a busca anterior: resposta antiga não sobrescreve a nova.
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (!silent) setLoading(true);

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch(`/api/data-issues${query ? `?${query}` : ""}`, {
        headers: { "Cache-Control": "no-cache" },
        signal:  controller.signal,
      });

      const body = await res.json().catch(() => null);

      if (!res.ok) {
        const serverMessage = typeof body?.error === "string" ? body.error : "";
        throw new Error(friendlyMessage(serverMessage));
      }

      if (!isDataIssuesResponse(body)) throw new Error(LOAD_ERROR);
      if (controller.signal.aborted || controllerRef.current !== controller) return;

      setData(body as DataIssuesResponse);
      setError(null);
    } catch (err) {
      if (controllerRef.current !== controller) return;
      if (controller.signal.aborted && !timedOut) return;

      const message = timedOut
        ? TIMEOUT_ERROR
        : err instanceof TypeError
          ? NETWORK_ERROR
          : friendlyMessage(err instanceof Error ? err.message : "");

      setError(message);
      console.error("[useDataIssues]", err);
    } finally {
      clearTimeout(timeout);
      if (controllerRef.current !== controller) return;
      if ((!controller.signal.aborted || timedOut) && !silent) setLoading(false);
    }
  }, [query, filterError]);

  useEffect(() => {
    fetchData(false);
    const interval = setInterval(() => fetchData(true), POLLING_INTERVAL_MS);
    return () => {
      clearInterval(interval);
      controllerRef.current?.abort();
      controllerRef.current = null;
    };
  }, [fetchData]);

  return { data, loading, error, refetch: () => fetchData(false) };
}
