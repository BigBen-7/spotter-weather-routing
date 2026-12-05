# Attribution and display requirements

Checked 2026-12-05. This is an engineering reading of published pages, **not legal advice**.
Pages were read through an automated page reader, so confirm anything important in a browser.
Points are paraphrased; the linked page is the authority.

## TomTom

### The binding developer terms have not been read

TomTom's [consumer terms](https://www.tomtom.com/en-gb/legal/terms-and-conditions/) say that
products licensed through the developer documentation site are governed instead by the
[Docs terms and conditions](https://docs.tomtom.com/legal/terms-and-conditions). Only that
page's navigation could be retrieved, not its clauses. **Whether Spotter's use is permitted
is therefore not established.**

### What published pages say

| Source | Content | Weight |
|---|---|---|
| [Routing API introduction](https://docs.tomtom.com/routing-api/) (edited 2026-07-10) | Gives plotting route geometry on map tiles from TomTom or other map suppliers as a use case | Product documentation, not a licence grant |
| [Acceptable Use Policy](https://www.tomtom.com/en-gb/legal/acceptable-use-policy/) (undated) | Prohibits altering the format or order of search results or combining them with other search services; commercial use of TomTom content without express permission; removing ownership notices | Applicability to developer keys not confirmed |
| [Terms of Use](https://www.tomtom.com/en-gb/legal/terms-of-use/) (effective 2025-09-01) | Non-exclusive licence; copies of content to be destroyed on termination; no accuracy guarantee; liability limits. ODbL data inside TomTom services follows the ODbL | Applicability to developer keys not confirmed |
| [Pricing](https://docs.tomtom.com/pricing) (undated) | Free monthly allowance of 20,000 requests each for Routing and Geocoding | Current offer, may change |
| [Map Display copyrights](https://docs.tomtom.com/map-display-api/documentation/tomtom-maps/v2/copyrights/copyrights) | Copyright notices for TomTom map tiles | Spotter does not use TomTom tiles |

### Not confirmed

- Whether routes and geocoded addresses may be shown on a MapLibre/OpenFreeMap map.
- What attribution or logo, if any, Routing and Geocoding results require. None was found in
  the pages read, which does not mean none exists.
- Limits on caching, storing or passing results on through Spotter's own API. Spotter stores
  nothing, but its API does return TomTom-derived geometry, times and addresses.
- Whether a free key may back a publicly hosted application.
- Any condition specific to truck routing.

### Owner action before the frontend is published

Read the Docs terms in a browser while signed in to the developer account, looking for map
display, third-party maps, attribution, caching, redistribution and evaluation use. If they
do not answer these, ask TomTom support.

Spotter currently returns "Routing and geocoding by TomTom" in `attribution`. This is a
courtesy credit, not a verified compliance statement.

## Map: OpenFreeMap, OpenStreetMap, OpenMapTiles (for the frontend)

- [OpenFreeMap](https://openfreemap.org/) requires attribution. MapLibre adds it
  automatically from the style. The credit it asks for is
  `OpenFreeMap © OpenMapTiles Data from OpenStreetMap`, each linked
  (openfreemap.org, openmaptiles.org, openstreetmap.org/copyright); the OpenFreeMap part is
  optional. It states there are no view or request limits and commercial use is allowed.
- Its [terms](https://openfreemap.org/tos/) (updated 2026-11-24) give no warranty or uptime
  commitment and allow the service to be discontinued without notice.
- [OpenStreetMap](https://www.openstreetmap.org/copyright) requires credit and making clear
  that the data is under the ODbL; linking to that page covers the latter. The
  [attribution guidelines](https://osmfoundation.org/wiki/Licence/Attribution_Guidelines)
  expect it in a corner of an interactive map, visible without interaction. It may collapse
  only after a dismissal, map interaction or five seconds, and must stay findable.
- [OpenMapTiles](https://github.com/openmaptiles/openmaptiles/blob/master/LICENSE.md)
  requires a visible, linked credit for maps derived from its schema.

## Weather: Open-Meteo

- [Licence](https://open-meteo.com/en/licence): CC BY 4.0. Give credit, link to the licence,
  and say if changes were made. A link such as `Weather data by Open-Meteo.com`
  (to https://open-meteo.com/) must sit next to any place the data is displayed.
- [Terms](https://open-meteo.com/en/terms): the free API is for non-commercial use only,
  with subscriptions and advertising given as commercial examples. Limits are 600/minute,
  5,000/hour and 10,000/day. The pages read do not say how a hiring assessment is classed.
  Request logs, which can include coordinates, are kept for 90 days.

## Frontend checklist

1. Keep MapLibre's attribution control enabled and visible.
2. Show the `attribution` entries from the API.
3. Put the Open-Meteo link next to the checkpoint weather and the heatmap, not only in the
   map corner.
4. Add a [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) link (the API does not
   send one) and state that risk levels are Spotter's own calculation from the weather data.
5. Do not publish until the TomTom questions above are answered.
