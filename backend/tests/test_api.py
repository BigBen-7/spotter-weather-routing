"""End-to-end through the real views, services and adapters; only HTTP is faked."""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import httpx
import pytest
from django.conf import settings
from django.db import connections
from rest_framework.request import Request
from rest_framework.test import APIClient, APIRequestFactory

from spotter.api import dependencies
from spotter.api.throttling import RouteAnalysisThrottle
from spotter.providers.cache import TtlCache
from spotter.providers.http import get_with_retry
from spotter.providers.openmeteo import OpenMeteoClient
from spotter.providers.ratelimit import SlidingWindowLimiter
from spotter.providers.tomtom import TomTomClient
from spotter.services.analysis import AnalysisInput, analyse
from spotter.services.route_report import iso_utc
from tests.fakes import FakeProviders, geocode_json, lat_at_mile, mile_at_lat, route_json

URL = "/api/v1/route-analyses"
ZONE = ZoneInfo("America/Chicago")


@pytest.fixture
def fake(monkeypatch):
    providers = FakeProviders()
    client = httpx.Client(transport=providers.transport())
    bucket = SlidingWindowLimiter([(1_000_000, 60)])
    monkeypatch.setattr(dependencies, "http_client", lambda: client)
    monkeypatch.setattr(dependencies, "weather_limiter", lambda: bucket)
    # The clients bound ``time.sleep`` as a default argument, so patching ``time`` is not enough.
    for function in (get_with_retry, OpenMeteoClient.__init__, TomTomClient.__init__):
        monkeypatch.setitem(function.__kwdefaults__, "sleep", lambda s: None)
    return providers


@pytest.fixture
def api():
    return APIClient()


def departure(days=1) -> str:
    day = datetime.now(ZONE) + timedelta(days=days)
    return day.strftime("%Y-%m-%dT12:00")


def payload(**changes) -> dict:
    body = {
        "origin": "origin town",
        "destination": "destination town",
        "departure_time": departure(),
        "cargo_weight_lb": 20_000,
    }
    body.update(changes)
    return {k: v for k, v in body.items() if v is not ...}


def post(api, **changes):
    return api.post(URL, payload(**changes), format="json")


def analyse_ok(api, **changes) -> dict:
    response = post(api, **changes)
    assert response.status_code == 200, response.json()
    return response.json()


def on_route(lon_value, from_mile, to_mile, **values):
    """Weather that applies to a stretch of the route bulging to ``lon_value``."""

    def weather(lat, lon, ts):
        mile = mile_at_lat(lat)
        near = abs(lon - lon_value) < 0.2
        return values if near and from_mile <= mile <= to_mile else {}

    return weather


def reason_codes(route):
    return {r["code"] for r in route["exclusion_reasons"]}


# --- Success ----------------------------------------------------------------


def test_complete_analysis(fake, api):
    data = analyse_ok(api)
    assert data["request"] == {"cargo_weight_lb": 20000, "checkpoint_interval_miles": 25}
    assert data["departure"]["time_zone"] == "America/Chicago"
    assert data["route_count"] == {"requested": 3, "returned": 2}
    assert [w["code"] for w in data["warnings"]] == ["fewer_routes"]

    first = data["routes"][0]
    assert first["status"] == "eligible"
    assert first["distance_miles"] == pytest.approx(100)
    assert [c["distance_miles"] for c in first["checkpoints"]] == pytest.approx(
        [0, 25, 50, 75, 100]
    )
    assert [c["elapsed_seconds"] for c in first["checkpoints"]] == [0, 1800, 3600, 5400, 7200]
    assert first["checkpoints"][0]["eta_utc"] == data["departure"]["utc"]
    assert first["checkpoints"][-1]["eta_utc"] == first["arrival_utc"]
    assert first["metrics"]["miles_by_level"]["low"] == pytest.approx(100)
    assert first["metrics"]["average_risk"] == 0
    assert first["geometry"]["type"] == "LineString"
    assert first["checkpoints"][0]["risk"]["level"] == "low"
    assert first["checkpoints"][0]["data_complete"]

    # Identical routes on risk: the faster one wins on the fourth criterion.
    recommendation = data["recommendation"]
    assert recommendation["route_id"] == "route-1"
    assert recommendation["label"] == "Best of 2 fully evaluated routes"
    assert recommendation["deciding_criterion"] == "travel_time_seconds"
    assert any("Hours of Service" in line for line in data["disclosures"])


@pytest.mark.parametrize(("interval", "count"), [(10, 11), (25, 5), (50, 3)])
def test_each_interval(fake, api, interval, count):
    data = analyse_ok(api, checkpoint_interval_miles=interval)
    assert [len(r["checkpoints"]) for r in data["routes"]] == [count, count]


