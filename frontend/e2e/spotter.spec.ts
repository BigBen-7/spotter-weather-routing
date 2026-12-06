import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  corridorState,
  fail,
  fillAndSubmit,
  fixture,
  mapIdle,
  mockServices,
  succeed,
} from "./support";

const data = fixture("three-routes");

async function openResults(page: Page, answer = data) {
  const posts = await mockServices(page, [succeed(answer)]);
  await page.goto("/");
  await fillAndSubmit(page);
  await expect(page.getByTestId("recommendation")).toBeVisible();
  await mapIdle(page);
  return posts;
}

/** Page coordinates of a [longitude, latitude] position on the map. */
async function onScreen(page: Page, position: [number, number]) {
  const point = await page.evaluate((p) => window.spotterMap.project(p), position);
  const box = (await page.getByTestId("route-map").boundingBox())!;
  return { x: box.x + point.x, y: box.y + point.y };
}

async function expectHeatmapMatches(page: Page, hour: number, routeId: string) {
  const risk = new Map(data.heatmap.samples.map((s) => [s.id, s.risk[hour]]));
  await expect
    .poll(async () => {
      const drawn = await corridorState(page);
      return (
        drawn.length > 0 && drawn.every((f) => f.route === routeId && f.risk === risk.get(f.sample))
      );
    })
    .toBe(true);
}

