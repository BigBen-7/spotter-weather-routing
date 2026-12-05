"""Small geographic helpers. Points are (latitude, longitude) tuples."""

from __future__ import annotations

import math

METERS_PER_MILE = 1609.344
EARTH_RADIUS_M = 6_371_008.8

Point = tuple[float, float]


def haversine_m(a: Point, b: Point) -> float:
    lat1, lon1 = math.radians(a[0]), math.radians(a[1])
    lat2, lon2 = math.radians(b[0]), math.radians(b[1])
    h = (
        math.sin((lat2 - lat1) / 2) ** 2
        + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    )
    return 2 * EARTH_RADIUS_M * math.asin(min(1.0, math.sqrt(h)))


def simplify(points: list[Point], tolerance_m: float) -> list[Point]:
    """Douglas-Peucker line simplification, for display geometry only."""
    if len(points) <= 2 or tolerance_m <= 0:
        return list(points)

    # Local equirectangular projection to metres.
    cos_lat = math.cos(math.radians(sum(p[0] for p in points) / len(points)))
    scale = math.radians(1) * EARTH_RADIUS_M
    xy = [(lon * scale * cos_lat, lat * scale) for lat, lon in points]

    keep = bytearray(len(points))
    keep[0] = keep[-1] = 1
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        ax, ay = xy[first]
        dx, dy = xy[last][0] - ax, xy[last][1] - ay
        length_sq = dx * dx + dy * dy
        worst, worst_index = 0.0, -1
        for i in range(first + 1, last):
            px, py = xy[i][0] - ax, xy[i][1] - ay
            t = max(0.0, min(1.0, (px * dx + py * dy) / length_sq)) if length_sq else 0.0
            distance = math.hypot(px - t * dx, py - t * dy)
            if distance > worst:
                worst, worst_index = distance, i
        if worst > tolerance_m:
            keep[worst_index] = 1
            stack.append((first, worst_index))
            stack.append((worst_index, last))
    return [p for p, kept in zip(points, keep, strict=True) if kept]
