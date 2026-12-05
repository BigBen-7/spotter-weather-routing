"""Route risk miles, coverage and distance-weighted average risk."""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

from .risk import UNKNOWN, Assessment, RiskLevel

BUCKETS = (*(level.label for level in RiskLevel), UNKNOWN)


@dataclass(frozen=True)
class RouteMetrics:
    miles_by_level: dict[str, float]
    total_miles: float
    coverage_percent: float
    average_risk: float | None

    @property
    def severe_miles(self) -> float:
        return self.miles_by_level[RiskLevel.SEVERE.label]

    @property
    def high_miles(self) -> float:
        return self.miles_by_level[RiskLevel.HIGH.label]


def route_metrics(
    stretches: Sequence[tuple[float, float]], assessments: Sequence[Assessment]
) -> RouteMetrics:
    """Put each represented mile in exactly one bucket.

    A No Travel checkpoint with missing data counts as No Travel miles, not
    Unknown miles, so the buckets always sum to the route distance. It still
    counts against coverage. The average is only defined for fully known
    routes without No Travel.
    """
    miles = dict.fromkeys(BUCKETS, 0.0)
    total = covered = weighted = 0.0
    for (start, end), assessment in zip(stretches, assessments, strict=True):
        length = end - start
        total += length
        miles[assessment.level] += length
        if assessment.complete:
            covered += length
            weighted += length * assessment.known_level

    fully_known = all(a.complete for a in assessments)
    no_travel = any(a.known_level == RiskLevel.NO_TRAVEL for a in assessments)
    average = weighted / total if total > 0 and fully_known and not no_travel else None
    coverage = 100.0 if fully_known else (100.0 * covered / total if total > 0 else 0.0)
    return RouteMetrics(miles, total, coverage, average)
