import copy
import json
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from .generator import FLEET, PLACES, Device, Payload, Rng, generate_journey, iso_z, now_ms
from .logger import generate_logger_upload, next_upload

Provider = Literal["tive", "elpro"]


@dataclass
class Expectation:
    http: list[int]
    status: str | None = None
    issue: str | None = None
    inserted: int | None = None


@dataclass
class Step:
    label: str
    body: str | Payload
    provider: Provider
    expect: Expectation
    invalid_key: bool = False


@dataclass(frozen=True)
class Scenario:
    id: str
    label: str
    description: str
    build: Callable[[int], list[Step]]


def tive(label: str, body: str | Payload, **expect: Any) -> Step:
    return Step(label, body, "tive", Expectation(**expect))


def elpro(label: str, body: Payload, **expect: Any) -> Step:
    return Step(label, body, "elpro", Expectation(**expect))


# A never-seen device per run, so scenarios cannot collide with each other or with earlier traffic.
def scenario_device(seed: int) -> Device:
    rng = Rng(seed ^ 0x5EED)
    return Device(f"8660880{rng.randint(10_000_000, 99_999_999)}", f"SC{rng.randint(100000, 999999)}", FLEET[0].account_id)


def base(seed: int) -> Payload:
    rng = Rng(seed)
    start = now_ms() - rng.randint(60, 3600) * 1000
    return generate_journey(seed=seed, device=scenario_device(seed), readings=1, start_ms=start)[0]


def valid(seed: int) -> list[Step]:
    return [tive("valid payload", base(seed), http=[200], status="accepted")]


def epoch_seconds(seed: int) -> list[Step]:
    p = base(seed)
    p["EntryTimeEpoch"] //= 1000
    return [tive("epoch in seconds", p, http=[200], status="accepted", issue="TIMESTAMP_UNIT_NORMALIZED")]


def numeric_strings(seed: int) -> list[Step]:
    p = base(seed)
    p["Temperature"] = {k: str(v) for k, v in p["Temperature"].items()}
    p["Cellular"]["Dbm"] = str(p["Cellular"]["Dbm"])
    return [tive("stringified numbers", p, http=[200], status="accepted", issue="NUMERIC_STRING_COERCED")]


def sentinel(seed: int) -> list[Step]:
    p = base(seed)
    p["ProbeTemperature"] = {"Celsius": -32768, "Fahrenheit": -58950.4}
    return [tive("sentinel probe value", p, http=[200], status="accepted", issue="SENSOR_SENTINEL_VALUE")]


def bad_coords(seed: int) -> list[Step]:
    p = base(seed)
    p["Location"]["Latitude"] = 95
    return [tive("latitude 95", p, http=[200], status="partial", issue="INVALID_COORDINATES")]


def null_island(seed: int) -> list[Step]:
    p = base(seed)
    p["Location"] |= {"Latitude": 0, "Longitude": 0}
    return [tive("0,0 fix", p, http=[200], status="partial", issue="NULL_ISLAND_COORDINATES")]


def utc_mismatch(seed: int) -> list[Step]:
    p = base(seed)
    p["EntryTimeUtc"] = iso_z(p["EntryTimeEpoch"] - 5 * 3_600_000)
    return [tive("UTC string 5h off", p, http=[200], status="accepted", issue="TIMESTAMP_MISMATCH")]


def name_only_known(seed: int) -> list[Step]:
    first = base(seed)
    second = copy.deepcopy(first)
    del second["DeviceId"], second["EntryTimeUtc"]
    second["EntryTimeEpoch"] += 60_000
    return [
        tive("register device", first, http=[200], status="accepted"),
        tive("same device, no DeviceId", second, http=[200], status="accepted", issue="DEVICE_IMEI_RESOLVED"),
    ]


def name_only_unknown(seed: int) -> list[Step]:
    p = base(seed)
    del p["DeviceId"]
    p["DeviceName"] = f"UNKNOWN-{Rng(seed).randint(1000, 9999)}"
    return [tive("unknown name, no IMEI", p, http=[422], status="rejected", issue="MISSING_DEVICE_IMEI")]


def bad_imei(seed: int) -> list[Step]:
    p = base(seed)
    p["DeviceId"] = "12345"
    return [tive("short IMEI", p, http=[422], status="rejected", issue="INVALID_DEVICE_IMEI")]


def future(seed: int) -> list[Step]:
    p = base(seed)
    p["EntryTimeEpoch"] = now_ms() + 3 * 86_400_000
    del p["EntryTimeUtc"]
    return [tive("future timestamp", p, http=[422], status="rejected", issue="TIMESTAMP_IN_FUTURE")]


def replay(seed: int) -> list[Step]:
    p = base(seed)
    return [tive("first delivery", p, http=[200], status="accepted"), tive("retry", p, http=[200], status="duplicate")]


def conflict(seed: int) -> list[Step]:
    first = base(seed)
    second = copy.deepcopy(first)
    second["Temperature"] = {"Celsius": 30, "Fahrenheit": 86}
    return [
        tive("original", first, http=[200], status="accepted"),
        tive("different temperature, same time", second, http=[200], status="conflict", issue="READING_ALREADY_EXISTS"),
    ]


