import Ajv from "ajv";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import tiveSchema from "@/contracts/tive-incoming-schema.json";
import { createRng, FLEET, generateJourney, generatePayload, PLACES, PROFILES } from "@/lib/generator";

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateTive = ajv.compile(tiveSchema);

describe("generated payloads", () => {
  it("conform to tive-incoming-schema.json across many seeds", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const p = generatePayload(seed);
      const ok = validateTive(p);
      if (!ok) throw new Error(`seed ${seed}: ${ajv.errorsText(validateTive.errors)}`);
    }
  });

  it("are deterministic for a given seed", () => {
    expect(generatePayload(42, 1e12)).toEqual(generatePayload(42, 1e12));
    expect(generatePayload(42, 1e12)).not.toEqual(generatePayload(43, 1e12));
  });

  it("keep Celsius and Fahrenheit consistent", () => {
    for (let seed = 1; seed <= 50; seed++) {
      const t = generatePayload(seed).Temperature!;
      expect(Math.abs(((t.Fahrenheit as number) - 32) * (5 / 9) - (t.Celsius as number))).toBeLessThan(0.01);
    }
  });

  it("report accuracy consistent with the location method", () => {
    for (let seed = 1; seed <= 100; seed++) {
      const loc = generatePayload(seed).Location!;
      const m = loc.Accuracy!.Meters!;
      if (loc.LocationMethod === "gps") expect(m).toBeLessThanOrEqual(15);
      if (loc.LocationMethod === "cell") expect(m).toBeGreaterThanOrEqual(300);
    }
  });
});

describe("generateJourney", () => {
  const journey = generateJourney({
    seed: 7,
    device: FLEET[1],
    from: PLACES[2],
    to: PLACES[5],
    profile: PROFILES[0],
    readings: 10,
    intervalMin: 15,
    startMs: Date.UTC(2026, 0, 1),
    excursionRate: 0,
  });

  it("emits ordered readings at the requested interval", () => {
    expect(journey).toHaveLength(10);
    const ts = journey.map((p) => p.EntryTimeEpoch as number);
    expect(ts[0]).toBe(Date.UTC(2026, 0, 1));
    expect(ts.slice(1).map((t, i) => t - ts[i])).toEqual(Array(9).fill(15 * 60_000));
    expect(journey[0].EntryTimeUtc).toBe("2026-01-01T00:00:00Z");
  });

  it("travels from origin to destination", () => {
    const first = journey[0].Location!;
    const last = journey[9].Location!;
    expect(first.FormattedAddress).toBe(PLACES[2].address);
    expect(last.FormattedAddress).toBe(PLACES[5].address);
    expect(Math.abs((last.Latitude as number) - PLACES[5].lat)).toBeLessThan(0.05);
  });

  it("stays in the 2-8 C band for a fridge profile with no excursions", () => {
    for (const p of journey) {
      expect(p.Temperature!.Celsius as number).toBeGreaterThan(1);
      expect(p.Temperature!.Celsius as number).toBeLessThan(9);
    }
  });

  it("drains (never charges) the battery and keeps one shipment", () => {
    const levels = journey.map((p) => p.Battery!.Percentage!);
    expect(levels.slice(1).every((l, i) => l <= levels[i])).toBe(true);
    expect(new Set(journey.map((p) => p.ShipmentId)).size).toBe(1);
    expect(journey.every((p) => p.DeviceId === FLEET[1].imei && p.Shipment?.DeviceId === FLEET[1].imei)).toBe(true);
  });

  it("injects excursions when asked", () => {
    const hot = generateJourney({ seed: 3, profile: PROFILES[0], readings: 40, excursionRate: 1, startMs: 0 });
    const middle = hot.slice(1, -1).map((p) => p.Temperature!.Celsius as number);
    expect(middle.every((c) => c > 9)).toBe(true);
  });
});

describe("createRng", () => {
  it("produces values in [0, 1) and respects int bounds", () => {
    const rng = createRng(1);
    for (let i = 0; i < 1000; i++) {
      const v = rng.next();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
      const n = rng.int(3, 5);
      expect(n).toBeGreaterThanOrEqual(3);
      expect(n).toBeLessThanOrEqual(5);
    }
  });
});
