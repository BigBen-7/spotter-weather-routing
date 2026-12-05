"""Open-Meteo Forecast API adapter: batched, paced, bounded concurrency."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable, Sequence
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx

from ..domain.forecast import HOUR, VARIABLES, ForecastSeries, UnknownUnitError, normalise
from ..domain.geo import Point
from .errors import ProviderBadResponse, ProviderError, ProviderRateLimited
from .http import get_with_retry, json_body
from .ratelimit import SlidingWindowLimiter

logger = logging.getLogger(__name__)

PROVIDER = "Open-Meteo"
# The forecast covers today (UTC) plus this many further days.
HORIZON_DAYS = 15
# A request covering more than two weeks is weighted as more than one call.
_UNWEIGHTED_HOURS = 14 * 24

RETRIEVAL_FAILED = "retrieval_failed"
RATE_LIMITED = "rate_limited"


def horizon_end(now: datetime) -> int:
    """Last forecast hour the provider serves, as a UTC epoch."""
    midnight = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return int(midnight.timestamp()) + (HORIZON_DAYS + 1) * 24 * HOUR - HOUR


@dataclass(frozen=True)
class LocationForecast:
    series: ForecastSeries | None
    failure: str | None = None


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
        sleep: Callable[[float], None] = time.sleep,
    ):
        self._client = client
        self._limiter = limiter
        self._url = f"{base_url.rstrip('/')}/v1/forecast"
        self._key = api_key
        self.batch_size = batch_size
        self._max_workers = max_workers
        self._max_wait_s = max_wait_s
        self._sleep = sleep

    def _get(self, params: list[tuple[str, str]], cost: float) -> object:
        if self._key:
            params = [*params, ("apikey", self._key)]

        def reserve() -> None:
            if not self._limiter.acquire(cost, self._max_wait_s):
                raise ProviderRateLimited(PROVIDER, "Weather request budget is exhausted.")

        response = get_with_retry(
            self._client,
            self._url,
            params,
            PROVIDER,
            sleep=self._sleep,
            before_attempt=reserve,
        )
        if response.status_code != 200:
            raise ProviderError(PROVIDER, f"Weather request failed (HTTP {response.status_code}).")
        return json_body(response)

    def timezone_for(self, latitude: float, longitude: float) -> str:
        body = self._get(
            [
                ("latitude", f"{latitude:.4f}"),
                ("longitude", f"{longitude:.4f}"),
                ("timezone", "auto"),
                ("forecast_days", "1"),
            ],
            cost=1,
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
            ("wind_speed_unit", "mph"),
            ("precipitation_unit", "inch"),
            ("timeformat", "unixtime"),
            ("timezone", "GMT"),
            ("start_hour", _hour_param(start)),
            ("end_hour", _hour_param(end)),
        ]
        try:
            body = self._get(params, cost)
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
        return [_parse_location(item) for item in locations]

    def forecasts(self, locations: Sequence[Point], start: int, end: int) -> list[LocationForecast]:
        """One result per requested location, in order. Never drops any."""
        if not locations:
            return []
        batches = [
            locations[i : i + self.batch_size] for i in range(0, len(locations), self.batch_size)
        ]
        with ThreadPoolExecutor(max_workers=self._max_workers) as pool:
            results = pool.map(lambda b: self._fetch_batch(b, start, end), batches)
            return [item for batch in results for item in batch]
