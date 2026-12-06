"""Open-Meteo Forecast API adapter: batched, paced, bounded concurrency."""

from __future__ import annotations

import logging
import math
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from ..domain.forecast import HOUR, VARIABLES, ForecastSeries, UnknownUnitError, normalise
from ..domain.geo import Point
from .cache import TtlCache
from .errors import ProviderBadResponse, ProviderError, ProviderRateLimited
from .http import MAX_RETRY_DELAY_S, get_with_retry, json_body
from .ratelimit import SlidingWindowLimiter

logger = logging.getLogger(__name__)

PROVIDER = "Open-Meteo"
# The forecast covers today (UTC) plus this many further days.
HORIZON_DAYS = 15
# A request covering more than two weeks is weighted as more than one call.
_UNWEIGHTED_HOURS = 14 * 24

RETRIEVAL_FAILED = "retrieval_failed"
RATE_LIMITED = "rate_limited"

# How long to stop calling Open-Meteo after it reports its limit without saying when to return.
# Its per-minute allowance is the shortest window.
DEFAULT_COOLDOWN_S = 60.0
# The longest pause Spotter will hold for. Open-Meteo's daily limit answers with the time left
# until it resets (42,177 s was seen), so this is a day. TomTom keeps the shorter default cap.
MAX_COOLDOWN_S = 24 * 3600.0

# What a forecast request asks for. They are part of the cache key, so the same values are used
# to build the request.
_WIND_UNIT = "mph"
_PRECIPITATION_UNIT = "inch"
_TIME_FORMAT = "unixtime"
_TIME_ZONE = "GMT"
_REQUEST_SHAPE = (tuple(VARIABLES), _WIND_UNIT, _PRECIPITATION_UNIT, _TIME_FORMAT, _TIME_ZONE)


def horizon_end(now: datetime) -> int:
    """Last forecast hour the provider serves, as a UTC epoch."""
    midnight = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(midnight.timestamp()) + (HORIZON_DAYS + 1) * 24 * HOUR - HOUR


@dataclass(frozen=True)
class LocationForecast:
    series: ForecastSeries | None
    failure: str | None = None
    # When Open-Meteo returned this data. Kept with a cached forecast, so it stays the time of
    # the original retrieval. None when nothing was retrieved.
    retrieved_at: datetime | None = None


def _hour_param(timestamp: int) -> str:
    return datetime.fromtimestamp(timestamp, UTC).strftime("%Y-%m-%dT%H:%M")


def _parse_location(raw: object) -> LocationForecast:
    try:
        hourly = raw["hourly"]
        units = raw["hourly_units"]
        times = hourly["time"]
        if not isinstance(times, list) or not all(type(t) is int for t in times):
            raise ValueError("bad time axis")
        values = {}
        for name in VARIABLES:
            column = hourly.get(name)
            # An absent or short variable is missing data, not a failed location.
            if not isinstance(column, list) or len(column) != len(times):
                continue
            unit = units[name]
            values[name] = {t: normalise(name, v, unit) for t, v in zip(times, column, strict=True)}
        return LocationForecast(ForecastSeries(values))
    except (KeyError, TypeError, ValueError, AttributeError, UnknownUnitError):
        logger.warning("%s returned an unreadable location", PROVIDER)
        return LocationForecast(None, RETRIEVAL_FAILED)


