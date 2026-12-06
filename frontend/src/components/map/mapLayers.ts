/**
 * Source and layer definitions.
 *
 * Two time bases are drawn on purpose, and never share a mark:
 *   - the wide translucent band is the forecast at the slider time (feature-state);
 *   - the coloured centre line and the dots are the classification at arrival.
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

const BAND_WIDTH: ExpressionSpecification = [
  "interpolate",
  ["linear"],
  ["zoom"],
  3,
  12,
  6,
  22,
  10,
  38,
];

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
  return [
    {
      id: LAYERS.band,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: { "line-color": BAND_COLOR, "line-width": BAND_WIDTH, "line-opacity": 0.55 },
    },
    {
      // Hatching for Unknown stretches.
      id: LAYERS.bandUnknown,
      type: "line",
      source: SOURCES.corridor,
      filter: routeFilter(null),
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": BAND_WIDTH,
        "line-dasharray": [0.18, 0.32],
        "line-opacity": ["case", ["==", ["feature-state", "risk"], "unknown"], 0.95, 0],
      },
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
