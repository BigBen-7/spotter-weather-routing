# 0002: Frontend design decisions

Date: 2026-12-06. Setup, tests and deployment steps: [frontend README](../../../frontend/README.md).

## Architecture

- **One static page that calls the API from the browser.** No Next.js API routes or Server
  Actions: the Django API already does all the work, and a proxy would add a second place for
  rules to live and would hide client addresses from its rate limit.
- **No state library.** One component owns the selection (route, checkpoint, hour, tab); the
  request lifecycle is one hook. Results stay in memory and are not written to browser storage.
- **Responses are checked at the boundary** for the fields the UI reads, so a changed or broken
  response shows an error instead of a half-drawn comparison.
- **No automatic retries.** An analysis spends provider quota and counts against the rate
  limit. A 429 shows a countdown from `retry_after_seconds` and a manual retry. So does a
  provider's limit (HTTP 503, `provider_rate_limited`) when the API gives a duration: Try again
  and the form stay disabled until it ends, then one request is allowed. The wait is written in
  the largest units that fit (`1 min 30 s`, `1 h 10 min`, `11 h 42 min 57 s`; from a day up,
  days, hours and minutes), and shorter on the button (seconds dropped from an hour up). Without a duration
  no countdown is shown and none is invented. Spotter's own 429 and the provider's 503 stay
  separate errors with their own wording.
- **Timeouts:** 190 s for analysis and 90 s for health, to allow for a sleeping Render instance.

## Map

- **MapLibre GL JS with OpenFreeMap Positron**, a muted style that leaves saturated colour for
  risk. MapLibre 6 ships ES modules only, so its worker URL is set explicitly for Turbopack.
- **Two time bases, two marks.** Requirement FR-11 asks for route line and checkpoint colours
  to show weather at arrival; the heatmap shows weather at a chosen hour. The centre line and
  dots are arrival risk, a wide translucent band is the slider hour, and the inspector keeps
  the two in separate sections. Without this a route could look safe or unsafe for the wrong
  time.
- **Arrival colouring uses the corridor geometry** from the heatmap data (simplified by about
  100 m), drawn over the route's own geometry, because it is already split per checkpoint.
- **The heatmap is a corridor, not a density heatmap**, so colour means a risk level and not
  how many points are nearby.
- **The slider only changes feature state.** Geometry is sent to the map once per analysis.

## Display rules

- Measurements are truncated, not rounded, so a displayed value never appears to cross a risk
  threshold the backend did not cross. Coverage below 100% is never shown as 100%.
- Times are shown as the clock time and offset in the API's string, not converted to the
  browser's zone. The departure field is sent exactly as typed.
- Unrecognised or missing risk values display as Unknown, never Low.

## Tooling

