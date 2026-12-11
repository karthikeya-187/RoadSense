import { AlertCircle, MapPin, ShieldAlert } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import { FALLBACK_CATEGORY_TRANSLATION_KEYS } from "@/features/map/config/mapConfig";
import type { MapQueryErrorType } from "@/features/map/services/mapService";
import type {
  HazardCategoryRow,
  HazardMapDataStatus,
  PublishedHazardMapRecord,
} from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";

interface HazardListPanelProps {
  hazards: readonly PublishedHazardMapRecord[];
  categories: readonly HazardCategoryRow[];
  selectedHazardId: string | null;
  dataStatus: HazardMapDataStatus;
  errorType: MapQueryErrorType | null;
  hasActiveFilters: boolean;
  onSelectHazard: (hazard: PublishedHazardMapRecord) => void;
  onRetry: () => void;
  onClearFilters: () => void;
}

export function HazardListPanel({
  hazards,
  categories,
  selectedHazardId,
  dataStatus,
  errorType,
  hasActiveFilters,
  onSelectHazard,
  onRetry,
  onClearFilters,
}: HazardListPanelProps) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("map.list.title")}</CardTitle>
        <CardDescription>{t("map.list.subtitle")}</CardDescription>
      </CardHeader>
      <CardContent>
        {dataStatus === "loading" && hazards.length === 0 ? (
          <div className="py-4">
            <LoadingIndicator label={t("map.loading.hazards")} />
          </div>
        ) : dataStatus === "error" ? (
          <ErrorState
            title={t("map.errors.databaseTitle")}
            description={
              errorType === "config" ? t("map.errors.configMissing") : t("map.errors.databaseBody")
            }
            action={
              <Button variant="outline" size="sm" onClick={onRetry}>
                {t("map.controls.retryQuery")}
              </Button>
            }
          />
        ) : hazards.length === 0 ? (
          <EmptyState
            icon={<ShieldAlert className="h-5 w-5" aria-hidden="true" />}
            title={hasActiveFilters ? t("map.empty.filteredTitle") : t("map.empty.unfilteredTitle")}
            description={
              hasActiveFilters ? t("map.empty.filteredBody") : t("map.empty.unfilteredBody")
            }
            action={
              hasActiveFilters ? (
                <Button variant="outline" size="sm" onClick={onClearFilters}>
                  {t("map.filters.clear")}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <ul className="max-h-[340px] divide-y divide-border overflow-y-auto border-y border-border">
            {hazards.map((hazard) => {
              const matchedCategory = categories.find((c) => c.id === hazard.categoryId);
              const categoryLabel = matchedCategory
                ? isTelugu
                  ? matchedCategory.name_te
                  : matchedCategory.name_en
                : t(
                    FALLBACK_CATEGORY_TRANSLATION_KEYS[hazard.categoryCode] ??
                      "map.details.unknownCategory",
                  );
              const isSelected = hazard.id === selectedHazardId;

              return (
                <li key={hazard.id}>
                  <button
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => onSelectHazard(hazard)}
                    className={`flex w-full cursor-pointer flex-col gap-2 border-l-2 px-3 py-3 text-left transition-colors ${
                      isSelected
                        ? "border-l-primary bg-subtle"
                        : "border-l-transparent bg-transparent hover:bg-subtle/60"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-foreground">{categoryLabel}</span>
                      <HazardStatusBadge status={hazard.lifecycleStatus} />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted">
                      <span className="inline-flex items-center gap-1 font-mono">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
                        <span>{formatCoordinates(hazard.latitude, hazard.longitude)}</span>
                      </span>
                      <span>
                        {t("map.list.confirmationsCount", {
                          count: hazard.independentConfirmationCount,
                        })}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="mt-4 flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 p-2.5 text-xs leading-relaxed text-muted">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{t("map.notices.absenceNotSafe")}</span>
        </div>
      </CardContent>
    </Card>
  );
}
