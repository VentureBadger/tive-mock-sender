import copy
import re
from datetime import datetime, timedelta
from random import Random
from typing import Any

from .generator import EPOCH, PLACES, PROFILES, Profile, now_ms

HEADROOM_MS = 24 * 3_600_000
Upload = dict[str, Any]


def iso_with_offset(ms: int, offset_min: int) -> str:
    local = (EPOCH + timedelta(milliseconds=ms + offset_min * 60_000)).strftime("%Y-%m-%dT%H:%M:%S")
    sign = "+" if offset_min >= 0 else "-"
    hours, minutes = divmod(abs(offset_min), 60)
    return f"{local}{sign}{hours:02d}:{minutes:02d}"


def parse_ms(iso: str) -> int:
    return int(datetime.fromisoformat(iso).timestamp() * 1000)


def offset_minutes(iso: str) -> int:
    m = re.search(r"([+-])(\d{2}):(\d{2})$", iso)
    return (-1 if m[1] == "-" else 1) * (int(m[2]) * 60 + int(m[3])) if m else 0


def generate_rows(
    rng: Random, count: int, profile: Profile, unit: str, excursion_rate: float
) -> list[list[float | None]]:
    rows: list[list[float | None]] = []
    for _ in range(count):
        c = rng.gauss(profile.target, profile.sd) + (rng.uniform(6, 12) if rng.random() < excursion_rate else 0)
        t = c * 9 / 5 + 32 if unit == "°F" else c
        humidity = None if rng.random() < 0.03 else round(min(95, max(5, rng.gauss(45, 6))), 1)
        rows.append([round(t, 2), humidity, round(c - 0.1 + rng.gauss(0, 0.05), 2)])
    return rows


def generate_logger_upload(
    seed: int | None = None,
    serial: str | None = None,
    profile: Profile = PROFILES[0],
    readings: int = 24,
    interval_min: int = 15,
    unit: str = "°F",
    start_ms: int | None = None,
    utc_offset_min: int = 60,
    excursion_rate: float = 0.03,
    now: int | None = None,
) -> Upload:
    rng = Random(now_ms() if seed is None else seed)
    count = min(max(readings, 1), 2000)
    interval = interval_min * 60_000
    now = now_ms() if now is None else now
    start = (now - count * interval - HEADROOM_MS if start_ms is None else start_ms) // 1000 * 1000
    place = rng.choice(PLACES)
    return {
        "loggerSerial": serial or f"EP{rng.getrandbits(32):08X}",
        "loggerName": f"Pallet-{rng.randint(1, 40)}",
        "shipmentRef": f"RX-{rng.randint(10000, 99999)}/LOGGER-LANE",
        "battery": rng.randint(40, 100),
        "uploadedAt": iso_with_offset(start + (count - 1) * interval, utc_offset_min),
        "uploadLocation": {
            "lat": round(place.lat + rng.gauss(0, 0.001), 6),
            "lon": round(place.lng + rng.gauss(0, 0.001), 6),
            "accuracyM": rng.randint(15, 80),
            "source": "gateway",
        },
        "channels": [
            {"id": 1, "measurand": "temperature", "unit": unit},
            {"id": 2, "measurand": "humidity", "unit": "%RH"},
            {"id": 3, "measurand": "probe_temperature", "unit": "°C"},
        ],
        "series": {
            "start": iso_with_offset(start, utc_offset_min),
            "intervalSeconds": interval // 1000,
            "values": generate_rows(rng, count, profile, unit, excursion_rate),
        },
    }


def next_upload(
    prev: Upload, extra: int, profile: Profile = PROFILES[0], seed: int | None = None, now: int | None = None
) -> Upload:
    # Loggers re-send their whole memory, so the next upload repeats every earlier row; new rows stop at now.
    series = prev["series"]
    interval_ms = series["intervalSeconds"] * 1000
    last_row = parse_ms(series["start"]) + (len(series["values"]) - 1) * interval_ms
    room = ((now_ms() if now is None else now) - last_row) // interval_ms
    extra = max(0, min(extra, room))
    rows = generate_rows(Random(now_ms() if seed is None else seed), extra, profile, prev["channels"][0]["unit"], 0.03)
    upload = copy.deepcopy(prev)
    upload["uploadedAt"] = iso_with_offset(last_row + extra * interval_ms, offset_minutes(series["start"]))
    upload["series"]["values"] += rows
    return upload
