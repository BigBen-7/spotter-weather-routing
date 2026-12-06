/** The React lifecycle around the map, with MapLibre replaced by a recording fake. */
import { act, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import RouteMap, {
  BASEMAP_STYLE,
  CONTIGUOUS_US,
  type RouteMapProps,
} from "@/components/map/RouteMap";
import { fixture } from "./helpers";

const fake = vi.hoisted(() => {
  class FakeMap {
    static instances: FakeMap[] = [];
    static failWith: Error | null = null;
    handlers = new Map<string, ((event?: unknown) => void)[]>();
    removed = false;
    styles: unknown[] = [];
    rendered: unknown[] = [];
    fitBounds = vi.fn();
    resize = vi.fn();
    easeTo = vi.fn();
    setFilter = vi.fn();
    setFeatureState = vi.fn();
    touchZoomRotate = { disableRotation() {} };
    constructor(public options: { style: unknown; attributionControl: unknown }) {
      if (FakeMap.failWith) throw FakeMap.failWith;
      FakeMap.instances.push(this);
    }
    on(type: string, handler: (event?: unknown) => void) {
      this.handlers.set(type, [...(this.handlers.get(type) ?? []), handler]);
    }
    once(type: string, handler: (event?: unknown) => void) {
      this.on(type, handler);
    }
    emit(type: string, event?: unknown) {
      this.handlers.get(type)?.forEach((handler) => handler(event));
    }
    addControl() {}
    addSource() {}
    getSource() {
      return { setData() {} };
    }
    addLayer() {}
    getLayer() {
      return {};
    }
    getStyle() {
      return { layers: [] };
    }
    setStyle(style: unknown) {
      this.styles.push(style);
    }
    removeFeatureState() {}
    project() {
      return { x: 500, y: 300 };
    }
    getContainer() {
      return { clientWidth: 1000, clientHeight: 600 };
    }
    getCanvas() {
      return { style: {} };
    }
    queryRenderedFeatures() {
      return this.rendered;
    }
    remove() {
      this.removed = true;
    }
  }
  const markers: { element: HTMLElement; lngLat?: [number, number]; removed: boolean }[] = [];
  class FakeMarker {
    record;
    constructor({ element }: { element: HTMLElement }) {
      this.record = { element, lngLat: undefined as [number, number] | undefined, removed: false };
      markers.push(this.record);
    }
    setLngLat(value: [number, number]) {
      this.record.lngLat = value;
      return this;
    }
    addTo() {
      return this;
    }
    remove() {
      this.record.removed = true;
    }
  }
  // Set once at import time, so recorded in a plain list that mock resets leave alone.
  const workerUrls: string[] = [];
  return { FakeMap, FakeMarker, markers, workerUrls };
});

vi.mock("maplibre-gl", () => ({
  Map: fake.FakeMap,
  Marker: fake.FakeMarker,
  NavigationControl: class {},
  ScaleControl: class {},
  GPUInitializationError: class extends Error {},
  setWorkerUrl: (url: string) => fake.workerUrls.push(url),
}));
vi.mock("maplibre-gl/dist/maplibre-gl.css", () => ({}));

const data = fixture("three");
const props: RouteMapProps = {
  analysis: data,
  selectedRouteId: "route-3",
  selectedCheckpoint: null,
  hour: 0,
  onSelectRoute: vi.fn(),
  onSelectCheckpoint: vi.fn(),
};
const live = () => fake.FakeMap.instances.filter((m) => !m.removed);

beforeEach(() => {
  fake.FakeMap.instances.length = 0;
  fake.FakeMap.failWith = null;
  fake.markers.length = 0;
});

describe("RouteMap", () => {
  it("keeps one live map with visible attribution, and removes it on unmount", () => {
    const view = render(
      <StrictMode>
        <RouteMap {...props} />
      </StrictMode>,
    );
    expect(live()).toHaveLength(1);
    expect(live()[0]!.options.style).toBe(BASEMAP_STYLE);
    expect(live()[0]!.options).toMatchObject({ bounds: CONTIGUOUS_US });
    expect(live()[0]!.options.attributionControl).toEqual({ compact: false });

    view.rerender(
      <StrictMode>
        <RouteMap {...props} hour={5} />
      </StrictMode>,
    );
    expect(live()).toHaveLength(1);

    view.unmount();
    expect(live()).toHaveLength(0);
  });

  it("configures the MapLibre worker for the bundler", () => {
    expect(fake.workerUrls.join()).toContain("maplibre-gl-worker.mjs");
  });

  it("fits the routes and marks both endpoints once the style has loaded", () => {
    render(<RouteMap {...props} />);
    const map = live()[0]!;
    expect(map.fitBounds).not.toHaveBeenCalled();

    act(() => map.emit("load"));

    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    // The container is measured before the camera is fitted to it.
    expect(map.resize.mock.invocationCallOrder[0]).toBeLessThan(
      map.fitBounds.mock.invocationCallOrder[0]!,
    );
    expect(fake.markers.map((m) => [m.element.textContent, m.lngLat])).toEqual([
      ["A", [data.origin.longitude, data.origin.latitude]],
      ["B", [data.destination.longitude, data.destination.latitude]],
    ]);
    expect(fake.markers[0]!.element.getAttribute("aria-label")).toContain("Origin Town");
    expect(screen.getByTestId("route-map")).toHaveAttribute("data-ready", "true");
  });

  it("does not refit when only the hour or selection changes", () => {
    const view = render(<RouteMap {...props} />);
    const map = live()[0]!;
    act(() => map.emit("load"));
    view.rerender(
      <RouteMap {...props} hour={24} selectedRouteId="route-2" selectedCheckpoint={1} />,
    );
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
    expect(map.setFeatureState).toHaveBeenCalled();
  });

  it("reports map clicks with the current selection", () => {
    const onSelectRoute = vi.fn();
    const onSelectCheckpoint = vi.fn();
    const view = render(<RouteMap {...props} {...{ onSelectRoute, onSelectCheckpoint }} />);
    const map = live()[0]!;
    act(() => map.emit("load"));
    view.rerender(
      <RouteMap {...props} selectedRouteId="route-1" {...{ onSelectRoute, onSelectCheckpoint }} />,
    );

    const line = { type: "LineString", coordinates: [] };
    map.rendered = [
      { layer: { id: "spotter-route-hit" }, geometry: line, properties: { route_id: "route-3" } },
    ];
    act(() => map.emit("click", { point: { x: 1, y: 1 } }));
    expect(onSelectRoute).toHaveBeenCalledWith("route-3");

    // The fake projects every position to (500, 300).
    const point = { type: "Point", coordinates: [-100, 40] };
    map.rendered = [
      { layer: { id: "spotter-checkpoint-hit" }, geometry: point, properties: { index: 5 } },
    ];
    act(() => map.emit("click", { point: { x: 1, y: 1 } }));
    expect(onSelectCheckpoint).toHaveBeenCalledWith(5);
  });

  it("falls back to a blank background when the basemap fails", () => {
    render(<RouteMap {...props} />);
    const map = live()[0]!;
    act(() => map.emit("error", { error: new Error("style") }));
    expect(map.styles).toHaveLength(1);
    expect(screen.getByRole("status")).toHaveTextContent("basemap could not be loaded");
  });

  it("ignores tile errors once the style is in", () => {
    render(<RouteMap {...props} />);
    const map = live()[0]!;
    act(() => {
      map.emit("style.load");
      map.emit("error", { error: new Error("tile") });
    });
    expect(map.styles).toHaveLength(0);
  });

  it("says so when the browser cannot draw a map", () => {
    fake.FakeMap.failWith = new Error("WebGL2 unavailable");
    render(<RouteMap {...props} />);
    expect(screen.getByRole("alert")).toHaveTextContent("cannot draw the map");
  });
});
