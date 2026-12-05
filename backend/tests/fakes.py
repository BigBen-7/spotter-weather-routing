"""HTTP-level fakes of TomTom and Open-Meteo, so the real adapters run in tests."""

from __future__ import annotations

import math
from collections.abc import Callable
from datetime import UTC, datetime
from urllib.parse import unquote

import httpx

from spotter.domain.geo import EARTH_RADIUS_M, METERS_PER_MILE

START_LAT = 40.0
LON = -100.0
_METERS_PER_DEGREE = math.radians(1) * EARTH_RADIUS_M

CALM = {
    "wind_speed_10m": 5.0,
    "wind_gusts_10m": 10.0,
    "rain": 0.0,
    "showers": 0.0,
    "snowfall": 0.0,
}


def lat_at_mile(mile: float, start_lat: float = START_LAT) -> float:
    return start_lat + mile * METERS_PER_MILE / _METERS_PER_DEGREE


def mile_at_lat(latitude: float, start_lat: float = START_LAT) -> float:
    return (latitude - start_lat) * _METERS_PER_DEGREE / METERS_PER_MILE


def route_json(
    miles: float = 100,
    *,
    seconds: float = 7200,
    lon: float = LON,
    countries: tuple[str, ...] = ("USA",),
    modes: tuple[str, ...] = ("truck",),
    sections: list[dict] | None = None,
    point_every_miles: float = 5,
) -> dict:
    """A straight northbound route with progress data at every point."""
    count = max(2, math.ceil(miles / point_every_miles) + 1)
    marks = [miles * i / (count - 1) for i in range(count)]
    # All routes share their endpoints and bulge sideways by ``lon - LON``.
    points = [
        {
            "latitude": lat_at_mile(m),
            "longitude": LON + (lon - LON) * math.sin(math.pi * m / miles),
        }
        for m in marks
    ]
    last = count - 1

    def split(values: tuple[str, ...], kind: str, key: str) -> list[dict]:
        size = last / len(values)
        return [
            {
                "sectionType": kind,
                "startPointIndex": round(i * size),
                "endPointIndex": round((i + 1) * size),
                key: value,
            }
            for i, value in enumerate(values)
        ]

    all_sections = split(modes, "TRAVEL_MODE", "travelMode") if modes else []
    all_sections += split(countries, "COUNTRY", "countryCode") if countries else []
    length = miles * METERS_PER_MILE
    return {
        "summary": {
            "lengthInMeters": round(length),
            "travelTimeInSeconds": seconds,
            "trafficDelayInSeconds": 0,
        },
        "legs": [{"points": points}],
        "sections": all_sections + (sections or []),
        "progress": [
            {
                "pointIndex": i,
                "distanceInMeters": length * m / miles,
                "travelTimeInSeconds": seconds * m / miles,
            }
            for i, m in enumerate(marks)
        ],
    }


def geocode_json(
    latitude: float = START_LAT,
    longitude: float = LON,
    *,
    country: str = "US",
    state: str = "NE",
    address: str = "Somewhere, NE",
    confidence: float = 0.99,
    entity_type: str | None = None,
) -> dict:
    result = {
        "matchConfidence": {"score": confidence},
        "position": {"lat": latitude, "lon": longitude},
        "address": {
            "countryCode": country,
            "countrySubdivision": state,
            "freeformAddress": address,
        },
    }
    if entity_type:
        result["entityType"] = entity_type
    return {"results": [result]}


class FakeProviders:
    """Mutate the attributes to shape provider behaviour in a test."""

    def __init__(self):
        self.geocodes = {
            "origin town": geocode_json(),
            "destination town": geocode_json(lat_at_mile(100), address="Elsewhere, NE"),
        }
        self.routes = [route_json(), route_json(seconds=7500, lon=-100.5)]
        self.zone = "America/Chicago"
        # (latitude, longitude, epoch) -> overrides on CALM
        self.weather: Callable[[float, float, int], dict] = lambda lat, lon, ts: {}
        self.overrides: dict[str, Callable[[httpx.Request], httpx.Response]] = {}
        self.requests: list[httpx.Request] = []

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    def calls(self, kind: str) -> list[httpx.Request]:
        return [r for r in self.requests if self.kind(r) == kind]

    @staticmethod
    def kind(request: httpx.Request) -> str:
        if "/geocode/" in request.url.path:
            return "geocode"
        if "/calculateRoute/" in request.url.path:
            return "routing"
        return "weather" if "hourly" in request.url.params else "timezone"

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        kind = self.kind(request)
        if kind in self.overrides:
            return self.overrides[kind](request)
        return getattr(self, f"_{kind}")(request)

    def _geocode(self, request):
        raw = request.url.raw_path.decode().split("?")[0]
        name = unquote(raw.rsplit("/", 1)[1].removesuffix(".json"))
        return httpx.Response(200, json=self.geocodes.get(name, {"results": []}))

    def _routing(self, request):
        return httpx.Response(200, json={"routes": self.routes})

    def _timezone(self, request):
        return httpx.Response(200, json={"timezone": self.zone})

    def _weather(self, request):
        return httpx.Response(200, json=self.weather_body(request))

    def weather_body(self, request):
        params = request.url.params
        latitudes = [float(v) for v in params["latitude"].split(",")]
        longitudes = [float(v) for v in params["longitude"].split(",")]
        start, end = (
            int(datetime.fromisoformat(params[key]).replace(tzinfo=UTC).timestamp())
            for key in ("start_hour", "end_hour")
        )
        times = list(range(start, end + 1, 3600))
        body = []
        for lat, lon in zip(latitudes, longitudes, strict=True):
            rows = [{**CALM, **self.weather(lat, lon, ts)} for ts in times]
            body.append(
                {
                    "hourly_units": {
                        "time": "unixtime",
                        "wind_speed_10m": "mp/h",
                        "wind_gusts_10m": "mp/h",
                        "rain": "inch",
                        "showers": "inch",
                        "snowfall": "inch",
                    },
                    "hourly": {"time": times, **{name: [r[name] for r in rows] for name in CALM}},
                }
            )
        return body[0] if len(body) == 1 else body
