"use client";

import { useCallback, useEffect, useState } from "react";
import { checkHealth } from "@/lib/api/client";

export type ServiceStatus = "checking" | "waking" | "ready" | "unconfigured" | "unreachable";

/** After this long, a sleeping backend is the likely reason. */
const WAKING_AFTER_MS = 4_000;

/** Calls GET /health once on load, which also wakes a sleeping backend. */
export function useServiceStatus() {
  const [status, setStatus] = useState<ServiceStatus>("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const slow = setTimeout(() => setStatus("waking"), WAKING_AFTER_MS);
    checkHealth({ signal: controller.signal })
      .then((health) => setStatus(health.routing_configured ? "ready" : "unconfigured"))
      .catch(() => {
        if (!controller.signal.aborted) setStatus("unreachable");
      })
      .finally(() => clearTimeout(slow));
    return () => {
      clearTimeout(slow);
      controller.abort();
    };
  }, [attempt]);

  const recheck = useCallback(() => {
    setStatus("checking");
    setAttempt((n) => n + 1);
  }, []);

  /** A successful analysis also proves the service is up. */
  const markReady = useCallback(() => setStatus("ready"), []);

  return { status, recheck, markReady };
}
