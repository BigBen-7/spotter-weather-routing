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
  limit. A 429 shows a countdown from `retry_after_seconds` and a manual retry.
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

## Not decided

Public deployment. It waits on the owner's review of TomTom's terms
([attribution and terms](../../research/attribution-and-terms.md)).
