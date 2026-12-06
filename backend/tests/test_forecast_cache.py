"""The in-memory forecast cache, with Open-Meteo faked at the HTTP level."""

import threading
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from spotter.providers.cache import TtlCache
from spotter.providers.errors import ProviderBadResponse, ProviderError, ProviderRateLimited
from spotter.providers.openmeteo import RATE_LIMITED, RETRIEVAL_FAILED, LocationForecast
from spotter.providers.ratelimit import SlidingWindowLimiter
from tests.fakes import FakeProviders
from tests.test_providers import END, POINTS, T0, Clock, make, replies

P1, P2, P3 = POINTS


class Rig:
    """A client with a cache, a clock for the cache, and a clock for the wall time."""

    def __init__(self, *, ttl=600.0, max_entries=100, limit=10_000, **options):
        self.fake = FakeProviders()
        self.fake.weather = lambda lat, lon, ts: {"wind_speed_10m": lat}
        self.clock = Clock()
        self.wall = datetime(2026, 3, 1, 9, 0, tzinfo=UTC)
        self.cache = TtlCache(ttl, max_entries, clock=self.clock)
        self.limiter_clock = Clock()
        self.limiter = SlidingWindowLimiter(
            [(limit, 60)], clock=self.limiter_clock, sleep=self.limiter_clock.sleep
        )
        _, self.weather = make(
            self.fake,
            limiter=self.limiter,
            cache=self.cache,
            wall_clock=lambda: self.wall,
            **options,
        )

    def winds(self, points, start=T0, end=END):
        return [
            r.series.get("wind_speed_10m", start)
            for r in self.weather.forecasts(points, start, end)
        ]

    @property
    def requests(self):
        return len(self.fake.calls("weather"))


# --- Hits, misses and keys ----------------------------------------------------


def test_a_repeat_request_is_served_from_the_cache():
    rig = Rig()
    assert rig.winds(POINTS) == [40, 41, 42]
    assert rig.winds(POINTS) == [40, 41, 42]
    assert rig.requests == 1


def test_only_missing_locations_are_requested_and_order_is_kept():
    rig = Rig()
    rig.winds([P2])
    assert rig.winds([P3, P2, P1]) == [42, 41, 40]
    assert rig.requests == 2
    assert rig.fake.calls("weather")[1].url.params["latitude"] == "42.0000,40.0000"


def test_the_same_location_twice_in_one_call_is_requested_once():
    rig = Rig()
    assert rig.winds([P1, P2, P1]) == [40, 41, 40]
    assert rig.fake.calls("weather")[0].url.params["latitude"] == "40.0000,41.0000"


def test_a_different_time_range_is_not_reused():
    rig = Rig()
    rig.winds(POINTS)
    rig.winds(POINTS, end=END + 3600)
    rig.winds(POINTS, start=T0 + 3600)
    assert rig.requests == 3


def test_nearby_but_distinct_coordinates_are_distinct_keys():
    rig = Rig()
    rig.winds([(40.0, -100.0)])
    rig.winds([(40.0001, -100.0)])
    rig.winds([(40.0, -100.0001)])
    assert rig.requests == 3
    rig.winds([(40.00001, -100.0)])  # rounds to the same 4 decimals as the request itself
    assert rig.requests == 3


def test_a_different_endpoint_is_a_different_key():
    rig = Rig()
    rig.winds(POINTS[:1])
    _, weather = make(rig.fake, cache=rig.cache, base_url="https://other.example")
    weather.forecasts(POINTS[:1], T0, END)
    assert rig.requests == 2


def test_without_a_cache_every_call_requests():
    fake = FakeProviders()
    _, weather = make(fake)
    weather.forecasts(POINTS, T0, END)
    weather.forecasts(POINTS, T0, END)
    assert len(fake.calls("weather")) == 2


# --- Time ---------------------------------------------------------------------


def test_entries_expire_after_the_ttl():
    rig = Rig(ttl=600)
    rig.winds(POINTS)
    rig.clock.now = 599.9
    rig.winds(POINTS)
    assert rig.requests == 1
    rig.clock.now = 600.0  # the lifetime is exactly over
    rig.winds(POINTS)
    assert rig.requests == 2
    rig.clock.now = 601.0
    rig.winds(POINTS)  # the refreshed entries live from the new retrieval
    assert rig.requests == 2


