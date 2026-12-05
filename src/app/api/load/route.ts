import { generatePayload } from "@/lib/generator";
import { sendToWebhook, type SendResult } from "@/lib/target";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_COUNT = 300;
const MAX_CONCURRENCY = 20;

function percentile(sorted: number[], p: number) {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

/**
 * POST { count, concurrency, seed?, batchSize? }
 * Server-side burst so latencies are measured sender -> API, not via the browser.
 * batchSize > 1 sends arrays, exercising the API's batch path.
 */
export async function POST(req: Request) {
  const input = await req.json().catch(() => ({}));
  const count = Math.min(Math.max(Number(input.count) || 50, 1), MAX_COUNT);
  const concurrency = Math.min(Math.max(Number(input.concurrency) || 5, 1), MAX_CONCURRENCY);
  const batchSize = Math.min(Math.max(Number(input.batchSize) || 1, 1), 100);
  const seed = Number(input.seed) || Date.now();

  const payloads = Array.from({ length: count }, (_, i) => generatePayload(seed + i));
  const bodies: string[] = [];
  for (let i = 0; i < payloads.length; i += batchSize) {
    const chunk = payloads.slice(i, i + batchSize);
    bodies.push(JSON.stringify(batchSize === 1 ? chunk[0] : chunk));
  }

  const results: SendResult[] = new Array(bodies.length);
  let next = 0;
  const started = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(concurrency, bodies.length) }, async () => {
      while (next < bodies.length) {
        const i = next++;
        results[i] = await sendToWebhook(bodies[i]);
      }
    }),
  );
  const wallMs = performance.now() - started;

  const latencies = results.map((r) => r.latency_ms).sort((a, b) => a - b);
  const byHttp: Record<string, number> = {};
  const byStatus: Record<string, number> = {};
  for (const r of results) {
    byHttp[r.http_status] = (byHttp[r.http_status] ?? 0) + 1;
    const body = r.response as { status?: string; summary?: Record<string, number> } | null;
    if (body?.summary) for (const [k, v] of Object.entries(body.summary)) byStatus[k] = (byStatus[k] ?? 0) + v;
    else if (body?.status) byStatus[body.status] = (byStatus[body.status] ?? 0) + 1;
  }

  return Response.json({
    payloads: count,
    requests: bodies.length,
    concurrency,
    batch_size: batchSize,
    wall_ms: Math.round(wallMs),
    payloads_per_sec: Number(((count / wallMs) * 1000).toFixed(1)),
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
