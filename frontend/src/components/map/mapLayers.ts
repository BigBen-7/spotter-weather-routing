/**
 * Source and layer definitions.
 *
 * Two time bases are drawn on purpose, and never share a mark:
 *   - the wide band is the forecast at the slider time (feature-state);
 *   - the coloured centre line and the dots are the classification at arrival.
 *
 * From the middle outwards: the arrival line, its dark casing, a pale gap, then the band
 * with a thin dark edge. The gap and the edge are what keep the two marks apart when both
 * are the same colour, as they are in calm weather.
 */
import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";
import { RISK_ORDER, RISK_STYLES } from "@/lib/risk";

export const SOURCES = {
  corridor: "spotter-corridor",
  routes: "spotter-routes",
  stretches: "spotter-stretches",
  checkpoints: "spotter-checkpoints",
} as const;

export const LAYERS = {
  band: "spotter-band",
  bandUnknown: "spotter-band-unknown",
  bandEdge: "spotter-band-edge",
  bandGap: "spotter-band-gap",
  altCasing: "spotter-alt-casing",
  alt: "spotter-alt",
  selectedCasing: "spotter-selected-casing",
  stretches: "spotter-stretches",
  stretchesUnknown: "spotter-stretches-unknown",
  routeHit: "spotter-route-hit",
  checkpoints: "spotter-checkpoints",
  checkpointSelected: "spotter-checkpoint-selected",
  checkpointCodes: "spotter-checkpoint-codes",
  checkpointHit: "spotter-checkpoint-hit",
} as const;

const INK = "#101b1f";
const ROUND: { "line-cap": "round"; "line-join": "round" } = {
  "line-cap": "round",
  "line-join": "round",
};

function matchRisk(input: ExpressionSpecification, pick: "fill" | "text"): ExpressionSpecification {
  const pairs = RISK_ORDER.filter((level) => level !== "unknown").flatMap((level) => [
    level,
    RISK_STYLES[level][pick],
  ]);
  // The fallback is Unknown, so a value that is not set is never drawn as safe.
  return [
    "match",
    input,
    ...pairs,
    RISK_STYLES.unknown[pick],
  ] as unknown as ExpressionSpecification;
}

export const BAND_COLOR = matchRisk(["feature-state", "risk"], "fill");

/** How strongly the band covers the basemap. Colours stay the risk palette's own. */
export const BAND_OPACITY = 0.8;

/** Unknown stripes are drawn only where the stretch is Unknown. */
const UNKNOWN_STRIPE = "#25323a";

/**
 * Width of the band, in pixels, by zoom. The band is wider than the arrival line's casing
 * (9 px) plus its gap, so a strip at least 8 px wide shows on each side at every zoom.
 */
export const BAND_WIDTH: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  3,
  30,
  6,
  38,
  10,
  54,
  13,
  72,
];

/** The pale gap that keeps the band off the arrival line: its casing plus 2 to 4 px a side. */
export const BAND_GAP: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  3,
  13,
  6,
  15,
  10,
  17,
];

export const BAND_LAYER_IDS = [LAYERS.band, LAYERS.bandUnknown, LAYERS.bandEdge, LAYERS.bandGap];

export function routeFilter(routeId: string | null): ExpressionSpecification {
  return ["==", ["get", "route_id"], routeId ?? ""];
}

export function otherRoutesFilter(routeId: string | null): ExpressionSpecification {
  return ["!=", ["get", "route_id"], routeId ?? ""];
}

export function checkpointFilter(index: number | null): ExpressionSpecification {
  return ["==", ["get", "index"], index ?? -1];
}

