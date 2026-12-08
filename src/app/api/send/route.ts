import { deliver, isJsonRequest } from "@/lib/target";

export const maxDuration = 30;

const MAX_BODY_CHARS = 1_000_000;

export async function POST(req: Request) {
  if (!isJsonRequest(req)) return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  const input: { body?: unknown; invalidKey?: unknown; viaEdge?: unknown } = (await req.json().catch(() => null)) ?? {};
  if (typeof input.body !== "string" || input.body.length === 0) {
    return Response.json({ error: "Expected JSON { body: non-empty string }" }, { status: 400 });
  }
  if (input.body.length > MAX_BODY_CHARS) return Response.json({ error: "body too large (1 MB max)" }, { status: 413 });
  const opts = { invalidKey: input.invalidKey === true, viaEdge: input.viaEdge === true };
  const result = await deliver(input.body, opts);
  return Response.json(result);
}
