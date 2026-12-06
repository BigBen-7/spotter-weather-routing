# Testing

The suite needs no network, API keys or database. Provider traffic is faked at the HTTP
transport (`httpx.MockTransport`), so adapters, services and views all run as in production.

```bash
cd backend
.venv/bin/pytest
.venv/bin/pytest --cov
.venv/bin/ruff check .
.venv/bin/ruff format --check .
```

## Results (2026-12-06, Python 3.13.3, macOS)

- **566 passed, 0 failed, 0 skipped.** Warnings are treated as errors.
- Coverage (statements and branches): **99%**. `domain/`, `providers/openmeteo.py`,
  `providers/http.py`, `providers/ratelimit.py`, `services/analysis.py`, `api/client_ip.py` and `api/throttling.py`
  are at 100%.
  Some of `config/settings.py` runs only in subprocess tests, which coverage does not measure,
  and `config/wsgi.py` is only exercised by running the server.
- `ruff check` and `ruff format --check`: clean.
- `manage.py check`: no issues. `pip check`: no broken requirements.
- `manage.py check --deploy`: four expected warnings (see [limitations](limitations.md)).
- No static type checker is configured.

| File | Tests | Covers |
|---|---:|---|
| `test_risk.py` | 93 | Every threshold below, at and above; cargo rules; combination; missing data |
| `test_checkpoints_and_eta.py` | 44 | Intervals, ends, short routes, stretches, multi-section ETA, bad timing |
| `test_forecast_and_time.py` | 37 | Units, timestamp alignment, heatmap hours, DST, geographic scope |
| `test_metrics_and_ranking.py` | 18 | Risk miles, buckets, average, each ranking criterion, ties |
| `test_providers.py` | 73 | Requests, parsing, failures, retry, rate limiting, partial data |
| `test_retry_after.py` | 36 | `Retry-After` as seconds and as a date, bounded fallback, no retry for a long wait, no URL or key in logs; a per-provider maximum (24 h for Open-Meteo, TomTom keeps 900 s) |
| `test_rate_limit_diagnostics.py` | 62 | The sanitized Open-Meteo 429 log line: raw, parsed and effective `Retry-After` (42,177 s kept, above 24 h capped), the body's `reason`, truncation, redaction, location counts, TomTom unchanged |
| `test_forecast_cache.py` | 46 | Forecast cache: hits, misses, key differences, expiry, retrieval time, failures not stored, provider cooldown for the full time asked (42,177 s) and no calls during it, a day at most, the 60 s fallback for a missing or malformed header, capacity, concurrent requests |
| `test_api.py` | 112 | End-to-end workflow, eligibility, validation, errors, CORS, rate limit, no database; cache reuse and provider limits through the API (a 42,177 s limit reported identically in body and header and later requests rejected locally; a day at most; TomTom 900 s) |
| `test_client_ip.py` | 27 | Client address choice, forged headers, throttle keys, what is logged |
| `test_settings.py` | 18 | Production settings and rate-limit configuration in a fresh interpreter |

## Other checks run

- **Gunicorn, production settings, locally:** health 200; invalid weight 400; no TomTom key
  503 `provider_not_configured`; unknown path JSON 404; disallowed host 400.
- **Live Open-Meteo, through the real adapter:** time zones for Chicago and Phoenix; 150
  locations in two batches with no failures or nulls; the computed horizon hour accepted.
  A separate request confirmed inch and `mp/h` units and an HTTP 400 beyond the range.
- **Performance, synthetic data:** three 2,800-mile routes with 40,000 points each took about
  3 s of processing at 10-mile spacing, excluding provider latency.

## Live on Render (2026-12-06)

- **Deployment:** health 200 with `routing_configured: true`; Python 3.13.5; one gunicorn
  worker, eight threads.
- **One analysis, commit `e8b8d89`:** HTTP 200 in about 5 s; three TomTom truck routes; full
  weather coverage; 49 heatmap hours.
- **Client address, before the change:** the socket address of public requests was loopback,
  so all clients using it would share one limit.
- **Client address, commit `ca4fb12`,** from one machine with empty (invalid) payloads:
  - ten requests returned 400 and the next two 429 with `Retry-After`, although most carried
    different forged `X-Forwarded-For` values and one a forged `CF_Connecting_IP`;
  - the logged requests all had `source=cf-connecting-ip`, `fallback=no` and the same hash;
  - requests sending their own `CF-Connecting-IP` got `403 error code: 1000` from Cloudflare
    and did not reach the app.
- IPv4 and IPv6 commands from the test machine reached Cloudflare as the same IPv4 address, so
  they did not count as two clients, and no IPv6 client has been observed.

## Not run

A comparison of two client networks on Render, so distinct live identities are unconfirmed.
`scripts/live_smoke.py`, and any live analysis crossing a border or with high-risk weather.
Open-Meteo was not re-tested separately; its adapter is unchanged. See
[limitations](limitations.md).
