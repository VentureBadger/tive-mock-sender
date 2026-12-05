import math
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

MASK = 0xFFFFFFFF
EPOCH = datetime(1970, 1, 1, tzinfo=UTC)
Payload = dict[str, Any]


def now_ms() -> int:
    return int(time.time() * 1000)


def iso_z(ms: int) -> str:
    return (EPOCH + timedelta(milliseconds=ms)).strftime("%Y-%m-%dT%H:%M:%SZ")


def imul(a: int, b: int) -> int:
    return (a * b) & MASK


# mulberry32: tiny, seedable, good enough for test data.
class Rng:
    def __init__(self, seed: int):
        self.state = seed & MASK

    def next(self) -> float:
        self.state = (self.state + 0x6D2B79F5) & MASK
        t = self.state
        t = imul(t ^ (t >> 15), t | 1)
        t ^= (t + imul(t ^ (t >> 7), t | 61)) & MASK
        return ((t ^ (t >> 14)) & MASK) / 2**32

    def uniform(self, low: float, high: float) -> float:
        return low + self.next() * (high - low)

    def randint(self, low: int, high: int) -> int:
        return math.floor(low + self.next() * (high - low + 1))

    def pick(self, items: Any) -> Any:
        return items[math.floor(self.next() * len(items))]

    def chance(self, p: float) -> bool:
        return self.next() < p

    def gauss(self, mean: float, sd: float) -> float:
        u = 1 - self.next()
        v = self.next()
        return mean + sd * math.sqrt(-2 * math.log(u)) * math.cos(2 * math.pi * v)


@dataclass(frozen=True)
class Place:
    name: str
    lat: float
    lng: float
    address: str


@dataclass(frozen=True)
class Profile:
    id: str
    label: str
    target: float
    sd: float
    probe: bool


@dataclass(frozen=True)
class Device:
    imei: str
    name: str
    account_id: int


PLACES = [
    Place("Pharr DC", 26.09891, -98.18494, "1460 E Hi Line Rd, Pharr, TX 78577, USA"),
    Place("Bronx Hub", 40.815468, -73.8805, "772 Edgewater Rd, Bronx, NY 10474, USA"),
    Place("Boston Biotech", 42.3601, -71.0589, "1 Kendall Sq, Cambridge, MA 02139, USA"),
    Place("Memphis Air Hub", 35.0424, -89.9767, "2850 Business Park Dr, Memphis, TN 38118, USA"),
    Place("Indianapolis Plant", 39.7684, -86.1581, "893 S Delaware St, Indianapolis, IN 46225, USA"),
    Place("Atlanta Clinic", 33.749, -84.388, "550 Peachtree St NE, Atlanta, GA 30308, USA"),
    Place("Chicago DC", 41.8781, -87.6298, "2100 S Canal St, Chicago, IL 60616, USA"),
    Place("Denver Pharmacy", 39.7392, -104.9903, "1600 Grant St, Denver, CO 80203, USA"),
    Place("Los Angeles 3PL", 34.0522, -118.2437, "1800 E 7th St, Los Angeles, CA 90021, USA"),
    Place("Seattle Hospital", 47.6062, -122.3321, "325 9th Ave, Seattle, WA 98104, USA"),
]

PROFILES = [
    Profile("fridge", "2–8 °C refrigerated", 5, 0.8, True),
    Profile("frozen", "−25 to −15 °C frozen", -20, 1.2, True),
    Profile("ambient", "15–25 °C controlled room temp", 20, 1.5, False),
    Profile("cryo", "LN2 dry shipper (< −150 °C)", -185, 3, True),
]

FLEET = [
    Device("863257063350583", "A571992", 478),
    Device("866088073468440", "B234567", 478),
    Device("866088073468441", "C345678", 478),
    Device("866088073468442", "D456789", 478),
    Device("866088073468443", "E567890", 478),
    Device("866088073468444", "F678901", 478),
    Device("866088073468445", "G789012", 512),
    Device("866088073468446", "H890123", 512),
]

CARRIERS = ["EXCALIBUR", "FedEx Custom Critical", "UPS Healthcare", "Marken", "World Courier"]
PRODUCTS = [
    "COVID Vaccine Shipment",
    "Biologics replenishment",
    "Clinical trial supply",
    "Insulin restock",
    "Cell therapy batch",
    None,
]


def profile_by_id(profile_id: str) -> Profile:
    return next((p for p in PROFILES if p.id == profile_id), PROFILES[0])


def device_by_imei(imei: str) -> Device:
    return next((d for d in FLEET if d.imei == imei), FLEET[0])


def to_f(c: float) -> float:
    return round(c * 9 / 5 + 32, 3)


def signal(rng: Rng) -> Payload:
    dbm = rng.randint(-115, -65)
    strength = "Good" if dbm > -80 else "Fair" if dbm > -95 else "Poor" if dbm > -110 else "No signal"
    return {"SignalStrength": strength, "Dbm": dbm}