def test_zero_cargo_and_numeric_string_are_accepted(fake, api):
    assert analyse_ok(api, cargo_weight_lb=0)["request"]["cargo_weight_lb"] == 0
    assert analyse_ok(api, cargo_weight_lb="125000")["request"]["cargo_weight_lb"] == 125000


def test_weather_is_taken_at_each_checkpoint_eta(fake, api):
    fake.weather = lambda lat, lon, ts: {
        "wind_speed_10m": float(datetime.fromtimestamp(ts, UTC).hour)
    }
    data = analyse_ok(api)
    for checkpoint in data["routes"][0]["checkpoints"]:
        eta = datetime.fromisoformat(checkpoint["eta_utc"])
        nearest = (eta + timedelta(minutes=30)).hour
        assert checkpoint["weather"]["wind_speed_mph"] == nearest


def test_ranking_prefers_fewest_severe_miles_over_speed(fake, api):
    fake.weather = on_route(-100.0, 45, 55, wind_speed_10m=47)  # faster route's midpoint
    data = analyse_ok(api)
    assert data["routes"][0]["metrics"]["severe_miles"] == pytest.approx(25)
    assert data["recommendation"]["route_id"] == "route-2"
    assert data["recommendation"]["deciding_criterion"] == "severe_miles"


def test_cargo_weight_changes_eligibility(fake, api):
    fake.weather = on_route(-100.0, 45, 55, wind_speed_10m=47)
    data = analyse_ok(api, cargo_weight_lb=30_001)
    first = data["routes"][0]
    assert first["status"] == "excluded"
    assert reason_codes(first) == {"no_travel"}
    assert first["metrics"]["miles_by_level"]["no_travel"] == pytest.approx(25)
    assert first["metrics"]["average_risk"] is None
    assert first["checkpoints"][2]["hazards"]["wind"] == {
        "level": "no_travel",
        "base_level": "severe",
        "cargo_rule_applied": True,
    }
    assert data["recommendation"]["route_id"] == "route-2"
    assert data["recommendation"]["label"] == "Only fully evaluated route"
    assert data["recommendation"]["excluded_route_ids"] == ["route-1"]


def test_gusts_never_change_classification(fake, api):
    fake.weather = lambda lat, lon, ts: {"wind_gusts_10m": 90.0}
    data = analyse_ok(api)
    assert data["routes"][0]["checkpoints"][0]["weather"]["wind_gust_mph"] == 90
    assert data["routes"][0]["checkpoints"][0]["risk"]["level"] == "low"


def test_all_routes_ineligible_gives_no_recommendation(fake, api):
    fake.weather = lambda lat, lon, ts: {"rain": 1.5}
    data = analyse_ok(api)
    assert data["recommendation"]["route_id"] is None
    assert data["recommendation"]["label"] == "No recommendation available"
    assert data["recommendation"]["excluded_route_ids"] == ["route-1", "route-2"]
    assert all(r["status"] == "excluded" for r in data["routes"])


def test_missing_variable_excludes_but_keeps_the_route(fake, api):
    fake.weather = on_route(-100.0, 45, 55, snowfall=None)
    data = analyse_ok(api)
    first = data["routes"][0]
    assert reason_codes(first) == {"incomplete_weather"}
    middle = first["checkpoints"][2]
    assert middle["risk"]["level"] == "unknown"
    assert middle["missing_variables"] == ["snow"]
    assert middle["unavailable_reason"] == "missing_values"
    assert first["metrics"]["miles_by_level"]["unknown"] == pytest.approx(25)
    assert first["metrics"]["coverage_percent"] == pytest.approx(75)
    assert data["recommendation"]["route_id"] == "route-2"


def test_known_no_travel_with_missing_data_discloses_both(fake, api):
    fake.weather = on_route(-100.0, 45, 55, wind_speed_10m=70, rain=None)
    first = analyse_ok(api)["routes"][0]
    assert reason_codes(first) == {"no_travel", "incomplete_weather"}
    assert first["checkpoints"][2]["risk"]["level"] == "no_travel"


def test_total_weather_outage_still_returns_routes(fake, api):
    fake.overrides["weather"] = lambda request: httpx.Response(500)
    data = analyse_ok(api)
    assert data["recommendation"]["route_id"] is None
    assert {w["code"] for w in data["warnings"]} == {"fewer_routes", "retrieval_failed"}
    checkpoint = data["routes"][0]["checkpoints"][0]
    assert checkpoint["risk"]["level"] == "unknown"
    assert checkpoint["unavailable_reason"] == "retrieval_failed"
    assert set(data["heatmap"]["samples"][0]["risk"]) == {"unknown"}


