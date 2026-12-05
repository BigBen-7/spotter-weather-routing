"""One GET with a single bounded retry for transient failures."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable

import httpx

from .errors import ProviderError, ProviderRateLimited, ProviderTimeout

logger = logging.getLogger(__name__)

RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
DEFAULT_RETRY_DELAY_S = 1.0
MAX_RETRY_DELAY_S = 5.0


def _retry_delay(response: httpx.Response | None) -> float:
    if response is not None:
        try:
            return min(max(float(response.headers["Retry-After"]), 0.0), MAX_RETRY_DELAY_S)
        except (KeyError, ValueError):
            pass
    return DEFAULT_RETRY_DELAY_S


def get_with_retry(
    client: httpx.Client,
    url: str,
    params: list[tuple[str, str]],
    provider: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
    before_attempt: Callable[[], None] = lambda: None,
) -> httpx.Response:
    """Return any non-transient response; raise ProviderError otherwise.

    Failures are logged without the URL, which can carry an API key.
    """
    error: ProviderError
    for attempt in (1, 2):
        before_attempt()
        response = None
        try:
            response = client.get(url, params=params)
        except httpx.TimeoutException:
            error = ProviderTimeout(provider, f"{provider} did not respond in time.")
        except httpx.HTTPError:
            error = ProviderError(provider, f"Could not reach {provider}.")
        else:
            if response.status_code not in RETRY_STATUSES:
                return response
            if response.status_code == 429:
                error = ProviderRateLimited(provider, f"{provider} rate limit reached.")
            else:
                error = ProviderError(
                    provider, f"{provider} is unavailable (HTTP {response.status_code})."
                )
        logger.warning("%s attempt %s failed: %s", provider, attempt, error.code)
        if attempt == 1:
            sleep(_retry_delay(response))
    raise error


def json_body(response: httpx.Response) -> object:
    try:
        return response.json()
    except ValueError:
        return None
