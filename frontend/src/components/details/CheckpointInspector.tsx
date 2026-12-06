"use client";

import { useEffect, type ReactNode } from "react";
import { OpenMeteoCredit } from "@/components/ui/OpenMeteoCredit";
import { RiskBadge } from "@/components/ui/RiskBadge";
import type { Checkpoint, Heatmap, Route } from "@/lib/api/types";
import {
  formatDateTime,
  formatPrecipitation,
  formatSpeed,
  NOT_AVAILABLE,
  routeName,
} from "@/lib/format";
import { describeUnavailable, riskStyle, VARIABLE_LABELS } from "@/lib/risk";

function Reading({ label, value, level }: { label: string; value: string; level?: ReactNode }) {
  return (
    <tr className="border-b border-rule">
      <th scope="row" className="py-1 pr-2 text-left font-normal">
        {label}
      </th>
      <td className="data py-1 pr-2 text-right whitespace-nowrap">{value}</td>
      <td className="py-1 text-right">{level}</td>
    </tr>
  );
}

interface Props {
  route: Route;
  checkpoint: Checkpoint;
  heatmap: Heatmap;
  hour: number;
  onClose: () => void;
  onStep: (index: number) => void;
}

/**
 * One checkpoint, with its two time bases kept apart: the weather at estimated arrival,
 * and the forecast for the same spot at the slider's hour.
 */
export function CheckpointInspector({ route, checkpoint, heatmap, hour, onClose, onStep }: Props) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const { weather, hazards, risk } = checkpoint;
  const position = route.checkpoints.findIndex((c) => c.index === checkpoint.index);
  const previous = route.checkpoints[position - 1];
  const next = route.checkpoints[position + 1];
  const sample = heatmap.samples.find((s) => s.id === checkpoint.sample_id);
  const slot = heatmap.hours[hour];
  const hazardBadge = (level: string | null) => <RiskBadge level={level ?? "unknown"} />;
  const wind = hazards.wind;

  return (
    <section className="inspector" aria-label="Checkpoint details" data-testid="inspector">
      <div className="flex items-start justify-between gap-2">
        <div>
          <p className="stat-label">
            {routeName(route.id)} · checkpoint {position + 1} of {route.checkpoints.length}
          </p>
          <h2 className="font-display text-lg leading-tight font-extrabold">
            Mile {checkpoint.distance_miles.toLocaleString("en-US", { maximumFractionDigits: 1 })}{" "}
            from origin
          </h2>
        </div>
        <button type="button" className="icon-button" onClick={onClose} aria-label="Close details">
          ×
        </button>
      </div>

      <h3 className="time-basis">At arrival</h3>
      <p className="text-sm">
        {checkpoint.eta_local
          ? `Estimated ${formatDateTime(checkpoint.eta_local)}`
          : "Arrival time not available"}
      </p>
      <p className="my-1.5">
        <RiskBadge level={risk.level} text={risk.summary} />
      </p>
      <table className="w-full text-sm">
        <caption className="sr-only">Weather and hazard levels at arrival</caption>
        <tbody>
          <Reading
            label="Wind speed"
            value={formatSpeed(weather?.wind_speed_mph)}
            level={hazardBadge(wind.level)}
          />
          <Reading label="Wind gusts" value={formatSpeed(weather?.wind_gust_mph)} />
          <Reading
            label="Rainfall"
            value={formatPrecipitation(weather?.rain_in_per_hr)}
            level={hazardBadge(hazards.rain.level)}
          />
          <Reading
            label="Snowfall"
            value={formatPrecipitation(weather?.snow_in_per_hr)}
            level={hazardBadge(hazards.snow.level)}
          />
        </tbody>
      </table>
      <ul className="mt-1.5 space-y-0.5 text-xs text-ink-soft">
        {wind.cargo_rule_applied && (
          <li className="font-semibold text-ink">
            Cargo weight rule raised wind from {riskStyle(wind.base_level).label} to{" "}
            {riskStyle(wind.level).label}.
          </li>
        )}
        {risk.determined_by.length > 0 && (
          <li>Decided by {risk.determined_by.map((v) => VARIABLE_LABELS[v] ?? v).join(", ")}.</li>
        )}
        <li>
          Data {checkpoint.data_complete ? "complete" : "incomplete"}
          {checkpoint.missing_variables.length > 0 &&
            `: missing ${checkpoint.missing_variables.map((v) => VARIABLE_LABELS[v] ?? v).join(", ")}`}
          .
        </li>
        {checkpoint.unavailable_reason && (
          <li>{describeUnavailable(checkpoint.unavailable_reason)}.</li>
        )}
        <li>Gusts are shown for information and do not affect the risk level.</li>
        {weather?.wind_valid_time_utc && (
          <li>Wind forecast valid {formatDateTime(weather.wind_valid_time_utc)}.</li>
        )}
        {weather?.precipitation_period_end_utc && (
          <li>
            Rain and snow for the hour ending {formatDateTime(weather.precipitation_period_end_utc)}
            .
          </li>
        )}
      </ul>

      <h3 className="time-basis time-basis-band">Forecast band: +{hour} h after departure</h3>
      <p className="text-sm">{slot ? formatDateTime(slot.time_local) : NOT_AVAILABLE}</p>
      <p className="my-1.5">
        <RiskBadge
          level={sample?.risk[hour]}
          text={
            sample?.risk[hour] === "unknown" && sample.known_level[hour]
              ? `Unknown, at least ${riskStyle(sample.known_level[hour]).label}`
              : undefined
          }
        />
      </p>
      <table className="w-full text-sm">
        <caption className="sr-only">Forecast at the selected hour</caption>
        <tbody>
          <Reading label="Wind speed" value={formatSpeed(sample?.wind_speed_mph[hour])} />
          <Reading label="Wind gusts" value={formatSpeed(sample?.wind_gust_mph[hour])} />
          <Reading label="Rainfall" value={formatPrecipitation(sample?.rain_in_per_hr[hour])} />
          <Reading label="Snowfall" value={formatPrecipitation(sample?.snow_in_per_hr[hour])} />
        </tbody>
      </table>

      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          className="button-secondary"
          disabled={!previous}
          onClick={() => previous && onStep(previous.index)}
        >
          ← Previous
        </button>
        <button
          type="button"
          className="button-secondary"
          disabled={!next}
          onClick={() => next && onStep(next.index)}
        >
          Next →
        </button>
      </div>
      <div className="mt-2">
        <OpenMeteoCredit />
      </div>
    </section>
  );
}
