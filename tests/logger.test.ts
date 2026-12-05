import { describe, expect, it } from "vitest";
import { PROFILES } from "@/lib/generator";
import { generateLoggerUpload, isoWithOffset, nextUpload } from "@/lib/logger";
import { meetsExpectation } from "@/lib/scenarios";

describe("isoWithOffset", () => {
  it("renders local time with an explicit offset that parses back to the same instant", () => {
    const ms = Date.UTC(2025, 1, 10, 7, 0, 0);
    expect(isoWithOffset(ms, 60)).toBe("2025-02-10T08:00:00+01:00");
    expect(isoWithOffset(ms, -300)).toBe("2025-02-10T02:00:00-05:00");
    expect(isoWithOffset(ms, 330)).toBe("2025-02-10T12:30:00+05:30");
    for (const off of [60, -300, 330, 0]) expect(Date.parse(isoWithOffset(ms, off))).toBe(ms);
  });
});

describe("generateLoggerUpload", () => {
  const u = generateLoggerUpload({ seed: 1, readings: 20, intervalMin: 10, unit: "°F", startMs: Date.UTC(2025, 0, 1), excursionRate: 0 });

  it("produces one row per interval with one value per channel", () => {
    expect(u.series.values).toHaveLength(20);
    expect(u.series.values.every((r) => r.length === u.channels.length)).toBe(true);
    expect(u.series.intervalSeconds).toBe(600);
  });

  it("uses a serial (not an IMEI) and explicit UTC offsets", () => {
    expect(u.loggerSerial).toMatch(/^EP[0-9A-F]{8}$/);
    expect(u.series.start).toMatch(/[+-]\d{2}:\d{2}$/);
    expect(Date.parse(u.series.start)).toBe(Date.UTC(2025, 0, 1));
    expect(Date.parse(u.uploadedAt!)).toBe(Date.UTC(2025, 0, 1) + 19 * 600_000);
  });

  it("reports Fahrenheit when asked, inside a 2-8 °C band", () => {
    for (const [f] of u.series.values) {
      const c = ((f as number) - 32) * (5 / 9);
      expect(c).toBeGreaterThan(1);
      expect(c).toBeLessThan(9);
    }
  });

  it("is deterministic for a seed", () => {
    const opts = { seed: 9, startMs: Date.UTC(2025, 0, 1) };
    expect(generateLoggerUpload(opts)).toEqual(generateLoggerUpload(opts));
  });
});

describe("nextUpload", () => {
  it("repeats the whole memory and appends new rows", () => {
    const first = generateLoggerUpload({ seed: 2, readings: 8, startMs: Date.UTC(2025, 0, 1) });
    const second = nextUpload(first, { extra: 4, seed: 3 });
    expect(second.loggerSerial).toBe(first.loggerSerial);
    expect(second.series.start).toBe(first.series.start);
    expect(second.series.values.slice(0, 8)).toEqual(first.series.values);
    expect(second.series.values).toHaveLength(12);
    expect(Date.parse(second.uploadedAt!)).toBe(Date.UTC(2025, 0, 1) + 11 * first.series.intervalSeconds * 1000);
  });
});

describe("nextUpload never writes the future", () => {
  it("only appends rows whose time has passed", () => {
    const now = Date.UTC(2025, 0, 2);
    const first = generateLoggerUpload({ seed: 2, readings: 4, intervalMin: 60, startMs: now - 5 * 3_600_000 });
    const second = nextUpload(first, { extra: 10, now });
    expect(second.series.values).toHaveLength(6);
    expect(Date.parse(second.uploadedAt!)).toBeLessThanOrEqual(now);
  });

  it("keeps the product profile of the new rows", () => {
    const frozen = PROFILES.find((p) => p.target < -10)!;
    const first = generateLoggerUpload({ seed: 2, readings: 2, profile: frozen, unit: "°C", excursionRate: 0 });
    const second = nextUpload(first, { extra: 5, profile: frozen, seed: 4 });
    for (const [c] of second.series.values.slice(2)) expect(c as number).toBeLessThan(-5);
  });
});

describe("meetsExpectation with inserted counts", () => {
  const body = { status: "accepted", readings: [{ sensor: { outcome: "conflict" } }, { sensor: { outcome: "inserted" } }] };
  it("checks the number of newly stored readings", () => {
    expect(meetsExpectation({ http: [200], inserted: 1 }, 200, body)).toBe(true);
    expect(meetsExpectation({ http: [200], inserted: 2 }, 200, body)).toBe(false);
  });
});
