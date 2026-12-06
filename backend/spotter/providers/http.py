"""One GET with a single bounded retry for transient failures."""

from __future__ import annotations

import logging
import re
import time
from collections.abc import Callable
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime

import httpx

from .errors import ProviderError, ProviderRateLimited, ProviderTimeout

logger = logging.getLogger(__name__)

RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
# The pause before the retry when the provider names none.
DEFAULT_RETRY_DELAY_S = 1.0
RATE_LIMIT_RETRY_DELAY_S = 5.0
# The longest pause Spotter will wait before a retry, unless the caller allows more. A longer
# request from the provider means the retry is not made.
MAX_RETRY_DELAY_S = 5.0
# A Retry-After longer than this is reported as this, so one odd header cannot hold callers off
# for hours.
MAX_RETRY_AFTER_S = 900.0

_DELTA_SECONDS = re.compile(r"\d+(\.\d+)?")


def parse_retry_after(value: str | None, *, now: datetime | None = None) -> float | None:
    """Seconds from a Retry-After header: delta-seconds or an HTTP date. None if unusable."""
    if value is None:
        return None
    text = value.strip()
    if _DELTA_SECONDS.fullmatch(text):
        return min(float(text), MAX_RETRY_AFTER_S)
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    seconds = (when - (now or datetime.now(UTC))).total_seconds()
    return min(max(seconds, 0.0), MAX_RETRY_AFTER_S)


def get_with_retry(
    client: httpx.Client,
    url: str,
    params: list[tuple[str, str]],
    provider: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
    before_attempt: Callable[[], None] = lambda: None,
    max_retry_wait_s: float = MAX_RETRY_DELAY_S,
) -> httpx.Response:
    """Return any non-transient response; raise ProviderError otherwise.

    A transient failure is retried once. When the provider sends Retry-After, that is how long
    the retry waits; if it asks for more than ``max_retry_wait_s`` there is no retry, because
    asking again sooner would only add to the throttling. Without a usable Retry-After the wait
    is a short fixed one.

    Failures are logged without the URL, which can carry an API key.
    """
    error: ProviderError
    for attempt in (1, 2):
        before_attempt()
        response = None
        retry_after = None
        try:
            response = client.get(url, params=params)
        except httpx.TimeoutException:
            error = ProviderTimeout(provider, f"{provider} did not respond in time.")
        except httpx.HTTPError:
            error = ProviderError(provider, f"Could not reach {provider}.")
        else:
            if response.status_code not in RETRY_STATUSES:
                return response
            retry_after = parse_retry_after(response.headers.get("Retry-After"))
            if response.status_code == 429:
                error = ProviderRateLimited(
                    provider, f"{provider} rate limit reached.", retry_after
                )
            else:
                error = ProviderError(
                    provider, f"{provider} is unavailable (HTTP {response.status_code})."
                )
        logger.warning("%s attempt %s failed: %s", provider, attempt, error.code)
        if attempt == 1:
            if retry_after is not None:
                delay = retry_after
            elif response is not None and response.status_code == 429:
                delay = min(RATE_LIMIT_RETRY_DELAY_S, max_retry_wait_s)
            else:
                delay = min(DEFAULT_RETRY_DELAY_S, max_retry_wait_s)
            if delay > max_retry_wait_s:
                logger.warning(
                    "%s asked for a wait of %.0f s; not retrying within this request",
                    provider,
                    delay,
                )
                break
            sleep(delay)
    raise error


def json_body(response: httpx.Response) -> object:
    try:
        return response.json()
    except ValueError:
        return None
