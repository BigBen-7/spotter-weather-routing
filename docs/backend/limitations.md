# Known limitations and open items

## Not yet verified

- **No live TomTom call has been made** (no API key was available). Request parameters and
  response parsing follow TomTom's published Routing v1 and Geocoding v2 documentation and are
  tested only against mocks. Run `scripts/live_smoke.py` and confirm: truck alternatives are
  returned; `progress` has distance and travel time; `TRAVEL_MODE` and `COUNTRY` sections are
  present (without them every route is excluded); the destination ETA drift is near zero.
- **Not deployed to Render.**
- **TomTom terms.** Whether TomTom results may be displayed on a non-TomTom map
  (MapLibre with OpenFreeMap), and what attribution is required, has not been reviewed.
  Check this before building the map.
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
- Canada transit is allowed with a disclosure; Mexico is not. See the conflict note in the
  design decisions.
- TomTom may return fewer than three alternatives. None are invented.

## Operational limitations

- **Open-Meteo's free tier is for non-commercial use** and limited to 600 calls/minute,
  5,000/hour and 10,000/day per IP. Shared hosting IPs such as Render's may be limited sooner.
  Whether a multi-location request counts as one call per location is not documented; Spotter
  assumes it does. A long comparison at 10-mile spacing can use over 800 calls, so only about
  a dozen such analyses fit in a day.
- Pacing state is in memory: one process only, reset on restart.
- No weather or route cache: repeating a request repeats the provider calls.
- **The API has no authentication or per-client rate limit**, so anyone who knows the URL can
  consume the TomTom and Open-Meteo quotas. CORS does not prevent this.
- Large responses: a 2,800-mile, three-route comparison measured about 4 MB of JSON
  (about 0.5 MB gzipped) on synthetic geometry.
- Render's free plan sleeps when idle; the first request then takes about a minute.
- `manage.py check --deploy` warns about CSRF middleware (not applicable: no cookies or
  sessions), HSTS subdomains/preload and SSL redirect (left to Render's proxy).
