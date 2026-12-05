"""Checkpoint placement and nearest-checkpoint mileage attribution."""

from __future__ import annotations

import itertools

ALLOWED_INTERVALS_MILES = (10, 25, 50)
DEFAULT_INTERVAL_MILES = 25

# A final remainder shorter than this (about 16 m) merges into the destination.
_MERGE_TOLERANCE_MILES = 0.01


def checkpoint_distances(total_miles: float, interval_miles: int) -> list[float]:
    """Origin, every interval along the route, then the destination."""
    if interval_miles not in ALLOWED_INTERVALS_MILES:
        raise ValueError(f"unsupported checkpoint interval: {interval_miles}")
    if total_miles <= 0:
        raise ValueError("route distance must be positive")
    distances = [0.0]
    step = 1
    while step * interval_miles < total_miles - _MERGE_TOLERANCE_MILES:
        distances.append(float(step * interval_miles))
        step += 1
    distances.append(total_miles)
    return distances


def represented_stretches(distances: list[float]) -> list[tuple[float, float]]:
    """The (from, to) stretch nearest to each checkpoint.

    Boundaries lie halfway between neighbours; the ends are clipped to the
    route, so the stretches tile the route without gaps or overlap.
    """
    if not distances:
        return []
    midpoints = [(a + b) / 2 for a, b in itertools.pairwise(distances)]
    edges = [distances[0], *midpoints, distances[-1]]
    return list(itertools.pairwise(edges))
