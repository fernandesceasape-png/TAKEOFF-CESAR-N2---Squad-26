import { NextResponse } from "next/server";
import { isRiskStateResponse } from "@/lib/risk";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3001";
const BACKEND_TIMEOUT_MS = 5_000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export const dynamic = "force-dynamic";
export const revalidate = 0;

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE_HEADERS });
}

export async function GET() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BACKEND_TIMEOUT_MS);
  try {
    const response = await fetch(`${BACKEND_URL}/risk/state`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return errorResponse(`Backend retornou ${response.status}`, response.status);

    const payload: unknown = await response.json();
    if (!isRiskStateResponse(payload)) return errorResponse("Resposta de risco inválida", 502);
    return NextResponse.json(payload, { headers: NO_STORE_HEADERS });
  } catch (err) {
    const message = (err as { name?: string } | null)?.name === "AbortError"
      ? "O serviço de risco demorou para responder"
      : "Não foi possível consultar o serviço de risco";
    console.error("[API /risk/state]", err);
    return errorResponse(message, (err as { name?: string } | null)?.name === "AbortError" ? 504 : 502);
  } finally {
    clearTimeout(timeout);
  }
}
