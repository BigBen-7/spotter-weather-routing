# Backend architecture

```
HTTP request
  -> spotter/api        validate input, shape errors (no business logic)
  -> spotter/services   orchestrate one comparison
       -> spotter/providers   TomTom and Open-Meteo over HTTP
       -> spotter/domain      pure rules: no Django, no HTTP
  <- JSON
```

| Module | Responsibility |
|---|---|
| `domain/risk.py` | Thresholds, cargo-load wind rules, hazard combination, Unknown handling |
| `domain/checkpoints.py` | Checkpoint spacing and nearest-checkpoint stretches |
| `domain/route_line.py` | Distance to position and distance to time along a route |
| `domain/forecast.py` | Unit normalisation and timestamp alignment |
| `domain/metrics.py` | Risk miles, coverage, average risk |
| `domain/ranking.py` | Ordered ranking and tie handling |
| `domain/heatmap.py` | 0-48 hour values per sampled location |
| `domain/localtime.py` | Origin local time to UTC, including daylight-saving cases |
| `domain/geography.py` | Contiguous US and approved transit countries |
| `domain/geo.py` | Haversine distance and line simplification |
| `providers/tomtom.py` | Geocoding and truck routing |
| `providers/openmeteo.py` | Time zone lookup and batched hourly forecasts |
| `providers/http.py` | Single bounded retry, safe error messages |
| `providers/ratelimit.py` | Sliding-window quota pacing |
| `services/analysis.py` | The workflow, recommendation text, heatmap assembly, warnings |
| `services/route_report.py` | One route: checkpoints, eligibility, notices |
| `api/` | Serializer, two views, per-IP throttle, error envelope, client construction |

## Workflow of one analysis

1. Geocode origin and destination; reject anything outside the contiguous US.
2. Resolve the origin time zone (Open-Meteo, `timezone=auto`) and convert departure to UTC.
3. Request one truck route plus two alternatives from TomTom, asking it to avoid country
   border crossings (`avoid=borderCrossings`).
4. Build each route's distance/time lookup, place checkpoints and compute ETAs.
5. Collect the unique checkpoint locations across all routes and fetch one shared hourly
   forecast window: departure to the later of departure + 48 h and the last arrival,
   clipped to the provider horizon.
6. Classify every checkpoint at its ETA, compute metrics and eligibility, rank.
7. Evaluate the same locations at departure + 0..48 h for the heatmap.

Weather is requested once per location. The heatmap adds no requests, and one response holds
every slider hour, so moving the slider needs no network traffic.

Retrieved forecasts and origin time zones are kept briefly in process memory
(`providers/cache.py`), so a repeated analysis does not call Open-Meteo again. Requests for
the same location and hours that arrive together share one provider call. See
[decision 0003](../engineering/decisions/0003-open-meteo-rate-limits.md).

## Methods

**Checkpoint ETAs.** TomTom's `progress` data gives cumulative distance and travel time at
selected route points. Between two such points both are interpolated in proportion to the
straight-line length of the geometry, as TomTom documents. Checkpoint distances use the same
provider distances, so spacing, ETA and total distance agree. Total duration is never spread
evenly over the route. If progress data is missing or inconsistent, the route keeps its
geometry but has no ETAs, is Unknown and cannot be recommended.

**Weather timing.** Wind speed is instantaneous: the nearest forecast hour is used (half past
rounds later). Rain, showers, snowfall and gusts describe the hour ending at the timestamp:
the first timestamp at or after the ETA is used. Liquid rain is rain plus showers. A one-hour
accumulation in inches is the rate in inches per hour.

**Geography.** Two layers. The routing request asks TomTom to avoid border crossings, which
is a preference and not a guarantee. Every returned route is then judged by the countries
TomTom reports for it: Canada is allowed with a `cross_border` notice and the usual
complete-weather rule; Mexico, any other country or no country data excludes the route.

**Risk miles.** Each checkpoint represents the road nearest to it; boundaries are halfway
between neighbours. Each mile falls in exactly one of Low, Moderate, High, Severe, No Travel
or Unknown. A No Travel checkpoint with missing data counts as No Travel miles and still
reduces coverage.

**Eligibility.** A route is excluded for any of: a No Travel checkpoint, incomplete weather,
unavailable timing, a section TomTom did not route in truck mode, unconfirmed truck mode,
transit outside the US and Canada, or unconfirmed countries.

**Ranking.** Severe miles, High miles, average risk, travel time. Miles are compared to 0.01
and the average to 0.000001 so floating-point noise cannot decide. A complete tie keeps the
provider's order and is reported.

**Heatmap.** A value surface along the corridor, not a point-density heatmap. Each sampled
location has 49 hourly values; each route has line features covering the stretch each
checkpoint represents, joined to the values by `sample_id`. The value is that of the sampled
point: there is no spatial interpolation. Corridor width is a rendering choice.