def fix(rng: Rng, lat: float, lng: float, address: str | None) -> Payload:
    method = rng.pick(["gps", "gps", "gps", "wifi", "wifi", "cell"])
    meters = rng.randint(3, 15) if method == "gps" else rng.randint(15, 80) if method == "wifi" else rng.randint(300, 2500)
    jitter = meters / 111_000
    return {
        "Latitude": round(lat + rng.gauss(0, jitter / 2), 6),
        "Longitude": round(lng + rng.gauss(0, jitter / 2), 6),
        "FormattedAddress": address,
        "LocationMethod": method,
        "Accuracy": {"Meters": meters, "Kilometers": round(meters / 1000, 3), "Miles": round(meters / 1609.344, 3)},
        "GeolocationSourceName": {"gps": "gnss", "wifi": "skyhook"}.get(method, "cell-triangulation"),
        "CellTowerUsedCount": 0 if method == "gps" else rng.randint(1, 4),
        "WifiAccessPointUsedCount": rng.randint(3, 9) if method == "wifi" else 0,
    }


def shipment_id(rng: Rng) -> str:
    prefix = rng.pick(["CL", "INV", "PO", "MW", "RX"])
    lane = rng.pick(["PHARMA-SHIP", "VACCINE-BATCH", "BIOLOGICS-LANE", "CLINICAL-SUPPLY"])
    return f"{prefix}-{rng.randint(10000, 99999)}/{lane}"


def public_id(rng: Rng) -> str:
    return "".join(rng.pick("ABCDEFGHJKLMNPQRSTUVWXYZ0123456789") for _ in range(10))


def accelerometer(rng: Rng) -> Payload:
    x = round(rng.gauss(0, 0.08), 4)
    y = round(rng.gauss(0, 0.08), 4)
    z = round(rng.gauss(0.99, 0.02), 4)
    return {"G": round(math.sqrt(x * x + y * y + z * z), 6), "X": x, "Y": y, "Z": z}


def generate_journey(
    seed: int | None = None,
    device: Device | None = None,
    origin: Place | None = None,
    destination: Place | None = None,
    profile: Profile | None = None,
    readings: int = 8,
    interval_min: int = 30,
    start_ms: int | None = None,
    excursion_rate: float = 0.05,
) -> list[Payload]:
    rng = Rng(now_ms() if seed is None else seed)
    device = device or rng.pick(FLEET)
    origin = origin or rng.pick(PLACES)
    destination = destination or rng.pick([p for p in PLACES if p != origin])
    profile = profile or rng.pick(PROFILES)
    count = max(1, readings)
    interval = interval_min * 60_000
    start = (now_ms() - (count - 1) * interval if start_ms is None else start_ms) // 1000 * 1000

    sid = shipment_id(rng)
    shipment = {
        "Id": sid,
        "Description": rng.pick(PRODUCTS),
        "DeviceId": device.imei,
        "ShipFrom": {"Latitude": origin.lat, "Longitude": origin.lng, "FormattedAddress": origin.address},
        "ShipTo": {"Latitude": destination.lat, "Longitude": destination.lng, "FormattedAddress": destination.address},
        "Carrier": rng.pick(CARRIERS),
    }
    pub = public_id(rng)
    battery = rng.randint(55, 100)

    payloads = []
    for i in range(count):
        t = 0 if count == 1 else i / (count - 1)
        at_end = i in (0, count - 1)
        address = origin.address if i == 0 else destination.address if i == count - 1 else None
        excursion = rng.uniform(6, 12) if not at_end and rng.chance(excursion_rate) else 0
        ambient = rng.gauss(profile.target, profile.sd) + excursion
        probe = round(ambient + rng.gauss(-0.15, 0.1), 3)
        battery = max(1, battery - rng.randint(0, 1))
        ts = start + i * interval
        celsius = round(ambient * 16) / 16
        payloads.append(
            {
                "EntityName": device.name,
                "EntryTimeEpoch": ts,
                "EntryTimeUtc": iso_z(ts),
                "Cellular": signal(rng),
                "Temperature": {"Celsius": celsius, "Fahrenheit": to_f(celsius)},
                "ProbeTemperature": {"Celsius": probe, "Fahrenheit": to_f(probe)} if profile.probe else None,
                "Humidity": {"Percentage": round(min(95, max(5, rng.gauss(45, 8))), 1)},
                "Accelerometer": accelerometer(rng),
                "Light": {"Lux": round(rng.uniform(50, 400), 1) if at_end and rng.chance(0.5) else 0},
                "Battery": {
                    "Percentage": battery,
                    "Estimation": "Weeks" if battery > 60 else "Days" if battery > 20 else "N/A",
                    "IsCharging": False,
                },
                "Shipment": shipment,
                "AccountId": device.account_id,
                "DeviceId": device.imei,
                "DeviceName": device.name,
                "ShipmentId": sid,
                "PublicShipmentId": pub,
                "Location": fix(
                    rng,
                    origin.lat + (destination.lat - origin.lat) * t,
                    origin.lng + (destination.lng - origin.lng) * t,
                    address,
                ),
            }
        )
    return payloads


def generate_payload(seed: int | None = None) -> Payload:
    seed = now_ms() if seed is None else seed
    rng = Rng(seed)
    readings = rng.randint(3, 12)
    start = now_ms() - readings * 30 * 60_000 - rng.randint(0, 3 * 86_400) * 1000
    journey = generate_journey(seed=seed, readings=readings, start_ms=start)
    return journey[rng.randint(0, len(journey) - 1)]
