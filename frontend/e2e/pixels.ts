/**
 * Reading what the map actually shows. These helpers take a screenshot of the map and read
 * pixels at points laid out from the corridor geometry, so a test fails when the band is
 * not visible, not only when MapLibre's feature-state is wrong.
 *
 * The stand-in basemap in `support.ts` is one flat colour, so what a band pixel should look
 * like is known exactly: the band colour at the band's opacity over that background.
 */
import type { Page } from "@playwright/test";
import { BAND_OPACITY } from "../src/components/map/mapLayers";
import type { AnalysisResponse, RiskLevel } from "../src/lib/api/types";
import { RISK_STYLES } from "../src/lib/risk";

export type RGB = [number, number, number];

export const BACKGROUND: RGB = [0xe9, 0xe7, 0xdf];
export const INK: RGB = [0x10, 0x1b, 0x1f];
const STRIPE: RGB = [0x25, 0x32, 0x3a];
const STRIPE_OPACITY = 0.6;

export function hex(color: string): RGB {
  const value = Number.parseInt(color.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

export function mix(top: RGB, opacity: number, under: RGB): RGB {
  return top.map((channel, i) => channel * opacity + under[i]! * (1 - opacity)) as RGB;
}

export const near = (a: RGB, b: RGB, tolerance = 8) =>
  a.every((channel, i) => Math.abs(channel - b[i]!) <= tolerance);

/** The colours the band can show for a level over the stand-in basemap. */
export function bandColors(level: RiskLevel): RGB[] {
  const base = mix(hex(RISK_STYLES[level].fill), BAND_OPACITY, BACKGROUND);
  return level === "unknown" ? [base, mix(STRIPE, STRIPE_OPACITY, base)] : [base];
}

/** The stretches of one route in corridor order, with their checkpoint and sample. */
export function stretchesOf(data: AnalysisResponse, routeId: string) {
  return data.heatmap.corridor.features
    .filter((feature) => feature.properties.route_id === routeId)
    .map((feature) => ({
      coordinates: feature.geometry.coordinates as [number, number][],
      checkpointIndex: feature.properties.checkpoint_index,
      sampleId: feature.properties.sample_id,
    }));
}

export type Probe = { x: number; y: number };

/**
 * Points at `offsets` pixels to one side of the stretch's line, at each fraction of its
 * length. Coordinates are relative to the map's container.
 */
export function probes(
  page: Page,
  coordinates: [number, number][],
  fractions: number[],
  offsets: number[],
) {
  return page.evaluate(
    ({ coordinates, fractions, offsets }) => {
      const points = coordinates.map((c) => window.spotterMap.project(c));
      const lengths = [0];
      for (let i = 1; i < points.length; i++) {
        lengths.push(
          lengths[i - 1]! +
            Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y),
        );
      }
      const total = lengths.at(-1)!;
      return fractions.map((fraction) => {
        const at = total * fraction;
        let i = 1;
        while (i < points.length - 1 && lengths[i]! < at) i++;
        const a = points[i - 1]!;
        const b = points[i]!;
        const span = lengths[i]! - lengths[i - 1]! || 1;
        const t = (at - lengths[i - 1]!) / span;
        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;
        const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const normal = { x: -(b.y - a.y) / length, y: (b.x - a.x) / length };
        return offsets.map((offset) => ({ x: x + normal.x * offset, y: y + normal.y * offset }));
      });
    },
    { coordinates, fractions, offsets },
  ) as Promise<Probe[][]>;
}

/** Colours of a screenshot's pixels at the given points. */
export function readPixels(page: Page, png: Buffer, points: Probe[]) {
  return page.evaluate(
    async ({ data, points }) => {
      const bitmap = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${data}`)).blob(),
      );
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      return points.map(({ x, y }) => {
        const [r, g, b] = context.getImageData(Math.round(x), Math.round(y), 1, 1).data;
        return [r!, g!, b!] as [number, number, number];
      });
    },
    { data: png.toString("base64"), points },
  ) as Promise<RGB[]>;
}

/** The value of a zoom-interpolated paint property, in pixels, at the map's current zoom. */
export function widthAt(page: Page, layer: string, property: "line-width") {
  return page.evaluate(
    ({ layer, property }) => {
      const map = window.spotterMap;
      const expression = map.getPaintProperty(layer, property) as unknown[];
      const zoom = map.getZoom();
      const stops = expression.slice(3) as number[];
      if (zoom <= stops[0]!) return stops[1]!;
      for (let i = 2; i < stops.length; i += 2) {
        if (zoom <= stops[i]!) {
          const t = (zoom - stops[i - 2]!) / (stops[i]! - stops[i - 2]!);
          return stops[i - 1]! + (stops[i + 1]! - stops[i - 1]!) * t;
        }
      }
      return stops.at(-1)!;
    },
    { layer, property },
  );
}
