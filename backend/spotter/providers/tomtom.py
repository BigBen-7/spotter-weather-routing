"""TomTom Geocoding (Search v2) and Calculate Route (Routing v1) adapter."""

from __future__ import annotations

import math
import time
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from urllib.parse import quote

import httpx

from ..domain.geo import Point
from ..domain.route_line import ProgressAnchor
from .errors import (
    LocationNotFound,
    NoRouteFound,
    ProviderBadResponse,
    ProviderError,
    ProviderNotConfigured,
)
from .http import get_with_retry, json_body

PROVIDER = "TomTom"
SECTION_TYPES = ("travelMode", "country", "ferry", "toll", "tunnel", "unpaved", "lowEmissionZone")
MAX_ALTERNATIVES = 2  # plus the primary route: three in total
# A state or country name is too vague to be a journey endpoint.
_TOO_BROAD_ENTITIES = frozenset({"Country", "CountrySubdivision"})
_NO_ROUTE_CODES = frozenset({"NO_ROUTE_FOUND", "MAP_MATCHING_FAILURE"})


@dataclass(frozen=True)
class GeocodeResult:
    latitude: float
    longitude: float
    address: str
    country_code: str | None
    state_code: str | None
    confidence: float | None


@dataclass(frozen=True)
class Section:
    type: str
    start_index: int
    end_index: int
    country_code: str | None = None
    travel_mode: str | None = None


@dataclass(frozen=True)
class ProviderRoute:
    points: tuple[Point, ...]
    length_m: float
    travel_time_s: int
    traffic_delay_s: int | None
    anchors: tuple[ProgressAnchor, ...] | None
    sections: tuple[Section, ...]


@dataclass(frozen=True)
class RouteResponse:
    routes: tuple[ProviderRoute, ...]
    unreadable_count: int


def _number(value: object) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("not a finite number")
    return float(value)


def _point(latitude: object, longitude: object) -> Point:
    lat, lon = _number(latitude), _number(longitude)
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        raise ValueError("coordinate out of range")
    return (lat, lon)


def _state_code(address: dict) -> str | None:
    """The two-letter state code, from whichever field carries it."""
    for field in ("countrySubdivisionCode", "countrySubdivision"):
        value = str(address.get(field) or "").removeprefix("US-")
        if len(value) == 2:
            return value.upper()
    return None


def _anchors(raw: object) -> tuple[ProgressAnchor, ...] | None:
    """None when progress is absent or any entry is malformed."""
    if not isinstance(raw, list) or not raw:
        return None
    try:
        return tuple(
            ProgressAnchor(
                point_index=int(_number(entry["pointIndex"])),
                distance_m=_number(entry["distanceInMeters"]),
                time_s=_number(entry["travelTimeInSeconds"]),
            )
            for entry in raw
        )
    except (KeyError, TypeError, ValueError):
        return None


def _section(raw: dict) -> Section:
    return Section(
        type=str(raw["sectionType"]),
        start_index=int(_number(raw["startPointIndex"])),
        end_index=int(_number(raw["endPointIndex"])),
        country_code=raw.get("countryCode"),
        travel_mode=raw.get("travelMode"),
    )


def _route(raw: dict) -> ProviderRoute:
    summary = raw["summary"]
    points = tuple(
        _point(p["latitude"], p["longitude"]) for leg in raw["legs"] for p in leg["points"]
    )
    length = _number(summary["lengthInMeters"])
    duration = _number(summary["travelTimeInSeconds"])
    if len(points) < 2 or length <= 0 or duration < 0:
        raise ValueError("empty route")
    delay = summary.get("trafficDelayInSeconds")
    return ProviderRoute(
        points=points,
        length_m=length,
        travel_time_s=round(duration),
        traffic_delay_s=round(_number(delay)) if delay is not None else None,
        anchors=_anchors(raw.get("progress")),
        sections=tuple(_section(s) for s in raw.get("sections", [])),
    )


