import { target } from "@/lib/target";

const ALLOWED_PATHS = /^(health|events|readings|events\/[0-9a-f-]{36})$/i;

export async function GET(req: Request) {
  const params = new URL(req.url).searchParams;
  const path = params.get("path") ?? "";
  if (!ALLOWED_PATHS.test(path)) return Response.json({ error: "path not allowed" }, { status: 400 });
  params.delete("path");

  const { url, key } = target();
  try {
    const res = await fetch(`${url}/api/${path}?${params}`, {
      headers: { "x-api-key": key },
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    return new Response(await res.text(), { status: res.status, headers: { "content-type": "application/json" } });
  } catch (err) {
    return Response.json({ error: `Integration API unreachable: ${(err as Error).message}` }, { status: 502 });
  }
}
