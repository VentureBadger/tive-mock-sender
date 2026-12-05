import Ajv from "ajv";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";
import tiveSchema from "@/contracts/tive-incoming-schema.json";
import { meetsExpectation, SCENARIOS } from "@/lib/scenarios";

const ajv = new Ajv({ allErrors: true, strict: false });
addFormats(ajv);
const validateTive = ajv.compile(tiveSchema);
const scenario = (id: string) => SCENARIOS.find((s) => s.id === id)!;
const firstPayload = (id: string) => scenario(id).build(123)[0].body as Record<string, unknown>;

describe("scenarios", () => {
  it("have unique ids and at least one step each", () => {
    expect(new Set(SCENARIOS.map((s) => s.id)).size).toBe(SCENARIOS.length);
    for (const s of SCENARIOS) expect(s.build(1).length).toBeGreaterThan(0);
  });

  it("the valid scenario passes the Tive schema", () => {
    expect(validateTive(firstPayload("valid"))).toBe(true);
  });

  it.each([
    ["epoch-seconds", (p: Record<string, unknown>) => (p.EntryTimeEpoch as number) < 1e11],
    ["numeric-strings", (p: Record<string, unknown>) => typeof (p.Temperature as { Celsius: unknown }).Celsius === "string"],
    ["sentinel", (p: Record<string, unknown>) => (p.ProbeTemperature as { Celsius: number }).Celsius === -32768],
    ["bad-coords", (p: Record<string, unknown>) => (p.Location as { Latitude: number }).Latitude === 95],
    ["null-island", (p: Record<string, unknown>) => (p.Location as { Latitude: number }).Latitude === 0],
    ["name-only-unknown", (p: Record<string, unknown>) => p.DeviceId === undefined],
    ["bad-imei", (p: Record<string, unknown>) => p.DeviceId === "12345"],
    ["future", (p: Record<string, unknown>) => (p.EntryTimeEpoch as number) > Date.now() + 86_400_000],
    ["missing-location", (p: Record<string, unknown>) => p.Location === undefined],
  ])("%s injects its defect", (id, check) => {
    expect(check(firstPayload(id))).toBe(true);
  });

  it("utc-mismatch keeps the epoch and shifts the UTC string by 5h", () => {
    const p = firstPayload("utc-mismatch");
    expect((p.EntryTimeEpoch as number) - Date.parse(p.EntryTimeUtc as string)).toBe(5 * 3_600_000);
  });

  it("replay sends the identical payload twice", () => {
    const [a, b] = scenario("replay").build(5);
    expect(a.body).toBe(b.body);
  });

  it("teleport moves one device across the continent in 30 minutes", () => {
    const [a, b] = scenario("teleport").build(9).map((s) => s.body as Record<string, unknown>);
    expect(a.DeviceId).toBe(b.DeviceId);
    expect((b.EntryTimeEpoch as number) - (a.EntryTimeEpoch as number)).toBe(30 * 60_000);
  });

  it("invalid-json is not parseable", () => {
    const { body } = scenario("invalid-json").build(1)[0];
    expect(typeof body).toBe("string");
    expect(() => JSON.parse(body as string)).toThrow();
  });

  it("conflict keeps device and time but changes the reading", () => {
    const [a, b] = scenario("conflict").build(3).map((s) => s.body as Record<string, unknown>);
    expect([b.DeviceId, b.EntryTimeEpoch]).toEqual([a.DeviceId, a.EntryTimeEpoch]);
    expect(b.Temperature).not.toEqual(a.Temperature);
  });

  it("only the bad-auth scenario uses an invalid key", () => {
    const withBadKey = SCENARIOS.filter((s) => s.build(1).some((step) => step.invalidKey)).map((s) => s.id);
    expect(withBadKey).toEqual(["bad-auth"]);
  });
});

describe("meetsExpectation", () => {
  const body = { status: "partial", issues: [{ code: "INVALID_COORDINATES" }] };
  it("checks HTTP code, status and issue", () => {
    expect(meetsExpectation({ http: [200], status: "partial", issue: "INVALID_COORDINATES" }, 200, body)).toBe(true);
    expect(meetsExpectation({ http: [200], status: "accepted" }, 200, body)).toBe(false);
    expect(meetsExpectation({ http: [422] }, 200, body)).toBe(false);
    expect(meetsExpectation({ http: [200], issue: "NULL_ISLAND_COORDINATES" }, 200, body)).toBe(false);
    expect(meetsExpectation({ http: [401] }, 401, null)).toBe(true);
  });
});
