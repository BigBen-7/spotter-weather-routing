import { memo } from "react";
import type { AnalysisResponse, RiskLevel, Route } from "@/lib/api/types";
import {
  formatAverageRisk,
  formatCoverage,
  formatDateTime,
  formatDuration,
  formatMiles,
  routeName,
  routeNumber,
} from "@/lib/format";
import { riskStyle } from "@/lib/risk";
import { RiskStrip } from "./RiskStrip";

/** Backend order: ranked routes first, then excluded ones. Nothing is re-ranked here. */
export function orderedRoutes(data: AnalysisResponse): Route[] {
  const byId = new Map(data.routes.map((route) => [route.id, route]));
  const ids = new Set([
    ...data.recommendation.ranked_route_ids,
    ...data.recommendation.excluded_route_ids,
    ...byId.keys(),
  ]);
  return [...ids].flatMap((id) => byId.get(id) ?? []);
}

export function routeStanding(data: AnalysisResponse, route: Route) {
  const { recommendation } = data;
  if (route.status === "excluded") return { kind: "excluded" as const, label: "Excluded" };
  if (recommendation.route_id === route.id) {
    return { kind: "recommended" as const, label: "Recommended" };
  }
  const rank = recommendation.ranked_route_ids.indexOf(route.id);
  const tied = recommendation.tied_route_ids.includes(route.id) ? ", tied" : "";
  return {
    kind: "alternative" as const,
    label: rank >= 0 ? `Eligible, ranked ${rank + 1}${tied}` : "Eligible",
  };
}

/** The six comparison figures, in this order in the column header and in every card. */
const METRICS: {
  label: string;
  level?: RiskLevel;
  miles?: (route: Route) => number;
  value: (route: Route) => string;
}[] = [
  {
    label: "Severe",
    level: "severe",
    miles: (route) => route.metrics.severe_miles,
    value: (route) => formatMiles(route.metrics.severe_miles),
  },
  {
    label: "High",
    level: "high",
    miles: (route) => route.metrics.high_miles,
    value: (route) => formatMiles(route.metrics.high_miles),
  },
  { label: "Average risk", value: (route) => formatAverageRisk(route.metrics.average_risk) },
  {
    label: "No Travel",
    level: "no_travel",
    miles: (route) => route.metrics.miles_by_level.no_travel,
    value: (route) => formatMiles(route.metrics.miles_by_level.no_travel),
  },
  {
    label: "Unknown",
    level: "unknown",
    miles: (route) => route.metrics.miles_by_level.unknown,
    value: (route) => formatMiles(route.metrics.miles_by_level.unknown),
  },
  { label: "Weather coverage", value: (route) => formatCoverage(route.metrics.coverage_percent) },
];

/** Miles at a risk level are underlined in its colour when there are any. */
function Stat({ metric, route }: { metric: (typeof METRICS)[number]; route: Route }) {
  const miles = metric.miles?.(route);
  const text = metric.value(route);
  const marked = metric.level !== undefined && miles !== undefined && miles > 0;
  return (
    <div className="flex flex-col justify-end">
      <dt className="stat-label xl:sr-only">{metric.label}</dt>
      <dd
        className={`stat-value ${miles === 0 ? "stat-zero" : ""} ${/^\d/.test(text) ? "" : "stat-words"}`}
        style={marked ? { borderColor: riskStyle(metric.level).fill } : undefined}
      >
        {text}
      </dd>
    </div>
  );
}

function RouteCard({
  data,
  route,
  selected,
  onSelect,
}: {
  data: AnalysisResponse;
  route: Route;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const standing = routeStanding(data, route);

  return (
    <li
      className={`route-card ${selected ? "route-card-selected" : ""}`}
      data-standing={standing.kind}
      data-testid={`route-card-${route.id}`}
    >
      <div className="flex items-center gap-2.5">
        <span className="shield" aria-hidden="true">
          {routeNumber(route.id)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <h3 className="font-display text-lg leading-tight font-extrabold">
              {/* Stretched button: the whole card selects the route. */}
              <button
                type="button"
                className="stretched"
                aria-pressed={selected}
                onClick={() => onSelect(route.id)}
              >
                {routeName(route.id)}
              </button>
            </h3>
            <p className="data text-lg leading-tight font-bold">
              {formatDuration(route.travel_time_seconds)} · {formatMiles(route.distance_miles)}
            </p>
          </div>
          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-x-3">
            <span className={`standing standing-${standing.kind}`}>{standing.label}</span>
            <p className="text-sm text-ink-soft">
              Arrives{" "}
              <span className="font-bold text-ink">{formatDateTime(route.arrival_local)}</span>
            </p>
          </div>
        </div>
      </div>

      <div className="mt-1.5 flex items-center gap-2 text-xs font-bold text-ink-soft">
        <span aria-hidden="true">A</span>
        <RiskStrip route={route} />
        <span aria-hidden="true">B</span>
      </div>

      <dl className="metric-grid mt-1.5">
        {METRICS.map((metric) => (
          <Stat key={metric.label} metric={metric} route={route} />
        ))}
      </dl>

      {route.exclusion_reasons.length > 0 && (
        <div className="callout callout-excluded mt-2">
          <p className="font-semibold">Not eligible for recommendation</p>
          <ul className="list-disc pl-4">
            {route.exclusion_reasons.map((reason, index) => (
              <li key={`${reason.code}-${index}`}>{reason.message}</li>
            ))}
          </ul>
        </div>
      )}

      {route.notices.length > 0 && (
        <ul className="mt-1.5 text-sm text-ink-soft" aria-label="Route notices">
          {route.notices.map((notice, index) => (
            <li key={`${notice.code}-${index}`}>{notice.message}</li>
          ))}
        </ul>
      )}
    </li>
  );
}

export const RouteComparison = memo(function RouteComparison({
  data,
  selectedRouteId,
  onSelect,
}: {
  data: AnalysisResponse;
  selectedRouteId: string | null;
  onSelect: (id: string) => void;
}) {
  const { recommendation } = data;
  const none = recommendation.route_id === null;

  return (
    <div className="space-y-1.5">
      <section
        className={`verdict ${none ? "verdict-none" : ""}`}
        aria-labelledby="verdict-heading"
        data-testid="recommendation"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h2 id="verdict-heading" className="font-display text-xl leading-tight font-black">
            {none ? recommendation.label : `${routeName(recommendation.route_id!)} recommended`}
          </h2>
          {!none && <p className="text-xs font-bold">{recommendation.label}</p>}
        </div>
        <p className="mt-1 text-sm leading-snug">{recommendation.explanation}</p>
        <p className="verdict-rule mt-1.5 text-sm leading-snug">
          Ranked by fewest Severe miles, then High miles, then average risk (0–3), then travel time.
        </p>
      </section>

      {data.routes.length === 0 ? (
        <p className="panel text-sm">The routing provider returned no readable route.</p>
      ) : (
        <>
          {/* Column names for wide screens; each card carries them for screen readers. */}
          <div className="metric-header" aria-hidden="true">
            {METRICS.map((metric) => (
              <span key={metric.label}>{metric.label}</span>
            ))}
          </div>
          <ul className="space-y-1.5">
            {orderedRoutes(data).map((route) => (
              <RouteCard
                key={route.id}
                data={data}
                route={route}
                selected={route.id === selectedRouteId}
                onSelect={onSelect}
              />
            ))}
          </ul>
          <p className="text-sm text-ink-soft">Strips show risk at arrival by mile, from A to B.</p>
        </>
      )}
    </div>
  );
});
