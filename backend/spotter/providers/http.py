"""One GET with a single bounded retry for transient failures."""

from __future__ import annotations

import json
import logging
import math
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
# The longest Retry-After honoured unless a provider's client allows more. A longer one is
# reported as this, so one odd header cannot hold callers off for hours. TomTom uses this;
# Open-Meteo passes its own, much longer, maximum (see providers/openmeteo.py).
MAX_RETRY_AFTER_S = 900.0

_DELTA_SECONDS = re.compile(r"\d+(\.\d+)?")


def _retry_after_uncapped(value: str | None, now: datetime | None = None) -> float | None:
    """What the header asks for, before any cap. None if missing or unusable."""
    if value is None:
        return None
    text = value.strip()
    if _DELTA_SECONDS.fullmatch(text):
        return float(text)
    try:
        when = parsedate_to_datetime(text)
    except (TypeError, ValueError, IndexError):
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=UTC)
    return max((when - (now or datetime.now(UTC))).total_seconds(), 0.0)


def parse_retry_after(
    value: str | None, *, now: datetime | None = None, cap: float = MAX_RETRY_AFTER_S
) -> float | None:
    """Seconds from a Retry-After header: delta-seconds or an HTTP date, at most ``cap``.

    None if the header is missing or unusable.
    """
    seconds = _retry_after_uncapped(value, now)
    return None if seconds is None else min(seconds, cap)


# --- Diagnostics for a provider's HTTP 429 ------------------------------------------------

_HEADER_LOG_CHARS = 64
_REASON_LOG_CHARS = 200
# Things that must never reach a log, in case a provider repeats them: addresses and keys,
# and for free text also coordinate-like numbers.
_REDACTIONS = (
    (re.compile(r"https?://\S+", re.IGNORECASE), "[url]"),
    (re.compile(r"(?:api[_-]?key|key|token)\s*[=:]\s*\S+", re.IGNORECASE), "[redacted]"),
)
_COORDINATE_LIKE = re.compile(r"-?\d+\.\d{3,}")


def _loggable(value: object, limit: int, *, free_text: bool = False) -> str:
    """A quoted, single-line, printable-ASCII, redacted and truncated rendering, or ``none``."""
    if not isinstance(value, str):
        return "none"
    text = "".join(ch if " " <= ch <= "~" else "?" for ch in value[:1000])
    for pattern, replacement in _REDACTIONS:
        text = pattern.sub(replacement, text)
    if free_text:
        text = _COORDINATE_LIKE.sub("[number]", text)
    return json.dumps(text[:limit])


def _seconds_text(seconds: float | None) -> str:
    if seconds is None:
        return "none"
    return "inf" if math.isinf(seconds) else f"{seconds:.1f}"


def _reason(response: httpx.Response) -> object:
    """The provider's short ``reason`` field, if the body is JSON with one. Nothing else."""
    try:
        body = response.json()
    except ValueError:
        return None
    return body.get("reason") if isinstance(body, dict) else None


def log_rate_limit(
    provider: str,
    response: httpx.Response,
    attempt: int,
    locations: int,
    cap: float = MAX_RETRY_AFTER_S,
) -> tuple[float | None, float | None]:
    """Log one diagnostic line for a 429. Returns (requested seconds, seconds after the cap)."""
    raw = response.headers.get("Retry-After")
    requested = _retry_after_uncapped(raw)
    effective = None if requested is None else min(requested, cap)
    logger.warning(
        "%s rate limit diagnostic: status=%s attempt=%s locations=%s retry_after_raw=%s "
        "retry_after_parsed_s=%s retry_after_effective_s=%s reason=%s",
        provider,
        response.status_code,
        attempt,
        locations,
        _loggable(raw, _HEADER_LOG_CHARS),
        _seconds_text(requested),
        _seconds_text(effective),
        _loggable(_reason(response), _REASON_LOG_CHARS, free_text=True),
    )
    return requested, effective


def get_with_retry(
    client: httpx.Client,
    url: str,
    params: list[tuple[str, str]],
    provider: str,
    *,
    sleep: Callable[[float], None] = time.sleep,
    before_attempt: Callable[[], None] = lambda: None,
    max_retry_wait_s: float = MAX_RETRY_DELAY_S,
    max_retry_after_s: float = MAX_RETRY_AFTER_S,
    diagnose_locations: int | None = None,
) -> httpx.Response:
    """Return any non-transient response; raise ProviderError otherwise.

    A transient failure is retried once. When the provider sends Retry-After, that is how long
    the retry waits; if it asks for more than ``max_retry_wait_s`` there is no retry, because
    asking again sooner would only add to the throttling. Without a usable Retry-After the wait
    is a short fixed one.

    Failures are logged without the URL, which can carry an API key. When ``diagnose_locations``
    is given (the number of locations in the request), a 429 also logs one sanitized diagnostic
    line, which has no effect on the retry. A Retry-After above ``max_retry_after_s`` is
    reported as that; the value on the raised error is the one callers should use.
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
            retry_after = parse_retry_after(
                response.headers.get("Retry-After"), cap=max_retry_after_s
            )
            if response.status_code == 429 and diagnose_locations is not None:
                log_rate_limit(provider, response, attempt, diagnose_locations, max_retry_after_s)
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
