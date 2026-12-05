"""Strict, ordered ranking of eligible routes.

Severe miles, then High miles, then average risk, then travel time. This is a
lexicographic comparison, never a weighted score.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass

# Values equal at this precision are treated as tied, so floating-point noise
# cannot decide a recommendation.
MILES_DECIMALS = 2
AVERAGE_DECIMALS = 6

CRITERIA = ("severe_miles", "high_miles", "average_risk", "travel_time_seconds")


@dataclass(frozen=True)
class Candidate:
    route_id: str
    severe_miles: float
    high_miles: float
    average_risk: float | None
    travel_time_seconds: int
    eligible: bool

    def sort_key(self) -> tuple[float, float, float, int]:
        if self.average_risk is None:
            raise ValueError("an eligible route must have an average risk")
        return (
            round(self.severe_miles, MILES_DECIMALS),
            round(self.high_miles, MILES_DECIMALS),
            round(self.average_risk, AVERAGE_DECIMALS),
            self.travel_time_seconds,
        )


@dataclass(frozen=True)
class Ranking:
    ordered_ids: tuple[str, ...]
    deciding_criterion: str | None
    fully_tied_ids: tuple[str, ...]

    @property
    def recommended_id(self) -> str | None:
        return self.ordered_ids[0] if self.ordered_ids else None


def rank(candidates: Sequence[Candidate]) -> Ranking:
    # sorted() is stable: a complete tie keeps the provider's route order.
    ordered = sorted((c for c in candidates if c.eligible), key=Candidate.sort_key)
    deciding = None
    tied: tuple[str, ...] = ()
    if len(ordered) > 1:
        best, runner_up = ordered[0].sort_key(), ordered[1].sort_key()
        deciding = next(
            (name for name, a, b in zip(CRITERIA, best, runner_up, strict=False) if a != b), None
        )
        if deciding is None:
            tied = tuple(c.route_id for c in ordered if c.sort_key() == best)
    return Ranking(tuple(c.route_id for c in ordered), deciding, tied)
