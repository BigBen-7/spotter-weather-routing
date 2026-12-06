/**
 * The whole screen against a mocked API. The map is replaced by a stub that exposes the
 * props it was given and can raise the same events a map click would.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RouteMapProps } from "@/components/map/RouteMap";
import { Workspace } from "@/components/Workspace";
import type { AnalysisResponse } from "@/lib/api/types";
import { errorResponse, fixture, jsonResponse } from "./helpers";

vi.mock("next/dynamic", () => ({
  default: () =>
    function MapStub(props: RouteMapProps) {
      return (
        <div
          data-testid="map-stub"
          data-route={props.selectedRouteId ?? ""}
          data-hour={props.hour}
          data-checkpoint={props.selectedCheckpoint ?? ""}
          data-routes={props.analysis?.routes.length ?? 0}
        >
          <button onClick={() => props.onSelectRoute("route-2")}>map: route 2</button>
          <button onClick={() => props.onSelectCheckpoint(4)}>map: checkpoint 4</button>
        </div>
      );
    },
}));

type Responder = () => Response | Promise<Response>;

/** Health answers by itself; analysis requests take the queued responses in turn. */
function api(...responses: Responder[]) {
  const posts: Record<string, unknown>[] = [];
  const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).endsWith("/health")) {
      return jsonResponse({ status: "ok", routing_configured: true });
    }
    posts.push(JSON.parse(init!.body as string));
    const next = responses[Math.min(posts.length, responses.length) - 1];
    if (!next) throw new TypeError("no response queued");
    return next();
  });
  vi.stubGlobal("fetch", mock);
  return { mock, posts };
}

const ok =
  (data: AnalysisResponse): Responder =>
  () =>
    jsonResponse(data);

const field = (name: RegExp) => screen.getByLabelText(name);
const submitButton = () => screen.getByRole("button", { name: /compare routes|try again in/i });
const stub = () => screen.getByTestId("map-stub");

async function fillTrip(user: ReturnType<typeof userEvent.setup>, weight = "35000") {
  await user.type(field(/^.?.?Origin/), "Denver, CO");
  await user.type(field(/Destination/), "Omaha, NE");
  fireEvent.change(field(/Departure date and time/), { target: { value: "2027-01-15T08:00" } });
  await user.type(field(/Cargo weight/), weight);
}

async function analyse(data: AnalysisResponse = fixture("three")) {
  const user = userEvent.setup();
  const server = api(ok(data));
  render(<Workspace />);
  await fillTrip(user);
  await user.click(submitButton());
  await screen.findByTestId("recommendation");
  return { user, ...server };
}

const moveSlider = (hour: number) =>
  fireEvent.change(screen.getByRole("slider"), { target: { value: String(hour) } });

