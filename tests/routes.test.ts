import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as load } from "@/app/api/load/route";
import { GET as proxyGet } from "@/app/api/proxy/route";
import { POST as send } from "@/app/api/send/route";
import { freshDevice, meetsExpectation, SCENARIOS, scenariosFor } from "@/lib/scenarios";
import { proxy } from "@/proxy";

const json = (url: string, data: unknown) =>
  new Request(`http://sender${url}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

let calls: { url: string; body: string; key: string }[];

beforeEach(() => {
  calls = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body), key: (init.headers as Record<string, string>)["x-api-key"] });
    return Response.json({ status: "accepted", issues: [] }, { headers: { "x-request-id": "r1" } });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("/api/send", () => {
  it("forwards the body to the Tive webhook", async () => {
    const res = await send(json("/api/send", { body: "{}" }));
    expect((await res.json()).response.status).toBe("accepted");
    expect(calls.map((c) => [c.url.endsWith("/api/webhook/tive"), c.body])).toEqual([[true, "{}"]]);
  });

  it("signs Tive deliveries the way Tive does when a secret is set", async () => {
    vi.stubEnv("TIVE_WEBHOOK_SECRET", "s3cret");
    let signature = "";
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      signature = (init.headers as Record<string, string>)["x-tive-signature"];
      return Response.json({ status: "accepted" });
    });
    await send(json("/api/send", { body: "{}" }));
    const [, t, v1] = signature.match(/^t=(\d{4}-\d\d-\d\d \d\d:\d\d:\d\dZ),v1=(.+)$/)!;
    expect(v1).toBe(createHmac("sha256", "s3cret").update(`${t}.{}`).digest("base64"));
  });

  it("uses an invalid key only when asked", async () => {
    await send(json("/api/send", { body: "{}", invalidKey: true }));
    expect(calls[0].key).toBe("pxf_definitely_not_a_valid_key");
  });

  it.each([[{ body: "" }, 400], [{ body: "x".repeat(1_000_001) }, 413]])(
    "rejects %j without sending",
    async (data, status) => {
      expect((await send(json("/api/send", data))).status).toBe(status);
      expect(calls).toEqual([]);
    },
  );

  it("answers a JSON null body with 400, not a crash", async () => {
    expect((await send(json("/api/send", null))).status).toBe(400);
    expect((await load(json("/api/load", null))).status).toBe(200);
  });

  it("only accepts JSON, which also blocks cross-site form posts", async () => {
    const form = new Request("http://sender/api/send", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "body=x" });
    expect((await send(form)).status).toBe(415);
  });
});

describe("/api/send via the edge queue", () => {
  it("is refused when EDGE_URL is not configured", async () => {
    expect((await send(json("/api/send", { body: "{}", viaEdge: true }))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("posts to the edge, then polls the API until the event is stored", async () => {
    vi.stubEnv("EDGE_URL", "http://edge/");
    let polls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "http://edge/api/webhook/tive") return Response.json({ status: "queued" }, { status: 202, headers: { "x-request-id": "e1" } });
      polls++;
      return Response.json({ events: polls < 2 ? [] : [{ request_id: "e1", status: "accepted", issues: [] }] });
    });
    const result = await (await send(json("/api/send", { body: "{}", viaEdge: true }))).json();
    expect([result.http_status, result.request_id, result.response.status, polls]).toEqual([202, "e1", "accepted", 2]);
  });

  it("refuses a batch, whose items are stored under their own request ids", async () => {
    vi.stubEnv("EDGE_URL", "http://edge/");
    expect((await send(json("/api/send", { body: "[{}]", viaEdge: true }))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("keeps polling through a failed poll and prefers the stored event over a duplicate", async () => {
    vi.stubEnv("EDGE_URL", "http://edge/");
    let polls = 0;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "http://edge/api/webhook/tive") return Response.json({ status: "queued" }, { status: 202, headers: { "x-request-id": "e2" } });
      if (++polls === 1) throw new TypeError("fetch failed");
      return Response.json({ events: [{ status: "duplicate" }, { status: "accepted" }] });
    });
    const result = await (await send(json("/api/send", { body: "{}", viaEdge: true }))).json();
    expect([result.error, result.response.status]).toEqual([undefined, "accepted"]);
  });

  it("is only offered when the edge is configured", () => {
    expect(scenariosFor(false).map((s) => s.id)).not.toContain("edge-queue");
    expect(scenariosFor(true)).toHaveLength(SCENARIOS.length);
  });
});

describe("/api/load", () => {
  it("batches payloads and reports latency and status counts", async () => {
    const stats = await (await load(json("/api/load", { count: 10, concurrency: 3, batchSize: 4 }))).json();
    expect([stats.requests, stats.http, stats.ingest_status]).toEqual([3, { 200: 3 }, { accepted: 3 }]);
    expect(JSON.parse(calls[0].body)).toHaveLength(4);
  });
});

describe("/api/load seeds and throughput", () => {
  it("sends different payloads on back-to-back runs", async () => {
    await load(json("/api/load", { count: 20 }));
    await load(json("/api/load", { count: 20 }));
    expect(new Set(calls.map((c) => c.body)).size).toBe(40);
  });

  it("counts only delivered payloads in the throughput", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ error: "down" }, { status: 503 }));
    expect((await (await load(json("/api/load", { count: 5 }))).json()).payloads_per_sec).toBe(0);
  });

  it("counts only stored batch items in the throughput", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ summary: { rejected: 3, error: 2 } }, { status: 207 }));
    const stats = await (await load(json("/api/load", { count: 10, batchSize: 5 }))).json();
    expect([stats.payloads_per_sec, stats.ingest_status]).toEqual([0, { rejected: 6, error: 4 }]);
  });
});

describe("/api/load input", () => {
  it.each([{ count: 0 }, { count: 2.5 }, { concurrency: 21 }, { batchSize: "4" }])("rejects %j", async (data) => {
    expect((await load(json("/api/load", data))).status).toBe(400);
    expect(calls).toEqual([]);
  });
});

describe("/api/proxy", () => {
  it("only forwards allowlisted read paths", async () => {
    for (const path of ["webhook/tive", "../admin"]) {
      expect((await proxyGet(new Request(`http://sender/api/proxy?path=${path}`))).status).toBe(400);
    }
    expect(calls).toEqual([]);
  });

  it("reports an unreachable API as 502", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    expect((await proxyGet(new Request("http://sender/api/proxy?path=health"))).status).toBe(502);
  });

  it("keeps the reason a connection failed", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } });
    });
    const res = await send(json("/api/send", { body: "{}" }));
    expect((await res.json()).error).toBe("fetch failed: ECONNREFUSED");
  });
});

