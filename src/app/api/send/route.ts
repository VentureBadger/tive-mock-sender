import { isJsonRequest, PROVIDERS, sendToWebhook, sendViaEdge, target, type ProviderSlug } from "@/lib/target";

export const maxDuration = 30;

const MAX_BODY_CHARS = 1_000_000;

export async function POST(req: Request) {
  if (!isJsonRequest(req)) return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  const input: { body?: unknown; invalidKey?: unknown; provider?: unknown; viaEdge?: unknown } = (await req.json().catch(() => null)) ?? {};
  if (typeof input.body !== "string" || input.body.length === 0) {
    return Response.json({ error: "Expected JSON { body: non-empty string }" }, { status: 400 });
  }
  if (input.body.length > MAX_BODY_CHARS) return Response.json({ error: "body too large (1 MB max)" }, { status: 413 });
  const provider = (input.provider ?? "tive") as ProviderSlug;
  if (!PROVIDERS.includes(provider)) {
    return Response.json({ error: `provider must be one of ${PROVIDERS.join(", ")}` }, { status: 400 });
  }
  if (input.viaEdge === true) {
    const { edge } = target();
    if (!edge) return Response.json({ error: "EDGE_URL is not configured" }, { status: 400 });
    if (input.body.trimStart().startsWith("[")) return Response.json({ error: "Send batches directly, not through the edge" }, { status: 400 });
    return Response.json(await sendViaEdge(input.body, provider, edge));
  }
  return Response.json(await sendToWebhook(input.body, { invalidKey: input.invalidKey === true, provider }));
}
