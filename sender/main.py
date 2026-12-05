import asyncio
import base64
import binascii
import json
import math
import os
import random
import re
import secrets
import time
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from typing import Annotated, Any, Literal

import httpx
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field

from .generator import (
    FLEET,
    PLACES,
    PROFILES,
    device_by_imei,
    generate_journey,
    generate_payload,
    now_ms,
    profile_by_id,
)
from .logger import generate_logger_upload, next_upload
from .scenarios import SCENARIOS, SCENARIOS_BY_ID, Expectation, Provider, meets_expectation
from .target import send_to_webhook, target

HERE = Path(__file__).parent
SAMPLES = json.loads((HERE / "data" / "sample-tive-payloads.json").read_text())["payloads"]
SAMPLES_JSON = json.dumps(SAMPLES).replace("<", "\\u003c")
MAX_BODY_CHARS = 1_000_000
ALLOWED_PROXY_PATHS = re.compile(r"health|events|readings|events/[0-9a-f-]{36}", re.I)

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=HERE / "static"), name="static")
templates = Jinja2Templates(directory=HERE / "templates")


def basic_auth_password(header: str) -> str | None:
    scheme, _, encoded = header.partition(" ")
    if scheme != "Basic":
        return None
    try:
        return base64.b64decode(encoded, validate=True).decode().partition(":")[2]
    except (binascii.Error, UnicodeDecodeError):
        return None


@app.middleware("http")
async def require_password(request: Request, call_next: Any) -> Response:
    password = os.environ.get("SENDER_PASSWORD")
    if not password and os.environ.get("VERCEL"):
        return Response("SENDER_PASSWORD must be set when deployed", 503)
    supplied = basic_auth_password(request.headers.get("authorization", ""))
    if password and not (supplied and secrets.compare_digest(supplied.encode(), password.encode())):
        return Response("Authentication required", 401, {"www-authenticate": 'Basic realm="Tive mock sender"'})
    response: Response = await call_next(request)
    response.headers.update(
        {"cache-control": "no-store", "x-content-type-options": "nosniff", "x-frame-options": "DENY"}
    )
    return response


# Also the CSRF defence: a cross-site form cannot send application/json without a CORS preflight, which fails.
def require_json(request: Request) -> None:
    if not re.match(r"application/json\b", request.headers.get("content-type", ""), re.I):
        raise HTTPException(415, "Content-Type must be application/json")


api = APIRouter(prefix="/api", dependencies=[Depends(require_json)])


@app.get("/")
def index(request: Request) -> Response:
    url, key = target()
    context = {
        "target_url": url,
        "key_configured": bool(key),
        "samples": SAMPLES,
        "samples_json": SAMPLES_JSON,
        "scenarios": SCENARIOS,
        "fleet": FLEET,
        "places": PLACES,
        "profiles": PROFILES,
    }
    return templates.TemplateResponse(request, "index.html", context)


@app.get("/api/proxy")
async def proxy(request: Request, path: str = "") -> Response:
    if not ALLOWED_PROXY_PATHS.fullmatch(path):
        return JSONResponse({"error": "path not allowed"}, 400)
    params = httpx.QueryParams([(k, v) for k, v in request.query_params.multi_items() if k != "path"])
    url, key = target()
    try:
        async with httpx.AsyncClient() as client:
            res = await client.get(f"{url}/api/{path}", params=params, headers={"x-api-key": key}, timeout=15)
    except httpx.HTTPError as err:
        return JSONResponse({"error": f"Integration API unreachable: {err or type(err).__name__}"}, 502)
    return Response(res.content, res.status_code, media_type="application/json")


class GenerateInput(BaseModel):
    device: str | None = None
    profile: str = "fridge"


@api.post("/generate")
def generate(input: GenerateInput) -> dict[str, Any]:
    if input.device is None:
        return generate_payload()
    journey = generate_journey(
        device=device_by_imei(input.device),
        profile=profile_by_id(input.profile),
        readings=1,
        start_ms=now_ms() - 60_000,
    )
    return journey[0]


class JourneyInput(BaseModel):
    device: str
    origin: Annotated[int, Field(ge=0, lt=len(PLACES))]
    destination: Annotated[int, Field(ge=0, lt=len(PLACES))]
    profile: str = "fridge"
    readings: Annotated[int, Field(ge=1, le=100)] = 12
    interval_min: Annotated[int, Field(ge=1, le=1440)] = 30
    excursion_pct: Annotated[float, Field(ge=0, le=100)] = 10


