import { RiskSwatch } from "@/components/ui/RiskBadge";
import { RANKING_PRIORITIES } from "@/lib/ranking";
import { RISK_ORDER, riskStyle } from "@/lib/risk";

/**
 * Shown before the first comparison: how to read the risk marks and how routes are ranked.
 * It describes the backend's rules in words and holds no thresholds or sample results.
 */
export function StartGuide() {
  return (
    <section className="start-guide" aria-label="How Spotter compares routes">
      <p className="font-display text-base leading-snug font-extrabold">
        Spotter compares up to three truck routes by the weather expected at each checkpoint when
        you get there, your cargo weight and drive time.
      </p>
      <div className="mt-3 grid gap-x-6 gap-y-3 sm:grid-cols-[1fr_1fr]">
        <div>
          <h2 className="section-heading">Risk levels</h2>
          <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
            {RISK_ORDER.map((level) => (
              <li key={level} className="flex items-center gap-2">
                <RiskSwatch level={level} />
                {riskStyle(level).label}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-sm leading-snug text-ink-soft">
            From wind, rain and snow. Heavier cargo can raise the level for strong wind. Unknown
            means weather is missing, not that it is safe.
          </p>
        </div>
        <div>
          <h2 className="section-heading">How routes are ranked</h2>
          <ol className="list-decimal pl-5 text-sm">
            {RANKING_PRIORITIES.map((priority) => (
              <li key={priority}>{priority}</li>
            ))}
          </ol>
          <p className="mt-2 text-sm leading-snug text-ink-soft">
            Not ranked: routes with any No Travel checkpoint, missing weather or arrival times, or a
            path not confirmed for trucks within the US and Canada.
          </p>
        </div>
      </div>
    </section>
  );
}
