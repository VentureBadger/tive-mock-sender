import { describe, expect, it } from "vitest";
import { queueTiming, storedEventId } from "@/lib/stored";
import type { SendResult } from "@/lib/target";

const result = (fields: Partial<SendResult>): SendResult => ({
  http_status: 200,
  latency_ms: 2228,
  path: "direct",
  request_id: "r1",
  response: null,
  sent_at: "2026-12-08T00:00:00Z",
  ...fields,
});

describe("storedEventId", () => {
  it("uses event_id from a direct answer", () => {
    expect(storedEventId(result({ response: { event_id: "e1", status: "accepted" } as never }))).toBe("e1");
  });

  it("uses the stored event's id for a queued send", () => {
    expect(storedEventId(result({ path: "queue", http_status: 202, response: { id: "e2", status: "accepted" } as never }))).toBe("e2");
  });

  it("is null when nothing was stored", () => {
    expect(storedEventId(result({ response: "oops" }))).toBeNull();
    expect(storedEventId(result({ response: null }))).toBeNull();
  });
});

describe("queueTiming", () => {
  it("shows when the edge answered and when the reading was stored", () => {
    const queued = result({ path: "queue", http_status: 202, capture_ms: 363, response: { id: "e2" } as never });
    expect(queueTiming(queued)).toBe("Edge answered 202 in 363 ms · stored by the queue consumer after 2.2 s");
  });

  it("shows only the edge answer when the reading was not stored in time", () => {
    expect(queueTiming(result({ path: "queue", http_status: 202, capture_ms: 363 }))).toBe("Edge answered 202 in 363 ms");
  });

  it("is null for a direct send", () => {
    expect(queueTiming(result({ capture_ms: 10 }))).toBeNull();
  });
});
