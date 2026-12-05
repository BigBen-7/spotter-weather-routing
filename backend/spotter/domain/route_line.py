"""Distance-to-position and distance-to-time lookup along a route.

The routing provider reports cumulative distance and travel time at selected
geometry points ("progress" anchors). Between two anchors, distance and time
are interpolated in proportion to the straight-line length of the geometry
points, which is the method TomTom documents. Journey time is never spread
evenly over the whole route.
"""

from __future__ import annotations

import itertools
import math
from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass

from .geo import Point, haversine_m


class TimingUnavailableError(ValueError):
    """Provider progress data is missing or inconsistent."""


@dataclass(frozen=True)
class ProgressAnchor:
    point_index: int
    distance_m: float
    time_s: float


@dataclass(frozen=True)
class RouteLine:
    points: tuple[Point, ...]
    distances_m: tuple[float, ...]
    times_s: tuple[float, ...] | None

    @property
    def length_m(self) -> float:
        return self.distances_m[-1]

    def _locate(self, distance_m: float) -> tuple[int, float]:
        """Return (end index of the containing segment, fraction along it)."""
        distance_m = max(0.0, min(distance_m, self.length_m))
        end = max(1, bisect_left(self.distances_m, distance_m))
        start_d, end_d = self.distances_m[end - 1], self.distances_m[end]
        fraction = (distance_m - start_d) / (end_d - start_d) if end_d > start_d else 0.0
        return end, fraction

    def position_at(self, distance_m: float) -> Point:
        end, f = self._locate(distance_m)
        (lat1, lon1), (lat2, lon2) = self.points[end - 1], self.points[end]
        return (lat1 + (lat2 - lat1) * f, lon1 + (lon2 - lon1) * f)

    def time_at(self, distance_m: float) -> float | None:
        if self.times_s is None:
            return None
        end, f = self._locate(distance_m)
        return self.times_s[end - 1] + (self.times_s[end] - self.times_s[end - 1]) * f

    def slice(self, from_m: float, to_m: float) -> list[Point]:
        """Geometry between two route distances, including both ends."""
        first = bisect_left(self.distances_m, from_m)
        last = bisect_left(self.distances_m, to_m)
        inner = [self.points[i] for i in range(first, last) if from_m < self.distances_m[i] < to_m]
        return [self.position_at(from_m), *inner, self.position_at(to_m)]


def _geometry_distances(points: Sequence[Point]) -> list[float]:
    total = [0.0]
    for a, b in itertools.pairwise(points):
        total.append(total[-1] + haversine_m(a, b))
    return total


def _validate_anchors(anchors: Sequence[ProgressAnchor], point_count: int) -> None:
    if len(anchors) < 2:
        raise TimingUnavailableError("route progress data is missing")
    if anchors[0].point_index != 0 or anchors[-1].point_index != point_count - 1:
        raise TimingUnavailableError("route progress does not cover the whole route")
    if anchors[0].distance_m != 0 or anchors[0].time_s != 0:
        raise TimingUnavailableError("route progress does not start at zero")
    for a in anchors:
        if not (math.isfinite(a.distance_m) and math.isfinite(a.time_s)):
            raise TimingUnavailableError("route progress contains non-finite values")
    for a, b in itertools.pairwise(anchors):
        if b.point_index <= a.point_index:
            raise TimingUnavailableError("route progress point indexes are not increasing")
        if b.distance_m < a.distance_m or b.time_s < a.time_s:
            raise TimingUnavailableError("route progress goes backwards")


def build_timed_route_line(points: Sequence[Point], anchors: Sequence[ProgressAnchor]) -> RouteLine:
    if len(points) < 2:
        raise TimingUnavailableError("route geometry has fewer than two points")
    _validate_anchors(anchors, len(points))
    geometry = _geometry_distances(points)
    distances = [0.0] * len(points)
    times = [0.0] * len(points)
    for a, b in itertools.pairwise(anchors):
        span = geometry[b.point_index] - geometry[a.point_index]
        count = b.point_index - a.point_index
        for i in range(a.point_index, b.point_index + 1):
            if span > 0:
                f = (geometry[i] - geometry[a.point_index]) / span
            else:
                f = (i - a.point_index) / count
            distances[i] = a.distance_m + (b.distance_m - a.distance_m) * f
            times[i] = a.time_s + (b.time_s - a.time_s) * f
    return RouteLine(tuple(points), tuple(distances), tuple(times))


def build_untimed_route_line(points: Sequence[Point], length_m: float) -> RouteLine:
    """Positions only, used when timing data is unusable."""
    if len(points) < 2:
        raise ValueError("route geometry has fewer than two points")
    geometry = _geometry_distances(points)
    scale = length_m / geometry[-1] if geometry[-1] > 0 else 0.0
    return RouteLine(tuple(points), tuple(d * scale for d in geometry), None)
