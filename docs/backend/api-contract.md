# API contract (v1)

Base path `/api/v1`. JSON only. No authentication. Distances are miles, speeds mph,
precipitation rates inches per hour, weights pounds. `*_utc` values are ISO 8601 with `Z`;
`*_local` values carry the **origin's** UTC offset. Numbers are unrounded: round for display
only. No trailing slashes.

## GET /health

```json
{"status": "ok", "routing_configured": true}
```

Liveness only; it calls no provider. `routing_configured` says whether a TomTom key is set.

## POST /route-analyses

### Request

```json
{
  "origin": "Denver, CO",
  "destination": "Omaha, NE",
  "departure_time": "2027-01-15T08:00",
  "cargo_weight_lb": 35000,
  "checkpoint_interval_miles": 25
}
```

| Field | Rules |
|---|---|
| `origin`, `destination` | Required, 1-200 characters, contiguous US |
| `departure_time` | Required. `YYYY-MM-DDTHH:MM[:SS]` in the **origin's local time**, no offset. Not more than 15 minutes in the past or 365 days ahead. An `<input type="datetime-local">` value works as is. |
| `cargo_weight_lb` | Required number >= 0, cargo only (excluding truck and trailer). No maximum. |
| `checkpoint_interval_miles` | Optional: 10, 25 (default) or 50 |
| `departure_time_fold` | Optional: `earlier` or `later`, only for a repeated daylight-saving hour |

### Rate limit

Each client IP may send 10 analysis requests per minute (configurable), counting invalid ones.
Excess requests get HTTP 429 with a `Retry-After` header and `details.retry_after_seconds`;
rejected requests are not counted. `Retry-After` is not exposed to cross-origin scripts, so
use the body value. `GET /health` and CORS preflights are not limited.

### Timing

A response can take a few seconds, and over a minute for very long routes at 10-mile spacing
when the weather quota needs pacing. Use a client timeout of at least 180 seconds.

### Response 200

A 200 does **not** mean a route is recommended. Check `recommendation.route_id`.

```json
{
  "request": {"cargo_weight_lb": 35000, "checkpoint_interval_miles": 25},
  "origin": {"query": "Denver, CO", "address": "Denver, CO", "latitude": 39.74, "longitude": -104.99},
  "destination": {"query": "Omaha, NE", "address": "Omaha, NE", "latitude": 41.26, "longitude": -95.94},
  "departure": {"time_zone": "America/Denver", "local": "2027-01-15T08:00:00-07:00", "utc": "2027-01-15T15:00:00Z"},
  "forecast": {"provider": "Open-Meteo", "retrieved_at_utc": "...", "horizon_end_utc": "..."},
  "route_count": {"requested": 3, "returned": 3},
  "routes": [ "Route objects" ],
  "recommendation": { "see below": "" },
  "heatmap": { "see below": "" },
  "warnings": [ {"code": "fewer_routes", "message": "..."} ],
  "disclosures": [ "Estimated journey times assume continuous driving ..." ],
  "attribution": [ {"name": "...", "url": "..."} ]
}
```

`forecast.retrieved_at_utc` is when the weather was retrieved from Open-Meteo. Forecasts are
reused for up to ten minutes (see [limitations](limitations.md)), so it can be earlier than the
request. When forecasts retrieved at different times are combined it is the oldest of them.

