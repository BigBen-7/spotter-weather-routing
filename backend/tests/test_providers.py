import logging
from datetime import UTC, datetime

import httpx
import pytest

from spotter.providers.errors import (
    LocationNotFound,
    NoRouteFound,
    ProviderBadResponse,
    ProviderError,
    ProviderNotConfigured,
    ProviderRateLimited,
    ProviderTimeout,
)
from spotter.providers.openmeteo import (
    RATE_LIMITED,
    RETRIEVAL_FAILED,
    OpenMeteoClient,
    horizon_end,
)
from spotter.providers.ratelimit import SlidingWindowLimiter
from spotter.providers.tomtom import TomTomClient
from tests.fakes import FakeProviders, geocode_json, route_json

T0 = int(datetime(2026, 3, 1, 12, tzinfo=UTC).timestamp())
END = T0 + 5 * 3600
POINTS = [(40.0, -100.0), (41.0, -100.0), (42.0, -100.0)]


class Clock:
    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


def limiter(limit=10_000):
    clock = Clock()
    return SlidingWindowLimiter([(limit, 60)], clock=clock, sleep=clock.sleep)


def make(fake=None, *, handler=None, sleeps=None, **weather_options):
    transport = httpx.MockTransport(handler) if handler else fake.transport()
    http = httpx.Client(transport=transport)
    sleep = sleeps.append if sleeps is not None else lambda s: None
    tomtom = TomTomClient("secret-key", http, sleep=sleep)
    weather_options.setdefault("max_wait_s", 0)
    bucket = weather_options.pop("limiter", None) or limiter()
    return tomtom, OpenMeteoClient(http, bucket, sleep=sleep, **weather_options)


def replies(*responses):
    """A handler that returns or raises each item in turn, repeating the last."""
    queue = list(responses)
    seen = []

    def handle(request):
        seen.append(request)
        item = queue.pop(0) if len(queue) > 1 else queue[0]
        if isinstance(item, Exception):
            raise item
        return item

    handle.seen = seen
    return handle


# --- TomTom -----------------------------------------------------------------


def test_routing_request_uses_truck_mode_and_never_sends_cargo_weight():
    fake = FakeProviders()
    tomtom, _ = make(fake)
    tomtom.truck_routes((40, -100), (41, -100), datetime(2026, 3, 1, 12, tzinfo=UTC))
    params = fake.requests[0].url.params
    assert params["travelMode"] == "truck"
    assert params["vehicleCommercial"] == "true"
    assert params["maxAlternatives"] == "2"
    assert params.get_list("avoid") == ["borderCrossings"]
    assert params["departAt"] == "2026-03-01T12:00:00+00:00"
    assert params.get_list("extendedRouteRepresentation") == ["distance", "travelTime"]
    assert {"country", "travelMode"} <= set(params.get_list("sectionType"))
    assert "vehicleWeight" not in params
    assert fake.requests[0].url.path == "/routing/1/calculateRoute/40,-100:41,-100/json"


def test_routing_departs_now_when_unspecified():
    fake = FakeProviders()
    tomtom, _ = make(fake)
    tomtom.truck_routes((40, -100), (41, -100), None)
    assert fake.requests[0].url.params["departAt"] == "now"
    assert fake.requests[0].url.params.get_list("avoid") == ["borderCrossings"]


def test_route_parsing():
    fake = FakeProviders()
    fake.routes = [route_json(100, seconds=7200)] * 5
    tomtom, _ = make(fake)
    response = tomtom.truck_routes((40, -100), (41, -100), None)
    assert len(response.routes) == 3  # never more than three
    first = response.routes[0]
    assert first.travel_time_s == 7200
    assert first.anchors[-1].time_s == 7200
    assert {s.type for s in first.sections} == {"TRAVEL_MODE", "COUNTRY"}


@pytest.mark.parametrize(
    "progress",
    [None, [], "x", [{"pointIndex": 0}], [{"pointIndex": 0, "distanceInMeters": "a"}]],
)
def test_missing_or_malformed_progress_yields_no_anchors(progress):
    fake = FakeProviders()
    fake.routes = [{**route_json(), "progress": progress}]
    tomtom, _ = make(fake)
    assert tomtom.truck_routes((40, -100), (41, -100), None).routes[0].anchors is None


