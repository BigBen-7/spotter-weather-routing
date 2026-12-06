/**
 * How the backend's classifications are shown. Presentation only: no thresholds,
 * no cargo rules and no classification live in the frontend.
 */
import type { RiskLevel } from "./api/types";

export interface RiskStyle {
  label: string;
  /** One-character cue on map markers, so colour is never the only signal. */
  code: string;
  fill: string;
  /** Text colour with enough contrast on `fill`. */
  text: string;
}

export const RISK_STYLES: Record<RiskLevel, RiskStyle> = {
  low: { label: "Low", code: "L", fill: "#1d7a46", text: "#ffffff" },
  moderate: { label: "Moderate", code: "M", fill: "#f0c31c", text: "#101b1f" },
  high: { label: "High", code: "H", fill: "#ec7210", text: "#101b1f" },
  severe: { label: "Severe", code: "S", fill: "#c4161c", text: "#ffffff" },
  no_travel: { label: "No Travel", code: "X", fill: "#4e1163", text: "#ffffff" },
  unknown: { label: "Unknown", code: "?", fill: "#8b9296", text: "#101b1f" },
};

/** Least to most serious, with Unknown last. Used for legends and drawing order only. */
export const RISK_ORDER: readonly RiskLevel[] = [
  "low",
  "moderate",
  "high",
  "severe",
  "no_travel",
  "unknown",
];

/** Anything the UI does not recognise is Unknown, never Low. */
export function asRiskLevel(value: unknown): RiskLevel {
  return typeof value === "string" && Object.hasOwn(RISK_STYLES, value)
    ? (value as RiskLevel)
    : "unknown";
}

export function riskStyle(value: unknown): RiskStyle {
  return RISK_STYLES[asRiskLevel(value)];
}

const UNAVAILABLE_REASONS: Record<string, string> = {
  timing_unavailable: "Arrival time could not be calculated",
  beyond_forecast_horizon: "Beyond the available forecast",
  retrieval_failed: "The weather request failed",
  rate_limited: "The weather provider's limit was reached",
  missing_values: "The weather provider returned no value",
};

export function describeUnavailable(reason: string): string {
  return UNAVAILABLE_REASONS[reason] ?? reason;
}

export const VARIABLE_LABELS: Record<string, string> = {
  wind: "Wind",
  rain: "Rain",
  snow: "Snow",
};
