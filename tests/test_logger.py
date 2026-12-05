from sender.generator import PROFILES
from sender.logger import generate_logger_upload, iso_with_offset, next_upload, parse_ms

JAN_1_2025 = 1735689600000


def test_iso_with_offset_round_trips():
    ms = 1739170800000
    assert iso_with_offset(ms, 60) == "2025-02-10T08:00:00+01:00"
    assert iso_with_offset(ms, -300) == "2025-02-10T02:00:00-05:00"
    assert iso_with_offset(ms, 330) == "2025-02-10T12:30:00+05:30"
    assert all(parse_ms(iso_with_offset(ms, off)) == ms for off in (60, -300, 330, 0))


UPLOAD = generate_logger_upload(seed=1, readings=20, interval_min=10, unit="°F", start_ms=JAN_1_2025, excursion_rate=0)


def test_one_row_per_interval_and_one_value_per_channel():
    rows = UPLOAD["series"]["values"]
    assert len(rows) == 20
    assert all(len(r) == len(UPLOAD["channels"]) for r in rows)
    assert UPLOAD["series"]["intervalSeconds"] == 600


def test_serial_and_explicit_offsets():
    assert UPLOAD["loggerSerial"].startswith("EP") and len(UPLOAD["loggerSerial"]) == 10
    assert parse_ms(UPLOAD["series"]["start"]) == JAN_1_2025
    assert parse_ms(UPLOAD["uploadedAt"]) == JAN_1_2025 + 19 * 600_000


def test_fahrenheit_inside_the_fridge_band():
    assert all(1 < (f - 32) * 5 / 9 < 9 for f, *_ in UPLOAD["series"]["values"])


def test_deterministic_for_a_seed():
    assert generate_logger_upload(seed=9, start_ms=JAN_1_2025) == generate_logger_upload(seed=9, start_ms=JAN_1_2025)


def test_next_upload_repeats_memory_and_appends():
    first = generate_logger_upload(seed=2, readings=8, start_ms=JAN_1_2025)
    second = next_upload(first, extra=4, seed=3)
    assert (second["loggerSerial"], second["series"]["start"]) == (first["loggerSerial"], first["series"]["start"])
    assert second["series"]["values"][:8] == first["series"]["values"]
    assert len(second["series"]["values"]) == 12
    assert len(first["series"]["values"]) == 8
    assert parse_ms(second["uploadedAt"]) == JAN_1_2025 + 11 * first["series"]["intervalSeconds"] * 1000


def test_next_upload_never_writes_the_future():
    now = JAN_1_2025 + 86_400_000
    first = generate_logger_upload(seed=2, readings=4, interval_min=60, start_ms=now - 5 * 3_600_000)
    second = next_upload(first, extra=10, now=now)
    assert len(second["series"]["values"]) == 6
    assert parse_ms(second["uploadedAt"]) <= now


def test_next_upload_keeps_the_profile():
    frozen = next(p for p in PROFILES if p.target < -10)
    first = generate_logger_upload(seed=2, readings=2, profile=frozen, unit="°C", excursion_rate=0)
    second = next_upload(first, extra=5, profile=frozen, seed=4)
    assert all(c < -5 for c, *_ in second["series"]["values"][2:])