def test_weather_rate_limit_is_reported(fake, api):
    fake.overrides["weather"] = lambda request: httpx.Response(429)
    data = analyse_ok(api)
    assert "rate_limited" in {w["code"] for w in data["warnings"]}


def test_trip_beyond_48_hours_uses_available_forecast(fake, api):
    miles, seconds = 2000, 60 * 3600
    fake.geocodes["destination town"] = geocode_json(lat_at_mile(miles))
    fake.routes = [route_json(miles, seconds=seconds, point_every_miles=50)]
    data = analyse_ok(api, checkpoint_interval_miles=50)
    assert data["routes"][0]["status"] == "eligible"
    assert len(data["heatmap"]["hours"]) == 49


def test_eta_beyond_forecast_horizon_is_unknown(fake, api):
    data = analyse_ok(api, departure_time=departure(days=14), checkpoint_interval_miles=50)
    assert data["routes"][0]["status"] == "eligible"

    miles = 2000
    fake.geocodes["destination town"] = geocode_json(lat_at_mile(miles))
    fake.routes = [route_json(miles, seconds=100 * 3600, point_every_miles=50)]
    data = analyse_ok(api, departure_time=departure(days=13), checkpoint_interval_miles=50)
    route = data["routes"][0]
    assert route["checkpoints"][0]["data_complete"]
    assert route["checkpoints"][-1]["unavailable_reason"] == "beyond_forecast_horizon"
    assert route["metrics"]["miles_by_level"]["unknown"] > 0
    assert "beyond_forecast_horizon" in {w["code"] for w in data["warnings"]}


def test_departure_entirely_beyond_horizon_makes_no_weather_request(fake, api):
    data = analyse_ok(api, departure_time=departure(days=40))
    assert not fake.calls("weather")
    assert data["recommendation"]["route_id"] is None


def test_missing_timing_excludes_the_route(fake, api):
    broken = route_json()
    del broken["progress"]
    fake.routes = [broken, route_json(seconds=9000, lon=-100.5)]
    data = analyse_ok(api)
    first = data["routes"][0]
    assert reason_codes(first) == {"timing_unavailable", "incomplete_weather"}
    assert first["checkpoints"][1]["eta_utc"] is None
    assert first["checkpoints"][1]["weather"] is None
    assert first["checkpoints"][1]["unavailable_reason"] == "timing_unavailable"
    assert data["recommendation"]["route_id"] == "route-2"


def test_canada_transit_is_allowed_and_disclosed(fake, api):
    fake.routes = [route_json(countries=("USA", "CAN", "USA"))]
    route = analyse_ok(api)["routes"][0]
    assert route["status"] == "eligible"
    assert route["countries"] == ["USA", "CAN"]
    assert "cross_border" in {n["code"] for n in route["notices"]}


def test_canada_transit_needs_complete_weather(fake, api):
    fake.routes = [route_json(countries=("USA", "CAN", "USA"))]
    fake.weather = lambda lat, lon, ts: {"wind_speed_10m": None}
    data = analyse_ok(api)
    route = data["routes"][0]
    assert route["status"] == "excluded"
    assert reason_codes(route) == {"incomplete_weather"}
    assert "cross_border" in {n["code"] for n in route["notices"]}
    assert data["recommendation"]["route_id"] is None


@pytest.mark.parametrize(
    ("route", "code"),
    [
        (route_json(countries=("USA", "MEX", "USA")), "unapproved_country"),
        (route_json(countries=()), "country_unverified"),
        (route_json(modes=("truck", "other", "truck")), "truck_restriction"),
        (route_json(modes=()), "truck_mode_unverified"),
    ],
)
def test_route_access_exclusions(fake, api, route, code):
    fake.routes = [route]
    data = analyse_ok(api)
    assert data["routes"][0]["status"] == "excluded"
    assert reason_codes(data["routes"][0]) == {code}
    assert data["recommendation"]["route_id"] is None


def test_non_critical_sections_are_notices_only(fake, api):
    section = {"sectionType": "TOLL", "startPointIndex": 0, "endPointIndex": 4}
    fake.routes = [route_json(sections=[section])]
    route = analyse_ok(api)["routes"][0]
    assert route["status"] == "eligible"
    assert route["notices"][0]["code"] == "toll"
    assert route["notices"][0]["to_mile"] == pytest.approx(20)


def test_three_routes_no_shortfall_warning(fake, api):
    fake.routes = [route_json(), route_json(lon=-100.5), route_json(lon=-99.5)]
    data = analyse_ok(api)
    assert data["route_count"]["returned"] == 3
    assert data["warnings"] == []
    assert data["recommendation"]["tied_route_ids"] == ["route-1", "route-2", "route-3"]
    assert "tie" in data["recommendation"]["explanation"]


