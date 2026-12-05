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
