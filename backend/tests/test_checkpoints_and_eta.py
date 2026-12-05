import itertools
import math

import pytest

from spotter.domain.checkpoints import checkpoint_distances, represented_stretches
from spotter.domain.geo import METERS_PER_MILE, haversine_m, simplify
from spotter.domain.route_line import (
    ProgressAnchor,
    TimingUnavailableError,
    build_timed_route_line,
    build_untimed_route_line,
)
from spotter.providers.tomtom import ProviderRoute
from spotter.services.route_report import plan_route
from tests.fakes import LON, lat_at_mile


@pytest.mark.parametrize(
    ("interval", "expected"),
    [
        (10, [0, 10, 20, 30, 40, 50, 60]),
        (25, [0, 25, 50, 60]),
        (50, [0, 50, 60]),
    ],
)
def test_all_intervals_include_both_ends(interval, expected):
    assert checkpoint_distances(60, interval) == expected


def test_short_route_has_origin_and_destination():
    assert checkpoint_distances(3.5, 25) == [0, 3.5]


def test_exact_multiple_does_not_duplicate_destination():
    assert checkpoint_distances(100, 25) == [0, 25, 50, 75, 100]


def test_rounding_sliver_merges_into_destination():
    assert checkpoint_distances(100.001, 25) == [0, 25, 50, 75, 100.001]


@pytest.mark.parametrize("interval", [0, 5, 20, 100])
def test_unsupported_interval(interval):
    with pytest.raises(ValueError):
        checkpoint_distances(100, interval)


def test_zero_length_route_rejected():
    with pytest.raises(ValueError):
        checkpoint_distances(0, 25)


def test_nearest_checkpoint_stretches():
    stretches = represented_stretches([0, 25, 50, 75, 100])
    assert [end - start for start, end in stretches] == [12.5, 25, 25, 25, 12.5]


@pytest.mark.parametrize("distances", [[0, 25, 50, 60], [0, 3.5], [0, 10, 20, 20.5]])
def test_stretches_tile_the_route_without_overlap(distances):
    stretches = represented_stretches(distances)
    assert stretches[0][0] == 0
    assert stretches[-1][1] == distances[-1]
    assert all(a[1] == b[0] for a, b in itertools.pairwise(stretches))
    assert sum(end - start for start, end in stretches) == pytest.approx(distances[-1])


def test_no_checkpoints_no_stretches():
    assert represented_stretches([]) == []


def _points(*miles):
    return [(lat_at_mile(m), LON) for m in miles]


# Three provider spans of 50 miles: fast, very slow, fast.
SPANS = [
    ProgressAnchor(0, 0, 0),
    ProgressAnchor(1, 50 * METERS_PER_MILE, 3000),
    ProgressAnchor(2, 100 * METERS_PER_MILE, 10_200),
    ProgressAnchor(3, 150 * METERS_PER_MILE, 13_200),
]


@pytest.mark.parametrize(
    ("mile", "seconds"),
    [(0, 0), (25, 1500), (50, 3000), (75, 6600), (100, 10_200), (125, 11_700), (150, 13_200)],
)
def test_eta_follows_provider_timing_across_sections(mile, seconds):
    line = build_timed_route_line(_points(0, 50, 100, 150), SPANS)
    assert line.time_at(mile * METERS_PER_MILE) == pytest.approx(seconds, abs=0.5)
    # Uniform spreading would give a different answer inside the slow span.


def test_eta_is_not_total_duration_spread_over_distance():
    line = build_timed_route_line(_points(0, 50, 100, 150), SPANS)
    uniform = 13_200 * 50 / 150
    assert line.time_at(50 * METERS_PER_MILE) == pytest.approx(3000)
    assert uniform == pytest.approx(4400)


def test_checkpoint_position_follows_route_distance():
    line = build_timed_route_line(_points(0, 50, 100, 150), SPANS)
    lat, lon = line.position_at(75 * METERS_PER_MILE)
    assert lat == pytest.approx(lat_at_mile(75), abs=1e-6)
    assert lon == LON


def test_position_follows_a_bend_not_the_straight_line():
    corner = [(40.0, -100.0), (41.0, -100.0), (41.0, -99.0)]
    first, second = haversine_m(corner[0], corner[1]), haversine_m(corner[1], corner[2])
    line = build_timed_route_line(
        corner, [ProgressAnchor(0, 0, 0), ProgressAnchor(2, first + second, 100)]
    )
    assert line.position_at(first) == pytest.approx((41.0, -100.0))


