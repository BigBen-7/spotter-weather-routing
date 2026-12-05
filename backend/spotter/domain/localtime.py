"""Resolve a wall-clock departure time in the origin's time zone."""

from __future__ import annotations

from datetime import UTC, datetime
from zoneinfo import ZoneInfo


class NonexistentLocalTimeError(ValueError):
    """The wall-clock time is skipped by a daylight-saving transition."""


class AmbiguousLocalTimeError(ValueError):
    """The wall-clock time occurs twice; the caller must choose."""

    def __init__(self, earlier: datetime, later: datetime):
        super().__init__("ambiguous local time")
        self.earlier = earlier
        self.later = later


def local_to_utc(naive: datetime, zone: str, fold: str | None = None) -> datetime:
    """``fold`` is None, "earlier" or "later"; it only matters when ambiguous."""
    tz = ZoneInfo(zone)
    valid: list[datetime] = []
    for candidate_fold in (0, 1):
        aware = naive.replace(tzinfo=tz, fold=candidate_fold)
        as_utc = aware.astimezone(UTC)
        if as_utc.astimezone(tz).replace(tzinfo=None) == naive and as_utc not in valid:
            valid.append(as_utc)
    if not valid:
        raise NonexistentLocalTimeError("nonexistent local time")
    if len(valid) == 1:
        return valid[0]
    earlier, later = sorted(valid)
    if fold == "earlier":
        return earlier
    if fold == "later":
        return later
    raise AmbiguousLocalTimeError(earlier.astimezone(tz), later.astimezone(tz))
