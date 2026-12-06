"""Orchestrate one journey comparison from validated input to response data."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from ..domain.forecast import EMPTY_SERIES, HOUR
from ..domain.geo import Point, haversine_m
from ..domain.geography import in_contiguous_us
from ..domain.heatmap import HEATMAP_HOURS, sample_timeline
from ..domain.localtime import AmbiguousLocalTimeError, NonexistentLocalTimeError, local_to_utc
from ..domain.ranking import Candidate, Ranking, rank
from ..providers.errors import LocationNotFound
from ..providers.openmeteo import LocationForecast, OpenMeteoClient, horizon_end
from ..providers.tomtom import GeocodeResult, TomTomClient
from .errors import AnalysisError
from .route_report import (
    PlannedRoute,
    WeatherContext,
    corridor_features,
    evaluate_route,
    iso_epoch,
    iso_utc,
    plan_route,
    sample_key,
)

REQUESTED_ROUTES = 3
PAST_TOLERANCE = timedelta(minutes=15)
MAX_ADVANCE = timedelta(days=365)
SAME_PLACE_M = 100.0

DISCLOSURES = (
    "Estimated journey times assume continuous driving and do not account for "
    "driver-specific Hours of Service restrictions or rest breaks. Actual arrival times, "
    "weather exposure and route recommendations may differ.",
    "Truck routing mode does not establish complete vehicle-specific legality. Vehicle "
    "dimensions, gross and axle weights and hazardous materials are not collected.",
    "Checkpoint arrival times are estimates interpolated from the routing provider's timing data.",
    "Forecasts are shown hourly. Longer-range forecasts may come from coarser models and "
    "are less reliable.",
    "Route and checkpoint risk uses weather at each estimated arrival time. The heatmap "
    "shows weather at the selected time after departure.",
    "This is a planning comparison, not a guarantee of road safety.",
)
ATTRIBUTION = (
    {"name": "Weather data by Open-Meteo.com (CC BY 4.0)", "url": "https://open-meteo.com/"},
    {"name": "Routing and geocoding by TomTom", "url": "https://www.tomtom.com/"},
)

_CRITERION_TEXT = {
    "severe_miles": "it has the fewest Severe miles",
    "high_miles": "it ties on Severe miles and has the fewest High miles",
    "average_risk": "it ties on Severe and High miles and has the lowest average risk",
    "travel_time_seconds": "it ties on all risk measures and has the shortest travel time",
}


@dataclass(frozen=True)
class AnalysisInput:
    origin: str
    destination: str
    departure_local: datetime
    cargo_weight_lb: float
    interval_miles: int
    departure_fold: str | None = None


def _geocode_endpoint(tomtom: TomTomClient, field: str, query: str) -> GeocodeResult:
    try:
        result = tomtom.geocode(query)
    except LocationNotFound as exc:
        raise AnalysisError(exc.code, exc.message, {"field": field}) from exc
    if not in_contiguous_us(result.country_code, result.state_code):
        raise AnalysisError(
            "location_out_of_scope",
            f"The {field} must be in the contiguous United States (the lower 48 states or "
            f"DC). {query!r} resolved to {result.address!r}.",
            {"field": field},
        )
    return result


def _resolve_departure(data: AnalysisInput, zone: str, now: datetime) -> datetime:
    try:
        departure = local_to_utc(data.departure_local, zone, data.departure_fold)
    except NonexistentLocalTimeError as exc:
        raise AnalysisError(
            "departure_time_nonexistent",
            f"That time does not exist in {zone} because of a daylight-saving change.",
            {"field": "departure_time"},
        ) from exc
    except AmbiguousLocalTimeError as exc:
        raise AnalysisError(
            "departure_time_ambiguous",
            f"That time happens twice in {zone}. Set departure_time_fold to 'earlier' or 'later'.",
            {
                "field": "departure_time",
                "options": {
                    "earlier": exc.earlier.isoformat(),
                    "later": exc.later.isoformat(),
                },
            },
        ) from exc
    except OverflowError as exc:
        raise AnalysisError(
            "departure_time_out_of_range",
            "The departure time is out of range.",
            {"field": "departure_time"},
        ) from exc

    if departure < now - PAST_TOLERANCE:
        raise AnalysisError(
            "departure_time_in_past",
            "The departure time is in the past.",
            {"field": "departure_time"},
        )
    if departure > now + MAX_ADVANCE:
        raise AnalysisError(
            "departure_time_out_of_range",
            "The departure time must be within one year.",
            {"field": "departure_time"},
        )
    return departure


def _fetch_forecasts(
    openmeteo: OpenMeteoClient,
    locations: list[Point],
    departure: datetime,
    plans: list[PlannedRoute],
    horizon: int,
) -> dict[Point, LocationForecast]:
    """Every location over one shared hourly window, clipped to the horizon."""
    departure_ts = departure.timestamp()
    last_needed = departure_ts + HEATMAP_HOURS[-1] * HOUR
    for plan in plans:
        elapsed = plan.checkpoints[-1].elapsed_s
        if elapsed is not None:
            last_needed = max(last_needed, departure_ts + elapsed)
    start = int(departure_ts // HOUR) * HOUR
    end = min(math.ceil(last_needed / HOUR) * HOUR, horizon)
    if start > end:
        empty = LocationForecast(EMPTY_SERIES)
        return dict.fromkeys(locations, empty)
    return dict(zip(locations, openmeteo.forecasts(locations, start, end), strict=True))


def _build_heatmap(
    plans: list[PlannedRoute],
    sample_ids: dict[Point, str],
    context: WeatherContext,
) -> dict:
    departure_ts = context.departure.timestamp()
    samples = []
    for point, sample_id in sample_ids.items():
        forecast = context.forecasts[point]
        samples.append(
            {
                "id": sample_id,
                "latitude": point[0],
                "longitude": point[1],
                **sample_timeline(
                    forecast.series or EMPTY_SERIES, departure_ts, context.cargo_weight_lb
                ),
            }
        )
    features = [
        feature
        for plan in plans
        for feature in corridor_features(plan, lambda p: sample_ids[sample_key(p)])
    ]
    return {
        "hours": [
            {
                "hour": hour,
                "time_utc": iso_epoch(departure_ts + hour * HOUR),
                "time_local": datetime.fromtimestamp(
                    departure_ts + hour * HOUR, context.zone
                ).isoformat(timespec="seconds"),
            }
            for hour in HEATMAP_HOURS
        ],
        "samples": samples,
        "corridor": {"type": "FeatureCollection", "features": features},
    }


def _recommendation(routes: list[dict], ranking: Ranking) -> dict:
    excluded = [r["id"] for r in routes if r["status"] == "excluded"]
    base = {
        "route_id": ranking.recommended_id,
        "ranked_route_ids": list(ranking.ordered_ids),
        "excluded_route_ids": excluded,
        "deciding_criterion": ranking.deciding_criterion,
        "tied_route_ids": list(ranking.fully_tied_ids),
    }
    if ranking.recommended_id is None:
        return {
            **base,
            "label": "No recommendation available",
            "explanation": "No returned route is eligible. See each route's exclusion reasons.",
        }
    count = len(ranking.ordered_ids)
    if count == 1:
        label = "Only fully evaluated route"
        explanation = "It is the only returned route that passed every eligibility check."
    else:
        label = f"Best of {count} fully evaluated routes"
        if ranking.fully_tied_ids:
            explanation = (
                "The leading routes tie on every criterion; the first one the routing "
                "provider returned is shown."
            )
        else:
            explanation = (
                f"Chosen over the next best route because "
                f"{_CRITERION_TEXT[ranking.deciding_criterion]}."
            )
    return {**base, "label": label, "explanation": explanation}


def _warnings(routes: list[dict], unreadable: int) -> list[dict]:
    warnings = []
    if len(routes) < REQUESTED_ROUTES:
        warnings.append(
            {
                "code": "fewer_routes",
                "message": f"Only {len(routes)} of {REQUESTED_ROUTES} route options were "
                "available from the routing provider.",
            }
        )
    if unreadable:
        warnings.append(
            {
                "code": "unreadable_routes",
                "message": f"{unreadable} provider route(s) could not be read and were omitted.",
            }
        )
    reasons = {c["unavailable_reason"] for r in routes for c in r["checkpoints"]}
    for reason, message in (
        ("retrieval_failed", "Some weather requests failed. Affected checkpoints are Unknown."),
        (
            "rate_limited",
            "The weather provider limit was reached. Affected checkpoints are "
            "Unknown; try again later.",
        ),
        ("missing_values", "The weather provider returned no value for some checkpoints."),
        ("beyond_forecast_horizon", "Part of the journey is beyond the available forecast."),
    ):
        if reason in reasons:
            warnings.append({"code": reason, "message": message})
    return warnings


def analyse(
    data: AnalysisInput,
    tomtom: TomTomClient,
    openmeteo: OpenMeteoClient,
    *,
    clock: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> dict:
    now = clock()
    origin = _geocode_endpoint(tomtom, "origin", data.origin)
    destination = _geocode_endpoint(tomtom, "destination", data.destination)
    origin_point = (origin.latitude, origin.longitude)
    destination_point = (destination.latitude, destination.longitude)
    if haversine_m(origin_point, destination_point) < SAME_PLACE_M:
        raise AnalysisError(
            "same_location",
            "Origin and destination resolve to the same place.",
            {"field": "destination"},
        )

    zone_name = openmeteo.timezone_for(origin.latitude, origin.longitude)
    zone = ZoneInfo(zone_name)
    departure = _resolve_departure(data, zone_name, now)

    depart_at = departure if departure > now + timedelta(minutes=1) else None
    response = tomtom.truck_routes(origin_point, destination_point, depart_at)
    plans = [
        plan_route(f"route-{number}", route, data.interval_miles)
        for number, route in enumerate(response.routes, start=1)
    ]

    sample_ids: dict[Point, str] = {}
    for plan in plans:
        for checkpoint in plan.checkpoints:
            sample_ids.setdefault(sample_key(checkpoint.position), f"s{len(sample_ids)}")

    horizon = horizon_end(now)
    retrieved_at = clock()
    forecasts = _fetch_forecasts(openmeteo, list(sample_ids), departure, plans, horizon)
    # Forecasts reused from the cache keep their original retrieval time. Report the oldest, so
    # the response never says weather is fresher than it is.
    retrieval_times = [f.retrieved_at for f in forecasts.values() if f.retrieved_at]
    if retrieval_times:
        retrieved_at = min(retrieval_times)
    context = WeatherContext(departure, zone, data.cargo_weight_lb, forecasts, horizon)

    routes = []
    for plan in plans:
        report = evaluate_route(plan, context)
        for checkpoint, planned in zip(report["checkpoints"], plan.checkpoints, strict=True):
            checkpoint["sample_id"] = sample_ids[sample_key(planned.position)]
        routes.append(report)

    ranking = rank(
        [
            Candidate(
                route_id=r["id"],
                severe_miles=r["metrics"]["severe_miles"],
                high_miles=r["metrics"]["high_miles"],
                average_risk=r["metrics"]["average_risk"],
                travel_time_seconds=r["travel_time_seconds"],
                eligible=r["status"] == "eligible",
            )
            for r in routes
        ]
    )

    def endpoint(query: str, result: GeocodeResult) -> dict:
        return {
            "query": query,
            "address": result.address,
            "latitude": result.latitude,
            "longitude": result.longitude,
        }

    return {
        "request": {
            "cargo_weight_lb": data.cargo_weight_lb,
            "checkpoint_interval_miles": data.interval_miles,
        },
        "origin": endpoint(data.origin, origin),
        "destination": endpoint(data.destination, destination),
        "departure": {
            "time_zone": zone_name,
            "local": departure.astimezone(zone).isoformat(timespec="seconds"),
            "utc": iso_utc(departure),
        },
        "forecast": {
            "provider": "Open-Meteo",
            "retrieved_at_utc": iso_utc(retrieved_at),
            "horizon_end_utc": iso_epoch(horizon),
        },
        "route_count": {"requested": REQUESTED_ROUTES, "returned": len(routes)},
        "routes": routes,
        "recommendation": _recommendation(routes, ranking),
        "heatmap": _build_heatmap(plans, sample_ids, context),
        "warnings": _warnings(routes, response.unreadable_count),
        "disclosures": list(DISCLOSURES),
        "attribution": [dict(item) for item in ATTRIBUTION],
    }
