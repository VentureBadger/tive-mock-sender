/**
 * Realistic Tive payload generator.
 *
 * Builds payloads that follow tive-incoming-schema.json from a small simulated
 * fleet: real city-to-city lanes, product temperature profiles (fridge, frozen,
 * room temperature, cryogenic), location methods with matching accuracy, and
 * battery drain over a journey. A seeded PRNG makes every scenario reproducible:
 * the same seed gives the same payloads.
 */

export interface TivePayload {
  EntityName?: string;
  EntryTimeEpoch?: number | string;
  EntryTimeUtc?: string;
  Cellular?: { SignalStrength: string | null; Dbm: number | string | null } | null;
  Temperature?: { Celsius: number | string | null; Fahrenheit?: number | string | null };
  ProbeTemperature?: { Celsius: number | null; Fahrenheit: number | null } | null;
  Humidity?: { Percentage: number | null } | null;
  Accelerometer?: { G: number | null; X: number | null; Y: number | null; Z: number | null } | null;
  Light?: { Lux: number | null } | null;
  Battery?: { Percentage: number | null; Estimation: string | null; IsCharging: boolean | null } | null;
  Shipment?: {
    Id: string | null;
    Description: string | null;
    DeviceId: string | null;
    ShipFrom: { Latitude: number; Longitude: number; FormattedAddress: string } | null;
    ShipTo: { Latitude: number; Longitude: number; FormattedAddress: string } | null;
    Carrier: string | null;
  } | null;
  AccountId?: number;
  DeviceId?: string | number | null;
  DeviceName?: string;
  ShipmentId?: string | null;
  PublicShipmentId?: string | null;
  Location?: {
    Latitude: number | string | null;
    Longitude: number | string | null;
    FormattedAddress?: string | null;
    LocationMethod?: string | null;
    Accuracy?: { Meters: number | null; Kilometers: number | null; Miles: number | null } | null;
    GeolocationSourceName?: string | null;
    CellTowerUsedCount?: number | null;
    WifiAccessPointUsedCount?: number | null;
  };
  [extra: string]: unknown;
}

/* ------------------------------- randomness ------------------------------ */

/** mulberry32: tiny, fast, good enough for test data. */
export function createRng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    float: (min: number, max: number) => min + next() * (max - min),
    int: (min: number, max: number) => Math.floor(min + next() * (max - min + 1)),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)],
    chance: (p: number) => next() < p,
    gauss: (mean: number, sd: number) => {
      const u = 1 - next();
      const v = next();
      return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}
export type Rng = ReturnType<typeof createRng>;

/* --------------------------------- domain -------------------------------- */

export interface Place {
  name: string;
  lat: number;
  lng: number;
  address: string;
}

export const PLACES: Place[] = [
  { name: "Pharr DC", lat: 26.09891, lng: -98.18494, address: "1460 E Hi Line Rd, Pharr, TX 78577, USA" },
  { name: "Bronx Hub", lat: 40.815468, lng: -73.8805, address: "772 Edgewater Rd, Bronx, NY 10474, USA" },
  { name: "Boston Biotech", lat: 42.3601, lng: -71.0589, address: "1 Kendall Sq, Cambridge, MA 02139, USA" },
  { name: "Memphis Air Hub", lat: 35.0424, lng: -89.9767, address: "2850 Business Park Dr, Memphis, TN 38118, USA" },
  { name: "Indianapolis Plant", lat: 39.7684, lng: -86.1581, address: "893 S Delaware St, Indianapolis, IN 46225, USA" },
  { name: "Atlanta Clinic", lat: 33.749, lng: -84.388, address: "550 Peachtree St NE, Atlanta, GA 30308, USA" },
  { name: "Chicago DC", lat: 41.8781, lng: -87.6298, address: "2100 S Canal St, Chicago, IL 60616, USA" },
  { name: "Denver Pharmacy", lat: 39.7392, lng: -104.9903, address: "1600 Grant St, Denver, CO 80203, USA" },
  { name: "Los Angeles 3PL", lat: 34.0522, lng: -118.2437, address: "1800 E 7th St, Los Angeles, CA 90021, USA" },
  { name: "Seattle Hospital", lat: 47.6062, lng: -122.3321, address: "325 9th Ave, Seattle, WA 98104, USA" },
];

