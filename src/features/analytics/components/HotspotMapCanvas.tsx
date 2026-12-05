import { AlertTriangle, RefreshCw } from "lucide-react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import type { AnalyticsHotspotCell } from "@/features/analytics/types";
import {
  NELLORE_CAMERA_CENTER,
  NELLORE_DEFAULT_ZOOM,
  NELLORE_MAX_ZOOM,
  NELLORE_MIN_ZOOM,
  OPENFREEMAP_STYLES,
  PILOT_COVERAGE_CENTER,
  PILOT_COVERAGE_RADIUS_METERS,
} from "@/features/map/config/mapConfig";
import type { MapThemeMode, PilotCoverageMetadata } from "@/features/map/types";
import { buildGeographicCircleFeatureCollection, isWebGLAvailable } from "@/features/map/utils/geo";

const SOURCE_COVERAGE = "roadsense-analytics-pilot-coverage";
const SOURCE_HOTSPOTS = "roadsense-analytics-hotspots";
const LAYER_COVERAGE_FILL = "roadsense-analytics-coverage-fill";
const LAYER_COVERAGE_LINE = "roadsense-analytics-coverage-line";
const LAYER_HOTSPOTS_SELECTED = "roadsense-analytics-hotspot-selected";
const LAYER_HOTSPOTS_CIRCLE = "roadsense-analytics-hotspot-circles";
const LAYER_HOTSPOTS_LABEL = "roadsense-analytics-hotspot-counts";

let analyticsWorkerReady = false;
function ensureWorkerUrl() {
  if (!analyticsWorkerReady && typeof window !== "undefined") {
    maplibregl.setWorkerUrl(maplibreWorkerUrl);
    analyticsWorkerReady = true;
  }
}

function toHotspotGeoJson(
  hotspots: readonly AnalyticsHotspotCell[],
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: "FeatureCollection",
    features: hotspots.map((cell) => ({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [cell.centerLongitude, cell.centerLatitude],
      },
      properties: {
        cellKey: cell.cellKey,
        hazardCount: cell.hazardCount,
        recurringCount: cell.recurringCount,
        hasRecurring: cell.recurringCount > 0 ? 1 : 0,
      },
    })),
  };
}

interface HotspotMapCanvasProps {
  themeMode: MapThemeMode;
  hotspots: readonly AnalyticsHotspotCell[];
  selectedCellKey: string | null;
  pilotMetadata: PilotCoverageMetadata | null;
  onSelectCell: (cellKey: string) => void;
}

