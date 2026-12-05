/**
 * The integration API this sender talks to. Configured server-side only: the
 * browser never sees the API key, and the target cannot be pointed at an
 * arbitrary host from the UI.
 */
export function target() {
  const url = (process.env.INTEGRATION_API_URL ?? "http://localhost:3100").replace(/\/+$/, "");
  const key = process.env.INTEGRATION_API_KEY ?? "";
  return { url, key };
}

export interface SendResult {
  http_status: number;
  latency_ms: number;
  request_id: string | null;
  response: unknown;
  sent_at: string;
  error?: string;
}

/** POST a raw body to the webhook, timing the round trip. Network failures are reported, not thrown. */
/** Provider endpoints this sender may post to. */
export const PROVIDERS = ["tive", "elpro"] as const;
export type ProviderSlug = (typeof PROVIDERS)[number];

export async function sendToWebhook(
  body: string,
  opts: { invalidKey?: boolean; requestId?: string; provider?: ProviderSlug } = {},
): Promise<SendResult> {
  const { url, key } = target();
  const sentAt = new Date().toISOString();
  const started = performance.now();
  try {
    const res = await fetch(`${url}/api/webhook/${opts.provider ?? "tive"}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": opts.invalidKey ? "pxf_definitely_not_a_valid_key" : key,
        "user-agent": "tive-mock-sender/1.0",
        ...(opts.requestId ? { "x-request-id": opts.requestId } : {}),
      },
      body,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const text = await res.text();
    let response: unknown = text;
    try {
      response = JSON.parse(text);
    } catch {
      /* non-JSON response body: keep text */
    }
    return {
      http_status: res.status,
      latency_ms: Math.round(performance.now() - started),
      request_id: res.headers.get("x-request-id"),
      response,
      sent_at: sentAt,
    };
  } catch (err) {
    return {
      http_status: 0,
      latency_ms: Math.round(performance.now() - started),
      request_id: null,
      response: null,
      sent_at: sentAt,
      error: (err as Error).name === "TimeoutError" ? "Timed out after 20s" : String((err as Error).message ?? err),
    };
  }
}
