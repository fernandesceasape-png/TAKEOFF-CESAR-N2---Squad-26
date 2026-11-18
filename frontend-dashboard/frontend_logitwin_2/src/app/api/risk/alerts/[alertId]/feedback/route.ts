import { NextResponse, type NextRequest } from "next/server";
import { isRiskAlert } from "@/lib/risk";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3001";
const BACKEND_TIMEOUT_MS = 5_000;
const NO_STORE_HEADERS = { "Cache-Control": "no-store, no-cache, must-revalidate" };

export const dynamic = "force-dynamic";
export const revalidate = 0;

function errorResponse(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE_HEADERS });
}

// P7: reconhecimento, descarte ou ação humana sobre um alerta de risco.
export async function POST(request: NextRequest, { params }: { params: { alertId: string } }) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return errorResponse("Ação não autorizada", 403);
  if (!/^ALR-\d{1,12}$/.test(params.alertId)) return errorResponse("Alerta inválido", 400);
  if (!request.headers.get("content-type")?.startsWith("application/json")) {
    return errorResponse("Envie a resposta em JSON", 400);
  }

  const raw = await request.text();
  if (raw.length > 16_000) return errorResponse("Resposta muito longa", 400);
  try {
    JSON.parse(raw);
  } catch {
    return errorResponse("Resposta inválida", 400);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), BACKEND_TIMEOUT_MS);
  try {
    const response = await fetch(`${BACKEND_URL}/risk/alerts/${encodeURIComponent(params.alertId)}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: raw,
      cache: "no-store",
      signal: controller.signal,
    });
    if (!response.ok) return errorResponse("Não foi possível registrar a resposta", response.status);

    const payload: unknown = await response.json();
    if (!isRiskAlert(payload)) return errorResponse("Resposta inválida do serviço de risco", 502);
    return NextResponse.json(payload, { status: response.status, headers: NO_STORE_HEADERS });
  } catch (err) {
    const aborted = (err as { name?: string } | null)?.name === "AbortError";
    console.error("[API /risk/alerts/feedback]", err);
    return errorResponse(aborted ? "O serviço de risco demorou para responder" : "Não foi possível registrar a resposta", aborted ? 504 : 502);
  } finally {
    clearTimeout(timeout);
  }
}
