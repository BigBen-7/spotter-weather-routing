/**
 * The backend's ranking order, as words for the screen. Presentation only: the backend
 * ranks, and the frontend never compares or re-orders routes.
 */
export const RANKING_PRIORITIES = [
  "Fewest Severe miles",
  "Fewest High miles",
  "Lowest average risk (0–3)",
  "Shortest drive time",
] as const;
