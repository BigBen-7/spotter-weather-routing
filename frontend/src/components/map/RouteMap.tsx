"use client";

/**
 * React lifecycle around one MapLibre instance. Browser only: load it with `ssr: false`.
 */
import { GPUInitializationError, Map, Marker, NavigationControl, ScaleControl } from "maplibre-gl";
import { setWorkerUrl, type StyleSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { AnalysisResponse } from "@/lib/api/types";
import {
  CLICK_LAYERS,
  createMapController,
  resolveClick,
  type MapController,
} from "./mapController";

setWorkerUrl(new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).toString());

export const BASEMAP_STYLE = "https://tiles.openfreemap.org/styles/positron";

const BLANK_STYLE: StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "background", type: "background", paint: { "background-color": "#e9e7df" } }],
};

/** West, south, east and north limits of the contiguous United States. */
export const CONTIGUOUS_US: [[number, number], [number, number]] = [
  [-124.8, 24.5],
  [-66.9, 49.4],
];

/** The start guide's height and offset on wide screens (see `.start-guide`). */
const START_GUIDE_CLEARANCE = 340;

/** Keeps the whole country above the start guide, where the guide overlays the map. */
function initialPadding(container: HTMLElement) {
  if (!window.matchMedia("(min-width: 1024px)").matches) return 12;
  const bottom = Math.min(START_GUIDE_CLEARANCE, Math.round(container.clientHeight * 0.55));
  return { top: 16, right: 24, left: 24, bottom };
}

/** The details card's width plus its margin (see `.inspector`). */
const DETAILS_CARD_WIDTH = 356;

export interface RouteMapProps {
  analysis: AnalysisResponse | null;
  selectedRouteId: string | null;
  selectedCheckpoint: number | null;
  hour: number;
  onSelectRoute: (routeId: string) => void;
  onSelectCheckpoint: (index: number) => void;
}

function endpointElement(letter: "A" | "B", label: string): HTMLDivElement {
  const element = document.createElement("div");
  element.className = "endpoint-marker";
  element.textContent = letter;
  element.title = label;
  element.setAttribute("aria-label", label);
  element.setAttribute("role", "img");
  return element;
}

export default function RouteMap(props: RouteMapProps) {
  const { analysis, selectedRouteId, selectedCheckpoint, hour } = props;
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<Map | null>(null);
  const [controller, setController] = useState<MapController | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const [basemapFailed, setBasemapFailed] = useState(false);

  const handleClick = useEffectEvent((features: Parameters<typeof resolveClick>[0]) => {
    const click = resolveClick(features, selectedRouteId);
    if (click?.type === "route") props.onSelectRoute(click.routeId);
    if (click?.type === "checkpoint") props.onSelectCheckpoint(click.index);
  });

  useEffect(() => {
    if (!container.current) return;
    let instance: Map;
    try {
      instance = new Map({
        container: container.current,
        style: BASEMAP_STYLE,
        bounds: CONTIGUOUS_US,
        fitBoundsOptions: { padding: initialPadding(container.current) },
        attributionControl: { compact: false },
        dragRotate: false,
        pitchWithRotate: false,
        touchPitch: false,
      });
    } catch (error) {
      if (error instanceof GPUInitializationError || error instanceof Error) {
        // eslint-disable-next-line react-hooks/set-state-in-effect -- reports an external system
        setUnsupported(true);
      }
      return;
    }
    map.current = instance;
    instance.touchZoomRotate.disableRotation();
    instance.addControl(new NavigationControl({ showCompass: false }), "top-right");
    instance.addControl(new ScaleControl({ unit: "imperial" }), "bottom-left");

    // Without a basemap the routes are still worth showing.
    let styleLoaded = false;
    let fellBack = false;
    instance.on("style.load", () => {
      styleLoaded = true;
    });
    instance.on("error", () => {
      if (styleLoaded || fellBack) return;
      fellBack = true;
      setBasemapFailed(true);
      instance.setStyle(BLANK_STYLE);
    });

    instance.once("load", () => {
      const next = createMapController(instance);
      next.install();
      const clickable = () => CLICK_LAYERS.filter((id) => instance.getLayer(id));
      instance.on("click", (event) => {
        handleClick(
          instance.queryRenderedFeatures(event.point, { layers: clickable() }).map((f) => {
            const hit = { layerId: f.layer.id, properties: f.properties };
            if (f.geometry.type !== "Point") return hit;
            const at = instance.project(f.geometry.coordinates as [number, number]);
            return { ...hit, distance: Math.hypot(at.x - event.point.x, at.y - event.point.y) };
          }),
        );
      });
      instance.on("mousemove", (event) => {
        const over = instance.queryRenderedFeatures(event.point, { layers: clickable() });
        instance.getCanvas().style.cursor = over.length ? "pointer" : "";
      });
      setController(next);
      // Opt-in handle for browser tests.
      if (process.env.NEXT_PUBLIC_EXPOSE_MAP === "true") {
        Object.assign(window, { spotterMap: instance });
      }
    });

    return () => {
      setController(null);
      map.current = null;
      instance.remove();
    };
  }, []);

  useEffect(() => {
    if (!controller || !map.current) return;
    controller.setAnalysis(analysis);
    if (!analysis) return;
    // The timeline arrives with the results and shrinks the map, and MapLibre notices
    // that only later: measure now, or the fit uses the old height and crops the routes.
    map.current.resize();
    const width = map.current.getContainer().clientWidth;
    controller.fitRoutes(width < 640 ? 32 : 72);

    const ends = [
      { place: analysis.origin, letter: "A" as const, name: "Origin" },
      { place: analysis.destination, letter: "B" as const, name: "Destination" },
    ].map(({ place, letter, name }) =>
      new Marker({ element: endpointElement(letter, `${name}: ${place.address}`) })
        .setLngLat([place.longitude, place.latitude])
        .addTo(map.current!),
    );
    return () => ends.forEach((marker) => marker.remove());
  }, [controller, analysis]);

  // After setAnalysis, so a new analysis and its selection apply in order.
  useEffect(() => {
    controller?.setSelectedRoute(selectedRouteId);
  }, [controller, selectedRouteId]);

  useEffect(() => {
    controller?.setHour(hour);
  }, [controller, hour]);

  useEffect(() => {
    if (!controller) return;
    controller.setSelectedCheckpoint(selectedCheckpoint);
    if (selectedCheckpoint === null) return;
    // On wide screens the details card covers the left of the map.
    const wide = window.matchMedia("(min-width: 1024px)").matches;
    controller.revealCheckpoint(selectedCheckpoint, wide ? DETAILS_CARD_WIDTH : 0);
  }, [controller, selectedCheckpoint, selectedRouteId]);

  if (unsupported) {
    return (
      <div role="alert" className="flex h-full items-center justify-center p-6 text-center">
        <p className="max-w-sm text-sm">
          This browser cannot draw the map (WebGL2 is unavailable). Route comparison and checkpoint
          details still work.
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full w-full">
      <div
        ref={container}
        className="h-full w-full"
        data-testid="route-map"
        data-ready={controller ? "true" : "false"}
      />
      {basemapFailed && (
        <p role="status" className="map-note absolute top-2 left-1/2 -translate-x-1/2">
          The basemap could not be loaded. Routes are shown on a blank background.
        </p>
      )}
    </div>
  );
}