def test_unreadable_route_warning(fake, api):
    fake.routes = [route_json(), {}]
    codes = {w["code"] for w in analyse_ok(api)["warnings"]}
    assert codes == {"fewer_routes", "unreadable_routes"}


def test_heatmap_is_independent_of_recommendation(fake, api):
    data = analyse_ok(api)
    calls_for_calm = len(fake.calls("weather"))
    start = datetime.fromisoformat(data["departure"]["utc"])
    storm_from = (start + timedelta(hours=20)).timestamp()
    fake.weather = lambda lat, lon, ts: {"wind_speed_10m": 80.0} if ts >= storm_from else {}
    stormy = analyse_ok(api)

    heatmap = stormy["heatmap"]
    assert heatmap["hours"][0]["time_utc"] == stormy["departure"]["utc"]
    assert len(heatmap["hours"]) == 49
    sample = heatmap["samples"][0]
    assert sample["risk"][0] == "low"
    assert sample["risk"][48] == "no_travel"
    assert stormy["recommendation"] == data["recommendation"]
    # One response carries every slider hour; no extra weather calls.
    assert len(fake.calls("weather")) == 2 * calls_for_calm == 2


def test_heatmap_features_reference_samples(fake, api):
    data = analyse_ok(api)
    ids = {s["id"] for s in data["heatmap"]["samples"]}
    features = data["heatmap"]["corridor"]["features"]
    assert len(features) == 10
    assert {f["properties"]["sample_id"] for f in features} == ids
    assert all(f["geometry"]["type"] == "LineString" for f in features)
    for route in data["routes"]:
        assert {c["sample_id"] for c in route["checkpoints"]} <= ids
    # Shared endpoints are sampled once: 5 + 5 checkpoints, 8 unique locations.
    assert len(ids) == 8


# --- Validation -------------------------------------------------------------


@pytest.mark.parametrize("field", ["origin", "destination", "departure_time", "cargo_weight_lb"])
def test_required_fields(fake, api, field):
    response = post(api, **{field: ...})
    assert response.status_code == 400
    error = response.json()["error"]
    assert error["code"] == "validation_error"
    assert list(error["details"]["fields"]) == [field]
    assert not fake.requests


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("origin", ""),
        ("origin", "   "),
        ("destination", "x" * 201),
        ("cargo_weight_lb", -1),
        ("cargo_weight_lb", -0.001),
        ("cargo_weight_lb", "heavy"),
        ("cargo_weight_lb", True),
        ("cargo_weight_lb", None),
        ("cargo_weight_lb", "NaN"),
        ("cargo_weight_lb", "inf"),
        ("cargo_weight_lb", [1]),
        ("cargo_weight_lb", 10**400),
        ("checkpoint_interval_miles", 20),
        ("checkpoint_interval_miles", 25.5),
        ("checkpoint_interval_miles", True),
        ("checkpoint_interval_miles", "ten"),
        ("departure_time", "tomorrow"),
        ("departure_time", "2026-13-01T10:00"),
        ("departure_time", "2026-02-30T10:00"),
        ("departure_time", "2026-03-01"),
        ("departure_time", "2026-03-01T10:00Z"),
        ("departure_time", "2026-03-01T10:00-05:00"),
        ("departure_time", 12345),
        ("departure_time_fold", "middle"),
    ],
)
def test_invalid_inputs(fake, api, field, value):
    response = post(api, **{field: value})
    assert response.status_code == 400, response.json()
    assert field in response.json()["error"]["details"]["fields"]
    assert not fake.requests


def next_dst_change(month: int, nth_sunday: int, clock_time: str) -> str:
    """The next US daylight-saving transition at least two days ahead."""
    today = datetime.now(ZONE).date()
    for year in (today.year, today.year + 1, today.year + 2):
        first = date(year, month, 1)
        day = first + timedelta(days=(6 - first.weekday()) % 7 + 7 * (nth_sunday - 1))
        if day > today + timedelta(days=2):
            return f"{day.isoformat()}T{clock_time}"
    raise AssertionError("no transition found")


def skipped_time() -> str:
    return next_dst_change(3, 2, "02:30")


def repeated_time() -> str:
    return next_dst_change(11, 1, "01:30")


