import type { SendResult } from "./target";

export function storedEventId(result: SendResult): string | null {
  const response = result.response;
  if (!response || typeof response !== "object") return null;
  const fields = response as { event_id?: unknown; id?: unknown };
  if (result.path === "queue" && typeof fields.id === "string") return fields.id;
  if (typeof fields.event_id === "string") return fields.event_id;
  return null;
}

export function queueTiming(result: SendResult): string | null {
  if (result.path !== "queue") return null;
  if (result.capture_ms === undefined) return null;
  const edge = `Edge answered ${result.http_status} in ${result.capture_ms} ms`;
  if (result.response === null) return edge;
  const seconds = (result.latency_ms / 1000).toFixed(1);
  return `${edge} · stored by the queue consumer after ${seconds} s`;
}
