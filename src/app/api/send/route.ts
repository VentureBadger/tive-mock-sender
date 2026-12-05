import { sendToWebhook } from "@/lib/target";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** POST { body: string, invalidKey?: boolean } -> forwards body verbatim to the integration webhook. */
export async function POST(req: Request) {
  let input: { body?: unknown; invalidKey?: unknown };
  try {
    input = await req.json();
  } catch {
    return Response.json({ error: "Expected JSON { body: string }" }, { status: 400 });
  }
  if (typeof input.body !== "string" || input.body.length === 0) {
    return Response.json({ error: "body must be a non-empty string" }, { status: 400 });
  }
  if (input.body.length > 1_000_000) {
    return Response.json({ error: "body too large (1 MB max)" }, { status: 413 });
  }
  return Response.json(await sendToWebhook(input.body, { invalidKey: input.invalidKey === true }));
}
