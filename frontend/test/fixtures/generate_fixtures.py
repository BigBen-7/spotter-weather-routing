"""Writes the API response fixtures used by the frontend tests.

The real backend service and provider adapters run against the backend's own fake
providers, so each fixture has exactly the shape and values the API would produce.
Nothing here calls a network, and nothing in it is real route or weather data.

Run from the repository root:

    backend/.venv/bin/python frontend/test/fixtures/generate_fixtures.py
"""

from __future__ import annotations

import json
import sys
from datetime import UTC, datetime
from pathlib import Path

import httpx

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[2] / "backend"))

from spotter.providers.openmeteo import OpenMeteoClient  # noqa: E402
from spotter.providers.ratelimit import SlidingWindowLimiter  # noqa: E402
from spotter.providers.tomtom import TomTomClient  # noqa: E402
from spotter.services.analysis import AnalysisInput, analyse  # noqa: E402
from tests.fakes import LON, FakeProviders, geocode_json, lat_at_mile, route_json  # noqa: E402

NOW = datetime(2027, 1, 10, 12, 0, tzinfo=UTC)
DEPARTURE = datetime(2027, 1, 15, 8, 0)
# 08:00 in America/Chicago.
DEPARTURE_TS = int(datetime(2027, 1, 15, 14, 0, tzinfo=UTC).timestamp())
MILES = 200


def hours_after_departure(ts: int) -> int:
    return (ts - DEPARTURE_TS) // 3600


def mid_route(latitude: float) -> bool:
    return lat_at_mile(70) <= latitude <= lat_at_mile(130)


def mixed_weather(latitude: float, longitude: float, ts: int) -> dict:
    """Route 1 meets No Travel wind, route 2 High, route 3 Moderate rain.

    Conditions change with time so the slider has something to show, and the forecast
    has no rain values from hour 45, so late heatmap hours are Unknown.
    """
    hour = hours_after_departure(ts)
    values: dict = {}
    if mid_route(latitude):
        if abs(longitude - LON) < 0.2:
            values["wind_speed_10m"] = 47.0 if hour < 24 else 12.0
        elif longitude < LON:
            values["wind_speed_10m"] = 37.0 if hour < 24 else 58.0
        else:
            values["rain"] = 0.15 if hour < 24 else 0.6
    if hour >= 45:
        values["rain"] = None
    return values


def run(providers: FakeProviders, cargo: float = 35_000) -> dict:
    client = httpx.Client(transport=providers.transport())
    return analyse(
        AnalysisInput(
            origin="origin town",
            destination="destination town",
            departure_local=DEPARTURE,
            cargo_weight_lb=cargo,
            interval_miles=25,
        ),
        TomTomClient("test-key", client, base_url="https://tomtom.invalid", min_confidence=0.6),
        OpenMeteoClient(
            client,
            SlidingWindowLimiter([(1_000_000, 60)]),
            base_url="https://openmeteo.invalid",
            api_key="",
            max_wait_s=0,
        ),
        clock=lambda: NOW,
    )


def providers(routes: list[dict], weather) -> FakeProviders:
    fake = FakeProviders()
    fake.geocodes = {
        "origin town": geocode_json(address="Origin Town, NE"),
        "destination town": geocode_json(lat_at_mile(MILES), address="Destination City, SD"),
    }
    fake.routes = routes
    fake.weather = weather
    return fake


def three_routes() -> list[dict]:
    toll = {"sectionType": "TOLL_ROAD", "startPointIndex": 0, "endPointIndex": 4}
    return [
        route_json(MILES, seconds=12_000),
        route_json(MILES, seconds=13_200, lon=-100.8),
        route_json(MILES, seconds=14_400, lon=-99.2, sections=[toll]),
    ]


SCENARIOS = {
    # Three routes: one excluded (No Travel), two ranked.
    "three-routes": lambda: run(providers(three_routes(), mixed_weather)),
    # The provider returned two routes, both calm.
    "fewer-routes": lambda: run(
        providers(
            [route_json(MILES, seconds=12_000), route_json(MILES, seconds=12_600, lon=-100.8)],
            lambda lat, lon, ts: {},
        )
    ),
    # No eligible route: No Travel on one, missing rain on the other.
    "none-eligible": lambda: run(
        providers(
            [route_json(MILES, seconds=12_000), route_json(MILES, seconds=13_200, lon=-100.8)],
            lambda lat, lon, ts: (
                {"wind_speed_10m": 60.0}
                if mid_route(lat) and abs(lon - LON) < 0.2
                else {"rain": None}
                if mid_route(lat) and lon < LON - 0.2
                else {}
            ),
        )
    ),
}


def main() -> None:
    for name, build in SCENARIOS.items():
        path = HERE / f"{name}.json"
        path.write_text(json.dumps(build(), separators=(",", ":")) + "\n")
        data = json.loads(path.read_text())
        print(
            name,
            f"{path.stat().st_size} bytes",
            data["recommendation"]["route_id"],
            [
                (r["id"], r["status"], {k: round(v) for k, v in r["metrics"]["miles_by_level"].items() if v})
                for r in data["routes"]
            ],
            [w["code"] for w in data["warnings"]],
        )


if __name__ == "__main__":
    main()
