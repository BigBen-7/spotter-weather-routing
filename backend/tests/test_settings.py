"""Production settings behaviour, checked in a fresh interpreter."""

import os
import subprocess
import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parent.parent


def run(code: str, **env: str) -> subprocess.CompletedProcess:
    clean = {"PATH": os.environ["PATH"], **env}
    return subprocess.run(
        [sys.executable, "-c", code], cwd=BACKEND, env=clean, capture_output=True, text=True
    )


def test_production_refuses_to_start_without_a_secret_key():
    result = run("import config.settings")
    assert result.returncode != 0
    assert "DJANGO_SECRET_KEY" in result.stderr


def test_debug_is_off_by_default_and_render_host_is_allowed():
    result = run(
        "import config.settings as s; print(s.DEBUG, s.ALLOWED_HOSTS, s.DATABASES)",
        DJANGO_SECRET_KEY="x",
        DJANGO_ALLOWED_HOSTS="api.example.com",
        RENDER_EXTERNAL_HOSTNAME="spotter.onrender.com",
    )
    assert result.stdout.strip() == "False ['api.example.com', 'spotter.onrender.com'] {}"


def test_rate_limit_defaults():
    result = run(
        "import config.settings as s; "
        "print(s.ROUTE_ANALYSIS_RATE_LIMIT, s.REST_FRAMEWORK['NUM_PROXIES'])",
        DJANGO_SECRET_KEY="x",
    )
    assert result.stdout.strip() == "10/min 0"


@pytest.mark.parametrize(
    ("env", "trusted"),
    [
        ({}, False),
        ({"RENDER_EXTERNAL_HOSTNAME": "spotter.onrender.com"}, True),
        (
            {"RENDER_EXTERNAL_HOSTNAME": "spotter.onrender.com", "TRUST_CF_CONNECTING_IP": "false"},
            False,
        ),
    ],
)
def test_cloudflare_client_header_is_trusted_only_on_render_by_default(env, trusted):
    result = run(
        "import config.settings as s; print(s.TRUST_CF_CONNECTING_IP)",
        DJANGO_SECRET_KEY="x",
        **env,
    )
    assert result.stdout.strip() == str(trusted)


def test_local_debug_needs_no_secret():
    result = run("import config.settings as s; print(s.DEBUG)", DJANGO_DEBUG="true")
    assert result.stdout.strip() == "True"


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("ROUTE_ANALYSIS_RATE_LIMIT", "ten per minute"),
        ("ROUTE_ANALYSIS_RATE_LIMIT", "0/min"),
        ("TRUSTED_PROXY_COUNT", "-1"),
        ("OPEN_METEO_CACHE_TTL_SECONDS", "-1"),
        ("OPEN_METEO_CACHE_TTL_SECONDS", "86400"),
        ("OPEN_METEO_CACHE_MAX_ENTRIES", "-5"),
        ("OPEN_METEO_CACHE_MAX_ENTRIES", "1000000"),
        ("OPEN_METEO_MAX_RETRY_WAIT_SECONDS", "-1"),
        ("OPEN_METEO_MAX_RETRY_WAIT_SECONDS", "600"),
    ],
)
def test_bad_rate_limit_settings_stop_startup(name, value):
    result = run("import config.settings", DJANGO_SECRET_KEY="x", **{name: value})
    assert result.returncode != 0
    assert name in result.stderr


def test_open_meteo_cache_and_retry_defaults():
    result = run(
        "import config.settings as s; "
        "print(s.OPEN_METEO_CACHE_TTL_SECONDS, s.OPEN_METEO_CACHE_MAX_ENTRIES, "
        "s.OPEN_METEO_MAX_RETRY_WAIT_SECONDS)",
        DJANGO_SECRET_KEY="x",
    )
    assert result.stdout.strip() == "600.0 400 10.0"


def test_the_cache_can_be_switched_off():
    result = run(
        "import config.settings as s; print(s.OPEN_METEO_CACHE_TTL_SECONDS)",
        DJANGO_SECRET_KEY="x",
        OPEN_METEO_CACHE_TTL_SECONDS="0",
    )
    assert result.stdout.strip() == "0.0"