def test_distance_between_anchors_uses_geometry_proportion():
    line = build_timed_route_line(
        _points(0, 10, 100),
        [ProgressAnchor(0, 0, 0), ProgressAnchor(2, 100 * METERS_PER_MILE, 1000)],
    )
    assert line.distances_m[1] == pytest.approx(10 * METERS_PER_MILE, rel=1e-6)
    assert line.times_s[1] == pytest.approx(100, rel=1e-6)


def test_repeated_points_do_not_divide_by_zero():
    line = build_timed_route_line(
        _points(0, 0, 0), [ProgressAnchor(0, 0, 0), ProgressAnchor(2, 10, 4)]
    )
    assert line.distances_m == (0, 5, 10)


def test_distances_are_clamped():
    line = build_timed_route_line(_points(0, 50, 100, 150), SPANS)
    assert line.time_at(-5) == 0
    assert line.time_at(1e9) == 13_200


@pytest.mark.parametrize(
    "anchors",
    [
        [],
        [ProgressAnchor(0, 0, 0)],
        [ProgressAnchor(0, 0, 0), ProgressAnchor(2, 10, 10)],
        [ProgressAnchor(1, 0, 0), ProgressAnchor(3, 10, 10)],
        [ProgressAnchor(0, 5, 0), ProgressAnchor(3, 10, 10)],
        [ProgressAnchor(0, 0, 0), ProgressAnchor(2, 8, 8), ProgressAnchor(3, 5, 10)],
        [ProgressAnchor(0, 0, 0), ProgressAnchor(2, 8, 8), ProgressAnchor(3, 9, 5)],
        [
            ProgressAnchor(0, 0, 0),
            ProgressAnchor(2, 1, 1),
            ProgressAnchor(2, 2, 2),
            ProgressAnchor(3, 3, 3),
        ],
        [ProgressAnchor(0, 0, 0), ProgressAnchor(3, math.nan, 10)],
    ],
)
def test_bad_timing_data_is_rejected(anchors):
    with pytest.raises(TimingUnavailableError):
        build_timed_route_line(_points(0, 50, 100, 150), anchors)


def test_single_point_geometry_rejected():
    with pytest.raises(TimingUnavailableError):
        build_timed_route_line(_points(0), SPANS)
    with pytest.raises(ValueError):
        build_untimed_route_line(_points(0), 10)


def test_untimed_line_has_positions_but_no_times():
    line = build_untimed_route_line(_points(0, 100), 100 * METERS_PER_MILE)
    assert line.time_at(10) is None
    assert line.length_m == pytest.approx(100 * METERS_PER_MILE)


def test_missing_progress_never_falls_back_to_uniform_time():
    route = ProviderRoute(tuple(_points(0, 100)), 100 * METERS_PER_MILE, 7200, 0, None, ())
    plan = plan_route("route-1", route, 25)
    assert plan.timing_problem
    assert [c.elapsed_s for c in plan.checkpoints] == [None] * 5


def test_checkpoint_distance_uses_provider_length():
    route = ProviderRoute(tuple(_points(0, 50, 100, 150)), 1.0, 13_200, 0, tuple(SPANS), ())
    plan = plan_route("route-1", route, 50)
    assert [c.distance_miles for c in plan.checkpoints] == pytest.approx([0, 50, 100, 150])
    assert [c.elapsed_s for c in plan.checkpoints] == pytest.approx([0, 3000, 10_200, 13_200])


def test_slice_keeps_inner_points():
    line = build_timed_route_line(_points(0, 50, 100, 150), SPANS)
    part = line.slice(25 * METERS_PER_MILE, 75 * METERS_PER_MILE)
    assert len(part) == 3
    assert part[1] == (lat_at_mile(50), LON)


def test_simplify_drops_collinear_points_and_keeps_corners():
    straight = [(40 + i / 100, -100.0) for i in range(50)]
    assert simplify(straight, 30) == [straight[0], straight[-1]]
    bent = [(40.0, -100.0), (40.5, -99.0), (41.0, -100.0)]
    assert simplify(bent, 30) == bent
    assert simplify(bent, 0) == bent
    loop = [(40.0, -100.0), (40.5, -99.5), (40.0, -100.0)]
    assert simplify(loop, 30) == loop