async function noHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("compares routes and draws them on the map", async ({ page }, info) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const posts = await openResults(page);

    expect(posts).toEqual([
      {
        origin: "Denver, CO",
        destination: "Omaha, NE",
        departure_time: "2027-01-15T08:00",
        cargo_weight_lb: 35000,
        checkpoint_interval_miles: 25,
      },
    ]);
    await expect(page.getByTestId("recommendation")).toContainText("Route 3 recommended");
    await expect(page.getByTestId("route-card-route-1")).toContainText("Excluded");
    await expect(page.getByText("Test basemap credit")).toBeVisible();
    await expect(page.getByRole("img", { name: /Origin: Origin Town/ })).toBeVisible();
    await expect(page.getByRole("img", { name: /Destination: Destination City/ })).toBeVisible();

    // The worker ran and every route's geometry is on screen.
    const drawn = await page.evaluate(() => {
      const ids = new Set(
        window.spotterMap
          .queryRenderedFeatures({ layers: ["spotter-route-hit"] })
          .map((f) => f.properties.route_id as string),
      );
      return [...ids].sort();
    });
    expect(drawn).toEqual(["route-1", "route-2", "route-3"]);
    const bounds = await page.evaluate(() => window.spotterMap.getBounds().toArray());
    for (const route of data.routes) {
      for (const [lon, lat] of route.geometry.coordinates) {
        expect(lon).toBeGreaterThan(bounds[0]![0]!);
        expect(lon).toBeLessThan(bounds[1]![0]!);
        expect(lat).toBeGreaterThan(bounds[0]![1]!);
        expect(lat).toBeLessThan(bounds[1]![1]!);
      }
    }
    await page.screenshot({ path: info.outputPath("desktop-results.png"), animations: "disabled" });
    expect(errors).toEqual([]);
  });

  for (const name of ["three-routes", "none-eligible"] as const) {
    test(`shows every route summary without scrolling (${name})`, async ({ page }) => {
      const answer = fixture(name);
      await openResults(page, answer);
      for (const route of answer.routes) {
        await expect(page.getByTestId(`route-card-${route.id}`)).toBeInViewport({ ratio: 1 });
      }
      expect(await page.locator(".rail").evaluate((rail) => rail.scrollTop)).toBe(0);
    });
  }

  test("frames the contiguous United States above the start guide", async ({ page }) => {
    await mockServices(page, [succeed(data)]);
    await page.goto("/");
    await mapIdle(page);
    const guide = (await page
      .getByRole("region", { name: "How Spotter compares routes" })
      .boundingBox())!;
    const map = (await page.getByTestId("route-map").boundingBox())!;
    // The country's corners, as screen positions.
    for (const corner of [
      [-124.8, 49.4],
      [-66.9, 49.4],
      [-124.8, 24.5],
      [-66.9, 24.5],
    ] as [number, number][]) {
      const at = await onScreen(page, corner);
      expect(at.x).toBeGreaterThanOrEqual(map.x);
      expect(at.x).toBeLessThanOrEqual(map.x + map.width);
      expect(at.y).toBeGreaterThanOrEqual(map.y);
      expect(at.y).toBeLessThanOrEqual(guide.y);
    }
    // The guide does not cover the map credit.
    const credit = (await page.getByText("Test basemap credit").boundingBox())!;
    expect(guide.y + guide.height).toBeLessThanOrEqual(credit.y);
  });

  test("moves the heatmap through time without new requests", async ({ page }, info) => {
    const posts = await openResults(page);
    const verdict = await page.getByTestId("recommendation").textContent();
    const slider = page.getByRole("slider");

    await expectHeatmapMatches(page, 0, "route-3");
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(slider).toHaveValue("1");
    await slider.fill("24");
    await expectHeatmapMatches(page, 24, "route-3");
    await slider.fill("48");
    await expectHeatmapMatches(page, 48, "route-3");
    await expect(page.getByTestId("timeline-time")).toContainText("Sun 17 Jan, 08:00");
    await page.screenshot({ path: info.outputPath("desktop-hour-48.png"), animations: "disabled" });

    expect(posts).toHaveLength(1);
    expect(await page.getByTestId("recommendation").textContent()).toBe(verdict);
  });

  test("selects routes and checkpoints on the map and in the list", async ({ page }, info) => {
    await openResults(page);
    const excluded = data.routes[0]!;

    // A point on route 1 between two checkpoints, away from the other routes.
    const [from, to] = [excluded.checkpoints[3]!, excluded.checkpoints[4]!];
    const onRoute1 = await onScreen(page, [
      (from.longitude + to.longitude) / 2,
      (from.latitude + to.latitude) / 2,
    ]);
    await page.mouse.click(onRoute1.x, onRoute1.y);
    await expect(page.getByRole("heading", { name: "Weather heatmap: Route 1" })).toBeVisible();

    // Route 1's checkpoint dots are drawn by the worker, a moment after selection.
    await mapIdle(page);

    const checkpoint = excluded.checkpoints[4]!;
    const marker = await onScreen(page, [checkpoint.longitude, checkpoint.latitude]);
    await page.mouse.click(marker.x, marker.y);
    const inspector = page.getByTestId("inspector");
    await expect(inspector).toContainText("Mile 100 from origin");
    await expect(inspector).toContainText("No Travel");
    await expect(inspector).toContainText("47 mph");
    await page.screenshot({
      path: info.outputPath("desktop-inspector.png"),
      animations: "disabled",
    });

    await page.keyboard.press("Escape");
    await expect(inspector).toBeHidden();

    // Selecting from the list updates the map.
    await page.getByTestId("route-card-route-2").click();
    await expectHeatmapMatches(page, 0, "route-2");
    await page.getByRole("tab", { name: "Route details" }).click();
    await page.getByRole("button", { name: /Mile 100/ }).click();
    await expect(inspector).toContainText("Route 2");
    // The map stays where it was: the page itself never scrolled.
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await page.screenshot({ path: info.outputPath("desktop-details.png"), animations: "disabled" });
  });

  test("zooming keeps checkpoint markers usable", async ({ page }) => {
    await openResults(page);
    const checkpoint = data.routes[2]!.checkpoints[2]!;
    const position: [number, number] = [checkpoint.longitude, checkpoint.latitude];
    for (const zoom of [4, 11]) {
      await page.evaluate(([center, level]) => window.spotterMap.jumpTo({ center, zoom: level }), [
        position,
        zoom,
      ] as const);
      await mapIdle(page);
      const at = await onScreen(page, position);
      await page.mouse.click(at.x, at.y);
      await expect(page.getByTestId("inspector")).toContainText("Mile 50 from origin");
      await page.keyboard.press("Escape");
    }
  });

  test("shows no recommendation, Unknown and exclusions", async ({ page }, info) => {
    await openResults(page, fixture("none-eligible"));
    await expect(page.getByTestId("recommendation")).toContainText("No recommendation available");
    await expect(page.getByTestId("route-card-route-2")).toContainText("Required weather");
    await page.getByTestId("route-card-route-2").click();
    await mapIdle(page);
    await page.screenshot({
      path: info.outputPath("desktop-none-eligible.png"),
      animations: "disabled",
    });
  });

  test("still draws routes when the basemap is down", async ({ page }) => {
    await mockServices(page, [succeed(data)], { basemap: "down" });
    await page.goto("/");
    await expect(page.getByText(/basemap could not be loaded/)).toBeVisible();
    await fillAndSubmit(page);
    await expect(page.getByTestId("recommendation")).toBeVisible();
    await mapIdle(page);
    await expectHeatmapMatches(page, 0, "route-3");
  });

  test("handles an ambiguous departure and a rate limit", async ({ page }) => {
    const posts = await mockServices(page, [
      fail(422, "departure_time_ambiguous", "That time happens twice in America/Chicago.", {
        field: "departure_time",
        options: { earlier: "2027-11-07T01:30:00-05:00", later: "2027-11-07T01:30:00-06:00" },
      }),
      fail(429, "rate_limited", "Too many route analyses.", { retry_after_seconds: 3 }),
      succeed(data),
    ]);
    await page.goto("/");
    await fillAndSubmit(page);
    await page.getByRole("button", { name: /Earlier/i }).click();

    await expect(page.getByText(/You can try again in \d seconds/)).toBeVisible();
    await expect(page.getByRole("button", { name: /Try again in \d s/ })).toBeDisabled();
    await expect(page.getByText("You can try again now.")).toBeVisible();
    expect(posts).toHaveLength(2);

    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("recommendation")).toBeVisible();
    expect(posts.map((p) => p.departure_time_fold)).toEqual([undefined, "earlier", "earlier"]);
  });

  test("waits out a weather provider's rate limit before one more request", async ({ page }) => {
    await page.clock.install();
    const posts = await mockServices(page, [
      fail(503, "provider_rate_limited", "Open-Meteo rate limit reached.", {
        provider: "Open-Meteo",
        retry_after_seconds: 900,
      }),
      succeed(data),
    ]);
    await page.goto("/");
    await fillAndSubmit(page);

    const alert = page.locator("section.panel-error");
    await expect(alert).toContainText("A data provider's limit is reached");
    await expect(alert).toContainText("The weather provider (Open-Meteo) is temporarily limiting");
    await expect(alert).toContainText("You can try again in 15 min.");
    const retry = alert.getByRole("button", { name: "Try again" });
    await expect(retry).toBeDisabled();
    await expect(page.getByRole("button", { name: "Try again in 15 min" })).toBeDisabled();

    await page.clock.fastForward(600_000);
    await expect(alert).toContainText(/You can try again in 5 min( \d+ s)?\./);
    await expect(retry).toBeDisabled();
    await page.clock.fastForward(298_000);
    await expect(retry).toBeDisabled();
    expect(posts).toHaveLength(1); // nothing was sent while waiting

    await page.clock.fastForward(3_000);
    await expect(alert).toContainText("You can try again now.");
    await expect(retry).toBeEnabled();
    expect(posts).toHaveLength(1);

    await retry.click();
    await expect(page.getByTestId("recommendation")).toBeVisible();
    expect(posts).toHaveLength(2);
  });

  test("holds both controls for a daily limit of almost twelve hours", async ({ page }) => {
    await page.clock.install();
    const posts = await mockServices(page, [
      fail(503, "provider_rate_limited", "Open-Meteo rate limit reached.", {
        provider: "Open-Meteo",
        retry_after_seconds: 42_177,
      }),
      succeed(data),
    ]);
    await page.goto("/");
    await fillAndSubmit(page);

    const alert = page.locator("section.panel-error");
    await expect(alert).toContainText(/You can try again in 11 h 42 min \d+ s\./);
    const retry = alert.getByRole("button", { name: "Try again" });
    const submit = page.getByRole("button", { name: /^Try again in 11 h 4[23] min$/ });
    await expect(retry).toBeDisabled();
    await expect(submit).toBeDisabled();

    await page.clock.fastForward(40_000_000);
    await expect(alert).toContainText(/You can try again in 36 min \d+ s\./);
    await expect(retry).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Try again in 36 min \d+ s$/ })).toBeDisabled();
    expect(posts).toHaveLength(1);

    await page.clock.fastForward(2_200_000);
    await expect(alert).toContainText("You can try again now.");
    await expect(retry).toBeEnabled();
    expect(posts).toHaveLength(1);
    await retry.click();
    await expect(page.getByTestId("recommendation")).toBeVisible();
    expect(posts).toHaveLength(2);
  });

  test("has no detectable accessibility violations", async ({ page }) => {
    await mockServices(page, [succeed(data)]);
    await page.goto("/");
    const scan = async (state: string) => {
      const result = await new AxeBuilder({ page }).analyze();
      expect(
        result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`),
        state,
      ).toEqual([]);
    };
    await expect(page.getByText("Service ready")).toBeVisible();
    await scan("initial");

    await page.getByRole("button", { name: "Compare routes" }).click();
    await scan("invalid input");

    await fillAndSubmit(page);
    await expect(page.getByTestId("recommendation")).toBeVisible();
    await scan("comparison");

    await page.getByRole("tab", { name: "Route details" }).click();
    await page.getByRole("button", { name: /Mile 100/ }).click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    await scan("details and inspector");
  });

  test("can be driven by keyboard with visible focus", async ({ page }) => {
    await mockServices(page, [succeed(data)]);
    await page.goto("/");
    await page.getByLabel(/Origin/).focus();
    await page.keyboard.type("Denver, CO");
    await page.keyboard.press("Tab");
    await page.keyboard.type("Omaha, NE");
    await page.getByLabel("Departure date and time").fill("2027-01-15T08:00");
    await page.getByLabel(/Cargo weight/).focus();
    await page.keyboard.type("0");
    await page.keyboard.press("Tab");
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("radio", { name: "50 miles" })).toBeChecked();
    await page.keyboard.press("Tab");

    const submit = page.getByRole("button", { name: "Compare routes" });
    await expect(submit).toBeFocused();
    expect(await submit.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("recommendation")).toBeVisible();

    await page.getByTestId("route-card-route-2").getByRole("button").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Weather heatmap: Route 2" })).toBeVisible();
  });
});

/** Text drawn below 13px, ignoring the map canvas furniture (credits and scale). */
function smallText(page: Page) {
  return page.evaluate(() => {
    const found: string[] = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const el = node.parentElement;
      const text = node.textContent?.trim();
      if (!text || !el || !el.checkVisibility()) continue;
      if (el.closest("script, style, .maplibregl-map, .sr-only")) continue;
      if (parseFloat(getComputedStyle(el).fontSize) < 13) found.push(text);
    }
    return found;
  });
}

for (const width of [1440, 375]) {
  test(`has no interface text under 13px at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockServices(page, [succeed(data)]);
    await page.goto("/");
    await expect(page.getByText("Service ready")).toBeVisible();
    expect(await smallText(page)).toEqual([]);

    await fillAndSubmit(page);
    await expect(page.getByTestId("recommendation")).toBeVisible();
    expect(await smallText(page)).toEqual([]);

    await page.getByRole("tab", { name: "Route details" }).click();
    await page.getByRole("button", { name: /Mile 100/ }).click();
    await expect(page.getByTestId("inspector")).toBeVisible();
    expect(await smallText(page)).toEqual([]);
  });
}

test("keeps the whole form on a 1280×720 screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockServices(page, [succeed(data)]);
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Compare routes" })).toBeInViewport({ ratio: 1 });
});