@api.post("/journey")
def journey(input: JourneyInput) -> list[dict[str, Any]]:
    return generate_journey(
        device=device_by_imei(input.device),
        origin=PLACES[input.origin],
        destination=PLACES[input.destination],
        profile=profile_by_id(input.profile),
        readings=input.readings,
        interval_min=input.interval_min,
        excursion_rate=input.excursion_pct / 100,
    )


@api.post("/scenarios/{scenario_id}")
def build_scenario(scenario_id: str) -> Response:
    scenario = SCENARIOS_BY_ID.get(scenario_id)
    if not scenario:
        return JSONResponse({"error": "unknown scenario"}, 404)
    steps = scenario.build(now_ms() + random.randrange(1_000_000))
    return JSONResponse(
        [
            asdict(step)
            | {
                "label": f"{scenario.label}: {step.label}",
                "body": step.body if isinstance(step.body, str) else json.dumps(step.body),
            }
            for step in steps
        ]
    )


class LoggerInput(BaseModel):
    profile: str = "fridge"
    readings: Annotated[int, Field(ge=1, le=2000)] = 24
    interval_min: Annotated[int, Field(ge=1, le=1440)] = 15
    unit: Literal["°C", "°F"] = "°F"


@api.post("/logger")
def logger(input: LoggerInput) -> dict[str, Any]:
    return generate_logger_upload(
        profile=profile_by_id(input.profile), readings=input.readings, interval_min=input.interval_min, unit=input.unit
    )


class ReuploadInput(BaseModel):
    upload: dict[str, Any]
    extra: Annotated[int, Field(ge=1, le=500)] = 6
    profile: str = "fridge"


@api.post("/logger/next")
def logger_next(input: ReuploadInput) -> Response:
    try:
        return JSONResponse(next_upload(input.upload, input.extra, profile_by_id(input.profile)))
    except (KeyError, TypeError, ValueError, IndexError):
        return JSONResponse({"error": "upload is not a logger upload this sender generated"}, 400)


class SendInput(BaseModel):
    body: Annotated[str, Field(min_length=1, max_length=MAX_BODY_CHARS)]
    provider: Provider = "tive"
    invalid_key: bool = False
    expect: Expectation | None = None


@api.post("/send")
async def send(input: SendInput) -> dict[str, Any]:
    async with httpx.AsyncClient() as client:
        result = await send_to_webhook(client, input.body, input.provider, input.invalid_key)
    if input.expect:
        result["pass"] = meets_expectation(input.expect, result["http_status"], result["response"])
    return result


class LoadInput(BaseModel):
    count: Annotated[int, Field(ge=1, le=300)] = 50
    concurrency: Annotated[int, Field(ge=1, le=20)] = 5
    batch_size: Annotated[int, Field(ge=1, le=100)] = 1


def percentile(sorted_values: list[int], p: float) -> int:
    return sorted_values[min(len(sorted_values) - 1, math.ceil(p / 100 * len(sorted_values)) - 1)]


@api.post("/load")
async def load(input: LoadInput) -> dict[str, Any]:
    seed = now_ms()
    payloads = [generate_payload(seed + i) for i in range(input.count)]
    chunks = [payloads[i : i + input.batch_size] for i in range(0, len(payloads), input.batch_size)]
    bodies = [json.dumps(chunk[0] if input.batch_size == 1 else chunk) for chunk in chunks]

    limit = asyncio.Semaphore(input.concurrency)
    async with httpx.AsyncClient(limits=httpx.Limits(max_connections=input.concurrency)) as client:

        async def deliver(body: str) -> dict[str, Any]:
            async with limit:
                return await send_to_webhook(client, body)

        started = time.perf_counter()
        results = await asyncio.gather(*(deliver(b) for b in bodies))
        wall_ms = (time.perf_counter() - started) * 1000

    latencies = sorted(r["latency_ms"] for r in results)
    by_status: Counter[str] = Counter()
    for r in results:
        body = r["response"] if isinstance(r["response"], dict) else {}
        by_status.update(body.get("summary") or ({body["status"]: 1} if "status" in body else {}))
    return {
        "payloads": input.count,
        "requests": len(bodies),
        "concurrency": input.concurrency,
        "batch_size": input.batch_size,
        "wall_ms": round(wall_ms),
        "payloads_per_sec": round(input.count / wall_ms * 1000, 1),
        "latency_ms": {
            "min": latencies[0],
            "p50": percentile(latencies, 50),
            "p95": percentile(latencies, 95),
            "p99": percentile(latencies, 99),
            "max": latencies[-1],
        },
        "http": Counter(str(r["http_status"]) for r in results),
        "ingest_status": by_status,
        "errors": [r["error"] for r in results if r.get("error")][:5],
    }


app.include_router(api)
