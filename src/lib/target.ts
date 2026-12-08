import { createHmac } from "node:crypto";
import type { EventRow, EventsPage, WebhookResponse } from "./api-types";

export interface SendResult {
  http_status: number;
  latency_ms: number;
  capture_ms?: number;
  path: "queue" | "direct";
  request_id: string | null;
  response: WebhookResponse | EventRow | string | null;
  sent_at: string;
  error?: string;
  note?: string;
}

const TIMED_OUT = "Timed out after 20s";
const POLL_MS = 250;
const PROCESS_TIMEOUT_MS = 15_000;

function withoutTrailingSlash(url: string) {
  return url.replace(/\/+$/, "");
}

export function target() {
  let url = "http://localhost:3100";
  if (process.env.INTEGRATION_API_URL) url = withoutTrailingSlash(process.env.INTEGRATION_API_URL);
  let edge: string | null = null;
  if (process.env.EDGE_URL) edge = withoutTrailingSlash(process.env.EDGE_URL);
  const key = process.env.INTEGRATION_API_KEY ?? "";
  return { url, edge, key };
}

function parseJsonOrText(text: string): WebhookResponse | string {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function tiveSignature(secret: string, body: string) {
  const t = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
  const hmac = createHmac("sha256", secret);
  hmac.update(`${t}.${body}`);
  const v1 = hmac.digest("base64");
  return `t=${t},v1=${v1}`;
}

async function timedPost(url: string, body: string, key: string): Promise<SendResult> {
  const secret = process.env.TIVE_WEBHOOK_SECRET;
  const headers: Record<string, string> = { "content-type": "application/json", "x-api-key": key, "user-agent": "tive-mock-sender/1.0" };
  if (secret) headers["x-tive-signature"] = tiveSignature(secret, body);
  const sentAt = new Date().toISOString();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const text = await res.text();
    const response = parseJsonOrText(text);
    const requestId = res.headers.get("x-request-id");
    return { http_status: res.status, latency_ms: elapsed(), path: "direct", request_id: requestId, response, sent_at: sentAt };
  } catch (err) {
    const { name, message, cause } = err as Error & { cause?: { code?: string; message?: string } };
    let error = message;
    const reason = cause?.code ?? cause?.message;
    if (reason) error = `${message}: ${reason}`;
    if (name === "TimeoutError") error = TIMED_OUT;
    return { http_status: 0, latency_ms: elapsed(), path: "direct", request_id: null, response: null, sent_at: sentAt, error };
  }
}
const INVALID_KEY = "pxf_definitely_not_a_valid_key";

async function findEvent(url: string, key: string, requestId: string): Promise<EventRow | null> {
  try {
    const res = await fetch(`${url}/api/events?request_id=${encodeURIComponent(requestId)}&limit=10`, {
      headers: { "x-api-key": key },
      cache: "no-store",
      signal: AbortSignal.timeout(2_000),
    });
    if (!res.ok) return null;
    const { events } = (await res.json()) as EventsPage;
    const stored = events.find((e) => e.status !== "duplicate");
    if (stored) return stored;
    return events[0] ?? null;
  } catch {
    return null;
  }
}

async function waitForEvent(requestId: string, elapsed: () => number): Promise<EventRow | null> {
  const { url, key } = target();
  while (elapsed() < PROCESS_TIMEOUT_MS) {
    const event = await findEvent(url, key, requestId);
    if (event) return event;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return null;
}

async function deliverViaQueue(body: string, edge: string, key: string): Promise<SendResult | null> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const captured = await timedPost(`${edge}/api/webhook/tive`, body, key);
  const unreachable = captured.http_status === 0 && captured.error !== TIMED_OUT;
  if (unreachable) return null;
  if (captured.http_status !== 202 || !captured.request_id) return captured;

  const result: SendResult = { ...captured, path: "queue", capture_ms: captured.latency_ms };
  const found = await waitForEvent(captured.request_id, elapsed);
  result.latency_ms = elapsed();
  result.response = found;
  if (found === null) {
    result.error = `Queued at the edge but not stored within ${PROCESS_TIMEOUT_MS / 1000} s; the API may be refusing it (see the edge logs)`;
  }
  return result;
}

export async function deliver(body: string, opts: { invalidKey?: boolean; viaEdge?: boolean } = {}): Promise<SendResult> {
  const { url, edge, key } = target();
  let apiKey = key;
  if (opts.invalidKey) apiKey = INVALID_KEY;
  if (opts.viaEdge && edge) {
    const viaQueue = await deliverViaQueue(body, edge, apiKey);
    if (viaQueue) return viaQueue;
    const direct = await timedPost(`${url}/api/webhook/tive`, body, apiKey);
    return { ...direct, note: "Edge unreachable; sent to the API directly" };
  }
  return timedPost(`${url}/api/webhook/tive`, body, apiKey);
}

export function isJsonRequest(req: Request) {
  return /^application\/json\b/i.test(req.headers.get("content-type") ?? "");
}
