import type { AnalysisResponse } from "@/lib/api/types";
import { formatDateTime, formatWeight } from "@/lib/format";

/** The submitted trip as the backend resolved it. */
export function TripSummary({ data, onEdit }: { data: AnalysisResponse; onEdit: () => void }) {
  return (
    <section aria-label="Trip summary">
      <ol className="space-y-1.5">
        {[
          { letter: "A", label: "Origin", place: data.origin },
          { letter: "B", label: "Destination", place: data.destination },
        ].map(({ letter, label, place }) => (
          <li key={letter} className="flex items-start gap-2">
            <span aria-hidden="true" className="endpoint-tag mt-0.5">
              {letter}
            </span>
            <span className="font-display text-base leading-snug font-bold">
              <span className="sr-only">{label}: </span>
              {place.address}
            </span>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-sm text-ink-soft">
        Departs {formatDateTime(data.departure.local)} ({data.departure.time_zone})
      </p>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink-soft">
          {formatWeight(data.request.cargo_weight_lb)} cargo · checkpoints every{" "}
          {data.request.checkpoint_interval_miles} mi
        </p>
        <button type="button" className="button-secondary" onClick={onEdit}>
          Edit trip
        </button>
      </div>
    </section>
  );
}
