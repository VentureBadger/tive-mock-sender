import { target } from "@/lib/target";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Only these read endpoints of the integration API can be reached through the proxy.
const ALLOWED = /^(health|events|readings|events\/[0-9a-f-]{36})$/i;

/** GET /api/proxy?path=events&status=rejected -> GET {API}/api/events?status=rejected */
export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const path = params.get("path") ?? "";
  if (!ALLOWED.test(path)) return Response.json({ error: "path not allowed" }, { status: 400 });
  params.delete("path");

  const { url, key } = target();
  try {
    const res = await fetch(`${url}/api/${path}?${params}`, {
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    const body = await res.text();
    return new Response(body, { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
  } catch (err) {
    return Response.json({ error: `Integration API unreachable: ${(err as Error).message}` }, { status: 502 });
  }
}