export interface Profile {
  id: "fridge" | "frozen" | "ambient" | "cryo";
  label: string;
  target: number;
  sd: number;
  probe: boolean;
}

export const PROFILES: Profile[] = [
  { id: "fridge", label: "2–8 °C refrigerated", target: 5, sd: 0.8, probe: true },
  { id: "frozen", label: "−25 to −15 °C frozen", target: -20, sd: 1.2, probe: true },
  { id: "ambient", label: "15–25 °C controlled room temp", target: 20, sd: 1.5, probe: false },
  { id: "cryo", label: "LN2 dry shipper (< −150 °C)", target: -185, sd: 3, probe: true },
];

export interface Device {
  imei: string;
  name: string;
  accountId: number;
}

export const FLEET: Device[] = [
  { imei: "863257063350583", name: "A571992", accountId: 478 },
  { imei: "866088073468440", name: "B234567", accountId: 478 },
  { imei: "866088073468441", name: "C345678", accountId: 478 },
  { imei: "866088073468442", name: "D456789", accountId: 478 },
  { imei: "866088073468443", name: "E567890", accountId: 478 },
  { imei: "866088073468444", name: "F678901", accountId: 478 },
  { imei: "866088073468445", name: "G789012", accountId: 512 },
  { imei: "866088073468446", name: "H890123", accountId: 512 },
];

const CARRIERS = ["EXCALIBUR", "FedEx Custom Critical", "UPS Healthcare", "Marken", "World Courier"];
const PRODUCTS = ["COVID Vaccine Shipment", "Biologics replenishment", "Clinical trial supply", "Insulin restock", "Cell therapy batch", null];

/* -------------------------------- helpers -------------------------------- */

const r = (value: number, dp: number) => Number(value.toFixed(dp));
const toF = (c: number) => r((c * 9) / 5 + 32, 3);

function signal(rng: Rng) {
  const dbm = rng.int(-115, -65);
  const strength = dbm > -80 ? "Good" : dbm > -95 ? "Fair" : dbm > -110 ? "Poor" : "No signal";
  return { SignalStrength: strength, Dbm: dbm };
}

function fix(rng: Rng, lat: number, lng: number, address: string | null) {
  const method = rng.pick(["gps", "gps", "gps", "wifi", "wifi", "cell"] as const);
  const meters = method === "gps" ? rng.int(3, 15) : method === "wifi" ? rng.int(15, 80) : rng.int(300, 2500);
  // Fixes scatter around the true position by roughly their accuracy radius.
  const jitter = meters / 111_000;
  return {
    Latitude: r(lat + rng.gauss(0, jitter / 2), 6),
    Longitude: r(lng + rng.gauss(0, jitter / 2), 6),
    FormattedAddress: address,
    LocationMethod: method,
    Accuracy: { Meters: meters, Kilometers: r(meters / 1000, 3), Miles: r(meters / 1609.344, 3) },
    GeolocationSourceName: method === "gps" ? "gnss" : method === "wifi" ? "skyhook" : "cell-triangulation",
    CellTowerUsedCount: method === "gps" ? 0 : rng.int(1, 4),
    WifiAccessPointUsedCount: method === "wifi" ? rng.int(3, 9) : 0,
  };
}

function shipmentId(rng: Rng) {
  const prefix = rng.pick(["CL", "INV", "PO", "MW", "RX"]);
  return `${prefix}-${rng.int(10000, 99999)}/${rng.pick(["PHARMA-SHIP", "VACCINE-BATCH", "BIOLOGICS-LANE", "CLINICAL-SUPPLY"])}`;
}

function publicId(rng: Rng) {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789";
  return Array.from({ length: 10 }, () => rng.pick(chars.split(""))).join("");
}

/* ------------------------------- generators ------------------------------ */

export interface JourneyOptions {
  seed?: number;
  device?: Device;
  from?: Place;
  to?: Place;
  profile?: Profile;
  readings?: number;
  /** Interval between readings, minutes. */
  intervalMin?: number;
  /** Epoch ms of the first reading. */
  start?: number;
  /** Chance per reading of a temperature excursion (+6..+12 °C over target). */
  excursionRate?: number;
}

