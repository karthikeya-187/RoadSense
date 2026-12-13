import {
  AlertTriangle,
  Crosshair,
  LocateFixed,
  MapPin,
  Minus,
  Plus,
  RefreshCw,
} from "lucide-react";
import * as maplibregl from "maplibre-gl";
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import "maplibre-gl/dist/maplibre-gl.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import {
  INDIA_CAMERA_CENTER,
  INDIA_MAX_ZOOM,
  INDIA_MIN_ZOOM,
  INDIA_OVERVIEW_BOUNDS,
  LOW_ACCURACY_THRESHOLD_METERS,
} from "@/features/map/config/mapConfig";
import { useBrowserGeolocation } from "@/features/map/hooks/useBrowserGeolocation";
import type { BrowserLocationReading, MapThemeMode } from "@/features/map/types";
import {
  buildAccuracyCircleFeatureCollection,
  formatCoordinates,
  isWebGLAvailable,
} from "@/features/map/utils/geo";
import { isPointWithinIndiaCoverage } from "@/features/map/utils/indiaCoverage";
import {
  attachMapReadinessLifecycle,
  getOptimizedMapLibreOptions,
  invalidateOpenFreeMapStyleCache,
  resolveOpenFreeMapStyle,
} from "@/features/map/utils/openFreeMapStyle";
import type { ReportLocationSource } from "@/features/reporting/types";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import { useTheme } from "@/hooks/useTheme";

const SOURCE_ACCURACY = "reporting-user-accuracy";
const LAYER_ACCURACY_FILL = "reporting-user-accuracy-fill";
const LAYER_ACCURACY_LINE = "reporting-user-accuracy-line";

let workerConfigured = false;
function ensureWorkerUrl() {
  if (!workerConfigured && typeof window !== "undefined") {
    maplibregl.setWorkerUrl(maplibreWorkerUrl);
    workerConfigured = true;
  }
}

export interface SelectedReportLocation {
  latitude: number;
  longitude: number;
  locationSource: ReportLocationSource;
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
}

interface HazardLocationPickerProps {
  value: SelectedReportLocation | null;
  disabled?: boolean;
  onChange: (nextLocation: SelectedReportLocation) => void;
}

