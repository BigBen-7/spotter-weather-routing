"""Hourly forecast series, unit normalisation and time alignment.

Time semantics (Open-Meteo): wind speed is instantaneous at the timestamp;
rain, showers and snowfall are sums over the hour *ending* at the timestamp,
and gusts are the maximum over that hour.

For a target time:
* wind uses the nearest hourly timestamp (half past goes to the later hour);
* rain, showers, snowfall and gusts use the first timestamp at or after it,
  which is the accumulation interval containing the target time.
A one-hour accumulation in inches is directly a rate in inches per hour.
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from decimal import Decimal

from .risk import is_valid_measurement

HOUR = 3600

_WIND_TO_MPH = {
    "mp/h": 1.0,
    "mph": 1.0,
    "km/h": 0.621371192237334,
    "m/s": 2.2369362920544,
    "kn": 1.150779448023543,
}
_DEPTH_TO_INCHES = {"inch": 1.0, "mm": 1 / 25.4, "cm": 1 / 2.54}

VARIABLES = {
    "wind_speed_10m": _WIND_TO_MPH,
    "wind_gusts_10m": _WIND_TO_MPH,
    "rain": _DEPTH_TO_INCHES,
    "showers": _DEPTH_TO_INCHES,
    "snowfall": _DEPTH_TO_INCHES,
}


class UnknownUnitError(ValueError):
    pass


def normalise(variable: str, value: object, unit: str) -> float | None:
    """Convert to mph or inches. Unusable values become None, never zero."""
    factors = VARIABLES[variable]
    if unit not in factors:
        raise UnknownUnitError(f"unexpected unit {unit!r} for {variable}")
    if not is_valid_measurement(value):
        return None
    return value * factors[unit]


@dataclass(frozen=True)
class ForecastSeries:
    """Normalised values keyed by UTC epoch hour."""

    values: dict[str, dict[int, float | None]] = field(default_factory=dict)

    def get(self, variable: str, timestamp: int) -> float | None:
        return self.values.get(variable, {}).get(timestamp)


@dataclass(frozen=True)
class Reading:
    wind_mph: float | None
    gust_mph: float | None
    rain_in: float | None
    rain_lower_bound_in: float | None
    snow_in: float | None
    wind_time: int
    precipitation_end: int


EMPTY_SERIES = ForecastSeries()


def wind_timestamp(target: float) -> int:
    return math.floor((target + HOUR / 2) / HOUR) * HOUR


def accumulation_timestamp(target: float) -> int:
    return math.ceil(target / HOUR) * HOUR


def read_at(series: ForecastSeries, target: float) -> Reading:
    wind_time = wind_timestamp(target)
    end = accumulation_timestamp(target)
    rain = series.get("rain", end)
    showers = series.get("showers", end)
    parts = [Decimal(str(v)) for v in (rain, showers) if v is not None]
    # Decimal addition: binary float error must not move a value across a band.
    partial = float(sum(parts)) if parts else None
    complete = len(parts) == 2
    return Reading(
        wind_mph=series.get("wind_speed_10m", wind_time),
        gust_mph=series.get("wind_gusts_10m", end),
        rain_in=partial if complete else None,
        rain_lower_bound_in=None if complete else partial,
        snow_in=series.get("snowfall", end),
        wind_time=wind_time,
        precipitation_end=end,
    )
