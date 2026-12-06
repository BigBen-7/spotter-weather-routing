/** Client-side input checks. The backend remains the authority and re-validates. */
import type { FormFieldName } from "./api/errors";
import type { AnalysisRequest, CheckpointInterval } from "./api/types";

export const CHECKPOINT_INTERVALS: readonly CheckpointInterval[] = [10, 25, 50];
export const MAX_PLACE_LENGTH = 200;

export interface TripFormValues {
  origin: string;
  destination: string;
  /** Exactly as the datetime-local input reports it: origin wall-clock time. */
  departureTime: string;
  cargoWeight: string;
  interval: CheckpointInterval;
}

export const EMPTY_TRIP: TripFormValues = {
  origin: "",
  destination: "",
  departureTime: "",
  cargoWeight: "",
  interval: 25,
};

export type FieldErrors = Partial<Record<FormFieldName, string>>;

const LOCAL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
const PLAIN_NUMBER = /^(\d+(\.\d*)?|\.\d+)$/;
const GROUPED_NUMBER = /^\d{1,3}(,\d{3})+(\.\d*)?$/;

type WeightResult = { ok: true; value: number } | { ok: false; message: string };

export function parseCargoWeight(input: string): WeightResult {
  const text = input.trim();
  if (!text) return { ok: false, message: "Enter the cargo weight. Use 0 for an empty load." };
  const unsigned = text.startsWith("-") ? text.slice(1) : text;
  const grouped = GROUPED_NUMBER.test(unsigned);
  if (!grouped && !PLAIN_NUMBER.test(unsigned)) {
    return { ok: false, message: "Cargo weight must be a number of pounds." };
  }
  const value = Number(grouped ? unsigned.replaceAll(",", "") : unsigned);
  if (!Number.isFinite(value)) {
    return { ok: false, message: "Cargo weight must be a number of pounds." };
  }
  if (text.startsWith("-") && value !== 0) {
    return { ok: false, message: "Cargo weight cannot be negative." };
  }
  return { ok: true, value };
}

type TripResult = { ok: true; request: AnalysisRequest } | { ok: false; errors: FieldErrors };

export function validateTrip(values: TripFormValues): TripResult {
  const errors: FieldErrors = {};
  const origin = values.origin.trim();
  const destination = values.destination.trim();

  if (!origin) errors.origin = "Enter where the trip starts.";
  else if (origin.length > MAX_PLACE_LENGTH) errors.origin = "Use 200 characters or fewer.";
  if (!destination) errors.destination = "Enter where the trip ends.";
  else if (destination.length > MAX_PLACE_LENGTH)
    errors.destination = "Use 200 characters or fewer.";

  if (!values.departureTime) errors.departure_time = "Enter a complete departure date and time.";
  else if (!LOCAL_DATE_TIME.test(values.departureTime)) {
    errors.departure_time = "Enter a valid departure date and time.";
  }

  const weight = parseCargoWeight(values.cargoWeight);
  if (!weight.ok) errors.cargo_weight_lb = weight.message;

  if (!CHECKPOINT_INTERVALS.includes(values.interval)) {
    errors.checkpoint_interval_miles = "Choose 10, 25 or 50 miles.";
  }

  if (!weight.ok || Object.keys(errors).length > 0) return { ok: false, errors };

  return {
    ok: true,
    request: {
      origin,
      destination,
      // Sent untouched: the backend resolves the origin's time zone.
      departure_time: values.departureTime,
      cargo_weight_lb: weight.value,
      checkpoint_interval_miles: values.interval,
    },
  };
}