test("brings the loading and error panels into view on a 1280×720 screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await mockServices(page, [
    () => new Promise<void>(() => {}), // never answers, so the loading panel stays
    fail(502, "routing_unavailable", "The routing provider could not be reached."),
  ]);
  await page.goto("/");
  await fillAndSubmit(page);
  const cancel = page.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeInViewport({ ratio: 1 });
  await cancel.click();
  await page.getByRole("button", { name: "Compare routes" }).click();
  await expect(page.locator(".panel-error")).toBeInViewport({ ratio: 1 });
});

test("shows new results from the top after the loading panel scrolled", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  let answer = () => {};
  const waiting = new Promise<void>((resolve) => (answer = resolve));
  await mockServices(page, [(route) => waiting.then(() => succeed(data)(route))]);
  await page.goto("/");
  await fillAndSubmit(page);
  const rail = page.locator(".rail");
  await expect.poll(() => rail.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  answer();
  await expect(page.getByTestId("recommendation")).toBeInViewport({ ratio: 1 });
  expect(await rail.evaluate((el) => el.scrollTop)).toBe(0);
});

for (const [name, viewport] of [
  ["phone", { width: 375, height: 812 }],
  ["small phone", { width: 320, height: 640 }],
  ["tablet", { width: 768, height: 1024 }],
  ["small laptop", { width: 1024, height: 700 }],
] as const) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch: viewport.width < 1024 });

    test("fits the screen with a usable map", async ({ page }, info) => {
      await mockServices(page, [succeed(data)]);
      await page.goto("/");
      await noHorizontalOverflow(page);
      await fillAndSubmit(page);
      await expect(page.getByTestId("recommendation")).toBeVisible();
      await mapIdle(page);
      await noHorizontalOverflow(page);

      const map = (await page.getByTestId("route-map").boundingBox())!;
      expect(map.height).toBeGreaterThanOrEqual(viewport.width < 1024 ? 380 : 340);
      expect(map.width).toBeGreaterThanOrEqual(Math.min(viewport.width, 600));
      await expect(page.getByText("Test basemap credit")).toBeVisible();
      await expect(page.getByRole("button", { name: "Zoom in" })).toBeVisible();
      await page.screenshot({
        path: info.outputPath(`${name}-page.png`),
        animations: "disabled",
        fullPage: true,
      });

      await page.getByRole("tab", { name: "Route details" }).click();
      await page.getByRole("button", { name: /Mile 100/ }).click();
      const inspector = page.getByTestId("inspector");
      await expect(inspector).toBeInViewport();
      await noHorizontalOverflow(page);
      await page.screenshot({
        path: info.outputPath(`${name}-inspector.png`),
        animations: "disabled",
      });
      await page.getByRole("button", { name: "Close details" }).click();
      await expect(inspector).toBeHidden();
    });
  });
}
