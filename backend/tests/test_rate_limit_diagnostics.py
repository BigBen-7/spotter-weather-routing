"""The sanitized diagnostic logged for an Open-Meteo HTTP 429, and what it must never contain."""

import logging
import re
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import httpx
import pytest

from spotter.providers.errors import ProviderRateLimited
from spotter.providers.http import MAX_RETRY_AFTER_S, log_rate_limit
from spotter.providers.openmeteo import MAX_COOLDOWN_S
from tests.fakes import FakeProviders, geocode_json
from tests.test_providers import END, POINTS, T0, make, replies

LOGGER = "spotter.providers.http"
LINE = re.compile(
    r"Open-Meteo rate limit diagnostic: status=(?P<status>\d+) attempt=(?P<attempt>\d+) "
    r"locations=(?P<locations>\d+) retry_after_raw=(?P<raw>.+?) "
    r"retry_after_parsed_s=(?P<parsed>\S+) retry_after_effective_s=(?P<effective>\S+) "
    r"reason=(?P<reason>.*)$"
)


def diagnostics(caplog) -> list[dict]:
    """The parsed diagnostic lines, one per record. Each record must be a single line."""
    found = []
    for record in caplog.records:
        message = record.getMessage()
        if "rate limit diagnostic" in message:
            assert "\n" not in message and "\r" not in message
            match = LINE.fullmatch(message)
            assert match, message
            found.append(match.groupdict())
    return found


def messages(caplog) -> str:
    """What was logged, without the logger and file names that caplog.text adds."""
    return "\n".join(record.getMessage() for record in caplog.records)


def limited(headers=None, **kwargs):
    return httpx.Response(429, headers=headers or {}, **kwargs)


def one_timezone_call(response, caplog):
    _, weather = make(handler=replies(response))
    with caplog.at_level(logging.DEBUG, logger="spotter"), pytest.raises(ProviderRateLimited):
        weather.timezone_for(40.0, -100.0)
    return diagnostics(caplog)


# --- Retry-After: raw, parsed and effective ---------------------------------------------------


@pytest.mark.parametrize(
    ("header", "parsed", "effective"),
    [
        ("0", "0.0", "0.0"),
        ("30", "30.0", "30.0"),
        ("1.5", "1.5", "1.5"),
        ("899", "899.0", "899.0"),
        ("900", "900.0", "900.0"),  # Open-Meteo's limit is not TomTom's 900 s
        ("901", "901.0", "901.0"),
        ("42177", "42177.0", "42177.0"),  # the value Open-Meteo sent in production
        ("86399", "86399.0", "86399.0"),
        ("86400", "86400.0", "86400.0"),  # exactly at the 24 hour maximum
        ("86401", "86401.0", "86400.0"),  # above it
        ("999999999999", "999999999999.0", "86400.0"),
        ("9" * 400, "inf", "86400.0"),  # too large for a float
    ],
)
def test_numeric_retry_after(caplog, header, parsed, effective):
    [line] = one_timezone_call(limited({"Retry-After": header}), caplog)[:1]
    assert line["raw"] == '"' + header[:64] + '"'
    assert (line["parsed"], line["effective"]) == (parsed, effective)


@pytest.mark.parametrize(
    ("header", "applied"), [("5000", 5000.0), ("42177", 42177.0), ("500000", 86400.0)]
)
def test_the_effective_value_in_the_log_is_the_one_applied(caplog, header, applied):
    _, weather = make(handler=replies(limited({"Retry-After": header})))
    with (
        caplog.at_level(logging.DEBUG, logger="spotter"),
        pytest.raises(ProviderRateLimited) as err,
    ):
        weather.timezone_for(40.0, -100.0)
    [line] = diagnostics(caplog)
    assert float(line["effective"]) == err.value.retry_after_seconds == applied


def test_http_date_retry_after(caplog):
    when = datetime.now(UTC) + timedelta(seconds=120)
    header = format_datetime(when, usegmt=True)
    [line] = one_timezone_call(limited({"Retry-After": header}), caplog)[:1]
    assert line["raw"] == f'"{header}"'
    assert 117 <= float(line["parsed"]) <= 120
    assert line["effective"] == line["parsed"]


def test_http_date_far_in_the_future_is_capped_at_a_day(caplog):
    when = datetime.now(UTC) + timedelta(days=2)
    [line] = one_timezone_call(
        limited({"Retry-After": format_datetime(when, usegmt=True)}), caplog
    )[:1]
    assert float(line["parsed"]) > 172_000
    assert line["effective"] == "86400.0"


def test_an_http_date_hours_away_is_honoured_in_full(caplog):
    when = datetime.now(UTC) + timedelta(hours=11, minutes=42)
    [line] = one_timezone_call(
        limited({"Retry-After": format_datetime(when, usegmt=True)}), caplog
    )[:1]
    assert 42_000 <= float(line["effective"]) <= 42_120
    assert line["effective"] == line["parsed"]


