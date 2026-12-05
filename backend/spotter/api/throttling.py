"""Per-IP limit on route analyses, which spend shared provider quotas.

Counters live in Django's in-memory cache: one process only, reset on restart.
"""

from __future__ import annotations

import threading

from django.conf import settings
from rest_framework.throttling import SimpleRateThrottle

# DRF reads and then writes the request history; threads must not interleave the two.
_lock = threading.Lock()


class RouteAnalysisThrottle(SimpleRateThrottle):
    """Counts every POST, including invalid ones. Rejected requests are not counted."""

    scope = "route_analyses"

    def get_rate(self) -> str:
        return settings.ROUTE_ANALYSIS_RATE_LIMIT

    def get_cache_key(self, request, view) -> str | None:
        if request.method != "POST":
            return None
        # The client address honours REST_FRAMEWORK["NUM_PROXIES"].
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}

    def allow_request(self, request, view) -> bool:
        with _lock:
            return super().allow_request(request, view)
