# Spotter frontend

The web app for Spotter: a trip form, a comparison of up to three truck routes, a MapLibre
map with checkpoint weather, and a 0–48 hour weather heatmap. It is a static Next.js page that
calls the Django API directly from the browser. All routing, weather, risk, ranking and
heatmap values come from that API; nothing is recalculated here.

**Deployed for the interview assessment.** See [Before publishing](#before-publishing) for what is not legally cleared.

## Requirements

- pnpm 11 (the exact version is in `packageManager` in `package.json`)
- Node 26. If another version is installed, pnpm downloads Node 26 for this project's scripts
  (`devEngines.runtime`); the system installation is not changed.
- A browser with WebGL2 for the map. Without it, comparison and details still work.

## Run locally

```bash
cd frontend
```

```bash
pnpm install
```

```bash
cp .env.example .env.local
```

```bash
pnpm dev
```

Open http://localhost:3000. Use port 3000: the API's default CORS setting allows only that
origin.

`.env.local` decides which API is used:

| Variable                   | Required | Value                                                                                                                                                                 |
| -------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_API_BASE_URL` | Yes      | API base URL, without `/api/v1` or a trailing slash. `http://localhost:8000` for a [local backend](../backend/README.md), or `https://spotter-api-u91z.onrender.com`. |

The value is public (it is built into the browser bundle) and read at build time. This
project needs no secrets; TomTom credentials belong to the backend only.

The Render instance sleeps when idle, so the first request can take about a minute. The page
checks the API's health on load, which also wakes it. The API limits how many analyses one
client may run.

## Production build

```bash
pnpm build
```

```bash
pnpm start
```

## Commands

| Purpose                         | Command                             |
| ------------------------------- | ----------------------------------- |
| Unit and component tests        | `pnpm test`                         |
| Coverage                        | `pnpm test:coverage`                |
| Browser tests                   | `pnpm test:e2e`                     |
| Lint                            | `pnpm lint`                         |
| Format / check format           | `pnpm format` / `pnpm format:check` |
| Type check                      | `pnpm typecheck`                    |
| Everything except browser tests | `pnpm check`                        |

Browser tests need Chromium once: `pnpm exec playwright install chromium`. They build the app
and serve it on port 3100, so stop any `pnpm dev` first. The API and basemap are intercepted:
no network, keys or provider quota are used.

## Layout

```
src/
  app/            layout, the single page, global styles
  lib/api/        contract types, response validation, HTTP client, error wording
  lib/            form validation, formatting, risk colours and labels
  hooks/          analysis request state, retry countdown, service status
  components/
    Workspace     owns the selection: route, checkpoint, forecast hour, tab
    form/         trip form and submitted-trip summary
    routes/       recommendation, route cards, risk-by-mile strip
    details/      route details, checkpoint inspector
    map/          MapLibre component, controller, layers, GeoJSON builders
    timeline/     0–48 hour slider and legend
    status/       loading, errors, ambiguous time, warnings, disclosures
test/             Vitest tests and API fixtures
e2e/              Playwright tests
```

The fixtures are produced by the real backend service running against its fake providers:

```bash
PYTHONDONTWRITEBYTECODE=1 backend/.venv/bin/python frontend/test/fixtures/generate_fixtures.py
```

Run that from the repository root after a change to the API contract.

## How the map reads

- **Line and dots:** the risk at the estimated arrival time. This never changes with the slider.
- **Wide band:** the forecast for the selected hour after departure. It has a thin dark edge and
  a pale gap between it and the arrival line, so the two read as separate marks even when both
  are the same colour. Moving the slider sends no request and does not change the
  recommendation.
- **Summary under the slider:** for the selected route and hour, how many stretches are at each
  category, the highest wind, rain and snow among them, and whether any stretch changes
  category between +0 h and +48 h. Every figure is read from the response. The highest value is
  a display aggregation, not a risk calculation. In calm weather every stretch is Low at every
  hour, so the band correctly does not change colour; the summary says so.
- Colour is never the only signal: levels also have names and letters (L, M, H, S, X, ?), and
  Unknown is hatched.
- If the basemap cannot be loaded, routes are drawn on a blank background.

## Test results (2026-12-06, Node 26.14.0, macOS)

- Vitest: **194 passed, 0 failed, 0 skipped** in 8 files. Coverage of `src/` excluding
  `src/app/`: 96.95% statements, 89.22% branches, 97.57% functions, 98.34% lines.
- Playwright (Chromium, production build): **27 passed**, including a provider wait of almost
  twelve hours (the earlier 25 also passed three times in a row). Covers the main flows, map and heatmap state read back from MapLibre, the heatmap's colours
  read from screenshots (all-Low, mixed and Unknown forecasts on one fixed route at +0, +12,
  +24 and +48 h, and zoom 4 to 12), keyboard use, an axe
  scan, text sizes, what is visible without scrolling at 1440×900 and 1280×720, and 320,
  375, 768, 1024 and 1440 px widths.
- ESLint (no warnings allowed), Prettier check, `tsc` and `next build`: clean.

## Deploying to Vercel (done 2026-12-06)

Live at <https://spotter-weather-routing-nine.vercel.app>, project `spotter-weather-routing`
(Hobby team), built from `main` with **Root Directory** `frontend` and the Next.js preset.

Settings that matter:

- Node.js **26.x** (also set by `engines.node`). Vercel provided 26.13.1; the project asks for
  26.14 or newer in `devEngines.runtime`, and pnpm downloads that for its scripts, as it does
  locally.
- **Install and Build commands are overridden.** Vercel looks for `packageManager` at the
  repository root, which has no `package.json`, so it picked an old pnpm that cannot read the
  lockfile and crashes on Node 26. The install command installs the pnpm version named in
  `frontend/package.json` into `/tmp` (outside the project, because npm refuses to run in a
  folder whose `devEngines` it cannot satisfy), then runs `pnpm install --frozen-lockfile`.
  The build command is that pnpm's `build`. `ENABLE_EXPERIMENTAL_COREPACK=1` is set but has no
  effect here.
- `NEXT_PUBLIC_API_BASE_URL` = `https://spotter-api-u91z.onrender.com`, for Production and
  Preview. Changing it needs a new build. `NEXT_PUBLIC_EXPOSE_MAP` is not set.
- No provider key is in Vercel. The TomTom key stays on Render.

On Render, `CORS_ALLOWED_ORIGINS` must list the exact origin, with no trailing slash and no
wildcard. It now includes `https://spotter-weather-routing-nine.vercel.app` and
`http://localhost:3000`. Preview deployments and the other Vercel aliases have different
origins, so their API calls are blocked unless each is added.

Deploying: the project is connected to the GitHub repository, so every push to `main` builds
and deploys to production, and a push to another branch makes a preview. A branch named
`vercel-preview` exists at the first deployed commit and can be deleted.

## Before publishing

- **TomTom:** the binding developer terms have not been read, and whether results may be shown
  on a non-TomTom map is unresolved. This is not legally cleared. The owner decided on
  2026-12-06 that this does not block deploying a temporary interview assessment; the
  attribution in the app stays.
- **Open-Meteo:** the free API is for non-commercial use only.

Details: [attribution and terms review](../docs/research/attribution-and-terms.md).

## Limitations

- Tested in Chromium only; not in Safari, Firefox, on physical devices or with a screen reader.
- Results are held in memory, so reloading the page clears them.
- The coloured road stretches use the API's simplified corridor geometry, so they can differ
  very slightly from the full route line at close zoom.
- Where routes share a road, a click keeps the selected route.
- The basemap is a free third-party service with no uptime commitment.
- ESLint 9 and TypeScript 6 are used because the Next.js lint plugins do not yet support
  ESLint 10, and `typescript-eslint` does not yet support TypeScript 7.
