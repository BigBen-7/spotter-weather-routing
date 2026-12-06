# Known limitations and open items

## Not yet verified

- **One live analysis only** (Denver to Omaha, 2026-12-06): three routes, all in the USA,
  with complete weather and every checkpoint low risk. Not observed live: high-risk and cargo
  rules, border crossings, Canadian transit, `avoid=borderCrossings`, long routes and weather
  pacing, and destination ETA drift. `scripts/live_smoke.py` has not been run.
- **Two real client networks have not been compared on Render.** Distinct addresses get
  distinct limits in the automated tests; live, only one client address has been observed.
- **TomTom terms.** The developer terms that govern an API key could not be read, so it is not
  established that TomTom results may be shown on a MapLibre/OpenFreeMap map, or what
  attribution they need. See [attribution and terms](../research/attribution-and-terms.md).
- **Client address behind Render.** The rate limit relies on `CF-Connecting-IP`, as observed
  on Render's public route. Render's documentation does not promise it. If it disappears,
  requests fall back to the connecting address (`127.0.0.1`), everyone shares one limit and a
  warning is logged. Requests that reach the service without passing through Cloudflare (for
  example over a private network) could set the header themselves; this was not tested.
- IPv6 addresses are counted individually, so a client holding many can exceed the limit.
- The geocoding confidence threshold (0.6) has not been tuned against real queries.

## Product limitations

- TomTom Routing v1 documents no restriction-violation notices. The "critical restriction"
  signal used is a section reported with a travel mode other than truck. Real restrictions
  that TomTom does not report this way are invisible to Spotter.
- No vehicle dimensions or gross weight are sent. Cargo weight is not sent to TomTom.
  Truck mode does not prove a route is legal for a particular truck.
- ETAs assume continuous driving: no Hours of Service or rest breaks. Traffic is TomTom's
  estimate at request time.
- Weather between checkpoints is not sampled, by design. Wide spacing can miss local hazards.
- Cells show the sampled point's value; there is no spatial interpolation.
- Precipitation is an hourly total used as an hourly rate; short bursts are averaged out.
- Open-Meteo does not expose when a model run was issued or where resolution becomes coarser.
- The forecast horizon is taken as today (UTC) plus 15 days, matching the range the API
  reported on 2026-12-05.
- Canadian transit is allowed with complete weather coverage and a disclosure; Mexico is not.
  The check relies on the countries TomTom reports.
- Routing asks TomTom to avoid border crossings. That also discourages routes through Canada,
  so fewer alternatives may be returned near the northern border. Its effect has not been
  observed live.
- TomTom may return fewer than three alternatives. None are invented.

## Operational limitations

- **Open-Meteo's free tier is for non-commercial use** and limited to 600 calls/minute,
  5,000/hour and 10,000/day per IP. Shared hosting IPs such as Render's may be limited sooner.
  Whether a multi-location request counts as one call per location is not documented; Spotter
  assumes it does. A long comparison at 10-mile spacing can use over 800 calls, so only about
  a dozen such analyses fit in a day.
- Pacing state (and the pause after a provider 429) is in memory: one process only, reset on restart.
- **Forecast cache.** Successfully retrieved Open-Meteo forecasts (and origin time zones) are
  kept in process memory for 10 minutes, at most 400 forecasts, and shared by all requests. A
  forecast is reused only for the same location (4 decimals) and the same hour range, so a
  different departure time, or a route that ends an hour later, fetches again. Failures are
  never kept. The cache is lost on restart or when the free instance sleeps, and it is per
  process (the service runs one). A forecast can therefore be up to 10 minutes old when
  shown; `forecast.retrieved_at_utc` says when it was retrieved. Measured with
  synthetic data: about 33 KB per forecast for a 72-hour window and 196 KB for a 15-day one, so
  a full cache is about 13 MB or at worst about 80 MB. No route (TomTom) cache.
- **Open-Meteo 429.** Open-Meteo's documentation does not describe its rate-limit response or
  a `Retry-After` header; Spotter uses one if it is sent. After a 429 Spotter stops calling
  Open-Meteo for the time given, up to one day (60 s if none), so repeat requests fail fast
  instead of adding to the throttling. Open-Meteo has answered a daily-limit 429 with 42,177 s
  (about 11 h 43 min); Spotter held that in full. The pause is kept in process memory, so a
  Render restart or sleep forgets it and the next request makes one more call. TomTom's
  `Retry-After` is still capped at 900 s. Cached forecasts are still served during that pause. Open-Meteo says
  limits apply per IP and that hosts such as Render may be limited sooner than the published
  numbers.
- **The API has no authentication.** Route analyses are limited per IP (10 per minute by
  default), which slows a single client but does not cap daily or total use: one address can
  still exhaust the Open-Meteo allowance, and many addresses are not limited together. CORS
  does not prevent this.
- Rate-limit counters are in process memory: they reset on restart or when the free instance
  sleeps, and users behind one shared address share a limit. Invalid requests count.
- Large responses: a 2,800-mile, three-route comparison measured about 4 MB of JSON
  (about 0.5 MB gzipped) on synthetic geometry.
- Render's free plan sleeps when idle; the first request then takes about a minute.
- `manage.py check --deploy` warns about CSRF middleware (not applicable: no cookies or
  sessions), HSTS subdomains/preload and SSL redirect (left to Render's proxy).
