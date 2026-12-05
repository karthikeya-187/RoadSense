import { AlertTriangle, CheckCircle2, Info, RefreshCw, ShieldAlert, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import {
  FALLBACK_CATEGORY_TRANSLATION_KEYS,
  NELLORE_CAMERA_CENTER,
} from "@/features/map/config/mapConfig";
import {
  fetchHazardCategories,
  fetchPublishedHazardsInBbox,
  type MapQueryErrorType,
} from "@/features/map/services/mapService";
import type {
  HazardCategoryRow,
  PublicHazardLifecycleStatus,
  PublishedHazardMapRecord,
} from "@/features/map/types";

type RepairDirectoryFilter =
  "all_repair" | "repair_reported" | "awaiting_verification" | "repair_verified" | "reopened";

const NELLORE_REPAIR_QUERY_BBOX = {
  minLng: NELLORE_CAMERA_CENTER[0] - 0.14,
  minLat: NELLORE_CAMERA_CENTER[1] - 0.14,
  maxLng: NELLORE_CAMERA_CENTER[0] + 0.14,
  maxLat: NELLORE_CAMERA_CENTER[1] + 0.14,
};

const REPAIR_TRACKED_STATUSES = new Set<PublicHazardLifecycleStatus>([
  "repair_reported",
  "awaiting_verification",
  "repair_verified",
  "reopened",
]);

function formatDateTime(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function RepairsPage() {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const language = i18n.resolvedLanguage ?? "en";

  const [filter, setFilter] = useState<RepairDirectoryFilter>("all_repair");
  const [categories, setCategories] = useState<HazardCategoryRow[]>([]);
  const [hazards, setHazards] = useState<PublishedHazardMapRecord[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [errorType, setErrorType] = useState<MapQueryErrorType | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let active = true;
    const loadDirectory = async () => {
      const [catRes, hazardRes] = await Promise.all([
        fetchHazardCategories(),
        fetchPublishedHazardsInBbox({
          bounds: NELLORE_REPAIR_QUERY_BBOX,
          categoryId: null,
          lifecycleStatus: filter === "all_repair" ? "all" : filter,
        }),
      ]);
      if (!active) {
        return;
      }
      if (!hazardRes.ok || !hazardRes.data) {
        setStatus("error");
        setErrorType(hazardRes.errorType ?? "database");
        return;
      }

      setCategories(catRes.categories);
      const rows =
        filter === "all_repair"
          ? hazardRes.data.hazards.filter((h) => REPAIR_TRACKED_STATUSES.has(h.lifecycleStatus))
          : hazardRes.data.hazards;
      setHazards(rows);
      setErrorType(null);
      setStatus("ready");
    };
    void loadDirectory();
    return () => {
      active = false;
    };
  }, [filter, refreshTick]);

  return (
    <PageContainer variant="wide">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("repairs.directory.badge")} />}
        title={t("repairs.directory.title")}
        description={t("repairs.directory.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setRefreshTick((n) => n + 1)}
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

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("repairs.directory.workflowTitle")}</CardTitle>
          <CardDescription>{t("repairs.directory.workflowDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/40 p-2.5 text-muted">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{t("map.notices.absenceNotSafe")}</span>
          </div>

          <div
            className="flex flex-wrap items-center gap-2"
            role="group"
            aria-label={t("repairs.directory.filterAria")}
          >
            {(
              [
                "all_repair",
                "repair_reported",
                "awaiting_verification",
                "repair_verified",
                "reopened",
              ] as const
            ).map((option) => (
              <Button
                key={option}
                type="button"
                size="sm"
                variant={filter === option ? "primary" : "outline"}
                onClick={() => setFilter(option)}
              >
                <span>{t(`repairs.directory.filters.${option}`)}</span>
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      {status === "loading" ? (
        <LoadingIndicator label={t("repairs.directory.loading")} />
      ) : status === "error" ? (
        <ErrorState
          title={t("map.errors.databaseTitle")}
          description={
            errorType === "config" ? t("map.errors.configMissing") : t("map.errors.databaseBody")
          }
          retryLabel={t("common.retry")}
          onRetry={() => setRefreshTick((n) => n + 1)}
        />
      ) : hazards.length === 0 ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
              title={t("repairs.directory.emptyTitle")}
              description={t("repairs.directory.emptyDescription")}
              action={
                <Button asChild variant="outline" size="sm">
                  <Link to={ROUTE_PATHS.map}>{t("hazardDetail.actions.backToMap")}</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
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

            return (
              <Card key={hazard.id}>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-base">{categoryLabel}</CardTitle>
                    <HazardStatusBadge status={hazard.lifecycleStatus} />
                  </div>
                  <CardDescription>
                    {t("repairs.directory.lastUpdated", {
                      date: formatDateTime(hazard.updatedAt, language),
                    })}
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-3 text-xs">
                  <div className="flex items-center gap-2 text-muted">
                    {hazard.lifecycleStatus === "repair_verified" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-verified-text" aria-hidden="true" />
                    ) : hazard.lifecycleStatus === "reopened" ? (
                      <ShieldAlert className="h-3.5 w-3.5 text-hazard-text" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 text-pending-text" aria-hidden="true" />
                    )}
                    <span>
                      {t("map.details.confirmationsSummary", {
                        confirmations: hazard.independentConfirmationCount,
                        reports: hazard.reportCount,
                      })}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                    <Button asChild variant="outline" size="sm">
                      <Link to={`/hazards/${hazard.id}`}>{t("map.details.openFullRecord")}</Link>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </PageContainer>
  );
}
