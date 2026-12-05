import { ExternalLink, MapPin } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { HotspotMapCanvas } from "@/features/analytics/components/HotspotMapCanvas";
import type { AnalyticsHotspotCell } from "@/features/analytics/types";
import {
  formatAnalyticsTimestamp,
  resolveCategoryLabel,
} from "@/features/analytics/utils/formatters";
import type { PilotCoverageMetadata } from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/cn";

interface AnalyticsHotspotsSectionProps {
  hotspots: readonly AnalyticsHotspotCell[];
  pilotMetadata: PilotCoverageMetadata | null;
}

export function AnalyticsHotspotsSection({
  hotspots,
  pilotMetadata,
}: AnalyticsHotspotsSectionProps) {
  const { t, i18n } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const language = i18n.resolvedLanguage ?? "en";
  const [selectedCellKey, setSelectedCellKey] = useState<string | null>(null);

  const activeCellKey =
    selectedCellKey && hotspots.some((cell) => cell.cellKey === selectedCellKey)
      ? selectedCellKey
      : (hotspots[0]?.cellKey ?? null);

  return (
    <section aria-labelledby="analytics-hotspots-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="analytics-hotspots-heading" className="text-lg font-semibold text-foreground">
          {t("analytics.hotspots.sectionTitle")}
        </h2>
        <p className="text-xs text-muted">{t("analytics.hotspots.sectionSubtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MapPin className="h-4 w-4 text-primary" aria-hidden="true" />
            <span>{t("analytics.hotspots.cardTitle")}</span>
          </CardTitle>
          <CardDescription>{t("analytics.hotspots.cardDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          {hotspots.length === 0 ? (
            <EmptyState
              icon={<MapPin className="h-5 w-5" aria-hidden="true" />}
              title={t("analytics.emptyStates.hotspotsTitle")}
              description={t("analytics.emptyStates.filteredDescription")}
            />
          ) : (
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <div className="flex flex-col gap-2.5 lg:col-span-7">
                <HotspotMapCanvas
                  themeMode={resolvedTheme}
                  hotspots={hotspots}
                  selectedCellKey={activeCellKey}
                  pilotMetadata={pilotMetadata}
                  onSelectCell={(key) => setSelectedCellKey(key)}
                />
                <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full bg-primary"
                      aria-hidden="true"
                    />
                    <span>{t("analytics.hotspots.legendSingle")}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full bg-pending"
                      aria-hidden="true"
                    />
                    <span>{t("analytics.hotspots.legendDense")}</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full bg-hazard"
                      aria-hidden="true"
                    />
                    <span>{t("analytics.hotspots.legendRecurring")}</span>
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-2.5 lg:col-span-5">
                <p className="text-xs font-semibold text-muted">
                  {t("analytics.hotspots.listHeading", { count: hotspots.length })}
                </p>
                <ul className="flex max-h-[360px] flex-col gap-2 overflow-y-auto pr-1">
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
                          "flex flex-col gap-2 rounded-[6px] border p-3 text-xs transition-colors",
                          isSelected
                            ? "border-primary bg-subtle/60"
                            : "border-border bg-card hover:bg-subtle/30",
                        )}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setSelectedCellKey(cell.cellKey)}
                            className="text-left font-mono font-semibold text-foreground hover:text-primary"
                          >
                            {formatCoordinates(cell.centerLatitude, cell.centerLongitude)}
                          </button>
                          <span className="rounded-[4px] border border-border bg-subtle px-2 py-0.5 font-semibold text-foreground">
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
        </CardContent>
      </Card>
    </section>
  );
}
