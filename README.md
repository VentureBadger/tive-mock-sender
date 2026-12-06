# Tive Mock Sender

A web app that generates Tive webhook payloads, sends them to the [PAXAFE integration API](../paxafe-integration-api), and shows what the API did with them.

- Stack: TypeScript and Next.js 16 on Vercel. No database: everything it shows is read back from the integration API.
- The integration API is Python. `src/lib/api-types.ts` types its responses (ingest result, batch, error, events page), and the UI and the scenario checks read them through those types.

## What it does

| Tab | Purpose |
|---|---|
| Samples | The 13 payloads provided with the exercise. Load one into the editor, edit it, send it, or send all 13 in order. |
| Generate | A realistic reading from a simulated fleet (8 trackers, 10 US facilities, 4 temperature profiles: 2–8 °C, frozen, room temperature, LN2 cryo). |
| Edge cases | 20 scenarios (21 with the edge queue), each with the response a correct integration should give (HTTP code, ingest status, issue code, readings stored). Responses are checked automatically: ✓ expected / ✗ unexpected. |
| Logger (2nd provider) | Uploads from a passive data logger (time series, °F, serial-number identity), sent to `/api/webhook/elpro`. "Re-upload memory" re-sends all earlier rows plus new ones, as real loggers do: the API should store only the new rows and report the rest as duplicates. New rows never go past the current time. |
| Journey | A device travelling a lane at a chosen interval, with injected temperature excursions. Sent one at a time or as a single batch request. |
| Load test | Up to 300 payloads at up to 20 concurrent requests, optionally batched. Reports throughput, latency p50/p95/p99, and counts by HTTP code and ingest status. |

Every response appears in the log with HTTP code, ingest status, latency, issues, and the full request/response. The ingestion log panel reads `GET /api/events` back from the API, which confirms what was actually stored.

### Edge-case scenarios

Tive: valid reading · epoch in seconds · numbers as strings · disconnected probe (−32768) · latitude 95 · Null Island (0,0) · `EntryTimeUtc` with a timezone bug · DeviceName only, known device (IMEI resolved) · DeviceName only, unknown device (422) · malformed IMEI · timestamp 3 days in the future · exact replay (webhook retry) · same time, different reading (conflict) · impossible travel (LA → Boston in 30 min) · no Location block · truncated JSON (400) · wrong API key (401).
Passive logger: 12-row upload → 12 readings · re-upload of 8 old + 4 new rows → exactly 4 stored · start time without a UTC offset (422).
Edge queue (only when `EDGE_URL` is set): the payload goes to the API's Cloudflare Worker, which answers 202 (or passes on the API's own answer if it had to deliver directly); the sender then polls `GET /api/events?request_id=` until the queue consumer has stored it, and checks the stored status.

Each scenario run uses a new, never-seen device, so scenarios can't interfere with each other or with earlier traffic.

## Design

- The browser never talks to the API directly. Server routes (`/api/send`, `/api/load`, `/api/proxy`) forward requests using `INTEGRATION_API_KEY`, which stays on the server. This matches how Tive actually calls a webhook (server to server) and keeps the key out of the page.
- The target is fixed by configuration. The UI can't redirect requests to another host, so the public deployment can't be used to relay requests to arbitrary URLs. The read proxy only allows `health`, `events`, `events/:id` and `readings`.
- Bodies are sent verbatim. The editor sends exactly what you type, invalid JSON included, so the API's error handling can be tested.
- Repeatable data. The generator uses a seeded PRNG (mulberry32), so a seed always produces the same payloads. Values stay consistent with each other: `Temperature` sits on Tive's 1/16 °C grid with a matching Fahrenheit value, accuracy matches location method, battery only drains, and timestamps have whole-second resolution like Tive's.
- Load is measured server-side. Latency is timed sender → API, not through the user's browser.
- Password-protected when deployed. With `SENDER_PASSWORD` set, `src/proxy.ts` requires HTTP Basic auth on every page and route (compared in constant time); on Vercel the app refuses to run without it. Otherwise anyone with the URL could read every stored payload through the proxy, or flood the API through the load test using the sender's key. The sender's POST routes also require `Content-Type: application/json`, which a cross-site form can't send.

## Run locally

```bash
npm install
cp .env.example .env.local   # INTEGRATION_API_URL=http://localhost:3100, INTEGRATION_API_KEY=<key scoped to Tive,Elpro>, optional EDGE_URL
npm run dev -- -p 3200
```

Start the integration API first (see its README). Its quick start creates `pxf_local_dev_key`, which `.env.example` already uses.

## Tests

```bash
npm test          # 65 tests: generator output passes tive-incoming-schema.json (300 seeds), is deterministic and consistent;
                  # each scenario contains exactly the defect it claims to; logger re-uploads never go past "now";
                  # the routes: JSON-only POSTs, input limits, proxy allowlist, password protection
npm run typecheck && npm run lint
```

## Deploy (Vercel)

Import the repo and set `INTEGRATION_API_URL` (e.g. `https://<integration-api>.vercel.app`), `INTEGRATION_API_KEY` (a generated key scoped to Tive and Elpro, never the local dev key) and `SENDER_PASSWORD`. Set `EDGE_URL` to the deployed Worker to enable the edge scenario, and `TIVE_WEBHOOK_SECRET` to the API's `TIVE_WEBHOOK_SECRETS` value if it checks signatures: Tive deliveries are then signed with `X-Tive-Signature`, the way a Tive webhook with a secret key signs them.
