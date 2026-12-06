"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { analyseRoute, ApiError } from "@/lib/api/client";
import type { AnalysisRequest, AnalysisResponse } from "@/lib/api/types";

export type AnalysisState =
  | { status: "idle" }
  | { status: "loading"; request: AnalysisRequest }
  | { status: "success"; request: AnalysisRequest; data: AnalysisResponse; sequence: number }
  | { status: "error"; request: AnalysisRequest; error: ApiError };

/**
 * One analysis at a time, held in memory only. Nothing retries on its own: every attempt
 * is a deliberate action by the user.
 */
export function useAnalysis() {
  const [state, setState] = useState<AnalysisState>({ status: "idle" });
  const inFlight = useRef<AbortController | null>(null);
  const sequence = useRef(0);
  // Outlives the error message: editing the form does not lift the server's limit.
  const [retryAt, setRetryAt] = useState<number | null>(null);

  /** Resolves to true when an analysis was received. */
  const submit = useCallback(async (request: AnalysisRequest): Promise<boolean> => {
    // A ref, not state: two events in one frame must not send two requests.
    if (inFlight.current) return false;
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ status: "loading", request });
    try {
      const data = await analyseRoute(request, { signal: controller.signal });
      if (inFlight.current !== controller) return false;
      sequence.current += 1;
      setState({ status: "success", request, data, sequence: sequence.current });
      return true;
    } catch (cause) {
      if (inFlight.current !== controller) return false;
      const error =
        cause instanceof ApiError
          ? cause
          : new ApiError("bad_response", "The service's answer could not be processed.");
      const wait = error.status === 429 ? error.details.retry_after_seconds : null;
      if (wait && wait > 0) setRetryAt(Date.now() + wait * 1000);
      setState(
        error.kind === "cancelled" ? { status: "idle" } : { status: "error", request, error },
      );
      return false;
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, []);

  const cancel = useCallback(() => inFlight.current?.abort(), []);
  const dismissError = useCallback(
    () => setState((current) => (current.status === "error" ? { status: "idle" } : current)),
    [],
  );

  useEffect(() => () => inFlight.current?.abort(), []);

  return { state, retryAt, submit, cancel, dismissError };
}
