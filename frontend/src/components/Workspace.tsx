"use client";

import dynamic from "next/dynamic";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useAnalysis } from "@/hooks/useAnalysis";
import { useSecondsLeft } from "@/hooks/useSecondsLeft";
import { useServiceStatus } from "@/hooks/useServiceStatus";
import { presentError, type FormFieldName } from "@/lib/api/errors";
import type { AnalysisRequest, AnalysisResponse } from "@/lib/api/types";
import { EMPTY_TRIP, validateTrip, type FieldErrors, type TripFormValues } from "@/lib/form";
import { AppHeader } from "./AppHeader";
import { CheckpointInspector } from "./details/CheckpointInspector";
import { RouteDetails } from "./details/RouteDetails";
import { TripForm } from "./form/TripForm";
import { TripSummary } from "./form/TripSummary";
import { RouteComparison } from "./routes/RouteComparison";
import { StartGuide } from "./map/StartGuide";
import { Disclosures, Warnings } from "./status/Notices";
import { AmbiguousTimeChoice, ErrorPanel, LoadingPanel } from "./status/StatusPanels";
import { ForecastTimeline } from "./timeline/ForecastTimeline";

// MapLibre needs the browser, so it is never rendered on the server.
const RouteMap = dynamic(() => import("./map/RouteMap"), {
  ssr: false,
  loading: () => <p className="p-6 text-sm text-ink-soft">Loading map…</p>,
});

type Tab = "compare" | "details";
const TABS: { id: Tab; label: string }[] = [
  { id: "compare", label: "Compare routes" },
  { id: "details", label: "Route details" },
];

interface Selection {
  routeId: string | null;
  checkpoint: number | null;
  hour: number;
  tab: Tab;
}

function initialSelection(data: AnalysisResponse): Selection {
  return {
    // The backend's recommendation; with none, the provider's first route.
    routeId: data.recommendation.route_id ?? data.routes[0]?.id ?? null,
    checkpoint: null,
    hour: 0,
    tab: "compare",
  };
}

const NOTHING_SELECTED: Selection = { routeId: null, checkpoint: null, hour: 0, tab: "compare" };

