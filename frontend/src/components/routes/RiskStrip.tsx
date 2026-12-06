import type { Route } from "@/lib/api/types";
import { formatMiles } from "@/lib/format";
import { asRiskLevel, RISK_ORDER, riskStyle } from "@/lib/risk";

/**
 * A strip map: the route from A to B, each stretch the backend assigns to a checkpoint
 * coloured by that checkpoint's classification at arrival.
 */
export function RiskStrip({ route }: { route: Route }) {
  const total = route.distance_miles || 1;
  const summary = RISK_ORDER.filter((level) => route.metrics.miles_by_level[level] > 0)
    .map((level) => `${riskStyle(level).label} ${formatMiles(route.metrics.miles_by_level[level])}`)
    .join(", ");

  return (
    <div role="img" aria-label={`Risk along the route at arrival: ${summary}`} className="strip">
      {route.checkpoints.map((checkpoint) => {
        const level = asRiskLevel(checkpoint.risk.level);
        const width = checkpoint.represented_to_mile - checkpoint.represented_from_mile;
        return (
          <span
            key={checkpoint.index}
            data-level={level}
            className={level === "unknown" ? "hatched" : undefined}
            style={{
              left: `${(checkpoint.represented_from_mile / total) * 100}%`,
              width: `${(width / total) * 100}%`,
              backgroundColor: riskStyle(level).fill,
            }}
          />
        );
      })}
    </div>
  );
}