def test_a_cached_forecast_keeps_its_original_retrieval_time():
    rig = Rig()
    first = rig.weather.forecasts(POINTS, T0, END)
    rig.wall += timedelta(minutes=7)
    again = rig.weather.forecasts(POINTS, T0, END)
    assert {r.retrieved_at for r in first} == {datetime(2026, 3, 1, 9, 0, tzinfo=UTC)}
    assert {r.retrieved_at for r in again} == {datetime(2026, 3, 1, 9, 0, tzinfo=UTC)}
    rig.clock.now = 601
    refreshed = rig.weather.forecasts(POINTS, T0, END)
    assert {r.retrieved_at for r in refreshed} == {datetime(2026, 3, 1, 9, 7, tzinfo=UTC)}


# --- Only valid results are kept ------------------------------------------------


@pytest.mark.parametrize(
    ("response", "failure"),
    [
        (httpx.Response(500), RETRIEVAL_FAILED),
        (httpx.Response(400, json={"error": True, "reason": "bad"}), RETRIEVAL_FAILED),
        (httpx.Response(200, text="garbage"), RETRIEVAL_FAILED),
        (httpx.Response(200, json=[{}]), RETRIEVAL_FAILED),
        (httpx.ReadTimeout("slow"), RETRIEVAL_FAILED),
    ],
)
def test_failures_are_never_cached(response, failure):
    handler = replies(response)
    cache = TtlCache(600, 100)
    _, weather = make(handler=handler, cache=cache)
    results = weather.forecasts(POINTS, T0, END)
    assert [r.failure for r in results] == [failure] * 3
    assert all(r.retrieved_at is None for r in results)
    assert len(cache) == 0
    seen = len(handler.seen)
    weather.forecasts(POINTS, T0, END)
    assert len(handler.seen) > seen  # asked again; nothing was remembered


def test_an_unreadable_location_is_not_cached_but_its_neighbours_are():
    fake = FakeProviders()

    def handler(request):
        body = fake.weather_body(request)
        body[1] = {"hourly": None}
        return httpx.Response(200, json=body)

    fake.overrides["weather"] = handler
    cache = TtlCache(600, 100)
    _, weather = make(fake, cache=cache)
    assert [r.failure for r in weather.forecasts(POINTS, T0, END)] == [None, RETRIEVAL_FAILED, None]
    assert len(cache) == 2
    weather.forecasts(POINTS, T0, END)
    assert fake.calls("weather")[-1].url.params["latitude"] == "41.0000"


def test_a_provider_429_pauses_calls_then_recovers():
    rig = Rig()
    state = {"limited": True}
    ok = rig.fake.weather_body

    def handler(request):
        if state["limited"]:
            return httpx.Response(429, headers={"Retry-After": "30"})
        return httpx.Response(200, json=ok(request))

    rig.fake.overrides["weather"] = handler
    assert [r.failure for r in rig.weather.forecasts(POINTS, T0, END)] == [RATE_LIMITED] * 3
    assert rig.requests == 1  # 30 s is more than a retry may wait, so no second request
    state["limited"] = False

    rig.limiter_clock.now += 10
    assert [r.failure for r in rig.weather.forecasts(POINTS, T0, END)] == [RATE_LIMITED] * 3
    assert rig.requests == 1  # still cooling down: Open-Meteo was not asked

    rig.limiter_clock.now += 21
    assert [r.failure for r in rig.weather.forecasts(POINTS, T0, END)] == [None] * 3
    assert rig.requests == 2


def test_a_cooldown_does_not_stop_cached_forecasts_being_served():
    rig = Rig()
    rig.winds(POINTS)
    rig.limiter.start_cooldown(60)
    assert rig.winds(POINTS) == [40, 41, 42]
    assert rig.requests == 1


def test_a_429_without_retry_after_cools_down_for_a_minute():
    rig = Rig()
    rig.fake.overrides["weather"] = lambda request: httpx.Response(429)
    rig.weather.forecasts(POINTS, T0, END)
    assert rig.limiter.cooldown_remaining() == pytest.approx(60)