@pytest.mark.parametrize(
    ("when", "code"),
    [
        (lambda: "2020-01-01T10:00", "departure_time_in_past"),
        (lambda: "2099-01-01T10:00", "departure_time_out_of_range"),
        (lambda: "9999-12-31T23:59", "departure_time_out_of_range"),
        (skipped_time, "departure_time_nonexistent"),
        (repeated_time, "departure_time_ambiguous"),
    ],
    ids=["past", "too-far", "overflow", "skipped", "repeated"],
)
def test_departure_time_rules(fake, api, when, code):
    response = post(api, departure_time=when())
    assert response.status_code == 422, response.json()
    error = response.json()["error"]
    assert error["code"] == code
    assert error["details"]["field"] == "departure_time"
    assert not fake.calls("routing")


@pytest.mark.parametrize(("fold", "utc_hour"), [("earlier", "06"), ("later", "07")])
def test_ambiguous_time_can_be_resolved(fake, api, fold, utc_hour):
    when = repeated_time()
    data = analyse_ok(api, departure_time=when, departure_time_fold=fold)
    assert data["departure"]["utc"] == f"{when[:10]}T{utc_hour}:30:00Z"


def test_departing_just_now_is_allowed(fake, api):
    when = (datetime.now(ZONE) - timedelta(minutes=5)).strftime("%Y-%m-%dT%H:%M")
    data = analyse_ok(api, departure_time=when)
    assert fake.calls("routing")[0].url.params["departAt"] == "now"
    assert data["routes"]


def test_unknown_location(fake, api):
    response = post(api, origin="asdfgh")
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "location_not_found"
    assert response.json()["error"]["details"] == {"field": "origin"}


@pytest.mark.parametrize(
    ("field", "result"),
    [
        ("origin", geocode_json(country="CA", state="ON")),
        ("destination", geocode_json(country="US", state="AK")),
        ("destination", geocode_json(country="MX", state="CHH")),
    ],
)
def test_endpoints_outside_contiguous_us(fake, api, field, result):
    fake.geocodes[f"{field} town"] = result
    response = post(api)
    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "location_out_of_scope"
    assert error["details"] == {"field": field}


def test_same_origin_and_destination(fake, api):
    response = post(api, destination="origin town")
    assert response.json()["error"]["code"] == "same_location"


# --- Provider failures and protocol -----------------------------------------


@pytest.mark.parametrize(
    ("kind", "reply", "status", "code"),
    [
        ("geocode", httpx.Response(500), 502, "provider_error"),
        ("geocode", httpx.Response(429), 503, "provider_rate_limited"),
        ("geocode", httpx.Response(403), 502, "provider_error"),
        ("routing", httpx.Response(200, json={}), 502, "provider_bad_response"),
        ("routing", httpx.Response(200, json={"routes": []}), 422, "no_truck_route"),
        ("timezone", httpx.Response(500), 502, "provider_error"),
        ("timezone", httpx.Response(200, json={}), 502, "provider_bad_response"),
    ],
)
def test_provider_failures(fake, api, kind, reply, status, code):
    fake.overrides[kind] = lambda request: reply
    response = post(api)
    assert response.status_code == status
    error = response.json()["error"]
    assert error["code"] == code
    assert "test-tomtom-key" not in response.content.decode()


def test_provider_timeout(fake, api):
    def slow(request):
        raise httpx.ReadTimeout("slow", request=request)

    fake.overrides["routing"] = slow
    response = post(api)
    assert response.status_code == 504
    assert response.json()["error"]["details"] == {"provider": "TomTom"}


def test_unconfigured_routing_provider(fake, api, settings):
    settings.TOMTOM_API_KEY = ""
    response = post(api)
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "provider_not_configured"


def test_unexpected_error_is_a_clean_500(fake, api, monkeypatch):
    def boom(*args, **kwargs):
        raise RuntimeError("secret internals")

    monkeypatch.setattr("spotter.api.views.analyse", boom)
    response = post(api)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "internal_error"
    assert "secret internals" not in response.content.decode()


def test_invalid_json(api):
    response = api.post(URL, "{nope", content_type="application/json")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_json"


@pytest.mark.parametrize("body", ["[1,2]", "5", '"text"', "null"])
def test_non_object_json(fake, api, body):
    response = api.post(URL, body, content_type="application/json")
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "validation_error"


def test_wrong_method_media_type_and_path(api):
    assert api.get(URL).status_code == 405
    assert api.get(URL).json()["error"]["code"] == "method_not_allowed"
    response = api.post(URL, "a=1", content_type="application/x-www-form-urlencoded")
    assert response.status_code == 415
    missing = api.get("/nope")
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "not_found"


