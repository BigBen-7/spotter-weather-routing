import { memo } from "react";
import type { AnalysisResponse, Route } from "@/lib/api/types";
import {
  formatAverageRisk,
  formatCoverage,
  formatDateTime,
  formatDuration,
  formatMiles,
  routeName,
  routeNumber,
} from "@/lib/format";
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

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="stat-label">{label}</dt>
      <dd className="data text-sm font-semibold">{value}</dd>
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
  const miles = route.metrics.miles_by_level;

  return (
    <li
      className={`route-card ${selected ? "route-card-selected" : ""}`}
      data-standing={standing.kind}
      data-testid={`route-card-${route.id}`}
    >
      <div className="flex items-start gap-3">
        <span className="shield" aria-hidden="true">
          {routeNumber(route.id)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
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
            <span className={`standing standing-${standing.kind}`}>{standing.label}</span>
          </div>
          <p className="data text-sm">
            {formatDuration(route.travel_time_seconds)} · {formatMiles(route.distance_miles)}
          </p>
          <p className="text-sm text-ink-soft">Arrives {formatDateTime(route.arrival_local)}</p>
        </div>
      </div>

      <div className="mt-2.5">
        <RiskStrip route={route} />
        <div className="mt-0.5 flex justify-between text-[0.6875rem] text-ink-soft">
          <span aria-hidden="true">A</span>
          <span>Risk at arrival, by mile</span>
          <span aria-hidden="true">B</span>
        </div>
      </div>

      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-2">
        <Stat label="Severe" value={formatMiles(route.metrics.severe_miles)} />
        <Stat label="High" value={formatMiles(route.metrics.high_miles)} />
        <Stat label="Average risk" value={formatAverageRisk(route.metrics.average_risk)} />
        <Stat label="No Travel" value={formatMiles(miles.no_travel)} />
        <Stat label="Unknown" value={formatMiles(miles.unknown)} />
        <Stat label="Weather coverage" value={formatCoverage(route.metrics.coverage_percent)} />
      </dl>

      {route.exclusion_reasons.length > 0 && (
        <div className="callout callout-excluded mt-2.5">
          <p className="font-semibold">Not eligible for recommendation</p>
          <ul className="list-disc pl-4">
            {route.exclusion_reasons.map((reason, index) => (
              <li key={`${reason.code}-${index}`}>{reason.message}</li>
            ))}
          </ul>
        </div>
      )}

      {route.notices.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs text-ink-soft" aria-label="Route notices">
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
    <div className="space-y-3">
      <section
        className={`verdict ${none ? "verdict-none" : ""}`}
        aria-labelledby="verdict-heading"
        data-testid="recommendation"
      >
        <h2 id="verdict-heading" className="font-display text-xl leading-tight font-black">
          {none ? recommendation.label : `${routeName(recommendation.route_id!)} recommended`}
        </h2>
        {!none && <p className="text-sm font-semibold">{recommendation.label}</p>}
        <p className="mt-1 text-sm">{recommendation.explanation}</p>
        <p className="mt-1.5 text-xs opacity-80">
          Ranked by fewest Severe miles, then High miles, then average risk (0–3), then travel time.
        </p>
      </section>

      {data.routes.length === 0 ? (
        <p className="panel text-sm">The routing provider returned no readable route.</p>
      ) : (
        <ul className="space-y-3">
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
      )}
    </div>
  );
});
