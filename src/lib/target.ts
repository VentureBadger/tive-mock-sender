import { createHmac } from "node:crypto";
import type { BatchResponse, EventRow, EventsPage, WebhookResponse } from "./api-types";

export interface SendResult {
  http_status: number;
  latency_ms: number;
  capture_ms: number;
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
    const ms = elapsed();
    return { http_status: res.status, latency_ms: ms, capture_ms: ms, path: "direct", request_id: requestId, response, sent_at: sentAt };
  } catch (err) {
    const { name, message, cause } = err as Error & { cause?: { code?: string; message?: string } };
    let error = message;
    const reason = cause?.code ?? cause?.message;
    if (reason) error = `${message}: ${reason}`;
    if (name === "TimeoutError") error = "Timed out after 20s";
    const ms = elapsed();
    return { http_status: 0, latency_ms: ms, capture_ms: ms, path: "direct", request_id: null, response: null, sent_at: sentAt, error };
  }
}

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

function itemRequestIds(body: string, requestId: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return [requestId];
  }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100) return [requestId];
  return parsed.map((_, i) => `${requestId}:${i}`);
}

async function waitForEvents(requestIds: string[], elapsed: () => number): Promise<(EventRow | null)[]> {
  const { url, key } = target();
  const found: (EventRow | null)[] = requestIds.map(() => null);
  while (elapsed() < PROCESS_TIMEOUT_MS) {
    for (const [i, requestId] of requestIds.entries()) {
      if (!found[i]) found[i] = await findEvent(url, key, requestId);
    }
    if (found.every((e) => e !== null)) break;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return found;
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
  if (captured.http_status === 0) return null;
  if (captured.http_status !== 202 || !captured.request_id) return captured;

  const requestIds = itemRequestIds(body, captured.request_id);
  const events = await waitForEvents(requestIds, elapsed);
  const result: SendResult = { ...captured, path: "queue", latency_ms: elapsed() };
  const isBatch = requestIds[0] !== captured.request_id;
  if (isBatch) {
    result.response = batchOf(captured.request_id, events);
  } else {
    result.response = events[0];
  }
  if (events.some((e) => e === null)) {
    result.error = `Queued at the edge but not processed within ${PROCESS_TIMEOUT_MS / 1000} s`;
  }
  return result;
}

export async function deliver(body: string, opts: { invalidKey?: boolean } = {}): Promise<SendResult> {
  const { url, edge, key } = target();
  let apiKey = key;
  if (opts.invalidKey) apiKey = INVALID_KEY;
  if (edge) {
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
