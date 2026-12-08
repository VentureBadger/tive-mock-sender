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

const wholeSecond = (ms: number) => Math.floor(ms / 1000) * 1000;
const tiveGrid = (celsius: number) => Math.round(celsius * 16) / 16;

export function createRng(seed: number) {
  let a = seed >>> 0;
  const mulberry32 = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next: mulberry32,
    float: (min: number, max: number) => min + mulberry32() * (max - min),
    int: (min: number, max: number) => Math.floor(min + mulberry32() * (max - min + 1)),
    pick: <T,>(items: readonly T[]): T => items[Math.floor(mulberry32() * items.length)],
    chance: (p: number) => mulberry32() < p,
    gauss: (mean: number, sd: number) => {
      const u = 1 - mulberry32();
      const v = mulberry32();
      return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
  };
}
export type Rng = ReturnType<typeof createRng>;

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

const r = (value: number, dp: number) => Number(value.toFixed(dp));
const toF = (c: number) => r((c * 9) / 5 + 32, 3);

function signal(rng: Rng) {
  const dbm = rng.int(-115, -65);
  let strength = "No signal";
  if (dbm > -80) strength = "Good";
  else if (dbm > -95) strength = "Fair";
  else if (dbm > -110) strength = "Poor";
  return { SignalStrength: strength, Dbm: dbm };
}

const METHOD_ACCURACY_M = { gps: [3, 15], wifi: [15, 80], cell: [300, 2500] } as const;
const METHOD_SOURCE = { gps: "gnss", wifi: "skyhook", cell: "cell-triangulation" };

function fix(rng: Rng, lat: number, lng: number, address: string | null) {
  const method = rng.pick(["gps", "gps", "gps", "wifi", "wifi", "cell"] as const);
  const [minMeters, maxMeters] = METHOD_ACCURACY_M[method];
  const meters = rng.int(minMeters, maxMeters);
  const jitter = meters / 111_000;
  const latitude = r(lat + rng.gauss(0, jitter / 2), 6);
  const longitude = r(lng + rng.gauss(0, jitter / 2), 6);
  let towers = 0;
  if (method !== "gps") towers = rng.int(1, 4);
  let wifiPoints = 0;
  if (method === "wifi") wifiPoints = rng.int(3, 9);
  return {
    Latitude: latitude,
    Longitude: longitude,
    FormattedAddress: address,
    LocationMethod: method,
    Accuracy: { Meters: meters, Kilometers: r(meters / 1000, 3), Miles: r(meters / 1609.344, 3) },
    GeolocationSourceName: METHOD_SOURCE[method],
    CellTowerUsedCount: towers,
    WifiAccessPointUsedCount: wifiPoints,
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

export interface JourneyOptions {
  seed?: number;
  device?: Device;
  from?: Place;
  to?: Place;
  profile?: Profile;
  readings?: number;
  intervalMin?: number;
  startMs?: number;
  excursionRate?: number;
}

function accelerometer(rng: Rng) {
  const x = r(rng.gauss(0, 0.08), 4);
  const y = r(rng.gauss(0, 0.08), 4);
  const z = r(rng.gauss(0.99, 0.02), 4);
  return { G: r(Math.sqrt(x * x + y * y + z * z), 6), X: x, Y: y, Z: z };
}

export function generateJourney(opts: JourneyOptions = {}): TivePayload[] {
  const rng = createRng(opts.seed ?? Date.now());
  const device = opts.device ?? rng.pick(FLEET);
  const from = opts.from ?? rng.pick(PLACES);
  const to = opts.to ?? rng.pick(PLACES.filter((p) => p !== from));
  const profile = opts.profile ?? rng.pick(PROFILES);
  const count = Math.max(1, opts.readings ?? 8);
  const interval = (opts.intervalMin ?? 30) * 60_000;
  const start = wholeSecond(opts.startMs ?? Date.now() - (count - 1) * interval);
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
    let address: string | null = null;
    if (i === 0) address = from.address;
    else if (i === count - 1) address = to.address;

    let excursion = 0;
    if (!atEnd && rng.chance(excursionRate)) excursion = rng.float(6, 12);
    const ambient = rng.gauss(profile.target, profile.sd) + excursion;
    const probe = ambient + rng.gauss(-0.15, 0.1);
    battery = Math.max(1, battery - rng.int(0, 1));
    const ts = start + i * interval;
    const celsius = tiveGrid(ambient);
    let estimation = "N/A";
    if (battery > 60) estimation = "Weeks";
    else if (battery > 20) estimation = "Days";
    let probeTemperature = null;
    if (profile.probe) {
      const probeC = r(probe, 3);
      probeTemperature = { Celsius: probeC, Fahrenheit: toF(probeC) };
    }
    const cellular = signal(rng);
    const humidityRaw = rng.gauss(45, 8);
    const humidity = Math.min(95, Math.max(5, humidityRaw));
    const accel = accelerometer(rng);
    let lux = 0;
    if (atEnd && rng.chance(0.5)) {
      const luxRaw = rng.float(50, 400);
      lux = r(luxRaw, 1);
    }

    const payload: TivePayload = {
      EntityName: device.name,
      EntryTimeEpoch: ts,
      EntryTimeUtc: new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z"),
      Cellular: cellular,
      Temperature: { Celsius: celsius, Fahrenheit: toF(celsius) },
      ProbeTemperature: probeTemperature,
      Humidity: { Percentage: r(humidity, 1) },
      Accelerometer: accel,
      Light: { Lux: lux },
      Battery: { Percentage: battery, Estimation: estimation, IsCharging: false },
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

export function generatePayload(seed = Date.now(), now = Date.now()): TivePayload {
  const rng = createRng(seed);
  const readings = rng.int(3, 12);
  // Spread over 3 days so independent random readings rarely share a (device, timestamp).
  const start = now - readings * 30 * 60_000 - rng.int(0, 3 * 86_400) * 1000;
  const journey = generateJourney({ seed: seed ^ 0x9e3779b9, readings, startMs: start });
  return journey[rng.int(0, journey.length - 1)];
}
