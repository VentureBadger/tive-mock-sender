import type { EventRow, EventsPage, WebhookResponse } from "./api-types";

export const PROVIDERS = ["tive", "elpro"] as const;
export type ProviderSlug = (typeof PROVIDERS)[number];

export interface SendResult {
  http_status: number;
  latency_ms: number;
  request_id: string | null;
  response: WebhookResponse | EventRow | string | null;
  sent_at: string;
  error?: string;
}

export function target() {
  const url = (process.env.INTEGRATION_API_URL ?? "http://localhost:3100").replace(/\/+$/, "");
  const edge = process.env.EDGE_URL?.replace(/\/+$/, "") || null;
  return { url, edge, key: process.env.INTEGRATION_API_KEY ?? "" };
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

const POLL_MS = 250;
const PROCESS_TIMEOUT_MS = 15_000;

async function findEvent(url: string, key: string, requestId: string): Promise<EventRow | null> {
  try {
    const res = await fetch(`${url}/api/events?request_id=${encodeURIComponent(requestId)}&limit=10`, {
      headers: { "x-api-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const { events } = (await res.json()) as EventsPage;
    return events.find((e) => e.status !== "duplicate") ?? events[0] ?? null;
  } catch {
    return null;
  }
}

export async function sendViaEdge(body: string, provider: ProviderSlug, edge: string): Promise<SendResult> {
  const { url, key } = target();
  const sentAt = new Date().toISOString();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const res = await fetch(`${edge}/api/webhook/${provider}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "user-agent": "tive-mock-sender/1.0" },
      body,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const queued = parseJsonOrText(await res.text());
    const requestId = res.headers.get("x-request-id");
    if (res.status !== 202 || !requestId) {
      return { http_status: res.status, latency_ms: elapsed(), request_id: requestId, response: queued, sent_at: sentAt };
    }
    while (performance.now() - started < PROCESS_TIMEOUT_MS) {
      const event = await findEvent(url, key, requestId);
      if (event) return { http_status: 202, latency_ms: elapsed(), request_id: requestId, response: event, sent_at: sentAt };
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    const error = `Queued at the edge but not processed within ${PROCESS_TIMEOUT_MS / 1000} s`;
    return { http_status: 202, latency_ms: elapsed(), request_id: requestId, response: queued, sent_at: sentAt, error };
  } catch (err) {
    return { http_status: 0, latency_ms: elapsed(), request_id: null, response: null, sent_at: sentAt, error: String(err) };
  }
}

export function isJsonRequest(req: Request) {
  return /^application\/json\b/i.test(req.headers.get("content-type") ?? "");
}