def test_spotters_own_budget_is_not_a_provider_cooldown():
    rig = Rig(limit=1, max_wait_s=0)
    results = rig.weather.forecasts(POINTS, T0, END)
    assert [r.failure for r in results] == [RATE_LIMITED] * 3
    assert rig.requests == 0
    assert rig.limiter.cooldown_remaining() == 0


# --- Capacity ------------------------------------------------------------------


def test_the_oldest_entries_are_evicted_at_capacity():
    rig = Rig(max_entries=2)
    rig.winds([P1])
    rig.winds([P2])
    rig.winds([P3])  # evicts P1
    assert len(rig.cache) == 2
    assert rig.requests == 3
    rig.winds([P2, P3])
    assert rig.requests == 3
    rig.winds([P1])
    assert rig.requests == 4


def test_a_hit_counts_as_use_when_choosing_what_to_evict():
    rig = Rig(max_entries=2)
    rig.winds([P1])
    rig.winds([P2])
    rig.winds([P1])  # P2 is now the least recently used
    rig.winds([P3])
    rig.winds([P1])
    assert rig.requests == 3
    rig.winds([P2])
    assert rig.requests == 4


def test_expired_entries_are_dropped_before_live_ones():
    rig = Rig(ttl=100, max_entries=2)
    rig.winds([P1])
    rig.clock.now = 60
    rig.winds([P2])
    rig.clock.now = 120  # P1 has expired, P2 has not
    rig.winds([P3])
    assert len(rig.cache) == 2
    rig.winds([P2])
    assert rig.requests == 3  # P2 survived


def test_one_call_larger_than_the_cache_still_returns_everything_in_order():
    rig = Rig(max_entries=2)
    assert rig.winds(POINTS) == [40, 41, 42]
    assert len(rig.cache) == 2


@pytest.mark.parametrize(("ttl", "size"), [(0, 10), (10, 0), (-1, 10)])
def test_a_cache_needs_a_lifetime_and_a_size(ttl, size):
    with pytest.raises(ValueError, match="positive"):
        TtlCache(ttl, size)


# --- Time zones ----------------------------------------------------------------


def test_timezone_lookups_are_cached_by_location():
    rig = Rig()
    assert rig.weather.timezone_for(40, -100) == "America/Chicago"
    assert rig.weather.timezone_for(40, -100) == "America/Chicago"
    assert len(rig.fake.calls("timezone")) == 1
    rig.weather.timezone_for(41, -100)
    assert len(rig.fake.calls("timezone")) == 2
    rig.clock.now = 600
    rig.weather.timezone_for(40, -100)
    assert len(rig.fake.calls("timezone")) == 3


@pytest.mark.parametrize(
    ("response", "error"),
    [
        (httpx.Response(429), ProviderRateLimited),
        (httpx.Response(500), ProviderError),
        (httpx.Response(200, json={}), ProviderBadResponse),
    ],
)
def test_failed_timezone_lookups_are_not_cached(response, error):
    handler = replies(response)
    _, weather = make(handler=handler, cache=TtlCache(600, 10))
    for _ in range(2):
        with pytest.raises(error):
            weather.timezone_for(40, -100)
    assert len(handler.seen) >= 2


# --- Concurrency ---------------------------------------------------------------


class Gate:
    """A weather handler that holds every request until released."""

    def __init__(self, fake, *, status=200):
        self.fake = fake
        self.status = status
        self.entered = threading.Event()
        self.release = threading.Event()

    def __call__(self, request):
        self.entered.set()
        assert self.release.wait(10)
        if self.status != 200:
            return httpx.Response(self.status)
        return httpx.Response(200, json=self.fake.weather_body(request))


def run_threads(jobs):
    """Run each callable in a thread. Returns their results, or raises what they raised."""
    results = [None] * len(jobs)
    errors = []

    def work(index, job):
        try:
            results[index] = job()
        except BaseException as exc:  # surfaced by the caller
            errors.append(exc)

    threads = [threading.Thread(target=work, args=(i, job)) for i, job in enumerate(jobs)]
    for thread in threads:
        thread.start()
    return threads, results, errors


