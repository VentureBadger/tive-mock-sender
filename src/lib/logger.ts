import { createRng, PLACES, PROFILES, type Profile } from "./generator";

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
  startMs?: number;
  utcOffsetMin?: number;
  excursionRate?: number;
  now?: number;
}

const HEADROOM_MS = 24 * 3_600_000;

export function isoWithOffset(ms: number, offsetMin: number): string {
  const local = new Date(ms + offsetMin * 60_000).toISOString().replace(/\.\d{3}Z$/, "");
  const abs = Math.abs(offsetMin);
  return `${local}${offsetMin >= 0 ? "+" : "-"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

function offsetMinutes(iso: string): number {
  const m = iso.match(/([+-])(\d{2}):(\d{2})$/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}

function generateRows(rng: ReturnType<typeof createRng>, count: number, profile: Profile, unit: "°C" | "°F", excursionRate: number) {
  return Array.from({ length: count }, () => {
    const c = rng.gauss(profile.target, profile.sd) + (rng.chance(excursionRate) ? rng.float(6, 12) : 0);
    const t = unit === "°F" ? (c * 9) / 5 + 32 : c;
    const humidity = rng.chance(0.03) ? null : Number(Math.min(95, Math.max(5, rng.gauss(45, 6))).toFixed(1));
    return [Number(t.toFixed(2)), humidity, Number((c - 0.1 + rng.gauss(0, 0.05)).toFixed(2))];
  });
}

export function generateLoggerUpload(opts: LoggerOptions = {}): LoggerUpload {
  const rng = createRng(opts.seed ?? Date.now());
  const profile = opts.profile ?? PROFILES[0];
  const count = Math.min(Math.max(opts.readings ?? 24, 1), 2000);
  const interval = (opts.intervalMin ?? 15) * 60_000;
  const now = opts.now ?? Date.now();
  const start = Math.floor((opts.startMs ?? now - count * interval - HEADROOM_MS) / 1000) * 1000;
  const offset = opts.utcOffsetMin ?? 60;
  const unit = opts.unit ?? "°F";
  const place = rng.pick(PLACES);

  return {
    loggerSerial: opts.serial ?? `EP${Math.floor(rng.next() * 0xffffffff).toString(16).toUpperCase().padStart(8, "0")}`,
    loggerName: `Pallet-${rng.int(1, 40)}`,
    shipmentRef: `RX-${rng.int(10000, 99999)}/LOGGER-LANE`,
    battery: rng.int(40, 100),
    uploadedAt: isoWithOffset(start + (count - 1) * interval, offset),
    uploadLocation: {
      lat: Number((place.lat + rng.gauss(0, 0.001)).toFixed(6)),
      lon: Number((place.lng + rng.gauss(0, 0.001)).toFixed(6)),
      accuracyM: rng.int(15, 80),
      source: "gateway",
    },
    channels: [
      { id: 1, measurand: "temperature", unit },
      { id: 2, measurand: "humidity", unit: "%RH" },
      { id: 3, measurand: "probe_temperature", unit: "°C" },
    ],
    series: { start: isoWithOffset(start, offset), intervalSeconds: interval / 1000, values: generateRows(rng, count, profile, unit, opts.excursionRate ?? 0.03) },
  };
}

// Loggers re-send their whole memory, so the next upload repeats every earlier row; new rows stop at "now".
export function nextUpload(prev: LoggerUpload, opts: { extra: number; profile?: Profile; seed?: number; now?: number }): LoggerUpload {
  const intervalMs = prev.series.intervalSeconds * 1000;
  const lastRow = Date.parse(prev.series.start) + (prev.series.values.length - 1) * intervalMs;
  const room = Math.floor(((opts.now ?? Date.now()) - lastRow) / intervalMs);
  const extra = Math.max(0, Math.min(opts.extra, room));
  const rng = createRng(opts.seed ?? Date.now());
  const unit = prev.channels[0].unit as "°C" | "°F";
  const rows = generateRows(rng, extra, opts.profile ?? PROFILES[0], unit, 0.03);
  return {
    ...prev,
    uploadedAt: isoWithOffset(lastRow + extra * intervalMs, offsetMinutes(prev.series.start)),
    series: { ...prev.series, values: [...prev.series.values, ...rows] },
  };
}