export function Workspace() {
  const service = useServiceStatus();
  const { state, retryAt, submit, cancel, dismissError } = useAnalysis();
  const [values, setValues] = useState<TripFormValues>(EMPTY_TRIP);
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});
  const [editing, setEditing] = useState(false);
  const [selection, setSelection] = useState<Selection>(NOTHING_SELECTED);
  const [seen, setSeen] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const waitSeconds = useSecondsLeft(retryAt);

  const data = state.status === "success" ? state.data : null;

  // A new analysis starts from its own recommendation, hour 0.
  if (state.status === "success" && state.sequence !== seen) {
    setSeen(state.sequence);
    setSelection(initialSelection(state.data));
    setEditing(false);
  }

  // The rail may have scrolled to show the loading panel; new results start at the top.
  useLayoutEffect(() => {
    if (railRef.current) railRef.current.scrollTop = 0;
  }, [seen]);

  const presented = state.status === "error" ? presentError(state.error) : null;
  const ambiguous =
    state.status === "error" && state.error.code === "departure_time_ambiguous"
      ? state.error.details.options
      : undefined;
  const fieldErrors: FieldErrors = {
    ...(ambiguous ? {} : presented?.fieldErrors),
    ...clientErrors,
  };

  const { markReady } = service;
  const send = useCallback(
    async (request: AnalysisRequest) => {
      setEditing(false);
      // A finished analysis also proves the service is up.
      if (await submit(request)) markReady();
    },
    [submit, markReady],
  );

  function handleSubmit() {
    if (waitSeconds > 0) return;
    const result = validateTrip(values);
    if (!result.ok) {
      setClientErrors(result.errors);
      const first = Object.keys(result.errors)[0];
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>(`[name="${first}"]`)?.focus(),
      );
      return;
    }
    setClientErrors({});
    void send(result.request);
  }

  function handleChange(patch: Partial<TripFormValues>, field: FormFieldName) {
    setValues((current) => ({ ...current, ...patch }));
    setClientErrors((current) => ({ ...current, [field]: undefined }));
    // The message described the previous input.
    if (state.status === "error") dismissError();
  }

  const selectRoute = useCallback((routeId: string) => {
    setSelection((current) =>
      current.routeId === routeId ? current : { ...current, routeId, checkpoint: null },
    );
  }, []);
  const selectCheckpoint = useCallback((checkpoint: number) => {
    setSelection((current) => ({ ...current, checkpoint }));
  }, []);
  const closeInspector = useCallback(
    () => setSelection((current) => ({ ...current, checkpoint: null })),
    [],
  );
  const setHour = useCallback((hour: number) => {
    setSelection((current) => ({ ...current, hour }));
  }, []);

  const route = useMemo(
    () => data?.routes.find((item) => item.id === selection.routeId),
    [data, selection.routeId],
  );
  const checkpoint = route?.checkpoints.find((item) => item.index === selection.checkpoint);

  function onTabKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const next = selection.tab === "compare" ? "details" : "compare";
    setSelection((current) => ({ ...current, tab: next }));
    document.getElementById(`tab-${next}`)?.focus();
  }

  const showForm = !data || editing;

  return (
    <div className="flex min-h-dvh flex-col lg:h-dvh">
      <a href="#results" className="skip-link">
        Skip to results
      </a>
      <AppHeader status={service.status} onRecheck={service.recheck} />

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* On small screens `contents` lets the map sit between the form and results. */}
        <div ref={railRef} className={`rail contents lg:block ${data ? "" : "lg:bg-asphalt"}`}>
          <div className="order-1">
            <div className="dispatch">
              {showForm ? (
                <TripForm
                  values={values}
                  errors={fieldErrors}
                  busy={state.status === "loading"}
                  waitSeconds={waitSeconds}
                  ref={formRef}
                  onChange={handleChange}
                  onSubmit={handleSubmit}
                />
              ) : (
                <TripSummary data={data} onEdit={() => setEditing(true)} />
              )}
            </div>

            {(state.status === "loading" || state.status === "error") && (
              <div className="space-y-3 p-4">
                {state.status === "loading" && <LoadingPanel onCancel={cancel} />}

                {state.status === "error" && ambiguous ? (
                  <AmbiguousTimeChoice
                    message={state.error.message}
                    options={ambiguous}
                    onChoose={(fold) => void send({ ...state.request, departure_time_fold: fold })}
                  />
                ) : (
                  state.status === "error" &&
                  presented && (
                    <ErrorPanel
                      error={presented}
                      waitSeconds={waitSeconds}
                      onRetry={presented.retryable ? () => void send(state.request) : null}
                    />
                  )
                )}
              </div>
            )}
          </div>

          <div id="results" className="order-3 px-4 pb-6" tabIndex={-1}>
            {data && (
              <div className="pt-2">
                <Warnings warnings={data.warnings} />
                <div role="tablist" aria-label="Results" className="tabs" onKeyDown={onTabKey}>
                  {TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      id={`tab-${tab.id}`}
                      aria-controls={`panel-${tab.id}`}
                      aria-selected={selection.tab === tab.id}
                      tabIndex={selection.tab === tab.id ? 0 : -1}
                      onClick={() => setSelection((current) => ({ ...current, tab: tab.id }))}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
                <div
                  role="tabpanel"
                  id={`panel-${selection.tab}`}
                  aria-labelledby={`tab-${selection.tab}`}
                  className="pt-1.5"
                >
                  {selection.tab === "compare" ? (
                    <RouteComparison
                      data={data}
                      selectedRouteId={selection.routeId}
                      onSelect={selectRoute}
                    />
                  ) : route ? (
                    <RouteDetails
                      data={data}
                      route={route}
                      selectedCheckpoint={selection.checkpoint}
                      onSelectRoute={selectRoute}
                      onSelectCheckpoint={selectCheckpoint}
                    />
                  ) : (
                    <p className="text-sm">No route to show.</p>
                  )}
                </div>
                <Disclosures data={data} />
              </div>
            )}
          </div>
        </div>

        <div className="map-column order-2 lg:relative">
          <div
            className="relative h-[62dvh] min-h-96 lg:h-auto lg:min-h-0 lg:flex-1"
            data-testid="map-area"
          >
            <RouteMap
              analysis={data}
              selectedRouteId={selection.routeId}
              selectedCheckpoint={selection.checkpoint}
              hour={selection.hour}
              onSelectRoute={selectRoute}
              onSelectCheckpoint={selectCheckpoint}
            />
            {data && route && checkpoint && (
              <CheckpointInspector
                route={route}
                checkpoint={checkpoint}
                heatmap={data.heatmap}
                hour={selection.hour}
                onClose={closeInspector}
                onStep={selectCheckpoint}
              />
            )}
          </div>
          {data ? (
            <ForecastTimeline
              data={data}
              routeId={selection.routeId}
              hour={selection.hour}
              onChange={setHour}
            />
          ) : (
            <StartGuide />
          )}
        </div>
      </main>
    </div>
  );
}
