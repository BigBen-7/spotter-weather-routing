/**
 * Display formatting only. The API's numbers are unrounded and were classified before
 * rounding, so measurements are truncated, never rounded up across a threshold.
 */

export const NOT_AVAILABLE = "Not available";

function truncate(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  // The epsilon keeps values like 0.29 from truncating to 0.28.
  return Math.floor(value * factor + 1e-7) / factor;
}

function withDecimals(value: number, min: number, max: number): string {
  return truncate(value, max).toLocaleString("en-US", {
    minimumFractionDigits: min,
    maximumFractionDigits: max,
  });
}

export function formatSpeed(value: number | null | undefined): string {
  return value == null ? NOT_AVAILABLE : `${withDecimals(value, 0, 1)} mph`;
}

export function formatPrecipitation(value: number | null | undefined): string {
  return value == null ? NOT_AVAILABLE : `${withDecimals(value, 2, 3)} in/hr`;
}

/** Road distances. A non-zero distance never shows as zero. */
export function formatMiles(value: number): string {
  if (value > 0 && value < 0.1) return "<0.1 mi";
  return `${value.toLocaleString("en-US", { maximumFractionDigits: 1 })} mi`;
}

export function formatCoverage(percent: number): string {
  // An incomplete route must never round up to 100%.
  const shown = percent >= 100 ? 100 : Math.min(truncate(percent, 1), 99.9);
  return `${shown.toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
}

export function formatAverageRisk(value: number | null): string {
  return value === null ? "Not scored" : value.toFixed(2);
}

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days} d ${hours} h ${rest} min`;
  if (hours > 0) return `${hours} h ${rest} min`;
  return `${rest} min`;
}

/** A countdown: "30 seconds", "2 min 5 s". `short` gives "30 s" for a button. */
export function formatWait(seconds: number, short = false): string {
  const whole = Math.max(0, Math.ceil(seconds));
  if (whole < 120) {
    if (short) return `${whole} s`;
    return whole === 1 ? "1 second" : `${whole} seconds`;
  }
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

export function formatWeight(pounds: number): string {
  return `${pounds.toLocaleString("en-US", { maximumFractionDigits: 2 })} lb`;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Formats the wall-clock time written in an API timestamp, keeping its offset. The
 * browser's own time zone never enters, so origin times read the same everywhere.
 */
export function formatDateTime(iso: string | null | undefined): string {
  const match = iso ? ISO.exec(iso) : null;
  if (!match) return NOT_AVAILABLE;
  const [, year, month, day, hour, minute, offset] = match as unknown as string[];
  const weekday = WEEKDAYS[new Date(Date.UTC(+year!, +month! - 1, +day!)).getUTCDay()];
  const zone = offset === "Z" || offset === "+00:00" ? "UTC" : `UTC${offset!.replace("-", "−")}`;
  return `${weekday} ${+day!} ${MONTHS[+month! - 1]}, ${hour}:${minute} ${zone}`;
}

/** "route-2" is shown as "Route 2". Routes stay in the provider's numbering. */
export function routeName(routeId: string): string {
  const match = /^route-(\d+)$/.exec(routeId);
  return match ? `Route ${match[1]}` : routeId;
}

export function routeNumber(routeId: string): string {
  return /^route-(\d+)$/.exec(routeId)?.[1] ?? "?";
}
