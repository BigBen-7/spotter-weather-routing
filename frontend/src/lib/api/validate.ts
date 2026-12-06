/**
 * Structural check of a 200 response at the system boundary. It guards what the UI
 * dereferences; it does not re-validate backend values or business rules.
 */
import type { AnalysisResponse, ApiErrorBody } from "./types";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArrayOf(value: unknown, check: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.every(check);
}

const isString = (value: unknown) => typeof value === "string";

function isCheckpoint(value: unknown): boolean {
  return (
    isObject(value) &&
    typeof value.index === "number" &&
    isString(value.sample_id) &&
    typeof value.latitude === "number" &&
    typeof value.longitude === "number" &&
    isObject(value.risk) &&
    isString(value.risk.level) &&
    isObject(value.hazards) &&
    isObject(value.hazards.wind) &&
    isObject(value.hazards.rain) &&
    isObject(value.hazards.snow) &&
    Array.isArray(value.missing_variables)
  );
}

function isRoute(value: unknown): boolean {
  return (
    isObject(value) &&
    isString(value.id) &&
    (value.status === "eligible" || value.status === "excluded") &&
    Array.isArray(value.exclusion_reasons) &&
    Array.isArray(value.notices) &&
    isObject(value.metrics) &&
    isObject(value.metrics.miles_by_level) &&
    isObject(value.geometry) &&
    Array.isArray(value.geometry.coordinates) &&
    isArrayOf(value.checkpoints, isCheckpoint)
  );
}

function isHeatmap(value: unknown): boolean {
  return (
    isObject(value) &&
    isArrayOf(value.hours, (h) => isObject(h) && isString(h.time_local)) &&
    isArrayOf(value.samples, (s) => isObject(s) && isString(s.id) && Array.isArray(s.risk)) &&
    isObject(value.corridor) &&
    isArrayOf(
      value.corridor.features,
      (f) => isObject(f) && isObject(f.geometry) && isObject(f.properties),
    )
  );
}

export function isAnalysisResponse(value: unknown): value is AnalysisResponse {
  return (
    isObject(value) &&
    isObject(value.request) &&
    isObject(value.origin) &&
    isObject(value.destination) &&
    isObject(value.departure) &&
    isObject(value.forecast) &&
    isObject(value.route_count) &&
    isArrayOf(value.routes, isRoute) &&
    isObject(value.recommendation) &&
    isString(value.recommendation.label) &&
    Array.isArray(value.recommendation.ranked_route_ids) &&
    Array.isArray(value.recommendation.excluded_route_ids) &&
    Array.isArray(value.recommendation.tied_route_ids) &&
    isHeatmap(value.heatmap) &&
    Array.isArray(value.warnings) &&
    isArrayOf(value.disclosures, isString) &&
    Array.isArray(value.attribution)
  );
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  return (
    isObject(value) &&
    isObject(value.error) &&
    isString(value.error.code) &&
    isString(value.error.message)
  );
}
