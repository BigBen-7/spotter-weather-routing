from datetime import UTC, datetime

import pytest

from spotter.domain.forecast import (
    ForecastSeries,
    UnknownUnitError,
    accumulation_timestamp,
    normalise,
    read_at,
    wind_timestamp,
)
from spotter.domain.geography import in_contiguous_us
from spotter.domain.heatmap import sample_timeline
from spotter.domain.localtime import (
    AmbiguousLocalTimeError,
    NonexistentLocalTimeError,
    local_to_utc,
)

T0 = int(datetime(2026, 3, 1, 12, tzinfo=UTC).timestamp())
H = 3600


@pytest.mark.parametrize(
    ("variable", "value", "unit", "expected"),
    [
        ("wind_speed_10m", 40, "mp/h", 40),
        ("wind_speed_10m", 40, "mph", 40),
        ("wind_speed_10m", 100, "km/h", 62.1371),
        ("wind_speed_10m", 10, "m/s", 22.3694),
        ("wind_gusts_10m", 10, "kn", 11.5078),
        ("rain", 25.4, "mm", 1.0),
        ("showers", 0.5, "inch", 0.5),
        ("snowfall", 2.54, "cm", 1.0),
    ],
)
def test_unit_normalisation(variable, value, unit, expected):
    assert normalise(variable, value, unit) == pytest.approx(expected, abs=1e-4)


@pytest.mark.parametrize("value", [None, "3", -0.1, float("nan"), False])
def test_unusable_values_become_none(value):
    assert normalise("rain", value, "inch") is None


def test_unexpected_unit_is_an_error():
    with pytest.raises(UnknownUnitError):
        normalise("snowfall", 1, "furlong")
    with pytest.raises(UnknownUnitError):
        normalise("wind_speed_10m", 1, "inch")


@pytest.mark.parametrize(
    ("offset", "wind_offset", "precip_offset"),
    [
        (0, 0, 0),
        (1, 0, H),
        (29 * 60 + 59, 0, H),
        (30 * 60, H, H),
        (59 * 60 + 59, H, H),
        (H, H, H),
    ],
)
def test_timestamp_alignment(offset, wind_offset, precip_offset):
    assert wind_timestamp(T0 + offset) == T0 + wind_offset
    assert accumulation_timestamp(T0 + offset) == T0 + precip_offset


def series(**columns):
    return ForecastSeries(
        {name: {T0 + i * H: v for i, v in enumerate(values)} for name, values in columns.items()}
    )


FULL = series(
    wind_speed_10m=[10, 20, 30],
    wind_gusts_10m=[11, 21, 31],
    rain=[0.01, 0.07, 0.5],
    showers=[0.02, 0.03, 0.5],
    snowfall=[0.1, 0.2, 0.3],
)


def test_wind_is_nearest_and_accumulations_cover_the_eta():
    reading = read_at(FULL, T0 + 10 * 60)  # 12:10
    assert reading.wind_mph == 10
    assert (reading.rain_in, reading.snow_in, reading.gust_mph) == (0.1, 0.2, 21)
    assert (reading.wind_time, reading.precipitation_end) == (T0, T0 + H)


def test_rain_and_showers_sum_without_float_drift():
    # 0.07 + 0.03 must land exactly on the 0.10 Moderate boundary.
    assert read_at(FULL, T0 + H).rain_in == 0.1


def test_missing_showers_keeps_a_lower_bound():
    partial = series(rain=[0.4], wind_speed_10m=[1], snowfall=[0])
    reading = read_at(partial, T0)
    assert reading.rain_in is None
    assert reading.rain_lower_bound_in == 0.4


def test_outside_the_series_is_missing_not_carried_forward():
    reading = read_at(FULL, T0 + 10 * H)
    assert (reading.wind_mph, reading.rain_in, reading.snow_in, reading.gust_mph) == (
        None,
        None,
        None,
        None,
    )
    assert reading.rain_lower_bound_in is None


def test_heatmap_has_49_hourly_values_anchored_at_departure():
    long = series(
        wind_speed_10m=[float(i) for i in range(30)],
        rain=[0.0] * 30,
        showers=[0.0] * 30,
        snowfall=[0.0] * 30,
        wind_gusts_10m=[None] * 30,
    )
    timeline = sample_timeline(long, T0, 0)
    assert all(len(values) == 49 for values in timeline.values())
    assert timeline["wind_speed_mph"][0] == 0
    assert timeline["wind_speed_mph"][27] == 27
    assert timeline["risk"][27] == "moderate"
    # Gusts are supplementary: missing gusts do not make a value Unknown.
    assert timeline["risk"][0] == "low"
    assert timeline["risk"][48] == "unknown"
    assert timeline["known_level"][48] is None


def test_local_time_to_utc():
    assert local_to_utc(datetime(2026, 7, 1, 8), "America/Chicago") == datetime(
        2026, 7, 1, 13, tzinfo=UTC
    )
    assert local_to_utc(datetime(2026, 1, 1, 8), "America/Chicago") == datetime(
        2026, 1, 1, 14, tzinfo=UTC
    )
    assert local_to_utc(datetime(2026, 7, 1, 8), "America/Phoenix").hour == 15


def test_spring_forward_gap_is_rejected():
    with pytest.raises(NonexistentLocalTimeError):
        local_to_utc(datetime(2026, 3, 8, 2, 30), "America/Chicago")


def test_fall_back_is_ambiguous_until_chosen():
    naive = datetime(2026, 11, 1, 1, 30)
    with pytest.raises(AmbiguousLocalTimeError) as caught:
        local_to_utc(naive, "America/Chicago")
    assert caught.value.earlier.utcoffset() != caught.value.later.utcoffset()
    assert local_to_utc(naive, "America/Chicago", "earlier").hour == 6
    assert local_to_utc(naive, "America/Chicago", "later").hour == 7


@pytest.mark.parametrize(
    ("country", "state", "inside"),
    [
        ("US", "CA", True),
        ("US", "DC", True),
        ("US", "AK", False),
        ("US", "HI", False),
        ("US", "PR", False),
        ("US", None, False),
        ("CA", "ON", False),
        ("MX", "CHH", False),
        (None, "TX", False),
    ],
)
def test_contiguous_us(country, state, inside):
    assert in_contiguous_us(country, state) is inside