class OpenMeteoClient:
    def __init__(
        self,
        client: httpx.Client,
        limiter: SlidingWindowLimiter,
        *,
        base_url: str = "https://api.open-meteo.com",
        api_key: str = "",
        batch_size: int = 100,
        max_workers: int = 3,
        max_wait_s: float = 90.0,
        max_retry_wait_s: float = MAX_RETRY_DELAY_S,
        sleep: Callable[[float], None] = time.sleep,
        cache: TtlCache | None = None,
        wall_clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ):
        self._client = client
        self._limiter = limiter
        self._url = f"{base_url.rstrip('/')}/v1/forecast"
        self._key = api_key
        self.batch_size = batch_size
        self._max_workers = max_workers
        self._max_wait_s = max_wait_s
        self._max_retry_wait_s = max_retry_wait_s
        self._sleep = sleep
        self._cache = cache
        self._wall_clock = wall_clock

    def _get(self, params: list[tuple[str, str]], cost: float, locations: int) -> object:
        if self._key:
            params = [*params, ("apikey", self._key)]

        def reserve() -> None:
            # Both of these are Spotter holding a call back, not Open-Meteo refusing one.
            cooldown = self._limiter.cooldown_remaining()
            if cooldown > 0:
                logger.warning(
                    "%s call skipped: cooling down for %.0f s after its limit was reported",
                    PROVIDER,
                    cooldown,
                )
                raise ProviderRateLimited(
                    PROVIDER, f"{PROVIDER} rate limit reached.", math.ceil(cooldown), local=True
                )
            if not self._limiter.acquire(cost, self._max_wait_s):
                logger.warning("%s call skipped: Spotter's own call budget is used up", PROVIDER)
                raise ProviderRateLimited(
                    PROVIDER, "Weather request budget is exhausted.", local=True
                )

        try:
            response = get_with_retry(
                self._client,
                self._url,
                params,
                PROVIDER,
                sleep=self._sleep,
                before_attempt=reserve,
                max_retry_wait_s=self._max_retry_wait_s,
                max_retry_after_s=MAX_COOLDOWN_S,
                diagnose_locations=locations,
            )
        except ProviderRateLimited as exc:
            if exc.local:
                raise
            # A real HTTP 429. Hold every thread back from the provider while it recovers.
            seconds = exc.retry_after_seconds
            if seconds is None:
                seconds = DEFAULT_COOLDOWN_S
            self._limiter.start_cooldown(seconds)
            logger.warning(
                "%s reported its rate limit; pausing calls for %.0f s", PROVIDER, seconds
            )
            raise ProviderRateLimited(PROVIDER, exc.message, math.ceil(seconds)) from exc
        if response.status_code != 200:
            raise ProviderError(PROVIDER, f"Weather request failed (HTTP {response.status_code}).")
        return json_body(response)

    def timezone_for(self, latitude: float, longitude: float) -> str:
        if self._cache is None:
            return self._fetch_timezone(latitude, longitude)
        key = ("timezone", self._url, f"{latitude:.4f}", f"{longitude:.4f}")
        claim = self._cache.claim([key])
        if key in claim.hits:
            return claim.hits[key]  # type: ignore[return-value]
        if key in claim.waiting:
            flight = claim.waiting[key]
            flight.done.wait()
            if isinstance(flight.result, BaseException):
                raise flight.result
            return flight.result  # type: ignore[return-value]
        flight = claim.owned[key]
        try:
            zone = self._fetch_timezone(latitude, longitude)
        except BaseException as exc:
            # Waiting threads get the same failure; it is not stored.
            self._cache.resolve(key, flight, exc, store=False)
            raise
        self._cache.resolve(key, flight, zone, store=True)
        return zone

    def _fetch_timezone(self, latitude: float, longitude: float) -> str:
        body = self._get(
            [
                ("latitude", f"{latitude:.4f}"),
                ("longitude", f"{longitude:.4f}"),
                ("timezone", "auto"),
                ("forecast_days", "1"),
            ],
            cost=1,
            locations=1,
        )
        try:
            zone = body["timezone"]
            ZoneInfo(zone)
        except (KeyError, TypeError, ValueError, ZoneInfoNotFoundError) as exc:
            raise ProviderBadResponse(PROVIDER, "Could not resolve the origin time zone.") from exc
        return zone

    def _fetch_batch(self, batch: Sequence[Point], start: int, end: int) -> list[LocationForecast]:
        hours = (end - start) // HOUR + 1
        cost = len(batch) * max(1.0, hours / _UNWEIGHTED_HOURS)
        params = [
            ("latitude", ",".join(f"{lat:.4f}" for lat, _ in batch)),
            ("longitude", ",".join(f"{lon:.4f}" for _, lon in batch)),
            ("hourly", ",".join(VARIABLES)),
            ("wind_speed_unit", _WIND_UNIT),
            ("precipitation_unit", _PRECIPITATION_UNIT),
            ("timeformat", _TIME_FORMAT),
            ("timezone", _TIME_ZONE),
            ("start_hour", _hour_param(start)),
            ("end_hour", _hour_param(end)),
        ]
        try:
            body = self._get(params, cost, len(batch))
            retrieved_at = self._wall_clock()
        except ProviderRateLimited:
            return [LocationForecast(None, RATE_LIMITED)] * len(batch)
        except ProviderError as exc:
            logger.warning("weather batch failed: %s", exc.code)
            return [LocationForecast(None, RETRIEVAL_FAILED)] * len(batch)

        locations = body if isinstance(body, list) else [body]
        # Results are matched by position, so a short list cannot be aligned.
        if len(locations) != len(batch):
            logger.warning("%s returned the wrong number of locations", PROVIDER)
            return [LocationForecast(None, RETRIEVAL_FAILED)] * len(batch)
        parsed = [_parse_location(item) for item in locations]
        return [replace(p, retrieved_at=retrieved_at) if p.series else p for p in parsed]

    def _forecast_key(self, point: Point, start: int, end: int) -> tuple:
        latitude, longitude = point
        return (
            "forecast",
            self._url,
            f"{latitude:.4f}",
            f"{longitude:.4f}",
            start,
            end,
            _REQUEST_SHAPE,
        )

    def _fetch_all(
        self, locations: Sequence[Point], start: int, end: int
    ) -> list[LocationForecast]:
        batches = [
            locations[i : i + self.batch_size] for i in range(0, len(locations), self.batch_size)
        ]
        with ThreadPoolExecutor(max_workers=self._max_workers) as pool:
            results = pool.map(lambda b: self._fetch_batch(b, start, end), batches)
            return [item for batch in results for item in batch]

    def forecasts(self, locations: Sequence[Point], start: int, end: int) -> list[LocationForecast]:
        """One result per requested location, in order. Never drops any.

        With a cache, a location already retrieved for the same hours is not requested again,
        and a location another thread is already requesting is waited for, not requested twice.
        Only a forecast that was read successfully is kept; failures never are.
        """
        if not locations:
            return []
        if self._cache is None:
            return self._fetch_all(locations, start, end)

        keys = [self._forecast_key(point, start, end) for point in locations]
        point_for = dict(zip(keys, locations, strict=True))
        claim = self._cache.claim(keys)
        found: dict = dict(claim.hits)
        try:
            if claim.owned:
                fetched = self._fetch_all([point_for[key] for key in claim.owned], start, end)
                for (key, flight), result in zip(claim.owned.items(), fetched, strict=True):
                    ok = result.series is not None and result.failure is None
                    self._cache.resolve(key, flight, result, store=ok)
                    found[key] = result
        finally:
            # If anything went wrong above, let waiting threads go on with a failure.
            self._cache.abandon(claim.owned, LocationForecast(None, RETRIEVAL_FAILED))
        # Waiting comes last: this thread's own fetches are done, so two threads can never wait
        # for each other.
        for key, flight in claim.waiting.items():
            flight.done.wait()
            found[key] = flight.result
        return [found[key] for key in keys]
