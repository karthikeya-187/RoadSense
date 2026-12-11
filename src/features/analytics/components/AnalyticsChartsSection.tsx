import { BarChart3, Layers, Repeat, TrendingUp, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { EmptyState } from "@/components/ui/EmptyState";
import type {
  AnalyticsCategoryBreakdownRow,
  AnalyticsOverviewMetrics,
  AnalyticsTrendPoint,
} from "@/features/analytics/types";
import {
  formatAnalyticsBucketDate,
  resolveCategoryLabel,
} from "@/features/analytics/utils/formatters";
import { useTheme } from "@/hooks/useTheme";

interface AnalyticsChartsSectionProps {
  overview: AnalyticsOverviewMetrics;
  categoryBreakdown: readonly AnalyticsCategoryBreakdownRow[];
  trends: readonly AnalyticsTrendPoint[];
}

interface CustomTooltipPayloadItem {
  name?: string | number;
  value?: number | string | null;
  color?: string;
}

interface ChartTooltipProps {
  active?: boolean;
  label?: string | number;
  payload?: readonly CustomTooltipPayloadItem[];
}

function AnalyticsChartTooltip({ active, label, payload }: ChartTooltipProps) {
  if (!active || !payload || payload.length === 0) {
    return null;
  }

  return (
    <div className="rounded-[6px] border border-border-strong bg-card px-3 py-2 text-xs text-foreground">
      {label !== undefined && label !== "" ? (
        <p className="mb-1.5 font-semibold text-foreground">{String(label)}</p>
      ) : null}
      <ul className="flex flex-col gap-1">
        {payload.map((entry, idx) => (
          <li key={`${String(entry.name)}-${idx}`} className="flex items-center gap-2">
            <span
              className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px]"
              style={{ backgroundColor: entry.color ?? "#FF681F" }}
              aria-hidden="true"
            />
            <span className="text-muted">{String(entry.name ?? "")}:</span>
            <span className="font-semibold text-foreground">{String(entry.value ?? 0)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function AnalyticsChartsSection({
  overview,
  categoryBreakdown,
  trends,
}: AnalyticsChartsSectionProps) {
  const { t, i18n } = useTranslation("common");
  const { resolvedTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const language = i18n.resolvedLanguage ?? "en";

  const palette = {
    grid: isDark ? "#26262E" : "#E4E4E7",
    axis: isDark ? "#A1A1AA" : "#52525B",
    primary: isDark ? "#FF681F" : "#E0520F",
    hazard: isDark ? "#F87171" : "#DC2626",
    reopened: isDark ? "#FCA5A5" : "#B91C1C",
    pending: isDark ? "#FBBF24" : "#D97706",
    info: isDark ? "#F2EFE8" : "#18181B",
    verified: isDark ? "#4ADE80" : "#15803D",
    slate: isDark ? "#71717A" : "#71717A",
  };

  const hasPublishedHazards = overview.totalPublishedHazards > 0;
  const hasReportingTrends = trends.some(
    (p) => p.publishedHazardsCount > 0 || p.publishedReportsCount > 0,
  );
  const hasRepairTrends = trends.some(
    (p) => p.repairClaimsSubmittedCount > 0 || p.communityResolvedCount > 0,
  );
  const recurringCategories = categoryBreakdown.filter(
    (c) => c.recurringHazards > 0 || c.totalReopenEpisodes > 0,
  );

  const categoryChartData = categoryBreakdown.map((row) => ({
    label: resolveCategoryLabel(
      row.categoryCode,
      row.categoryNameEn,
      row.categoryNameTe,
      language,
      t,
    ),
    total: row.totalHazards,
    activeAndDisputed: row.activeHazards + row.disputedHazards,
    resolved: row.resolvedHazards,
  }));

  const trendChartData = trends.map((point) => ({
    dateLabel: formatAnalyticsBucketDate(point.bucketDate, point.bucketGranularity, language),
    publishedHazards: point.publishedHazardsCount,
    publishedReports: point.publishedReportsCount,
    repairClaims: point.repairClaimsSubmittedCount,
    communityResolved: point.communityResolvedCount,
  }));

  const activeVsResolvedData = [
    {
      label: t("analytics.charts.statusBuckets.activeOpen"),
      count: overview.activeOpenHazards,
      color: palette.hazard,
    },
    {
      label: t("analytics.charts.statusBuckets.disputed"),
      count: overview.disputedHazards,
      color: palette.pending,
    },
    {
      label: t("analytics.charts.statusBuckets.repairReported"),
      count: overview.repairReportedHazards,
      color: palette.info,
    },
    {
      label: t("analytics.charts.statusBuckets.communityResolved"),
      count: overview.communityResolvedHazards,
      color: palette.verified,
    },
    {
      label: t("analytics.charts.statusBuckets.stale"),
      count: overview.staleHazards,
      color: palette.slate,
    },
  ];

  const recurringCategoryChartData = recurringCategories.map((row) => ({
    label: resolveCategoryLabel(
      row.categoryCode,
      row.categoryNameEn,
      row.categoryNameTe,
      language,
      t,
    ),
    recurringHazards: row.recurringHazards,
    reopenEpisodes: row.totalReopenEpisodes,
  }));

  return (
    <section aria-labelledby="analytics-charts-heading" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="analytics-charts-heading" className="text-lg font-semibold text-foreground">
          {t("analytics.charts.sectionTitle")}
        </h2>
        <p className="text-xs text-muted">{t("analytics.charts.sectionSubtitle")}</p>
      </div>

      <div className="grid grid-cols-1 gap-8 xl:grid-cols-2">
        {/* 1. Hazard category distribution */}
        <section className="flex flex-col gap-4 border-t border-border pt-5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <BarChart3 className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>{t("analytics.charts.categoryDistribution.title")}</span>
            </h3>
            <p className="mt-1 text-xs text-muted">
              {t("analytics.charts.categoryDistribution.description")}
            </p>
          </div>
          <div>
            {hasPublishedHazards ? (
              <div className="h-[270px] w-full">
                <ResponsiveContainer
                  width="100%"
                  height={270}
                  minWidth={0}
                  initialDimension={{ width: 520, height: 270 }}
                >
                  <BarChart
                    data={categoryChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 20 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} />
                    <XAxis
                      dataKey="label"
                      tick={{ fill: palette.axis, fontSize: 11 }}
                      interval={0}
                      angle={-15}
                      textAnchor="end"
                      height={48}
                    />
                    <YAxis allowDecimals={false} tick={{ fill: palette.axis, fontSize: 11 }} />
                    <Tooltip content={<AnalyticsChartTooltip />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar
                      dataKey="total"
                      name={t("analytics.charts.series.totalHazards")}
                      fill={palette.primary}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="resolved"
                      name={t("analytics.charts.series.communityResolved")}
                      fill={palette.verified}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={<BarChart3 className="h-5 w-5" aria-hidden="true" />}
                title={t("analytics.emptyStates.categoryTitle")}
                description={t("analytics.emptyStates.filteredDescription")}
              />
            )}
          </div>
        </section>

        {/* 2. Reporting trends over time */}
        <section className="flex flex-col gap-4 border-t border-border pt-5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <TrendingUp className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>{t("analytics.charts.reportingTrends.title")}</span>
            </h3>
            <p className="mt-1 text-xs text-muted">
              {t("analytics.charts.reportingTrends.description")}
            </p>
          </div>
          <div>
            {hasReportingTrends ? (
              <div className="h-[270px] w-full">
                <ResponsiveContainer
                  width="100%"
                  height={270}
                  minWidth={0}
                  initialDimension={{ width: 520, height: 270 }}
                >
                  <LineChart
                    data={trendChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 12 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} />
                    <XAxis dataKey="dateLabel" tick={{ fill: palette.axis, fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fill: palette.axis, fontSize: 11 }} />
                    <Tooltip content={<AnalyticsChartTooltip />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Line
                      type="monotone"
                      dataKey="publishedHazards"
                      name={t("analytics.charts.series.publishedHazards")}
                      stroke={palette.primary}
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      isAnimationActive={false}
                    />
                    <Line
                      type="monotone"
                      dataKey="publishedReports"
                      name={t("analytics.charts.series.publishedReports")}
                      stroke={palette.info}
                      strokeWidth={2}
                      dot={{ r: 3 }}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={<TrendingUp className="h-5 w-5" aria-hidden="true" />}
                title={t("analytics.emptyStates.reportingTrendsTitle")}
                description={t("analytics.emptyStates.filteredDescription")}
              />
            )}
          </div>
        </section>

        {/* 3. Active vs resolved hazards */}
        <section className="flex flex-col gap-4 border-t border-border pt-5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Layers className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>{t("analytics.charts.activeVsResolved.title")}</span>
            </h3>
            <p className="mt-1 text-xs text-muted">
              {t("analytics.charts.activeVsResolved.description")}
            </p>
          </div>
          <div>
            {hasPublishedHazards ? (
              <div className="h-[270px] w-full">
                <ResponsiveContainer
                  width="100%"
                  height={270}
                  minWidth={0}
                  initialDimension={{ width: 520, height: 270 }}
                >
                  <BarChart
                    data={activeVsResolvedData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 12 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} />
                    <XAxis dataKey="label" tick={{ fill: palette.axis, fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fill: palette.axis, fontSize: 11 }} />
                    <Tooltip content={<AnalyticsChartTooltip />} />
                    <Bar
                      dataKey="count"
                      name={t("analytics.charts.series.hazardsCount")}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    >
                      {activeVsResolvedData.map((entry) => (
                        <Cell key={entry.label} fill={entry.color} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={<Layers className="h-5 w-5" aria-hidden="true" />}
                title={t("analytics.emptyStates.activeVsResolvedTitle")}
                description={t("analytics.emptyStates.filteredDescription")}
              />
            )}
          </div>
        </section>

        {/* 4. Repair resolution trends */}
        <section className="flex flex-col gap-4 border-t border-border pt-5">
          <div>
            <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
              <Wrench className="h-4 w-4 text-accent" aria-hidden="true" />
              <span>{t("analytics.charts.repairTrends.title")}</span>
            </h3>
            <p className="mt-1 text-xs text-muted">
              {t("analytics.charts.repairTrends.description")}
            </p>
          </div>
          <div>
            {hasRepairTrends ? (
              <div className="h-[270px] w-full">
                <ResponsiveContainer
                  width="100%"
                  height={270}
                  minWidth={0}
                  initialDimension={{ width: 520, height: 270 }}
                >
                  <BarChart
                    data={trendChartData}
                    margin={{ top: 8, right: 12, left: -12, bottom: 12 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} />
                    <XAxis dataKey="dateLabel" tick={{ fill: palette.axis, fontSize: 11 }} />
                    <YAxis allowDecimals={false} tick={{ fill: palette.axis, fontSize: 11 }} />
                    <Tooltip content={<AnalyticsChartTooltip />} />
                    <Legend wrapperStyle={{ fontSize: 12 }} />
                    <Bar
                      dataKey="repairClaims"
                      name={t("analytics.charts.series.repairClaimsSubmitted")}
                      fill={palette.pending}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                    <Bar
                      dataKey="communityResolved"
                      name={t("analytics.charts.series.communityResolved")}
                      fill={palette.verified}
                      radius={[4, 4, 0, 0]}
                      isAnimationActive={false}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <EmptyState
                icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
                title={t("analytics.emptyStates.repairTrendsTitle")}
                description={t("analytics.emptyStates.repairTrendsDescription")}
              />
            )}
          </div>
        </section>
      </div>

      {/* 5. Frequently recurring hazard categories */}
      <section className="flex flex-col gap-4 border-t border-border pt-5">
        <div>
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            <Repeat className="h-4 w-4 text-hazard-text" aria-hidden="true" />
            <span>{t("analytics.charts.recurringCategories.title")}</span>
          </h3>
          <p className="mt-1 text-xs text-muted">
            {t("analytics.charts.recurringCategories.description")}
          </p>
        </div>
        <div>
          {recurringCategoryChartData.length > 0 ? (
            <div className="h-[260px] w-full">
              <ResponsiveContainer
                width="100%"
                height={260}
                minWidth={0}
                initialDimension={{ width: 640, height: 260 }}
              >
                <BarChart
                  data={recurringCategoryChartData}
                  margin={{ top: 8, right: 12, left: -12, bottom: 12 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke={palette.grid} />
                  <XAxis dataKey="label" tick={{ fill: palette.axis, fontSize: 11 }} />
                  <YAxis allowDecimals={false} tick={{ fill: palette.axis, fontSize: 11 }} />
                  <Tooltip content={<AnalyticsChartTooltip />} />
                  <Legend wrapperStyle={{ fontSize: 12 }} />
                  <Bar
                    dataKey="recurringHazards"
                    name={t("analytics.charts.series.recurringHazards")}
                    fill={palette.hazard}
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                  <Bar
                    dataKey="reopenEpisodes"
                    name={t("analytics.charts.series.reopenEpisodes")}
                    fill={palette.reopened}
                    radius={[4, 4, 0, 0]}
                    isAnimationActive={false}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <EmptyState
              icon={<Repeat className="h-5 w-5" aria-hidden="true" />}
              title={t("analytics.emptyStates.recurringCategoriesTitle")}
              description={t("analytics.emptyStates.recurringCategoriesDescription")}
            />
          )}
        </div>
      </section>
    </section>
  );
}
