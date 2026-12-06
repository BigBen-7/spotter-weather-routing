import type { AnalysisResponse, HeatmapSample, RiskLevel } from "@/lib/api/types";
import {
  buildRouteForecast,
  describeChanges,
  describeHour,
  summarizeHour,
} from "@/lib/heatmapSummary";
import { fixture } from "./helpers";

const HOURS = 49;

/** One route with `n` stretches whose samples all start from the given arrays. */
function routeWith(
  n: number,
  make: (index: number) => Partial<HeatmapSample>,
  routeId = "route-1",
): AnalysisResponse {
  const data = fixture("three");
  const samples = Array.from({ length: n }, (_, index) => ({
    id: `s${index}`,
    latitude: 0,
    longitude: 0,
    risk: Array<RiskLevel>(HOURS).fill("low"),
    known_level: Array(HOURS).fill(null),
    wind_speed_mph: Array(HOURS).fill(5),
    wind_gust_mph: Array(HOURS).fill(8),
    rain_in_per_hr: Array(HOURS).fill(0),
    snow_in_per_hr: Array(HOURS).fill(0),
    ...make(index),
  })) as HeatmapSample[];
  data.heatmap.samples = samples;
  data.heatmap.corridor.features = samples.map((sample, index) => ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: [] },
    properties: {
      route_id: routeId,
      checkpoint_index: index,
      sample_id: sample.id,
      from_mile: index,
      to_mile: index + 1,
    },
  }));
  return data;
}

const text = (data: AnalysisResponse, hour: number, routeId = "route-1") => {
  const summary = summarizeHour(buildRouteForecast(data, routeId), hour);
  return { line: describeHour(summary), changes: describeChanges(summary), summary };
};

describe("an all-Low forecast", () => {
  it("says so, with the backend's readings, and reports no change", () => {
    const { line, changes } = text(
      routeWith(23, (i) => ({
        wind_speed_mph: Array(HOURS).fill(i === 4 ? 8.9 : 3),
      })),
      24,
    );
    expect(line).toBe(
      "Route 1 at +24 h: all 23 stretches Low · peak wind 8.9 mph · no rain or snow.",
    );
    expect(changes).toBe("No risk-category changes from +0 h to +48 h.");
  });

  it("does not round a reading up: 8.99 shows as 8.9", () => {
    const { line } = text(
      routeWith(2, () => ({ wind_speed_mph: Array(HOURS).fill(8.99) })),
      0,
    );
    expect(line).toContain("peak wind 8.9 mph");
  });

  it("uses the singular for one stretch", () => {
    expect(
      text(
        routeWith(1, () => ({})),
        0,
      ).line,
    ).toContain("1 stretch Low");
  });
});

describe("a mixed forecast", () => {
  const data = routeWith(9, (i) => {
    const risk = Array<RiskLevel>(HOURS).fill("low");
    if (i >= 3 && i < 6) risk.fill("moderate", 0, 24).fill("severe", 24);
    return {
      risk,
      wind_speed_mph: Array(HOURS).fill(i >= 3 && i < 6 ? 31 : 6),
      rain_in_per_hr: Array(HOURS).fill(i === 4 ? 0.62 : 0),
    };
  });

  it("counts each category and shows the peak readings that exist", () => {
    const { line, summary } = text(data, 30);
    expect(summary.counts).toMatchObject({ low: 6, moderate: 0, severe: 3 });
    expect(line).toBe(
      "Route 1 at +30 h: 6 Low, 3 Severe of 9 stretches · peak wind 31 mph · peak rain 0.62 in/hr · no snow.",
    );
  });

  it("reports where the categories change, whatever hour is selected", () => {
    const expected =
      "Risk categories change on 3 of 9 stretches between +0 h and +48 h, first at +24 h.";
    expect(text(data, 0).changes).toBe(expected);
    expect(text(data, 48).changes).toBe(expected);
  });

  it("counts the stretches of the selected route only", () => {
    const three = fixture("three");
    const { summary } = text(three, 0, "route-3");
    expect(summary.stretches).toBe(
      three.heatmap.corridor.features.filter((f) => f.properties.route_id === "route-3").length,
    );
  });
});

describe("missing data", () => {
  it("counts Unknown as its own category and never as Low", () => {
    const data = routeWith(4, (i) => ({
      risk: Array<RiskLevel>(HOURS).fill(i < 2 ? "unknown" : "low"),
    }));
    expect(text(data, 3).line).toContain("2 Low, 2 Unknown of 4 stretches");
  });

  it("treats a missing hour or sample as Unknown", () => {
    const data = routeWith(2, () => ({}));
    data.heatmap.samples.pop();
    data.heatmap.samples[0]!.risk.length = 10;
    const { summary } = text(data, 20);
    expect(summary.counts.unknown).toBe(2);
    expect(summary.counts.low).toBe(0);
  });

  it("says when readings are absent and does not invent a zero", () => {
    const data = routeWith(3, (i) => ({
      wind_speed_mph: Array(HOURS).fill(i === 0 ? 12 : null),
      rain_in_per_hr: Array(HOURS).fill(null),
      snow_in_per_hr: Array(HOURS).fill(null),
    }));
    expect(text(data, 0).line).toBe(
      "Route 1 at +0 h: all 3 stretches Low · peak wind 12 mph (no reading on 2 of 3 stretches) · rain not available · snow not available.",
    );
  });

  it("says wind is not available when no stretch has a value", () => {
    const data = routeWith(2, () => ({ wind_speed_mph: Array(HOURS).fill(null) }));
    expect(text(data, 0).line).toContain("wind not available");
  });

  it("does not show a real but tiny reading as zero", () => {
    const data = routeWith(1, () => ({
      wind_speed_mph: Array(HOURS).fill(0.04),
      rain_in_per_hr: Array(HOURS).fill(0.0004),
    }));
    const { line } = text(data, 0);
    expect(line).toContain("peak wind under 0.1 mph");
    expect(line).toContain("peak rain under 0.001 in/hr");
  });

  it("changes into Unknown count as a change", () => {
    const data = routeWith(1, () => ({
      risk: Array<RiskLevel>(HOURS).fill("low").fill("unknown", 45),
    }));
    expect(text(data, 0).changes).toContain("first at +45 h");
  });

  it("handles a route with no stretches", () => {
    const { line, changes } = text(
      routeWith(0, () => ({})),
      0,
    );
    expect(line).toBe("Route 1 at +0 h: no forecast stretches were returned.");
    expect(changes).toBe("");
  });
});
