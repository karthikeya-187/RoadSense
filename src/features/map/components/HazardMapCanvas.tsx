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
  INDIA_CAMERA_CENTER,
  INDIA_MAX_ZOOM,
  INDIA_MIN_ZOOM,
  INDIA_OVERVIEW_BOUNDS,
} from "@/features/map/config/mapConfig";
import {
  attachMapReadinessLifecycle,
  getOptimizedMapLibreOptions,
  invalidateOpenFreeMapStyleCache,
  resolveOpenFreeMapStyle,
} from "@/features/map/utils/openFreeMapStyle";
import type {
  BrowserLocationReading,
  MapBoundingBox,
  MapThemeMode,
  PublishedHazardMapRecord,
} from "@/features/map/types";
import {
  buildAccuracyCircleFeatureCollection,
  buildHazardsFeatureCollection,
  buildUserPointFeatureCollection,
  clampBoundsToSafeSpan,
  isWebGLAvailable,
} from "@/features/map/utils/geo";

const SOURCE_HAZARDS = "roadsense-hazards";
const SOURCE_USER_POINT = "roadsense-user-point";
const SOURCE_USER_ACCURACY = "roadsense-user-accuracy";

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
  flyToIndia: () => void;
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
  isFetchingHazards,
  onBoundsChange,
  onSelectHazard,
  controllerRef,
}: HazardMapCanvasProps) {
  const { t } = useTranslation("common");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const appliedThemeRef = useRef<MapThemeMode>(themeMode);
  const styleReadyRef = useRef(false);

  const latestHazardsRef = useRef(hazards);
  const latestSelectedIdRef = useRef(selectedHazardId);
  const latestLocationRef = useRef(userLocation);
  const latestThemeRef = useRef(themeMode);
  const onBoundsChangeRef = useRef(onBoundsChange);
  const onSelectHazardRef = useRef(onSelectHazard);

  useEffect(() => {
    latestHazardsRef.current = hazards;
    latestSelectedIdRef.current = selectedHazardId;
    latestLocationRef.current = userLocation;
    latestThemeRef.current = themeMode;
    onBoundsChangeRef.current = onBoundsChange;
    onSelectHazardRef.current = onSelectHazard;
  }, [hazards, selectedHazardId, userLocation, themeMode, onBoundsChange, onSelectHazard]);

  const [webglSupported] = useState(() => isWebGLAvailable());
  const [reloadNonce, setReloadNonce] = useState(0);
  const [styleReadyKey, setStyleReadyKey] = useState<string | null>(null);
  const [loadedStyleKey, setLoadedStyleKey] = useState<string | null>(null);
  const [failedStyleKey, setFailedStyleKey] = useState<string | null>(null);
  const themeSwitchSeqRef = useRef(0);
  const readinessCleanupRef = useRef<(() => void) | null>(null);

  const activeStyleKey = `${reloadNonce}:${themeMode}`;
  const isStyleReady = styleReadyKey === activeStyleKey;
  const styleLoaded = loadedStyleKey === activeStyleKey;
  const tileOrStyleError = failedStyleKey === activeStyleKey;

  const syncCustomSourcesAndLayers = useCallback((map: maplibregl.Map) => {
    const activeTheme = latestThemeRef.current;
    const isDark = activeTheme === "dark";
    const hazardsGeoJson = buildHazardsFeatureCollection(latestHazardsRef.current);
    const userPointGeoJson = buildUserPointFeatureCollection(latestLocationRef.current);
    const userAccuracyGeoJson = buildAccuracyCircleFeatureCollection(latestLocationRef.current);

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
          "circle-color": isDark ? "#0B0B0F" : "#FFFFFF",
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
          "circle-color": isDark ? "#18181F" : "#142E4C",
          "circle-radius": ["step", ["get", "point_count"], 17, 15, 22, 50, 27],
          "circle-stroke-width": 2,
          "circle-stroke-color": isDark ? "#F2EFE8" : "#FFFFFF",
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
          "circle-stroke-color": isDark ? "#F2EFE8" : "#142E4C",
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
          "circle-stroke-color": isDark ? "#0B0B0F" : "#FFFFFF",
        },
      });
    }
  }, []);

  useImperativeHandle(
    controllerRef,
    () => ({
      flyToIndia: () => {
        mapRef.current?.fitBounds(
          [
            [INDIA_OVERVIEW_BOUNDS.minLng, INDIA_OVERVIEW_BOUNDS.minLat],
            [INDIA_OVERVIEW_BOUNDS.maxLng, INDIA_OVERVIEW_BOUNDS.maxLat],
          ],
          {
            padding: 18,
            bearing: 0,
            pitch: 0,
            duration: 550,
          },
        );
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
    let cancelled = false;
    const initTheme = latestThemeRef.current;
    appliedThemeRef.current = initTheme;
    const initKey = `${reloadNonce}:${initTheme}`;
    let resizeObserver: ResizeObserver | null = null;
    let activeMap: maplibregl.Map | null = null;

    void resolveOpenFreeMapStyle(initTheme, { forceFresh: reloadNonce > 0 })
      .then((resolvedStyle) => {
        if (cancelled) {
          return;
        }

        const effectiveTheme = latestThemeRef.current;
        const effectiveKey = `${reloadNonce}:${effectiveTheme}`;
        appliedThemeRef.current = effectiveTheme;

        const finishMount = (styleSpec: maplibregl.StyleSpecification | string) => {
          if (cancelled) {
            return;
          }

          let map: maplibregl.Map;
          try {
            map = new maplibregl.Map({
              ...getOptimizedMapLibreOptions(),
              container,
              style: styleSpec,
              center: [INDIA_CAMERA_CENTER[0], INDIA_CAMERA_CENTER[1]],
              bounds: [
                [INDIA_OVERVIEW_BOUNDS.minLng, INDIA_OVERVIEW_BOUNDS.minLat],
                [INDIA_OVERVIEW_BOUNDS.maxLng, INDIA_OVERVIEW_BOUNDS.maxLat],
              ],
              fitBoundsOptions: { padding: 18 },
              minZoom: INDIA_MIN_ZOOM,
              maxZoom: INDIA_MAX_ZOOM,
            });
          } catch {
            setFailedStyleKey(effectiveKey);
            return;
          }

          activeMap = map;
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

          readinessCleanupRef.current?.();
          readinessCleanupRef.current = attachMapReadinessLifecycle({
            map,
            onStyleReady: () => {
              if (cancelled) {
                return;
              }
              styleReadyRef.current = true;
              const currentKey = `${reloadNonce}:${latestThemeRef.current}`;
              setFailedStyleKey(null);
              setStyleReadyKey(currentKey);
              syncCustomSourcesAndLayers(map);
              emitBounds();
            },
            onBaseTilesReady: () => {
              if (cancelled) {
                return;
              }
              const currentKey = `${reloadNonce}:${latestThemeRef.current}`;
              setFailedStyleKey(null);
              setLoadedStyleKey(currentKey);
            },
            onFailure: () => {
              if (cancelled) {
                return;
              }
              invalidateOpenFreeMapStyleCache(latestThemeRef.current);
              setFailedStyleKey(`${reloadNonce}:${latestThemeRef.current}`);
            },
          });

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
                zoom: Math.min(expansionZoom + 0.5, INDIA_MAX_ZOOM),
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

          map.on("moveend", handleMoveEnd);
          map.on("click", LAYER_CLUSTERS, (e: maplibregl.MapLayerMouseEvent) => {
            void handleClusterClick(e);
          });
          map.on("click", LAYER_UNCLUSTERED_POINT, handlePointClick);
          map.on("mouseenter", LAYER_CLUSTERS, setPointer);
          map.on("mouseleave", LAYER_CLUSTERS, resetPointer);
          map.on("mouseenter", LAYER_UNCLUSTERED_POINT, setPointer);
          map.on("mouseleave", LAYER_UNCLUSTERED_POINT, resetPointer);

          if (typeof ResizeObserver !== "undefined") {
            let lastWidth = container.clientWidth;
            let lastHeight = container.clientHeight;
            resizeObserver = new ResizeObserver((entries) => {
              const rect = entries[0]?.contentRect;
              const nextW = rect ? Math.round(rect.width) : container.clientWidth;
              const nextH = rect ? Math.round(rect.height) : container.clientHeight;
              if (Math.abs(nextW - lastWidth) < 2 && Math.abs(nextH - lastHeight) < 2) {
                return;
              }
              lastWidth = nextW;
              lastHeight = nextH;
              map.resize();
            });
            resizeObserver.observe(container);
          }
        };

        if (effectiveTheme !== initTheme) {
          void resolveOpenFreeMapStyle(effectiveTheme, { forceFresh: reloadNonce > 0 })
            .then(finishMount)
            .catch(() => {
              if (!cancelled) {
                setFailedStyleKey(`${reloadNonce}:${effectiveTheme}`);
              }
            });
          return;
        }

        finishMount(resolvedStyle);
      })
      .catch(() => {
        if (!cancelled) {
          setFailedStyleKey(initKey);
        }
      });

    return () => {
      cancelled = true;
      readinessCleanupRef.current?.();
      readinessCleanupRef.current = null;
      resizeObserver?.disconnect();
      mapRef.current = null;
      styleReadyRef.current = false;
      activeMap?.remove();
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
    const switchSeq = themeSwitchSeqRef.current + 1;
    themeSwitchSeqRef.current = switchSeq;
    let cancelled = false;

    void resolveOpenFreeMapStyle(themeMode)
      .then((resolvedStyle) => {
        if (cancelled || themeSwitchSeqRef.current !== switchSeq || mapRef.current !== map) {
          return;
        }
        readinessCleanupRef.current?.();
        readinessCleanupRef.current = attachMapReadinessLifecycle({
          map,
          onStyleReady: () => {
            if (cancelled || themeSwitchSeqRef.current !== switchSeq) {
              return;
            }
            styleReadyRef.current = true;
            setFailedStyleKey(null);
            setStyleReadyKey(nextKey);
            syncCustomSourcesAndLayers(map);
          },
          onBaseTilesReady: () => {
            if (cancelled || themeSwitchSeqRef.current !== switchSeq) {
              return;
            }
            setFailedStyleKey(null);
            setLoadedStyleKey(nextKey);
          },
          onFailure: () => {
            if (cancelled || themeSwitchSeqRef.current !== switchSeq) {
              return;
            }
            invalidateOpenFreeMapStyleCache(themeMode);
            setFailedStyleKey(nextKey);
          },
        });
        map.setStyle(resolvedStyle);
      })
      .catch(() => {
        if (!cancelled && themeSwitchSeqRef.current === switchSeq) {
          setFailedStyleKey(nextKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [themeMode, reloadNonce, syncCustomSourcesAndLayers]);

  // Sync loaded hazards into GeoJSON source immediately once style is ready (without waiting for all tiles)
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    const source = map.getSource<maplibregl.GeoJSONSource>(SOURCE_HAZARDS);
    if (source) {
      void source.setData(buildHazardsFeatureCollection(hazards));
    }
  }, [hazards, isStyleReady]);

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
  }, [selectedHazardId, isStyleReady]);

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
  }, [userLocation, isStyleReady]);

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
    <div className="relative w-full overflow-hidden rounded-[8px] border border-border bg-subtle/40">
      {tileOrStyleError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 border-b border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("map.errors.tilesUnavailable")}</span>
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              invalidateOpenFreeMapStyleCache(themeMode);
              setFailedStyleKey(null);
              setLoadedStyleKey(null);
              setStyleReadyKey(null);
              setReloadNonce((n) => n + 1);
            }}
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("map.controls.retryMap")}</span>
          </Button>
        </div>
      ) : null}

      <div className="relative w-full">
        <div
          ref={containerRef}
          role="region"
          aria-label={t("map.canvas.ariaLabel")}
          className="h-[56vh] min-h-[360px] w-full sm:h-[520px] lg:h-[640px]"
        />

        {!styleLoaded && !tileOrStyleError ? (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5">
            <LoadingIndicator label={t("map.loading.tiles")} />
          </div>
        ) : null}

        {isFetchingHazards && styleLoaded ? (
          <div className="pointer-events-none absolute bottom-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5">
            <LoadingIndicator label={t("map.loading.hazards")} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
