import math

import pytest

from spotter.domain.risk import (
    RiskLevel,
    assess,
    rain_level,
    snow_level,
    wind_level,
)

LOW, MODERATE, HIGH, SEVERE, NO_TRAVEL = RiskLevel


@pytest.mark.parametrize(
    ("mph", "expected"),
    [
        (0, LOW),
        (24.99, LOW),
        (25, MODERATE),
        (25.01, MODERATE),
        (34.99, MODERATE),
        (35, HIGH),
        (35.01, HIGH),
        (44.99, HIGH),
        (45, SEVERE),
        (45.01, SEVERE),
        (54.99, SEVERE),
        (54.999999, SEVERE),
        (55, NO_TRAVEL),
        (55.01, NO_TRAVEL),
        (120, NO_TRAVEL),
    ],
)
def test_wind_bands_without_load(mph, expected):
    assert wind_level(mph, 0) == expected


@pytest.mark.parametrize(
    ("rate", "expected"),
    [
        (0, LOW),
        (0.099, LOW),
        (0.0999999, LOW),
        (0.10, MODERATE),
        (0.101, MODERATE),
        (0.249, MODERATE),
        (0.25, HIGH),
        (0.251, HIGH),
        (0.499, HIGH),
        (0.50, SEVERE),
        (0.501, SEVERE),
        (0.999, SEVERE),
        (1.00, SEVERE),
        (1.000001, NO_TRAVEL),
        (1.01, NO_TRAVEL),
    ],
)
def test_rain_bands(rate, expected):
    assert rain_level(rate) == expected


@pytest.mark.parametrize(
    ("rate", "expected"),
    [
        (0, LOW),
        (0.499, LOW),
        (0.5, MODERATE),
        (0.501, MODERATE),
        (0.999, MODERATE),
        (1.0, HIGH),
        (1.001, HIGH),
        (1.999, HIGH),
        (2.0, SEVERE),
        (2.001, SEVERE),
        (2.999, SEVERE),
        (3.0, SEVERE),
        (3.000001, NO_TRAVEL),
        (3.01, NO_TRAVEL),
    ],
)
def test_snow_bands(rate, expected):
    assert snow_level(rate) == expected


@pytest.mark.parametrize(
    ("mph", "cargo", "expected"),
    [
        # 35 to <45 mph with cargo above 40,000 lb is Severe.
        (34.99, 80_000, MODERATE),
        (35, 40_000, HIGH),
        (35, 40_000.01, SEVERE),
        (35, 40_001, SEVERE),
        (44.99, 40_000, HIGH),
        (44.99, 40_001, SEVERE),
        (40, 30_001, HIGH),
        # 45 to <55 mph with cargo above 30,000 lb is No Travel.
        (45, 30_000, SEVERE),
        (45, 30_000.01, NO_TRAVEL),
        (45, 30_001, NO_TRAVEL),
        (54.99, 30_000, SEVERE),
        (54.99, 30_001, NO_TRAVEL),
        (50, 0, SEVERE),
        # 55 mph or more is No Travel for any load.
        (55, 0, NO_TRAVEL),
        (55, 100_000, NO_TRAVEL),
        # Light winds are unaffected by load.
        (10, 1_000_000, LOW),
        (25, 1_000_000, MODERATE),
    ],
)
def test_cargo_wind_rules(mph, cargo, expected):
    assert wind_level(mph, cargo) == expected


def test_cargo_rules_do_not_change_rain_or_snow():
    heavy = assess(0, 0.3, 1.5, 80_000)
    assert heavy.hazards["rain"] == HIGH
    assert heavy.hazards["snow"] == HIGH


def test_cargo_adjustment_is_applied_before_combining():
    result = assess(36, 0.3, 0, 45_000)
    assert result.level == "severe"
    assert result.determined_by == ("wind",)
    assert result.cargo_rule_applied
    assert result.wind_base_level == HIGH


def test_hazards_are_not_additive():
    result = assess(30, 0.15, 0.7, 0)
    assert result.level == "moderate"
    assert result.determined_by == ("wind", "rain", "snow")


@pytest.mark.parametrize(
    ("wind", "rain", "snow", "level", "by"),
    [
        (30, 0.3, 0, "high", ("rain",)),
        (10, 0.0, 2.5, "severe", ("snow",)),
        (56, 0.6, 2.5, "no_travel", ("wind",)),
        (10, 1.5, 3.5, "no_travel", ("rain", "snow")),
        (0, 0, 0, "low", ("wind", "rain", "snow")),
    ],
)
def test_highest_hazard_wins(wind, rain, snow, level, by):
    result = assess(wind, rain, snow, 0)
    assert (result.level, result.determined_by, result.complete) == (level, by, True)


@pytest.mark.parametrize("position", [0, 1, 2])
@pytest.mark.parametrize("bad", [None, math.nan, math.inf, -1, True, "5"])
def test_any_unusable_required_value_is_unknown_never_low(position, bad):
    values = [0, 0, 0]
    values[position] = bad
    result = assess(*values, 0)
    assert result.level == "unknown"
    assert not result.complete
    assert result.missing == (("wind", "rain", "snow")[position],)


def test_missing_data_keeps_the_known_minimum():
    result = assess(36, None, 0, 0)
    assert result.level == "unknown"
    assert result.known_level == HIGH
    assert result.summary == "Unknown / incomplete, at least High"


def test_known_no_travel_survives_missing_data():
    result = assess(60, None, None, 0)
    assert result.level == "no_travel"
    assert result.missing == ("rain", "snow")
    assert result.summary == "No Travel (some data missing)"


def test_everything_missing():
    result = assess(None, None, None, 0)
    assert (result.level, result.known_level, result.determined_by) == ("unknown", None, ())
    assert result.summary == "Unknown / incomplete"


def test_partial_rain_amount_can_establish_no_travel():
    result = assess(0, None, 0, 0, rain_lower_bound=1.2)
    assert result.level == "no_travel"
    assert result.missing == ("rain",)
    assert result.determined_by == ("rain",)


def test_partial_rain_amount_never_completes_the_data():
    result = assess(0, None, 0, 0, rain_lower_bound=0.0)
    assert result.level == "unknown"
    assert result.hazards["rain"] is None


def test_complete_summary():
    assert assess(0, 0, 0, 0).summary == "Low"
