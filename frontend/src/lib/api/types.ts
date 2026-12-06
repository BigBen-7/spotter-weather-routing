/**
 * Request and response shapes of the Django API, as documented in
 * docs/backend/api-contract.md. Field names and meanings are the backend's.
 */
import type { Feature, FeatureCollection, LineString } from "geojson";

/** Hazard classifications produced by the backend. */
export type HazardLevel = "low" | "moderate" | "high" | "severe" | "no_travel";
/** Overall classifications can also be unknown. */
export type RiskLevel = HazardLevel | "unknown";

export type CheckpointInterval = 10 | 25 | 50;
export type DepartureFold = "earlier" | "later";

export interface AnalysisRequest {
  origin: string;
  destination: string;
  /** Wall-clock time at the origin, without offset: YYYY-MM-DDTHH:MM[:SS]. */
  departure_time: string;
  cargo_weight_lb: number;
  checkpoint_interval_miles: CheckpointInterval;
  departure_time_fold?: DepartureFold;
}

export interface HealthResponse {
  status: string;
  routing_configured: boolean;
}

export interface ResolvedPlace {
  query: string;
  address: string;
  latitude: number;
  longitude: number;
}

export interface CodedMessage {
  code: string;
  message: string;
}

export interface RouteReason extends CodedMessage {
  from_mile?: number;
  to_mile?: number;
}

export interface RouteMetrics {
  miles_by_level: Record<RiskLevel, number>;
  severe_miles: number;
  high_miles: number;
  /** 0-3, or null for a route with No Travel or missing weather. */
  average_risk: number | null;
  coverage_percent: number;
}

export interface CheckpointWeather {
  wind_speed_mph: number | null;
  wind_gust_mph: number | null;
  rain_in_per_hr: number | null;
  snow_in_per_hr: number | null;
  wind_valid_time_utc: string | null;
  precipitation_period_start_utc: string | null;
  precipitation_period_end_utc: string | null;
}

export interface Hazard {
  level: HazardLevel | null;
}

export interface WindHazard extends Hazard {
  base_level: HazardLevel | null;
  cargo_rule_applied: boolean;
}

export type WeatherVariable = "wind" | "rain" | "snow";

export interface Checkpoint {
  index: number;
  sample_id: string;
  distance_miles: number;
  represented_from_mile: number;
  represented_to_mile: number;
  latitude: number;
  longitude: number;
  elapsed_seconds: number | null;
  eta_utc: string | null;
  eta_local: string | null;
  weather: CheckpointWeather | null;
  hazards: { wind: WindHazard; rain: Hazard; snow: Hazard };
  risk: {
    level: RiskLevel;
    known_level: HazardLevel | null;
    determined_by: string[];
    summary: string;
  };
  data_complete: boolean;
  missing_variables: WeatherVariable[];
  unavailable_reason: string | null;
}

export interface Route {
  id: string;
  status: "eligible" | "excluded";
  exclusion_reasons: RouteReason[];
  notices: RouteReason[];
  countries: string[];
  distance_miles: number;
  travel_time_seconds: number;
  traffic_delay_seconds: number | null;
  arrival_utc: string;
  arrival_local: string;
  metrics: RouteMetrics;
  geometry: LineString;
  checkpoints: Checkpoint[];
}

export interface Recommendation {
  route_id: string | null;
  label: string;
  explanation: string;
  ranked_route_ids: string[];
  excluded_route_ids: string[];
  deciding_criterion: string | null;
  tied_route_ids: string[];
}

export interface HeatmapHour {
  hour: number;
  time_utc: string;
  time_local: string;
}

/** Every array has one entry per heatmap hour (0-48). */
export interface HeatmapSample {
  id: string;
  latitude: number;
  longitude: number;
  risk: RiskLevel[];
  known_level: (HazardLevel | null)[];
  wind_speed_mph: (number | null)[];
  wind_gust_mph: (number | null)[];
  rain_in_per_hr: (number | null)[];
  snow_in_per_hr: (number | null)[];
}

export interface CorridorProperties {
  route_id: string;
  checkpoint_index: number;
  sample_id: string;
  from_mile: number;
  to_mile: number;
}

export type CorridorFeature = Feature<LineString, CorridorProperties>;

export interface Heatmap {
  hours: HeatmapHour[];
  samples: HeatmapSample[];
  corridor: FeatureCollection<LineString, CorridorProperties>;
}

export interface Attribution {
  name: string;
  url: string;
}

export interface AnalysisResponse {
  request: { cargo_weight_lb: number; checkpoint_interval_miles: number };
  origin: ResolvedPlace;
  destination: ResolvedPlace;
  departure: { time_zone: string; local: string; utc: string };
  forecast: { provider: string; retrieved_at_utc: string; horizon_end_utc: string };
  route_count: { requested: number; returned: number };
  routes: Route[];
  recommendation: Recommendation;
  heatmap: Heatmap;
  warnings: CodedMessage[];
  disclosures: string[];
  attribution: Attribution[];
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details: {
      fields?: Record<string, string[] | string>;
      field?: string;
      provider?: string;
      retry_after_seconds?: number | null;
      options?: { earlier: string; later: string };
    };
  };
}
