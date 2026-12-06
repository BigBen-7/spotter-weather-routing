/**
 * A plain-words summary of what the heatmap holds for one route at one hour.
 *
 * Every figure is read from the backend response: categories are counted, never recomputed,
 * and "peak" values are the largest backend reading among the route's stretches. That is a
 * display aggregation, not a risk calculation, and nothing here classifies weather.
 */
import type { AnalysisResponse, HeatmapSample, RiskLevel } from "./api/types";
import { formatPrecipitation, formatSpeed, routeName } from "./format";
import { asRiskLevel, RISK_ORDER, riskStyle } from "./risk";

/** The heatmap covers hours 0 to 48. */
const HOURS = 49;

export interface RouteForecast {
  routeId: string;
  /** One entry per corridor stretch of the route; undefined when its sample is missing. */
  stretches: (HeatmapSample | undefined)[];
  /** How many stretches change category at some hour between +0 h and +48 h. */
  changing: number;
  /** The earliest hour at which any stretch differs from the previous hour. */
  firstChangeHour: number | null;
}

export interface Peak {
  /** Largest reading, or null when no stretch has one. */
  max: number | null;
  /** Stretches with no reading at this hour. */
  missing: number;
}

export interface HourSummary {
  routeId: string;
  hour: number;
  stretches: number;
  counts: Record<RiskLevel, number>;
  wind: Peak;
  rain: Peak;
  snow: Peak;
  changing: number;
  firstChangeHour: number | null;
}

function levelsOf(sample: HeatmapSample | undefined): RiskLevel[] {
  return Array.from({ length: HOURS }, (_, hour) => asRiskLevel(sample?.risk[hour]));
}

/** Joins the route's corridor stretches to their samples and finds the category changes. */
export function buildRouteForecast(data: AnalysisResponse, routeId: string): RouteForecast {
  const samples = new Map(data.heatmap.samples.map((sample) => [sample.id, sample]));
  const stretches = data.heatmap.corridor.features
    .filter((feature) => feature.properties.route_id === routeId)
    .map((feature) => samples.get(feature.properties.sample_id));

  let changing = 0;
  let firstChangeHour: number | null = null;
  for (const sample of stretches) {
    const levels = levelsOf(sample);
    const change = levels.findIndex((level, hour) => hour > 0 && level !== levels[hour - 1]);
    if (change < 0) continue;
    changing += 1;
    firstChangeHour = firstChangeHour === null ? change : Math.min(firstChangeHour, change);
  }
  return { routeId, stretches, changing, firstChangeHour };
}

function peak(
  forecast: RouteForecast,
  hour: number,
  pick: (sample: HeatmapSample) => (number | null)[],
): Peak {
  let max: number | null = null;
  let missing = 0;
  for (const sample of forecast.stretches) {
    const value = sample ? pick(sample)[hour] : null;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      missing += 1;
    } else if (max === null || value > max) {
      max = value;
    }
  }
  return { max, missing };
}

export function summarizeHour(forecast: RouteForecast, hour: number): HourSummary {
  const counts = Object.fromEntries(RISK_ORDER.map((level) => [level, 0])) as Record<
    RiskLevel,
    number
  >;
  for (const sample of forecast.stretches) counts[asRiskLevel(sample?.risk[hour])] += 1;
  return {
    routeId: forecast.routeId,
    hour,
    stretches: forecast.stretches.length,
    counts,
    wind: peak(forecast, hour, (sample) => sample.wind_speed_mph),
    rain: peak(forecast, hour, (sample) => sample.rain_in_per_hr),
    snow: peak(forecast, hour, (sample) => sample.snow_in_per_hr),
    changing: forecast.changing,
    firstChangeHour: forecast.firstChangeHour,
  };
}

function stretchCount(count: number): string {
  return `${count} ${count === 1 ? "stretch" : "stretches"}`;
}

function distribution(summary: HourSummary): string {
  const present = RISK_ORDER.filter((level) => summary.counts[level] > 0);
  const [only] = present;
  if (present.length === 1 && only) {
    return summary.stretches === 1
      ? `1 stretch ${riskStyle(only).label}`
      : `all ${summary.stretches} stretches ${riskStyle(only).label}`;
  }
  const parts = present.map((level) => `${summary.counts[level]} ${riskStyle(level).label}`);
  return `${parts.join(", ")} of ${stretchCount(summary.stretches)}`;
}

/** Readings are truncated, as everywhere, and a real but tiny value never shows as zero. */
function peakText(
  name: string,
  peakValue: Peak,
  stretches: number,
  format: (value: number) => string,
  floor: { below: number; text: string },
): string {
  if (peakValue.max === null) return `${name} not available`;
  const value =
    peakValue.max > 0 && peakValue.max < floor.below ? floor.text : format(peakValue.max);
  const gaps =
    peakValue.missing > 0
      ? ` (no reading on ${peakValue.missing} of ${stretchCount(stretches)})`
      : "";
  return `peak ${name} ${value}${gaps}`;
}

function precipitation(summary: HourSummary): string {
  const { rain, snow, stretches } = summary;
  const none = (peakValue: Peak) => peakValue.max === 0 && peakValue.missing === 0;
  if (none(rain) && none(snow)) return "no rain or snow";
  const phrase = (name: string, peakValue: Peak) =>
    none(peakValue)
      ? `no ${name}`
      : peakText(name, peakValue, stretches, formatPrecipitation, {
          below: 0.001,
          text: "under 0.001 in/hr",
        });
  return `${phrase("rain", rain)} · ${phrase("snow", snow)}`;
}

/** "Route 1 at +24 h: all 23 stretches Low · peak wind 8 mph · no rain or snow." */
export function describeHour(summary: HourSummary): string {
  const where = `${routeName(summary.routeId)} at +${summary.hour} h`;
  if (summary.stretches === 0) return `${where}: no forecast stretches were returned.`;
  const wind = peakText("wind", summary.wind, summary.stretches, formatSpeed, {
    below: 0.1,
    text: "under 0.1 mph",
  });
  return `${where}: ${distribution(summary)} · ${wind} · ${precipitation(summary)}.`;
}

/** Whether the category changes anywhere in the 48 hours, whatever hour is selected. */
export function describeChanges(summary: HourSummary): string {
  if (summary.stretches === 0) return "";
  if (summary.changing === 0) return "No risk-category changes from +0 h to +48 h.";
  const first = summary.firstChangeHour === null ? "" : `, first at +${summary.firstChangeHour} h`;
  return `Risk categories change on ${summary.changing} of ${stretchCount(summary.stretches)} between +0 h and +48 h${first}.`;
}
