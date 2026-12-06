import {
  createMapController,
  resolveClick,
  type ControlledMap,
} from "@/components/map/mapController";
import { BAND_COLOR, BAND_LAYER_IDS, LAYERS, SOURCES } from "@/components/map/mapLayers";
import { riskStyle } from "@/lib/risk";
import { fixture } from "./helpers";

function fakeMap({ glyphs = true, inView = { x: 500, y: 300 } } = {}) {
  const sources = new Map<string, { setData: ReturnType<typeof vi.fn> }>();
  const layers: { id: string; before?: string }[] = [];
  const filters = new Map<string, unknown>();
  const states = new Map<number, string>();
  const spies = {
    setFeatureState: vi.fn((target: { id: number }, state: { risk: string }) => {
      states.set(target.id, state.risk);
    }),
    removeFeatureState: vi.fn(() => states.clear()),
    fitBounds: vi.fn(),
    easeTo: vi.fn(),
  };
  const map = {
    addSource: (id: string) => sources.set(id, { setData: vi.fn() }),
    getSource: (id: string) => sources.get(id),
    addLayer: (layer: { id: string }, before?: string) => layers.push({ id: layer.id, before }),
    getStyle: () => ({
      glyphs: glyphs ? "https://example.test/{fontstack}/{range}.pbf" : undefined,
      layers: [
        { id: "water", type: "fill" },
        { id: "place-names", type: "symbol" },
      ],
    }),
    setFilter: (id: string, filter: unknown) => filters.set(id, filter),
    project: () => inView,
    getContainer: () => ({ clientWidth: 1000, clientHeight: 600 }),
    ...spies,
  } as unknown as ControlledMap;
  const dataOf = (id: string) => sources.get(id)!.setData.mock.calls.at(-1)![0];
  return { map, sources, layers, filters, states, dataOf, ...spies };
}

function ready(options?: Parameters<typeof fakeMap>[0]) {
  const fake = fakeMap(options);
  const controller = createMapController(fake.map);
  controller.install();
  return { fake, controller, data: fixture("three") };
}

/** The risk each corridor feature should show for an hour, read straight from the fixture. */
function expected(data: ReturnType<typeof fixture>, hour: number) {
  return data.heatmap.corridor.features.map(
    (f) => data.heatmap.samples.find((s) => s.id === f.properties.sample_id)!.risk[hour],
  );
}

const shown = (states: Map<number, string>) =>
  [...states.keys()].sort((a, b) => a - b).map((id) => states.get(id));

describe("install", () => {
  it("adds the sources and puts the forecast band under the basemap labels", () => {
    const { fake } = ready();
    expect([...fake.sources.keys()].sort()).toEqual(Object.values(SOURCES).sort());
    const band = fake.layers.find((l) => l.id === LAYERS.band)!;
    expect(band.before).toBe("place-names");
    expect(fake.layers.find((l) => l.id === LAYERS.checkpoints)!.before).toBeUndefined();
    expect(fake.layers.map((l) => l.id)).toContain(LAYERS.checkpointCodes);
  });

  it("draws the band, its Unknown stripes, edge and gap under the labels, below the route marks", () => {
    const { fake } = ready();
    const ids = fake.layers.map((l) => l.id);
    for (const id of BAND_LAYER_IDS) {
      expect(fake.layers.find((l) => l.id === id)!.before).toBe("place-names");
      expect(ids.indexOf(id)).toBeLessThan(ids.indexOf(LAYERS.selectedCasing));
    }
    expect(ids.indexOf(LAYERS.bandGap)).toBeGreaterThan(ids.indexOf(LAYERS.band));
  });

  it("skips marker letters when the style has no fonts", () => {
    const { fake } = ready({ glyphs: false });
    expect(fake.layers.map((l) => l.id)).not.toContain(LAYERS.checkpointCodes);
  });

  it("is not a point-density heatmap, and an unset value draws as Unknown", () => {
    const expression = BAND_COLOR as unknown as unknown[];
    expect(expression[0]).toBe("match");
    expect(expression[1]).toEqual(["feature-state", "risk"]);
    expect(expression.at(-1)).toBe(riskStyle("unknown").fill);
  });
});

