import base64
import json

import pytest
from fastapi.testclient import TestClient

import sender.main
from sender.main import app

client = TestClient(app)


@pytest.fixture
def sent(monkeypatch):
    calls = []

    async def fake_send(_client, body, provider="tive", invalid_key=False):
        calls.append({"body": body, "provider": provider, "invalid_key": invalid_key})
        return {
            "http_status": 200,
            "latency_ms": 5,
            "request_id": "r1",
            "response": {"status": "accepted", "issues": []},
        }

    monkeypatch.setattr(sender.main, "send_to_webhook", fake_send)
    return calls


def post(path, data):
    return client.post(path, json=data)


def test_index_renders_every_tab_and_scenario():
    html = client.get("/").text
    assert html.count("data-scenario=") == 20
    assert 'data-panel="logger"' in html
    samples = json.loads(html.split('<script id="samples" type="application/json">')[1].split("</script>")[0])
    assert len(samples) == 13


def test_posts_must_be_json():
    res = client.post("/api/send", content="body=x", headers={"content-type": "application/x-www-form-urlencoded"})
    assert res.status_code == 415


def test_send_checks_the_expectation(sent):
    res = post("/api/send", {"body": "{}", "provider": "elpro", "expect": {"http": [200], "status": "accepted"}})
    assert (res.status_code, res.json()["pass"]) == (200, True)
    assert sent == [{"body": "{}", "provider": "elpro", "invalid_key": False}]


@pytest.mark.parametrize("data", [{"body": ""}, {"body": "{}", "provider": "acme"}, {"body": "x" * 1_000_001}])
def test_send_rejects_bad_input(sent, data):
    assert post("/api/send", data).status_code == 422
    assert sent == []


def test_scenario_steps_are_serialized_for_the_browser():
    steps = post("/api/scenarios/replay", {}).json()
    assert [s["label"] for s in steps] == [
        "Webhook retry (exact replay): first delivery",
        "Webhook retry (exact replay): retry",
    ]
    assert steps[0]["body"] == steps[1]["body"] and json.loads(steps[0]["body"])["DeviceId"]
    assert steps[1]["expect"] == {"http": [200], "status": "duplicate", "issue": None, "inserted": None}
    assert post("/api/scenarios/nope", {}).status_code == 404


def test_generators():
    assert post("/api/generate", {"device": "866088073468440", "profile": "frozen"}).json()["DeviceName"] == "B234567"
    assert (
        len(post("/api/journey", {"device": "866088073468440", "origin": 2, "destination": 5, "readings": 3}).json())
        == 3
    )
    upload = post("/api/logger", {"readings": 4, "unit": "°C"}).json()
    assert len(upload["series"]["values"]) == 4
    assert post("/api/logger/next", {"upload": upload, "extra": 2}).status_code == 200
    assert post("/api/logger/next", {"upload": {"series": 1}}).status_code == 400
    assert post("/api/journey", {"device": "x", "origin": 99, "destination": 0}).status_code == 422


def test_load_reports_latency_and_status_counts(sent):
    stats = post("/api/load", {"count": 10, "concurrency": 3, "batch_size": 4}).json()
    assert (stats["requests"], stats["http"], stats["ingest_status"]) == (3, {"200": 3}, {"accepted": 3})
    assert stats["latency_ms"]["p95"] == 5
    assert len(sent) == 3 and len(json.loads(sent[0]["body"])) == 4


def test_proxy_only_forwards_allowlisted_read_paths():
    assert client.get("/api/proxy?path=webhook/tive").status_code == 400
    assert client.get("/api/proxy?path=../admin").status_code == 400


def test_proxy_reports_an_unreachable_api(monkeypatch):
    monkeypatch.setenv("INTEGRATION_API_URL", "http://127.0.0.1:9")
    res = client.get("/api/proxy?path=health")
    assert res.status_code == 502


class TestPassword:
    @pytest.fixture(autouse=True)
    def password(self, monkeypatch):
        monkeypatch.setenv("SENDER_PASSWORD", "s3cret")

    def auth(self, user_pass):
        return {"authorization": "Basic " + base64.b64encode(user_pass.encode()).decode()}

    def test_requires_the_password(self):
        res = client.get("/")
        assert res.status_code == 401 and res.headers["www-authenticate"].startswith("Basic")
        assert client.get("/", headers=self.auth("any:wrong")).status_code == 401
        assert client.get("/", headers={"authorization": "Basic !!!"}).status_code == 401
        assert client.get("/static/app.js").status_code == 401

    def test_any_user_name_with_the_right_password(self):
        assert client.get("/", headers=self.auth("demo:s3cret")).status_code == 200


def test_refuses_to_run_deployed_without_a_password(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    monkeypatch.delenv("SENDER_PASSWORD", raising=False)
    assert client.get("/").status_code == 503
    assert post("/api/load", {"count": 1}).status_code == 503


def test_pages_cannot_be_framed():
    headers = client.get("/").headers
    assert (headers["x-frame-options"], headers["x-content-type-options"]) == ("DENY", "nosniff")
