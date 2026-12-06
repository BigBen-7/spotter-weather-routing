import { EMPTY_TRIP, parseCargoWeight, validateTrip, type TripFormValues } from "@/lib/form";

const VALID: TripFormValues = {
  origin: "  Denver, CO ",
  destination: "Omaha, NE",
  departureTime: "2027-01-15T08:00",
  cargoWeight: "35000",
  interval: 25,
};

describe("validateTrip", () => {
  it("builds exactly the request the API documents", () => {
    expect(validateTrip(VALID)).toEqual({
      ok: true,
      request: {
        origin: "Denver, CO",
        destination: "Omaha, NE",
        departure_time: "2027-01-15T08:00",
        cargo_weight_lb: 35000,
        checkpoint_interval_miles: 25,
      },
    });
  });

  it("sends the local wall-clock time untouched, whatever the browser's zone", () => {
    for (const departureTime of ["2027-03-14T02:30", "2027-11-07T01:30", "2027-06-01T23:59:59"]) {
      const result = validateTrip({ ...VALID, departureTime });
      expect(result.ok && result.request.departure_time).toBe(departureTime);
    }
  });

  it("requires every input and invents no defaults", () => {
    const result = validateTrip(EMPTY_TRIP);
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors).sort()).toEqual([
      "cargo_weight_lb",
      "departure_time",
      "destination",
      "origin",
    ]);
    expect(EMPTY_TRIP.interval).toBe(25);
  });

  it("treats blank places as missing and limits their length", () => {
    const blank = validateTrip({ ...VALID, origin: "   " });
    expect(!blank.ok && blank.errors.origin).toBeTruthy();
    const long = validateTrip({ ...VALID, destination: "a".repeat(201) });
    expect(!long.ok && long.errors.destination).toMatch(/200/);
  });

  it.each([10, 25, 50] as const)("accepts a %i mile interval", (interval) => {
    const result = validateTrip({ ...VALID, interval });
    expect(result.ok && result.request.checkpoint_interval_miles).toBe(interval);
  });

  it("rejects any other interval", () => {
    expect(validateTrip({ ...VALID, interval: 30 as 25 }).ok).toBe(false);
  });
});

describe("parseCargoWeight", () => {
  it.each([
    ["0", 0],
    ["-0", 0],
    ["35000", 35000],
    ["35,000", 35000],
    ["30000.5", 30000.5],
    [".5", 0.5],
    ["999999999", 999999999],
  ])("accepts %s", (input, value) => {
    expect(parseCargoWeight(input)).toEqual({ ok: true, value });
  });

  it.each(["", "  ", "abc", "12lb", "1e5", "0x10", "Infinity", "NaN", "3,5000", "1 000"])(
    "rejects %j as not a number",
    (input) => {
      expect(parseCargoWeight(input).ok).toBe(false);
    },
  );

  it("rejects a negative weight with its own message", () => {
    expect(parseCargoWeight("-1")).toEqual({
      ok: false,
      message: "Cargo weight cannot be negative.",
    });
  });

  it("invents no upper limit", () => {
    expect(parseCargoWeight("1000000000000").ok).toBe(true);
  });
});
