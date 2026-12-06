"""Settings. Everything environment-specific comes from environment variables.

There is deliberately no database, authentication or session machinery.
"""

import os
import re
from pathlib import Path

from django.core.exceptions import ImproperlyConfigured

BASE_DIR = Path(__file__).resolve().parent.parent


def env_bool(name: str, default: bool = False) -> bool:
    value = os.environ.get(name)
    return default if value is None else value.strip().lower() in {"1", "true", "yes", "on"}


def env_list(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.environ.get(name, default).split(",") if item.strip()]


DEBUG = env_bool("DJANGO_DEBUG")

SECRET_KEY = os.environ.get("DJANGO_SECRET_KEY", "")
if not SECRET_KEY:
    if not DEBUG:
        raise ImproperlyConfigured("Set DJANGO_SECRET_KEY (or DJANGO_DEBUG=true locally).")
    SECRET_KEY = "insecure-local-development-key"

ALLOWED_HOSTS = env_list("DJANGO_ALLOWED_HOSTS", "localhost,127.0.0.1")
if os.environ.get("RENDER_EXTERNAL_HOSTNAME"):
    ALLOWED_HOSTS.append(os.environ["RENDER_EXTERNAL_HOSTNAME"])

INSTALLED_APPS = ["corsheaders", "rest_framework", "spotter"]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.gzip.GZipMiddleware",
    "corsheaders.middleware.CorsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
DATABASES: dict = {}
TEMPLATES: list = []

USE_TZ = True
TIME_ZONE = "UTC"
USE_I18N = False

# The Next.js development server by default. No credentials are used.
CORS_ALLOWED_ORIGINS = env_list("CORS_ALLOWED_ORIGINS", "http://localhost:3000")
CORS_URLS_REGEX = r"^/api/.*$"

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_CONTENT_TYPE_NOSNIFF = True
if not DEBUG:
    SECURE_HSTS_SECONDS = 3600

DATA_UPLOAD_MAX_MEMORY_SIZE = 64 * 1024

# Per client IP, on route analyses only. For example "10/min" or "100/day".
ROUTE_ANALYSIS_RATE_LIMIT = os.environ.get("ROUTE_ANALYSIS_RATE_LIMIT", "10/min")
if not re.fullmatch(r"[1-9][0-9]*/[smhd][a-z]*", ROUTE_ANALYSIS_RATE_LIMIT):
    raise ImproperlyConfigured("ROUTE_ANALYSIS_RATE_LIMIT must look like '10/min'.")

# Whether CF-Connecting-IP identifies the client for the rate limit. On by default on Render,
# where public traffic passes through Cloudflare, which sets the header and refuses requests
# that already carry it. Off elsewhere: without such a proxy a caller could choose it.
TRUST_CF_CONNECTING_IP = env_bool(
    "TRUST_CF_CONNECTING_IP", default=bool(os.environ.get("RENDER_EXTERNAL_HOSTNAME"))
)

# DRF's proxy setting. The rate limit no longer reads it: see spotter/api/client_ip.py.
TRUSTED_PROXY_COUNT = int(os.environ.get("TRUSTED_PROXY_COUNT", "0"))
if TRUSTED_PROXY_COUNT < 0:
    raise ImproperlyConfigured("TRUSTED_PROXY_COUNT cannot be negative.")

# Holds the rate-limit counters. In process memory, like the weather pacing.
CACHES = {
    "default": {
        "BACKEND": "django.core.cache.backends.locmem.LocMemCache",
        "OPTIONS": {"MAX_ENTRIES": 10_000},
    }
}

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": [],
    "UNAUTHENTICATED_USER": None,
    "NUM_PROXIES": TRUSTED_PROXY_COUNT,
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "EXCEPTION_HANDLER": "spotter.api.errors.api_exception_handler",
}

TOMTOM_API_KEY = os.environ.get("TOMTOM_API_KEY", "")
TOMTOM_BASE_URL = os.environ.get("TOMTOM_BASE_URL", "https://api.tomtom.com")
GEOCODE_MIN_CONFIDENCE = float(os.environ.get("GEOCODE_MIN_CONFIDENCE", "0.6"))

OPEN_METEO_BASE_URL = os.environ.get("OPEN_METEO_BASE_URL", "https://api.open-meteo.com")
OPEN_METEO_API_KEY = os.environ.get("OPEN_METEO_API_KEY", "")
# Kept below the published free-tier limits (600 / 5,000 / 10,000).
OPEN_METEO_CALLS_PER_MINUTE = int(os.environ.get("OPEN_METEO_CALLS_PER_MINUTE", "550"))
OPEN_METEO_CALLS_PER_HOUR = int(os.environ.get("OPEN_METEO_CALLS_PER_HOUR", "4800"))
OPEN_METEO_CALLS_PER_DAY = int(os.environ.get("OPEN_METEO_CALLS_PER_DAY", "9500"))
OPEN_METEO_MAX_WAIT_SECONDS = float(os.environ.get("OPEN_METEO_MAX_WAIT_SECONDS", "90"))
# The longest pause before retrying a failed Open-Meteo call. If it asks for a longer wait
# (Retry-After), the call is not retried within the request.
OPEN_METEO_MAX_RETRY_WAIT_SECONDS = float(os.environ.get("OPEN_METEO_MAX_RETRY_WAIT_SECONDS", "10"))
# Successfully retrieved forecasts are reused for this long, in memory, per process. A forecast
# is kept per location and hour range. 0 turns the cache off.
OPEN_METEO_CACHE_TTL_SECONDS = float(os.environ.get("OPEN_METEO_CACHE_TTL_SECONDS", "600"))
OPEN_METEO_CACHE_MAX_ENTRIES = int(os.environ.get("OPEN_METEO_CACHE_MAX_ENTRIES", "400"))
for _name, _value, _high in (
    ("OPEN_METEO_MAX_RETRY_WAIT_SECONDS", OPEN_METEO_MAX_RETRY_WAIT_SECONDS, 60),
    ("OPEN_METEO_CACHE_TTL_SECONDS", OPEN_METEO_CACHE_TTL_SECONDS, 3600),
    ("OPEN_METEO_CACHE_MAX_ENTRIES", OPEN_METEO_CACHE_MAX_ENTRIES, 5000),
):
    if not 0 <= _value <= _high:
        raise ImproperlyConfigured(f"{_name} must be between 0 and {_high}.")

PROVIDER_TIMEOUT_SECONDS = float(os.environ.get("PROVIDER_TIMEOUT_SECONDS", "20"))

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
    # httpx logs full request URLs at INFO, which would expose API keys.
    "loggers": {"httpx": {"level": "WARNING"}, "httpcore": {"level": "WARNING"}},
}
