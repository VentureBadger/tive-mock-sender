# Tive Mock Sender

A web app that generates Tive webhook payloads, sends them to the [PAXAFE integration API](https://github.com/VentureBadger/paxafe-integration-api), and shows what the API did with them.

- Stack: TypeScript and Next.js 16 on Vercel. No database: everything it shows is read back from the integration API.
- The integration API is Python. `src/lib/api-types.ts` types its responses (ingest result, error, events page), and the UI and the scenario checks read them through those types.

## What it does

| Tab | Purpose |
|---|---|
| Samples | The 13 payloads provided with the exercise, plus a random generated reading. Load one into the editor, edit it, send it, or send all 13 in order. |
| Edge cases | 16 scenarios, each with the result a correct integration should give (HTTP code or stored status, and issue code). Results are checked automatically: ✓ expected / ✗ unexpected. |
| Journey | A device from a simulated fleet (8 trackers, 10 US facilities, 4 temperature profiles: 2–8 °C, frozen, room temperature, LN2 cryo) travelling a lane at a chosen interval, with injected temperature excursions. Each reading is sent as its own request. |
| Load test | Up to 300 payloads at up to 20 concurrent requests, one payload per request. Reports throughput, latency p50/p95/p99 (until stored, through the edge), how fast the edge answered, and counts by HTTP code and ingest status. It stops starting requests after 20 s, so a slow API still returns stats (`not_sent` counts the rest) inside the 60 s function limit. |

Every result appears in the log with HTTP code, ingest status, latency, issues, and the full request/response. A queued send also shows how fast the edge answered and when the queue consumer stored it. Under each result, and on any row of the ingestion log (which reads `GET /api/events` back from the API), "stored in the database" opens `GET /api/events/{id}`: the raw payload as received next to the PAXAFE sensor and location records that were written.

### Edge-case scenarios

Valid reading · epoch in seconds · numbers as strings · disconnected probe (−32768) · latitude 95 · Null Island (0,0) · `EntryTimeUtc` with a timezone bug · DeviceName only, known device (IMEI resolved) · DeviceName only, unknown device (422) · malformed IMEI · timestamp 3 days in the future · exact replay (webhook retry) · same time, different reading (conflict) · no Location block · truncated JSON (400) · wrong API key (401).

### How deliveries are sent

With `EDGE_URL` set, everything (single sends, journeys and load tests) goes through the API's Cloudflare Worker and queue by default, the front door Tive should use. Untick "Send through the edge queue" to call the synchronous API instead, which answers with the exact result; without `EDGE_URL`, that is the only path. The Worker answers 202, and the sender polls `GET /api/events?request_id=` until the queue consumer has stored it (15 s at most), then shows and checks the stored result. A queued result is checked on its stored status, since the HTTP code is always 202: an expected 4xx means the event must be `rejected`. If the queue is down the Worker delivers directly and passes on the API's own answer; if the Worker itself is unreachable, the sender posts to the API directly and says so. A Worker that only timed out is not retried directly, since it may have queued the delivery.

Each scenario run uses a new, never-seen device, so scenarios can't interfere with each other or with earlier traffic.

## Design

- The browser never talks to the API directly. Server routes (`/api/send`, `/api/load`, `/api/proxy`) forward requests using `INTEGRATION_API_KEY`, which stays on the server. This matches how Tive actually calls a webhook (server to server) and keeps the key out of the page.
- The target is fixed by configuration. The UI can't redirect requests to another host, so the public deployment can't be used to relay requests to arbitrary URLs. The read proxy only allows `health`, `events`, `events/:id` and `readings`.
- Bodies are sent verbatim. The editor sends exactly what you type, invalid JSON included, so the API's error handling can be tested.
- Repeatable data. The generator uses a seeded PRNG (mulberry32), so a seed always produces the same payloads. Values stay consistent with each other: `Temperature` sits on Tive's 1/16 °C grid with a matching Fahrenheit value, accuracy matches location method, battery only drains, and timestamps have whole-second resolution like Tive's.
- Load is measured server-side, not through the user's browser. Through the edge, latency runs until each payload is stored.
- Password-protected when deployed. With `SENDER_PASSWORD` set, `src/proxy.ts` requires HTTP Basic auth on every page and route: user name `SENDER_USERNAME` (default `paxafe`) and that password, both compared in constant time; on Vercel the app refuses to run without it. Otherwise anyone with the URL could read every stored payload through the proxy, or flood the API through the load test using the sender's key. The sender's POST routes also require `Content-Type: application/json`, which a cross-site form can't send.

## Run locally

```bash
npm ci
cp .env.example .env.local   # INTEGRATION_API_URL=http://localhost:3100, INTEGRATION_API_KEY=<key scoped to Tive>, optional EDGE_URL
npm run dev -- -p 3200
```

Start the integration API first (see its README). Its quick start creates `pxf_local_dev_key`, which `.env.example` already uses.

## Tests

```bash
npm test          # 60 tests: generator output passes tive-incoming-schema.json (300 seeds), is deterministic and consistent;
                  # each scenario contains exactly the defect it claims to;
                  # the routes: JSON-only POSTs, input limits, proxy allowlist, password protection
npm run typecheck && npm run lint
```

## Deploy (Vercel)

Import the repo and set `INTEGRATION_API_URL` (e.g. `https://<integration-api>.vercel.app`), `INTEGRATION_API_KEY` (a generated key, never the local dev key) and `SENDER_PASSWORD`. Set `EDGE_URL` to the deployed Worker to offer sending through the queue, and `TIVE_WEBHOOK_SECRET` to the API's `TIVE_WEBHOOK_SECRETS` value if it checks signatures: Tive deliveries are then signed with `X-Tive-Signature`, the way a Tive webhook with a secret key signs them.