class TomTomClient:
    def __init__(
        self,
        api_key: str,
        client: httpx.Client,
        *,
        base_url: str = "https://api.tomtom.com",
        min_confidence: float = 0.6,
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._key = api_key
        self._client = client
        self._base = base_url.rstrip("/")
        self._min_confidence = min_confidence
        self._sleep = sleep

    def _get(self, path: str, params: list[tuple[str, str]]) -> httpx.Response:
        if not self._key:
            raise ProviderNotConfigured(PROVIDER, "The routing provider is not configured.")
        return get_with_retry(
            self._client,
            f"{self._base}{path}",
            [("key", self._key), *params],
            PROVIDER,
            sleep=self._sleep,
        )

    def geocode(self, query: str) -> GeocodeResult:
        path = f"/search/2/geocode/{quote(query, safe='')}.json"
        response = self._get(path, [("limit", "1")])
        if response.status_code == 400:
            raise LocationNotFound(PROVIDER, f"Could not find the location {query!r}.")
        if response.status_code != 200:
            raise ProviderError(PROVIDER, f"Geocoding failed (HTTP {response.status_code}).")

        not_found = LocationNotFound(
            PROVIDER, f"Could not find a specific location for {query!r}. Add a city and state."
        )
        try:
            results = json_body(response)["results"]
            if not results:
                raise not_found
            top = results[0]
            address = top.get("address", {})
            confidence = top.get("matchConfidence", {}).get("score")
            if confidence is not None and _number(confidence) < self._min_confidence:
                raise not_found
            if top.get("entityType") in _TOO_BROAD_ENTITIES:
                raise not_found
            lat, lon = _point(top["position"]["lat"], top["position"]["lon"])
            return GeocodeResult(
                latitude=lat,
                longitude=lon,
                address=str(address.get("freeformAddress") or query),
                country_code=address.get("countryCode"),
                state_code=_state_code(address),
                confidence=confidence,
            )
        except (KeyError, TypeError, ValueError, AttributeError) as exc:
            raise ProviderBadResponse(PROVIDER, "Unreadable geocoding response.") from exc

    def truck_routes(
        self, origin: Point, destination: Point, depart_at: datetime | None
    ) -> RouteResponse:
        """Up to three truck routes. ``depart_at`` None means "now".

        Cargo weight is deliberately not sent: it is not gross vehicle weight.
        """
        locations = f"{origin[0]},{origin[1]}:{destination[0]},{destination[1]}"
        params = [
            ("travelMode", "truck"),
            ("vehicleCommercial", "true"),
            # Advisory only, and it covers every border including Canada's. The countries
            # of each returned route are still checked.
            ("avoid", "borderCrossings"),
            ("maxAlternatives", str(MAX_ALTERNATIVES)),
            ("departAt", depart_at.isoformat(timespec="seconds") if depart_at else "now"),
            ("traffic", "true"),
            ("routeRepresentation", "polyline"),
            ("extendedRouteRepresentation", "distance"),
            ("extendedRouteRepresentation", "travelTime"),
            *[("sectionType", name) for name in SECTION_TYPES],
        ]
        response = self._get(f"/routing/1/calculateRoute/{locations}/json", params)
        body = json_body(response)

        if response.status_code != 200:
            code = None
            if isinstance(body, dict) and isinstance(body.get("detailedError"), dict):
                code = body["detailedError"].get("code")
            if code in _NO_ROUTE_CODES:
                raise NoRouteFound(PROVIDER, "No truck route is available between these places.")
            raise ProviderError(PROVIDER, f"Truck routing failed (HTTP {response.status_code}).")

        if not isinstance(body, dict) or not isinstance(body.get("routes"), list):
            raise ProviderBadResponse(PROVIDER, "Unreadable routing response.")
        if not body["routes"]:
            raise NoRouteFound(PROVIDER, "No truck route is available between these places.")

        routes, unreadable = [], 0
        for raw in body["routes"][: MAX_ALTERNATIVES + 1]:
            try:
                routes.append(_route(raw))
            except (KeyError, TypeError, ValueError, AttributeError):
                unreadable += 1
        if not routes:
            raise ProviderBadResponse(PROVIDER, "Unreadable routing response.")
        return RouteResponse(tuple(routes), unreadable)
