"use client";

import { useMemo, type CSSProperties } from "react";
import { OpenMeteoCredit } from "@/components/ui/OpenMeteoCredit";
import { RiskSwatch } from "@/components/ui/RiskBadge";
import type { AnalysisResponse } from "@/lib/api/types";
import { formatDateTime, NOT_AVAILABLE, routeName } from "@/lib/format";
import {
  buildRouteForecast,
  describeChanges,
  describeHour,
  summarizeHour,
} from "@/lib/heatmapSummary";
import { RISK_ORDER, riskStyle } from "@/lib/risk";

export const MAX_HOUR = 48;

/** Labelled hours. Each label sits where the thumb is at that hour. */
const TICKS = [0, 12, 24, 36, 48];

export function ForecastTimeline({
  data,
  routeId,
  hour,
  onChange,
}: {
  data: AnalysisResponse;
  routeId: string | null;
  hour: number;
  onChange: (hour: number) => void;
}) {
  const slot = data.heatmap.hours[hour];
  const local = slot ? formatDateTime(slot.time_local) : NOT_AVAILABLE;
  const beyondForecast =
    slot !== undefined && Date.parse(slot.time_utc) > Date.parse(data.forecast.horizon_end_utc);
  const forecast = useMemo(
    () => (routeId ? buildRouteForecast(data, routeId) : null),
    [data, routeId],
  );
  const summary = forecast ? summarizeHour(forecast, hour) : null;
  const set = (value: number) => onChange(Math.min(MAX_HOUR, Math.max(0, value)));

  return (
    <section className="timeline" aria-labelledby="timeline-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="timeline-heading" className="section-heading">
          Weather heatmap{routeId ? `: ${routeName(routeId)}` : ""}
        </h2>
        <p className="data text-sm" data-testid="timeline-time">
          <strong>+{hour} h</strong> · {local}
          {slot && <span className="text-ink-soft"> ({formatDateTime(slot.time_utc)})</span>}
        </p>
      </div>

      <div className="mt-1.5 flex items-center gap-2">
        <button
          type="button"
          className="icon-button"
          aria-label="One hour earlier"
          disabled={hour <= 0}
          onClick={() => set(hour - 1)}
        >
          ‹
        </button>
        <div className="mx-3 flex-1">
          <input
            type="range"
            className="slider"
            min={0}
            max={MAX_HOUR}
            step={1}
            value={hour}
            aria-label="Forecast hour after departure"
            aria-valuetext={`${hour} hours after departure, ${local}`}
            aria-describedby={summary ? "hour-summary" : undefined}
            onChange={(event) => set(Number(event.target.value))}
          />
          <div className="slider-ticks data" aria-hidden="true">
            {TICKS.map((tick) => (
              <span key={tick} style={{ "--at": tick / MAX_HOUR } as CSSProperties}>
                +{tick} h
              </span>
            ))}
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="One hour later"
          disabled={hour >= MAX_HOUR}
          onClick={() => set(hour + 1)}
        >
          ›
        </button>
      </div>

      {summary && (
        <p id="hour-summary" className="hour-summary" data-testid="hour-summary">
          <span className="font-semibold">{describeHour(summary)}</span>{" "}
          {summary.stretches > 0 && (
            <span className="text-ink-soft" data-testid="hour-changes">
              {describeChanges(summary)}
            </span>
          )}{" "}
          {summary.counts.unknown > 0 && !beyondForecast && (
            <span className="text-ink-soft">
              Unknown: no usable forecast value for those stretches at this hour.
            </span>
          )}
        </p>
      )}

      {beyondForecast && (
        <p role="status" className="mt-1 text-sm font-semibold">
          This hour is beyond the available forecast, so it is shown as Unknown.
        </p>
      )}

      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1" aria-label="Risk legend">
        {RISK_ORDER.map((level) => (
          <li key={level} className="flex items-center gap-1.5 text-xs">
            <RiskSwatch level={level} />
            {riskStyle(level).label}
          </li>
        ))}
      </ul>

      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="flex items-center gap-1.5">
          <span className="key-band" aria-hidden="true" />
          Wide band: forecast at the hour above
        </span>
        <span className="flex items-center gap-1.5">
          <span className="key-line" aria-hidden="true" />
          Line and dots: risk at estimated arrival
        </span>
      </div>
      <p className="mt-0.5 text-sm leading-snug text-ink-soft">
        Moving the slider never changes the recommendation. Forecast retrieved{" "}
        {formatDateTime(data.forecast.retrieved_at_utc)}.
      </p>
      <OpenMeteoCredit />
    </section>
  );
}
