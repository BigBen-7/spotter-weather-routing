import pytest

from spotter.domain.checkpoints import represented_stretches
from spotter.domain.metrics import route_metrics
from spotter.domain.ranking import Candidate, rank
from spotter.domain.risk import assess

STRETCHES = represented_stretches([0, 25, 50, 75, 100])

LOW = assess(0, 0, 0, 0)
MODERATE = assess(30, 0, 0, 0)
HIGH = assess(36, 0, 0, 0)
SEVERE = assess(46, 0, 0, 0)
NO_TRAVEL = assess(60, 0, 0, 0)
UNKNOWN = assess(None, 0, 0, 0)
NO_TRAVEL_PARTIAL = assess(60, None, 0, 0)


def test_single_severe_midpoint_checkpoint_is_25_miles():
    metrics = route_metrics(STRETCHES, [LOW, LOW, SEVERE, LOW, LOW])
    assert metrics.severe_miles == 25
    assert metrics.high_miles == 0
    assert metrics.average_risk == pytest.approx(25 * 3 / 100)


def test_end_checkpoints_represent_half_intervals():
    metrics = route_metrics(STRETCHES, [SEVERE, LOW, LOW, LOW, HIGH])
    assert metrics.severe_miles == 12.5
    assert metrics.high_miles == 12.5


def test_average_is_distance_weighted():
    metrics = route_metrics(STRETCHES, [LOW, MODERATE, HIGH, SEVERE, LOW])
    assert metrics.average_risk == pytest.approx((25 * 1 + 25 * 2 + 25 * 3) / 100)
    assert metrics.coverage_percent == 100


def test_every_mile_lands_in_exactly_one_bucket():
    metrics = route_metrics(STRETCHES, [NO_TRAVEL, UNKNOWN, NO_TRAVEL_PARTIAL, HIGH, LOW])
    assert metrics.miles_by_level == {
        "low": 12.5,
        "moderate": 0,
        "high": 25,
        "severe": 0,
        "no_travel": 37.5,
        "unknown": 25,
    }
    assert sum(metrics.miles_by_level.values()) == metrics.total_miles == 100


def test_incomplete_route_has_no_average_and_partial_coverage():
    metrics = route_metrics(STRETCHES, [LOW, UNKNOWN, LOW, LOW, LOW])
    assert metrics.average_risk is None
    assert metrics.coverage_percent == pytest.approx(75)


def test_no_travel_partial_counts_against_coverage():
    metrics = route_metrics(STRETCHES, [LOW, LOW, NO_TRAVEL_PARTIAL, LOW, LOW])
    assert metrics.miles_by_level["unknown"] == 0
    assert metrics.coverage_percent == pytest.approx(75)


def test_no_travel_route_has_no_average():
    metrics = route_metrics(STRETCHES, [LOW, LOW, NO_TRAVEL, LOW, LOW])
    assert metrics.average_risk is None
    assert metrics.coverage_percent == 100


def route(route_id, severe=0.0, high=0.0, average=0.0, seconds=100, eligible=True):
    return Candidate(route_id, severe, high, average, seconds, eligible)


def test_specification_example():
    ranking = rank(
        [
            route("A", 3, 8, 0.42, 15_000),
            route("B", 2, 20, 0.55, 17_100),
            route("C", 2, 12, 0.48, 18_300),
        ]
    )
    assert ranking.ordered_ids == ("C", "B", "A")
    assert ranking.recommended_id == "C"
    assert ranking.deciding_criterion == "high_miles"


@pytest.mark.parametrize(
    ("better", "worse", "criterion"),
    [
        (route("a", 1, 99, 3, 999), route("b", 2, 0, 0, 1), "severe_miles"),
        (route("a", 1, 5, 3, 999), route("b", 1, 6, 0, 1), "high_miles"),
        (route("a", 1, 5, 0.2, 999), route("b", 1, 5, 0.3, 1), "average_risk"),
        (route("a", 1, 5, 0.2, 100), route("b", 1, 5, 0.2, 101), "travel_time_seconds"),
    ],
)
def test_each_criterion_in_order(better, worse, criterion):
    for candidates in ([better, worse], [worse, better]):
        ranking = rank(candidates)
        assert ranking.recommended_id == "a"
        assert ranking.deciding_criterion == criterion
        assert not ranking.fully_tied_ids


def test_float_noise_does_not_decide():
    ranking = rank([route("a", 25.000000001, seconds=200), route("b", 25.0, seconds=100)])
    assert ranking.recommended_id == "b"
    assert ranking.deciding_criterion == "travel_time_seconds"


def test_real_difference_above_tolerance_decides():
    ranking = rank([route("a", 25.02, seconds=100), route("b", 25.0, seconds=200)])
    assert ranking.recommended_id == "b"


def test_complete_tie_keeps_provider_order_and_is_reported():
    ranking = rank([route("a"), route("b"), route("c", seconds=500)])
    assert ranking.recommended_id == "a"
    assert ranking.deciding_criterion is None
    assert ranking.fully_tied_ids == ("a", "b")


def test_ineligible_routes_are_never_ranked():
    ranking = rank([route("a", eligible=False), route("b", severe=50)])
    assert ranking.ordered_ids == ("b",)
    assert ranking.deciding_criterion is None


def test_no_eligible_route_means_no_recommendation():
    ranking = rank([route("a", average=None, eligible=False)])
    assert ranking.recommended_id is None


def test_eligible_route_without_average_is_a_programming_error():
    with pytest.raises(ValueError):
        rank([route("a", average=None)])
