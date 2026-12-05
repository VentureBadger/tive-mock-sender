import { createRng, FLEET, generateJourney, PLACES, type TivePayload } from "./generator";
import { generateLoggerUpload, nextUpload } from "./logger";
import type { IngestResponse } from "./api-types";
import type { ProviderSlug } from "./target";

export interface Step {
  label: string;
  body: string | object;
  provider: ProviderSlug;
  expect: Expectation;
  invalidKey?: boolean;
  viaEdge?: boolean;
}

export interface Expectation {
  http: number[];
  status?: string;
  issue?: string;
  inserted?: number;
}

export interface Scenario {
  id: string;
  label: string;
  description: string;
  needsEdge?: boolean;
  build: (seed: number) => Step[];
}

const tive = (label: string, body: string | object, expect: Expectation): Step => ({ label, body, expect, provider: "tive" });
const elpro = (label: string, body: object, expect: Expectation): Step => ({ label, body, expect, provider: "elpro" });

// A never-seen device per run, so scenarios cannot collide with each other or with earlier traffic.
export function scenarioDevice(seed: number) {
  const rng = createRng(seed ^ 0x5eed);
  return { imei: `8660880${rng.int(10_000_000, 99_999_999)}`, name: `SC${rng.int(100000, 999999)}`, accountId: FLEET[0].accountId };
}

function base(seed: number): TivePayload {
  const rng = createRng(seed);
  return generateJourney({ seed, device: scenarioDevice(seed), readings: 1, startMs: Date.now() - rng.int(60, 3600) * 1000 })[0];
}

