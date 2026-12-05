import { createRng, PLACES, PROFILES, type Profile } from "./generator";

/**
 * Upload generator for the integration API's passive-logger adapter
 * (/api/webhook/elpro). The format is ILLUSTRATIVE (defined by the API's
 * adapter, not Elpro's real API).
 */

export interface LoggerUpload {
  loggerSerial?: string;
  loggerName?: string;
  shipmentRef?: string;
  battery?: number;
  uploadedAt?: string;
  uploadLocation?: { lat: number; lon: number; accuracyM: number; source: string } | null;
  channels: { id: number; measurand: string; unit: string }[];
  series: { start: string; intervalSeconds: number; values: (number | null)[][] };
  [extra: string]: unknown;
}

export interface LoggerOptions {
  seed?: number;
  serial?: string;
  profile?: Profile;
  readings?: number;
  intervalMin?: number;
  unit?: "°C" | "°F";
  /** Epoch ms of the first row. */
  start?: number;
  /** UTC offset of the logger's clock, minutes (timestamps carry it explicitly). */
  utcOffsetMin?: number;
  excursionRate?: number;
}

/** ISO-8601 with an explicit offset, e.g. 2025-02-10T08:00:00+01:00. */
export function isoWithOffset(ms: number, offsetMin: number): string {
  const local = new Date(ms + offsetMin * 60_000).toISOString().replace(/\.\d{3}Z$/, "");
  const sign = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export function generateLoggerUpload(opts: LoggerOptions = {}): LoggerUpload {
  const rng = createRng(opts.seed ?? Date.now());
  const profile = opts.profile ?? PROFILES[0];
  const count = Math.min(Math.max(opts.readings ?? 24, 1), 2000);
  const interval = (opts.intervalMin ?? 15) * 60_000;
  const start = Math.floor((opts.start ?? Date.now() - count * interval) / 1000) * 1000;
  const offset = opts.utcOffsetMin ?? 60;
  const unit = opts.unit ?? "°F";
  const excursionRate = opts.excursionRate ?? 0.03;
  const place = rng.pick(PLACES);

  const values = Array.from({ length: count }, () => {
    const c = rng.gauss(profile.target, profile.sd) + (rng.chance(excursionRate) ? rng.float(6, 12) : 0);
    const t = unit === "°F" ? (c * 9) / 5 + 32 : c;
    const humidity = rng.chance(0.03) ? null : Number(Math.min(95, Math.max(5, rng.gauss(45, 6))).toFixed(1));
    return [Number(t.toFixed(2)), humidity, Number((c - 0.1 + rng.gauss(0, 0.05)).toFixed(2))];
  });
  const uploadMs = start + (count - 1) * interval;

  return {
    loggerSerial: opts.serial ?? `EP${Math.floor(rng.next() * 0xffffffff).toString(16).toUpperCase().padStart(8, "0")}`,
    loggerName: `Pallet-${rng.int(1, 40)}`,
    shipmentRef: `RX-${rng.int(10000, 99999)}/LOGGER-LANE`,
    battery: rng.int(40, 100),
    uploadedAt: isoWithOffset(uploadMs, offset),
    uploadLocation: { lat: Number((place.lat + rng.gauss(0, 0.001)).toFixed(6)), lon: Number((place.lng + rng.gauss(0, 0.001)).toFixed(6)), accuracyM: rng.int(15, 80), source: "gateway" },
    channels: [
      { id: 1, measurand: "temperature", unit },
      { id: 2, measurand: "humidity", unit: "%RH" },
      { id: 3, measurand: "probe_temperature", unit: "°C" },
    ],
    series: { start: isoWithOffset(start, offset), intervalSeconds: interval / 1000, values },
  };
}

/**
 * The next upload from the same logger: loggers typically re-send their whole
 * memory, so it repeats every previous row and appends `extra` new ones.
 */
export function nextUpload(prev: LoggerUpload, extra: number, seed = Date.now()): LoggerUpload {
  const more = generateLoggerUpload({ seed, readings: extra, unit: prev.channels[0].unit as "°C" | "°F" });
  const intervalMs = prev.series.intervalSeconds * 1000;
  const last = Date.parse(prev.series.start) + (prev.series.values.length - 1 + extra) * intervalMs;
  const offset = prev.uploadedAt?.slice(-6) ?? "+00:00";
  const offsetMin = (offset.startsWith("-") ? -1 : 1) * (Number(offset.slice(1, 3)) * 60 + Number(offset.slice(4, 6)));
  return {
    ...prev,
    uploadedAt: isoWithOffset(last, offsetMin),
    series: { ...prev.series, values: [...prev.series.values, ...more.series.values] },
  };
}
