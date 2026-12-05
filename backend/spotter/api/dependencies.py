"""Construct provider clients from settings."""

from __future__ import annotations

import functools

import httpx
from django.conf import settings

from ..providers.openmeteo import OpenMeteoClient
from ..providers.ratelimit import SlidingWindowLimiter
from ..providers.tomtom import TomTomClient


@functools.cache
def http_client() -> httpx.Client:
    return httpx.Client(timeout=settings.PROVIDER_TIMEOUT_SECONDS)


@functools.cache
def weather_limiter() -> SlidingWindowLimiter:
    """Shared by every request in the process."""
    return SlidingWindowLimiter(
        [
            (settings.OPEN_METEO_CALLS_PER_MINUTE, 60),
            (settings.OPEN_METEO_CALLS_PER_HOUR, 3600),
            (settings.OPEN_METEO_CALLS_PER_DAY, 86400),
        ]
    )


def tomtom_client() -> TomTomClient:
    return TomTomClient(
        settings.TOMTOM_API_KEY,
        http_client(),
        base_url=settings.TOMTOM_BASE_URL,
        min_confidence=settings.GEOCODE_MIN_CONFIDENCE,
    )


def openmeteo_client() -> OpenMeteoClient:
    return OpenMeteoClient(
        http_client(),
        weather_limiter(),
        base_url=settings.OPEN_METEO_BASE_URL,
        api_key=settings.OPEN_METEO_API_KEY,
        max_wait_s=settings.OPEN_METEO_MAX_WAIT_SECONDS,
    )
