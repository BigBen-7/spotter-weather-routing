import { asRiskLevel, riskStyle } from "@/lib/risk";

/** The one way a classification is shown: colour, letter cue and text together. */
export function RiskBadge({ level, text }: { level: unknown; text?: string }) {
  const key = asRiskLevel(level);
  const style = riskStyle(key);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      <RiskSwatch level={key} />
      <span className="text-sm font-semibold">{text ?? style.label}</span>
    </span>
  );
}

export function RiskSwatch({ level }: { level: unknown }) {
  const key = asRiskLevel(level);
  const style = riskStyle(key);
  return (
    <span
      aria-hidden="true"
      className={`risk-swatch ${key === "unknown" ? "hatched" : ""}`}
      style={{ backgroundColor: style.fill, color: style.text }}
    >
      {style.code}
    </span>
  );
}
