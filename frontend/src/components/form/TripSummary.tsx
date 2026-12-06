import type { AnalysisResponse } from "@/lib/api/types";
import { formatDateTime, formatWeight } from "@/lib/format";

/** The submitted trip as the backend resolved it. */
export function TripSummary({ data, onEdit }: { data: AnalysisResponse; onEdit: () => void }) {
  return (
    <section aria-label="Trip summary">
      <div className="flex items-start justify-between gap-3">
        <ol className="route-legs-compact min-w-0 space-y-1">
          {[
            { letter: "A", label: "Origin", place: data.origin },
            { letter: "B", label: "Destination", place: data.destination },
          ].map(({ letter, label, place }) => (
            <li key={letter} className="flex items-start gap-2">
              <span aria-hidden="true" className="endpoint-tag">
                {letter}
              </span>
              <span className="font-display text-lg leading-snug font-extrabold">
                <span className="sr-only">{label}: </span>
                {place.address}
              </span>
            </li>
          ))}
        </ol>
        <button type="button" className="button-secondary shrink-0" onClick={onEdit}>
          Edit trip
        </button>
      </div>
      <p className="dispatch-note mt-1.5">
        Departs {formatDateTime(data.departure.local)} ({data.departure.time_zone})
      </p>
      <p className="dispatch-note">
        {formatWeight(data.request.cargo_weight_lb)} cargo · checkpoints every{" "}
        {data.request.checkpoint_interval_miles} mi
      </p>
    </section>
  );
}