def test_unreadable_route_is_counted_not_invented():
    fake = FakeProviders()
    bad_point = route_json()
    bad_point["legs"][0]["points"][0] = {"latitude": 999, "longitude": 0}
    fake.routes = [route_json(), {"summary": {}}, bad_point]
    tomtom, _ = make(fake)
    response = tomtom.truck_routes((40, -100), (41, -100), None)
    assert (len(response.routes), response.unreadable_count) == (1, 2)


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(200, json={"routes": [{}]}), ProviderBadResponse),
        (httpx.Response(200, json={"nope": 1}), ProviderBadResponse),
        (httpx.Response(200, text="<html>"), ProviderBadResponse),
        (httpx.Response(200, json={"routes": []}), NoRouteFound),
        (httpx.Response(400, json={"detailedError": {"code": "NO_ROUTE_FOUND"}}), NoRouteFound),
        (httpx.Response(400, json={"detailedError": {"code": "BAD_INPUT"}}), ProviderError),
        (httpx.Response(403, text="forbidden"), ProviderError),
        (httpx.Response(429), ProviderRateLimited),
        (httpx.Response(503), ProviderError),
        (httpx.ReadTimeout("slow"), ProviderTimeout),
        (httpx.ConnectError("down"), ProviderError),
    ],
)
def test_routing_failures(response, error):
    tomtom, _ = make(handler=replies(response))
    with pytest.raises(error) as caught:
        tomtom.truck_routes((40, -100), (41, -100), None)
    assert "secret-key" not in caught.value.message


def test_truck_failure_never_falls_back_to_car():
    handler = replies(httpx.Response(400, json={"detailedError": {"code": "NO_ROUTE_FOUND"}}))
    tomtom, _ = make(handler=handler)
    with pytest.raises(NoRouteFound):
        tomtom.truck_routes((40, -100), (41, -100), None)
    assert [r.url.params["travelMode"] for r in handler.seen] == ["truck"]


def test_geocode():
    fake = FakeProviders()
    fake.geocodes["1 Main St / Unit #2?"] = geocode_json(41, -99, state="IA")
    tomtom, _ = make(fake)
    result = tomtom.geocode("1 Main St / Unit #2?")
    assert (result.latitude, result.longitude, result.state_code) == (41, -99, "IA")
    assert "%2F" in str(fake.requests[0].url)


@pytest.mark.parametrize(
    ("address", "expected"),
    [
        ({"countrySubdivision": "tx"}, "TX"),
        ({"countrySubdivisionCode": "US-TX", "countrySubdivision": "Texas"}, "TX"),
        ({"countrySubdivisionCode": "TX"}, "TX"),
        ({"countrySubdivision": "Texas"}, None),
        ({}, None),
    ],
)
def test_state_code_extraction(address, expected):
    body = geocode_json()
    body["results"][0]["address"] = {"countryCode": "US", **address}
    tomtom, _ = make(handler=replies(httpx.Response(200, json=body)))
    assert tomtom.geocode("x").state_code == expected


@pytest.mark.parametrize(
    "body",
    [
        {"results": []},
        geocode_json(confidence=0.2),
        geocode_json(entity_type="CountrySubdivision"),
        geocode_json(entity_type="Country"),
    ],
)
def test_geocode_rejects_vague_or_unmatched_places(body):
    tomtom, _ = make(handler=replies(httpx.Response(200, json=body)))
    with pytest.raises(LocationNotFound):
        tomtom.geocode("x")


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(400), LocationNotFound),
        (httpx.Response(403), ProviderError),
        (httpx.Response(200, json={}), ProviderBadResponse),
        (httpx.Response(200, json={"results": [{"position": {}}]}), ProviderBadResponse),
        (httpx.Response(200, text="nope"), ProviderBadResponse),
    ],
)
def test_geocode_failures(response, error):
    tomtom, _ = make(handler=replies(response))
    with pytest.raises(error):
        tomtom.geocode("x")


def test_missing_api_key():
    client = TomTomClient("", httpx.Client())
    with pytest.raises(ProviderNotConfigured):
        client.geocode("x")


# --- Retry ------------------------------------------------------------------


@pytest.mark.parametrize(
    "first",
    [httpx.ReadTimeout("slow"), httpx.Response(429), httpx.Response(502), httpx.ConnectError("x")],
)
def test_one_retry_then_success(first):
    sleeps = []
    handler = replies(first, httpx.Response(200, json=geocode_json()))
    tomtom, _ = make(handler=handler, sleeps=sleeps)
    assert tomtom.geocode("x").state_code == "NE"
    assert len(handler.seen) == 2
    assert len(sleeps) == 1


