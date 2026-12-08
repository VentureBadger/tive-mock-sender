import { generatePayload } from "@/lib/generator";
import { deliver, isJsonRequest, type SendResult } from "@/lib/target";

export const maxDuration = 60;

const MAX_COUNT = 300;
const MAX_CONCURRENCY = 20;
const START_BUDGET_MS = 20_000;
const PROCESSED_STATUSES = ["accepted", "partial", "duplicate", "conflict"];

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return 0;
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, rank)];
}

function int(value: unknown, fallback: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 1 || value > max) return null;
  return value;
}

export async function POST(req: Request) {
  if (!isJsonRequest(req)) return Response.json({ error: "Content-Type must be application/json" }, { status: 415 });
  const input = (await req.json().catch(() => null)) ?? {};
  const count = int(input.count, 50, MAX_COUNT);
  const concurrency = int(input.concurrency, 5, MAX_CONCURRENCY);
  const batchSize = int(input.batchSize, 1, 100);
  if (count === null || concurrency === null || batchSize === null) {
    return Response.json({ error: `count (1-${MAX_COUNT}), concurrency (1-${MAX_CONCURRENCY}) and batchSize (1-100) must be whole numbers` }, { status: 400 });
  }
  const viaEdge = input.viaEdge === true;
  const seed = crypto.getRandomValues(new Uint32Array(1))[0];

  const payloads = Array.from({ length: count }, (_, i) => generatePayload(seed + i));
  const bodies: string[] = [];
  const sizes: number[] = [];
  for (let i = 0; i < payloads.length; i += batchSize) {
    const chunk = payloads.slice(i, i + batchSize);
    bodies.push(JSON.stringify(batchSize === 1 ? chunk[0] : chunk));
    sizes.push(chunk.length);
  }

  const sent: { result: SendResult; size: number }[] = [];
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, bodies.length) }, async () => {
      while (next < bodies.length) {
        const elapsed = performance.now() - started;
        if (elapsed > START_BUDGET_MS) return;
        const i = next++;
        const result = await deliver(bodies[i], { viaEdge });
        sent.push({ result, size: sizes[i] });
      }
    }),
  );
  const wallMs = performance.now() - started;
  const results: SendResult[] = [];
  for (const s of sent) {
    results.push(s.result);
  }

  const latencies = results.map((r) => r.latency_ms).sort((a, b) => a - b);
  const captures: number[] = [];
  for (const r of results) {
    if (r.capture_ms !== undefined) captures.push(r.capture_ms);
  }
  captures.sort((a, b) => a - b);
  let delivered = 0;
  const byHttp: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  const add = (counts: Record<string, number>, key: string | number, n: number) => {
    counts[key] = (counts[key] ?? 0) + n;
  };
  sent.forEach(({ result: r, size }) => {
    add(byHttp, r.http_status, 1);
    const body = r.response as { status?: string; summary?: Record<string, number> } | null;
    if (body?.summary) {
      for (const [status, n] of Object.entries(body.summary)) {
        add(byStatus, status, n);
        if (PROCESSED_STATUSES.includes(status)) delivered += n;
      }
      return;
    }
    if (!body?.status) return;
    add(byStatus, body.status, 1);
    if (PROCESSED_STATUSES.includes(body.status)) delivered += size;
  });

  return Response.json({
    payloads: count,
    requests: results.length,
    not_sent: bodies.length - results.length,
    concurrency,
    batch_size: batchSize,
    wall_ms: Math.round(wallMs),
    payloads_per_sec: Number(((delivered / wallMs) * 1000).toFixed(1)),
    queued: captures.length,
    capture_ms: { p50: percentile(captures, 50), p95: percentile(captures, 95) },
    latency_ms: {
      min: latencies[0],
      p50: percentile(latencies, 50),
      p95: percentile(latencies, 95),
      p99: percentile(latencies, 99),
      max: latencies[latencies.length - 1],
    },
    http: byHttp,
    ingest_status: byStatus,
    errors: results.filter((r) => r.error).slice(0, 5).map((r) => r.error),
  });
}
