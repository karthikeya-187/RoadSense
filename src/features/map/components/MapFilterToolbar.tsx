import { LocateFixed, MapPin, RefreshCw, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { Select, type SelectOption } from "@/components/ui/Select";
import { HAZARD_STATUS_VISUALS, PUBLIC_HAZARD_STATUSES } from "@/features/map/config/mapConfig";
import type {
  GeolocationState,
  HazardCategoryRow,
  HazardMapFilters,
  PublicHazardLifecycleStatus,
} from "@/features/map/types";

interface MapFilterToolbarProps {
  categories: readonly HazardCategoryRow[];
  filters: HazardMapFilters;
  hasActiveFilters: boolean;
  isFetching: boolean;
  locationState: GeolocationState;
  loadedCount: number;
  totalMatching: number;
  isTruncated: boolean;
  onCategoryChange: (categoryId: string) => void;
  onStatusChange: (status: "all" | PublicHazardLifecycleStatus) => void;
  onClearFilters: () => void;
  onRefresh: () => void;
  onReturnToNellore: () => void;
  onLocateMe: () => void;
  onClearLocation: () => void;
}

export function MapFilterToolbar({
  categories,
  filters,
  hasActiveFilters,
  isFetching,
  locationState,
  loadedCount,
  totalMatching,
  isTruncated,
  onCategoryChange,
  onStatusChange,
  onClearFilters,
  onRefresh,
  onReturnToNellore,
  onLocateMe,
  onClearLocation,
}: MapFilterToolbarProps) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";

  const categoryOptions: SelectOption[] = [
    { value: "all", label: t("map.filters.allCategories") },
    ...categories.map((cat) => ({
      value: cat.id,
      label: isTelugu ? cat.name_te : cat.name_en,
    })),
  ];

  const statusOptions: SelectOption[] = [
    { value: "all", label: t("map.filters.allStatuses") },
    ...PUBLIC_HAZARD_STATUSES.map((status) => ({
      value: status,
      label: t(HAZARD_STATUS_VISUALS[status].translationKey),
    })),
  ];

  return (
    <section
      aria-label={t("map.filters.sectionAria")}
      className="flex flex-col gap-2.5 rounded-[6px] border border-border bg-card p-3 sm:p-3.5"
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
        <div className="lg:col-span-3">
          <Select
            label={t("map.filters.categoryLabel")}
            value={filters.categoryId}
            onChange={(e) => onCategoryChange(e.target.value)}
            options={categoryOptions}
          />
        </div>

        <div className="lg:col-span-3">
          <Select
            label={t("map.filters.statusLabel")}
            value={filters.lifecycleStatus}
            onChange={(e) => onStatusChange(e.target.value as "all" | PublicHazardLifecycleStatus)}
            options={statusOptions}
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-6 lg:justify-end">
          <Button
            variant="outline"
            size="md"
            onClick={onLocateMe}
            disabled={locationState.status === "locating"}
          >
            <LocateFixed className="h-4 w-4" aria-hidden="true" />
            <span>
              {locationState.status === "locating"
                ? t("map.controls.locating")
                : t("map.controls.locateMe")}
            </span>
          </Button>

          {locationState.status === "granted" ? (
            <Button
              variant="ghost"
              size="md"
              onClick={onClearLocation}
              aria-label={t("map.controls.clearLocationAria")}
            >
              <X className="h-4 w-4" aria-hidden="true" />
              <span>{t("map.controls.clearLocation")}</span>
            </Button>
          ) : null}

          <Button variant="outline" size="md" onClick={onReturnToNellore}>
            <MapPin className="h-4 w-4" aria-hidden="true" />
            <span>{t("map.controls.returnToNellore")}</span>
          </Button>

          <Button variant="secondary" size="md" onClick={onRefresh} disabled={isFetching}>
            <RefreshCw
              className={`h-4 w-4 ${isFetching ? "animate-spin" : ""}`}
              aria-hidden="true"
            />
            <span>{t("map.controls.refresh")}</span>
          </Button>

          {hasActiveFilters ? (
            <Button variant="ghost" size="md" onClick={onClearFilters}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>{t("map.filters.clear")}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5 text-xs text-muted">
        <p aria-live="polite">
          {t("map.stats.loadedInView", {
            loaded: loadedCount,
            total: totalMatching,
          })}
        </p>
        {isTruncated ? (
          <p className="font-medium text-pending-text">
            {t("map.stats.truncatedWarning", {
              loaded: loadedCount,
              total: totalMatching,
            })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