def test_health(api, fake):
    response = api.get("/api/v1/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "routing_configured": True}
    assert not fake.requests


def test_cors_allows_only_the_configured_frontend(api):
    allowed = api.options(
        URL, HTTP_ORIGIN="http://localhost:3000", HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST"
    )
    assert allowed["Access-Control-Allow-Origin"] == "http://localhost:3000"
    other = api.get("/api/v1/health", HTTP_ORIGIN="https://evil.example")
    assert "Access-Control-Allow-Origin" not in other


def test_no_database_is_configured():
    # pytest-django also blocks database access, so every request test above
    # proves the workflow never touches one.
    assert connections["default"].settings_dict["ENGINE"] == "django.db.backends.dummy"
    assert not any(app.startswith("django.contrib") for app in settings.INSTALLED_APPS)


def test_default_dependencies_are_wired(settings):
    dependencies.http_client.cache_clear()
    dependencies.weather_limiter.cache_clear()
    assert dependencies.tomtom_client()
    assert dependencies.openmeteo_client().batch_size == 100
    assert dependencies.weather_limiter() is dependencies.weather_limiter()


# --- Rate limiting ----------------------------------------------------------


def send(api, ip="203.0.113.1", **headers):
    """An empty, invalid POST: it counts towards the limit and calls no provider."""
    return api.post(URL, {}, format="json", REMOTE_ADDR=ip, **headers)


@pytest.fixture
def limit_two(settings):
    settings.ROUTE_ANALYSIS_RATE_LIMIT = "2/min"


def test_ten_per_minute_then_throttled(api):
    assert [send(api).status_code for _ in range(11)] == [400] * 10 + [429]


def test_allowed_then_throttled(fake, api, limit_two):
    ip = {"REMOTE_ADDR": "203.0.113.1"}
    for _ in range(2):
        assert api.post(URL, payload(), format="json", **ip).status_code == 200
    seen = len(fake.requests)

    response = api.post(URL, payload(), format="json", **ip)

    assert response.status_code == 429
    error = response.json()["error"]
    assert error["code"] == "rate_limited"
    assert 1 <= error["details"]["retry_after_seconds"] <= 60
    assert int(response["Retry-After"]) <= 60
    assert len(fake.requests) == seen  # no quota spent


def test_each_address_has_its_own_limit(api, limit_two):
    assert [send(api).status_code for _ in range(3)] == [400, 400, 429]
    assert send(api, ip="203.0.113.2").status_code == 400


def test_limit_resets_and_rejected_requests_do_not_extend_it(api, limit_two, monkeypatch):
    now = [1000.0]
    monkeypatch.setattr(RouteAnalysisThrottle, "timer", staticmethod(lambda: now[0]))
    assert [send(api).status_code for _ in range(2)] == [400, 400]
    now[0] += 59
    rejected = send(api)
    assert rejected.status_code == 429
    assert rejected.json()["error"]["details"]["retry_after_seconds"] == 1
    now[0] += 1
    assert send(api).status_code == 400


def test_only_analysis_posts_are_limited(api, limit_two):
    for _ in range(5):
        assert api.get("/api/v1/health").status_code == 200
        assert api.get(URL, REMOTE_ADDR="203.0.113.1").status_code == 405
        preflight = api.options(
            URL,
            REMOTE_ADDR="203.0.113.1",
            HTTP_ORIGIN="http://localhost:3000",
            HTTP_ACCESS_CONTROL_REQUEST_METHOD="POST",
        )
        assert preflight.status_code == 200
    assert send(api).status_code == 400


def test_throttled_response_is_readable_cross_origin(api, limit_two):
    origin = "http://localhost:3000"
    responses = [send(api, HTTP_ORIGIN=origin) for _ in range(3)]
    assert responses[-1].status_code == 429
    assert responses[-1]["access-control-allow-origin"] == origin


def test_forwarded_header_never_identifies_the_client(api, limit_two, settings):
    for trusted in (False, True):
        settings.TRUST_CF_CONNECTING_IP = trusted
        ip = "203.0.113.20" if trusted else "203.0.113.21"
        statuses = [
            send(api, ip=ip, HTTP_X_FORWARDED_FOR=f"198.51.100.{n}").status_code for n in range(3)
        ]
        assert statuses == [400, 400, 429]


def test_concurrent_requests_cannot_exceed_the_limit(settings):
    settings.ROUTE_ANALYSIS_RATE_LIMIT = "5/min"
    request = Request(APIRequestFactory().post(URL, REMOTE_ADDR="203.0.113.9"))
    with ThreadPoolExecutor(max_workers=16) as pool:
        allowed = list(
            pool.map(lambda _: RouteAnalysisThrottle().allow_request(request, None), range(64))
        )
    assert sum(allowed) == 5


# --- Forecast cache and provider rate limits ---------------------------------------


@pytest.fixture
def cached(monkeypatch):
    cache = TtlCache(600, 1000)
    monkeypatch.setattr(dependencies, "forecast_cache", lambda: cache)
    return cache


def test_a_repeat_analysis_does_not_call_open_meteo_again(fake, api, cached):
    first = analyse_ok(api)
    weather, zones = len(fake.calls("weather")), len(fake.calls("timezone"))
    assert weather >= 1 and zones == 1

    second = analyse_ok(api)

    assert (len(fake.calls("weather")), len(fake.calls("timezone"))) == (weather, zones)
    assert second["routes"] == first["routes"]
    assert second["heatmap"] == first["heatmap"]
    assert second["recommendation"] == first["recommendation"]
    assert second["forecast"]["retrieved_at_utc"] == first["forecast"]["retrieved_at_utc"]


def test_a_different_departure_is_not_served_from_the_cache(fake, api, cached):
    analyse_ok(api)
    weather = len(fake.calls("weather"))
    analyse_ok(api, departure_time=departure(days=3))
    assert len(fake.calls("weather")) > weather
    assert len(fake.calls("timezone")) == 1  # the origin's zone does not depend on the hours


def test_cached_forecasts_keep_their_retrieval_time_in_the_response(fake):
    now = datetime.now(UTC)
    retrieved = [now]
    meteo = OpenMeteoClient(
        dependencies.http_client(),
        dependencies.weather_limiter(),
        cache=TtlCache(600, 1000),
        wall_clock=lambda: retrieved[0],
    )
    data = AnalysisInput(
        origin="origin town",
        destination="destination town",
        departure_local=datetime.fromisoformat(departure()),
        cargo_weight_lb=20_000,
        interval_miles=25,
    )
    first = analyse(data, dependencies.tomtom_client(), meteo, clock=lambda: now)
    seen = len(fake.calls("weather"))
    retrieved[0] = now + timedelta(minutes=8)
    second = analyse(
        data, dependencies.tomtom_client(), meteo, clock=lambda: now + timedelta(minutes=8)
    )
    assert len(fake.calls("weather")) == seen
    assert first["forecast"]["retrieved_at_utc"] == iso_utc(now)
    assert second["forecast"]["retrieved_at_utc"] == iso_utc(now)  # not eight minutes later


def test_a_mix_of_cached_and_new_forecasts_reports_the_oldest_retrieval(fake):
    now = datetime.now(UTC)
    retrieved = [now]
    meteo = OpenMeteoClient(
        dependencies.http_client(),
        dependencies.weather_limiter(),
        cache=TtlCache(600, 1000),
        wall_clock=lambda: retrieved[0],
    )

    def run(interval, later):
        retrieved[0] = now + later
        data = AnalysisInput(
            origin="origin town",
            destination="destination town",
            departure_local=datetime.fromisoformat(departure()),
            cargo_weight_lb=20_000,
            interval_miles=interval,
        )
        return analyse(data, dependencies.tomtom_client(), meteo, clock=lambda: now + later)

    run(50, timedelta(0))
    seen = len(fake.calls("weather"))
    mixed = run(25, timedelta(minutes=8))  # the 50-mile points are reused, the rest are new
    assert len(fake.calls("weather")) > seen
    assert mixed["forecast"]["retrieved_at_utc"] == iso_utc(now)


def test_a_provider_limit_is_reported_with_its_retry_after(fake, api):
    fake.overrides["timezone"] = lambda request: httpx.Response(429, headers={"Retry-After": "30"})
    response = post(api)
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "provider_rate_limited"
    assert error["details"] == {"provider": "Open-Meteo", "retry_after_seconds": 30}
    assert response["Retry-After"] == "30"
    assert len(fake.calls("timezone")) == 1  # 30 s is longer than a retry may wait


def test_open_meteo_is_left_alone_while_it_has_asked_for_a_pause(fake, api):
    fake.overrides["timezone"] = lambda request: httpx.Response(429, headers={"Retry-After": "30"})
    post(api)
    again = post(api)
    assert again.status_code == 503
    error = again.json()["error"]
    assert error["code"] == "provider_rate_limited"
    assert 1 <= error["details"]["retry_after_seconds"] <= 30
    assert len(fake.calls("timezone")) == 1


def test_a_provider_limit_without_retry_after_gets_a_bounded_hint(fake, api):
    fake.overrides["timezone"] = lambda request: httpx.Response(429)
    response = post(api)
    assert response.status_code == 503
    assert len(fake.calls("timezone")) == 2  # one retry after a short pause
    assert response.json()["error"]["details"]["retry_after_seconds"] == 60
    assert response["Retry-After"] == "60"


def test_spotters_own_weather_budget_is_not_reported_as_the_providers(fake, api, monkeypatch):
    monkeypatch.setattr(dependencies, "weather_limiter", lambda: SlidingWindowLimiter([(0.5, 60)]))
    response = post(api)
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["code"] == "provider_rate_limited"
    assert error["message"] == "Weather request budget is exhausted."
    assert error["details"] == {"provider": "Open-Meteo"}
    assert "Retry-After" not in response
    assert not fake.calls("timezone")  # Open-Meteo was never called


def test_a_provider_limit_and_spotters_own_limit_are_different_errors(fake, api, settings):
    settings.ROUTE_ANALYSIS_RATE_LIMIT = "1/min"
    fake.overrides["timezone"] = lambda request: httpx.Response(429, headers={"Retry-After": "30"})
    provider = post(api)
    spotter = post(api)
    assert (provider.status_code, provider.json()["error"]["code"]) == (
        503,
        "provider_rate_limited",
    )
    assert provider.json()["error"]["details"]["provider"] == "Open-Meteo"
    assert (spotter.status_code, spotter.json()["error"]["code"]) == (429, "rate_limited")
    assert "provider" not in spotter.json()["error"]["details"]


def test_a_provider_limit_on_forecasts_leaves_weather_unknown_not_invented(fake, api):
    fake.overrides["weather"] = lambda request: httpx.Response(429, headers={"Retry-After": "30"})
    data = analyse_ok(api)
    assert "rate_limited" in {w["code"] for w in data["warnings"]}
    checkpoint = data["routes"][0]["checkpoints"][0]
    assert checkpoint["risk"]["level"] == "unknown"
    assert checkpoint["unavailable_reason"] == "rate_limited"
    assert data["recommendation"]["route_id"] is None


def test_the_forecast_cache_is_shared_and_follows_the_settings(settings):
    dependencies.forecast_cache.cache_clear()
    assert dependencies.forecast_cache() is None  # off in the test settings
    assert dependencies.openmeteo_client()._cache is None

    settings.OPEN_METEO_CACHE_TTL_SECONDS = 300
    settings.OPEN_METEO_CACHE_MAX_ENTRIES = 50
    dependencies.forecast_cache.cache_clear()
    cache = dependencies.forecast_cache()
    assert (cache.ttl_seconds, cache.max_entries) == (300, 50)
    # Every request builds its own client, but they share the one cache.
    assert dependencies.openmeteo_client()._cache is dependencies.openmeteo_client()._cache is cache
    assert (
        dependencies.openmeteo_client()._max_retry_wait_s
        == settings.OPEN_METEO_MAX_RETRY_WAIT_SECONDS
    )

    settings.OPEN_METEO_CACHE_MAX_ENTRIES = 0
    dependencies.forecast_cache.cache_clear()
    assert dependencies.forecast_cache() is None
    dependencies.forecast_cache.cache_clear()


def test_a_daily_limit_is_reported_in_full_and_blocks_later_requests_locally(fake, api):
    fake.overrides["timezone"] = lambda request: httpx.Response(
        429, headers={"Retry-After": "42177"}
    )
    first = post(api)
    error = first.json()["error"]
    assert first.status_code == 503 and error["code"] == "provider_rate_limited"
    assert error["details"] == {"provider": "Open-Meteo", "retry_after_seconds": 42177}
    assert first["Retry-After"] == "42177"
    asked = len(fake.calls("timezone"))
    assert asked == 1  # no retry for a wait that long

    second = post(api)
    again = second.json()["error"]
    assert second.status_code == 503 and again["code"] == "provider_rate_limited"
    assert 42000 <= again["details"]["retry_after_seconds"] <= 42177
    assert second["Retry-After"] == str(again["details"]["retry_after_seconds"])
    assert len(fake.calls("timezone")) == asked  # rejected here, without calling Open-Meteo
    assert not fake.calls("weather")


def test_a_wait_beyond_a_day_is_reported_as_a_day(fake, api):
    fake.overrides["timezone"] = lambda request: httpx.Response(
        429, headers={"Retry-After": "900000"}
    )
    response = post(api)
    assert response.json()["error"]["details"]["retry_after_seconds"] == 86400
    assert response["Retry-After"] == "86400"


def test_a_tomtom_limit_keeps_its_900_second_cap(fake, api):
    fake.overrides["geocode"] = lambda request: httpx.Response(
        429, headers={"Retry-After": "42177"}
    )
    response = post(api)
    assert response.status_code == 503
    error = response.json()["error"]
    assert error["details"] == {"provider": "TomTom", "retry_after_seconds": 900}
    assert response["Retry-After"] == "900"
    assert not fake.calls("timezone")
