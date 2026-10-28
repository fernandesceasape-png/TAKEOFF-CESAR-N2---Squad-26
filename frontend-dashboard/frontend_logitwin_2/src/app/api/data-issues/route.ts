/**
 * API Route: GET /api/data-issues
 *
 * Proxy para o registro de inconsistências do backend (P5 / H4).
 * Repassa os filtros e usa timeout curto para o painel não ficar preso.
 */

import { NextResponse, type NextRequest } from "next/server";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3001";
const BACKEND_TIMEOUT_MS = 5_000;

const LOAD_ERROR = "Tente novamente em alguns instantes.";
const TIMEOUT_ERROR = "O sistema demorou para responder. Tente novamente em alguns instantes.";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export const dynamic    = "force-dynamic";
export const revalidate = 0;

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE_HEADERS });
}

export async function GET(request: NextRequest) {
  try {
    const res = await fetch(`${BACKEND_URL}/data-issues${request.nextUrl.search}`, {
      headers: { Accept: "application/json" },
      cache:   "no-store",
      signal:  AbortSignal.timeout(BACKEND_TIMEOUT_MS),
    });

    const body = await res.json().catch(() => null);
    const isFilterError = res.status === 400 && Array.isArray(body?.details);

    if (!res.ok) {
      // 400 de validação pode ir com details; o resto vira mensagem de operador.
      if (isFilterError) {
        return NextResponse.json(body, { status: 400, headers: NO_STORE_HEADERS });
      }

      console.error(`[API /data-issues] backend respondeu ${res.status}`);
      return errorResponse(LOAD_ERROR, 502);
    }

    const hasExpectedShape = body
      && Array.isArray(body.value)
      && body.summary
      && typeof body.summary === "object"
      && body.options
      && typeof body.options === "object";

    if (!hasExpectedShape) {
      console.error("[API /data-issues] resposta do backend fora do contrato");
      return errorResponse(LOAD_ERROR, 502);
    }

    return NextResponse.json(body, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    console.error("[API /data-issues]", err);
    return errorResponse(isTimeout ? TIMEOUT_ERROR : LOAD_ERROR, isTimeout ? 504 : 502);
  }
}