"use client";

import { useEffect, useRef, useState } from "react";
import type { ErrorPresentation } from "@/lib/api/errors";
import type { DepartureFold } from "@/lib/api/types";
import { formatDateTime, formatWait } from "@/lib/format";

/** A panel can appear below the trip form's fold on short screens, so bring it into view. */
function reveal(panel: HTMLElement | null) {
  panel?.scrollIntoView?.({ block: "nearest" });
}

/**
 * The analysis is one backend request, so there is no per-stage progress to report.
 * Only the real elapsed time is shown.
 */
export function LoadingPanel({ onCancel }: { onCancel: () => void }) {
  const [seconds, setSeconds] = useState(0);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    reveal(panel.current);
  }, []);
  useEffect(() => {
    const timer = setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section ref={panel} className="panel" aria-busy="true">
      <p role="status" className="font-display text-base font-bold">
        Retrieving truck routes and assessing weather at each checkpoint…
      </p>
      <div className="road-loader mt-3" aria-hidden="true" />
      <p className="mt-3 text-sm text-ink-soft">
        This usually takes a few seconds. Long routes, or a service that has been asleep, can take
        over a minute.
      </p>
      <div className="mt-3 flex items-center justify-between">
        <span className="data text-sm" aria-hidden="true">
          {seconds} s elapsed
        </span>
        <button type="button" className="button-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}

interface ErrorPanelProps {
  error: ErrorPresentation;
  waitSeconds: number;
  onRetry: (() => void) | null;
}

export function ErrorPanel({ error, waitSeconds, onRetry }: ErrorPanelProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    heading.current?.focus();
    reveal(panel.current);
  }, [error]);
  const limited = error.retryAfterSeconds !== null;

  return (
    <section ref={panel} className="panel panel-error" role="alert">
      <h2 ref={heading} tabIndex={-1} className="font-display text-base font-extrabold">
        {error.title}
      </h2>
      <p className="mt-1 text-sm">{error.message}</p>
      <p className="mt-1 text-sm text-ink-soft">{error.hint}</p>
      {limited && (
        <p className="mt-2 text-sm font-semibold">
          {waitSeconds > 0
            ? `You can try again in ${formatWait(waitSeconds)}.`
            : "You can try again now."}
        </p>
      )}
      {onRetry && (
        <button
          type="button"
          className="button-secondary mt-3"
          disabled={waitSeconds > 0}
          onClick={onRetry}
        >
          Try again
        </button>
      )}
    </section>
  );
}

/** The origin's clocks repeat this hour. The user chooses; Spotter never guesses. */
export function AmbiguousTimeChoice({
  message,
  options,
  onChoose,
}: {
  message: string;
  options: { earlier: string; later: string };
  onChoose: (fold: DepartureFold) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    heading.current?.focus();
    reveal(panel.current);
  }, []);

  return (
    <section ref={panel} className="panel panel-warning" role="alert">
      <h2 ref={heading} tabIndex={-1} className="font-display text-base font-extrabold">
        Which departure do you mean?
      </h2>
      <p className="mt-1 text-sm">
        {message.replace(/ Set departure_time_fold.*$/, "")} The clocks go back, so choose one.
      </p>
      <div className="mt-3 grid gap-2">
        {(["earlier", "later"] as const).map((fold) => (
          <button
            key={fold}
            type="button"
            className="button-secondary justify-between"
            onClick={() => onChoose(fold)}
          >
            <span className="capitalize">{fold} one</span>
            <span className="data">{formatDateTime(options[fold])}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
