"""Which address the rate limit counts a request against.

Render serves public traffic through Cloudflare, which names the connecting client in
CF-Connecting-IP. The header is used only when ``TRUST_CF_CONNECTING_IP`` says the proxy in
front overwrites it; otherwise, or when it is unusable, the socket address is used.
X-Forwarded-For is never used, because a caller can put anything in it.

Logs carry keyed hashes of addresses, never the addresses themselves.
"""

from __future__ import annotations

import ipaddress
import logging
import re

from django.conf import settings
from django.utils.crypto import salted_hmac

logger = logging.getLogger(__name__)

CF_SOURCE = "cf-connecting-ip"
SOCKET_SOURCE = "remote-addr"
# Correlation headers are caller-influenced, so only plain identifiers are logged.
_CORRELATION_ID = re.compile(r"[A-Za-z0-9-]{1,64}")


def parse_ip(value: str | None) -> str | None:
    """The canonical form of exactly one IPv4 or IPv6 address, otherwise None."""
    if not value or "%" in value:  # an IPv6 zone id is free text
        return None
    try:
        return ipaddress.ip_address(value).compressed
    except ValueError:
        return None


def client_ip(request) -> str:
    """The identity to rate limit, logging how it was chosen."""
    header = request.META.get("HTTP_CF_CONNECTING_IP")
    named = parse_ip(header)
    remote = request.META.get("REMOTE_ADDR", "")
    trusted = settings.TRUST_CF_CONNECTING_IP

    if trusted and named:
        source, identity = CF_SOURCE, named
    else:
        source, identity = SOCKET_SOURCE, parse_ip(remote) or remote

    unavailable = trusted and not named
    forwarded = request.META.get("HTTP_X_FORWARDED_FOR")
    logger.log(
        logging.WARNING if unavailable else logging.INFO,
        "client_identity%s source=%s id=%s fallback=%s cf_connecting_ip=%s cf_id=%s "
        "remote_addr=%s x_forwarded_for_entries=%d cf_ray=%s rndr_id=%s",
        " trusted client-IP header unavailable" if unavailable else "",
        source,
        _digest(identity),
        "yes" if source == SOCKET_SOURCE else "no",
        "valid" if named else "missing" if header is None else "invalid",
        _digest(named) if named else "-",
        _kind(remote),
        len(forwarded.split(",")) if forwarded else 0,
        _correlation_id(request, "HTTP_CF_RAY"),
        _correlation_id(request, "HTTP_RNDR_ID"),
    )
    return identity


def _digest(value: str) -> str:
    # Keyed with SECRET_KEY: a plain hash of an IPv4 address is easy to reverse.
    return salted_hmac("spotter.client-ip", value, algorithm="sha256").hexdigest()[:12]


def _kind(value: str) -> str:
    parsed = parse_ip(value)
    if parsed is None:
        return "unknown"
    address = ipaddress.ip_address(parsed)
    if address.is_loopback:
        return "loopback"
    return "private" if address.is_private else "public"


def _correlation_id(request, name: str) -> str:
    value = request.META.get(name, "")
    return value if _CORRELATION_ID.fullmatch(value) else "-"