def finish(gate, threads, errors):
    assert gate.entered.wait(10)
    threading.Event().wait(0.2)  # let the other threads reach the cache
    gate.release.set()
    for thread in threads:
        thread.join(10)
        assert not thread.is_alive()
    assert not errors, errors


def test_identical_concurrent_requests_reach_the_provider_once():
    rig = Rig()
    gate = Gate(rig.fake)
    rig.fake.overrides["weather"] = gate
    threads, results, errors = run_threads([lambda: rig.winds(POINTS)] * 6)
    finish(gate, threads, errors)
    assert results == [[40, 41, 42]] * 6
    assert rig.requests == 1


def test_overlapping_concurrent_requests_each_get_their_own_order():
    rig = Rig()
    gate = Gate(rig.fake)
    rig.fake.overrides["weather"] = gate
    jobs = [lambda: rig.winds([P1, P2]), lambda: rig.winds([P3, P2]), lambda: rig.winds([P2, P1])]
    threads, results, errors = run_threads(jobs)
    finish(gate, threads, errors)
    assert results == [[40, 41], [42, 41], [41, 40]]
    asked = [
        part
        for request in rig.fake.calls("weather")
        for part in request.url.params["latitude"].split(",")
    ]
    assert sorted(asked) == ["40.0000", "41.0000", "42.0000"]  # each location, once


def test_waiting_threads_share_a_failure_without_more_requests_and_nothing_is_stored():
    rig = Rig()
    gate = Gate(rig.fake, status=429)
    rig.fake.overrides["weather"] = gate
    jobs = [lambda: [r.failure for r in rig.weather.forecasts(POINTS, T0, END)]] * 4
    threads, results, errors = run_threads(jobs)
    finish(gate, threads, errors)
    assert results == [[RATE_LIMITED] * 3] * 4
    assert rig.requests <= 2  # one owner, with its single retry
    assert len(rig.cache) == 0


def test_concurrent_timezone_lookups_reach_the_provider_once():
    rig = Rig()
    release = threading.Event()
    entered = threading.Event()
    zone = rig.fake._timezone

    def slow(request):
        entered.set()
        assert release.wait(10)
        return zone(request)

    rig.fake.overrides["timezone"] = slow
    threads, results, errors = run_threads([lambda: rig.weather.timezone_for(40, -100)] * 5)
    assert entered.wait(10)
    threading.Event().wait(0.2)
    release.set()
    for thread in threads:
        thread.join(10)
    assert not errors
    assert results == ["America/Chicago"] * 5
    assert len(rig.fake.calls("timezone")) == 1


def test_waiting_timezone_threads_get_the_failure():
    rig = Rig()
    release = threading.Event()
    entered = threading.Event()

    def failing(request):
        entered.set()
        assert release.wait(10)
        return httpx.Response(500)

    rig.fake.overrides["timezone"] = failing
    threads, _, errors = run_threads([lambda: rig.weather.timezone_for(40, -100)] * 3)
    assert entered.wait(10)
    threading.Event().wait(0.2)
    release.set()
    for thread in threads:
        thread.join(10)
    assert len(errors) == 3
    assert all(isinstance(e, ProviderError) for e in errors)
    assert len(rig.cache) == 0


def test_an_unexpected_error_in_the_owner_does_not_leave_others_waiting(monkeypatch):
    rig = Rig()
    entered = threading.Event()
    release = threading.Event()

    def explode(locations, start, end):
        entered.set()
        assert release.wait(10)
        raise RuntimeError("boom")

    monkeypatch.setattr(rig.weather, "_fetch_all", explode)
    threads, results, errors = run_threads([lambda: rig.weather.forecasts(POINTS, T0, END)] * 3)
    assert entered.wait(10)
    threading.Event().wait(0.2)
    release.set()
    for thread in threads:
        thread.join(10)
        assert not thread.is_alive()
    assert [type(e) for e in errors] == [RuntimeError]  # the owner
    waiters = [r for r in results if r is not None]
    assert waiters == [[LocationForecast(None, RETRIEVAL_FAILED)] * 3] * 2
    assert len(rig.cache) == 0
    monkeypatch.undo()
    assert rig.winds(POINTS) == [40, 41, 42]  # and the keys are usable again


