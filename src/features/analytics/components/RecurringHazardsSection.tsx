import { ArrowLeft, ArrowRight, ExternalLink, Info, MapPin, Repeat } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { RECURRING_PAGE_SIZE } from "@/features/analytics/services/analyticsService";
import type { RecurringHazardInsightRow } from "@/features/analytics/types";
import {
  formatAnalyticsTimestamp,
  resolveCategoryLabel,
} from "@/features/analytics/utils/formatters";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import { formatCoordinates } from "@/features/map/utils/geo";

interface RecurringHazardsSectionProps {
  items: readonly RecurringHazardInsightRow[];
  totalCount: number;
  offset: number;
  isLoading: boolean;
  onPageChange: (nextOffset: number) => void;
}

export function RecurringHazardsSection({
  items,
  totalCount,
  offset,
  isLoading,
  onPageChange,
}: RecurringHazardsSectionProps) {
  const { t, i18n } = useTranslation("common");
  const language = i18n.resolvedLanguage ?? "en";

  const hasPrevious = offset > 0;
  const hasNext = offset + items.length < totalCount;

  return (
    <section aria-labelledby="analytics-recurring-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="analytics-recurring-heading" className="text-lg font-semibold text-foreground">
          {t("analytics.recurring.sectionTitle")}
        </h2>
        <p className="text-xs text-muted">
          {t("analytics.recurring.totalShowing", { shown: items.length, total: totalCount })}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Repeat className="h-4 w-4 text-hazard-text" aria-hidden="true" />
            <span>{t("analytics.recurring.cardTitle")}</span>
          </CardTitle>
          <CardDescription>{t("analytics.recurring.cardDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-start gap-2 rounded-[6px] border border-info-border bg-info-bg/50 p-3 text-xs text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{t("analytics.recurring.methodologyNotice")}</span>
          </div>

          {items.length === 0 ? (
            <EmptyState
              icon={<Repeat className="h-5 w-5" aria-hidden="true" />}
              title={t("analytics.emptyStates.recurringHazardsTitle")}
              description={t("analytics.emptyStates.recurringHazardsDescription")}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {items.map((row) => {
                const categoryLabel = resolveCategoryLabel(
                  row.categoryCode,
                  row.categoryNameEn,
                  row.categoryNameTe,
                  language,
                  t,
                );
                const formattedResolutions =
                  row.previousResolutionDates.length > 0
                    ? row.previousResolutionDates
                        .map((iso) => formatAnalyticsTimestamp(iso, language))
                        .join(" | ")
                    : t("analytics.recurring.noResolutionDates");

                return (
                  <article
                    key={row.hazardId}
                    className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/20 p-4 text-sm"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-foreground">
                            {categoryLabel}
                          </h3>
                          <span className="rounded-[4px] border border-hazard-border bg-hazard-bg px-2 py-0.5 text-xs font-semibold text-hazard-text">
                            {t("analytics.recurring.episodesBadge", {
                              reopens: row.reopenCount,
                              episode: row.currentLifecycleEpisode,
                            })}
                          </span>
                        </div>
                        <p className="flex items-center gap-1.5 font-mono text-xs text-muted">
                          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>{formatCoordinates(row.latitude, row.longitude)}</span>
                          {row.locationAccuracyMeters !== null ? (
                            <span>({Math.round(row.locationAccuracyMeters)}m)</span>
                          ) : null}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <HazardStatusBadge status={row.lifecycleStatus} />
                        <Button asChild variant="outline" size="sm">
                          <Link to={`/hazards/${row.hazardId}`}>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("analytics.actions.viewHazard")}</span>
                          </Link>
                        </Button>
                      </div>
                    </div>

                    <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                      <div className="rounded-[6px] border border-border bg-card p-2.5">
                        <dt className="font-medium text-muted">
                          {t("analytics.recurring.previousResolutionLabel")}
                        </dt>
                        <dd className="mt-1 text-foreground">{formattedResolutions}</dd>
                      </div>
                      <div className="rounded-[6px] border border-border bg-card p-2.5">
                        <dt className="font-medium text-muted">
                          {t("analytics.recurring.latestRecurrenceLabel")}
                        </dt>
                        <dd className="mt-1 text-foreground">
                          {formatAnalyticsTimestamp(
                            row.latestReopenedAt ?? row.lastObservedAt,
                            language,
                          )}
                        </dd>
                      </div>
                    </dl>
                  </article>
                );
              })}

              {hasPrevious || hasNext ? (
                <div className="flex items-center justify-between gap-2 pt-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!hasPrevious || isLoading}
                    onClick={() => onPageChange(Math.max(0, offset - RECURRING_PAGE_SIZE))}
                  >
                    <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t("analytics.recurring.previousPage")}</span>
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!hasNext || isLoading}
                    onClick={() => onPageChange(offset + RECURRING_PAGE_SIZE)}
                  >
                    <span>{t("analytics.recurring.nextPage")}</span>
                    <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              ) : null}
            </div>
          )}
        </CardContent>
      </Card>
    </section>
  );
}
