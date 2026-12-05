"""Evaluate one provider route: checkpoints, metrics, eligibility, notices."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from ..domain.checkpoints import checkpoint_distances, represented_stretches
from ..domain.forecast import EMPTY_SERIES, Reading, read_at
from ..domain.geo import METERS_PER_MILE, Point, simplify
from ..domain.geography import APPROVED_COUNTRIES, HOME_COUNTRY
from ..domain.metrics import RouteMetrics, route_metrics
from ..domain.risk import Assessment, RiskLevel, assess
from ..domain.route_line import (
    RouteLine,
    TimingUnavailableError,
    build_timed_route_line,
    build_untimed_route_line,
)
from ..providers.openmeteo import LocationForecast
from ..providers.tomtom import ProviderRoute

DISPLAY_TOLERANCE_M = 30.0
CORRIDOR_TOLERANCE_M = 100.0

_SECTION_NOTICES = {
    "FERRY": ("ferry", "Route includes a ferry."),
    "TOLL": ("toll", "Route includes a toll section."),
    "TOLL_ROAD": ("toll", "Route includes a toll section."),
    "TUNNEL": ("tunnel", "Route includes a tunnel."),
    "UNPAVED": ("unpaved", "Route includes an unpaved section."),
    "LOW_EMISSION_ZONE": ("low_emission_zone", "Route passes through a low-emission zone."),
}


def sample_key(point: Point) -> Point:
    """Identical locations (to about 11 m) share one weather request."""
    return (round(point[0], 4), round(point[1], 4))


def iso_utc(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


def iso_epoch(timestamp: float) -> str:
    return iso_utc(datetime.fromtimestamp(timestamp, UTC))


def lonlat(points: list[Point]) -> list[list[float]]:
    return [[round(lon, 5), round(lat, 5)] for lat, lon in points]


def miles(meters: float) -> float:
    return meters / METERS_PER_MILE


@dataclass(frozen=True)
class PlannedCheckpoint:
    distance_miles: float
    position: Point
    elapsed_s: float | None


@dataclass(frozen=True)
class PlannedRoute:
    id: str
    provider: ProviderRoute
    line: RouteLine
    timing_problem: str | None
    checkpoints: tuple[PlannedCheckpoint, ...]
    stretches: tuple[tuple[float, float], ...]


def plan_route(route_id: str, route: ProviderRoute, interval_miles: int) -> PlannedRoute:
    """Place checkpoints and ETAs. Weather comes later."""
    problem = None
    try:
        if route.anchors is None:
            raise TimingUnavailableError("route progress data is missing")
        line = build_timed_route_line(route.points, route.anchors)
        if line.length_m <= 0:
            raise TimingUnavailableError("route progress has no distance")
    except TimingUnavailableError as exc:
        problem = str(exc)
        line = build_untimed_route_line(route.points, route.length_m)

    distances = checkpoint_distances(miles(line.length_m), interval_miles)
    checkpoints = tuple(
        PlannedCheckpoint(
            distance_miles=d,
            position=line.position_at(d * METERS_PER_MILE),
            elapsed_s=line.time_at(d * METERS_PER_MILE),
        )
        for d in distances
    )
    return PlannedRoute(
        route_id, route, line, problem, checkpoints, tuple(represented_stretches(distances))
    )


@dataclass(frozen=True)
class WeatherContext:
    departure: datetime
    zone: ZoneInfo
    cargo_weight_lb: float
    forecasts: dict[Point, LocationForecast]
    horizon_end: int


def _unavailable_reason(
    assessment: Assessment, reading: Reading | None, forecast: LocationForecast, horizon: int
) -> str | None:
    if assessment.complete:
        return None
    if reading is None:
        return "timing_unavailable"
    if max(reading.wind_time, reading.precipitation_end) > horizon:
        return "beyond_forecast_horizon"
    return forecast.failure or "missing_values"


def _checkpoint_report(
    index: int,
    planned: PlannedCheckpoint,
    stretch: tuple[float, float],
    context: WeatherContext,
) -> tuple[dict, Assessment]:
    key = sample_key(planned.position)
    forecast = context.forecasts.get(key, LocationForecast(None, "retrieval_failed"))
    eta = reading = None
    if planned.elapsed_s is not None:
        eta = context.departure + timedelta(seconds=planned.elapsed_s)
        reading = read_at(forecast.series or EMPTY_SERIES, eta.timestamp())

    assessment = assess(
        reading.wind_mph if reading else None,
        reading.rain_in if reading else None,
        reading.snow_in if reading else None,
        context.cargo_weight_lb,
        rain_lower_bound=reading.rain_lower_bound_in if reading else None,
    )
    reason = _unavailable_reason(assessment, reading, forecast, context.horizon_end)

    hazards = {
        name: {"level": None if level is None else level.label}
        for name, level in assessment.hazards.items()
    }
    base = assessment.wind_base_level
    hazards["wind"]["base_level"] = None if base is None else base.label
    hazards["wind"]["cargo_rule_applied"] = assessment.cargo_rule_applied

    weather = None
    if reading:
        weather = {
            "wind_speed_mph": reading.wind_mph,
            "wind_gust_mph": reading.gust_mph,
            "rain_in_per_hr": reading.rain_in,
            "snow_in_per_hr": reading.snow_in,
            "wind_valid_time_utc": iso_epoch(reading.wind_time),
            "precipitation_period_start_utc": iso_epoch(reading.precipitation_end - 3600),
            "precipitation_period_end_utc": iso_epoch(reading.precipitation_end),
        }

    known = assessment.known_level
    report = {
        "index": index,
        "sample_id": None,  # filled in once samples are numbered
        "distance_miles": planned.distance_miles,
        "represented_from_mile": stretch[0],
        "represented_to_mile": stretch[1],
        "latitude": round(planned.position[0], 5),
        "longitude": round(planned.position[1], 5),
        "elapsed_seconds": None if planned.elapsed_s is None else round(planned.elapsed_s),
        "eta_utc": None if eta is None else iso_utc(eta),
        "eta_local": None
        if eta is None
        else eta.astimezone(context.zone).isoformat(timespec="seconds"),
        "weather": weather,
        "hazards": hazards,
        "risk": {
            "level": assessment.level,
            "known_level": None if known is None else known.label,
            "determined_by": list(assessment.determined_by),
            "summary": assessment.summary,
        },
        "data_complete": assessment.complete,
        "missing_variables": list(assessment.missing),
        "unavailable_reason": reason,
    }
    return report, assessment


def _section_miles(line: RouteLine, index: int) -> float:
    return miles(line.distances_m[max(0, min(index, len(line.distances_m) - 1))])


def _geography_and_restrictions(plan: PlannedRoute) -> tuple[list[str], list[dict], list[dict]]:
    """Return (countries, exclusion reasons, informational notices)."""
    countries: list[str] = []
    reasons: list[dict] = []
    notices: list[dict] = []
    sections = sorted(plan.provider.sections, key=lambda s: s.start_index)

    def span(section) -> dict:
        return {
            "from_mile": _section_miles(plan.line, section.start_index),
            "to_mile": _section_miles(plan.line, section.end_index),
        }

    for section in sections:
        if section.type == "COUNTRY" and section.country_code:
            if section.country_code not in countries:
                countries.append(section.country_code)
        elif section.type in _SECTION_NOTICES:
            code, message = _SECTION_NOTICES[section.type]
            notices.append({"code": code, "message": message, **span(section)})

    if not countries:
        reasons.append(
            {
                "code": "country_unverified",
                "message": "The provider did not report which countries the route crosses.",
            }
        )
    unapproved = [c for c in countries if c not in APPROVED_COUNTRIES]
    if unapproved:
        reasons.append(
            {
                "code": "unapproved_country",
                "message": f"Route transits a country outside the approved area: "
                f"{', '.join(unapproved)}.",
            }
        )
    if any(c != HOME_COUNTRY and c in APPROVED_COUNTRIES for c in countries):
        notices.append(
            {
                "code": "cross_border",
                "message": "Cross-border route: it passes through Canada. Check customs and "
                "entry requirements.",
            }
        )

    modes = [s for s in sections if s.type == "TRAVEL_MODE"]
    if not modes:
        reasons.append(
            {
                "code": "truck_mode_unverified",
                "message": "The provider did not confirm truck mode for this route.",
            }
        )
    for section in modes:
        if section.travel_mode != "truck":
            reasons.append(
                {
                    "code": "truck_restriction",
                    "message": "Critical truck restriction: part of this route is not "
                    "available in truck mode.",
                    **span(section),
                }
            )
    return countries, reasons, notices


def _weather_reasons(
    plan: PlannedRoute, assessments: list[Assessment], metrics: RouteMetrics
) -> list[dict]:
    reasons = []
    no_travel = sum(a.known_level == RiskLevel.NO_TRAVEL for a in assessments)
    if no_travel:
        reasons.append(
            {
                "code": "no_travel",
                "message": f"No Travel conditions at {no_travel} checkpoint(s).",
            }
        )
    if plan.timing_problem:
        reasons.append(
            {
                "code": "timing_unavailable",
                "message": f"Arrival times cannot be calculated: {plan.timing_problem}.",
            }
        )
    incomplete = sum(not a.complete for a in assessments)
    if incomplete:
        # Never let rounding show an incomplete route as fully covered.
        coverage = min(metrics.coverage_percent, 99.9)
        reasons.append(
            {
                "code": "incomplete_weather",
                "message": f"Required weather is missing at {incomplete} checkpoint(s); "
                f"{coverage:.1f}% of the route is covered.",
            }
        )
    return reasons


def evaluate_route(plan: PlannedRoute, context: WeatherContext) -> dict:
    reports, assessments = [], []
    for index, (checkpoint, stretch) in enumerate(
        zip(plan.checkpoints, plan.stretches, strict=True)
    ):
        report, assessment = _checkpoint_report(index, checkpoint, stretch, context)
        reports.append(report)
        assessments.append(assessment)

    metrics = route_metrics(plan.stretches, assessments)
    countries, access_reasons, notices = _geography_and_restrictions(plan)
    reasons = _weather_reasons(plan, assessments, metrics) + access_reasons

    duration = plan.provider.travel_time_s
    arrival = context.departure + timedelta(seconds=duration)
    return {
        "id": plan.id,
        "status": "excluded" if reasons else "eligible",
        "exclusion_reasons": reasons,
        "notices": notices,
        "countries": countries,
        "distance_miles": metrics.total_miles,
        "travel_time_seconds": duration,
        "traffic_delay_seconds": plan.provider.traffic_delay_s,
        "arrival_utc": iso_utc(arrival),
        "arrival_local": arrival.astimezone(context.zone).isoformat(timespec="seconds"),
        "metrics": {
            "miles_by_level": metrics.miles_by_level,
            "severe_miles": metrics.severe_miles,
            "high_miles": metrics.high_miles,
            "average_risk": metrics.average_risk,
            "coverage_percent": metrics.coverage_percent,
        },
        "geometry": {
            "type": "LineString",
            "coordinates": lonlat(simplify(list(plan.line.points), DISPLAY_TOLERANCE_M)),
        },
        "checkpoints": reports,
    }


def corridor_features(plan: PlannedRoute, sample_id: Callable[[Point], str]) -> list[dict]:
    """One line per checkpoint covering the stretch of road it represents."""
    features = []
    for index, (checkpoint, (start, end)) in enumerate(
        zip(plan.checkpoints, plan.stretches, strict=True)
    ):
        line = plan.line.slice(start * METERS_PER_MILE, end * METERS_PER_MILE)
        features.append(
            {
                "type": "Feature",
                "geometry": {
                    "type": "LineString",
                    "coordinates": lonlat(simplify(line, CORRIDOR_TOLERANCE_M)),
                },
                "properties": {
                    "route_id": plan.id,
                    "checkpoint_index": index,
                    "sample_id": sample_id(checkpoint.position),
                    "from_mile": start,
                    "to_mile": end,
                },
            }
        )
    return features
