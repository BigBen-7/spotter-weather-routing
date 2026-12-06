"use client";

import { useId, type FormEvent, type ReactNode, type Ref } from "react";
import type { FormFieldName } from "@/lib/api/errors";
import { formatWait } from "@/lib/format";
import { CHECKPOINT_INTERVALS, MAX_PLACE_LENGTH, type FieldErrors } from "@/lib/form";
import type { TripFormValues } from "@/lib/form";

interface TripFormProps {
  values: TripFormValues;
  errors: FieldErrors;
  busy: boolean;
  /** Seconds until the rate limit allows another request. */
  waitSeconds: number;
  ref?: Ref<HTMLFormElement>;
  onChange: (patch: Partial<TripFormValues>, field: FormFieldName) => void;
  onSubmit: () => void;
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: string;
  error?: string;
  children: (describedBy: string | undefined) => ReactNode;
}) {
  const describedBy = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ");
  return (
    <div className="relative">
      <label htmlFor={id} className="field-label">
        {label}
      </label>
      {children(describedBy || undefined)}
      {hint && (
        <p id={`${id}-hint`} className="field-hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="field-error">
          {error}
        </p>
      )}
    </div>
  );
}

export function TripForm(props: TripFormProps) {
  const { ref, values, errors, busy, waitSeconds, onChange } = props;
  const prefix = useId();
  const id = (name: FormFieldName) => `${prefix}-${name}`;

  function submit(event: FormEvent) {
    event.preventDefault();
    props.onSubmit();
  }

  const place = (name: "origin" | "destination", label: string, marker: string) => (
    <Field
      id={id(name)}
      label={
        <>
          <span aria-hidden="true" className="endpoint-tag">
            {marker}
          </span>
          {label}
        </>
      }
      error={errors[name]}
    >
      {(describedBy) => (
        <input
          id={id(name)}
          name={name}
          type="text"
          className="input"
          autoComplete="off"
          maxLength={MAX_PLACE_LENGTH}
          placeholder="City and state, or address"
          required
          aria-invalid={Boolean(errors[name])}
          aria-describedby={describedBy}
          value={values[name]}
          onChange={(event) => onChange({ [name]: event.target.value }, name)}
        />
      )}
    </Field>
  );

  return (
    <form ref={ref} noValidate onSubmit={submit} aria-label="Trip details">
      <h2 className="group-heading">Route</h2>
      <div className="route-legs space-y-2">
        {place("origin", "Origin", "A")}
        {place("destination", "Destination", "B")}
      </div>

      <h2 className="group-heading group-rule">Departure and load</h2>
      <div className="space-y-2">
        <Field
          id={id("departure_time")}
          label="Departure date and time"
          hint="Local time at the origin. Spotter works out the time zone."
          error={errors.departure_time}
        >
          {(describedBy) => (
            <input
              id={id("departure_time")}
              name="departure_time"
              type="datetime-local"
              className="input"
              required
              aria-invalid={Boolean(errors.departure_time)}
              aria-describedby={describedBy}
              value={values.departureTime}
              onChange={(event) =>
                onChange({ departureTime: event.target.value }, "departure_time")
              }
            />
          )}
        </Field>

        <Field
          id={id("cargo_weight_lb")}
          label="Cargo weight (lb), excluding truck and trailer"
          error={errors.cargo_weight_lb}
        >
          {(describedBy) => (
            <input
              id={id("cargo_weight_lb")}
              name="cargo_weight_lb"
              type="text"
              inputMode="decimal"
              className="input data"
              autoComplete="off"
              placeholder="Pounds of cargo"
              required
              aria-invalid={Boolean(errors.cargo_weight_lb)}
              aria-describedby={describedBy}
              value={values.cargoWeight}
              onChange={(event) => onChange({ cargoWeight: event.target.value }, "cargo_weight_lb")}
            />
          )}
        </Field>
      </div>

      <h2 className="group-heading group-rule">Weather sampling</h2>
      <div>
        <fieldset aria-describedby={`${id("checkpoint_interval_miles")}-hint`}>
          <legend className="field-label">Weather checkpoint every</legend>
          <div className="segmented">
            {CHECKPOINT_INTERVALS.map((miles) => (
              <label key={miles}>
                <input
                  type="radio"
                  name="checkpoint_interval_miles"
                  className="sr-only"
                  value={miles}
                  checked={values.interval === miles}
                  onChange={() => onChange({ interval: miles }, "checkpoint_interval_miles")}
                />
                <span>{miles} miles</span>
              </label>
            ))}
          </div>
          <p id={`${id("checkpoint_interval_miles")}-hint`} className="field-hint">
            Applies to every route in the comparison.
          </p>
          {errors.checkpoint_interval_miles && (
            <p className="field-error">{errors.checkpoint_interval_miles}</p>
          )}
        </fieldset>
      </div>

      <button
        type="submit"
        className="button-primary mt-4 w-full"
        disabled={busy || waitSeconds > 0}
      >
        {busy
          ? "Comparing routes…"
          : waitSeconds > 0
            ? `Try again in ${formatWait(waitSeconds, true)}`
            : "Compare routes"}
      </button>
      <p className="field-hint mt-2">Trips must start and end in the contiguous United States.</p>
    </form>
  );
}
