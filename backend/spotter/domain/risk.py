"""Weather-risk classification: assessment thresholds and cargo-load wind rules.

Values are compared unrounded. A shared band boundary belongs to the higher
band, except the upper Severe boundary for rain and snow, which is inclusive.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from enum import IntEnum

MODERATE_CARGO_LIMIT_LB = 30_000
HIGH_CARGO_LIMIT_LB = 40_000


class RiskLevel(IntEnum):
    """Ordered so that max() picks the most dangerous level."""

    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4

    @property
    def label(self) -> str:
        return self.name.lower()


UNKNOWN = "unknown"
HAZARDS = ("wind", "rain", "snow")


def is_valid_measurement(value: object) -> bool:
    """A usable measurement is a finite, non-negative real number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    return math.isfinite(value) and value >= 0


def base_wind_level(mph: float) -> RiskLevel:
    if mph >= 55:
        return RiskLevel.NO_TRAVEL
    if mph >= 45:
        return RiskLevel.SEVERE
    if mph >= 35:
        return RiskLevel.HIGH
    if mph >= 25:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def wind_level(mph: float, cargo_weight_lb: float) -> RiskLevel:
    """Base wind category with the cargo-load rules applied."""
    if 45 <= mph < 55 and cargo_weight_lb > MODERATE_CARGO_LIMIT_LB:
        return RiskLevel.NO_TRAVEL
    if 35 <= mph < 45 and cargo_weight_lb > HIGH_CARGO_LIMIT_LB:
        return RiskLevel.SEVERE
    return base_wind_level(mph)


def rain_level(inches_per_hour: float) -> RiskLevel:
    if inches_per_hour > 1.00:
        return RiskLevel.NO_TRAVEL
    if inches_per_hour >= 0.50:
        return RiskLevel.SEVERE
    if inches_per_hour >= 0.25:
        return RiskLevel.HIGH
    if inches_per_hour >= 0.10:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


def snow_level(inches_per_hour: float) -> RiskLevel:
    if inches_per_hour > 3.0:
        return RiskLevel.NO_TRAVEL
    if inches_per_hour >= 2.0:
        return RiskLevel.SEVERE
    if inches_per_hour >= 1.0:
        return RiskLevel.HIGH
    if inches_per_hour >= 0.5:
        return RiskLevel.MODERATE
    return RiskLevel.LOW


@dataclass(frozen=True)
class Assessment:
    """Classification of one set of weather values."""

    hazards: dict[str, RiskLevel | None]
    known_level: RiskLevel | None
    missing: tuple[str, ...]
    determined_by: tuple[str, ...]
    wind_base_level: RiskLevel | None

    @property
    def complete(self) -> bool:
        return not self.missing

    @property
    def level(self) -> str:
        """Overall status. A known No Travel always wins over missing data."""
        if self.known_level == RiskLevel.NO_TRAVEL:
            return RiskLevel.NO_TRAVEL.label
        if self.missing or self.known_level is None:
            return UNKNOWN
        return self.known_level.label

    @property
    def cargo_rule_applied(self) -> bool:
        return self.wind_base_level is not None and self.hazards["wind"] != self.wind_base_level

    @property
    def summary(self) -> str:
        names = {level: level.label.replace("_", " ").title() for level in RiskLevel}
        if self.level != UNKNOWN:
            text = names[self.known_level]
            return text if self.complete else f"{text} (some data missing)"
        if self.known_level is None:
            return "Unknown / incomplete"
        return f"Unknown / incomplete, at least {names[self.known_level]}"


def assess(
    wind_mph: float | None,
    rain_in_per_hr: float | None,
    snow_in_per_hr: float | None,
    cargo_weight_lb: float,
    *,
    rain_lower_bound: float | None = None,
) -> Assessment:
    """Classify each hazard independently and take the highest.

    ``rain_lower_bound`` carries a partial liquid-rain amount (one of rain or
    showers is missing). It can only raise the known level; rain still counts
    as missing.
    """
    wind_ok = is_valid_measurement(wind_mph)
    hazards: dict[str, RiskLevel | None] = {
        "wind": wind_level(wind_mph, cargo_weight_lb) if wind_ok else None,
        "rain": rain_level(rain_in_per_hr) if is_valid_measurement(rain_in_per_hr) else None,
        "snow": snow_level(snow_in_per_hr) if is_valid_measurement(snow_in_per_hr) else None,
    }
    missing = tuple(name for name in HAZARDS if hazards[name] is None)

    known = {name: level for name, level in hazards.items() if level is not None}
    if hazards["rain"] is None and is_valid_measurement(rain_lower_bound):
        known["rain"] = rain_level(rain_lower_bound)

    known_level = max(known.values(), default=None)
    determined_by = tuple(name for name in HAZARDS if known.get(name) == known_level and known)
    return Assessment(
        hazards=hazards,
        known_level=known_level,
        missing=missing,
        determined_by=determined_by,
        wind_base_level=base_wind_level(wind_mph) if wind_ok else None,
    )