describe("initial state and form", () => {
  it("starts empty, with 25 miles selected and the required labels", async () => {
    api();
    render(<Workspace />);
    expect(field(/^.?.?Origin/)).toHaveValue("");
    expect(field(/Destination/)).toHaveValue("");
    expect(field(/Departure date and time/)).toHaveValue("");
    expect(field(/Cargo weight \(lb\), excluding truck and trailer/)).toHaveValue("");
    expect(screen.getByRole("radio", { name: "25 miles" })).toBeChecked();
    expect(screen.getAllByRole("radio").map((r) => (r as HTMLInputElement).value)).toEqual([
      "10",
      "25",
      "50",
    ]);
    expect(screen.getByText(/Local time at the origin/)).toBeInTheDocument();
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(await screen.findByText("Service ready")).toBeInTheDocument();
  });

  it("explains each missing field, focuses the first and sends nothing", async () => {
    const user = userEvent.setup();
    const { posts } = api();
    render(<Workspace />);
    await user.click(submitButton());

    expect(screen.getByText("Enter where the trip starts.")).toBeInTheDocument();
    expect(screen.getByText("Enter where the trip ends.")).toBeInTheDocument();
    expect(screen.getByText(/complete departure date/)).toBeInTheDocument();
    expect(screen.getByText(/Use 0 for an empty load/)).toBeInTheDocument();
    expect(field(/^.?.?Origin/)).toHaveAttribute("aria-invalid", "true");
    await vi.waitFor(() => expect(field(/^.?.?Origin/)).toHaveFocus());
    expect(posts).toEqual([]);
  });

  it.each([
    ["-5", "Cargo weight cannot be negative."],
    ["heavy", "Cargo weight must be a number of pounds."],
  ])("rejects a weight of %s", async (weight, message) => {
    const user = userEvent.setup();
    const { posts } = api();
    render(<Workspace />);
    await fillTrip(user, weight);
    await user.click(submitButton());
    expect(screen.getByText(message)).toBeInTheDocument();
    expect(field(/Cargo weight/)).toHaveAccessibleDescription(message);
    expect(posts).toEqual([]);
  });

  it("sends zero weight, the chosen interval and the untouched local time", async () => {
    const user = userEvent.setup();
    const { posts } = api(ok(fixture("three")));
    render(<Workspace />);
    await fillTrip(user, "0");
    await user.click(screen.getByRole("radio", { name: "50 miles" }));
    await user.click(submitButton());
    await screen.findByTestId("recommendation");

    expect(posts).toEqual([
      {
        origin: "Denver, CO",
        destination: "Omaha, NE",
        departure_time: "2027-01-15T08:00",
        cargo_weight_lb: 0,
        checkpoint_interval_miles: 50,
      },
    ]);
  });

  it("submits from the keyboard", async () => {
    const user = userEvent.setup();
    const { posts } = api(ok(fixture("three")));
    render(<Workspace />);
    await fillTrip(user);
    await user.keyboard("{Enter}");
    await screen.findByTestId("recommendation");
    expect(posts).toHaveLength(1);
  });

  it("shows a loading state and cannot be submitted twice", async () => {
    const user = userEvent.setup();
    let release!: (response: Response) => void;
    const { posts } = api(() => new Promise<Response>((resolve) => (release = resolve)));
    render(<Workspace />);
    await fillTrip(user);
    const form = screen.getByRole("form", { name: "Trip details" });
    act(() => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    fireEvent.submit(form);

    expect(screen.getByText(/Retrieving truck routes and assessing weather/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Comparing routes/ })).toBeDisabled();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("%");
    expect(posts).toHaveLength(1);

    await act(async () => release(jsonResponse(fixture("three"))));
    expect(await screen.findByTestId("recommendation")).toBeInTheDocument();
    expect(posts).toHaveLength(1);
  });

  it("can be cancelled while loading", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) =>
        url.endsWith("/health")
          ? Promise.resolve(jsonResponse({ status: "ok", routing_configured: true }))
          : new Promise((_resolve, reject) =>
              init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
            ),
      ),
    );
    render(<Workspace />);
    await fillTrip(user);
    await user.click(submitButton());
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByText(/Retrieving truck routes/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
    expect(field(/^.?.?Origin/)).toHaveValue("Denver, CO");
  });
});