def test_retries_at_most_once():
    handler = replies(httpx.Response(500))
    tomtom, _ = make(handler=handler)
    with pytest.raises(ProviderError):
        tomtom.geocode("x")
    assert len(handler.seen) == 2


def test_client_errors_are_not_retried():
    handler = replies(httpx.Response(403))
    tomtom, _ = make(handler=handler)
    with pytest.raises(ProviderError):
        tomtom.geocode("x")
    assert len(handler.seen) == 1


@pytest.mark.parametrize(("header", "expected"), [("2", 2.0), ("900", 5.0), ("soon", 1.0)])
def test_retry_after_is_honoured_within_a_cap(header, expected):
    sleeps = []
    handler = replies(httpx.Response(429, headers={"Retry-After": header}))
    tomtom, _ = make(handler=handler, sleeps=sleeps)
    with pytest.raises(ProviderRateLimited):
        tomtom.geocode("x")
    assert sleeps == [expected]


def test_failures_are_logged_without_the_key(caplog):
    tomtom, _ = make(handler=replies(httpx.Response(500)))
    with caplog.at_level(logging.DEBUG, logger="spotter"), pytest.raises(ProviderError):
        tomtom.geocode("x")
    assert "attempt 2 failed" in caplog.text
    assert "secret-key" not in caplog.text


# --- Open-Meteo -------------------------------------------------------------


def test_weather_request_parameters_and_order():
    fake = FakeProviders()
    fake.weather = lambda lat, lon, ts: {"wind_speed_10m": lat}
    _, weather = make(fake, api_key="om-key")
    results = weather.forecasts(POINTS, T0, END)
    params = fake.requests[0].url.params
    assert params["latitude"] == "40.0000,41.0000,42.0000"
    assert params["wind_speed_unit"] == "mph"
    assert params["precipitation_unit"] == "inch"
    assert params["timezone"] == "GMT"
    assert params["timeformat"] == "unixtime"
    assert (params["start_hour"], params["end_hour"]) == ("2026-03-01T12:00", "2026-03-01T17:00")
    assert params["hourly"] == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"
    assert params["apikey"] == "om-key"
    assert [r.series.get("wind_speed_10m", T0) for r in results] == [40, 41, 42]


def test_single_location_object_response():
    _, weather = make(FakeProviders())
    assert len(weather.forecasts(POINTS[:1], T0, END)) == 1


def test_no_locations_no_request():
    fake = FakeProviders()
    _, weather = make(fake)
    assert weather.forecasts([], T0, END) == []
    assert not fake.requests


def test_batches_cover_every_location_in_order():
    fake = FakeProviders()
    fake.weather = lambda lat, lon, ts: {"wind_speed_10m": lat}
    _, weather = make(fake, batch_size=10)
    points = [(30 + i / 10, -100.0) for i in range(35)]
    results = weather.forecasts(points, T0, END)
    assert len(fake.requests) == 4
    assert [r.series.get("wind_speed_10m", T0) for r in results] == [p[0] for p in points]


def test_one_failed_batch_leaves_others_intact():
    fake = FakeProviders()

    def weather_handler(request):
        if request.url.params["latitude"].startswith("40"):
            return httpx.Response(500)
        return httpx.Response(200, json=fake.weather_body(request))

    fake.overrides["weather"] = weather_handler
    _, weather = make(fake, batch_size=1)
    results = weather.forecasts(POINTS, T0, END)
    assert [r.failure for r in results] == [RETRIEVAL_FAILED, None, None]
    assert len(fake.requests) == 4  # the failed batch was retried once


@pytest.mark.parametrize(
    ("response", "failure"),
    [
        (httpx.Response(400, json={"error": True, "reason": "bad"}), RETRIEVAL_FAILED),
        (httpx.Response(429), RATE_LIMITED),
        (httpx.Response(200, text="garbage"), RETRIEVAL_FAILED),
        (httpx.Response(200, json=[{}]), RETRIEVAL_FAILED),  # too few locations
        (httpx.Response(200, json=[{}, {}, {}]), RETRIEVAL_FAILED),
        (httpx.ReadTimeout("slow"), RETRIEVAL_FAILED),
    ],
)
def test_weather_failures_mark_every_location(response, failure):
    _, weather = make(handler=replies(response))
    results = weather.forecasts(POINTS, T0, END)
    assert [(r.series, r.failure) for r in results] == [(None, failure)] * 3


