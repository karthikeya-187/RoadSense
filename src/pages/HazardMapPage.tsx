import { AlertTriangle, Compass, Info, MapPin, Minus, Plus } from "lucide-react";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { HazardDetailsPanel } from "@/features/map/components/HazardDetailsPanel";
import { HazardListPanel } from "@/features/map/components/HazardListPanel";
import {
  HazardMapCanvas,
  type HazardMapController,
} from "@/features/map/components/HazardMapCanvas";
import { MapFilterToolbar } from "@/features/map/components/MapFilterToolbar";
import { MapLegendPanel } from "@/features/map/components/MapLegendPanel";
import { useBrowserGeolocation } from "@/features/map/hooks/useBrowserGeolocation";
import { useHazardMapData } from "@/features/map/hooks/useHazardMapData";
import type { BrowserLocationReading, PublishedHazardMapRecord } from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";
import { useTheme } from "@/hooks/useTheme";

export function HazardMapPage() {
  const { t } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const mapControllerRef = useRef<HazardMapController | null>(null);

  const {
    categories,
    pilotMetadata,
    filters,
    hasActiveFilters,
    hazards,
    totalMatching,
    isTruncated,
    dataStatus,
    errorType,
    selectedHazard,
    selectedHazardId,
    setSelectedHazardId,
    handleViewportBoundsChange,
    setCategoryFilter,
    setStatusFilter,
    clearFilters,
    refreshHazards,
  } = useHazardMapData();

  const handleLocated = useCallback((reading: BrowserLocationReading) => {
    mapControllerRef.current?.flyToCoordinates(reading.longitude, reading.latitude, 14);
  }, []);

  const { locationState, requestLocation, clearLocation } = useBrowserGeolocation(handleLocated, {
    autoLocateIfGranted: true,
  });

  const handleResetIndiaView = useCallback(() => {
    mapControllerRef.current?.flyToIndia();
  }, []);

  const handleSelectListHazard = useCallback(
    (hazard: PublishedHazardMapRecord) => {
      setSelectedHazardId(hazard.id);
      mapControllerRef.current?.flyToCoordinates(hazard.longitude, hazard.latitude, 16);
    },
    [setSelectedHazardId],
  );

  const userLocation = locationState.status === "granted" ? locationState.reading : null;

  return (
    <PageContainer variant="wide" className="gap-4 sm:gap-5">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("map.header.badge")} />}
        title={t("map.header.title")}
        description={t("map.header.description")}
        actions={
          <Button asChild variant="primary" size="sm">
            <Link to={ROUTE_PATHS.report}>
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              <span>{t("map.header.reportCta")}</span>
            </Link>
          </Button>
        }
      />

      <MapFilterToolbar
        categories={categories}
        filters={filters}
        hasActiveFilters={hasActiveFilters}
        isFetching={dataStatus === "loading"}
        locationState={locationState}
        loadedCount={hazards.length}
        totalMatching={totalMatching}
        isTruncated={isTruncated}
        onCategoryChange={setCategoryFilter}
        onStatusChange={setStatusFilter}
        onClearFilters={clearFilters}
        onRefresh={refreshHazards}
        onResetIndiaView={handleResetIndiaView}
        onLocateMe={requestLocation}
        onClearLocation={clearLocation}
      />

      {locationState.status === "error" ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs text-pending-text"
        >
          <span className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t(`map.location.errors.${locationState.reason}`)}</span>
          </span>
          <Button variant="outline" size="sm" onClick={handleResetIndiaView}>
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("map.controls.resetIndiaView")}</span>
          </Button>
        </div>
      ) : null}

      {locationState.status === "granted" ? (
        <div
          role="status"
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-info-border bg-info-bg px-3.5 py-2.5 text-xs text-info-text"
        >
          <div className="flex flex-col gap-1">
            <span className="flex items-center gap-1.5 font-medium">
              <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                {locationState.reading.accuracyMeters !== null
                  ? t("map.location.activeSummary", {
                      coords: formatCoordinates(
                        locationState.reading.latitude,
                        locationState.reading.longitude,
                      ),
                      accuracy: Math.round(locationState.reading.accuracyMeters),
                    })
                  : t("map.location.activeSummaryNoAccuracy", {
                      coords: formatCoordinates(
                        locationState.reading.latitude,
                        locationState.reading.longitude,
                      ),
                    })}
              </span>
            </span>
            {locationState.reading.isLowAccuracy ? (
              <span>{t("map.location.lowAccuracyWarning")}</span>
            ) : null}
            {!locationState.reading.withinIndiaCoverage ? (
              <span>{t("map.location.outsideIndiaNotice")}</span>
            ) : null}
            <span>{t("map.location.privacyNote")}</span>
          </div>
          <Button variant="outline" size="sm" onClick={handleResetIndiaView}>
            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("map.controls.resetIndiaView")}</span>
          </Button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-12">
        <div className="flex flex-col gap-3 xl:col-span-8">
          <HazardMapCanvas
            themeMode={resolvedTheme}
            hazards={hazards}
            selectedHazardId={selectedHazardId}
            userLocation={userLocation}
            isFetchingHazards={dataStatus === "loading"}
            onBoundsChange={handleViewportBoundsChange}
            onSelectHazard={setSelectedHazardId}
            controllerRef={mapControllerRef}
          />

          <div
            aria-label={t("map.controls.accessibleControlsAria")}
            className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card px-3 py-2 text-xs text-muted"
          >
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => mapControllerRef.current?.zoomIn()}
                aria-label={t("map.controls.zoomIn")}
              >
                <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.controls.zoomIn")}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => mapControllerRef.current?.zoomOut()}
                aria-label={t("map.controls.zoomOut")}
              >
                <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.controls.zoomOut")}</span>
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => mapControllerRef.current?.resetOrientation()}
                aria-label={t("map.controls.resetOrientation")}
              >
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.controls.resetOrientation")}</span>
              </Button>
            </div>
            <span>{t("map.notices.cameraReferenceOnly")}</span>
          </div>
        </div>

        <aside
          aria-label={t("map.sidebar.ariaLabel")}
          className="flex flex-col gap-4 xl:col-span-4"
        >
          <HazardDetailsPanel hazard={selectedHazard} categories={categories} />
          <HazardListPanel
            hazards={hazards}
            categories={categories}
            selectedHazardId={selectedHazardId}
            dataStatus={dataStatus}
            errorType={errorType}
            hasActiveFilters={hasActiveFilters}
            onSelectHazard={handleSelectListHazard}
            onRetry={refreshHazards}
            onClearFilters={clearFilters}
          />
          <MapLegendPanel pilotMetadata={pilotMetadata} />
        </aside>
      </div>
    </PageContainer>
  );
}
