"""How a transient failure is retried, and how a provider's Retry-After is treated."""

import logging
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime

import httpx
import pytest

from spotter.providers.errors import ProviderError, ProviderRateLimited
from spotter.providers.http import MAX_RETRY_AFTER_S, get_with_retry, parse_retry_after
from tests.fakes import geocode_json
from tests.test_providers import make, replies

NOW = datetime(2026, 12, 6, 10, 32, 0, tzinfo=UTC)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        ("0", 0.0),
        ("2", 2.0),
        ("  30 ", 30.0),
        ("1.5", 1.5),
        ("900", 900.0),
        ("86400", MAX_RETRY_AFTER_S),  # a day is reported as the cap
        (format_datetime(NOW + timedelta(seconds=45), usegmt=True), 45.0),
        (format_datetime(NOW - timedelta(seconds=45), usegmt=True), 0.0),  # already passed
        (format_datetime(NOW + timedelta(days=3), usegmt=True), MAX_RETRY_AFTER_S),
        ("Sun, 06 Dec 2026 10:32:45 -0000", 45.0),  # a date with no zone is UTC
        (None, None),
        ("", None),
        ("soon", None),
        ("-5", None),
        ("nan", None),
        ("inf", None),
        ("1e3", None),
        ("Tue, 99 Foo 2026 99:99:99 GMT", None),
    ],
)
def test_parse_retry_after(value, expected):
    assert parse_retry_after(value, now=NOW) == expected


def run(response, *, max_retry_wait_s=5.0, then=None):
    """One call through the helper. Returns (outcome, sleeps, requests)."""
    sleeps = []
    handler = replies(response, then) if then else replies(response)
    http = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        outcome = get_with_retry(
            http,
            "https://example.test/x?key=secret",
            [("key", "secret")],
            "Test",
            sleep=sleeps.append,
            max_retry_wait_s=max_retry_wait_s,
        )
    except ProviderError as exc:
        outcome = exc
    return outcome, sleeps, handler.seen


def test_retry_after_seconds_is_waited_then_one_retry_is_made():
    outcome, sleeps, seen = run(
        httpx.Response(429, headers={"Retry-After": "3"}), then=httpx.Response(200)
    )
    assert outcome.status_code == 200
    assert sleeps == [3.0]
    assert len(seen) == 2


def test_retry_after_http_date_is_waited():
    when = format_datetime(datetime.now(UTC) + timedelta(seconds=4), usegmt=True)
    _, sleeps, seen = run(httpx.Response(429, headers={"Retry-After": when}))
    assert len(sleeps) == 1
    assert 2.0 <= sleeps[0] <= 4.0  # HTTP dates have whole-second precision
    assert len(seen) == 2


def test_a_longer_cooldown_than_the_budget_is_not_retried():
    outcome, sleeps, seen = run(httpx.Response(429, headers={"Retry-After": "60"}))
    assert isinstance(outcome, ProviderRateLimited)
    assert outcome.retry_after_seconds == 60.0
    assert sleeps == []  # it did not wait, and did not ask again
    assert len(seen) == 1


def test_the_budget_is_configurable():
    response = httpx.Response(429, headers={"Retry-After": "8"})
    assert len(run(response)[2]) == 1
    assert run(response, max_retry_wait_s=10)[1] == [8.0]


def test_an_enormous_retry_after_is_reported_capped():
    outcome, _, _ = run(httpx.Response(429, headers={"Retry-After": "999999"}))
    assert outcome.retry_after_seconds == MAX_RETRY_AFTER_S


@pytest.mark.parametrize("header", [None, "soon", "", "-1", "1e3"])
def test_429_without_a_usable_header_waits_a_bounded_fallback(header):
    headers = {} if header is None else {"Retry-After": header}
    outcome, sleeps, seen = run(httpx.Response(429, headers=headers))
    assert isinstance(outcome, ProviderRateLimited)
    assert outcome.retry_after_seconds is None
    assert sleeps == [5.0]
    assert len(seen) == 2


def test_the_fallback_never_exceeds_the_budget():
    assert run(httpx.Response(429), max_retry_wait_s=2.0)[1] == [2.0]


def test_other_transient_failures_keep_the_short_delay():
    assert run(httpx.Response(502))[1] == [1.0]
    assert run(httpx.ReadTimeout("slow"))[1] == [1.0]


def test_retry_after_on_a_503_is_honoured_too():
    assert run(httpx.Response(503, headers={"Retry-After": "2"}))[1] == [2.0]
    outcome, sleeps, seen = run(httpx.Response(503, headers={"Retry-After": "120"}))
    assert not isinstance(outcome, ProviderRateLimited)
    assert (sleeps, len(seen)) == ([], 1)


def test_a_zero_retry_after_retries_at_once():
    assert run(httpx.Response(429, headers={"Retry-After": "0"}))[1] == [0.0]


def test_giving_up_is_logged_without_the_url_or_key(caplog):
    with caplog.at_level(logging.DEBUG, logger="spotter"):
        run(httpx.Response(429, headers={"Retry-After": "60"}))
    assert "not retrying" in caplog.text
    assert "secret" not in caplog.text
    assert "example.test" not in caplog.text


def test_the_helper_is_used_by_tomtom_with_the_default_budget():
    handler = replies(
        httpx.Response(429, headers={"Retry-After": "2"}), httpx.Response(200, json=geocode_json())
    )
    sleeps = []
    tomtom, _ = make(handler=handler, sleeps=sleeps)
    assert tomtom.geocode("x").state_code == "NE"
    assert sleeps == [2.0]


def test_the_cap_can_be_raised_for_one_provider_and_defaults_to_fifteen_minutes():
    assert parse_retry_after("42177", now=NOW) == MAX_RETRY_AFTER_S
    assert parse_retry_after("42177", now=NOW, cap=86_400) == 42_177.0
    assert parse_retry_after("999999", now=NOW, cap=86_400) == 86_400.0
    when = format_datetime(NOW + timedelta(hours=11, minutes=42), usegmt=True)
    assert parse_retry_after(when, now=NOW, cap=86_400) == 42_120.0
    assert parse_retry_after(when, now=NOW) == MAX_RETRY_AFTER_S
    assert parse_retry_after("soon", now=NOW, cap=86_400) is None
    assert parse_retry_after(None, now=NOW, cap=86_400) is None


def test_tomtom_keeps_its_900_second_cap_and_does_not_retry_a_long_wait():
    handler = replies(httpx.Response(429, headers={"Retry-After": "42177"}))
    sleeps = []
    tomtom, _ = make(handler=handler, sleeps=sleeps)
    with pytest.raises(ProviderRateLimited) as error:
        tomtom.geocode("x")
    assert error.value.retry_after_seconds == MAX_RETRY_AFTER_S == 900.0
    assert (sleeps, len(handler.seen)) == ([], 1)