describe("route results", () => {
  const card = (id: string) => screen.getByTestId(`route-card-${id}`);

  it("shows three routes in the backend's order, with its recommendation", async () => {
    await analyse();
    const verdict = screen.getByTestId("recommendation");
    expect(verdict).toHaveTextContent("Route 3 recommended");
    expect(verdict).toHaveTextContent("Best of 2 fully evaluated routes");
    expect(verdict).toHaveTextContent("fewest High miles");

    const cards = screen.getAllByTestId(/route-card-/);
    expect(cards.map((c) => c.dataset.testid)).toEqual([
      "route-card-route-3",
      "route-card-route-2",
      "route-card-route-1",
    ]);
    expect(card("route-3")).toHaveTextContent("Recommended");
    expect(card("route-2")).toHaveTextContent("Eligible, ranked 2");
    expect(stub()).toHaveAttribute("data-route", "route-3");
    expect(stub()).toHaveAttribute("data-routes", "3");
  });

  it("shows each route's figures from the API", async () => {
    await analyse();
    const high = within(card("route-2"));
    expect(high.getByText("200 mi", { exact: false })).toBeInTheDocument();
    expect(card("route-2")).toHaveTextContent("High75 mi");
    expect(card("route-2")).toHaveTextContent("3 h 40 min");
    expect(card("route-2")).toHaveTextContent("Arrives Fri 15 Jan, 11:40 UTC−06:00");
    expect(card("route-2")).toHaveTextContent("Weather coverage100%");
    expect(card("route-3")).toHaveTextContent("Route includes a toll section.");
  });

  it("explains an excluded route and does not score it", async () => {
    await analyse();
    expect(card("route-1")).toHaveTextContent("Excluded");
    expect(card("route-1")).toHaveTextContent("Not eligible for recommendation");
    expect(card("route-1")).toHaveTextContent("No Travel conditions at 3 checkpoint(s).");
    expect(card("route-1")).toHaveTextContent("No Travel75 mi");
    expect(card("route-1")).toHaveTextContent("Average riskNot scored");
  });

  it("shows only the routes returned and the shortfall warning", async () => {
    await analyse(fixture("fewer"));
    expect(screen.getAllByTestId(/route-card-/)).toHaveLength(2);
    expect(screen.getByText(/Only 2 of 3 route options/)).toBeInTheDocument();
  });

  it("recommends nothing when no route is eligible", async () => {
    await analyse(fixture("none"));
    const verdict = screen.getByTestId("recommendation");
    expect(verdict).toHaveTextContent("No recommendation available");
    expect(screen.queryByText("Recommended")).not.toBeInTheDocument();
    expect(card("route-1")).toHaveTextContent("No Travel conditions");
    expect(card("route-2")).toHaveTextContent("Required weather is missing");
    expect(card("route-2")).toHaveTextContent("Unknown75 mi");
    expect(card("route-2")).toHaveTextContent("Weather coverage62.5%");
    expect(screen.getByText(/returned no value for some checkpoints/)).toBeInTheDocument();
    // A route still shows on the map so its conditions can be inspected.
    expect(stub()).toHaveAttribute("data-route", "route-1");
  });

  it("selects a route from its card or from the map", async () => {
    const { user } = await analyse();
    await user.click(within(card("route-1")).getByRole("button", { name: "Route 1" }));
    expect(stub()).toHaveAttribute("data-route", "route-1");
    expect(within(card("route-1")).getByRole("button")).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByText("map: route 2"));
    expect(stub()).toHaveAttribute("data-route", "route-2");
    expect(within(card("route-2")).getByRole("button")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("heading", { name: "Weather heatmap: Route 2" })).toBeInTheDocument();
  });

  it("shows every disclosure and attribution the API sent", async () => {
    const data = fixture("three");
    await analyse(data);
    for (const text of data.disclosures) expect(screen.getByText(text)).toBeInTheDocument();
    for (const { name, url } of data.attribution) {
      expect(screen.getByRole("link", { name })).toHaveAttribute("href", url);
    }
    expect(screen.getAllByRole("link", { name: "CC BY 4.0" })[0]).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by/4.0/",
    );
  });

  it("explains the risk marks and ranking order before the first comparison, then makes way", async () => {
    const user = userEvent.setup();
    api(ok(fixture("three")));
    render(<Workspace />);

    const guide = screen.getByRole("region", { name: "How Spotter compares routes" });
    for (const level of ["Low", "Moderate", "High", "Severe", "No Travel", "Unknown"]) {
      expect(within(guide).getByText(level)).toBeInTheDocument();
    }
    expect(
      within(guide)
        .getAllByRole("listitem")
        .slice(-4)
        .map((item) => item.textContent),
    ).toEqual([
      "Fewest Severe miles",
      "Fewest High miles",
      "Lowest average risk (0–3)",
      "Shortest drive time",
    ]);
    // A key, not a preview: no routes or measurements.
    expect(guide).not.toHaveTextContent(/Route \d|\d+ mi\b|mph/);

    await fillTrip(user);
    await user.click(submitButton());
    await screen.findByTestId("recommendation");
    expect(screen.queryByRole("region", { name: "How Spotter compares routes" })).toBeNull();
  });

  it("collapses the form to the resolved trip, and keeps the inputs for editing", async () => {
    const { user } = await analyse();
    const summary = screen.getByRole("region", { name: "Trip summary" });
    expect(summary).toHaveTextContent("Origin Town, NE");
    expect(summary).toHaveTextContent("Destination City, SD");
    expect(summary).toHaveTextContent("America/Chicago");
    await user.click(screen.getByRole("button", { name: "Edit trip" }));
    expect(field(/^.?.?Origin/)).toHaveValue("Denver, CO");
  });
});

