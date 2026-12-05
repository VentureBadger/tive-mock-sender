import json
import os
import time
from datetime import UTC, datetime
from typing import Any

import httpx

INVALID_KEY = "pxf_definitely_not_a_valid_key"


def target() -> tuple[str, str]:
    url = os.environ.get("INTEGRATION_API_URL", "http://localhost:3100").rstrip("/")
    return url, os.environ.get("INTEGRATION_API_KEY", "")


def parse_json_or_text(text: str) -> Any:
    try:
        return json.loads(text)
    except ValueError:
        return text


async def send_to_webhook(
    client: httpx.AsyncClient, body: str, provider: str = "tive", invalid_key: bool = False
) -> dict[str, Any]:
    url, key = target()
    sent_at = datetime.now(UTC).isoformat()
    started = time.perf_counter()
    result: dict[str, Any] = {"request_id": None, "response": None, "sent_at": sent_at}
    try:
        res = await client.post(
            f"{url}/api/webhook/{provider}",
            content=body,
            headers={
                "content-type": "application/json",
                "x-api-key": INVALID_KEY if invalid_key else key,
                "user-agent": "tive-mock-sender/1.0",
            },
            timeout=20,
        )
        result |= {
            "http_status": res.status_code,
            "request_id": res.headers.get("x-request-id"),
            "response": parse_json_or_text(res.text),
        }
    except httpx.TimeoutException:
        result |= {"http_status": 0, "error": "Timed out after 20s"}
    except httpx.HTTPError as err:
        result |= {"http_status": 0, "error": str(err) or type(err).__name__}
    result["latency_ms"] = round((time.perf_counter() - started) * 1000)
    return result
