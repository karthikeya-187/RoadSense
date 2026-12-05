import { Info, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { AnalyticsChartsSection } from "@/features/analytics/components/AnalyticsChartsSection";
import { AnalyticsFiltersBar } from "@/features/analytics/components/AnalyticsFiltersBar";
import { AnalyticsHotspotsSection } from "@/features/analytics/components/AnalyticsHotspotsSection";
import { AnalyticsMetricsGrid } from "@/features/analytics/components/AnalyticsMetricsGrid";
import { RecurringHazardsSection } from "@/features/analytics/components/RecurringHazardsSection";
import {
  fetchAnalyticsDashboard,
  resolveDateWindowParams,
} from "@/features/analytics/services/analyticsService";
import type { AnalyticsDashboardData, AnalyticsFilters } from "@/features/analytics/types";
import {
  fetchPilotCoverageMetadata,
  type MapQueryErrorType,
} from "@/features/map/services/mapService";
import type { PilotCoverageMetadata } from "@/features/map/types";

const DEFAULT_FILTERS: AnalyticsFilters = {
  preset: "all",
  dateFrom: "",
  dateTo: "",
  categoryId: "",
};

export function AnalyticsPage() {
  const { t } = useTranslation("common");
  const [filters, setFilters] = useState<AnalyticsFilters>(DEFAULT_FILTERS);
  const [recurringOffset, setRecurringOffset] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);

  const [dashboard, setDashboard] = useState<AnalyticsDashboardData | null>(null);
  const [pilotMetadata, setPilotMetadata] = useState<PilotCoverageMetadata | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorType, setErrorType] = useState<MapQueryErrorType | null>(null);

  useEffect(() => {
    let active = true;
    const windowValidation = resolveDateWindowParams(filters);
    if (!windowValidation.valid) {
      return () => {
        active = false;
      };
    }

    const run = async () => {
      const [dashRes, pilotRes] = await Promise.all([
        fetchAnalyticsDashboard(filters, recurringOffset),
        fetchPilotCoverageMetadata(),
      ]);
      if (!active) {
        return;
      }
      if (pilotRes.ok && pilotRes.pilot) {
        setPilotMetadata(pilotRes.pilot);
      }
      if (!dashRes.ok || !dashRes.data) {
        setStatus("error");
        setErrorType(dashRes.errorType ?? "database");
        return;
      }
      setDashboard(dashRes.data);
      setErrorType(null);
      setStatus("ready");
    };

    void run();
    return () => {
      active = false;
    };
  }, [filters, recurringOffset, refreshTick]);

  const handleFiltersChange = (next: AnalyticsFilters) => {
    setFilters(next);
    setRecurringOffset(0);
    if (resolveDateWindowParams(next).valid) {
      setStatus("loading");
    }
  };

  const handleResetFilters = () => {
    setFilters(DEFAULT_FILTERS);
    setRecurringOffset(0);
    setStatus("loading");
  };

  return (
    <PageContainer variant="wide">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("analytics.headerBadge")} />}
        title={t("analytics.title")}
        description={t("analytics.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setStatus("loading");
                setRefreshTick((n) => n + 1);
              }}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>{t("map.controls.refresh")}</span>
            </Button>
            <Button asChild variant="primary" size="sm">
              <Link to={ROUTE_PATHS.map}>{t("routes.map.label")}</Link>
            </Button>
          </div>
        }
      />

      <div className="flex items-start gap-2.5 rounded-[6px] border border-info-border bg-info-bg/60 p-3.5 text-xs text-muted">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="flex flex-col gap-1">
          <p className="font-medium text-foreground">{t("analytics.disclaimers.title")}</p>
          <p>{t("analytics.disclaimers.body")}</p>
        </div>
      </div>

      <AnalyticsFiltersBar
        filters={filters}
        categories={dashboard?.categories ?? []}
        isLoading={status === "loading"}
        onChange={handleFiltersChange}
        onReset={handleResetFilters}
      />

      {status === "loading" && !dashboard ? (
        <Card>
          <CardContent className="py-10">
            <LoadingIndicator label={t("analytics.loading")} />
          </CardContent>
        </Card>
      ) : status === "error" ? (
        <ErrorState
          title={
            errorType === "network" ? t("map.errors.networkTitle") : t("map.errors.databaseTitle")
          }
          description={
            errorType === "network" ? t("map.errors.networkBody") : t("map.errors.databaseBody")
          }
          retryLabel={t("common.retry")}
          onRetry={() => {
            setStatus("loading");
            setRefreshTick((n) => n + 1);
          }}
        />
      ) : dashboard ? (
        <>
          <AnalyticsMetricsGrid overview={dashboard.overview} />

          <AnalyticsChartsSection
            overview={dashboard.overview}
            categoryBreakdown={dashboard.categoryBreakdown}
            trends={dashboard.trends}
          />

          <AnalyticsHotspotsSection hotspots={dashboard.hotspots} pilotMetadata={pilotMetadata} />

          <RecurringHazardsSection
            items={dashboard.recurringHazards}
            totalCount={dashboard.totalRecurringCount}
            offset={recurringOffset}
            isLoading={status === "loading"}
            onPageChange={(nextOffset) => {
              setStatus("loading");
              setRecurringOffset(nextOffset);
            }}
          />

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("analytics.methodology.title")}</CardTitle>
              <CardDescription>{t("analytics.methodology.description")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-xs leading-relaxed text-muted">
              <p>{t("analytics.methodology.deduplicationNote")}</p>
              <p>{t("analytics.methodology.resolutionNote")}</p>
              <p>{t("analytics.methodology.recurrenceNote")}</p>
              <p>{t("map.notices.absenceNotSafe")}</p>
            </CardContent>
          </Card>
        </>
      ) : null}
    </PageContainer>
  );
}
