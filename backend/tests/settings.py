"""Test settings: production defaults with a dummy secret and provider key."""

import os

os.environ.setdefault("DJANGO_SECRET_KEY", "test-only-secret")

from config.settings import *  # noqa: F403

TOMTOM_API_KEY = "test-tomtom-key"
OPEN_METEO_API_KEY = ""
TOMTOM_BASE_URL = "https://api.tomtom.com"
OPEN_METEO_BASE_URL = "https://api.open-meteo.com"
ALLOWED_HOSTS = ["testserver"]
CORS_ALLOWED_ORIGINS = ["http://localhost:3000"]
# Pinned so a developer's own environment cannot change what the tests assert.
ROUTE_ANALYSIS_RATE_LIMIT = "10/min"
# Off, so one test's forecasts are never reused by another. Cache tests turn it on explicitly.
OPEN_METEO_CACHE_TTL_SECONDS = 0
TRUST_CF_CONNECTING_IP = False
REST_FRAMEWORK = {**REST_FRAMEWORK, "NUM_PROXIES": 0}  # noqa: F405
