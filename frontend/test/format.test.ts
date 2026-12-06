import {
  formatCoverage,
  formatDateTime,
  formatDuration,
  formatWait,
  formatMiles,
  formatPrecipitation,
  formatSpeed,
  routeName,
} from "@/lib/format";
import { asRiskLevel, describeUnavailable, riskStyle } from "@/lib/risk";

describe("measurements", () => {
  it("shows missing values as not available, never as zero", () => {
    expect(formatSpeed(null)).toBe("Not available");
    expect(formatPrecipitation(undefined)).toBe("Not available");
    expect(formatSpeed(0)).toBe("0 mph");
    expect(formatPrecipitation(0)).toBe("0.00 in/hr");
  });

  it("never rounds a reading up across a threshold", () => {
    expect(formatSpeed(34.99)).toBe("34.9 mph");
    expect(formatSpeed(54.999)).toBe("54.9 mph");
    expect(formatPrecipitation(0.0999999)).toBe("0.099 in/hr");
    expect(formatPrecipitation(0.29)).toBe("0.29 in/hr");
  });

  it("never rounds incomplete coverage to 100%", () => {
    expect(formatCoverage(100)).toBe("100%");
    expect(formatCoverage(99.99)).toBe("99.9%");
    expect(formatCoverage(62.5)).toBe("62.5%");
  });

  it("never shows a non-zero distance as zero", () => {
    expect(formatMiles(0)).toBe("0 mi");
    expect(formatMiles(0.02)).toBe("<0.1 mi");
    expect(formatMiles(1234.56)).toBe("1,234.6 mi");
  });

  it("formats durations", () => {
    expect(formatDuration(2_400)).toBe("40 min");
    expect(formatDuration(7_260)).toBe("2 h 1 min");
    expect(formatDuration(90_000)).toBe("1 d 1 h 0 min");
  });
});

describe("waits", () => {
  it("counts seconds, minutes, hours and days", () => {
    expect(formatWait(1)).toBe("1 second");
    expect(formatWait(30)).toBe("30 seconds");
    expect(formatWait(59)).toBe("59 seconds");
    expect(formatWait(60)).toBe("1 min");
    expect(formatWait(90)).toBe("1 min 30 s");
    expect(formatWait(119)).toBe("1 min 59 s");
    expect(formatWait(125)).toBe("2 min 5 s");
    expect(formatWait(899)).toBe("14 min 59 s");
    expect(formatWait(900)).toBe("15 min");
    expect(formatWait(3_600)).toBe("1 h");
    expect(formatWait(3_661)).toBe("1 h 1 min 1 s");
    expect(formatWait(4_200)).toBe("1 h 10 min");
    expect(formatWait(42_177)).toBe("11 h 42 min 57 s");
    expect(formatWait(86_399)).toBe("23 h 59 min 59 s");
  });

  it("drops seconds from a day up and rounds minutes up", () => {
    expect(formatWait(86_400)).toBe("1 d");
    expect(formatWait(90_000)).toBe("1 d 1 h");
    expect(formatWait(93_784)).toBe("1 d 2 h 4 min"); // 1 d 2 h 3 min 4 s
    expect(formatWait(86_401)).toBe("1 d 1 min");
    expect(formatWait(172_800 + 7_200 + 180)).toBe("2 d 2 h 3 min");
  });

  it("rounds fractions up and never goes below zero", () => {
    expect(formatWait(29.2)).toBe("30 seconds");
    expect(formatWait(0)).toBe("0 seconds");
    expect(formatWait(-3)).toBe("0 seconds");
    expect(formatWait(0.1)).toBe("1 second");
  });

  it("has a short form for buttons, without seconds from an hour up", () => {
    expect(formatWait(7, true)).toBe("7 s");
    expect(formatWait(90, true)).toBe("1 min 30 s");
    expect(formatWait(900, true)).toBe("15 min");
    expect(formatWait(3_599, true)).toBe("59 min 59 s");
    expect(formatWait(4_200, true)).toBe("1 h 10 min");
    expect(formatWait(42_177, true)).toBe("11 h 43 min"); // 11 h 42 min 57 s, rounded up
    expect(formatWait(90_061, true)).toBe("1 d 1 h 2 min");
  });
});

describe("times", () => {
  it("keeps the wall-clock time and offset the API sent", () => {
    expect(formatDateTime("2027-01-15T08:00:00-07:00")).toBe("Fri 15 Jan, 08:00 UTC−07:00");
    expect(formatDateTime("2027-01-15T15:00:00Z")).toBe("Fri 15 Jan, 15:00 UTC");
    expect(formatDateTime("2027-07-04T23:30:00+05:30")).toBe("Sun 4 Jul, 23:30 UTC+05:30");
  });

  it("does not guess at unreadable timestamps", () => {
    expect(formatDateTime(null)).toBe("Not available");
    expect(formatDateTime("tomorrow")).toBe("Not available");
  });
});

describe("labels", () => {
  it("names routes in the provider's numbering", () => {
    expect(routeName("route-2")).toBe("Route 2");
    expect(routeName("other")).toBe("other");
  });

  it("treats anything unrecognised as Unknown, never Low", () => {
    for (const value of [undefined, null, "", "calm", 0, "toString"]) {
      expect(asRiskLevel(value)).toBe("unknown");
      expect(riskStyle(value).label).toBe("Unknown");
    }
  });

  it("keeps an unfamiliar unavailable reason visible", () => {
    expect(describeUnavailable("rate_limited")).toMatch(/limit/);
    expect(describeUnavailable("new_reason")).toBe("new_reason");
  });
});
