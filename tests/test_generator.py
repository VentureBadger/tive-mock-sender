import json
from pathlib import Path

import fastjsonschema

from sender.generator import FLEET, PLACES, PROFILES, Rng, generate_journey, generate_payload

SCHEMA = json.loads((Path(__file__).parent.parent / "sender" / "data" / "tive-incoming-schema.json").read_text())
validate_tive = fastjsonschema.compile(SCHEMA)
JAN_1_2026 = 1767225600000


def test_payloads_conform_to_the_tive_schema_across_many_seeds():
    for seed in range(1, 301):
        validate_tive(generate_payload(seed))


def test_deterministic_for_a_seed():
    assert generate_payload(42) == generate_payload(42)
    assert generate_payload(42) != generate_payload(43)


def test_celsius_and_fahrenheit_agree():
    for seed in range(1, 51):
        t = generate_payload(seed)["Temperature"]
        assert abs((t["Fahrenheit"] - 32) * 5 / 9 - t["Celsius"]) < 0.01


def test_accuracy_matches_the_location_method():
    for seed in range(1, 101):
        loc = generate_payload(seed)["Location"]
        meters = loc["Accuracy"]["Meters"]
        assert {"gps": meters <= 15, "cell": meters >= 300, "wifi": True}[loc["LocationMethod"]]


JOURNEY = generate_journey(
    seed=7, device=FLEET[1], origin=PLACES[2], destination=PLACES[5], profile=PROFILES[0],
    readings=10, interval_min=15, start_ms=JAN_1_2026, excursion_rate=0,
)  # fmt: skip


def test_journey_readings_are_ordered_at_the_interval():
    ts = [p["EntryTimeEpoch"] for p in JOURNEY]
    assert ts[0] == JAN_1_2026
    assert [b - a for a, b in zip(ts, ts[1:], strict=False)] == [15 * 60_000] * 9
    assert JOURNEY[0]["EntryTimeUtc"] == "2026-01-01T00:00:00Z"


def test_journey_travels_from_origin_to_destination():
    assert JOURNEY[0]["Location"]["FormattedAddress"] == PLACES[2].address
    assert JOURNEY[-1]["Location"]["FormattedAddress"] == PLACES[5].address
    assert abs(JOURNEY[-1]["Location"]["Latitude"] - PLACES[5].lat) < 0.05


def test_fridge_profile_without_excursions_stays_in_band():
    assert all(1 < p["Temperature"]["Celsius"] < 9 for p in JOURNEY)


def test_battery_only_drains_and_one_shipment_per_journey():
    levels = [p["Battery"]["Percentage"] for p in JOURNEY]
    assert levels == sorted(levels, reverse=True)
    assert len({p["ShipmentId"] for p in JOURNEY}) == 1
    assert all(p["DeviceId"] == p["Shipment"]["DeviceId"] == FLEET[1].imei for p in JOURNEY)


def test_excursions_are_injected_when_asked():
    hot = generate_journey(seed=3, profile=PROFILES[0], readings=40, excursion_rate=1, start_ms=0)
    assert all(p["Temperature"]["Celsius"] > 9 for p in hot[1:-1])


def test_rng_bounds():
    rng = Rng(1)
    for _ in range(1000):
        assert 0 <= rng.next() < 1
        assert 3 <= rng.randint(3, 5) <= 5