def teleport(seed: int) -> list[Step]:
    device = scenario_device(seed)
    start = now_ms() - 2 * 3_600_000 - Rng(seed).randint(0, 3_600) * 1000
    la = generate_journey(seed=seed, device=device, origin=PLACES[8], destination=PLACES[8], readings=1, start_ms=start)
    bos = generate_journey(
        seed=seed + 1, device=device, origin=PLACES[2], destination=PLACES[2], readings=1, start_ms=start + 30 * 60_000
    )
    return [
        tive("fix in Los Angeles", la[0], http=[200], status="accepted"),
        tive("fix in Boston, +30 min", bos[0], http=[200], status="accepted", issue="IMPLAUSIBLE_MOVEMENT"),
    ]


def missing_location(seed: int) -> list[Step]:
    p = base(seed)
    del p["Location"]
    return [tive("no location", p, http=[200], status="partial", issue="MISSING_LOCATION")]


def invalid_json(seed: int) -> list[Step]:
    return [tive("truncated JSON", json.dumps(base(seed))[:80], http=[400])]


def logger_upload(seed: int) -> list[Step]:
    upload = generate_logger_upload(seed=seed, readings=12, unit="°F", excursion_rate=0)
    return [elpro("12-row upload", upload, http=[200], status="accepted", inserted=12)]


def logger_overlap(seed: int) -> list[Step]:
    first = generate_logger_upload(seed=seed, readings=8, excursion_rate=0)
    second = next_upload(first, extra=4, seed=seed + 1)
    return [
        elpro("first upload (8 rows)", first, http=[200], status="accepted", inserted=8),
        elpro("second upload (8 old + 4 new)", second, http=[200], status="accepted", inserted=4),
    ]


def logger_naive_time(seed: int) -> list[Step]:
    upload = generate_logger_upload(seed=seed, readings=4)
    upload["series"]["start"] = upload["series"]["start"][:19]
    return [elpro("naive timestamp", upload, http=[422], status="rejected", issue="INVALID_TIMESTAMP")]


def bad_auth(seed: int) -> list[Step]:
    step = tive("invalid key", base(seed), http=[401])
    step.invalid_key = True
    return [step]


SCENARIOS = [
    Scenario("valid", "Valid reading", "A complete, well-formed payload.", valid),
    Scenario("epoch-seconds", "Epoch in seconds", "EntryTimeEpoch sent in seconds instead of milliseconds.", epoch_seconds),
    Scenario("numeric-strings", "Numbers as strings", 'Temperature and signal sent as "10.5" instead of 10.5.', numeric_strings),
    Scenario("sentinel", "Probe disconnected", "ProbeTemperature reports the int16 'no reading' marker −32768.", sentinel),
    Scenario("bad-coords", "Invalid coordinates", "Latitude 95: the sensor reading should survive, the location should not.", bad_coords),
    Scenario("null-island", "Null Island (0, 0)", "A failed GPS fix reported as 0,0.", null_island),
    Scenario("utc-mismatch", "Timezone bug in EntryTimeUtc", "EntryTimeUtc is local time (UTC−5) labelled with Z; epoch is correct.", utc_mismatch),
    Scenario("name-only-known", "DeviceName only (known device)", "DeviceId omitted, but the DeviceName was seen before with an IMEI, so it is resolved.", name_only_known),
    Scenario("name-only-unknown", "DeviceName only (unknown device)", "No DeviceId and a DeviceName never seen before: cannot produce device_imei.", name_only_unknown),
    Scenario("bad-imei", "Malformed IMEI", "DeviceId is not 15 digits.", bad_imei),
    Scenario("future", "Timestamp in the future", "Reading dated 3 days ahead (device clock fault).", future),
    Scenario("replay", "Webhook retry (exact replay)", "The same delivery sent twice; the second must not create data.", replay),
    Scenario("conflict", "Same time, different reading", "A second delivery for the same device and time with a different temperature: the first is kept and the conflict reported.", conflict),
    Scenario("teleport", "Impossible travel", "Same device reports Los Angeles, then Boston 30 minutes later.", teleport),
    Scenario("missing-location", "No Location block", "Location omitted entirely: store the sensor reading, report the gap.", missing_location),
    Scenario("invalid-json", "Malformed JSON", "Truncated body: a request error, but still logged by the API.", invalid_json),
    Scenario("logger-upload", "Logger upload (2nd provider)", "Passive logger, °F channel, 12 rows in one upload → 12 readings via /api/webhook/elpro.", logger_upload),
    Scenario("logger-overlap", "Logger re-uploads its memory", "Second upload repeats 8 old rows and adds 4 new: only the 4 new ones are stored.", logger_overlap),
    Scenario("logger-naive-time", "Logger time without offset", "series.start has no UTC offset: ambiguous on a cross-timezone lane, so rejected.", logger_naive_time),
    Scenario("bad-auth", "Wrong API key", "Sent with an invalid key.", bad_auth),
]  # fmt: skip

SCENARIOS_BY_ID = {s.id: s for s in SCENARIOS}


def meets_expectation(expect: Expectation, http_status: int, body: Any) -> bool:
    b = body if isinstance(body, dict) else {}
    if http_status not in expect.http:
        return False
    if expect.status and b.get("status") != expect.status:
        return False
    if expect.issue and not any(i.get("code") == expect.issue for i in b.get("issues") or []):
        return False
    if expect.inserted is not None:
        inserted = sum(1 for r in b.get("readings") or [] if r.get("sensor", {}).get("outcome") == "inserted")
        return inserted == expect.inserted
    return True
