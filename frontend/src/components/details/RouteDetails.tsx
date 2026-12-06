"use client";

import { memo, useEffect, useRef, useState } from "react";
import { routeStanding } from "@/components/routes/RouteComparison";
import { RiskStrip } from "@/components/routes/RiskStrip";
import { OpenMeteoCredit } from "@/components/ui/OpenMeteoCredit";
import { RiskBadge, RiskSwatch } from "@/components/ui/RiskBadge";
import type { AnalysisResponse, Checkpoint, Route } from "@/lib/api/types";
import {
  formatAverageRisk,
  formatCoverage,
  formatDateTime,
  formatDuration,
  formatMiles,
  formatPrecipitation,
  formatSpeed,
  routeName,
} from "@/lib/format";
import { describeUnavailable, RISK_ORDER, riskStyle, VARIABLE_LABELS } from "@/lib/risk";

function mileRange(from?: number, to?: number): string {
  return from === undefined || to === undefined
    ? ""
    : ` (mile ${Math.round(from)} to ${Math.round(to)})`;
}

function CheckpointRow({
  checkpoint,
  selected,
  onSelect,
}: {
  checkpoint: Checkpoint;
  selected: boolean;
  onSelect: (index: number) => void;
}) {
  const weather = checkpoint.weather;
  const missing = checkpoint.missing_variables.map((v) => VARIABLE_LABELS[v] ?? v);
  return (
    <li>
      <button
        type="button"
        className="checkpoint-row"
        aria-pressed={selected}
        data-checkpoint={checkpoint.index}
        onClick={() => onSelect(checkpoint.index)}
      >
        <span className="data w-16 shrink-0 text-left text-xs text-ink-soft">
          Mile {Math.round(checkpoint.distance_miles)}
        </span>
        <span className="min-w-0 flex-1 text-left">
          <RiskBadge level={checkpoint.risk.level} text={checkpoint.risk.summary} />
          <span className="block text-xs text-ink-soft">
            {checkpoint.eta_local
              ? formatDateTime(checkpoint.eta_local)
              : "Arrival time not available"}
          </span>
          <span className="data block text-xs text-ink-soft">
            {weather
              ? `Wind ${formatSpeed(weather.wind_speed_mph)} · Rain ${formatPrecipitation(weather.rain_in_per_hr)} · Snow ${formatPrecipitation(weather.snow_in_per_hr)}`
              : "Weather not available"}
          </span>
          {!checkpoint.data_complete && (
            <span className="block text-xs font-semibold">
              Incomplete{missing.length ? `: ${missing.join(", ")} missing` : ""}
              {checkpoint.unavailable_reason
                ? ` · ${describeUnavailable(checkpoint.unavailable_reason)}`
                : ""}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}

export const RouteDetails = memo(function RouteDetails({
  data,
  route,
  selectedCheckpoint,
  onSelectRoute,
  onSelectCheckpoint,
}: {
  data: AnalysisResponse;
  route: Route;
  selectedCheckpoint: number | null;
  onSelectRoute: (id: string) => void;
  onSelectCheckpoint: (index: number) => void;
}) {
  const [open, setOpen] = useState(true);
  const list = useRef<HTMLOListElement>(null);
  const standing = routeStanding(data, route);

  useEffect(() => {
    // Only on the two-column layout: on small screens this would scroll the map away.
    if (selectedCheckpoint === null || !window.matchMedia("(min-width: 1024px)").matches) return;
    list.current
      ?.querySelector(`[data-checkpoint="${selectedCheckpoint}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [selectedCheckpoint, route.id]);

  return (
    <div className="space-y-4">
      <div role="group" aria-label="Route shown" className="segmented">
        {data.routes.map((item) => (
          <button
            key={item.id}
            type="button"
            aria-pressed={item.id === route.id}
            onClick={() => onSelectRoute(item.id)}
          >
            {routeName(item.id)}
          </button>
        ))}
      </div>

      <section aria-labelledby="route-summary-heading">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="route-summary-heading" className="font-display text-xl font-black">
            {routeName(route.id)}
          </h2>
          <span className={`standing standing-${standing.kind}`}>{standing.label}</span>
        </div>
        <dl className="facts">
          <dt>Distance</dt>
          <dd>{formatMiles(route.distance_miles)}</dd>
          <dt>Estimated drive</dt>
          <dd>{formatDuration(route.travel_time_seconds)}</dd>
          {!!route.traffic_delay_seconds && (
            <>
              <dt>Includes traffic delay</dt>
              <dd>{formatDuration(route.traffic_delay_seconds)}</dd>
            </>
          )}
          <dt>Estimated arrival</dt>
          <dd>{formatDateTime(route.arrival_local)}</dd>
          <dt>Average risk (0–3)</dt>
          <dd>{formatAverageRisk(route.metrics.average_risk)}</dd>
          <dt>Weather coverage</dt>
          <dd>{formatCoverage(route.metrics.coverage_percent)}</dd>
          {route.countries.length > 0 && (
            <>
              <dt>Countries</dt>
              <dd>{route.countries.join(" → ")}</dd>
            </>
          )}
        </dl>
      </section>

      {route.exclusion_reasons.length > 0 && (
        <section className="callout callout-excluded" aria-label="Exclusion reasons">
          <h3 className="font-semibold">Why this route is excluded</h3>
          <ul className="list-disc pl-4">
            {route.exclusion_reasons.map((reason, index) => (
              <li key={`${reason.code}-${index}`}>
                {reason.message}
                {mileRange(reason.from_mile, reason.to_mile)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {route.notices.length > 0 && (
        <section className="callout" aria-label="Route notices">
          <h3 className="font-semibold">Route notices</h3>
          <ul className="list-disc pl-4">
            {route.notices.map((notice, index) => (
              <li key={`${notice.code}-${index}`}>
                {notice.message}
                {mileRange(notice.from_mile, notice.to_mile)}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="miles-heading">
        <h3 id="miles-heading" className="section-heading">
          Miles by risk at arrival
        </h3>
        <RiskStrip route={route} />
        <table className="mt-2 w-full text-sm">
          <tbody>
            {RISK_ORDER.map((level) => (
              <tr key={level} className="border-b border-rule">
                <th scope="row" className="py-1 text-left font-normal">
                  <span className="inline-flex items-center gap-2">
                    <RiskSwatch level={level} />
                    {riskStyle(level).label}
                  </span>
                </th>
                <td className="data py-1 text-right">
                  {formatMiles(route.metrics.miles_by_level[level] ?? 0)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="checkpoints-heading">
        <h3 id="checkpoints-heading">
          <button
            type="button"
            className="section-heading flex w-full items-center justify-between"
            aria-expanded={open}
            aria-controls="checkpoint-list"
            onClick={() => setOpen((value) => !value)}
          >
            <span>Checkpoints ({route.checkpoints.length})</span>
            <span aria-hidden="true">{open ? "−" : "+"}</span>
          </button>
        </h3>
        <p className="mb-1 text-xs text-ink-soft">Weather expected when the truck arrives.</p>
        <OpenMeteoCredit />
        <ol id="checkpoint-list" ref={list} hidden={!open} className="mt-2">
          {route.checkpoints.map((checkpoint) => (
            <CheckpointRow
              key={checkpoint.index}
              checkpoint={checkpoint}
              selected={checkpoint.index === selectedCheckpoint}
              onSelect={onSelectCheckpoint}
            />
          ))}
        </ol>
      </section>
    </div>
  );
});