describe("details and checkpoints", () => {
  async function details() {
    const context = await analyse();
    await context.user.click(screen.getByRole("tab", { name: "Route details" }));
    return context;
  }

  it("lists every checkpoint and the miles at each risk level", async () => {
    const { user } = await details();
    await user.click(screen.getByRole("button", { name: "Route 1" }));
    expect(screen.getByRole("button", { name: /Checkpoints \(9\)/ })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("row", { name: /No Travel 75 mi/ })).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /Low 125 mi/ })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Exclusion reasons" })).toHaveTextContent(
      "No Travel conditions",
    );
    await user.click(screen.getByRole("button", { name: /Checkpoints \(9\)/ }));
    expect(screen.queryByRole("button", { name: /Mile 100/ })).not.toBeInTheDocument();
  });

  it("switches tabs with the arrow keys", async () => {
    const { user } = await analyse();
    screen.getByRole("tab", { name: "Compare routes" }).focus();
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Route details" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.getByRole("tab", { name: "Route details" })).toHaveFocus();
  });

  it("shows a checkpoint's arrival weather, hazards and cargo rule", async () => {
    const { user } = await details();
    await user.click(screen.getByRole("button", { name: "Route 1" }));
    await user.click(screen.getByRole("button", { name: /Mile 100/ }));

    const inspector = screen.getByTestId("inspector");
    expect(inspector).toHaveTextContent("Mile 100 from origin");
    expect(inspector).toHaveTextContent("Estimated Fri 15 Jan, 09:40 UTC−06:00");
    expect(inspector).toHaveTextContent("Wind speed47 mph");
    expect(inspector).toHaveTextContent("Wind gusts10 mph");
    expect(inspector).toHaveTextContent("Rainfall0.00 in/hr");
    expect(inspector).toHaveTextContent("Snowfall0.00 in/hr");
    expect(inspector).toHaveTextContent("Cargo weight rule raised wind from Severe to No Travel.");
    expect(inspector).toHaveTextContent("Data complete.");
    expect(within(inspector).getByRole("link", { name: /Open-Meteo/ })).toBeInTheDocument();
    expect(stub()).toHaveAttribute("data-checkpoint", "4");
  });

  it("opens from a map marker, steps between checkpoints and closes with Escape", async () => {
    const { user } = await analyse();
    await user.click(screen.getByText("map: checkpoint 4"));
    expect(screen.getByTestId("inspector")).toHaveTextContent("checkpoint 5 of 9");
    await user.click(screen.getByRole("button", { name: "Next →" }));
    expect(screen.getByTestId("inspector")).toHaveTextContent("checkpoint 6 of 9");
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("inspector")).not.toBeInTheDocument();
  });

  it("shows unavailable values as unavailable, not zero", async () => {
    const data = fixture("none");
    const { user } = await analyse(data);
    await user.click(screen.getByRole("button", { name: "Route 2" }));
    await user.click(screen.getByText("map: checkpoint 4"));

    const inspector = screen.getByTestId("inspector");
    const unknown = data.routes[1]!.checkpoints[4]!;
    expect(unknown.risk.level).toBe("unknown");
    expect(inspector).toHaveTextContent(unknown.risk.summary);
    expect(inspector).toHaveTextContent("RainfallNot available");
    expect(inspector).toHaveTextContent("Data incomplete: missing Rain.");
    expect(inspector).toHaveTextContent("The weather provider returned no value.");
  });

  it("handles a checkpoint with no timing at all", async () => {
    const data = fixture("three");
    const checkpoint = data.routes[2]!.checkpoints[4]!;
    Object.assign(checkpoint, {
      weather: null,
      eta_local: null,
      eta_utc: null,
      risk: { level: "unknown", known_level: null, determined_by: [], summary: "Unknown" },
      data_complete: false,
      unavailable_reason: "timing_unavailable",
    });
    const { user } = await analyse(data);
    await user.click(screen.getByText("map: checkpoint 4"));
    const inspector = screen.getByTestId("inspector");
    expect(inspector).toHaveTextContent("Arrival time not available");
    expect(inspector).toHaveTextContent("Wind speedNot available");
    expect(inspector).toHaveTextContent("Arrival time could not be calculated.");
  });
});