export function HotspotMapCanvas({
  themeMode,
  hotspots,
  selectedCellKey,
  pilotMetadata,
  onSelectCell,
}: HotspotMapCanvasProps) {
  const { t } = useTranslation("common");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const appliedThemeRef = useRef<MapThemeMode>(themeMode);
  const styleReadyRef = useRef(false);

  const latestHotspotsRef = useRef(hotspots);
  const latestSelectedRef = useRef(selectedCellKey);
  const latestPilotRef = useRef(pilotMetadata);
  const latestThemeRef = useRef(themeMode);
  const onSelectRef = useRef(onSelectCell);

  useEffect(() => {
    latestHotspotsRef.current = hotspots;
    latestSelectedRef.current = selectedCellKey;
    latestPilotRef.current = pilotMetadata;
    latestThemeRef.current = themeMode;
    onSelectRef.current = onSelectCell;
  }, [hotspots, selectedCellKey, pilotMetadata, themeMode, onSelectCell]);

  const [webglSupported] = useState(() => isWebGLAvailable());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  const activeKey = `${reloadNonce}:${themeMode}`;
  const styleLoaded = loadedKey === activeKey;
  const tileError = failedKey === activeKey;

  const syncSourcesAndLayers = useCallback((map: maplibregl.Map) => {
    const isDark = latestThemeRef.current === "dark";
    const coverageLng = latestPilotRef.current?.coverageCenterLng ?? PILOT_COVERAGE_CENTER[0];
    const coverageLat = latestPilotRef.current?.coverageCenterLat ?? PILOT_COVERAGE_CENTER[1];
    const coverageRadius =
      latestPilotRef.current?.coverageRadiusMeters ?? PILOT_COVERAGE_RADIUS_METERS;
    const coverageGeo = buildGeographicCircleFeatureCollection(
      coverageLng,
      coverageLat,
      coverageRadius,
    );
    const hotspotsGeo = toHotspotGeoJson(latestHotspotsRef.current);

    if (!map.getSource(SOURCE_COVERAGE)) {
      map.addSource(SOURCE_COVERAGE, { type: "geojson", data: coverageGeo });
    } else {
      void map.getSource<maplibregl.GeoJSONSource>(SOURCE_COVERAGE)?.setData(coverageGeo);
    }

    if (!map.getLayer(LAYER_COVERAGE_FILL)) {
      map.addLayer({
        id: LAYER_COVERAGE_FILL,
        type: "fill",
        source: SOURCE_COVERAGE,
        paint: {
          "fill-color": isDark ? "#93B4DE" : "#142E4C",
          "fill-opacity": isDark ? 0.04 : 0.03,
        },
      });
    }
    if (!map.getLayer(LAYER_COVERAGE_LINE)) {
      map.addLayer({
        id: LAYER_COVERAGE_LINE,
        type: "line",
        source: SOURCE_COVERAGE,
        paint: {
          "line-color": isDark ? "#93B4DE" : "#142E4C",
          "line-width": 1.5,
          "line-dasharray": [4, 3],
          "line-opacity": 0.6,
        },
      });
    }

    if (!map.getSource(SOURCE_HOTSPOTS)) {
      map.addSource(SOURCE_HOTSPOTS, { type: "geojson", data: hotspotsGeo });
    } else {
      void map.getSource<maplibregl.GeoJSONSource>(SOURCE_HOTSPOTS)?.setData(hotspotsGeo);
    }

    if (!map.getLayer(LAYER_HOTSPOTS_SELECTED)) {
      map.addLayer({
        id: LAYER_HOTSPOTS_SELECTED,
        type: "circle",
        source: SOURCE_HOTSPOTS,
        filter: ["==", ["get", "cellKey"], latestSelectedRef.current ?? ""],
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["get", "hazardCount"],
            1,
            16,
            10,
            26,
            25,
            32,
          ],
          "circle-color": "transparent",
          "circle-stroke-width": 3,
          "circle-stroke-color": isDark ? "#93B4DE" : "#142E4C",
        },
      });
    }

    if (!map.getLayer(LAYER_HOTSPOTS_CIRCLE)) {
      map.addLayer({
        id: LAYER_HOTSPOTS_CIRCLE,
        type: "circle",
        source: SOURCE_HOTSPOTS,
        paint: {
          "circle-radius": [
            "interpolate",
            ["linear"],
            ["get", "hazardCount"],
            1,
            11,
            5,
            16,
            15,
            22,
            30,
            27,
          ],
          "circle-color": [
            "case",
            ["==", ["get", "hasRecurring"], 1],
            isDark ? "#F87171" : "#DC2626",
            [
              "step",
              ["get", "hazardCount"],
              isDark ? "#60A5FA" : "#142E4C",
              3,
              isDark ? "#FBBF24" : "#D97706",
            ],
          ],
          "circle-opacity": 0.88,
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#0B1220" : "#FFFFFF",
        },
      });
    }

    if (!map.getLayer(LAYER_HOTSPOTS_LABEL)) {
      map.addLayer({
        id: LAYER_HOTSPOTS_LABEL,
        type: "symbol",
        source: SOURCE_HOTSPOTS,
        layout: {
          "text-field": ["to-string", ["get", "hazardCount"]],
          "text-size": 11,
        },
        paint: {
          "text-color": isDark ? "#0B1220" : "#FFFFFF",
        },
      });
    }
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!webglSupported || !container) {
      return;
    }

    ensureWorkerUrl();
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
        zoom: NELLORE_DEFAULT_ZOOM - 0.5,
        minZoom: NELLORE_MIN_ZOOM,
        maxZoom: NELLORE_MAX_ZOOM,
        attributionControl: false,
      });
    } catch {
      queueMicrotask(() => setFailedKey(initKey));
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
    map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "top-left");
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

    const onLoad = () => {
      styleReadyRef.current = true;
      setFailedKey(null);
      setLoadedKey(`${reloadNonce}:${latestThemeRef.current}`);
      syncSourcesAndLayers(map);
    };
    const onError = () => {
      if (!styleReadyRef.current) {
        setFailedKey(`${reloadNonce}:${latestThemeRef.current}`);
      }
    };
    const onCircleClick = (event: maplibregl.MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      const cellKey: unknown = feature?.properties?.cellKey;
      if (typeof cellKey === "string" && cellKey.length > 0) {
        onSelectRef.current(cellKey);
      }
    };
    const setPointer = () => {
      map.getCanvas().style.cursor = "pointer";
    };
    const clearPointer = () => {
      map.getCanvas().style.cursor = "";
    };

    map.on("load", onLoad);
    map.on("error", onError);
    map.on("click", LAYER_HOTSPOTS_CIRCLE, onCircleClick);
    map.on("mouseenter", LAYER_HOTSPOTS_CIRCLE, setPointer);
    map.on("mouseleave", LAYER_HOTSPOTS_CIRCLE, clearPointer);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(() => map.resize());
      resizeObserver.observe(container);
    }

    return () => {
      resizeObserver?.disconnect();
      mapRef.current = null;
      styleReadyRef.current = false;
      map.remove();
    };
  }, [webglSupported, reloadNonce, syncSourcesAndLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === themeMode) {
      return;
    }
    appliedThemeRef.current = themeMode;
    styleReadyRef.current = false;
    const nextKey = `${reloadNonce}:${themeMode}`;
    map.once("style.load", () => {
      styleReadyRef.current = true;
      setFailedKey(null);
      setLoadedKey(nextKey);
      syncSourcesAndLayers(map);
    });
    map.setStyle(OPENFREEMAP_STYLES[themeMode]);
  }, [themeMode, reloadNonce, syncSourcesAndLayers]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    void map
      .getSource<maplibregl.GeoJSONSource>(SOURCE_HOTSPOTS)
      ?.setData(toHotspotGeoJson(hotspots));
  }, [hotspots, styleLoaded]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current || !map.getLayer(LAYER_HOTSPOTS_SELECTED)) {
      return;
    }
    map.setFilter(LAYER_HOTSPOTS_SELECTED, ["==", ["get", "cellKey"], selectedCellKey ?? ""]);
  }, [selectedCellKey, styleLoaded]);

  useEffect(() => {
    if (!selectedCellKey) {
      return;
    }
    const target = hotspots.find((h) => h.cellKey === selectedCellKey);
    const map = mapRef.current;
    if (target && map && styleReadyRef.current) {
      map.flyTo({
        center: [target.centerLongitude, target.centerLatitude],
        zoom: Math.max(map.getZoom(), 14.5),
        duration: 450,
      });
    }
  }, [selectedCellKey, hotspots]);

  if (!webglSupported) {
    return (
      <div
        role="region"
        aria-label={t("analytics.hotspots.mapAriaLabel")}
        className="flex min-h-[280px] flex-col items-center justify-center gap-2.5 rounded-[6px] border border-border bg-subtle/40 p-5 text-center"
      >
        <AlertTriangle className="h-5 w-5 text-pending-text" aria-hidden="true" />
        <p className="text-sm font-semibold text-foreground">{t("map.errors.webglTitle")}</p>
        <p className="max-w-md text-xs text-muted">{t("analytics.hotspots.webglFallbackNote")}</p>
      </div>
    );
  }

  return (
    <div className="relative w-full overflow-hidden rounded-[6px] border border-border bg-subtle/40">
      <div
        ref={containerRef}
        role="region"
        aria-label={t("analytics.hotspots.mapAriaLabel")}
        className="h-[320px] w-full sm:h-[360px]"
      />
      {!styleLoaded && !tileError ? (
        <div className="pointer-events-none absolute top-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5 shadow-sm">
          <LoadingIndicator label={t("map.loading.tiles")} />
        </div>
      ) : null}
      {tileError ? (
        <div
          role="alert"
          className="absolute inset-x-3 top-3 flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text shadow-sm"
        >
          <span>{t("map.errors.tilesUnavailable")}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("map.controls.retryMap")}</span>
          </Button>
        </div>
      ) : null}
    </div>
  );
}