def _location(**changes):
    body = {
        "hourly_units": {"wind_speed_10m": "mp/h", "rain": "inch"},
        "hourly": {"time": [T0], "wind_speed_10m": [12], "rain": [None]},
    }
    body["hourly"].update(changes)
    return body


def test_partial_variables_and_nulls_are_missing():
    _, weather = make(handler=replies(httpx.Response(200, json=_location(snowfall=[1, 2]))))
    series = weather.forecasts(POINTS[:1], T0, END)[0].series
    assert series.get("wind_speed_10m", T0) == 12
    assert series.get("rain", T0) is None
    assert series.get("snowfall", T0) is None  # wrong length
    assert series.get("showers", T0) is None  # absent


@pytest.mark.parametrize(
    "body",
    [
        _location(time=["2026-03-01T12:00"]),
        {**_location(), "hourly_units": {"wind_speed_10m": "furlongs", "rain": "inch"}},
        {**_location(), "hourly_units": {}},
        {"hourly": None},
    ],
)
def test_one_unreadable_location(body):
    _, weather = make(handler=replies(httpx.Response(200, json=body)))
    assert weather.forecasts(POINTS[:1], T0, END)[0].failure == RETRIEVAL_FAILED


def test_exhausted_budget_skips_nothing_silently():
    fake = FakeProviders()
    _, weather = make(fake, batch_size=2, limiter=limiter(limit=2), max_workers=1)
    results = weather.forecasts(POINTS, T0, END)
    assert [r.failure for r in results] == [None, None, RATE_LIMITED]
    assert len(fake.requests) == 1


def test_long_ranges_cost_more_than_one_call_per_location():
    class Recording(SlidingWindowLimiter):
        costs = []

        def acquire(self, cost, max_wait_s):
            self.costs.append(cost)
            return True

    _, weather = make(FakeProviders(), limiter=Recording([(1, 1)]))
    weather.forecasts(POINTS, T0, T0 + (15 * 24 - 1) * 3600)
    assert Recording.costs == [pytest.approx(3 * 15 / 14)]


def test_timezone_lookup():
    _, weather = make(FakeProviders())
    assert weather.timezone_for(40, -100) == "America/Chicago"


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(200, json={}), ProviderBadResponse),
        (httpx.Response(200, json={"timezone": "Mars/Olympus"}), ProviderBadResponse),
        (httpx.Response(200, json=[]), ProviderBadResponse),
        (httpx.Response(400), ProviderError),
        (httpx.Response(429), ProviderRateLimited),
        (httpx.ReadTimeout("slow"), ProviderTimeout),
    ],
)
def test_timezone_failures(response, error):
    _, weather = make(handler=replies(response))
    with pytest.raises(error):
        weather.timezone_for(40, -100)


def test_horizon_is_end_of_fifteenth_day_after_today():
    now = datetime(2026, 12, 5, 11, 31, tzinfo=UTC)
    assert datetime.fromtimestamp(horizon_end(now), UTC) == datetime(2026, 12, 20, 23, tzinfo=UTC)


# --- Rate limiter -----------------------------------------------------------


def test_limiter_waits_for_the_window():
    clock = Clock()
    bucket = SlidingWindowLimiter([(10, 60)], clock=clock, sleep=clock.sleep)
    assert bucket.acquire(6, 0)
    assert bucket.acquire(4, 0)
    assert not bucket.acquire(1, 30)
    assert bucket.acquire(1, 60)
    assert clock.sleeps == [60]


def test_limiter_enforces_the_longer_budget_too():
    clock = Clock()
    bucket = SlidingWindowLimiter([(5, 60), (8, 3600)], clock=clock, sleep=clock.sleep)
    assert bucket.acquire(5, 0)
    clock.now = 61
    assert bucket.acquire(3, 0)
    clock.now = 200
    assert not bucket.acquire(1, 90)
    clock.now = 3601
    assert bucket.acquire(5, 0)


def test_cost_above_the_limit_can_never_fit():
    assert not limiter(limit=5).acquire(6, 1e9)
