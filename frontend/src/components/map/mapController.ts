/**
 * Imperative updates to one map instance. Geometry is sent once per analysis; moving the
 * slider only changes feature-state, and changing route only changes filters.
 */
import type { GeoJSONSource, Map as MapLibreMap } from "maplibre-gl";
import type { AnalysisResponse, RiskLevel } from "@/lib/api/types";
import {
  arrivalStretchCollection,
  checkpointCollection,
  corridorCollection,
  emptyCollection,
  heatmapCells,
  riskAtHour,
  routeBounds,
  routeCollection,
  type HeatmapCell,
} from "./mapData";
import {
  BAND_LAYER_IDS,
  bandLayers,
  checkpointFilter,
  checkpointLayers,
  LAYERS,
  otherRoutesFilter,
  routeFilter,
  routeLayers,
  SOURCES,
} from "./mapLayers";

export type ControlledMap = Pick<
  MapLibreMap,
  | "addSource"
  | "getSource"
  | "addLayer"
  | "getStyle"
  | "setFilter"
  | "setFeatureState"
  | "removeFeatureState"
  | "fitBounds"
  | "project"
  | "getContainer"
  | "easeTo"
>;

export type MapClick = { type: "checkpoint"; index: number } | { type: "route"; routeId: string };

export interface ClickedFeature {
  layerId: string;
  properties: Record<string, unknown>;
  /** Pixels from the pointer, for point features. */
  distance?: number;
}

export const CLICK_LAYERS = [LAYERS.checkpointHit, LAYERS.routeHit, LAYERS.band];

/**
 * What a click means. Checkpoints win, the nearest one when dots crowd together; then another route's line, unless the selected
 * route runs there too; then the forecast band, which picks the checkpoint it belongs to.
 */
export function resolveClick(
  features: ClickedFeature[],
  selectedRouteId: string | null,
): MapClick | null {
  const [checkpoint] = features
    .filter((f) => f.layerId === LAYERS.checkpointHit)
    .sort((a, b) => (a.distance ?? 0) - (b.distance ?? 0));
  if (checkpoint) return { type: "checkpoint", index: Number(checkpoint.properties.index) };

  const routeHits = features.filter((f) => f.layerId === LAYERS.routeHit);
  const onSelected = routeHits.some((f) => f.properties.route_id === selectedRouteId);
  if (!onSelected && routeHits[0]) {
    return { type: "route", routeId: String(routeHits[0].properties.route_id) };
  }

  const band = features.find((f) => f.layerId === LAYERS.band);
  if (band) return { type: "checkpoint", index: Number(band.properties.checkpoint_index) };
  return null;
}

export function createMapController(map: ControlledMap) {
  let analysis: AnalysisResponse | null = null;
  let routeId: string | null = null;
  let cells: HeatmapCell[] = [];
  let hour = 0;
  const shown = new Map<number, RiskLevel>();

  const source = (id: string) => map.getSource(id) as GeoJSONSource | undefined;
  const selectedRoute = () => analysis?.routes.find((route) => route.id === routeId);

  function paintHour() {
    for (const cell of cells) {
      const risk = riskAtHour(cell, hour);
      if (shown.get(cell.featureId) === risk) continue;
      shown.set(cell.featureId, risk);
      map.setFeatureState({ source: SOURCES.corridor, id: cell.featureId }, { risk });
    }
  }

  function paintSelection() {
    for (const id of [...BAND_LAYER_IDS, LAYERS.selectedCasing]) {
      map.setFilter(id, routeFilter(routeId));
    }
    for (const id of [LAYERS.altCasing, LAYERS.alt]) {
      map.setFilter(id, otherRoutesFilter(routeId));
    }
    const route = selectedRoute();
    source(SOURCES.checkpoints)?.setData(checkpointCollection(route));
    source(SOURCES.stretches)?.setData(
      analysis ? arrivalStretchCollection(analysis, route) : emptyCollection(),
    );
  }

  return {
    /** Adds empty sources and layers. Call once, after the style has loaded. */
    install() {
      for (const id of Object.values(SOURCES)) {
        map.addSource(id, { type: "geojson", data: emptyCollection() });
      }
      const style = map.getStyle();
      const firstLabel = style.layers?.find((layer) => layer.type === "symbol")?.id;
      for (const layer of bandLayers()) map.addLayer(layer, firstLabel);
      for (const layer of routeLayers()) map.addLayer(layer);
      for (const layer of checkpointLayers(Boolean(style.glyphs))) map.addLayer(layer);
    },

    setAnalysis(next: AnalysisResponse | null) {
      analysis = next;
      cells = next ? heatmapCells(next) : [];
      shown.clear();
      map.removeFeatureState({ source: SOURCES.corridor });
      source(SOURCES.corridor)?.setData(next ? corridorCollection(next) : emptyCollection());
      source(SOURCES.routes)?.setData(next ? routeCollection(next.routes) : emptyCollection());
      paintSelection();
      paintHour();
    },

    setSelectedRoute(next: string | null) {
      if (next === routeId) return;
      routeId = next;
      paintSelection();
    },

    setHour(next: number) {
      if (next === hour) return;
      hour = next;
      paintHour();
    },

    setSelectedCheckpoint(index: number | null) {
      map.setFilter(LAYERS.checkpointSelected, checkpointFilter(index));
    },

    /**
     * Moves the camera only if the checkpoint is out of sight: outside the view, or in the
     * left strip of `coveredLeft` pixels that the details card sits over.
     */
    revealCheckpoint(index: number, coveredLeft = 0) {
      const checkpoint = selectedRoute()?.checkpoints.find((c) => c.index === index);
      if (!checkpoint) return;
      const position: [number, number] = [checkpoint.longitude, checkpoint.latitude];
      const { x, y } = map.project(position);
      const { clientWidth, clientHeight } = map.getContainer();
      const margin = 20;
      const visible =
        x >= coveredLeft + margin &&
        x <= clientWidth - margin &&
        y >= margin &&
        y <= clientHeight - margin;
      if (!visible) map.easeTo({ center: position, offset: [coveredLeft / 2, 0] });
    },

    fitRoutes(padding: number) {
      const bounds = analysis ? routeBounds(analysis.routes) : null;
      if (bounds) map.fitBounds(bounds, { padding, maxZoom: 11, duration: 700 });
    },
  };
}

export type MapController = ReturnType<typeof createMapController>;