describe("password gate", () => {
  const get = (authorization?: string) => proxy(new NextRequest("http://sender/", { headers: authorization ? { authorization } : {} }));
  const basic = (userPass: string) => `Basic ${Buffer.from(userPass).toString("base64")}`;

  it("is open locally when no password is set", () => {
    expect(get().status).toBe(200);
  });

  it("refuses to run deployed without a password", () => {
    vi.stubEnv("VERCEL", "1");
    expect(get().status).toBe(503);
  });

  it("requires the password, with any user name", () => {
    vi.stubEnv("SENDER_PASSWORD", "s3cret");
    expect(get().status).toBe(401);
    expect(get().headers.get("www-authenticate")).toMatch(/^Basic/);
    expect(get(basic("any:wrong")).status).toBe(401);
    expect(get("Basic !!!").status).toBe(401);
    expect(get(basic("demo:s3cret")).status).toBe(200);
  });
});

describe("freshDevice", () => {
  it("gives different devices different names", () => {
    const devices = Array.from({ length: 5000 }, (_, i) => freshDevice(i));
    expect(new Set(devices.map((d) => d.name)).size).toBe(new Set(devices.map((d) => d.imei)).size);
  });
});

describe("meetsExpectation", () => {
  it("counts inserted sensor rows and tolerates a missing sensor result", () => {
    const body = { status: "accepted", readings: [{ sensor: { outcome: "inserted" } }, { location: { outcome: "inserted" } }] };
    expect(meetsExpectation({ http: [200], inserted: 1 }, 200, body)).toBe(true);
    expect(meetsExpectation({ http: [200], inserted: 2 }, 200, body)).toBe(false);
    expect(meetsExpectation({ http: [400] }, 400, "not json")).toBe(true);
  });
});