def test_http_date_in_the_past_means_no_wait(caplog):
    when = datetime.now(UTC) - timedelta(minutes=5)
    [line] = one_timezone_call(
        limited({"Retry-After": format_datetime(when, usegmt=True)}), caplog
    )[:1]
    assert (line["parsed"], line["effective"]) == ("0.0", "0.0")


def test_missing_retry_after(caplog):
    [line] = one_timezone_call(limited(), caplog)[:1]
    assert (line["raw"], line["parsed"], line["effective"]) == ("none", "none", "none")


@pytest.mark.parametrize("header", ["soon", "-5", "1e3", "nan", "inf", " ", "Tue, 99 Foo 2026"])
def test_malformed_retry_after_is_logged_but_not_parsed(caplog, header):
    [line] = one_timezone_call(limited({"Retry-After": header}), caplog)[:1]
    assert line["raw"] == '"' + header + '"'
    assert (line["parsed"], line["effective"]) == ("none", "none")


def test_an_empty_retry_after_header(caplog):
    [line] = one_timezone_call(limited({"Retry-After": ""}), caplog)[:1]
    assert (line["raw"], line["parsed"], line["effective"]) == ('""', "none", "none")


# --- The body's reason --------------------------------------------------------------------------

REASON = "Daily API request limit exceeded. Please try again tomorrow."


def test_the_reason_field_is_logged(caplog):
    [line] = one_timezone_call(limited(json={"error": True, "reason": REASON}), caplog)[:1]
    assert line["reason"] == f'"{REASON}"'


@pytest.mark.parametrize(
    "response",
    [
        limited(),
        limited(text="Too Many Requests"),
        limited(text="<html>rate limited</html>"),
        limited(content=b"\xff\xfe\x00"),
        limited(json=["reason"]),
        limited(json="reason"),
        limited(json=None),
        limited(json={"error": True}),
        limited(json={"reason": 429}),
        limited(json={"reason": None}),
        limited(json={"reason": ["a"]}),
        limited(json={"reason": {"x": 1}}),
    ],
)
def test_a_missing_or_malformed_body_gives_no_reason(caplog, response):
    [line] = one_timezone_call(response, caplog)[:1]
    assert line["reason"] == "none"


def test_nothing_but_the_reason_is_taken_from_the_body(caplog):
    body = {"error": True, "reason": "Limit.", "detail": "SECRET-BODY-TEXT", "hourly": [1, 2]}
    one_timezone_call(limited(json=body), caplog)
    assert "SECRET-BODY-TEXT" not in caplog.text
    assert "hourly" not in caplog.text


# --- Sanitization and truncation ---------------------------------------------------------------


def test_a_long_reason_is_cut_to_200_characters(caplog):
    [line] = one_timezone_call(limited(json={"reason": "x" * 5000}), caplog)[:1]
    assert line["reason"] == '"' + "x" * 200 + '"'


def test_a_long_header_is_cut_to_64_characters(caplog):
    [line] = one_timezone_call(limited({"Retry-After": "7" * 500}), caplog)[:1]
    assert line["raw"] == '"' + "7" * 64 + '"'
    assert line["effective"] == "86400.0"


def test_control_characters_and_non_ascii_cannot_forge_or_break_lines(caplog):
    reason = 'line one\nINFO fake: attempt=9 locations=0\r\tcafé "quoted" \\ end \x00'
    [line] = one_timezone_call(limited(json={"reason": reason}), caplog)[:1]
    assert "\n" not in line["reason"] and "\r" not in line["reason"]
    assert "é" not in line["reason"] and "\x00" not in line["reason"]
    assert "caf?" in line["reason"]
    assert r"\"quoted\"" in line["reason"]  # quotes are escaped, so the value stays one field
    # Without a Retry-After the call is tried twice: one single-line record per attempt.
    assert len(diagnostics(caplog)) == 2


def test_a_reason_cannot_smuggle_a_url_key_or_coordinates(caplog):
    reason = (
        "Blocked https://api.open-meteo.com/v1/forecast?latitude=40.1234&longitude=-100.5678"
        "&apikey=om-secret-key and apikey=another-secret, key: abc123 at 40.123456,-100.987654"
    )
    one_timezone_call(limited(json={"reason": reason}), caplog)
    for leaked in (
        "https://",
        "open-meteo.com",
        "latitude=",
        "om-secret-key",
        "another-secret",
        "abc123",
        "40.1234",
        "100.5678",
        "40.123456",
        "100.987654",
    ):
        assert leaked not in caplog.text, leaked


def test_a_header_cannot_smuggle_a_url_or_key(caplog):
    one_timezone_call(limited({"Retry-After": "https://x.test/?apikey=hunter2"}), caplog)
    assert "hunter2" not in caplog.text
    assert "x.test" not in caplog.text


def test_a_retry_after_with_decimals_is_not_mistaken_for_a_coordinate(caplog):
    [line] = one_timezone_call(limited({"Retry-After": "12.500"}), caplog)[:1]
    assert (line["raw"], line["parsed"]) == ('"12.500"', "12.5")


# --- Which requests, and how often -----------------------------------------------------------


