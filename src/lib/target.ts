import type { WebhookResponse } from "./api-types";

export const PROVIDERS = ["tive", "elpro"] as const;
export type ProviderSlug = (typeof PROVIDERS)[number];

export interface SendResult {
  http_status: number;
  latency_ms: number;
  request_id: string | null;
  response: WebhookResponse | string | null;
  sent_at: string;
  error?: string;
}

export function target() {
  const url = (process.env.INTEGRATION_API_URL ?? "http://localhost:3100").replace(/\/+$/, "");
  return { url, key: process.env.INTEGRATION_API_KEY ?? "" };
}

function parseJsonOrText(text: string): WebhookResponse | string {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function sendToWebhook(body: string, opts: { invalidKey?: boolean; provider?: ProviderSlug } = {}): Promise<SendResult> {
  const { url, key } = target();
  const sentAt = new Date().toISOString();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const res = await fetch(`${url}/api/webhook/${opts.provider ?? "tive"}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": opts.invalidKey ? "pxf_definitely_not_a_valid_key" : key,
        "user-agent": "tive-mock-sender/1.0",
      },
      body,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const response = parseJsonOrText(await res.text());
    return { http_status: res.status, latency_ms: elapsed(), request_id: res.headers.get("x-request-id"), response, sent_at: sentAt };
  } catch (err) {
    const { name, message, cause } = err as Error & { cause?: { code?: string; message?: string } };
    const error = name === "TimeoutError" ? "Timed out after 20s" : [message, cause?.code ?? cause?.message].filter(Boolean).join(": ");
    return { http_status: 0, latency_ms: elapsed(), request_id: null, response: null, sent_at: sentAt, error };
  }
}

export function isJsonRequest(req: Request) {
  return /^application\/json\b/i.test(req.headers.get("content-type") ?? "");
}
