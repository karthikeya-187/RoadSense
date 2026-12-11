import { AlertTriangle, CheckCircle2, Info, RefreshCw, ShieldAlert, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import {
  FALLBACK_CATEGORY_TRANSLATION_KEYS,
  INDIA_OVERVIEW_BOUNDS,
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
          bounds: INDIA_OVERVIEW_BOUNDS,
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

      <section
        aria-label={t("repairs.directory.filterAria")}
        className="flex flex-col gap-3 border-y border-border py-4"
      >
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-semibold text-foreground">
            {t("repairs.directory.workflowTitle")}
          </h2>
          <p className="text-xs leading-relaxed text-muted">
            {t("repairs.directory.workflowDescription")}
          </p>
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

        <p className="flex items-start gap-2 text-xs text-muted">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
          <span>{t("map.notices.absenceNotSafe")}</span>
        </p>
      </section>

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
      ) : (
        <ul className="divide-y divide-border border-y border-border">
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
              <li
                key={hazard.id}
                className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex min-w-0 flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-base font-semibold text-foreground">{categoryLabel}</span>
                    <HazardStatusBadge status={hazard.lifecycleStatus} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
                    <span>
                      {t("repairs.directory.lastUpdated", {
                        date: formatDateTime(hazard.updatedAt, language),
                      })}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      {hazard.lifecycleStatus === "repair_verified" ? (
                        <CheckCircle2
                          className="h-3.5 w-3.5 text-verified-text"
                          aria-hidden="true"
                        />
                      ) : hazard.lifecycleStatus === "reopened" ? (
                        <ShieldAlert className="h-3.5 w-3.5 text-hazard-text" aria-hidden="true" />
                      ) : (
                        <AlertTriangle
                          className="h-3.5 w-3.5 text-pending-text"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {t("map.details.confirmationsSummary", {
                          confirmations: hazard.independentConfirmationCount,
                          reports: hazard.reportCount,
                        })}
                      </span>
                    </span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                  <Button asChild variant="outline" size="sm">
                    <Link to={`/hazards/${hazard.id}`}>{t("map.details.openFullRecord")}</Link>
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </PageContainer>
  );
}
