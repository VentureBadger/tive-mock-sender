import { createHmac } from "node:crypto";
import type { BatchResponse, EventRow, EventsPage, WebhookResponse } from "./api-types";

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

function tiveSignature(secret: string, body: string) {
  const t = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("base64")}`;
}

async function timedPost(url: string, body: string, key: string): Promise<SendResult> {
  const secret = process.env.TIVE_WEBHOOK_SECRET;
  const signature: Record<string, string> = secret ? { "x-tive-signature": tiveSignature(secret, body) } : {};
  const sentAt = new Date().toISOString();
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "user-agent": "tive-mock-sender/1.0", ...signature },
      body,
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const response = parseJsonOrText(await res.text());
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

const TIMED_OUT = "Timed out after 20s";
const POLL_MS = 250;
const PROCESS_TIMEOUT_MS = 15_000;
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

function batchLength(body: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.length;
}

async function waitForEvents(requestId: string, itemCount: number, elapsed: () => number): Promise<EventRow | (EventRow | null)[] | null> {
  const { url, key } = target();
  const items: (EventRow | null)[] = new Array(itemCount).fill(null);
  while (elapsed() < PROCESS_TIMEOUT_MS) {
    const whole = await findEvent(url, key, requestId);
    if (whole) return whole;
    for (let i = 0; i < itemCount; i++) {
      if (elapsed() >= PROCESS_TIMEOUT_MS) break;
      if (!items[i]) items[i] = await findEvent(url, key, `${requestId}:${i}`);
    }
    if (itemCount > 0 && items.every((e) => e !== null)) return items;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  if (itemCount > 0) return items;
  return null;
}

function batchOf(requestId: string, events: (EventRow | null)[]): BatchResponse {
  const results: BatchResponse["results"] = [];
  const summary: BatchResponse["summary"] = {};
  for (const event of events) {
    if (event) {
      results.push(event);
      summary[event.status] = (summary[event.status] ?? 0) + 1;
    } else {
      results.push({ request_id: requestId, status: "error", error: "not processed in time", retry: true });
      summary.error = (summary.error ?? 0) + 1;
    }
  }
  return { request_id: requestId, count: events.length, summary, results };
}

async function deliverViaQueue(body: string, edge: string, key: string): Promise<SendResult | null> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const captured = await timedPost(`${edge}/api/webhook/tive`, body, key);
  const unreachable = captured.http_status === 0 && captured.error !== TIMED_OUT;
  if (unreachable) return null;
  if (captured.http_status !== 202 || !captured.request_id) return captured;

  const result: SendResult = { ...captured, path: "queue", capture_ms: captured.latency_ms };
  const itemCount = batchLength(body) ?? 0;
  const found = await waitForEvents(captured.request_id, itemCount, elapsed);
  result.latency_ms = elapsed();
  let missing = found === null;
  if (Array.isArray(found)) {
    result.response = batchOf(captured.request_id, found);
    missing = found.some((e) => e === null);
  } else {
    result.response = found;
  }
  if (missing) {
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