export function HazardLocationPicker({
  value,
  disabled = false,
  onChange,
}: HazardLocationPickerProps) {
  const { t } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const { isOnline } = useConnectivity();
  const [webglSupported] = useState(() => isWebGLAvailable());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const appliedThemeRef = useRef<MapThemeMode>(resolvedTheme);
  const styleReadyRef = useRef(false);
  const explicitLocateRequestedRef = useRef(false);

  const [reloadNonce, setReloadNonce] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [showManualInputs, setShowManualInputs] = useState(false);
  const themeSwitchSeqRef = useRef(0);
  const readinessCleanupRef = useRef<(() => void) | null>(null);

  const externalValueKey = value
    ? `${value.latitude}:${value.longitude}:${value.clientCapturedAt ?? ""}`
    : "none";
  const [editedCoords, setEditedCoords] = useState<{
    forKey: string;
    lat: string;
    lng: string;
  } | null>(null);

  const manualLatText =
    editedCoords?.forKey === externalValueKey
      ? editedCoords.lat
      : (value?.latitude ?? INDIA_CAMERA_CENTER[1]).toFixed(6);
  const manualLngText =
    editedCoords?.forKey === externalValueKey
      ? editedCoords.lng
      : (value?.longitude ?? INDIA_CAMERA_CENTER[0]).toFixed(6);

  const setManualLatText = useCallback(
    (nextLat: string) => {
      setEditedCoords((prev) => ({
        forKey: externalValueKey,
        lat: nextLat,
        lng: prev?.forKey === externalValueKey ? prev.lng : manualLngText,
      }));
    },
    [externalValueKey, manualLngText],
  );

  const setManualLngText = useCallback(
    (nextLng: string) => {
      setEditedCoords((prev) => ({
        forKey: externalValueKey,
        lat: prev?.forKey === externalValueKey ? prev.lat : manualLatText,
        lng: nextLng,
      }));
    },
    [externalValueKey, manualLatText],
  );

  const latestValueRef = useRef(value);
  const latestDisabledRef = useRef(disabled);
  const latestThemeRef = useRef<MapThemeMode>(resolvedTheme);
  const onChangeRef = useRef(onChange);

  useEffect(() => {
    latestValueRef.current = value;
    latestDisabledRef.current = disabled;
    latestThemeRef.current = resolvedTheme;
    onChangeRef.current = onChange;
  }, [value, disabled, resolvedTheme, onChange]);

  const handleLocated = useCallback((reading: BrowserLocationReading) => {
    if (!explicitLocateRequestedRef.current && latestValueRef.current !== null) {
      return;
    }
    explicitLocateRequestedRef.current = false;
    const next: SelectedReportLocation = {
      latitude: reading.latitude,
      longitude: reading.longitude,
      locationSource: "browser_gps",
      gpsAccuracyMeters: reading.accuracyMeters,
      clientCapturedAt: reading.capturedAt,
    };
    setEditedCoords(null);
    onChangeRef.current(next);
    mapRef.current?.flyTo({
      center: [reading.longitude, reading.latitude],
      zoom: 16.5,
      duration: 550,
    });
  }, []);

  const { locationState, requestLocation } = useBrowserGeolocation(handleLocated, {
    autoLocateIfGranted: true,
  });
  const gpsReading = locationState.status === "granted" ? locationState.reading : null;
  const latestGpsRef = useRef(gpsReading);
  useEffect(() => {
    latestGpsRef.current = gpsReading;
  }, [gpsReading]);

  const syncLayers = useCallback((map: maplibregl.Map, themeMode: MapThemeMode) => {
    const isDark = themeMode === "dark";
    const accuracyGeo = buildAccuracyCircleFeatureCollection(latestGpsRef.current);

    if (!map.getSource(SOURCE_ACCURACY)) {
      map.addSource(SOURCE_ACCURACY, { type: "geojson", data: accuracyGeo });
    } else {
      void map.getSource<maplibregl.GeoJSONSource>(SOURCE_ACCURACY)?.setData(accuracyGeo);
    }

    if (!map.getLayer(LAYER_ACCURACY_FILL)) {
      map.addLayer({
        id: LAYER_ACCURACY_FILL,
        type: "fill",
        source: SOURCE_ACCURACY,
        paint: {
          "fill-color": isDark ? "#38BDF8" : "#0284C7",
          "fill-opacity": 0.14,
        },
      });
    }
    if (!map.getLayer(LAYER_ACCURACY_LINE)) {
      map.addLayer({
        id: LAYER_ACCURACY_LINE,
        type: "line",
        source: SOURCE_ACCURACY,
        paint: {
          "line-color": isDark ? "#38BDF8" : "#0284C7",
          "line-width": 1.5,
          "line-dasharray": [3, 2],
          "line-opacity": 0.8,
        },
      });
    }
  }, []);

  const commitManualCoordinateSelection = useCallback((lat: number, lng: number) => {
    if (latestDisabledRef.current) {
      return;
    }
    const current = latestValueRef.current;
    const hadGps =
      current?.locationSource === "browser_gps" || current?.locationSource === "gps_adjusted";
    const nextSource: ReportLocationSource = hadGps ? "gps_adjusted" : "manual_pin";

    setEditedCoords(null);
    onChangeRef.current({
      latitude: lat,
      longitude: lng,
      locationSource: nextSource,
      gpsAccuracyMeters:
        nextSource === "gps_adjusted" ? (current?.gpsAccuracyMeters ?? null) : null,
      clientCapturedAt: new Date().toISOString(),
    });
  }, []);

  useEffect(() => {
    const container = containerRef.current;
    if (!webglSupported || !container) {
      return;
    }

    ensureWorkerUrl();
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

          const startLng = latestValueRef.current?.longitude ?? INDIA_CAMERA_CENTER[0];
          const startLat = latestValueRef.current?.latitude ?? INDIA_CAMERA_CENTER[1];
          let map: maplibregl.Map;
          try {
            map = new maplibregl.Map({
              ...getOptimizedMapLibreOptions(),
              container,
              style: styleSpec,
              center: [startLng, startLat],
              ...(latestValueRef.current
                ? { zoom: 15 }
                : {
                    bounds: [
                      [INDIA_OVERVIEW_BOUNDS.minLng, INDIA_OVERVIEW_BOUNDS.minLat],
                      [INDIA_OVERVIEW_BOUNDS.maxLng, INDIA_OVERVIEW_BOUNDS.maxLat],
                    ],
                    fitBoundsOptions: { padding: 14 },
                  }),
              minZoom: INDIA_MIN_ZOOM,
              maxZoom: INDIA_MAX_ZOOM,
            });
          } catch {
            setFailedKey(effectiveKey);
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
          map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");

          const ensureOrMoveMarker = (lng: number, lat: number) => {
            if (!markerRef.current) {
              const created = new maplibregl.Marker({
                draggable: !latestDisabledRef.current,
                color: effectiveTheme === "dark" ? "#F87171" : "#DC2626",
              })
                .setLngLat([lng, lat])
                .addTo(map);
              created.on("dragend", () => {
                const pos = created.getLngLat();
                commitManualCoordinateSelection(pos.lat, pos.lng);
              });
              markerRef.current = created;
            } else {
              markerRef.current.setLngLat([lng, lat]);
            }
          };

          if (latestValueRef.current) {
            ensureOrMoveMarker(startLng, startLat);
          }

          map.on("click", (event: maplibregl.MapMouseEvent) => {
            if (latestDisabledRef.current) {
              return;
            }
            ensureOrMoveMarker(event.lngLat.lng, event.lngLat.lat);
            commitManualCoordinateSelection(event.lngLat.lat, event.lngLat.lng);
          });

          readinessCleanupRef.current?.();
          readinessCleanupRef.current = attachMapReadinessLifecycle({
            map,
            onStyleReady: () => {
              if (cancelled) {
                return;
              }
              styleReadyRef.current = true;
              setFailedKey(null);
              syncLayers(map, appliedThemeRef.current);
            },
            onBaseTilesReady: () => {
              if (cancelled) {
                return;
              }
              setFailedKey(null);
              setLoadedKey(`${reloadNonce}:${latestThemeRef.current}`);
            },
            onFailure: () => {
              if (cancelled) {
                return;
              }
              invalidateOpenFreeMapStyleCache(latestThemeRef.current);
              setFailedKey(`${reloadNonce}:${latestThemeRef.current}`);
            },
          });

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
                setFailedKey(`${reloadNonce}:${effectiveTheme}`);
              }
            });
          return;
        }

        finishMount(resolvedStyle);
      })
      .catch(() => {
        if (!cancelled) {
          setFailedKey(initKey);
        }
      });

    return () => {
      cancelled = true;
      readinessCleanupRef.current?.();
      readinessCleanupRef.current = null;
      resizeObserver?.disconnect();
      markerRef.current?.remove();
      markerRef.current = null;
      mapRef.current = null;
      styleReadyRef.current = false;
      activeMap?.remove();
    };
  }, [webglSupported, reloadNonce, commitManualCoordinateSelection, syncLayers]);

  // Switch light/dark map style seamlessly
  useEffect(() => {
    const map = mapRef.current;
    if (!map || appliedThemeRef.current === resolvedTheme) {
      return;
    }
    appliedThemeRef.current = resolvedTheme;
    styleReadyRef.current = false;
    const nextKey = `${reloadNonce}:${resolvedTheme}`;
    const switchSeq = themeSwitchSeqRef.current + 1;
    themeSwitchSeqRef.current = switchSeq;
    let cancelled = false;

    void resolveOpenFreeMapStyle(resolvedTheme)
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
            setFailedKey(null);
            syncLayers(map, resolvedTheme);
          },
          onBaseTilesReady: () => {
            if (cancelled || themeSwitchSeqRef.current !== switchSeq) {
              return;
            }
            setFailedKey(null);
            setLoadedKey(nextKey);
          },
          onFailure: () => {
            if (cancelled || themeSwitchSeqRef.current !== switchSeq) {
              return;
            }
            invalidateOpenFreeMapStyleCache(resolvedTheme);
            setFailedKey(nextKey);
          },
        });
        map.setStyle(resolvedStyle);
      })
      .catch(() => {
        if (!cancelled && themeSwitchSeqRef.current === switchSeq) {
          setFailedKey(nextKey);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [resolvedTheme, reloadNonce, syncLayers]);

  // Sync marker position and draggable state when external props change
  useEffect(() => {
    const map = mapRef.current;
    if (!map) {
      return;
    }
    if (!value) {
      markerRef.current?.remove();
      markerRef.current = null;
      return;
    }
    if (!markerRef.current) {
      const created = new maplibregl.Marker({
        draggable: !disabled,
        color: resolvedTheme === "dark" ? "#F87171" : "#DC2626",
      })
        .setLngLat([value.longitude, value.latitude])
        .addTo(map);
      created.on("dragend", () => {
        const pos = created.getLngLat();
        commitManualCoordinateSelection(pos.lat, pos.lng);
      });
      markerRef.current = created;
      return;
    }
    markerRef.current.setDraggable(!disabled);
    markerRef.current.setLngLat([value.longitude, value.latitude]);
  }, [value, disabled, resolvedTheme, commitManualCoordinateSelection]);

  // Sync GPS accuracy circle
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReadyRef.current) {
      return;
    }
    void map
      .getSource<maplibregl.GeoJSONSource>(SOURCE_ACCURACY)
      ?.setData(buildAccuracyCircleFeatureCollection(gpsReading));
  }, [gpsReading]);

  const activeKey = `${reloadNonce}:${resolvedTheme}`;
  const isLoaded = loadedKey === activeKey;
  const hasStyleError = failedKey === activeKey;

  const pinLat = value?.latitude ?? null;
  const pinLng = value?.longitude ?? null;
  const isInsideCoverage =
    pinLat !== null && pinLng !== null ? isPointWithinIndiaCoverage(pinLng, pinLat) : false;

  const handleApplyNumericCoordinates = () => {
    const parsedLat = Number.parseFloat(manualLatText);
    const parsedLng = Number.parseFloat(manualLngText);
    if (
      !Number.isFinite(parsedLat) ||
      !Number.isFinite(parsedLng) ||
      parsedLat < -90 ||
      parsedLat > 90 ||
      parsedLng < -180 ||
      parsedLng > 180
    ) {
      return;
    }
    commitManualCoordinateSelection(parsedLat, parsedLng);
    mapRef.current?.flyTo({ center: [parsedLng, parsedLat], zoom: 16, duration: 400 });
  };

  const handleResetIndiaView = () => {
    mapRef.current?.fitBounds(
      [
        [INDIA_OVERVIEW_BOUNDS.minLng, INDIA_OVERVIEW_BOUNDS.minLat],
        [INDIA_OVERVIEW_BOUNDS.maxLng, INDIA_OVERVIEW_BOUNDS.maxLat],
      ],
      {
        padding: 14,
        duration: 500,
      },
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="md"
          disabled={disabled || locationState.status === "locating"}
          onClick={() => {
            explicitLocateRequestedRef.current = true;
            requestLocation();
          }}
        >
          <LocateFixed className="h-4 w-4" aria-hidden="true" />
          <span>
            {locationState.status === "locating"
              ? t("map.controls.locating")
              : t("report.location.useMyLocation")}
          </span>
        </Button>

        <Button type="button" variant="secondary" size="md" onClick={handleResetIndiaView}>
          <MapPin className="h-4 w-4" aria-hidden="true" />
          <span>{t("report.location.resetIndiaView")}</span>
        </Button>
      </div>

      {locationState.status === "error" ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t(`map.location.errors.${locationState.reason}`)}</span>
        </div>
      ) : null}

      {webglSupported ? (
        <div className="relative w-full overflow-hidden rounded-[6px] border border-border bg-subtle/40">
          {hasStyleError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-2 border-b border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text"
            >
              <span>{t("map.errors.tilesUnavailable")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  invalidateOpenFreeMapStyleCache(resolvedTheme);
                  setFailedKey(null);
                  setLoadedKey(null);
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
              aria-label={t("report.location.mapAria")}
              className="h-[300px] w-full sm:h-[340px]"
            />

            {!isLoaded && !hasStyleError ? (
              <div className="pointer-events-none absolute bottom-3 left-3 rounded-[6px] border border-border bg-card/95 px-3 py-1.5">
                <LoadingIndicator label={t("map.loading.tiles")} />
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/40 p-4 text-xs">
          <p className="font-medium text-foreground">{t("report.location.webglFallbackNotice")}</p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              label={t("report.location.manualLatLabel")}
              inputMode="decimal"
              value={manualLatText}
              onChange={(e) => setManualLatText(e.target.value)}
              disabled={disabled}
            />
            <Input
              label={t("report.location.manualLngLabel")}
              inputMode="decimal"
              value={manualLngText}
              onChange={(e) => setManualLngText(e.target.value)}
              disabled={disabled}
            />
          </div>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={handleApplyNumericCoordinates}
            >
              <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("report.location.applyCoordinates")}</span>
            </Button>
          </div>
        </div>
      )}

      {webglSupported ? (
        <div className="flex flex-col gap-2.5 text-xs text-muted">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => mapRef.current?.zoomIn({ duration: 250 })}
                aria-label={t("map.controls.zoomIn")}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.controls.zoomIn")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => mapRef.current?.zoomOut({ duration: 250 })}
                aria-label={t("map.controls.zoomOut")}
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.controls.zoomOut")}</span>
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setShowManualInputs((prev) => !prev)}
              >
                <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {showManualInputs
                    ? t("offline.location.hideManualCoordinates")
                    : t("offline.location.manualCoordinatesToggle")}
                </span>
              </Button>
            </div>
            <span>{t("report.location.dragInstruction")}</span>
          </div>

          {!isOnline || hasStyleError || showManualInputs ? (
            <div className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/40 p-3.5 text-xs text-foreground">
              {!isOnline || hasStyleError ? (
                <p className="text-pending-text">
                  {t("offline.location.offlineCoordinatesNotice")}
                </p>
              ) : null}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Input
                  label={t("report.location.manualLatLabel")}
                  inputMode="decimal"
                  value={manualLatText}
                  onChange={(e) => setManualLatText(e.target.value)}
                  disabled={disabled}
                />
                <Input
                  label={t("report.location.manualLngLabel")}
                  inputMode="decimal"
                  value={manualLngText}
                  onChange={(e) => setManualLngText(e.target.value)}
                  disabled={disabled}
                />
              </div>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={disabled}
                  onClick={handleApplyNumericCoordinates}
                >
                  <Crosshair className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("report.location.applyCoordinates")}</span>
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {value ? (
        <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-card p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <StatusIndicator
                variant={isInsideCoverage ? "verified_repair" : "hazard"}
                label={
                  isInsideCoverage
                    ? t("report.location.insideIndiaBadge")
                    : t("report.location.outsideIndiaBadge")
                }
              />
              <StatusIndicator
                variant="neutral"
                label={t(`report.location.sources.${value.locationSource}`)}
              />
            </div>
            <span className="font-mono text-foreground tabular-nums">
              {formatCoordinates(value.latitude, value.longitude)}
            </span>
          </div>

          {value.gpsAccuracyMeters !== null ? (
            <p className="text-muted">
              {t("report.location.accuracySummary", {
                meters: Math.round(value.gpsAccuracyMeters),
              })}
            </p>
          ) : null}

          {value.gpsAccuracyMeters !== null &&
          value.gpsAccuracyMeters > LOW_ACCURACY_THRESHOLD_METERS ? (
            <p className="font-medium text-pending-text">
              {t("report.location.lowAccuracyWarning", {
                meters: Math.round(value.gpsAccuracyMeters),
              })}
            </p>
          ) : null}

          {!isInsideCoverage ? (
            <p role="alert" className="font-medium text-hazard-text">
              {t("report.location.outsideIndiaError")}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="rounded-[6px] border border-border bg-subtle/40 px-3 py-2 text-xs text-muted">
          {t("report.location.unselectedPrompt")}
        </p>
      )}
    </div>
  );
}