/**
 * A device travelling a lane, reporting every `intervalMin` minutes.
 * Readings are ordered in time and physically consistent (position, battery,
 * light only when the box is opened at origin and destination, etc.).
 */
export function generateJourney(opts: JourneyOptions = {}): TivePayload[] {
  const rng = createRng(opts.seed ?? Date.now());
  const device = opts.device ?? rng.pick(FLEET);
  const from = opts.from ?? rng.pick(PLACES);
  const to = opts.to ?? rng.pick(PLACES.filter((p) => p !== from));
  const profile = opts.profile ?? rng.pick(PROFILES);
  const count = Math.max(1, opts.readings ?? 8);
  const interval = (opts.intervalMin ?? 30) * 60_000;
  // Tive epochs have whole-second resolution.
  const start = Math.floor((opts.start ?? Date.now() - (count - 1) * interval) / 1000) * 1000;
  const excursionRate = opts.excursionRate ?? 0.05;

  const sid = shipmentId(rng);
  const shipment = {
    Id: sid,
    Description: rng.pick(PRODUCTS),
    DeviceId: device.imei,
    ShipFrom: { Latitude: from.lat, Longitude: from.lng, FormattedAddress: from.address },
    ShipTo: { Latitude: to.lat, Longitude: to.lng, FormattedAddress: to.address },
    Carrier: rng.pick(CARRIERS),
  };
  const pub = publicId(rng);
  let battery = rng.int(55, 100);

  return Array.from({ length: count }, (_, i) => {
    const t = count === 1 ? 0 : i / (count - 1);
    const lat = from.lat + (to.lat - from.lat) * t;
    const lng = from.lng + (to.lng - from.lng) * t;
    const atEnd = i === 0 || i === count - 1;
    // Endpoints geocode to the facility; in-transit fixes often have no address.
    const address = i === 0 ? from.address : i === count - 1 ? to.address : null;

    const excursion = !atEnd && rng.chance(excursionRate) ? rng.float(6, 12) : 0;
    const ambient = rng.gauss(profile.target, profile.sd) + excursion;
    const probe = ambient + rng.gauss(-0.15, 0.1); // probe sits inside the payload, slightly colder
    battery = Math.max(1, battery - rng.int(0, 1));
    const ts = start + i * interval;
    // Tive reports temperatures on a 1/16 °C grid.
    const celsius = Math.round(ambient * 16) / 16;

    const payload: TivePayload = {
      EntityName: device.name,
      EntryTimeEpoch: ts,
      EntryTimeUtc: new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z"),
      Cellular: signal(rng),
      Temperature: { Celsius: celsius, Fahrenheit: toF(celsius) },
      ProbeTemperature: profile.probe ? { Celsius: r(probe, 3), Fahrenheit: toF(r(probe, 3)) } : null,
      Humidity: { Percentage: r(Math.min(95, Math.max(5, rng.gauss(45, 8))), 1) },
      Accelerometer: (() => {
        const x = r(rng.gauss(0, 0.08), 4);
        const y = r(rng.gauss(0, 0.08), 4);
        const z = r(rng.gauss(0.99, 0.02), 4);
        return { G: r(Math.sqrt(x * x + y * y + z * z), 6), X: x, Y: y, Z: z };
      })(),
      Light: { Lux: atEnd && rng.chance(0.5) ? r(rng.float(50, 400), 1) : 0 },
      Battery: { Percentage: battery, Estimation: battery > 60 ? "Weeks" : battery > 20 ? "Days" : "N/A", IsCharging: false },
      Shipment: shipment,
      AccountId: device.accountId,
      DeviceId: device.imei,
      DeviceName: device.name,
      ShipmentId: sid,
      PublicShipmentId: pub,
      Location: fix(rng, lat, lng, address),
    };
    return payload;
  });
}

/** One realistic reading from a random device mid-journey. */
export function generatePayload(seed = Date.now()): TivePayload {
  const rng = createRng(seed);
  const readings = rng.int(3, 12);
  // Spread journeys over the past 3 days at second resolution, so independent
  // random readings rarely share a (device, timestamp) and look like retries.
  const start = Date.now() - readings * 30 * 60_000 - rng.int(0, 3 * 86_400) * 1000;
  const journey = generateJourney({ seed, readings, start });
  return journey[rng.int(0, journey.length - 1)];
}
