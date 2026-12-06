/**
 * The heatmap as it is drawn. One route stays selected throughout (the recommended Route 3)
 * and the same analysis is used at +0, +12, +24 and +48 h, so any difference on screen comes
 * from the slider alone. Colours are read from screenshots, not only from MapLibre.
 *
 * The all-Low and Unknown forecasts are the test fixture with its readings rewritten, so
 * they exist only here. The mixed forecast is the fixture as the backend produced it.
 */
import { expect, test, type Page } from "@playwright/test";
import {
  bandColors,
  hex,
  near,
  probes,
  readPixels,
  stretchesOf,
  widthAt,
  BACKGROUND,
  INK,
  type RGB,
} from "./pixels";
import { fillAndSubmit, fixture, mapIdle, mockServices, succeed } from "./support";
import { RISK_STYLES } from "../src/lib/risk";
import type { AnalysisResponse, RiskLevel } from "../src/lib/api/types";

const ROUTE = "route-3";
const HOURS = [0, 12, 24, 48];
/** Through the middle of each stretch, clear of the white ticks at its ends and the dots. */
const MIDDLE = Array.from({ length: 17 }, (_, i) => 0.3 + i * 0.025);

/**
 * The stretches in the middle of the route. Near the ends the other two routes run beside
 * this one, and their lines would be read as part of the band.
 */
const checked = (data: AnalysisResponse) => stretchesOf(data, ROUTE).slice(2, 7);

function allLow(): AnalysisResponse {
  const data = fixture("three-routes");
  for (const sample of data.heatmap.samples) sample.risk = sample.risk.map(() => "low");
  // Arrival colouring follows the same calm weather, so both marks agree.
  for (const route of data.routes) for (const c of route.checkpoints) c.risk.level = "low";
  return data;
}

function withUnknownSections(): AnalysisResponse {
  const data = fixture("three-routes");
  const stretches = stretchesOf(data, ROUTE);
  for (const hour of [12, 36]) {
    for (const stretch of stretches.slice(2, 5)) {
      const sample = data.heatmap.samples.find((s) => s.id === stretch.sampleId)!;
      sample.risk[hour] = "unknown";
    }
  }
  return data;
}

