import json

import pytest

from sender.generator import now_ms
from sender.logger import parse_ms
from sender.scenarios import SCENARIOS, SCENARIOS_BY_ID, Expectation, meets_expectation
from tests.test_generator import validate_tive


def first_payload(scenario_id):
    return SCENARIOS_BY_ID[scenario_id].build(123)[0].body


def test_unique_ids_and_at_least_one_step():
    assert len(SCENARIOS_BY_ID) == len(SCENARIOS) == 20
    assert all(s.build(1) for s in SCENARIOS)


def test_valid_scenario_passes_the_tive_schema():
    validate_tive(first_payload("valid"))


@pytest.mark.parametrize(
    ("scenario_id", "check"),
    [
        ("epoch-seconds", lambda p: p["EntryTimeEpoch"] < 1e11),
        ("numeric-strings", lambda p: isinstance(p["Temperature"]["Celsius"], str)),
        ("sentinel", lambda p: p["ProbeTemperature"]["Celsius"] == -32768),
        ("bad-coords", lambda p: p["Location"]["Latitude"] == 95),
        ("null-island", lambda p: p["Location"]["Latitude"] == 0),
        ("name-only-unknown", lambda p: "DeviceId" not in p),
        ("bad-imei", lambda p: p["DeviceId"] == "12345"),
        ("future", lambda p: p["EntryTimeEpoch"] > now_ms() + 86_400_000),
        ("missing-location", lambda p: "Location" not in p),
    ],
)
def test_scenario_injects_its_defect(scenario_id, check):
    assert check(first_payload(scenario_id))


def test_utc_mismatch_shifts_the_utc_string_by_5h():
    p = first_payload("utc-mismatch")
    assert p["EntryTimeEpoch"] - parse_ms(p["EntryTimeUtc"].replace("Z", "+00:00")) == 5 * 3_600_000


def test_replay_sends_the_identical_payload_twice():
    a, b = SCENARIOS_BY_ID["replay"].build(5)
    assert a.body is b.body


def test_teleport_moves_one_device_across_the_continent_in_30_minutes():
    a, b = (s.body for s in SCENARIOS_BY_ID["teleport"].build(9))
    assert a["DeviceId"] == b["DeviceId"]
    assert b["EntryTimeEpoch"] - a["EntryTimeEpoch"] == 30 * 60_000


def test_invalid_json_is_not_parseable():
    body = first_payload("invalid-json")
    with pytest.raises(json.JSONDecodeError):
        json.loads(body)


def test_conflict_keeps_device_and_time_but_changes_the_reading():
    a, b = (s.body for s in SCENARIOS_BY_ID["conflict"].build(3))
    assert (b["DeviceId"], b["EntryTimeEpoch"]) == (a["DeviceId"], a["EntryTimeEpoch"])
    assert b["Temperature"] != a["Temperature"]


def test_only_bad_auth_uses_an_invalid_key():
    assert [s.id for s in SCENARIOS if any(step.invalid_key for step in s.build(1))] == ["bad-auth"]


def test_meets_expectation():
    body = {"status": "partial", "issues": [{"code": "INVALID_COORDINATES"}]}
    assert meets_expectation(Expectation(http=[200], status="partial", issue="INVALID_COORDINATES"), 200, body)
    assert not meets_expectation(Expectation(http=[200], status="accepted"), 200, body)
    assert not meets_expectation(Expectation(http=[422]), 200, body)
    assert not meets_expectation(Expectation(http=[200], issue="NULL_ISLAND_COORDINATES"), 200, body)
    assert meets_expectation(Expectation(http=[401]), 401, None)
    assert meets_expectation(Expectation(http=[401]), 401, "Unauthorized")


def test_meets_expectation_counts_inserted_readings():
    body = {
        "status": "accepted",
        "readings": [{"sensor": {"outcome": "conflict"}}, {"sensor": {"outcome": "inserted"}}],
    }
    assert meets_expectation(Expectation(http=[200], inserted=1), 200, body)
    assert not meets_expectation(Expectation(http=[200], inserted=2), 200, body)
