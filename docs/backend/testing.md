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

## Results (2026-12-05, Python 3.13.3, macOS)

- **374 passed, 0 failed, 0 skipped.** Warnings are treated as errors.
- Coverage (statements and branches): **98%**. `domain/`, `providers/openmeteo.py`,
  `providers/ratelimit.py`, `services/analysis.py` and `api/throttling.py` are at 100%.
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
| `test_providers.py` | 76 | Requests, parsing, failures, retry, rate limiting, partial data |
| `test_api.py` | 99 | End-to-end workflow, eligibility, validation, errors, CORS, rate limit, no database |
| `test_settings.py` | 7 | Production settings and rate-limit configuration in a fresh interpreter |

## Other checks run

- **Rate limit under local gunicorn** (one worker, eight threads): with no trusted proxy, ten
  requests with different forged `X-Forwarded-For` values returned 400 and the next two 429,
  with `Retry-After`, the CORS header and the `rate_limited` body. With one trusted proxy, a
  forged prefix did not evade the limit and a different final address was not throttled. The
  proxy header was simulated; Render itself is untested.
- **Gunicorn, production settings, locally:** health 200; invalid weight 400; no TomTom key
  503 `provider_not_configured`; unknown path JSON 404; disallowed host 400.
- **Live Open-Meteo, through the real adapter:** time zones for Chicago and Phoenix; 150
  locations in two batches with no failures or nulls; the computed horizon hour accepted.
  A separate request confirmed inch and `mp/h` units and an HTTP 400 beyond the range.
- **Performance, synthetic data:** three 2,800-mile routes with 40,000 points each took about
  3 s of processing at 10-mile spacing, excluding provider latency.

## Not run

Live TomTom geocoding or routing (no key), so `avoid=borderCrossings` is confirmed only as
being sent, not for its effect. Also not run: any Render deployment, including client
address detection for the rate limit. Open-Meteo was not re-tested for this revision; its
adapter is unchanged. See
[limitations](limitations.md).