async function open(page: Page, data: AnalysisResponse) {
  const posts = await mockServices(page, [succeed(data)]);
  await page.goto("/");
  await fillAndSubmit(page);
  await expect(page.getByTestId("recommendation")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Weather heatmap: Route 3" })).toBeVisible();
  await mapIdle(page);
  return posts;
}

function levelAt(data: AnalysisResponse, sampleId: string, hour: number): RiskLevel {
  return data.heatmap.samples.find((s) => s.id === sampleId)!.risk[hour]!;
}

const mapScreenshot = (page: Page) =>
  page.getByTestId("route-map").screenshot({ animations: "disabled" });

/** Half of the gap and of the band, in pixels, at the current zoom. */
async function halves(page: Page) {
  const [band, gap] = await Promise.all([
    widthAt(page, "spotter-band", "line-width"),
    widthAt(page, "spotter-band-gap", "line-width"),
  ]);
  return { band: band / 2, gap: gap / 2 };
}

/**
 * Where the band should be drawn, stretch by stretch, for the hour on screen. Returns what
 * does not match; an empty list means every stretch shows its level's colour.
 */
/**
 * Which expected colour a pixel is. Stripe edges are anti-aliased, so a pixel between the
 * two Unknown colours counts as the stripe.
 */
function matchColor(pixel: RGB, expected: RGB[]) {
  const [base, stripe] = expected;
  if (!stripe) return near(pixel, base!) ? 0 : -1;
  if (near(pixel, base!)) return 0;
  const direction = stripe.map((c, i) => c - base![i]!);
  const along =
    direction.reduce((sum, d, i) => sum + d * (pixel[i]! - base![i]!), 0) /
    direction.reduce((sum, d) => sum + d * d, 0);
  const off = pixel.map((c, i) => c - (base![i]! + direction[i]! * along));
  return along >= 0 && along <= 1.05 && Math.hypot(...off) <= 8 ? 1 : -1;
}

async function bandMismatches(page: Page, data: AnalysisResponse, hour: number) {
  const { band, gap } = await halves(page);
  const middle = (band + gap) / 2;
  const png = await mapScreenshot(page);
  const problems: string[] = [];
  for (const stretch of checked(data)) {
    const level = levelAt(data, stretch.sampleId, hour);
    const expected = bandColors(level);
    const rows = await probes(page, stretch.coordinates, MIDDLE, [middle, -middle]);
    const seen = new Set<number>();
    for (const side of [0, 1]) {
      const points = rows.map((row) => row[side]!);
      const pixels = await readPixels(page, png, points);
      pixels.forEach((pixel, i) => {
        const match = matchColor(pixel, expected);
        if (match < 0) {
          problems.push(
            `stretch ${stretch.checkpointIndex} side ${side} ${level} at ${i}: got ${pixel}`,
          );
        } else {
          seen.add(match);
        }
      });
    }
    // Unknown is hatched, so both the grey and the stripe must appear along the stretch.
    if (level === "unknown" && seen.size < 2) {
      problems.push(`stretch ${stretch.checkpointIndex}: Unknown shows no stripes`);
    }
  }
  return problems;
}

/** Centre line colours: the arrival risk, which the slider must not touch. */
async function arrivalPixels(page: Page, data: AnalysisResponse) {
  const png = await mapScreenshot(page);
  const result: RGB[] = [];
  for (const stretch of checked(data)) {
    const [row] = await probes(page, stretch.coordinates, [0.3], [0]);
    result.push(...(await readPixels(page, png, [row![0]!])));
  }
  return result;
}

/**
 * Walking outwards from the arrival line there is its dark casing, then a pale gap, then the
 * band. Positions are searched, not fixed, since the line may sit a pixel off the corridor.
 */
async function separationProblems(page: Page, data: AnalysisResponse) {
  const png = await mapScreenshot(page);
  const steps = Array.from({ length: 30 }, (_, i) => i * 0.5);
  const problems: string[] = [];
  for (const stretch of checked(data)) {
    for (const side of [1, -1]) {
      const [row] = await probes(
        page,
        stretch.coordinates,
        [0.35],
        steps.map((o) => o * side),
      );
      const pixels = await readPixels(page, png, row!);
      const casing = pixels.findIndex((pixel) => near(pixel, INK, 40));
      const paleRun = pixels.slice(casing + 1).findIndex((pixel) => Math.min(...pixel) >= 215);
      const run = pixels.slice(casing + 1 + paleRun).findIndex((pixel) => Math.min(...pixel) < 215);
      if (casing < 0 || paleRun < 0 || run < 3) {
        problems.push(
          `stretch ${stretch.checkpointIndex} side ${side}: casing ${casing}, gap run ${run}`,
        );
      }
    }
  }
  return problems;
}

async function goToHour(page: Page, hour: number) {
  await page.getByRole("slider").fill(String(hour));
  await expect(page.getByTestId("hour-summary")).toContainText(`+${hour} h`);
  await mapIdle(page);
}

test.describe("heatmap on screen", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("an all-Low forecast is drawn as a visible Low band at every hour, apart from the arrival line", async ({
    page,
  }, info) => {
    const data = allLow();
    const posts = await open(page, data);
    const verdict = await page.getByTestId("recommendation").textContent();
    const stretches = stretchesOf(data, ROUTE).length;
    let arrival: RGB[] | undefined;

    for (const hour of HOURS) {
      await goToHour(page, hour);
      await expect
        .poll(() => bandMismatches(page, data, hour), { message: `band at +${hour} h` })
        .toEqual([]);
      await expect.poll(() => separationProblems(page, data)).toEqual([]);

      // The band is a real mark: it is not the basemap showing through.
      const { band, gap } = await halves(page);
      const [row] = await probes(page, checked(data)[2]!.coordinates, [0.5], [(band + gap) / 2]);
      const [pixel] = await readPixels(page, await mapScreenshot(page), [row![0]!]);
      expect(near(pixel!, BACKGROUND, 25)).toBe(false);

      const line = await arrivalPixels(page, data);
      arrival ??= line;
      expect(line).toEqual(arrival);
      for (const pixel of line) {
        expect(near(pixel, hex(RISK_STYLES.low.fill), 12)).toBe(true);
      }

      await expect(page.getByTestId("hour-summary")).toContainText(
        `Route 3 at +${hour} h: all ${stretches} stretches Low`,
      );
      await expect(page.getByTestId("hour-summary")).toContainText("peak wind");
      await expect(page.getByTestId("hour-changes")).toHaveText(
        "No risk-category changes from +0 h to +48 h.",
      );
      await page.screenshot({ path: info.outputPath(`all-low-h${hour}.png`) });
    }
    expect(posts).toHaveLength(1);
    expect(await page.getByTestId("recommendation").textContent()).toBe(verdict);
  });

  test("a mixed forecast changes the band in visible pixels while the arrival line stays put", async ({
    page,
  }, info) => {
    const data = fixture("three-routes");
    const posts = await open(page, data);
    const verdict = await page.getByTestId("recommendation").textContent();
    const before = await arrivalPixels(page, data);
    const summaries: string[] = [];
    const shots: Buffer[] = [];

    for (const hour of HOURS) {
      await goToHour(page, hour);
      await expect
        .poll(() => bandMismatches(page, data, hour), { message: `band at +${hour} h` })
        .toEqual([]);
      await expect.poll(() => separationProblems(page, data)).toEqual([]);
      expect(await arrivalPixels(page, data)).toEqual(before);
      summaries.push((await page.getByTestId("hour-summary").textContent())!);
      shots.push(await mapScreenshot(page));
      await page.screenshot({ path: info.outputPath(`mixed-h${hour}.png`) });
    }

    // The summary names the categories on screen at each hour.
    expect(summaries[0]).toContain("6 Low, 3 Moderate of 9 stretches");
    expect(summaries[1]).toContain("6 Low, 3 Moderate of 9 stretches");
    expect(summaries[2]).toContain("6 Low, 3 Severe of 9 stretches");
    expect(summaries[3]).toContain("all 9 stretches Unknown");
    await expect(page.getByTestId("hour-changes")).toHaveText(
      "Risk categories change on 9 of 9 stretches between +0 h and +48 h, first at +24 h.",
    );

    // +0 h and +12 h are the same forecast, so the same picture; +24 h and +48 h are not.
    expect(shots[0]!.equals(shots[1]!)).toBe(true);
    expect(shots[2]!.equals(shots[0]!)).toBe(false);
    expect(shots[3]!.equals(shots[2]!)).toBe(false);

    expect(posts).toHaveLength(1);
    expect(await page.getByTestId("recommendation").textContent()).toBe(verdict);
  });

  test("Unknown sections are hatched and say so in the summary", async ({ page }, info) => {
    const data = withUnknownSections();
    await open(page, data);
    for (const hour of HOURS) {
      await goToHour(page, hour);
      await expect
        .poll(() => bandMismatches(page, data, hour), { message: `band at +${hour} h` })
        .toEqual([]);
      await page.screenshot({ path: info.outputPath(`unknown-h${hour}.png`) });
    }
    await goToHour(page, 12);
    await expect(page.getByTestId("hour-summary")).toContainText("3 Unknown");
    await expect(page.getByTestId("hour-summary")).toContainText(
      "Unknown: no usable forecast value for those stretches at this hour.",
    );
  });

  test("the band and the arrival line stay distinguishable from far out to close in", async ({
    page,
  }, info) => {
    const data = fixture("three-routes");
    await open(page, data);
    await goToHour(page, 24);
    const stretch = stretchesOf(data, ROUTE)[4]!;
    const arrivalLevel = data.routes
      .find((route) => route.id === ROUTE)!
      .checkpoints.find((c) => c.index === stretch.checkpointIndex)!.risk.level;
    const bandColor = bandColors(levelAt(data, stretch.sampleId, 24))[0]!;
    const steps = Array.from({ length: 140 }, (_, i) => i * 0.5);

    /** How far the band shows beyond the gap on each side, its colour, and the line's colour. */
    async function measure() {
      const { band, gap } = await halves(page);
      const png = await mapScreenshot(page);
      const sides = [];
      for (const side of [1, -1]) {
        const [row] = await probes(
          page,
          stretch.coordinates,
          [0.5],
          steps.map((o) => o * side),
        );
        const pixels = await readPixels(page, png, row!);
        let outer = gap;
        for (const [i, offset] of steps.entries()) {
          if (offset < gap) continue;
          if (near(pixels[i]!, BACKGROUND, 10)) break;
          outer = offset;
        }
        sides.push({
          visible: outer - gap,
          colorOk: near(pixels[Math.round((band + gap) / 2 / 0.5)]!, bandColor, 8),
        });
      }
      const [centre] = await probes(page, stretch.coordinates, [0.5], [0]);
      const [line] = await readPixels(page, png, [centre![0]!]);
      return { sides, lineOk: near(line!, hex(RISK_STYLES[arrivalLevel].fill), 12) };
    }

    for (const zoom of [4, 6, 8, 10, 12]) {
      // Centre on a point of the stretch so it is on screen at every zoom.
      await page.evaluate(
        ({ zoom, coordinates }) => {
          window.spotterMap.jumpTo({
            zoom,
            center: coordinates[Math.floor(coordinates.length / 2)]!,
          });
        },
        { zoom, coordinates: stretch.coordinates },
      );
      await mapIdle(page);
      await expect
        .poll(
          async () => {
            const result = await measure();
            return [
              ...result.sides.map((side) => side.visible >= 8 && side.colorOk),
              result.lineOk,
            ];
          },
          { message: `band and line at zoom ${zoom}` },
        )
        .toEqual([true, true, true]);
      await page.getByTestId("route-map").screenshot({ path: info.outputPath(`zoom-${zoom}.png`) });
    }
  });
});
