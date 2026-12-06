/**
 * Pure GeoJSON builders. They rearrange backend data for drawing: coordinates stay in
 * [longitude, latitude] order and risk values are copied, never computed.
 */
import type { Feature, FeatureCollection, LineString, Point, Position } from "geojson";
import type { AnalysisResponse, CorridorProperties, RiskLevel, Route } from "@/lib/api/types";
import { asRiskLevel, riskStyle } from "@/lib/risk";

/** [[west, south], [east, north]] */
export type Bounds = [[number, number], [number, number]];

export function emptyCollection(): FeatureCollection {
  return { type: "FeatureCollection", features: [] };
}

export function routeCollection(
  routes: Route[],
): FeatureCollection<LineString, { route_id: string }> {
  return {
    type: "FeatureCollection",
    features: routes.map((route) => ({
      type: "Feature",
      properties: { route_id: route.id },
      geometry: route.geometry,
    })),
  };
}

export type CorridorFeatureWithId = Feature<LineString, CorridorProperties> & { id: number };

/** The backend corridor with a numeric id per feature, which feature-state needs. */
export function corridorCollection(
  analysis: AnalysisResponse,
): FeatureCollection<LineString, CorridorProperties> & { features: CorridorFeatureWithId[] } {
  return {
    type: "FeatureCollection",
    features: analysis.heatmap.corridor.features.map((feature, index) => ({
      ...feature,
      id: index,
    })),
  };
}

export interface HeatmapCell {
  featureId: number;
  routeId: string;
  /** The sample's hourly classifications, indexed by hour 0-48. */
  risk: readonly RiskLevel[];
}

/** Joins every corridor feature to its sample by `sample_id`, once per analysis. */
export function heatmapCells(analysis: AnalysisResponse): HeatmapCell[] {
  const samples = new Map(analysis.heatmap.samples.map((sample) => [sample.id, sample]));
  return analysis.heatmap.corridor.features.map((feature, index) => ({
    featureId: index,
    routeId: feature.properties.route_id,
    risk: samples.get(feature.properties.sample_id)?.risk ?? [],
  }));
}

/** A missing sample or hour is Unknown, never Low. */
export function riskAtHour(cell: Pick<HeatmapCell, "risk">, hour: number): RiskLevel {
  return asRiskLevel(cell.risk[hour]);
}

export interface CheckpointProperties {
  index: number;
  risk: RiskLevel;
  code: string;
  /** Draws the most serious markers on top when they overlap. */
  rank: number;
}

const DRAW_RANK: Record<RiskLevel, number> = {
  low: 0,
  moderate: 1,
  unknown: 2,
  high: 3,
  severe: 4,
  no_travel: 5,
};

/** Checkpoint markers, coloured by the backend's classification at arrival. */
export function checkpointCollection(
  route: Route | undefined,
): FeatureCollection<Point, CheckpointProperties> {
  return {
    type: "FeatureCollection",
    features: (route?.checkpoints ?? []).map((checkpoint) => {
      const risk = asRiskLevel(checkpoint.risk.level);
      return {
        type: "Feature",
        geometry: { type: "Point", coordinates: [checkpoint.longitude, checkpoint.latitude] },
        properties: {
          index: checkpoint.index,
          risk,
          code: riskStyle(risk).code,
          rank: DRAW_RANK[risk],
        },
      };
    }),
  };
}

/**
 * The selected route's road stretches (the backend corridor lines), each carrying the
 * classification of its checkpoint at arrival.
 */
export function arrivalStretchCollection(
  analysis: AnalysisResponse,
  route: Route | undefined,
): FeatureCollection<LineString, { risk: RiskLevel; checkpoint_index: number }> {
  if (!route) return { type: "FeatureCollection", features: [] };
  const risks = new Map(route.checkpoints.map((c) => [c.index, asRiskLevel(c.risk.level)]));
  return {
    type: "FeatureCollection",
    features: analysis.heatmap.corridor.features
      .filter((feature) => feature.properties.route_id === route.id)
      .map((feature) => ({
        type: "Feature",
        geometry: feature.geometry,
        properties: {
          risk: risks.get(feature.properties.checkpoint_index) ?? "unknown",
          checkpoint_index: feature.properties.checkpoint_index,
        },
      })),
  };
}

export function boundsOf(positions: Iterable<Position>): Bounds | null {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const [longitude, latitude] of positions) {
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) continue;
    west = Math.min(west, longitude!);
    east = Math.max(east, longitude!);
    south = Math.min(south, latitude!);
    north = Math.max(north, latitude!);
  }
  return west === Infinity
    ? null
    : [
        [west, south],
        [east, north],
      ];
}

export function routeBounds(routes: Route[]): Bounds | null {
  return boundsOf(routes.flatMap((route) => route.geometry.coordinates));
}