describe("forecast slider", () => {
  it("spans 0 to 48 in one-hour steps, starting at departure", async () => {
    await analyse();
    const slider = screen.getByRole("slider");
    expect(slider).toHaveAttribute("min", "0");
    expect(slider).toHaveAttribute("max", "48");
    expect(slider).toHaveAttribute("step", "1");
    expect(slider).toHaveValue("0");
    expect(screen.getByTestId("timeline-time")).toHaveTextContent(
      "+0 h · Fri 15 Jan, 08:00 UTC−06:00 (Fri 15 Jan, 14:00 UTC)",
    );
    expect(screen.getByRole("button", { name: "One hour earlier" })).toBeDisabled();
  });

  it.each([
    [24, "Sat 16 Jan, 08:00 UTC−06:00"],
    [48, "Sun 17 Jan, 08:00 UTC−06:00"],
  ])("shows the backend's time for hour %i", async (hour, time) => {
    await analyse();
    moveSlider(hour);
    expect(screen.getByTestId("timeline-time")).toHaveTextContent(time);
    expect(screen.getByRole("slider")).toHaveAttribute(
      "aria-valuetext",
      expect.stringContaining(time),
    );
    expect(stub()).toHaveAttribute("data-hour", String(hour));
  });

  it("summarises the selected route and hour from the response, without touching the verdict", async () => {
    const data = fixture("three");
    const { posts } = await analyse(data);
    const verdict = screen.getByTestId("recommendation").textContent;
    const summary = screen.getByTestId("hour-summary");
    expect(summary).toHaveTextContent(/^Route 3 at \+0 h: 6 Low, 3 Moderate of 9 stretches/);
    expect(screen.getByRole("slider")).toHaveAttribute("aria-describedby", "hour-summary");

    moveSlider(24);
    expect(summary).toHaveTextContent(/^Route 3 at \+24 h: 6 Low, 3 Severe of 9 stretches/);
    expect(screen.getByTestId("hour-changes")).toHaveTextContent(
      "Risk categories change on 9 of 9 stretches between +0 h and +48 h, first at +24 h.",
    );
    moveSlider(48);
    expect(summary).toHaveTextContent("all 9 stretches Unknown");

    await userEvent.click(screen.getByRole("button", { name: /Route 1/ }));
    expect(screen.getByTestId("hour-summary")).toHaveTextContent(/^Route 1 at \+48 h/);
    expect(posts).toHaveLength(1);
    expect(screen.getByTestId("recommendation").textContent).toBe(verdict);
  });

  it("changes no results and sends no request", async () => {
    const { user, mock } = await analyse();
    const before = {
      verdict: screen.getByTestId("recommendation").textContent,
      cards: screen.getAllByTestId(/route-card-/).map((c) => c.textContent),
      calls: mock.mock.calls.length,
    };
    for (const hour of [1, 24, 48, 7]) moveSlider(hour);
    await user.click(screen.getByRole("button", { name: "One hour later" }));

    expect(stub()).toHaveAttribute("data-hour", "8");
    expect(screen.getByTestId("recommendation").textContent).toBe(before.verdict);
    expect(screen.getAllByTestId(/route-card-/).map((c) => c.textContent)).toEqual(before.cards);
    expect(mock.mock.calls).toHaveLength(before.calls);
  });

  it("keeps arrival weather fixed while the forecast section follows the hour", async () => {
    const data = fixture("three");
    const { user } = await analyse(data);
    await user.click(screen.getByRole("button", { name: "Route 1" }));
    await user.click(screen.getByText("map: checkpoint 4"));
    const inspector = () => screen.getByTestId("inspector");
    const sample = data.heatmap.samples.find(
      (s) => s.id === data.routes[0]!.checkpoints[4]!.sample_id,
    )!;
    expect([sample.wind_speed_mph[0], sample.wind_speed_mph[24]]).toEqual([47, 12]);

    const arrival = () => inspector().textContent!.split("Forecast band")[0];
    const forecast = () => inspector().textContent!.split("Forecast band")[1];
    const atZero = arrival();
    expect(forecast()).toContain("Wind speed47 mph");

    moveSlider(24);
    expect(arrival()).toBe(atZero);
    expect(forecast()).toContain("+24 h after departure");
    expect(forecast()).toContain("Wind speed12 mph");

    moveSlider(48);
    expect(forecast()).toContain("RainfallNot available");
    expect(arrival()).toBe(atZero);
  });

  it("says when an hour is beyond the forecast", async () => {
    const data = fixture("three");
    data.forecast.horizon_end_utc = data.heatmap.hours[30]!.time_utc;
    await analyse(data);
    moveSlider(30);
    expect(screen.queryByText(/beyond the available forecast/)).not.toBeInTheDocument();
    moveSlider(31);
    expect(screen.getByText(/beyond the available forecast/)).toBeInTheDocument();
  });

  it("returns to hour 0 for a new comparison", async () => {
    const { user } = await analyse();
    moveSlider(24);
    await user.click(screen.getByRole("button", { name: "Edit trip" }));
    await user.click(submitButton());
    await screen.findByTestId("recommendation");
    expect(screen.getByRole("slider")).toHaveValue("0");
  });
});

