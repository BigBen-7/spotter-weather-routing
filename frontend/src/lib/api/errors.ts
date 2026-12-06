/** Turns an ApiError into what the user reads. No stack traces, no internal text. */
import { ApiError } from "./client";

export type FormFieldName =
  "origin" | "destination" | "departure_time" | "cargo_weight_lb" | "checkpoint_interval_miles";

const FORM_FIELDS: readonly FormFieldName[] = [
  "origin",
  "destination",
  "departure_time",
  "cargo_weight_lb",
  "checkpoint_interval_miles",
];

export interface ErrorPresentation {
  title: string;
  message: string;
  /** What the user can do next. */
  hint: string;
  fieldErrors: Partial<Record<FormFieldName, string>>;
  /**
   * How long the server asked the user to wait: for Spotter's own HTTP 429, or a provider's
   * limit (HTTP 503 `provider_rate_limited`). Null when none was given; never invented.
   */
  retryAfterSeconds: number | null;
  /** Whether sending the same request again can help. */
  retryable: boolean;
}

function isFormField(name: string): name is FormFieldName {
  return (FORM_FIELDS as readonly string[]).includes(name);
}

const BY_CODE: Record<string, { title: string; hint: string; retryable?: boolean }> = {
  validation_error: { title: "Check your trip details", hint: "Correct the marked fields." },
  location_not_found: {
    title: "Location not found",
    hint: "Try a fuller address, such as a city and state.",
  },
  location_out_of_scope: {
    title: "Outside the service area",
    hint: "Origin and destination must be in the lower 48 states or Washington, DC.",
  },
  same_location: {
    title: "Origin and destination match",
    hint: "Enter two different places.",
  },
  departure_time_in_past: { title: "Departure is in the past", hint: "Pick a later time." },
  departure_time_out_of_range: {
    title: "Departure is out of range",
    hint: "Pick a time within the next year.",
  },
  departure_time_nonexistent: {
    title: "That time does not exist",
    hint: "Clocks skip it for daylight saving. Pick a time before or after.",
  },
  no_truck_route: {
    title: "No truck route found",
    hint: "Spotter never substitutes a car route. Try different places.",
  },
  rate_limited: {
    title: "Too many requests",
    hint: "Wait before comparing again. Spotter will not retry by itself.",
    retryable: true,
  },
  internal_error: {
    title: "Something went wrong in Spotter",
    hint: "Try again in a moment.",
    retryable: true,
  },
  provider_error: {
    title: "A data provider failed",
    hint: "Try again in a few minutes.",
    retryable: true,
  },
  provider_bad_response: {
    title: "A data provider sent unreadable data",
    hint: "Try again in a few minutes.",
    retryable: true,
  },
  provider_rate_limited: {
    title: "A data provider's limit is reached",
    hint: "Try again later.",
    retryable: true,
  },
  provider_not_configured: {
    title: "The service is not fully configured",
    hint: "The person running Spotter needs to set up its provider key.",
  },
  provider_timeout: {
    title: "A data provider timed out",
    hint: "Try again in a few minutes.",
    retryable: true,
  },
};

/**
 * The wait the server asked for, from the response body. Only the two kinds of rate limit carry
 * one: Spotter's own (HTTP 429, `rate_limited`) and a data provider's (HTTP 503,
 * `provider_rate_limited`). They stay separate errors; they share only this rule.
 */
export function cooldownSeconds(error: ApiError): number | null {
  const limited =
    error.status === 429 || (error.status === 503 && error.code === "provider_rate_limited");
  if (!limited) return null;
  const seconds = error.details.retry_after_seconds;
  return typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0 ? seconds : null;
}

function providerLimitHint(provider: string | undefined): string {
  const who =
    provider === "Open-Meteo"
      ? "The weather provider (Open-Meteo)"
      : (provider ?? "A data provider");
  return `${who} is temporarily limiting requests. Spotter will not retry by itself.`;
}

export function presentError(error: ApiError): ErrorPresentation {
  const base: ErrorPresentation = {
    title: "The comparison could not be completed",
    message: error.message,
    hint: "Try again in a moment.",
    fieldErrors: {},
    retryAfterSeconds: null,
    retryable: true,
  };

  switch (error.kind) {
    case "network":
      return {
        ...base,
        title: "Can't reach Spotter's service",
        hint: "Check your connection. The service may also be starting up; wait a minute and try again.",
      };
    case "timeout":
      return {
        ...base,
        title: "The comparison timed out",
        hint: "Long routes with 10-mile spacing take the longest. Try a wider checkpoint interval.",
      };
    case "bad_response":
      return { ...base, title: "Unexpected answer from the service" };
    case "config":
      return {
        ...base,
        title: "Spotter is not configured",
        hint: "Set NEXT_PUBLIC_API_BASE_URL and rebuild the frontend.",
        retryable: false,
      };
    case "cancelled":
      return { ...base, title: "Comparison cancelled", hint: "Nothing was changed." };
    case "api":
      break;
  }

  const known = error.code ? BY_CODE[error.code] : undefined;
  const presentation: ErrorPresentation = {
    ...base,
    title: known?.title ?? base.title,
    hint: known?.hint ?? base.hint,
    retryable: known ? (known.retryable ?? false) : (error.status ?? 500) >= 500,
  };

  presentation.retryAfterSeconds = cooldownSeconds(error);
  if (presentation.retryAfterSeconds !== null && error.code === "provider_rate_limited") {
    presentation.hint = providerLimitHint(error.details.provider);
  }

  for (const [name, messages] of Object.entries(error.details.fields ?? {})) {
    const text = Array.isArray(messages) ? messages.join(" ") : String(messages);
    if (isFormField(name)) presentation.fieldErrors[name] = text;
    else presentation.message = `${presentation.message} ${text}`;
  }
  const field = error.details.field;
  if (field && isFormField(field)) presentation.fieldErrors[field] = error.message;

  return presentation;
}