def test_many_threads_with_a_tiny_cache_stay_consistent():
    rig = Rig(max_entries=3)
    jobs = [lambda i=i: rig.winds([POINTS[i % 3], POINTS[(i + 1) % 3]]) for i in range(30)]
    threads, results, errors = run_threads(jobs)
    for thread in threads:
        thread.join(20)
    assert not errors
    for i, result in enumerate(results):
        assert result == [40 + i % 3, 40 + (i + 1) % 3]
    assert len(rig.cache) <= 3


# --- The cache on its own --------------------------------------------------------


def test_claim_sorts_keys_into_hit_owned_and_waiting():
    cache = TtlCache(10, 10)
    first = cache.claim(["a", "b", "a"])
    assert list(first.owned) == ["a", "b"] and not first.hits and not first.waiting
    cache.resolve("a", first.owned["a"], 1, store=True)
    second = cache.claim(["a", "b", "c"])
    assert second.hits == {"a": 1}
    assert list(second.waiting) == ["b"]  # still being fetched by the first claimer
    assert list(second.owned) == ["c"]
    assert second.waiting["b"] is first.owned["b"]


def test_a_value_not_marked_for_storage_is_passed_on_but_not_kept():
    cache = TtlCache(10, 10)
    claim = cache.claim(["a"])
    cache.resolve("a", claim.owned["a"], "failure", store=False)
    assert claim.owned["a"].result == "failure" and claim.owned["a"].done.is_set()
    assert len(cache) == 0
    assert list(cache.claim(["a"]).owned) == ["a"]  # free to be fetched again


def test_abandon_releases_only_unresolved_keys():
    cache = TtlCache(10, 10)
    claim = cache.claim(["a", "b"])
    cache.resolve("a", claim.owned["a"], 1, store=True)
    cache.abandon(claim.owned, "gone")
    assert claim.owned["a"].result == 1
    assert claim.owned["b"].result == "gone"
    assert len(cache) == 1


# --- Open-Meteo's long cooldowns ---------------------------------------------------------------


def test_a_daily_limit_pauses_calls_for_the_whole_time_open_meteo_asked():
    rig = Rig()
    rig.fake.overrides["weather"] = lambda request: httpx.Response(
        429, headers={"Retry-After": "42177"}
    )
    results = rig.weather.forecasts(POINTS, T0, END)
    assert [r.failure for r in results] == [RATE_LIMITED] * 3
    assert rig.requests == 1  # far too long to wait for, so no retry
    assert rig.limiter.cooldown_remaining() == pytest.approx(42_177)

    for later in (3_600, 40_000):  # still paused: Open-Meteo is not asked
        rig.limiter_clock.now = later
        assert [r.failure for r in rig.weather.forecasts(POINTS, T0, END)] == [RATE_LIMITED] * 3
        with pytest.raises(ProviderRateLimited) as error:
            rig.weather.timezone_for(40, -100)
        assert error.value.retry_after_seconds == pytest.approx(42_177 - later, abs=1)
        assert error.value.local
    assert rig.requests == 1
    assert not rig.fake.calls("timezone")

    rig.limiter_clock.now = 42_178  # the pause is over
    assert rig.weather.forecasts(POINTS, T0, END)[0].failure == RATE_LIMITED
    assert rig.requests == 2


def test_a_wait_over_a_day_is_held_for_a_day():
    rig = Rig()
    rig.fake.overrides["timezone"] = lambda request: httpx.Response(
        429, headers={"Retry-After": "500000"}
    )
    with pytest.raises(ProviderRateLimited) as error:
        rig.weather.timezone_for(40, -100)
    assert error.value.retry_after_seconds == 86_400
    assert rig.limiter.cooldown_remaining() == pytest.approx(86_400)


@pytest.mark.parametrize("header", [None, "soon", "-1", ""])
def test_a_missing_or_malformed_header_still_pauses_for_the_fallback_minute(header):
    rig = Rig()
    headers = {} if header is None else {"Retry-After": header}
    rig.fake.overrides["timezone"] = lambda request: httpx.Response(429, headers=headers)
    with pytest.raises(ProviderRateLimited) as error:
        rig.weather.timezone_for(40, -100)
    assert error.value.retry_after_seconds == 60
    assert rig.limiter.cooldown_remaining() == pytest.approx(60)
