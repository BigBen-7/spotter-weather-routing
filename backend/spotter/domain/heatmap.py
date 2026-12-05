"""0-48 hour heatmap values for sampled corridor locations.

These use the slider time (departure + h), never checkpoint ETAs, and play no
part in route eligibility or ranking.
"""

from __future__ import annotations

from .forecast import HOUR, ForecastSeries, read_at
from .risk import assess

HEATMAP_HOURS = range(49)


def sample_timeline(
    series: ForecastSeries, departure_ts: float, cargo_weight_lb: float
) -> dict[str, list]:
    timeline: dict[str, list] = {
        "risk": [],
        "known_level": [],
        "wind_speed_mph": [],
        "wind_gust_mph": [],
        "rain_in_per_hr": [],
        "snow_in_per_hr": [],
    }
    for hour in HEATMAP_HOURS:
        reading = read_at(series, departure_ts + hour * HOUR)
        assessment = assess(
            reading.wind_mph,
            reading.rain_in,
            reading.snow_in,
            cargo_weight_lb,
            rain_lower_bound=reading.rain_lower_bound_in,
        )
        known = assessment.known_level
        timeline["risk"].append(assessment.level)
        timeline["known_level"].append(None if known is None else known.label)
        timeline["wind_speed_mph"].append(reading.wind_mph)
        timeline["wind_gust_mph"].append(reading.gust_mph)
        timeline["rain_in_per_hr"].append(reading.rain_in)
        timeline["snow_in_per_hr"].append(reading.snow_in)
    return timeline
