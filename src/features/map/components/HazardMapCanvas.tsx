import { AlertTriangle, RefreshCw } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import {
  HAZARD_STATUS_VISUALS,
  NELLORE_CAMERA_CENTER,
  NELLORE_DEFAULT_ZOOM,
  NELLORE_MAX_ZOOM,
  NELLORE_MIN_ZOOM,
  OPENFREEMAP_STYLES,
  PILOT_COVERAGE_CENTER,
  PILOT_COVERAGE_RADIUS_METERS,
} from "@/features/map/config/mapConfig";
import type {
  BrowserLocationReading,
  MapBoundingBox,
  MapThemeMode,
  PilotCoverageMetadata,
  PublishedHazardMapRecord,
} from "@/features/map/types";
import {
  buildAccuracyCircleFeatureCollection,
  buildGeographicCircleFeatureCollection,
  buildHazardsFeatureCollection,
  buildUserPointFeatureCollection,
  clampBoundsToSafeSpan,
  isWebGLAvailable,
} from "@/features/map/utils/geo";

const SOURCE_PILOT_COVERAGE = "roadsense-pilot-coverage";
const SOURCE_HAZARDS = "roadsense-hazards";
const SOURCE_USER_POINT = "roadsense-user-point";
const SOURCE_USER_ACCURACY = "roadsense-user-accuracy";

const LAYER_PILOT_COVERAGE_FILL = "roadsense-pilot-coverage-fill";
const LAYER_PILOT_COVERAGE_LINE = "roadsense-pilot-coverage-line";
const LAYER_USER_ACCURACY_FILL = "roadsense-user-accuracy-fill";
const LAYER_USER_ACCURACY_LINE = "roadsense-user-accuracy-line";
const LAYER_USER_HALO = "roadsense-user-halo";
const LAYER_USER_DOT = "roadsense-user-dot";
const LAYER_CLUSTERS = "roadsense-hazard-clusters";
const LAYER_CLUSTER_COUNT = "roadsense-hazard-cluster-count";
const LAYER_UNCLUSTERED_SELECTED = "roadsense-hazard-selected-ring";
const LAYER_UNCLUSTERED_POINT = "roadsense-hazard-points";

let workerConfigured = false;
function ensureMapLibreWorkerUrl() {
  if (!workerConfigured && typeof window !== "undefined") {
    maplibregl.setWorkerUrl(maplibreWorkerUrl);
    workerConfigured = true;
  }
}

export interface HazardMapController {
  flyToNellore: () => void;
  flyToCoordinates: (lng: number, lat: number, zoom?: number) => void;
  zoomIn: () => void;
  zoomOut: () => void;
  resetOrientation: () => void;
}

interface HazardMapCanvasProps {
  themeMode: MapThemeMode;
  hazards: readonly PublishedHazardMapRecord[];
  selectedHazardId: string | null;
  userLocation: BrowserLocationReading | null;
  isFetchingHazards: boolean;
  onBoundsChange: (bounds: MapBoundingBox) => void;
  onSelectHazard: (hazardId: string) => void;
  controllerRef: RefObject<HazardMapController | null>;
}

function buildStatusColorMatchExpression(
  themeMode: MapThemeMode,
): maplibregl.ExpressionSpecification {
  const isDark = themeMode === "dark";
  return [
    "match",
    ["get", "lifecycleStatus"],
    "reported",
    isDark
      ? HAZARD_STATUS_VISUALS.reported.markerColorDark
      : HAZARD_STATUS_VISUALS.reported.markerColorLight,
    "verified_active",
    isDark
      ? HAZARD_STATUS_VISUALS.verified_active.markerColorDark
      : HAZARD_STATUS_VISUALS.verified_active.markerColorLight,
    "reopened",
    isDark
      ? HAZARD_STATUS_VISUALS.reopened.markerColorDark
      : HAZARD_STATUS_VISUALS.reopened.markerColorLight,
    "repair_reported",
    isDark
      ? HAZARD_STATUS_VISUALS.repair_reported.markerColorDark
      : HAZARD_STATUS_VISUALS.repair_reported.markerColorLight,
    "awaiting_verification",
    isDark
      ? HAZARD_STATUS_VISUALS.awaiting_verification.markerColorDark
      : HAZARD_STATUS_VISUALS.awaiting_verification.markerColorLight,
    "repair_verified",
    isDark
      ? HAZARD_STATUS_VISUALS.repair_verified.markerColorDark
      : HAZARD_STATUS_VISUALS.repair_verified.markerColorLight,
    "stale",
    isDark
      ? HAZARD_STATUS_VISUALS.stale.markerColorDark
      : HAZARD_STATUS_VISUALS.stale.markerColorLight,
    isDark ? "#94A3B8" : "#475569",
  ];
}

