# Provider research (checked 2026-12-05)

## TomTom

- [Calculate Route v1](https://docs.tomtom.com/routing-api/documentation/tomtom-maps/calculate-route):
  `travelMode=truck`; `maxAlternatives` 0-5 (fewer may be returned); `departAt`;
  `extendedRouteRepresentation=distance|travelTime` gives `routes[].progress[]` with
  `pointIndex`, `distanceInMeters`, `travelTimeInSeconds`; `sectionType` including `country`
  (alpha-3 `countryCode`) and `travelMode` (`other` where the requested mode is unavailable).
  No restriction-notice field is documented. The docs recommend the newer Orbis APIs.
- Same page (last edit 2026.08.07): `avoid` is repeatable and accepts `borderCrossings`,
  which avoids crossing country borders. It is described as something the calculation should
  try to avoid, so it is not a guarantee. No restriction on combining it with
  `travelMode=truck`, `maxAlternatives`, `departAt` or `sectionType` is stated. It cannot be
  limited to particular borders.
- [Orbis Routing v3](https://docs.tomtom.com/routing-api/documentation/tomtom-orbis-maps/v3/calculate-route):
  no truck travel mode found.
- [Geocode v2](https://docs.tomtom.com/search-api/documentation/geocoding-service/geocode):
  `results[].position`, `address`, `matchConfidence.score`. No time zone.
- [Pricing](https://docs.tomtom.com/pricing): 20,000 free monthly requests each for Routing
  and Geocoding. No numeric QPS limit found.

## Open-Meteo

- [Forecast docs](https://open-meteo.com/en/docs): comma-separated coordinates return a list;
  wind speed is instantaneous; gusts are a preceding-hour maximum; rain, showers and snowfall
  are preceding-hour sums; `wind_speed_unit=mph`, `precipitation_unit=inch`.
- Observed live: snowfall is returned in `inch`; wind unit is labelled `mp/h`; requests past
  today + 15 days return HTTP 400.
- [Pricing](https://open-meteo.com/en/pricing) and [terms](https://open-meteo.com/en/terms):
  non-commercial free use; 600/minute, 5,000/hour, 10,000/day; CC BY 4.0 attribution. Counting
  of multi-location requests is not documented. Maximum locations per request not documented
  (100 works).

## Django REST framework throttling

- [Throttling guide](https://www.django-rest-framework.org/api-guide/throttling/): client
  identity comes from `X-Forwarded-For` and `REMOTE_ADDR`; `NUM_PROXIES=0` always uses
  `REMOTE_ADDR`. The guide says IP spoofing cannot be fully prevented.

## Render

- Client IP headers: [web services](https://render.com/docs/web-services),
  [FAQ](https://render.com/docs/faq) and
  [DDoS protection](https://render.com/docs/ddos-protection) do not describe any client
  address header (checked 2026-12-06). DDoS protection says Render uses Cloudflare.
- Cloudflare [HTTP headers](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
  (modified 2026-11-15): `CF-Connecting-IP` carries the connecting client's address to the
  origin and holds one address; `X-Forwarded-For` keeps what the client sent and appends.
- Observed on the deployed service, 2026-12-06 (not documented by Render): the app's socket
  address was loopback; `CF-Connecting-IP`, `X-Forwarded-For` (3 entries, 4 when one was
  forged), `CF-Ray` and `Rndr-Id` reached Django; a request that sent its own
  `CF-Connecting-IP` got `403 error code: 1000` before reaching the app; a forged
  `CF_Connecting_IP` or `True-Client-IP` did not change the value the app read.

- [Blueprint spec](https://render.com/docs/blueprint-spec),
  [web services](https://render.com/docs/web-services),
  [Python version](https://render.com/docs/python-version),
  [free plan](https://render.com/docs/free): bind `0.0.0.0:$PORT`; `healthCheckPath`;
  `PYTHON_VERSION`; `RENDER_EXTERNAL_HOSTNAME`; free services sleep after 15 idle minutes.
