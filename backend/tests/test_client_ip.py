"""Which address a route analysis is counted against."""

import logging

import pytest
from django.utils.crypto import salted_hmac
from rest_framework.request import Request
from rest_framework.test import APIClient, APIRequestFactory

from spotter.api.client_ip import client_ip, parse_ip
from spotter.api.throttling import RouteAnalysisThrottle

URL = "/api/v1/route-analyses"
SOCKET = "127.0.0.1"


def make_request(**meta):
    return Request(APIRequestFactory().post(URL, **{"REMOTE_ADDR": SOCKET, **meta}))


def key(**meta):
    return RouteAnalysisThrottle().get_cache_key(make_request(**meta), None)


def post(api, **meta):
    return api.post(URL, {}, format="json", **{"REMOTE_ADDR": SOCKET, **meta})


def digest(value):
    return salted_hmac("spotter.client-ip", value, algorithm="sha256").hexdigest()[:12]


@pytest.fixture
def api():
    return APIClient()


@pytest.fixture
def trusted(settings):
    settings.TRUST_CF_CONNECTING_IP = True


@pytest.fixture
def log(caplog):
    caplog.set_level(logging.INFO, logger="spotter.api.client_ip")
    return caplog


@pytest.mark.parametrize(
    ("header", "expected"),
    [
        ("203.0.113.7", "203.0.113.7"),
        ("2001:db8::7", "2001:db8::7"),
        ("2001:0DB8:0000:0000:0000:0000:0000:0007", "2001:db8::7"),
    ],
)
def test_valid_header_identifies_the_client(trusted, log, header, expected):
    assert client_ip(make_request(HTTP_CF_CONNECTING_IP=header)) == expected
    (record,) = log.records
    assert record.levelno == logging.INFO
    assert f"source=cf-connecting-ip id={digest(expected)} fallback=no" in record.message
    assert "cf_connecting_ip=valid" in record.message
    assert "remote_addr=loopback" in record.message


def test_missing_header_falls_back_and_says_so(trusted, log):
    assert client_ip(make_request(REMOTE_ADDR="203.0.113.9")) == "203.0.113.9"
    (record,) = log.records
    assert record.levelno == logging.WARNING
    assert "trusted client-IP header unavailable" in record.message
    assert "source=remote-addr" in record.message
    assert "fallback=yes cf_connecting_ip=missing cf_id=-" in record.message


@pytest.mark.parametrize(
    "header",
    [
        "",
        "unknown",
        "203.0.113.7, 198.51.100.1",
        "203.0.113.7,198.51.100.1",
        "203.0.113.7,",
        " 203.0.113.7",
        "203.0.113.7:443",
        "203.0.113.0/24",
        "203.0.113.256",
        "[2001:db8::7]",
        "fe80::1%eth0",
    ],
)
def test_unusable_header_falls_back_to_the_socket_address(trusted, log, header):
    assert parse_ip(header) is None
    assert client_ip(make_request(HTTP_CF_CONNECTING_IP=header)) == SOCKET
    (record,) = log.records
    assert record.levelno == logging.WARNING
    assert "cf_connecting_ip=invalid" in record.message


@pytest.mark.parametrize(
    ("remote", "kind"),
    [("127.0.0.1", "loopback"), ("10.1.2.3", "private"), ("8.8.8.8", "public"), ("", "unknown")],
)
def test_socket_address_is_logged_only_by_kind(log, remote, kind):
    assert client_ip(make_request(REMOTE_ADDR=remote)) == remote
    assert f"remote_addr={kind} " in log.records[0].message


def test_header_is_not_used_unless_trusted(log):
    assert client_ip(make_request(HTTP_CF_CONNECTING_IP="203.0.113.7")) == SOCKET
    (record,) = log.records
    # Still reported, so the header can be observed before it is trusted.
    assert record.levelno == logging.INFO
    assert f"cf_connecting_ip=valid cf_id={digest('203.0.113.7')}" in record.message
    assert "unavailable" not in record.message


def test_forwarded_for_cannot_override_the_header(trusted):
    request = make_request(
        HTTP_CF_CONNECTING_IP="203.0.113.7",
        HTTP_X_FORWARDED_FOR="198.51.100.1, 198.51.100.2",
    )
    assert client_ip(request) == "203.0.113.7"


@pytest.mark.parametrize("header", [None, "garbage"])
def test_forwarded_for_is_not_a_fallback(trusted, header):
    meta = {"HTTP_X_FORWARDED_FOR": "198.51.100.1"}
    if header is not None:
        meta["HTTP_CF_CONNECTING_IP"] = header
    assert client_ip(make_request(**meta)) == SOCKET


def test_log_holds_no_addresses_and_only_plain_correlation_ids(trusted, log):
    client_ip(
        make_request(
            HTTP_CF_CONNECTING_IP="203.0.113.7",
            HTTP_X_FORWARDED_FOR="198.51.100.1, 198.51.100.2",
            HTTP_CF_RAY="8f1a2b3c4d5e6f70-AMS",
            HTTP_RNDR_ID="spoofed\nclient_identity source=x",
        )
    )
    (record,) = log.records
    for address in ("203.0.113.7", "198.51.100.1", "198.51.100.2", SOCKET):
        assert address not in record.message
    assert "x_forwarded_for_entries=2 cf_ray=8f1a2b3c4d5e6f70-AMS rndr_id=-" in record.message
    assert "\n" not in record.message


def test_different_clients_get_different_throttle_keys(trusted):
    first = key(HTTP_CF_CONNECTING_IP="203.0.113.7")
    second = key(HTTP_CF_CONNECTING_IP="203.0.113.8")
    six = key(HTTP_CF_CONNECTING_IP="2001:db8::7")
    assert len({first, second, six}) == 3


def test_ten_per_minute_for_each_client_behind_one_socket_address(trusted, api):
    first = {"HTTP_CF_CONNECTING_IP": "203.0.113.7"}
    statuses = [
        post(api, **first, HTTP_X_FORWARDED_FOR=f"198.51.100.{n}").status_code for n in range(11)
    ]
    assert statuses == [400] * 10 + [429]
    assert post(api, HTTP_CF_CONNECTING_IP="203.0.113.8").status_code == 400


def test_responses_reveal_no_client_details(trusted, api):
    response = post(api, HTTP_CF_CONNECTING_IP="203.0.113.7")
    exposed = response.content.decode() + str(dict(response.headers))
    assert "203.0.113.7" not in exposed
    assert digest("203.0.113.7") not in exposed