def test_a_timezone_lookup_counts_as_one_location(caplog):
    [first, *_] = one_timezone_call(limited({"Retry-After": "30"}), caplog)
    assert (first["status"], first["attempt"], first["locations"]) == ("429", "1", "1")


def test_a_forecast_batch_counts_its_own_locations(caplog):
    _, weather = make(handler=replies(limited({"Retry-After": "30"})))
    with caplog.at_level(logging.DEBUG, logger="spotter"):
        weather.forecasts(POINTS, T0, END)
    lines = diagnostics(caplog)
    assert [line["locations"] for line in lines] == ["3"]  # 30 s is too long to retry


def test_each_batch_reports_its_own_size(caplog):
    _, weather = make(handler=replies(limited({"Retry-After": "30"})), batch_size=2, max_workers=1)
    with caplog.at_level(logging.DEBUG, logger="spotter"):
        weather.forecasts(POINTS, T0, END)
    # The second batch is stopped by the pause the first one started, so it asks for nothing.
    assert [line["locations"] for line in diagnostics(caplog)] == ["2"]


def test_both_attempts_are_recorded_when_there_is_a_retry(caplog):
    handler = replies(limited(), limited({"Retry-After": "2"}))
    _, weather = make(handler=handler)
    with caplog.at_level(logging.DEBUG, logger="spotter"), pytest.raises(ProviderRateLimited):
        weather.timezone_for(40.0, -100.0)
    lines = diagnostics(caplog)
    assert [(line["attempt"], line["raw"]) for line in lines] == [("1", "none"), ("2", '"2"')]
    assert len(handler.seen) == 2


def test_other_failures_and_successes_log_no_diagnostic(caplog):
    for response in (httpx.Response(500), httpx.Response(503, headers={"Retry-After": "5"})):
        _, weather = make(handler=replies(response))
        with caplog.at_level(logging.DEBUG, logger="spotter"):
            weather.forecasts(POINTS, T0, END)
    fake = FakeProviders()
    _, weather = make(fake)
    with caplog.at_level(logging.DEBUG, logger="spotter"):
        weather.forecasts(POINTS, T0, END)
    assert diagnostics(caplog) == []


def test_tomtom_logging_is_unchanged(caplog):
    handler = replies(limited({"Retry-After": "2"}, json={"reason": "TOMTOM-REASON"}))
    tomtom, _ = make(handler=handler)
    with caplog.at_level(logging.DEBUG, logger="spotter"), pytest.raises(ProviderRateLimited):
        tomtom.geocode("x")
    assert diagnostics(caplog) == []
    assert "TOMTOM-REASON" not in caplog.text
    messages = [r.getMessage() for r in caplog.records]
    assert messages == [
        "TomTom attempt 1 failed: provider_rate_limited",
        "TomTom attempt 2 failed: provider_rate_limited",
    ]


# --- Secrets ------------------------------------------------------------


def test_no_key_url_or_coordinates_in_the_log(caplog):
    fake = FakeProviders()
    fake.overrides["weather"] = lambda request: limited(
        {"Retry-After": "30"}, json={"error": True, "reason": REASON}
    )
    _, weather = make(fake, api_key="om-secret-key", batch_size=2)
    with caplog.at_level(logging.DEBUG, logger="spotter"):
        weather.forecasts(POINTS, T0, END)
    assert diagnostics(caplog)
    for leaked in (
        "om-secret-key",
        "apikey",
        "http",
        "open-meteo.com",
        "/v1/forecast",
        "40.0000",
        "41.0000",
        "-100.0000",
        "latitude",
        "longitude",
        "start_hour",
    ):
        assert leaked not in messages(caplog), leaked


# --- Retry and cooldown are untouched ------------------------------------------------------------


@pytest.mark.parametrize(
    ("header", "sleeps", "requests"),
    [("2", [2.0], 2), ("60", [], 1), (None, [5.0], 2), ("soon", [5.0], 2)],
)
def test_retry_behaviour_is_the_same_with_the_diagnostic(header, sleeps, requests):
    waits = []
    handler = replies(limited({} if header is None else {"Retry-After": header}))
    _, weather = make(handler=handler, sleeps=waits)
    with pytest.raises(ProviderRateLimited):
        weather.timezone_for(40.0, -100.0)
    assert (waits, len(handler.seen)) == (sleeps, requests)


def test_the_diagnostic_function_reports_what_it_logged():
    response = limited({"Retry-After": "5000"})
    assert log_rate_limit("Open-Meteo", response, 1, 1) == (5000.0, 900.0)
    assert log_rate_limit("Open-Meteo", limited(), 1, 1) == (None, None)


def test_a_geocode_style_success_after_a_429_still_returns_normally():
    handler = replies(limited({"Retry-After": "1"}), httpx.Response(200, json=geocode_json()))
    tomtom, _ = make(handler=handler, sleeps=[])
    assert tomtom.geocode("x").state_code == "NE"


def test_the_two_maximums_are_a_day_for_open_meteo_and_fifteen_minutes_otherwise():
    assert MAX_COOLDOWN_S == 24 * 3600
    assert MAX_RETRY_AFTER_S == 900