The values above are illustrative. Show `disclosures` and `attribution` in the UI, and follow
the [attribution checklist](../research/attribution-and-terms.md#frontend-checklist).

`warnings[].code`: `fewer_routes`, `unreadable_routes`, `retrieval_failed`, `rate_limited`,
`missing_values`, `beyond_forecast_horizon`.

### Route

Routes are in provider order (`route-1` is TomTom's primary), not rank order.

```json
{
  "id": "route-1",
  "status": "excluded",
  "exclusion_reasons": [{"code": "no_travel", "message": "No Travel conditions at 1 checkpoint(s)."}],
  "notices": [{"code": "toll", "message": "Route includes a toll section.", "from_mile": 0.0, "to_mile": 20.0}],
  "countries": ["USA"],
  "distance_miles": 100.0,
  "travel_time_seconds": 7200,
  "traffic_delay_seconds": 0,
  "arrival_utc": "2026-12-06T20:00:00Z",
  "arrival_local": "2026-12-06T14:00:00-06:00",
  "metrics": {
    "miles_by_level": {"low": 75.0, "moderate": 0.0, "high": 0.0, "severe": 0.0, "no_travel": 25.0, "unknown": 0.0},
    "severe_miles": 0.0,
    "high_miles": 0.0,
    "average_risk": null,
    "coverage_percent": 100.0
  },
  "geometry": {"type": "LineString", "coordinates": [[-100.0, 40.0], [-100.0, 41.44732]]},
  "checkpoints": [ "Checkpoint objects, origin first, destination last" ]
}
```

- `status`: `eligible` or `excluded`. Several reasons can apply at once.
- `exclusion_reasons[].code`: `no_travel`, `incomplete_weather`, `timing_unavailable`,
  `truck_restriction`, `truck_mode_unverified`, `unapproved_country`, `country_unverified`.
  `truck_restriction` carries `from_mile` and `to_mile`.
- `notices[].code` (informational): `cross_border` (no mileage), `ferry`, `toll`, `tunnel`,
  `unpaved`, `low_emission_zone`.
- `countries`: ISO 3166-1 alpha-3 in travel order, without repeats.
- `average_risk`: 0-3, or `null` for a route with No Travel or missing weather.
- `geometry`: GeoJSON `[longitude, latitude]`, simplified for display (about 30 m).

### Checkpoint

```json
{
  "index": 2,
  "sample_id": "s2",
  "distance_miles": 50.0,
  "represented_from_mile": 37.5,
  "represented_to_mile": 62.5,
  "latitude": 40.72366,
  "longitude": -100.0,
  "elapsed_seconds": 3600,
  "eta_utc": "2026-12-06T19:00:00Z",
  "eta_local": "2026-12-06T13:00:00-06:00",
  "weather": {
    "wind_speed_mph": 47.0,
    "wind_gust_mph": 10.0,
    "rain_in_per_hr": 0.0,
    "snow_in_per_hr": 0.0,
    "wind_valid_time_utc": "2026-12-06T19:00:00Z",
    "precipitation_period_start_utc": "2026-12-06T18:00:00Z",
    "precipitation_period_end_utc": "2026-12-06T19:00:00Z"
  },
  "hazards": {
    "wind": {"level": "no_travel", "base_level": "severe", "cargo_rule_applied": true},
    "rain": {"level": "low"},
    "snow": {"level": "low"}
  },
  "risk": {"level": "no_travel", "known_level": "no_travel", "determined_by": ["wind"], "summary": "No Travel"},
  "data_complete": true,
  "missing_variables": [],
  "unavailable_reason": null
}
```

- Levels: `low`, `moderate`, `high`, `severe`, `no_travel`. `risk.level` can also be
  `unknown`. Never display `unknown` as safe.
- `risk.known_level`: the highest level among the values that exist, or `null`. With
  `level: "unknown"` it means "at least this"; `risk.summary` words it.
- `level: "no_travel"` with `data_complete: false` is possible: show both facts.
- Any number in `weather` can be `null`. `weather`, `eta_*` and `elapsed_seconds` are `null`
  when timing is unavailable.
- Gusts are supplementary and never affect classification.
- `missing_variables`: `wind`, `rain`, `snow`.
- `unavailable_reason`: `null`, `timing_unavailable`, `beyond_forecast_horizon`,
  `retrieval_failed`, `rate_limited`, `missing_values`.
- ETAs are estimates (interpolated provider timing, continuous driving).

### Recommendation

```json
{
  "route_id": "route-2",
  "label": "Best of 2 fully evaluated routes",
  "explanation": "Chosen over the next best route because it has the fewest Severe miles.",
  "ranked_route_ids": ["route-2", "route-3"],
  "excluded_route_ids": ["route-1"],
  "deciding_criterion": "severe_miles",
  "tied_route_ids": []
}
```

With no eligible route, `route_id` is `null`, `label` is `No recommendation available` and
`ranked_route_ids` is empty. `deciding_criterion` is `severe_miles`, `high_miles`,
`average_risk`, `travel_time_seconds` or `null` (one eligible route, none, or a full tie).

### Heatmap

Weather at **departure + N hours**, independent of ETAs. It never changes the recommendation.

```json
{
  "hours": [{"hour": 0, "time_utc": "2026-12-06T18:00:00Z", "time_local": "2026-12-06T12:00:00-06:00"}],
  "samples": [{
    "id": "s0", "latitude": 40.0, "longitude": -100.0,
    "risk": ["low"], "known_level": ["low"],
    "wind_speed_mph": [5.0], "wind_gust_mph": [10.0],
    "rain_in_per_hr": [0.0], "snow_in_per_hr": [0.0]
  }],
  "corridor": {
    "type": "FeatureCollection",
    "features": [{
      "type": "Feature",
      "geometry": {"type": "LineString", "coordinates": [[-100.0, 40.0], [-100.0, 40.18091]]},
      "properties": {"route_id": "route-1", "checkpoint_index": 0, "sample_id": "s0", "from_mile": 0.0, "to_mile": 12.5}
    }]
  }
}
```

- `hours` has 49 entries (0-48). Every array in a sample has 49 entries indexed by hour.
- `risk` includes the cargo-load rules and may be `unknown`; `known_level` entries may be `null`.
- To render hour `h`: join each corridor feature to its sample by `sample_id` and colour it
  by `sample.risk[h]`. Draw `unknown` distinctly (grey or hatched). In MapLibre, a wide
  `line` layer with `feature-state` avoids resending geometry while sliding.
- Do not use a point-density `heatmap` layer: dense checkpoints would look more severe.
- Where routes overlap, features overlap. Show one route's corridor, or draw higher risk on top.
- Label the two time bases: checkpoints are "at arrival", the heatmap is "at selected time".

## Errors

Every error has this shape:

```json
{"error": {"code": "validation_error", "message": "Some inputs are invalid.",
           "details": {"fields": {"cargo_weight_lb": ["Cargo weight cannot be negative."]}}}}
```

| Status | `code` | `details` |
|---|---|---|
| 400 | `validation_error` | `fields` (or `fields.non_field_errors` for a non-object body) |
| 400 | `invalid_json`, `bad_request` | |
| 404 / 405 / 415 | `not_found` / `method_not_allowed` / `unsupported_media_type` | |
| 422 | `location_not_found` | `field` |
| 422 | `location_out_of_scope`, `same_location` | `field` |
| 422 | `departure_time_in_past`, `departure_time_out_of_range`, `departure_time_nonexistent` | `field` |
| 422 | `departure_time_ambiguous` | `field`, `options.earlier`, `options.later` |
| 422 | `no_truck_route` | `provider` |
| 429 | `rate_limited` (this API's per-IP limit) | `retry_after_seconds` |
| 500 | `internal_error` | |
| 502 | `provider_error`, `provider_bad_response` | `provider` |
| 503 | `provider_rate_limited` | `provider`, and `retry_after_seconds` (with a `Retry-After` header) when a wait is known |
| 503 | `provider_not_configured` | `provider` |
| 504 | `provider_timeout` | `provider` |

`provider_rate_limited` (HTTP 503) is a data provider's limit, or Spotter pausing its own calls to
that provider. It is not the 429 `rate_limited` above, which is this API's per-client limit, and
its `details.provider` names the provider. `retry_after_seconds` is how long to wait: Open-Meteo's
`Retry-After` when it sends one (at most 86,400, one day; a daily limit has been seen as 42,177), TomTom's (at most 900), otherwise 60 while Spotter pauses calls to Open-Meteo.
The body and the header always carry the same number, and it is the time Spotter really pauses.
It is absent when Spotter's own call budget is used up. Retrying sooner is pointless and uses
quota. The field and header are additions; no existing field changed.

Geocoding, routing and time-zone failures return an error. A **forecast** failure after
routing returns 200: routes stay visible, affected checkpoints are `unknown`, those routes
are excluded and `warnings` says why.