describe("analysis, selection and hour", () => {
  it("sends geometry and paints hour 0", () => {
    const { fake, controller, data } = ready();
    controller.setAnalysis(data);
    controller.setSelectedRoute("route-3");

    expect(fake.dataOf(SOURCES.routes).features).toHaveLength(3);
    expect(fake.dataOf(SOURCES.corridor).features).toHaveLength(
      data.heatmap.corridor.features.length,
    );
    expect(shown(fake.states)).toEqual(expected(data, 0));
  });

  it.each([24, 48, 0])("repaints hour %i without resending any geometry", (hour) => {
    const { fake, controller, data } = ready();
    controller.setAnalysis(data);
    controller.setSelectedRoute("route-1");
    controller.setHour(12);
    const sent = [...fake.sources.values()].map((s) => s.setData.mock.calls.length);

    controller.setHour(hour);

    expect(shown(fake.states)).toEqual(expected(data, hour));
    expect([...fake.sources.values()].map((s) => s.setData.mock.calls.length)).toEqual(sent);
  });

  it("only touches features whose classification changed", () => {
    const { fake, controller, data } = ready();
    controller.setAnalysis(data);
    fake.setFeatureState.mockClear();
    controller.setHour(24);
    const changed = expected(data, 24).filter((risk, i) => risk !== expected(data, 0)[i]);
    expect(fake.setFeatureState).toHaveBeenCalledTimes(changed.length);
  });

  it("switches route by filter, with that route's checkpoints", () => {
    const { fake, controller, data } = ready();
    controller.setAnalysis(data);
    controller.setSelectedRoute("route-2");

    for (const id of BAND_LAYER_IDS) {
      expect(fake.filters.get(id)).toEqual(["==", ["get", "route_id"], "route-2"]);
    }
    expect(fake.filters.get(LAYERS.selectedCasing)).toEqual(["==", ["get", "route_id"], "route-2"]);
    expect(fake.filters.get(LAYERS.alt)).toEqual(["!=", ["get", "route_id"], "route-2"]);
    expect(fake.dataOf(SOURCES.checkpoints).features).toHaveLength(
      data.routes[1]!.checkpoints.length,
    );
    expect(fake.dataOf(SOURCES.stretches).features[0].geometry).toEqual(
      data.heatmap.corridor.features.find((f) => f.properties.route_id === "route-2")!.geometry,
    );
  });

  it("clears the previous analysis completely", () => {
    const { fake, controller, data } = ready();
    controller.setAnalysis(data);
    controller.setAnalysis(null);
    expect(fake.states.size).toBe(0);
    expect(fake.dataOf(SOURCES.routes).features).toEqual([]);
    expect(fake.dataOf(SOURCES.checkpoints).features).toEqual([]);
  });

  it("fits all returned routes", () => {
    const { fake, controller, data } = ready();
    controller.fitRoutes(40);
    expect(fake.fitBounds).not.toHaveBeenCalled();
    controller.setAnalysis(data);
    controller.fitRoutes(40);
    const [[[west], [east]], options] = fake.fitBounds.mock.calls[0]!;
    expect(west).toBeLessThan(-100.5);
    expect(east).toBeGreaterThan(-99.5);
    expect(options.padding).toBe(40);
  });

  it("highlights the selected checkpoint", () => {
    const { fake, controller } = ready();
    controller.setSelectedCheckpoint(3);
    expect(fake.filters.get(LAYERS.checkpointSelected)).toEqual(["==", ["get", "index"], 3]);
    controller.setSelectedCheckpoint(null);
    expect(fake.filters.get(LAYERS.checkpointSelected)).toEqual(["==", ["get", "index"], -1]);
  });

  it.each([
    ["leaves the camera alone for a visible checkpoint", { x: 500, y: 300 }, 0, false],
    ["moves to a checkpoint outside the view", { x: 1200, y: 300 }, 0, true],
    ["moves a checkpoint out from under the details card", { x: 100, y: 300 }, 356, true],
  ])("%s", (_name, inView, covered, moves) => {
    const { fake, controller, data } = ready({ inView });
    controller.setAnalysis(data);
    controller.setSelectedRoute("route-1");
    controller.revealCheckpoint(2, covered);
    expect(fake.easeTo).toHaveBeenCalledTimes(moves ? 1 : 0);
    if (moves) {
      const checkpoint = data.routes[0]!.checkpoints[2]!;
      expect(fake.easeTo.mock.calls[0]![0].center).toEqual([
        checkpoint.longitude,
        checkpoint.latitude,
      ]);
    }
  });
});

describe("resolveClick", () => {
  const checkpoint = { layerId: LAYERS.checkpointHit, properties: { index: 4 } };
  const routeLine = (id: string) => ({ layerId: LAYERS.routeHit, properties: { route_id: id } });
  const band = { layerId: LAYERS.band, properties: { checkpoint_index: 2 } };

  it("prefers a checkpoint over anything under it", () => {
    expect(resolveClick([routeLine("route-2"), checkpoint, band], "route-1")).toEqual({
      type: "checkpoint",
      index: 4,
    });
  });

  it("takes the checkpoint nearest the pointer when dots overlap", () => {
    const at = (index: number, distance: number) => ({
      layerId: LAYERS.checkpointHit,
      properties: { index },
      distance,
    });
    expect(resolveClick([at(3, 11), at(2, 1)], "route-1")).toEqual({
      type: "checkpoint",
      index: 2,
    });
  });

  it("selects another route from its line", () => {
    expect(resolveClick([routeLine("route-2")], "route-1")).toEqual({
      type: "route",
      routeId: "route-2",
    });
  });

  it("keeps the selected route where routes overlap", () => {
    expect(resolveClick([routeLine("route-2"), routeLine("route-1"), band], "route-1")).toEqual({
      type: "checkpoint",
      index: 2,
    });
  });

  it("does nothing on empty map", () => {
    expect(resolveClick([], "route-1")).toBeNull();
    expect(resolveClick([routeLine("route-1")], "route-1")).toBeNull();
  });
});
