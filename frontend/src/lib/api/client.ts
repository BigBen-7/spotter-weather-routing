/**
 * The only module that talks to the Django API. Calls go straight from the browser;
 * there is no Next.js proxy and no automatic retry (each attempt costs provider quota).
 */
import type { AnalysisRequest, AnalysisResponse, ApiErrorBody, HealthResponse } from "./types";
import { isAnalysisResponse, isApiErrorBody } from "./validate";

/** The contract asks for at least 180 s: long routes wait on weather quota pacing. */
export const ANALYSIS_TIMEOUT_MS = 190_000;
/** A sleeping free-tier backend takes about a minute to wake. */
export const HEALTH_TIMEOUT_MS = 90_000;

export type ApiFailureKind =
  "api" | "network" | "timeout" | "cancelled" | "bad_response" | "config";

export type ApiErrorDetails = ApiErrorBody["error"]["details"];

export class ApiError extends Error {
  readonly kind: ApiFailureKind;
  readonly status: number | null;
  readonly code: string | null;
  readonly details: ApiErrorDetails;

  constructor(
    kind: ApiFailureKind,
    message: string,
    options: { status?: number; code?: string; details?: ApiErrorDetails } = {},
  ) {
    super(message);
    this.name = "ApiError";
    this.kind = kind;
    this.status = options.status ?? null;
    this.code = options.code ?? null;
    this.details = options.details ?? {};
  }
}

export function apiBaseUrl(): string {
  // Next.js inlines NEXT_PUBLIC_* only for this literal property access.
  const value = process.env.NEXT_PUBLIC_API_BASE_URL?.trim().replace(/\/+$/, "");
  if (!value) {
    throw new ApiError(
      "config",
      "NEXT_PUBLIC_API_BASE_URL is not set, so Spotter does not know where its API is.",
    );
  }
  return value;
}

interface RequestOptions {
  signal?: AbortSignal;
  timeoutMs: number;
}

async function requestJson(
  path: string,
  init: RequestInit,
  { signal, timeoutMs }: RequestOptions,
): Promise<{ response: Response; body: unknown }> {
  const url = `${apiBaseUrl()}${path}`;
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel);
  if (signal?.aborted) controller.abort();

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await response.text();
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = undefined;
    }
    return { response, body };
  } catch {
    if (timedOut) throw new ApiError("timeout", "The request took too long and was stopped.");
    if (signal?.aborted) throw new ApiError("cancelled", "The request was cancelled.");
    throw new ApiError("network", "Spotter's service could not be reached.");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

function failureFrom(response: Response, body: unknown): ApiError {
  if (isApiErrorBody(body)) {
    return new ApiError("api", body.error.message, {
      status: response.status,
      code: body.error.code,
      details: body.error.details ?? {},
    });
  }
  return new ApiError("bad_response", `The service answered with HTTP ${response.status}.`, {
    status: response.status,
  });
}

export async function analyseRoute(
  request: AnalysisRequest,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<AnalysisResponse> {
  const { response, body } = await requestJson(
    "/api/v1/route-analyses",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(request),
    },
    { signal: options.signal, timeoutMs: options.timeoutMs ?? ANALYSIS_TIMEOUT_MS },
  );
  if (!response.ok) throw failureFrom(response, body);
  if (!isAnalysisResponse(body)) {
    throw new ApiError("bad_response", "The service sent a response Spotter cannot read.", {
      status: response.status,
    });
  }
  return body;
}

export async function checkHealth(
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<HealthResponse> {
  const { response, body } = await requestJson(
    "/api/v1/health",
    { headers: { Accept: "application/json" } },
    { signal: options.signal, timeoutMs: options.timeoutMs ?? HEALTH_TIMEOUT_MS },
  );
  if (!response.ok) throw failureFrom(response, body);
  const health = body as Partial<HealthResponse> | undefined;
  if (health?.status !== "ok" || typeof health.routing_configured !== "boolean") {
    throw new ApiError("bad_response", "The health check returned an unexpected answer.");
  }
  return { status: health.status, routing_configured: health.routing_configured };
}