/** Drawn under the basemap's labels so place names stay readable. */
export function bandLayers(): LayerSpecification[] {
  const layout = { "line-cap": "butt" as const, "line-join": "round" as const };
  return [
    {
      id: LAYERS.band,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      layout,
      paint: { "line-color": BAND_COLOR, "line-width": BAND_WIDTH, "line-opacity": BAND_OPACITY },
    },
    {
      // Dark stripes across Unknown stretches, so they read as hatched and not as a pale fill.
      id: LAYERS.bandUnknown,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      layout,
      paint: {
        "line-color": UNKNOWN_STRIPE,
        "line-width": BAND_WIDTH,
        "line-dasharray": [0.1, 0.2],
        "line-opacity": ["case", ["==", ["feature-state", "risk"], "unknown"], 0.6, 0],
      },
    },
    {
      // Two thin dark lines just outside the band's edges.
      id: LAYERS.bandEdge,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      // Butt ends: a round cap on a gap-width line is as wide as the whole band.
      layout,
      paint: {
        "line-color": INK,
        "line-width": 1.5,
        "line-gap-width": BAND_WIDTH,
        "line-opacity": 0.55,
      },
    },
    {
      id: LAYERS.bandGap,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      layout,
      paint: { "line-color": "#ffffff", "line-width": BAND_GAP, "line-opacity": 0.92 },
    },
  ];
}

export function routeLayers(): LayerSpecification[] {
  return [
    {
      id: LAYERS.altCasing,
      type: "line",
      source: SOURCES.routes,
      filter: otherRoutesFilter(null),
      layout: ROUND,
      paint: { "line-color": "#ffffff", "line-width": 7 },
    },
    {
      id: LAYERS.alt,
      type: "line",
      source: SOURCES.routes,
      filter: otherRoutesFilter(null),
      layout: ROUND,
      paint: { "line-color": "#5f6d73", "line-width": 3.5 },
    },
    {
      id: LAYERS.selectedCasing,
      type: "line",
      source: SOURCES.routes,
      filter: routeFilter(null),
      layout: ROUND,
      paint: { "line-color": INK, "line-width": 9 },
    },
    {
      id: LAYERS.stretches,
      type: "line",
      source: SOURCES.stretches,
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: { "line-color": matchRisk(["get", "risk"], "fill"), "line-width": 5 },
    },
    {
      id: LAYERS.stretchesUnknown,
      type: "line",
      source: SOURCES.stretches,
      filter: ["==", ["get", "risk"], "unknown"],
      paint: { "line-color": "#ffffff", "line-width": 5, "line-dasharray": [0.8, 1] },
    },
    {
      id: LAYERS.routeHit,
      type: "line",
      source: SOURCES.routes,
      layout: ROUND,
      paint: { "line-color": INK, "line-width": 18, "line-opacity": 0 },
    },
  ];
}

const DOT_RADIUS: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  3,
  3,
  6,
  6,
  10,
  9,
];

export function checkpointLayers(hasGlyphs: boolean): LayerSpecification[] {
  const layers: LayerSpecification[] = [
    {
      id: LAYERS.checkpoints,
      type: "circle",
      source: SOURCES.checkpoints,
      layout: { "circle-sort-key": ["get", "rank"] },
      paint: {
        "circle-radius": DOT_RADIUS,
        "circle-color": matchRisk(["get", "risk"], "fill"),
        "circle-stroke-color": ["case", ["==", ["get", "risk"], "unknown"], INK, "#ffffff"],
        "circle-stroke-width": 1.5,
      },
    },
    {
      id: LAYERS.checkpointSelected,
      type: "circle",
      source: SOURCES.checkpoints,
      filter: checkpointFilter(null),
      paint: {
        "circle-radius": 13,
        "circle-color": "rgba(0,0,0,0)",
        "circle-stroke-color": "#1b4fc4",
        "circle-stroke-width": 3.5,
      },
    },
  ];
  if (hasGlyphs) {
    layers.push({
      id: LAYERS.checkpointCodes,
      type: "symbol",
      source: SOURCES.checkpoints,
      minzoom: 6,
      layout: {
        "text-field": ["get", "code"],
        "text-font": ["Noto Sans Bold"],
        "text-size": 9.5,
        // Serious markers keep their letter when letters collide.
        "symbol-sort-key": ["-", 0, ["get", "rank"]],
      },
      paint: { "text-color": matchRisk(["get", "risk"], "text") },
    });
  }
  layers.push({
    id: LAYERS.checkpointHit,
    type: "circle",
    source: SOURCES.checkpoints,
    paint: { "circle-radius": 14, "circle-color": INK, "circle-opacity": 0 },
  });
  return layers;
}
