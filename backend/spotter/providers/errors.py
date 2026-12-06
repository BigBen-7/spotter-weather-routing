"""Provider failures, each carrying the API error it maps to.

Messages are safe to show to clients: they never include URLs or keys.
"""

from __future__ import annotations


class ProviderError(Exception):
    code = "provider_error"
    status_code = 502

    def __init__(self, provider: str, message: str):
        super().__init__(message)
        self.provider = provider
        self.message = message


class ProviderTimeout(ProviderError):
    code = "provider_timeout"
    status_code = 504


class ProviderRateLimited(ProviderError):
    """The provider's limit, or Spotter's own pacing of calls to it (``local``).

    This is not Spotter's per-client limit on route analyses, which is an HTTP 429 with the
    code ``rate_limited``. ``retry_after_seconds`` is how long to wait, when known.
    """

    code = "provider_rate_limited"
    status_code = 503

    def __init__(
        self,
        provider: str,
        message: str,
        retry_after_seconds: float | None = None,
        *,
        local: bool = False,
    ):
        super().__init__(provider, message)
        self.retry_after_seconds = retry_after_seconds
        self.local = local


class ProviderNotConfigured(ProviderError):
    code = "provider_not_configured"
    status_code = 503


class ProviderBadResponse(ProviderError):
    code = "provider_bad_response"


class NoRouteFound(ProviderError):
    code = "no_truck_route"
    status_code = 422


class LocationNotFound(ProviderError):
    code = "location_not_found"
    status_code = 422