export function HazardMapCanvas({
  themeMode,
  hazards,
  selectedHazardId,
  userLocation,
  pilotMetadata = null,
  isFetchingHazards,
  onBoundsChange,
  onSelectHazard,
  controllerRef,
}: HazardMapCanvasProps & { pilotMetadata?: PilotCoverageMetadata | null }) {
  const { t } = useTranslation("common");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const appliedThemeRef = useRef<MapThemeMode>(themeMode);
  const styleReadyRef = useRef(false);

  const latestHazardsRef = useRef(hazards);
  const latestSelectedIdRef = useRef(selectedHazardId);
  const latestLocationRef = useRef(userLocation);
  const latestPilotRef = useRef(pilotMetadata);
  const latestThemeRef = useRef(themeMode);
  const onBoundsChangeRef = useRef(onBoundsChange);
  const onSelectHazardRef = useRef(onSelectHazard);

  useEffect(() => {
    latestHazardsRef.current = hazards;
    latestSelectedIdRef.current = selectedHazardId;
    latestLocationRef.current = userLocation;
    latestPilotRef.current = pilotMetadata;
    latestThemeRef.current = themeMode;
    onBoundsChangeRef.current = onBoundsChange;
    onSelectHazardRef.current = onSelectHazard;
  }, [
    hazards,
    selectedHazardId,
    userLocation,
    pilotMetadata,
    themeMode,
    onBoundsChange,
    onSelectHazard,
  ]);

  const [webglSupported] = useState(() => isWebGLAvailable());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadedStyleKey, setLoadedStyleKey] = useState<string | null>(null);
  const [failedStyleKey, setFailedStyleKey] = useState<string | null>(null);

  const activeStyleKey = `${reloadNonce}:${themeMode}`;
  const styleLoaded = loadedStyleKey === activeStyleKey;
  const tileOrStyleError = failedStyleKey === activeStyleKey;

  const syncCustomSourcesAndLayers = useCallback((map: maplibregl.Map) => {
    const activeTheme = latestThemeRef.current;
    const isDark = activeTheme === "dark";
    const hazardsGeoJson = buildHazardsFeatureCollection(latestHazardsRef.current);
    const userPointGeoJson = buildUserPointFeatureCollection(latestLocationRef.current);
    const userAccuracyGeoJson = buildAccuracyCircleFeatureCollection(latestLocationRef.current);
    const coverageLng = latestPilotRef.current?.coverageCenterLng ?? PILOT_COVERAGE_CENTER[0];
    const coverageLat = latestPilotRef.current?.coverageCenterLat ?? PILOT_COVERAGE_CENTER[1];
    const coverageRadius =
      latestPilotRef.current?.coverageRadiusMeters ?? PILOT_COVERAGE_RADIUS_METERS;
    const pilotCoverageGeoJson = buildGeographicCircleFeatureCollection(
      coverageLng,
      coverageLat,
      coverageRadius,
    );

    if (!map.getSource(SOURCE_PILOT_COVERAGE)) {
      map.addSource(SOURCE_PILOT_COVERAGE, {
        type: "geojson",
        data: pilotCoverageGeoJson,
      });
    } else {
      void map
        .getSource<maplibregl.GeoJSONSource>(SOURCE_PILOT_COVERAGE)
        ?.setData(pilotCoverageGeoJson);
    }

    if (!map.getLayer(LAYER_PILOT_COVERAGE_FILL)) {
      map.addLayer({
        id: LAYER_PILOT_COVERAGE_FILL,
        type: "fill",
        source: SOURCE_PILOT_COVERAGE,
        paint: {
          "fill-color": isDark ? "#93B4DE" : "#142E4C",
          "fill-opacity": isDark ? 0.05 : 0.035,
        },
      });
    }
    if (!map.getLayer(LAYER_PILOT_COVERAGE_LINE)) {
      map.addLayer({
        id: LAYER_PILOT_COVERAGE_LINE,
        type: "line",
        source: SOURCE_PILOT_COVERAGE,
        paint: {
          "line-color": isDark ? "#93B4DE" : "#142E4C",
          "line-width": 1.75,
          "line-dasharray": [4, 3],
          "line-opacity": 0.65,
        },
      });
    }

    if (!map.getSource(SOURCE_USER_ACCURACY)) {
      map.addSource(SOURCE_USER_ACCURACY, {
        type: "geojson",
        data: userAccuracyGeoJson,
      });
    } else {
      void map
        .getSource<maplibregl.GeoJSONSource>(SOURCE_USER_ACCURACY)
        ?.setData(userAccuracyGeoJson);
    }

    if (!map.getLayer(LAYER_USER_ACCURACY_FILL)) {
      map.addLayer({
        id: LAYER_USER_ACCURACY_FILL,
        type: "fill",
        source: SOURCE_USER_ACCURACY,
        paint: {
          "fill-color": isDark ? "#38BDF8" : "#0284C7",
          "fill-opacity": 0.14,
        },
      });
    }
    if (!map.getLayer(LAYER_USER_ACCURACY_LINE)) {
      map.addLayer({
        id: LAYER_USER_ACCURACY_LINE,
        type: "line",
        source: SOURCE_USER_ACCURACY,
        paint: {
          "line-color": isDark ? "#38BDF8" : "#0284C7",
          "line-width": 1.5,
          "line-dasharray": [3, 2],
          "line-opacity": 0.8,
        },
      });
    }

    if (!map.getSource(SOURCE_USER_POINT)) {
      map.addSource(SOURCE_USER_POINT, {
        type: "geojson",
        data: userPointGeoJson,
      });
    } else {
      void map.getSource<maplibregl.GeoJSONSource>(SOURCE_USER_POINT)?.setData(userPointGeoJson);
    }

    if (!map.getLayer(LAYER_USER_HALO)) {
      map.addLayer({
        id: LAYER_USER_HALO,
        type: "circle",
        source: SOURCE_USER_POINT,
        paint: {
          "circle-radius": 11,
          "circle-color": isDark ? "#0B1220" : "#FFFFFF",
          "circle-opacity": 0.92,
        },
      });
    }
    if (!map.getLayer(LAYER_USER_DOT)) {
      map.addLayer({
        id: LAYER_USER_DOT,
        type: "circle",
        source: SOURCE_USER_POINT,
        paint: {
          "circle-radius": 6.5,
          "circle-color": isDark ? "#38BDF8" : "#0369A1",
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#E0F2FE" : "#FFFFFF",
        },
      });
    }

    if (!map.getSource(SOURCE_HAZARDS)) {
      map.addSource(SOURCE_HAZARDS, {
        type: "geojson",
        data: hazardsGeoJson,
        cluster: true,
        clusterMaxZoom: 15,
        clusterRadius: 48,
      });
    } else {
      void map.getSource<maplibregl.GeoJSONSource>(SOURCE_HAZARDS)?.setData(hazardsGeoJson);
    }

    if (!map.getLayer(LAYER_CLUSTERS)) {
      map.addLayer({
        id: LAYER_CLUSTERS,
        type: "circle",
        source: SOURCE_HAZARDS,
        filter: ["has", "point_count"],
        paint: {
          "circle-color": isDark ? "#1E3A5F" : "#142E4C",
          "circle-radius": ["step", ["get", "point_count"], 17, 15, 22, 50, 27],
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#93B4DE" : "#FFFFFF",
        },
      });
    }

    if (!map.getLayer(LAYER_CLUSTER_COUNT)) {
      map.addLayer({
        id: LAYER_CLUSTER_COUNT,
        type: "symbol",
        source: SOURCE_HAZARDS,
        filter: ["has", "point_count"],
        layout: {
          "text-field": ["get", "point_count_abbreviated"],
          "text-size": 12,
        },
        paint: {
          "text-color": "#FFFFFF",
        },
      });
    }

    if (!map.getLayer(LAYER_UNCLUSTERED_SELECTED)) {
      map.addLayer({
        id: LAYER_UNCLUSTERED_SELECTED,
        type: "circle",
        source: SOURCE_HAZARDS,
        filter: [
          "all",
          ["!", ["has", "point_count"]],
          ["==", ["get", "id"], latestSelectedIdRef.current ?? ""],
        ],
        paint: {
          "circle-radius": 13,
          "circle-color": "transparent",
          "circle-stroke-width": 3,
          "circle-stroke-color": isDark ? "#93B4DE" : "#142E4C",
        },
      });
    }

    if (!map.getLayer(LAYER_UNCLUSTERED_POINT)) {
      map.addLayer({
        id: LAYER_UNCLUSTERED_POINT,
        type: "circle",
        source: SOURCE_HAZARDS,
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": [
            "match",
            ["get", "lifecycleStatus"],
            "stale",
            6.5,
            "repair_verified",
            7.5,
            8.5,
          ],
          "circle-opacity": ["match", ["get", "lifecycleStatus"], "stale", 0.72, 0.96],
          "circle-color": buildStatusColorMatchExpression(activeTheme),
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#0B1220" : "#FFFFFF",
        },
      });
    }
  }, []);

  useImperativeHandle(
    controllerRef,
    () => ({
      flyToNellore: () => {
        mapRef.current?.flyTo({
          center: [NELLORE_CAMERA_CENTER[0], NELLORE_CAMERA_CENTER[1]],
          zoom: NELLORE_DEFAULT_ZOOM,
          bearing: 0,
          pitch: 0,
          duration: 600,
        });
      },
      flyToCoordinates: (lng: number, lat: number, zoom = 15.5) => {
        mapRef.current?.flyTo({
          center: [lng, lat],
          zoom: Math.max(mapRef.current.getZoom(), zoom),
          duration: 550,
        });
      },
      zoomIn: () => {
        mapRef.current?.zoomIn({ duration: 250 });
      },
      zoomOut: () => {
        mapRef.current?.zoomOut({ duration: 250 });
      },
      resetOrientation: () => {
        mapRef.current?.easeTo({ bearing: 0, pitch: 0, duration: 300 });
      },
    }),
    [],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!webglSupported || !container) {
      return;
    }

    ensureMapLibreWorkerUrl();
    styleReadyRef.current = false;
    const initTheme = latestThemeRef.current;
    appliedThemeRef.current = initTheme;
    const initKey = `${reloadNonce}:${initTheme}`;

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: OPENFREEMAP_STYLES[initTheme],
        center: [NELLORE_CAMERA_CENTER[0], NELLORE_CAMERA_CENTER[1]],
        zoom: NELLORE_DEFAULT_ZOOM,
        minZoom: NELLORE_MIN_ZOOM,
        maxZoom: NELLORE_MAX_ZOOM,
        attributionControl: false,
      });
    } catch {
      queueMicrotask(() => {
        setFailedStyleKey(initKey);
      });
      return;
    }

    mapRef.current = map;
    map.addControl(
      new maplibregl.NavigationControl({
        showCompass: true,
        showZoom: true,
        visualizePitch: false,
      }),
      "top-right",
    );
    map.addControl(new maplibregl.FullscreenControl(), "top-right");
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "top-left");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    const emitBounds = () => {
      const b = map.getBounds();
      onBoundsChangeRef.current(
        clampBoundsToSafeSpan({
          minLng: b.getWest(),
          minLat: b.getSouth(),
          maxLng: b.getEast(),
          maxLat: b.getNorth(),
        }),
      );
    };

    const handleLoad = () => {
      styleReadyRef.current = true;
      setFailedStyleKey(null);
      setLoadedStyleKey(`${reloadNonce}:${latestThemeRef.current}`);
      syncCustomSourcesAndLayers(map);
      emitBounds();
    };

    const handleMoveEnd = () => {
      emitBounds();
    };

    const handleClusterClick = async (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      if (!feature || feature.geometry.type !== "Point" || !feature.properties) {
        return;
      }
      const rawClusterId: unknown = feature.properties.cluster_id;
      if (typeof rawClusterId !== "number") {
        return;
      }
      const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_HAZARDS);
      if (!source) {
        return;
      }
      try {
        const expansionZoom = await source.getClusterExpansionZoom(rawClusterId);
        const coords = feature.geometry.coordinates as [number, number];
        map.easeTo({
          center: coords,
          zoom: Math.min(expansionZoom + 0.5, NELLORE_MAX_ZOOM),
          duration: 400,
        });
      } catch {
        // Safely ignore cluster click lookup race when map data refreshes mid-click
      }
    };

    const handlePointClick = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      if (!feature?.properties) {
        return;
      }
      const rawId: unknown = feature.properties.id;
      if (typeof rawId === "string" && rawId.length > 0) {
        onSelectHazardRef.current(rawId);
      }
    };

    const setPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const resetPointer = () => {
      map.getCanvas().style.cursor = "";
    };

    const handleError = () => {
      if (!styleReadyRef.current) {
        setFailedStyleKey(`${reloadNonce}:${latestThemeRef.current}`);
      }
    };

    map.on("load", handleLoad);
    map.on("moveend", handleMoveEnd);
    map.on("error", handleError);
    map.on("click", LAYER_CLUSTERS, (e: maplibregl.MapLayerMouseEvent) => {
      void handleClusterClick(e);
    });
    map.on("click", LAYER_UNCLUSTERED_POINT, handlePointClick);
    map.on("mouseenter", LAYER_CLUSTERS, setPointer);
    map.on("mouseleave", LAYER_CLUSTERS, resetPointer);
    map.on("mouseenter", LAYER_UNCLUSTERED_POINT, setPointer);
    map.on("mouseleave", LAYER_UNCLUSTERED_POINT, resetPointer);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => {
        map.resize();
      });
      resizeObserver.observe(container);
    }

    return () => {
      resizeObserver?.disconnect();
      mapRef.current = null;
      styleReadyRef.current = false;
      map.remove();
    };
  }, [webglSupported, reloadNonce, syncCustomSourcesAndLayers]);

  // Switch light/dark map style seamlessly without destroying map instance or losing camera position
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === themeMode) {
      return;
    }
    appliedThemeRef.current = themeMode;
    styleReadyRef.current = false;
    const nextKey = `${reloadNonce}:${themeMode}`;

    const handleStyleLoad = () => {
      styleReadyRef.current = true;
      setFailedStyleKey(null);
      setLoadedStyleKey(nextKey);
      syncCustomSourcesAndLayers(map);
    };

    map.once("style.load", handleStyleLoad);
    map.setStyle(OPENFREEMAP_STYLES[themeMode]);
  }, [themeMode, reloadNonce, syncCustomSourcesAndLayers]);

  // Sync loaded hazards into GeoJSON source without reinitializing style
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_HAZARDS);
    if (source) {
      void source.setData(buildHazardsFeatureCollection(hazards));
    }
  }, [hazards, styleLoaded]);

  // Sync pilot coverage circle when pilotMetadata loads or changes
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_PILOT_COVERAGE);
    if (source) {
      const lng = pilotMetadata?.coverageCenterLng ?? PILOT_COVERAGE_CENTER[0];
      const lat = pilotMetadata?.coverageCenterLat ?? PILOT_COVERAGE_CENTER[1];
      const radius = pilotMetadata?.coverageRadiusMeters ?? PILOT_COVERAGE_RADIUS_METERS;
      void source.setData(buildGeographicCircleFeatureCollection(lng, lat, radius));
    }
  }, [pilotMetadata, styleLoaded]);

  // Update selected hazard highlight filter cleanly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || !map.getLayer(LAYER_UNCLUSTERED_SELECTED)) {
      return;
    }
    map.setFilter(LAYER_UNCLUSTERED_SELECTED, [
      "all",
      ["!", ["has", "point_count"]],
      ["==", ["get", "id"], selectedHazardId ?? ""],
    ]);
  }, [selectedHazardId, styleLoaded]);

  // Update browser Locate Me marker & accuracy radius sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    const pointSource = map.getSource<maplibregl.GeoJSONSource>(SOURCE_USER_POINT);
    const accuracySource = map.getSource<maplibregl.GeoJSONSource>(SOURCE_USER_ACCURACY);
    void pointSource?.setData(buildUserPointFeatureCollection(userLocation));
    void accuracySource?.setData(buildAccuracyCircleFeatureCollection(userLocation));
  }, [userLocation, styleLoaded]);

  if (!webglSupported) {
    return (
      <div
        role="region"
        aria-label={t("map.canvas.ariaLabel")}
        className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-[6px] border border-border bg-subtle/50 p-6 text-center"
      >
        <AlertTriangle className="h-6 w-6 text-pending-text" aria-hidden="true" />
        <p className="text-sm font-semibold text-foreground">{t("map.errors.webglTitle")}</p>
        <p className="max-w-md text-xs leading-relaxed text-muted">{t("map.errors.webglBody")}</p>
      </div>
    );
  }

  return (
    <div className="relative w-full overflow-hidden rounded-[6px] border border-border bg-subtle/40">
      <div
        ref={containerRef}
        role="region"
        aria-label={t("map.canvas.ariaLabel")}
        className="h-[52vh] min-h-[340px] w-full sm:h-[480px] lg:h-[560px]"
      />

      {!styleLoaded && !tileOrStyleError ? (
        <div className="pointer-events-none absolute top-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5 shadow-sm">
          <LoadingIndicator label={t("map.loading.tiles")} />
        </div>
      ) : null}

      {isFetchingHazards && styleLoaded ? (
        <div className="pointer-events-none absolute top-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5 shadow-sm">
          <LoadingIndicator label={t("map.loading.hazards")} />
        </div>
      ) : null}

      {tileOrStyleError ? (
        <div
          role="alert"
          className="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text shadow-sm"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("map.errors.tilesUnavailable")}</span>
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setReloadNonce((n) => n + 1);
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("map.controls.retryMap")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