describe("failures", () => {
  async function fail(...responses: Responder[]) {
    const user = userEvent.setup();
    const server = api(...responses);
    render(<Workspace />);
    await fillTrip(user);
    await user.click(submitButton());
    const alert = await screen.findByRole("alert");
    return { user, alert, ...server };
  }

  it("marks the field a location error belongs to, and clears it on edit", async () => {
    const { user, alert } = await fail(() =>
      errorResponse(422, "location_not_found", "No match for 'Omaha, NE'.", {
        field: "destination",
      }),
    );
    expect(alert).toHaveTextContent("Location not found");
    expect(field(/Destination/)).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();

    await user.type(field(/Destination/), "x");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(field(/Destination/)).toHaveAttribute("aria-invalid", "false");
  });

  it.each([
    [400, "validation_error", "Check your trip details"],
    [422, "departure_time_in_past", "Departure is in the past"],
    [422, "no_truck_route", "No truck route found"],
    [500, "internal_error", "Something went wrong in Spotter"],
    [502, "provider_error", "A data provider failed"],
    [503, "provider_rate_limited", "A data provider's limit is reached"],
    [504, "provider_timeout", "A data provider timed out"],
  ])("explains HTTP %i %s", async (status, code, title) => {
    const { alert } = await fail(() => errorResponse(status, code, "Details from the API."));
    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent("Details from the API.");
    expect(screen.queryByTestId("recommendation")).not.toBeInTheDocument();
  });

  it("explains an unreachable backend and retries only when asked", async () => {
    const { user, alert, posts } = await fail(
      () => Promise.reject(new TypeError("Failed to fetch")),
      ok(fixture("three")),
    );
    expect(alert).toHaveTextContent("Can't reach Spotter's service");
    expect(alert).not.toHaveTextContent("TypeError");
    expect(posts).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("recommendation")).toBeInTheDocument();
    expect(posts).toHaveLength(2);
  });

  it("explains a timeout", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) =>
        url.endsWith("/health")
          ? Promise.resolve(jsonResponse({ status: "ok", routing_configured: true }))
          : new Promise((_resolve, reject) =>
              init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
            ),
      ),
    );
    render(<Workspace />);
    await fillTrip(user);
    await user.click(submitButton());
    await act(() => vi.advanceTimersByTimeAsync(195_000));
    expect(screen.getByRole("alert")).toHaveTextContent("The comparison timed out");
  });

  it("counts down a rate limit and blocks submission, even after an edit", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const { posts } = api(() =>
      errorResponse(429, "rate_limited", "Too many route analyses from your address.", {
        retry_after_seconds: 30,
      }),
    );
    render(<Workspace />);
    await fillTrip(user);
    await user.click(submitButton());

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Too many requests");
    expect(alert).toHaveTextContent(/try again in (30|29) seconds/);
    expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
    expect(submitButton()).toBeDisabled();

    await user.type(field(/Destination/), "x");
    expect(submitButton()).toBeDisabled();
    fireEvent.submit(screen.getByRole("form", { name: "Trip details" }));

    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(submitButton()).toBeEnabled();
    expect(posts).toHaveLength(1);
  });

  describe("a data provider's rate limit", () => {
    const limited = (details: Record<string, unknown>) => () =>
      errorResponse(503, "provider_rate_limited", "Open-Meteo rate limit reached.", {
        provider: "Open-Meteo",
        ...details,
      });
    const tryAgain = () => screen.getByRole("button", { name: "Try again" });

    async function start(...responses: Responder[]) {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
      const server = api(...responses);
      render(<Workspace />);
      await fillTrip(user);
      await user.click(submitButton());
      const alert = await screen.findByRole("alert");
      return { user, alert, ...server };
    }

    it("counts the cooldown down, keeps Try again off until it ends, then allows one request", async () => {
      const { user, alert, posts } = await start(
        limited({ retry_after_seconds: 900 }),
        ok(fixture("three")),
      );
      expect(alert).toHaveTextContent("A data provider's limit is reached");
      expect(alert).toHaveTextContent("The weather provider (Open-Meteo) is temporarily limiting");
      expect(alert).toHaveTextContent(/You can try again in 15 min\./);
      expect(tryAgain()).toBeDisabled();
      expect(submitButton()).toBeDisabled();
      expect(submitButton()).toHaveTextContent("Try again in 15 min");

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(alert).toHaveTextContent(/You can try again in (14 min|13 min 59 s)\./);
      await act(() => vi.advanceTimersByTimeAsync(780_000));
      expect(alert).toHaveTextContent(/You can try again in (1 min|59 seconds)/);
      expect(tryAgain()).toBeDisabled();

      await act(() => vi.advanceTimersByTimeAsync(58_000));
      expect(alert).toHaveTextContent(/You can try again in [12] seconds?\./);
      expect(tryAgain()).toBeDisabled();
      expect(posts).toHaveLength(1); // nothing was sent by itself

      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(alert).toHaveTextContent("You can try again now.");
      expect(tryAgain()).toBeEnabled();
      expect(submitButton()).toBeEnabled();
      expect(posts).toHaveLength(1);

      // Two clicks in one moment still send a single request.
      const button = tryAgain();
      act(() => {
        fireEvent.click(button);
        fireEvent.click(button);
      });
      expect(await screen.findByTestId("recommendation")).toBeInTheDocument();
      expect(posts).toHaveLength(2);
      await user.click(screen.getByRole("button", { name: /map: route 2/ }));
      expect(posts).toHaveLength(2);
    });

    it("waits out a daily limit of nearly twelve hours before one more request", async () => {
      const { alert, posts } = await start(
        limited({ retry_after_seconds: 42_177 }),
        ok(fixture("three")),
      );
      expect(alert).toHaveTextContent(/You can try again in 11 h 42 min (57|56) s\./);
      expect(tryAgain()).toBeDisabled();
      expect(submitButton()).toBeDisabled();
      expect(submitButton()).toHaveTextContent("Try again in 11 h 43 min");

      await act(() => vi.advanceTimersByTimeAsync(3_600_000));
      expect(alert).toHaveTextContent(/You can try again in 10 h 42 min (5[0-9]) s\./);
      expect(tryAgain()).toBeDisabled();

      // Everything up to the last second: still waiting, nothing sent.
      await act(() => vi.advanceTimersByTimeAsync(38_575_000));
      expect(alert).toHaveTextContent(/You can try again in [1-2] seconds?\./);
      expect(tryAgain()).toBeDisabled();
      expect(submitButton()).toBeDisabled();
      expect(posts).toHaveLength(1);

      await act(() => vi.advanceTimersByTimeAsync(3_000));
      expect(alert).toHaveTextContent("You can try again now.");
      expect(tryAgain()).toBeEnabled();
      expect(submitButton()).toBeEnabled();
      expect(posts).toHaveLength(1);

      fireEvent.click(tryAgain());
      expect(await screen.findByTestId("recommendation")).toBeInTheDocument();
      expect(posts).toHaveLength(2);
    });

    it("shows a wait of more than a day in days, hours and minutes", async () => {
      const { alert } = await start(limited({ retry_after_seconds: 90_061 }));
      expect(alert).toHaveTextContent(/You can try again in 1 d 1 h [12] min\./);
      expect(submitButton()).toHaveTextContent(/Try again in 1 d 1 h [12] min/);
      expect(tryAgain()).toBeDisabled();
    });

    it("blocks the form, even after an edit, until the cooldown ends", async () => {
      const { user, posts } = await start(limited({ retry_after_seconds: 90 }));
      await user.type(field(/Destination/), "x");
      expect(submitButton()).toBeDisabled();
      fireEvent.submit(screen.getByRole("form", { name: "Trip details" }));
      await act(() => vi.advanceTimersByTimeAsync(91_000));
      expect(submitButton()).toBeEnabled();
      expect(posts).toHaveLength(1);
    });

    it("shows no countdown and keeps Try again available when no duration was given", async () => {
      const { user, alert, posts } = await start(limited({}), ok(fixture("three")));
      expect(alert).toHaveTextContent("A data provider's limit is reached");
      expect(alert).toHaveTextContent("Try again later.");
      expect(alert).not.toHaveTextContent(/temporarily limiting/);
      expect(alert).not.toHaveTextContent(/You can try again/);
      expect(tryAgain()).toBeEnabled();

      await act(() => vi.advanceTimersByTimeAsync(120_000));
      expect(posts).toHaveLength(1); // still nothing automatic

      await user.click(tryAgain());
      expect(await screen.findByTestId("recommendation")).toBeInTheDocument();
      expect(posts).toHaveLength(2);
    });

    it("treats an unusable duration as none", async () => {
      const { alert } = await start(limited({ retry_after_seconds: "900" }));
      expect(alert).not.toHaveTextContent(/You can try again/);
      expect(tryAgain()).toBeEnabled();
    });

    it("leaves Spotter's own 429 as it was", async () => {
      const { alert, posts } = await start(
        () =>
          errorResponse(429, "rate_limited", "Too many route analyses from your address.", {
            retry_after_seconds: 30,
          }),
        ok(fixture("three")),
      );
      expect(alert).toHaveTextContent("Too many requests");
      expect(alert).toHaveTextContent("Wait before comparing again.");
      expect(alert).not.toHaveTextContent(/weather provider/);
      expect(alert).toHaveTextContent(/You can try again in (30|29) seconds\./);
      expect(tryAgain()).toBeDisabled();
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(tryAgain()).toBeEnabled();
      expect(posts).toHaveLength(1);
    });

    it("gives other provider failures no countdown", async () => {
      const { alert } = await start(() =>
        errorResponse(502, "provider_error", "TomTom is unavailable.", {
          provider: "TomTom",
          retry_after_seconds: 900,
        }),
      );
      expect(alert).toHaveTextContent("A data provider failed");
      expect(alert).not.toHaveTextContent(/You can try again/);
      expect(tryAgain()).toBeEnabled();
    });
  });

  it("asks which repeated hour was meant and resubmits with the fold", async () => {
    const { user, alert, posts } = await fail(
      () =>
        errorResponse(
          422,
          "departure_time_ambiguous",
          "That time happens twice in America/Chicago. Set departure_time_fold to 'earlier' or 'later'.",
          {
            field: "departure_time",
            options: {
              earlier: "2027-11-07T01:30:00-05:00",
              later: "2027-11-07T01:30:00-06:00",
            },
          },
        ),
      ok(fixture("three")),
    );
    expect(alert).toHaveTextContent("Which departure do you mean?");
    expect(alert).toHaveTextContent("That time happens twice in America/Chicago.");
    expect(alert).not.toHaveTextContent("departure_time_fold");
    expect(within(alert).getByRole("button", { name: /earlier.*UTC−05:00/i })).toBeInTheDocument();
    expect(posts).toHaveLength(1);

    await user.click(within(alert).getByRole("button", { name: /later.*UTC−06:00/i }));
    await screen.findByTestId("recommendation");
    expect(posts[1]).toEqual({ ...posts[0], departure_time_fold: "later" });
  });

  it("reports an unreachable service on load and can check again", async () => {
    const user = userEvent.setup();
    let healthy = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        if (!healthy) throw new TypeError("down");
        return jsonResponse({ status: "ok", routing_configured: false });
      }),
    );
    render(<Workspace />);
    expect(await screen.findByText("Service unreachable")).toBeInTheDocument();
    healthy = true;
    await user.click(screen.getByRole("button", { name: "Check again" }));
    expect(await screen.findByText("Routing is not configured")).toBeInTheDocument();
  });
});
