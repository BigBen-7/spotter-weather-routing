import {
  arrivalStretchCollection,
  boundsOf,
  checkpointCollection,
  corridorCollection,
  heatmapCells,
  riskAtHour,
  routeBounds,
  routeCollection,
} from "@/components/map/mapData";
import { fixture } from "./helpers";

const data = fixture("three");

describe("route geometry", () => {
  it("draws every returned route with its own geometry, unchanged", () => {
    const collection = routeCollection(data.routes);
    expect(collection.features.map((f) => f.properties.route_id)).toEqual([
      "route-1",
      "route-2",
      "route-3",
    ]);
    collection.features.forEach((feature, index) => {
      expect(feature.geometry).toBe(data.routes[index]!.geometry);
    });
  });

  it("keeps [longitude, latitude] order", () => {
    const [longitude, latitude] = routeCollection(data.routes).features[0]!.geometry
      .coordinates[0]!;
    expect(longitude).toBeCloseTo(data.origin.longitude, 3);
    expect(latitude).toBeCloseTo(data.origin.latitude, 3);
  });

  it("bounds all routes together", () => {
    const [[west, south], [east, north]] = routeBounds(data.routes)!;
    const all = data.routes.flatMap((r) => r.geometry.coordinates);
    expect(west).toBe(Math.min(...all.map((c) => c[0]!)));
    expect(east).toBe(Math.max(...all.map((c) => c[0]!)));
    expect(south).toBe(Math.min(...all.map((c) => c[1]!)));
    expect(north).toBe(Math.max(...all.map((c) => c[1]!)));
    // The fixture's alternatives bulge west and east of the primary.
    expect(west).toBeLessThan(-100.5);
    expect(east).toBeGreaterThan(-99.5);
  });

  it("has no bounds without coordinates", () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([[Number.NaN, 1]])).toBeNull();
    expect(routeBounds([])).toBeNull();
  });
});

describe("checkpoints", () => {
  const route = data.routes[0]!;
  const collection = checkpointCollection(route);

  it("places one marker per checkpoint with the backend's classification", () => {
    expect(collection.features).toHaveLength(route.checkpoints.length);
    collection.features.forEach((feature, i) => {
      const checkpoint = route.checkpoints[i]!;
      expect(feature.geometry.coordinates).toEqual([checkpoint.longitude, checkpoint.latitude]);
      expect(feature.properties.risk).toBe(checkpoint.risk.level);
    });
  });

  it("gives each marker a letter, and draws serious ones on top", () => {
    const noTravel = collection.features.find((f) => f.properties.risk === "no_travel")!;
    const low = collection.features.find((f) => f.properties.risk === "low")!;
    expect(noTravel.properties.code).toBe("X");
    expect(low.properties.code).toBe("L");
    expect(noTravel.properties.rank).toBeGreaterThan(low.properties.rank);
  });

  it("is empty without a route", () => {
    expect(checkpointCollection(undefined).features).toEqual([]);
    expect(arrivalStretchCollection(data, undefined).features).toEqual([]);
  });

  it("colours road stretches by the arrival classification, not the forecast hour", () => {
    const stretches = arrivalStretchCollection(data, route);
    expect(stretches.features).toHaveLength(route.checkpoints.length);
    for (const feature of stretches.features) {
      expect(feature.properties.risk).toBe(
        route.checkpoints[feature.properties.checkpoint_index]!.risk.level,
      );
    }
  });
});

describe("heatmap", () => {
  const cells = heatmapCells(data);
  const corridor = corridorCollection(data);
  const samples = new Map(data.heatmap.samples.map((s) => [s.id, s]));

  it("has 49 hours and a numeric id on every corridor feature", () => {
    expect(data.heatmap.hours.map((h) => h.hour)).toEqual(Array.from({ length: 49 }, (_, i) => i));
    expect(corridor.features.map((f) => f.id)).toEqual(corridor.features.map((_, i) => i));
    expect(cells.map((c) => c.featureId)).toEqual(corridor.features.map((f) => f.id));
  });

  it.each([0, 24, 48])("reads hour %i from the sample named by sample_id", (hour) => {
    corridor.features.forEach((feature, i) => {
      const sample = samples.get(feature.properties.sample_id)!;
      expect(riskAtHour(cells[i]!, hour)).toBe(sample.risk[hour]);
      expect(cells[i]!.routeId).toBe(feature.properties.route_id);
    });
  });

  it("changes with the hour, including to Unknown", () => {
    const at = (hour: number) => new Set(cells.map((cell) => riskAtHour(cell, hour)));
    expect(at(0)).toContain("high");
    expect(at(24)).toContain("severe");
    expect(at(48)).toContain("unknown");
  });

  it("does not follow sample order: the join is by id", () => {
    const shuffled = fixture("three");
    shuffled.heatmap.samples.reverse();
    expect(heatmapCells(shuffled)).toEqual(cells);
  });

  it("is Unknown, never Low, for a missing sample, hour or unfamiliar value", () => {
    const broken = fixture("three");
    broken.heatmap.corridor.features[0]!.properties.sample_id = "nowhere";
    expect(riskAtHour(heatmapCells(broken)[0]!, 0)).toBe("unknown");
    expect(riskAtHour({ risk: ["low"] }, 5)).toBe("unknown");
    expect(riskAtHour({ risk: ["mild" as "low"] }, 0)).toBe("unknown");
  });
});
