import { analyseRoute, ApiError, checkHealth } from "@/lib/api/client";
import { presentError } from "@/lib/api/errors";
import type { AnalysisRequest } from "@/lib/api/types";
import { errorResponse, fixture, jsonResponse } from "./helpers";

const REQUEST: AnalysisRequest = {
  origin: "Denver, CO",
  destination: "Omaha, NE",
  departure_time: "2027-01-15T08:00",
  cargo_weight_lb: 0,
  checkpoint_interval_miles: 10,
};

function stubFetch(implementation: typeof fetch) {
  const mock = vi.fn(implementation);
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** A fetch that never answers, but honours abort like the real one. */
const hanging: typeof fetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    );
  });

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (cause: unknown) => cause,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

afterEach(() => {
  vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "http://api.test");
  vi.unstubAllEnvs();
});

describe("analyseRoute", () => {
  it("posts the request to the documented endpoint and returns the body", async () => {
    const body = fixture();
    const mock = stubFetch(async () => jsonResponse(body));

    await expect(analyseRoute(REQUEST)).resolves.toEqual(body);

    const [url, init] = mock.mock.calls[0]!;
    expect(url).toBe("http://api.test/api/v1/route-analyses");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(init?.body as string)).toEqual(REQUEST);
    expect(init?.credentials).toBeUndefined();
  });

  it("tolerates a trailing slash in the configured base URL", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "http://api.test/");
    const mock = stubFetch(async () => jsonResponse(fixture()));
    await analyseRoute(REQUEST);
    expect(mock.mock.calls[0]![0]).toBe("http://api.test/api/v1/route-analyses");
  });

  it("reports a missing base URL without sending anything", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_BASE_URL", "");
    const mock = stubFetch(async () => jsonResponse(fixture()));
    expect((await failure(analyseRoute(REQUEST))).kind).toBe("config");
    expect(mock).not.toHaveBeenCalled();
  });

  it("carries the API's status, code, message and details", async () => {
    stubFetch(async () =>
      errorResponse(422, "location_not_found", "No match for that place.", { field: "origin" }),
    );
    const error = await failure(analyseRoute(REQUEST));
    expect(error).toMatchObject({
      kind: "api",
      status: 422,
      code: "location_not_found",
      message: "No match for that place.",
      details: { field: "origin" },
    });
  });

  it("does not retry on its own", async () => {
    const mock = stubFetch(async () =>
      errorResponse(429, "rate_limited", "Wait.", { retry_after_seconds: 42 }),
    );
    await failure(analyseRoute(REQUEST));
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("reports a network failure", async () => {
    stubFetch(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect((await failure(analyseRoute(REQUEST))).kind).toBe("network");
  });

  it("waits at least 180 seconds before timing out", async () => {
    vi.useFakeTimers();
    stubFetch(hanging);
    let settled = false;
    const pending = failure(analyseRoute(REQUEST)).finally(() => (settled = true));

    await vi.advanceTimersByTimeAsync(180_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(15_000);
    expect((await pending).kind).toBe("timeout");
  });

  it("tells a cancelled request apart from a timeout", async () => {
    stubFetch(hanging);
    const controller = new AbortController();
    const pending = failure(analyseRoute(REQUEST, { signal: controller.signal }));
    controller.abort();
    expect((await pending).kind).toBe("cancelled");
  });

  it.each([
    ["HTML from a proxy", new Response("<h1>Bad gateway</h1>", { status: 502 })],
    ["a success that is not JSON", new Response("ok", { status: 200 })],
    ["a success missing fields", jsonResponse({ routes: [] })],
  ])("rejects %s as unreadable", async (_name, response) => {
    stubFetch(async () => response);
    expect((await failure(analyseRoute(REQUEST))).kind).toBe("bad_response");
  });

  it("rejects a response whose checkpoints are malformed", async () => {
    const body = fixture();
    delete (body.routes[0]!.checkpoints[0] as Partial<{ risk: unknown }>).risk;
    stubFetch(async () => jsonResponse(body));
    expect((await failure(analyseRoute(REQUEST))).kind).toBe("bad_response");
  });

  it.each(["three", "fewer", "none"] as const)("accepts the %s fixture", async (name) => {
    stubFetch(async () => jsonResponse(fixture(name)));
    await expect(analyseRoute(REQUEST)).resolves.toBeTruthy();
  });
});

describe("checkHealth", () => {
  it("returns the health body", async () => {
    const mock = stubFetch(async () => jsonResponse({ status: "ok", routing_configured: true }));
    await expect(checkHealth()).resolves.toEqual({ status: "ok", routing_configured: true });
    expect(mock.mock.calls[0]![0]).toBe("http://api.test/api/v1/health");
  });

  it("rejects an unexpected body", async () => {
    stubFetch(async () => jsonResponse({ hello: "world" }));
    expect((await failure(checkHealth())).kind).toBe("bad_response");
  });
});

describe("presentError", () => {
  const api = (status: number, code: string, details = {}) =>
    presentError(new ApiError("api", "Message from the API.", { status, code, details }));

  it.each([
    [422, "location_not_found", "Location not found"],
    [422, "location_out_of_scope", "Outside the service area"],
    [422, "departure_time_in_past", "Departure is in the past"],
    [422, "departure_time_nonexistent", "That time does not exist"],
    [422, "no_truck_route", "No truck route found"],
    [500, "internal_error", "Something went wrong in Spotter"],
    [502, "provider_error", "A data provider failed"],
    [503, "provider_not_configured", "The service is not fully configured"],
    [504, "provider_timeout", "A data provider timed out"],
  ])("titles HTTP %i %s and keeps the API's message", (status, code, title) => {
    const shown = api(status, code);
    expect(shown.title).toBe(title);
    expect(shown.message).toBe("Message from the API.");
  });

  it("offers a retry only where sending the same request can help", () => {
    expect(api(502, "provider_error").retryable).toBe(true);
    expect(api(422, "location_not_found").retryable).toBe(false);
    expect(api(503, "provider_not_configured").retryable).toBe(false);
    expect(api(599, "something_new").retryable).toBe(true);
  });

  it("puts field errors on their fields", () => {
    const shown = api(400, "validation_error", {
      fields: { cargo_weight_lb: ["Cargo weight cannot be negative."] },
    });
    expect(shown.fieldErrors).toEqual({ cargo_weight_lb: "Cargo weight cannot be negative." });
    expect(api(422, "location_not_found", { field: "destination" }).fieldErrors).toEqual({
      destination: "Message from the API.",
    });
  });

  it("keeps non-field validation errors in the message", () => {
    const shown = api(400, "validation_error", {
      fields: { non_field_errors: ["Not an object."] },
    });
    expect(shown.message).toContain("Not an object.");
  });

  it("reads the retry delay from the body", () => {
    expect(api(429, "rate_limited", { retry_after_seconds: 42 }).retryAfterSeconds).toBe(42);
    expect(api(429, "rate_limited", { retry_after_seconds: null }).retryAfterSeconds).toBeNull();
  });

  describe("a data provider's rate limit", () => {
    const provider = { provider: "Open-Meteo" };

    it("takes the cooldown the server gave and says who is limiting", () => {
      const shown = api(503, "provider_rate_limited", {
        ...provider,
        retry_after_seconds: 900,
      });
      expect(shown.title).toBe("A data provider's limit is reached");
      expect(shown.retryAfterSeconds).toBe(900);
      expect(shown.hint).toBe(
        "The weather provider (Open-Meteo) is temporarily limiting requests. Spotter will not retry by itself.",
      );
      expect(shown.retryable).toBe(true);
    });

    it("names another provider as given", () => {
      const shown = api(503, "provider_rate_limited", {
        provider: "TomTom",
        retry_after_seconds: 30,
      });
      expect(shown.hint).toMatch(/^TomTom is temporarily limiting requests/);
    });

    it("invents no cooldown when the server gave none", () => {
      for (const details of [provider, { ...provider, retry_after_seconds: null }]) {
        const shown = api(503, "provider_rate_limited", details);
        expect(shown.retryAfterSeconds).toBeNull();
        expect(shown.hint).toBe("Try again later.");
        expect(shown.retryable).toBe(true);
      }
    });

    it.each([0, -5, "900", Number.POSITIVE_INFINITY, null, {}])(
      "ignores an unusable duration (%s)",
      (value) => {
        const shown = api(503, "provider_rate_limited", {
          ...provider,
          retry_after_seconds: value as number,
        });
        expect(shown.retryAfterSeconds).toBeNull();
        expect(shown.hint).toBe("Try again later.");
      },
    );

    it("is not confused with Spotter's own limit or other failures", () => {
      const own = api(429, "rate_limited", { retry_after_seconds: 42 });
      expect(own.title).toBe("Too many requests");
      expect(own.hint).toBe("Wait before comparing again. Spotter will not retry by itself.");

      // Only the provider's limit, at HTTP 503, carries a provider cooldown.
      for (const [status, code] of [
        [503, "provider_not_configured"],
        [502, "provider_error"],
        [504, "provider_timeout"],
        [502, "provider_rate_limited"],
        [500, "internal_error"],
      ] as const) {
        expect(api(status, code, { ...provider, retry_after_seconds: 900 }).retryAfterSeconds).toBe(
          null,
        );
      }
    });
  });

  it.each([
    ["network", "Can't reach Spotter's service"],
    ["timeout", "The comparison timed out"],
    ["bad_response", "Unexpected answer from the service"],
    ["config", "Spotter is not configured"],
  ] as const)("explains a %s failure", (kind, title) => {
    expect(presentError(new ApiError(kind, "x")).title).toBe(title);
  });
});
