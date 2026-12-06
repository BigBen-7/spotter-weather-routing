# 0001: Backend design decisions

Date: 2026-12-05. Status: implemented, awaiting owner review.

Approved beforehand by the owner: Django + DRF, TomTom, Open-Meteo, no database, Render,
and later Next.js, MapLibre, OpenFreeMap and Vercel.

## Geographic boundary (resolved 2026-12-05)

Specification v1.1 excluded transit through Canada and Mexico; the owner's later backend brief
allowed Canadian transit. The owner has confirmed the later rule, recorded in specification
v1.2 (kept outside this repository):

- Origin and destination are in the contiguous US.
- Canadian transit is allowed only with complete weather coverage, and is disclosed.
- Mexico and any other country are excluded, as are routes with unconfirmed countries.

The routing request uses TomTom's country-avoidance control, `avoid=borderCrossings`, as the
requirement to use such controls where available stays in force. It is advisory and also
discourages Canada, so permitted Canadian transit should appear only where TomTom does not
avoid it. The countries TomTom reports for each route are still checked
(`backend/spotter/domain/geography.py`). Geometry is not checked independently.

## Decisions taken during implementation

| Topic | Decision | Reason |
|---|---|---|
| Routing API | TomTom Routing v1, not Orbis v3 | v3 documentation lists no truck travel mode |
| Truck parameters | `travelMode=truck`, `vehicleCommercial=true` only | Cargo weight is not gross weight; no dimensions are collected |
| ETA source (TD-08) | `progress` distance and time | Documented per-point timing; no uniform spreading |
| Wind time (TD-06) | Nearest hour, half past rounds later | Instantaneous value; no blending across thresholds |
| Precipitation time (TD-07) | Hour containing the ETA | Matches "preceding hour sum" |
| Time zone | Open-Meteo `timezone=auto` | TomTom geocoding returns none; avoids a dependency |
| Critical restriction (TD-05) | Non-truck travel-mode section | The only documented signal |
| Ties (TD-10) | Miles to 0.01, average to 1e-6 | Transitive, ignores float noise |
| Daylight saving (TD-11) | Reject skipped times; ask `earlier`/`later` for repeated ones | No silent guessing |
| Past departure (TD-12) | Reject beyond 15 minutes; limit 365 days ahead | Allows "leave now"; prevents absurd dates |
| Slider (TD-13) | Whole hours 0-48 | Forecast is hourly |
| Heatmap (TD-09) | Per-checkpoint stretches along each route, plus hourly values | Reuses samples; no density distortion or invented interpolation |
| No Travel miles (TD-16) | Own bucket, even when data is also missing | No double counting |
| Caching and retry (TD-15) | One retry; sliding-window pacing; no cache | Minimal; respects quotas |
| Forecast failure | 200 with Unknown checkpoints | Routes stay visible, as required |
| Shared locations | One request per location rounded to 4 decimals (about 11 m) | Routes overlap |
| Vague places | Country or state geocodes rejected | Not a usable journey endpoint |
| Processes | One gunicorn worker with threads | Shared quota state without Redis |
| Pins | Django 5.2 LTS | Long-term support release |
| Client rate limit | DRF throttle, 10 POSTs per minute per IP, in-memory cache with a lock | Protects provider quotas without Redis, authentication or a new dependency |
| Client address | `CF-Connecting-IP` on Render, otherwise the socket address; never `X-Forwarded-For` (revised 2026-12-06) | Public requests reach the app from loopback; Cloudflare refused requests that supplied the header; a forwarded chain can be forged |

TD references are the open items in specification section 11.
