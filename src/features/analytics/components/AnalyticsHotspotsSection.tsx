import { ExternalLink, MapPin } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { HotspotMapCanvas } from "@/features/analytics/components/HotspotMapCanvas";
import type { AnalyticsHotspotCell } from "@/features/analytics/types";
import {
  formatAnalyticsTimestamp,
  resolveCategoryLabel,
} from "@/features/analytics/utils/formatters";
import { formatCoordinates } from "@/features/map/utils/geo";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/cn";

interface AnalyticsHotspotsSectionProps {
  hotspots: readonly AnalyticsHotspotCell[];
}

export function AnalyticsHotspotsSection({ hotspots }: AnalyticsHotspotsSectionProps) {
  const { t, i18n } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const language = i18n.resolvedLanguage ?? "en";
  const [selectedCellKey, setSelectedCellKey] = useState<string | null>(null);

  const activeCellKey =
    selectedCellKey && hotspots.some((cell) => cell.cellKey === selectedCellKey)
      ? selectedCellKey
      : (hotspots[0]?.cellKey ?? null);

  return (
    <section
      aria-labelledby="analytics-hotspots-heading"
      className="flex flex-col gap-4 border-t border-border pt-6"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2
            id="analytics-hotspots-heading"
            className="flex items-center gap-2 text-lg font-semibold text-foreground"
          >
            <MapPin className="h-4 w-4 text-accent" aria-hidden="true" />
            <span>{t("analytics.hotspots.sectionTitle")}</span>
          </h2>
          <p className="mt-1 text-xs text-muted">{t("analytics.hotspots.cardDescription")}</p>
        </div>
        <p className="text-xs text-muted">{t("analytics.hotspots.sectionSubtitle")}</p>
      </div>

      {hotspots.length === 0 ? (
        <EmptyState
          icon={<MapPin className="h-5 w-5" aria-hidden="true" />}
          title={t("analytics.emptyStates.hotspotsTitle")}
          description={t("analytics.emptyStates.filteredDescription")}
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="flex flex-col gap-3 lg:col-span-7">
            <HotspotMapCanvas
              themeMode={resolvedTheme}
              hotspots={hotspots}
              selectedCellKey={activeCellKey}
              onSelectCell={(key) => setSelectedCellKey(key)}
            />
            <div className="flex flex-wrap items-center gap-4 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-[2px] bg-primary"
                  aria-hidden="true"
                />
                <span>{t("analytics.hotspots.legendSingle")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-[2px] bg-pending"
                  aria-hidden="true"
                />
                <span>{t("analytics.hotspots.legendDense")}</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-2.5 w-2.5 rounded-[2px] bg-hazard"
                  aria-hidden="true"
                />
                <span>{t("analytics.hotspots.legendRecurring")}</span>
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-2.5 lg:col-span-5">
            <p className="text-xs font-medium text-muted">
              {t("analytics.hotspots.listHeading", { count: hotspots.length })}
            </p>
            <ul className="max-h-[380px] divide-y divide-border overflow-y-auto border-y border-border">
              {hotspots.map((cell) => {
                const isSelected = activeCellKey === cell.cellKey;
                const categoryLabel = resolveCategoryLabel(
                  cell.topCategoryCode,
                  cell.topCategoryNameEn,
                  cell.topCategoryNameTe,
                  language,
                  t,
                );
                return (
                  <li
                    key={cell.cellKey}
                    className={cn(
                      "flex flex-col gap-2 border-l-2 px-3 py-3 text-xs transition-colors",
                      isSelected
                        ? "border-l-primary bg-subtle"
                        : "border-l-transparent bg-transparent hover:bg-subtle/50",
                    )}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedCellKey(cell.cellKey)}
                        className="cursor-pointer text-left font-mono font-semibold text-foreground hover:text-accent"
                      >
                        {formatCoordinates(cell.centerLatitude, cell.centerLongitude)}
                      </button>
                      <span className="font-semibold text-foreground tabular-nums">
                        {t("analytics.hotspots.hazardBadge", { count: cell.hazardCount })}
                      </span>
                    </div>

                    <p className="text-muted">
                      {t("analytics.hotspots.cellBreakdown", {
                        category: categoryLabel,
                        active: cell.activeCount + cell.disputedCount,
                        resolved: cell.resolvedCount,
                        recurring: cell.recurringCount,
                      })}
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                      <span className="text-muted">
                        {t("analytics.hotspots.lastObserved", {
                          date: formatAnalyticsTimestamp(cell.latestObservedAt, language),
                        })}
                      </span>
                      <Button asChild variant="outline" size="sm">
                        <Link to={`/hazards/${cell.representativeHazardId}`}>
                          <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("analytics.actions.viewHazard")}</span>
                        </Link>
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
