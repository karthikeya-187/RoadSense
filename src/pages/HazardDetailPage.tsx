import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Info,
  Map as MapIcon,
  MapPin,
  Navigation,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams } from "react-router";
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
import { HazardVerificationPanel } from "@/features/map/components/HazardVerificationPanel";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";
import { HazardRepairPanel } from "@/features/repairs/components/HazardRepairPanel";
import {
  fetchPublishedHazardDetail,
  type MapQueryErrorType,
} from "@/features/map/services/mapService";
import type {
  HazardCommunityVerificationSummary,
  PublishedHazardDetailRecord,
} from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function formatObservedDate(iso: string, language: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function HazardDetailPage() {
  const { hazardId } = useParams<{ hazardId: string }>();
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const isValidHazardId = Boolean(hazardId && UUID_REGEX.test(hazardId));

  const [fetched, setFetched] = useState<{
    forId: string;
    hazard: PublishedHazardDetailRecord | null;
    errorType: MapQueryErrorType | null;
  } | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const activeData =
    isValidHazardId && fetched !== null && fetched.forId === hazardId ? fetched : null;
  const isLoading = isValidHazardId && activeData === null;
  const hazard = activeData?.hazard ?? null;
  const errorType = activeData?.errorType ?? null;

  useEffect(() => {
    if (!hazardId || !isValidHazardId) {
      return;
    }
    let active = true;
    const load = async () => {
      const result = await fetchPublishedHazardDetail(hazardId);
      if (!active) {
        return;
      }
      setFetched({
        forId: hazardId,
        hazard: result.hazard,
        errorType: result.errorType,
      });
    };
    void load();
    return () => {
      active = false;
    };
  }, [hazardId, isValidHazardId, refreshNonce]);

  const handleVerificationSummarySync = useCallback(
    (summary: HazardCommunityVerificationSummary) => {
      setFetched((prev) => {
        if (!prev?.hazard || prev.hazard.id !== summary.hazardId) {
          return prev;
        }
        if (prev.hazard.independentConfirmationCount === summary.independentConfirmationCount) {
          return prev;
        }
        return {
          ...prev,
          hazard: {
            ...prev.hazard,
            independentConfirmationCount: summary.independentConfirmationCount,
          },
        };
      });
    },
    [],
  );

  if (isLoading) {
    return (
      <PageContainer variant="reading">
        <LoadingIndicator label={t("hazardDetail.loading")} />
      </PageContainer>
    );
  }

  if (errorType) {
    return (
      <PageContainer variant="reading">
        <ErrorState
          title={t("map.errors.databaseTitle")}
          description={t("map.errors.databaseBody")}
          retryLabel={t("common.retry")}
          onRetry={() => {
            setFetched(null);
            setRefreshNonce((n) => n + 1);
          }}
        />
      </PageContainer>
    );
  }

  if (!hazard) {
    return (
      <PageContainer variant="reading">
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
              title={t("hazardDetail.notFoundTitle")}
              description={t("hazardDetail.notFoundDescription")}
              action={
                <Button asChild variant="outline" size="sm">
                  <Link to={ROUTE_PATHS.map}>{t("hazardDetail.actions.backToMap")}</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      </PageContainer>
    );
  }

  const categoryLabel = isTelugu ? hazard.categoryNameTe : hazard.categoryNameEn;
  const accuracyDisplay =
    hazard.locationAccuracyMeters !== null
      ? t("map.details.accuracyMeters", { meters: Math.round(hazard.locationAccuracyMeters) })
      : t("map.details.unavailable");

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("hazardDetail.headerBadge")} />}
        title={categoryLabel}
        description={t("map.details.publicRecordSubtitle")}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to={ROUTE_PATHS.map}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>{t("hazardDetail.actions.backToMap")}</span>
            </Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{t("hazardDetail.recordTitle")}</CardTitle>
              <CardDescription className="font-mono">{hazard.id}</CardDescription>
            </div>
            <HazardStatusBadge status={hazard.lifecycleStatus} />
          </div>
        </CardHeader>

        <CardContent className="flex flex-col gap-4 text-sm">
          {hazard.lifecycleStatus === "stale" ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/60 p-2.5 text-xs text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-pending-text" aria-hidden="true" />
              <span>{t("map.details.staleNotice")}</span>
            </div>
          ) : null}

          {hazard.lifecycleStatus === "repair_verified" ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-verified-border bg-verified-bg p-2.5 text-xs text-verified-text">
              <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("map.details.repairedNotice")}</span>
            </div>
          ) : null}

          <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
            <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
              <dt className="flex items-center gap-1.5 font-medium text-muted">
                <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.details.coordinatesLabel")}</span>
              </dt>
              <dd className="mt-1 font-mono text-foreground">
                {formatCoordinates(hazard.latitude, hazard.longitude)}
              </dd>
            </div>

            <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
              <dt className="flex items-center gap-1.5 font-medium text-muted">
                <Navigation className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.details.accuracyLabel")}</span>
              </dt>
              <dd className="mt-1 text-foreground">{accuracyDisplay}</dd>
            </div>

            <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
              <dt className="flex items-center gap-1.5 font-medium text-muted">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.details.firstObservedLabel")}</span>
              </dt>
              <dd className="mt-1 text-foreground">
                {formatObservedDate(hazard.firstObservedAt, i18n.resolvedLanguage ?? "en")}
              </dd>
            </div>

            <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5">
              <dt className="flex items-center gap-1.5 font-medium text-muted">
                <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("map.details.lastObservedLabel")}</span>
              </dt>
              <dd className="mt-1 text-foreground">
                {formatObservedDate(hazard.lastObservedAt, i18n.resolvedLanguage ?? "en")}
              </dd>
            </div>

            <div className="rounded-[6px] border border-border bg-subtle/30 p-2.5 sm:col-span-2">
              <dt className="font-medium text-muted">{t("map.details.confirmationsLabel")}</dt>
              <dd className="mt-1 text-foreground">
                {t("map.details.confirmationsSummary", {
                  confirmations: hazard.independentConfirmationCount,
                  reports: hazard.reportCount,
                })}
              </dd>
            </div>
          </dl>

          <div className="flex flex-col gap-1.5 rounded-[6px] border border-border bg-subtle/20 p-3">
            <p className="text-xs font-semibold text-foreground">
              {t("hazardDetail.publicPhotos.heading")}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              {t("hazardDetail.publicPhotos.noneNotice")}
            </p>
          </div>

          <HazardVerificationPanel
            hazardId={hazard.id}
            onSummaryUpdated={handleVerificationSummarySync}
          />

          <HazardRepairPanel
            hazardId={hazard.id}
            onLifecycleChanged={() => setRefreshNonce((n) => n + 1)}
          />

          <PrivacyReportForm
            defaultTargetType="hazard"
            defaultCategory="face_or_plate_concern"
            targetHazardId={hazard.id}
            compact
          />

          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3">
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.map}>
                <MapIcon className="h-4 w-4" aria-hidden="true" />
                <span>{t("hazardDetail.actions.backToMap")}</span>
              </Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
