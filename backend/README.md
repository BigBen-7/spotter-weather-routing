# Spotter backend

A stateless JSON API (Django 5.2 LTS + DRF). No database, authentication, cache server or
background worker. All routing, weather, risk, ranking and heatmap logic lives here.

## Local setup

Requires Python 3.13.

```bash
cd backend
python3.13 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
cp .env.example .env   # then fill in TOMTOM_API_KEY
set -a; source .env; set +a
.venv/bin/python manage.py runserver 8000
```

There are no migrations to run. Django does not read `.env` itself, hence the `source` line.

```bash
curl http://localhost:8000/api/v1/health
curl -X POST http://localhost:8000/api/v1/route-analyses \
  -H 'Content-Type: application/json' \
  -d '{"origin":"Denver, CO","destination":"Omaha, NE","departure_time":"2026-12-08T08:00","cargo_weight_lb":35000}'
```

Change `departure_time` to a time within the next two weeks; forecasts reach about 15 days ahead.

## Commands

| Purpose | Command (from `backend/`) |
|---|---|
| Tests (no network or keys needed) | `.venv/bin/pytest` |
| Coverage | `.venv/bin/pytest --cov` |
| Lint | `.venv/bin/ruff check .` |
| Format check | `.venv/bin/ruff format --check .` |
| Django check | `DJANGO_DEBUG=true .venv/bin/python manage.py check` |
| Live provider check (needs a TomTom key) | `.venv/bin/python scripts/live_smoke.py` |

## Environment variables

| Name | Required | Default | Purpose |
|---|---|---|---|
| `TOMTOM_API_KEY` | For analyses | empty | Geocoding and routing. Without it analyses return 503. |
| `DJANGO_SECRET_KEY` | In production | none | Startup fails without it unless debug is on. |
| `DJANGO_DEBUG` | No | `false` | Never enable in production. |
| `DJANGO_ALLOWED_HOSTS` | Custom domains | `localhost,127.0.0.1` | Comma-separated. Render's own hostname is added automatically. |
| `CORS_ALLOWED_ORIGINS` | For the frontend | `http://localhost:3000` | Comma-separated origins, no trailing slash. |
| `OPEN_METEO_API_KEY` | No | empty | Commercial plan only. |
| `OPEN_METEO_BASE_URL` | No | `https://api.open-meteo.com` | `https://customer-api.open-meteo.com` with a commercial key. |
| `TOMTOM_BASE_URL` | No | `https://api.tomtom.com` | |
| `OPEN_METEO_CALLS_PER_MINUTE` / `_HOUR` / `_DAY` | No | `550` / `4800` / `9500` | Pacing budgets. One location counts as one call. |
| `OPEN_METEO_MAX_WAIT_SECONDS` | No | `90` | Longest a weather batch waits for budget. |
| `OPEN_METEO_CACHE_TTL_SECONDS` | No | `600` | How long a retrieved forecast is reused. `0` turns the cache off. Maximum 3600. |
| `OPEN_METEO_CACHE_MAX_ENTRIES` | No | `400` | Forecasts kept (one per location and hour range). `0` turns the cache off. Maximum 5000. |
| `OPEN_METEO_MAX_RETRY_WAIT_SECONDS` | No | `10` | Longest pause before retrying an Open-Meteo call. A longer `Retry-After` means no retry in that request. |
| `ROUTE_ANALYSIS_RATE_LIMIT` | No | `10/min` | Analysis requests per client IP (`/s`, `/min`, `/hour`, `/day`). |
| `TRUST_CF_CONNECTING_IP` | No | on Render only | Identify clients by `CF-Connecting-IP` for the rate limit. Enable only behind a proxy that overwrites it. See [checking](#verify-the-rate-limit). |
| `TRUSTED_PROXY_COUNT` | No | `0` | DRF's proxy setting. The rate limit does not use it. Leave unset. |
| `PROVIDER_TIMEOUT_SECONDS` | No | `20` | Per provider request. |
| `GEOCODE_MIN_CONFIDENCE` | No | `0.6` | Weaker geocoding matches are rejected. |

## Deploying to Render

Not yet deployed or verified on Render. [`render.yaml`](../render.yaml) at the repository
root describes the service.

1. Push the repository to GitHub.
2. In the Render dashboard choose **New > Blueprint** and select the repository.
3. When prompted, set `TOMTOM_API_KEY` and `CORS_ALLOWED_ORIGINS` (the frontend origin,
   for example `https://your-app.vercel.app`; it can be filled in later).
4. Apply. Render generates `DJANGO_SECRET_KEY`, installs `requirements.txt` and starts
   gunicorn on `$PORT` with `/api/v1/health` as the health check.
5. Verify: `curl https://<service>.onrender.com/api/v1/health` should return
   `{"status":"ok","routing_configured":true}`, then send one analysis request.
6. For a custom domain add it to `DJANGO_ALLOWED_HOSTS`.

### Verify the rate limit

The limit counts each client by `CF-Connecting-IP` on Render, and by the connecting address
elsewhere or when that header is unusable. `X-Forwarded-For` is never used. On Render the
connecting address of public requests is `127.0.0.1`, so without the header everyone would
share one limit.

Each analysis request logs one line, with keyed hashes in place of addresses:

```text
client_identity source=cf-connecting-ip id=<hash> fallback=no cf_connecting_ip=valid cf_id=<hash> remote_addr=loopback x_forwarded_for_entries=3 cf_ray=<id> rndr_id=<id>
```

A `WARNING` with `trusted client-IP header unavailable` means the fallback was used. Hashes
use `DJANGO_SECRET_KEY`, so they change if it does.

To check a deployment, send these empty requests (invalid, so no provider is called):

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<service>.onrender.com/api/v1/route-analyses -H 'Content-Type: application/json' -d '{}'
```

```bash
curl -s -w '\n%{http_code}\n' -X POST https://<service>.onrender.com/api/v1/route-analyses -H 'Content-Type: application/json' -H 'CF-Connecting-IP: 198.51.100.1' -d '{}'
```

```bash
for i in $(seq 1 11); do curl -s -o /dev/null -w '%{http_code}\n' -X POST https://<service>.onrender.com/api/v1/route-analyses -H 'Content-Type: application/json' -H "X-Forwarded-For: 198.51.100.$i" -d '{}'; done
```

- The first returns `400`. The second is refused by Cloudflare with `403` (`error code: 1000`)
  and never reaches the app.
- The third ends in `429`: changing `X-Forwarded-For` does not give a new limit.
- The log lines show `source=cf-connecting-ip` with the same `id` each time.
- A request from a different network (for example a phone hotspot) shows a different `id`
  and returns `400` even while the first address is limited.

Keep **one gunicorn worker process** and one instance: weather quota pacing and rate-limit
counters are held in process memory. Concurrency comes from threads.

The free plan sleeps after 15 minutes without traffic and takes about a minute to wake.
