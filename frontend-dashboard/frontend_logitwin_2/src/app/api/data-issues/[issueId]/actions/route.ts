import { NextResponse, type NextRequest } from "next/server";
import { isDataIssue, issueActionError } from "@/lib/issueWorkflow";

const BACKEND_URL = process.env.BACKEND_URL ?? "http://localhost:3001";
const headers = { "Cache-Control": "no-store" };
const error = (status: number) => NextResponse.json({ error: issueActionError(status) }, { status, headers });

export async function POST(request: NextRequest, { params }: { params: { issueId: string } }) {
  const origin = request.headers.get("origin");
  if (origin && origin !== request.nextUrl.origin) return error(403);
  if (!/^ISS-[a-f0-9]{12}$/.test(params.issueId)) return error(400);
  if (!request.headers.get("content-type")?.startsWith("application/json")) return error(400);
  try {
    const raw = await request.text();
    if (raw.length > 16_000) return error(400);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return error(400); }
    const response = await fetch(`${BACKEND_URL}/data-issues/${encodeURIComponent(params.issueId)}/actions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      cache: "no-store", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return error([400, 403, 404, 409].includes(response.status) ? response.status : 503);
    const result: unknown = await response.json();
    if (!isDataIssue(result)) return error(502);
    return NextResponse.json(result, { headers });
  } catch { return error(503); }
}