export const SCENARIOS: Scenario[] = [
  {
    id: "valid",
    label: "Valid reading",
    description: "A complete, well-formed payload.",
    build: (seed) => [tive("valid payload", base(seed), { http: [200], status: "accepted" })],
  },
  {
    id: "epoch-seconds",
    label: "Epoch in seconds",
    description: "EntryTimeEpoch sent in seconds instead of milliseconds.",
    build: (seed) => {
      const p = base(seed);
      p.EntryTimeEpoch = Math.floor((p.EntryTimeEpoch as number) / 1000);
      return [tive("epoch in seconds", p, { http: [200], status: "accepted", issue: "TIMESTAMP_UNIT_NORMALIZED" })];
    },
  },
  {
    id: "numeric-strings",
    label: "Numbers as strings",
    description: 'Temperature and signal sent as "10.5" instead of 10.5.',
    build: (seed) => {
      const p = base(seed);
      p.Temperature = { Celsius: String(p.Temperature?.Celsius), Fahrenheit: String(p.Temperature?.Fahrenheit) };
      if (p.Cellular) p.Cellular.Dbm = String(p.Cellular.Dbm);
      return [tive("stringified numbers", p, { http: [200], status: "accepted", issue: "NUMERIC_STRING_COERCED" })];
    },
  },
  {
    id: "sentinel",
    label: "Probe disconnected",
    description: "ProbeTemperature reports the int16 'no reading' marker −32768.",
    build: (seed) => {
      const p = base(seed);
      p.ProbeTemperature = { Celsius: -32768, Fahrenheit: -58950.4 };
      return [tive("sentinel probe value", p, { http: [200], status: "accepted", issue: "SENSOR_SENTINEL_VALUE" })];
    },
  },
  {
    id: "bad-coords",
    label: "Invalid coordinates",
    description: "Latitude 95: the sensor reading should survive, the location should not.",
    build: (seed) => {
      const p = base(seed);
      p.Location = { ...p.Location!, Latitude: 95 };
      return [tive("latitude 95", p, { http: [200], status: "partial", issue: "INVALID_COORDINATES" })];
    },
  },
  {
    id: "null-island",
    label: "Null Island (0, 0)",
    description: "A failed GPS fix reported as 0,0.",
    build: (seed) => {
      const p = base(seed);
      p.Location = { ...p.Location!, Latitude: 0, Longitude: 0 };
      return [tive("0,0 fix", p, { http: [200], status: "partial", issue: "NULL_ISLAND_COORDINATES" })];
    },
  },
  {
    id: "utc-mismatch",
    label: "Timezone bug in EntryTimeUtc",
    description: "EntryTimeUtc is local time (UTC−5) labelled with Z; epoch is correct.",
    build: (seed) => {
      const p = base(seed);
      p.EntryTimeUtc = new Date((p.EntryTimeEpoch as number) - 5 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, "Z");
      return [tive("UTC string 5h off", p, { http: [200], status: "accepted", issue: "TIMESTAMP_MISMATCH" })];
    },
  },
  {
    id: "name-only-known",
    label: "DeviceName only (known device)",
    description: "DeviceId omitted, but the DeviceName was seen before with an IMEI, so it is resolved.",
    build: (seed) => {
      const first = base(seed);
      const second = structuredClone(first);
      delete second.DeviceId;
      second.EntryTimeEpoch = (first.EntryTimeEpoch as number) + 60_000;
      delete second.EntryTimeUtc;
      return [
        tive("register device", first, { http: [200], status: "accepted" }),
        tive("same device, no DeviceId", second, { http: [200], status: "accepted", issue: "DEVICE_IMEI_RESOLVED" }),
      ];
    },
  },
  {
    id: "name-only-unknown",
    label: "DeviceName only (unknown device)",
    description: "No DeviceId and a DeviceName never seen before: cannot produce device_imei.",
    build: (seed) => {
      const p = base(seed);
      delete p.DeviceId;
      p.DeviceName = `UNKNOWN-${createRng(seed).int(1000, 9999)}`;
      return [tive("unknown name, no IMEI", p, { http: [422], status: "rejected", issue: "MISSING_DEVICE_IMEI" })];
    },
  },
  {
    id: "bad-imei",
    label: "Malformed IMEI",
    description: "DeviceId is not 15 digits.",
    build: (seed) => {
      const p = base(seed);
      p.DeviceId = "12345";
      return [tive("short IMEI", p, { http: [422], status: "rejected", issue: "INVALID_DEVICE_IMEI" })];
    },
  },
  {
    id: "future",
    label: "Timestamp in the future",
    description: "Reading dated 3 days ahead (device clock fault).",
    build: (seed) => {
      const p = base(seed);
      p.EntryTimeEpoch = Date.now() + 3 * 86_400_000;
      delete p.EntryTimeUtc;
      return [tive("future timestamp", p, { http: [422], status: "rejected", issue: "TIMESTAMP_IN_FUTURE" })];
    },
  },
  {
    id: "replay",
    label: "Webhook retry (exact replay)",
    description: "The same delivery sent twice; the second must not create data.",
    build: (seed) => {
      const p = base(seed);
      return [
        tive("first delivery", p, { http: [200], status: "accepted" }),
        tive("retry", p, { http: [200], status: "duplicate" }),
      ];
    },
  },
  {
    id: "conflict",
    label: "Same time, different reading",
    description: "A second delivery for the same device and time with a different temperature: the first is kept and the conflict reported.",
    build: (seed) => {
      const first = base(seed);
      const second = structuredClone(first);
      second.Temperature = { Celsius: 30, Fahrenheit: 86 };
      return [
        tive("original", first, { http: [200], status: "accepted" }),
        tive("different temperature, same time", second, { http: [200], status: "conflict", issue: "READING_ALREADY_EXISTS" }),
      ];
    },
  },
  {
    id: "teleport",
    label: "Impossible travel",
    description: "Same device reports Los Angeles, then Boston 30 minutes later.",
    build: (seed) => {
      const rng = createRng(seed);
      const device = scenarioDevice(seed);
      const start = Date.now() - 2 * 3_600_000 - rng.int(0, 3_600) * 1000;
      const la = generateJourney({ seed, device, from: PLACES[8], to: PLACES[8], readings: 1, startMs: start })[0];
      const bos = generateJourney({ seed: seed + 1, device, from: PLACES[2], to: PLACES[2], readings: 1, startMs: start + 30 * 60_000 })[0];
      return [
        tive("fix in Los Angeles", la, { http: [200], status: "accepted" }),
        tive("fix in Boston, +30 min", bos, { http: [200], status: "accepted", issue: "IMPLAUSIBLE_MOVEMENT" }),
      ];
    },
  },
  {
    id: "missing-location",
    label: "No Location block",
    description: "Location omitted entirely: store the sensor reading, report the gap.",
    build: (seed) => {
      const p = base(seed);
      delete p.Location;
      return [tive("no location", p, { http: [200], status: "partial", issue: "MISSING_LOCATION" })];
    },
  },
  {
    id: "invalid-json",
    label: "Malformed JSON",
    description: "Truncated body: a request error, but still logged by the API.",
    build: (seed) => [
      tive("truncated JSON", JSON.stringify(base(seed)).slice(0, 80), { http: [400] }),
    ],
  },
  {
    id: "logger-upload",
    label: "Logger upload (2nd provider)",
    description: "Passive logger, °F channel, 12 rows in one upload → 12 readings via /api/webhook/elpro.",
    build: (seed) => [
      elpro("12-row upload", generateLoggerUpload({ seed, readings: 12, unit: "°F", excursionRate: 0 }), { http: [200], status: "accepted", inserted: 12 }),
    ],
  },
  {
    id: "logger-overlap",
    label: "Logger re-uploads its memory",
    description: "Second upload repeats 8 old rows and adds 4 new: only the 4 new ones are stored.",
    build: (seed) => {
      const first = generateLoggerUpload({ seed, readings: 8, excursionRate: 0 });
      const second = nextUpload(first, { extra: 4, seed: seed + 1 });
      return [
        elpro("first upload (8 rows)", first, { http: [200], status: "accepted", inserted: 8 }),
        elpro("second upload (8 old + 4 new)", second, { http: [200], status: "accepted", inserted: 4 }),
      ];
    },
  },
  {
    id: "logger-naive-time",
    label: "Logger time without offset",
    description: "series.start has no UTC offset: ambiguous on a cross-timezone lane, so rejected.",
    build: (seed) => {
      const u = generateLoggerUpload({ seed, readings: 4 });
      u.series.start = u.series.start.slice(0, 19);
      return [elpro("naive timestamp", u, { http: [422], status: "rejected", issue: "INVALID_TIMESTAMP" })];
    },
  },
  {
    id: "bad-auth",
    label: "Wrong API key",
    description: "Sent with an invalid key.",
    build: (seed) => [{ ...tive("invalid key", base(seed), { http: [401] }), invalidKey: true }],
  },
  {
    id: "edge-queue",
    label: "Through the edge queue",
    description: "Captured by the Cloudflare Worker (202), then delivered by the queue consumer; the sender waits for the stored result. If the queue is down the Worker delivers directly (200).",
    needsEdge: true,
    build: (seed) => [{ ...tive("queued at the edge", base(seed), { http: [202, 200], status: "accepted" }), viaEdge: true }],
  },
];

export const scenariosFor = (edge: boolean) => SCENARIOS.filter((s) => edge || !s.needsEdge);

export function meetsExpectation(expect: Expectation, httpStatus: number, body: unknown): boolean {
  if (!expect.http.includes(httpStatus)) return false;
  const b = (body && typeof body === "object" ? body : {}) as Partial<IngestResponse>;
  if (expect.status && b.status !== expect.status) return false;
  if (expect.issue && !(b.issues ?? []).some((i) => i.code === expect.issue)) return false;
  if (expect.inserted !== undefined && (b.readings ?? []).filter((r) => r.sensor?.outcome === "inserted").length !== expect.inserted) {
    return false;
  }
  return true;
}
