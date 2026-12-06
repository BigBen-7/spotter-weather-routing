import type { Page, Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Map as MapLibreMap } from "maplibre-gl";
import type { AnalysisRequest, AnalysisResponse } from "../src/lib/api/types";

declare global {
  interface Window {
    spotterMap: MapLibreMap;
  }
}

export function fixture(name: "three-routes" | "fewer-routes" | "none-eligible"): AnalysisResponse {
  const url = new URL(`../test/fixtures/${name}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, "utf8")) as AnalysisResponse;
}

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-headers": "content-type",
};

export function reply(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, headers: CORS, json: body });
}

/** A stand-in basemap with a credit line, so attribution can be asserted offline. */
const STYLE = {
  version: 8,
  sources: {
    stand_in: {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
      attribution: "Test basemap credit",
    },
  },
  layers: [
    { id: "background", type: "background", paint: { "background-color": "#e9e7df" } },
    { id: "stand-in", type: "line", source: "stand_in" },
  ],
};

/**
 * Mocks the basemap and the API. `answers` are returned to analysis requests in turn;
 * the returned list records every request body that was sent.
 */
export async function mockServices(
  page: Page,
  answers: ((route: Route) => Promise<void>)[],
  options: { basemap?: "ok" | "down" } = {},
) {
  const posts: AnalysisRequest[] = [];
  await page.route("https://tiles.openfreemap.org/**", (route) =>
    options.basemap === "down" ? route.abort() : reply(route, STYLE),
  );
  await page.route("https://api.spotter.test/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: CORS });
    if (request.url().endsWith("/api/v1/health")) {
      return reply(route, { status: "ok", routing_configured: true });
    }
    posts.push(request.postDataJSON() as AnalysisRequest);
    const answer = answers[Math.min(posts.length, answers.length) - 1]!;
    return answer(route);
  });
  return posts;
}

export const succeed = (data: AnalysisResponse) => (route: Route) => reply(route, data);

export const fail =
  (status: number, code: string, message: string, details: object = {}) =>
  (route: Route) =>
    reply(route, { error: { code, message, details } }, status);

export async function fillAndSubmit(page: Page) {
  await page.getByLabel(/Origin/).fill("Denver, CO");
  await page.getByLabel(/Destination/).fill("Omaha, NE");
  await page.getByLabel("Departure date and time").fill("2027-01-15T08:00");
  await page.getByLabel(/Cargo weight/).fill("35000");
  await page.getByRole("button", { name: "Compare routes" }).click();
}

export async function mapIdle(page: Page) {
  await page.locator('[data-testid="route-map"][data-ready="true"]').waitFor();
  await page.waitForFunction(() => window.spotterMap?.loaded() && !window.spotterMap.isMoving());
}

/** What the map is actually drawing, read back from MapLibre. */
export function corridorState(page: Page) {
  return page.evaluate(() => {
    const map = window.spotterMap;
    const band = map.queryRenderedFeatures({ layers: ["spotter-band"] });
    const byFeature = new Map<number, { route: string; sample: string; risk: unknown }>();
    for (const feature of band) {
      byFeature.set(feature.id as number, {
        route: feature.properties.route_id as string,
        sample: feature.properties.sample_id as string,
        risk: map.getFeatureState({ source: "spotter-corridor", id: feature.id! }).risk,
      });
    }
    return [...byFeature.values()];
  });
}