- Node 26 LTS through `devEngines.runtime`, so the system Node need not change.
- ESLint 9 and TypeScript 6, held back for plugin support (see the README's limitations).
- Next.js agent instruction files are turned off (`agentRules`, `experimental.agentUpgrade`).
- `NEXT_PUBLIC_EXPOSE_MAP=true` exposes the map object to Playwright so tests can read what is
  drawn. It is unset in normal builds.

## Visual design

Approved by the owner on 2026-12-06, applying the `frontend-design` skill within the product
brief. Recorded before the changes below were made.

**Direction: a dispatch board drawn in highway signage on a road atlas.** The reader is someone
deciding which way to send a loaded truck, so the tone is utilitarian and precise rather than
decorative.

- **Three surfaces.** Dark asphalt is what the user tells Spotter (the trip). Warm paper is the
  decision (recommendation and comparison). The map is the evidence.
- **What should be remembered:** interstate shields, a guide-sign recommendation, and a strip
  map of risk for each route, read one above the other.
- **Type:** Overpass for headings, Atkinson Hyperlegible Next for text, Overpass Mono for
  figures. At least 14 px for body text and 13 px for labels. Smaller sizes only for map
  credits, the scale bar and letters drawn on map markers.
- **Colour:** saturated colour means risk. Sign blue means an action. White and lane yellow are
  used for detail on asphalt.

Approved scope:

1. A route comparison in which all three summaries are visible together at 1440×900, without
   removing information or changing interactions.
2. A first screen with grouped trip fields, the map framed on the contiguous United States,
   and a short key to risk levels and ranking priorities. No sample routes or data.
3. Larger type, stronger contrast and clearer hierarchy.

Not approved, so not done: reordering results on phones, redesigning the forecast control,
and further motion, depth or loading-state work.

Parts of the skill set aside because the brief rules them out: gradient meshes, grain, custom
cursors, scroll-triggered effects, and layouts that break the grid at the map's expense.

Outcome, measured with test fixtures in Chromium:

- At 1440×900 all three route summaries are visible without scrolling. At 1280×720 the first
  two are. Long addresses, warnings or several notices push later cards down, and the panel
  scrolls.
- To make room, the side panel is wider (500 px from 1280, 520 px from 1440), so the map is
  narrower. From 1280 px the metric names are one column header instead of a label per card.
- Until the first comparison, the risk and ranking key covers the lower part of the map on
  desktop.
- The taller form pushed the loading and error panels below the fold at 1280×720. They are
  now scrolled into view when they appear, and new results start at the top of the panel.

## Heatmap legibility

Approved by the owner on 2026-12-06 after an investigation. Recorded before the changes were
made.

**Finding.** The slider did update the map, and the tests could prove it by reading
feature-state. But in calm weather every stretch is Low at every hour (a live Denver to Omaha
analysis was Low on all 23 stretches for all 49 hours, with wind of 8 to 12 mph), so the
correct picture does not change. Nothing on screen said so, and the band was a faint halo of
the same hue as the arrival line, so no change looked like a broken control.

**Approved changes, frontend only.**

- **A summary for the selected hour and route**, built only from values in the response: how
  many stretches are at each category, the highest wind, rain and snow among them, and whether
  any stretch changes category anywhere in 0 to 48 h. The highest value is a display
  aggregation of backend readings. It classifies nothing and is not a risk calculation.
- **A band that reads as its own mark.** Wider at every zoom, stronger opacity, a thin dark
  edge, and a gap of basemap-coloured white between the band and the arrival line. The palette
  is unchanged: FR-11 asks for the risk category, so there are no extra shades within Low and
  no invented variation.
- **Unknown stretches stay grey and hatched**, with darker stripes so the hatch is visible on
  the pale basemap.
- **Slider labels aligned** to the positions the thumb actually reaches.
- **Browser tests read pixels**, not only feature-state, for an all-Low, a mixed and an Unknown
  forecast on one fixed route.

Not changed: the backend, the API contract, thresholds, classifications, recommendations, and
what the slider is independent of (it never changes the recommendation).

Outcome, measured in Chromium with test fixtures:

- On one fixed route, the band's colour is read from screenshots at +0, +12, +24 and +48 h for
  an all-Low, a mixed and an Unknown forecast, and at zoom 4, 6, 8, 10 and 12 at least 8 px of
  band shows each side of the gap. The arrival line's colour does not change with the hour.
  Removing the gap layer makes these tests fail.
- All-Low and Unknown-section forecasts are the fixture with its readings rewritten, so they
  exist only in the tests.
- The summary adds height to the forecast panel, so the map is shorter: 614 px at 1440×900
  (about 644 before), 434 px at 1280×720 and 352 px at 1024×700. The existing minimum of 340 px
  at 1024×700 holds because the panel's spacing was tightened; the test was not changed.
- With live calm weather every stretch is still Low at every hour, so the band does not change
  colour. That is the correct picture, and the summary now says so.

## Deployment

Decided by the owner on 2026-12-06. The frontend is on Vercel (project
`spotter-weather-routing`, root `frontend/`) and calls the existing Render API; the backend
stays on Render and the TomTom key stays there. TomTom's terms were not reviewed further: this
is a temporary interview assessment, so the owner chose not to wait for that. Provider
attribution stays in the app. Settings and the reason for the overridden install and build
commands are in the [frontend README](../../../frontend/README.md#deploying-to-vercel-done-2026-12-06).

## Not decided

Whether the app is ever opened beyond the assessment. That would need the TomTom terms read
first ([attribution and terms](../../research/attribution-and-terms.md)).
