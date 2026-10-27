/**
 * API Route: GET /api/data-issues
 *
 * Proxy para o registro de inconsistências do backend (P5 / H4).
 * Repassa os filtros como vieram e devolve o erro do backend com seus `details`,
 * para o painel mostrar o motivo exato de um filtro recusado.
 */

import { NextResponse, type NextRequest } from "next/server";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3001";

export const dynamic    = "force-dynamic";
export const revalidate = 0;

export async function GET(request: NextRequest) {
  try {
    const res = await fetch(`${BACKEND_URL}/data-issues${request.nextUrl.search}`, {
      headers: { Accept: "application/json" },
      cache:   "no-store",
    });
    const body = await res.json().catch(() => ({ error: `Backend retornou ${res.status}` }));

    return NextResponse.json(body, {
      status:  res.status,
      headers: { "Cache-Control": "no-store, no-cache, must-revalidate" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Erro interno";
    console.error("[API /data-issues]", message);
    return NextResponse.json({ error: "Backend indisponível" }, { status: 502 });
  }
}
