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
  [DDoS protection](https://render.com/docs/ddos-protection) do not describe
  `X-Forwarded-For` or any client address header. The community forum could not be searched.

- [Blueprint spec](https://render.com/docs/blueprint-spec),
  [web services](https://render.com/docs/web-services),
  [Python version](https://render.com/docs/python-version),
  [free plan](https://render.com/docs/free): bind `0.0.0.0:$PORT`; `healthCheckPath`;
  `PYTHON_VERSION`; `RENDER_EXTERNAL_HOSTNAME`; free services sleep after 15 idle minutes.
