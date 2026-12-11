import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Map as MapIcon,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useParams, useSearchParams } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { formatCoordinates } from "@/features/map/utils/geo";
import {
  createPrivateReportImageSignedUrl,
  fetchMyReportDetail,
  retryMyReportMatching,
} from "@/features/reporting/services/reportingService";
import type { MyHazardReportRecord } from "@/features/reporting/types";
import {
  getEvidenceAssessmentBadgeVariant,
  getMatchingBadgeVariant,
  getModerationBadgeVariant,
} from "@/features/reporting/utils/reportStatus";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EVIDENCE_POLL_INTERVAL_MS = 3000;
const MAX_EVIDENCE_POLL_ATTEMPTS = 12;

export function MyReportDetailPage() {
  const { reportId } = useParams<{ reportId: string }>();
  const [searchParams] = useSearchParams();
  const justSubmitted = searchParams.get("submitted") === "1";

  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const locale = isTelugu ? "te-IN" : "en-IN";

  const isValidReportId = Boolean(reportId && UUID_REGEX.test(reportId));

  const [fetchedState, setFetchedState] = useState<{
    forId: string;
    report: MyHazardReportRecord | null;
    errorText: string | null;
    signedImageUrl: string | null;
  } | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [pollState, setPollState] = useState<{ forId: string; count: number }>({
    forId: reportId ?? "",
    count: 0,
  });
  const [isImageLoading, setIsImageLoading] = useState(false);
  const [isRetryingMatching, setIsRetryingMatching] = useState(false);
  const [retryMatchingError, setRetryMatchingError] = useState<string | null>(null);

  const activeData =
    isValidReportId && fetchedState !== null && fetchedState.forId === reportId
      ? fetchedState
      : null;
  const isLoading = isValidReportId && activeData === null;
  const report = activeData?.report ?? null;
  const errorText = activeData?.errorText ?? null;
  const signedImageUrl = activeData?.signedImageUrl ?? null;

  const currentPollCount = pollState.forId === (reportId ?? "") ? pollState.count : 0;
  const isEvidencePending =
    report !== null &&
    (report.evidenceProcessingStatus === "pending" ||
      report.evidenceProcessingStatus === "processing");
  const isAutoPolling =
    Boolean(reportId) &&
    isValidReportId &&
    isEvidencePending &&
    currentPollCount < MAX_EVIDENCE_POLL_ATTEMPTS;

  useEffect(() => {
    if (!reportId || !isAutoPolling) {
      return;
    }
    let active = true;
    const timerId = window.setTimeout(() => {
      void (async () => {
        const result = await fetchMyReportDetail(reportId);
        if (!active) {
          return;
        }
        if (!result.ok || !result.data) {
          setPollState({ forId: reportId, count: MAX_EVIDENCE_POLL_ATTEMPTS });
          return;
        }
        setFetchedState((prev) =>
          prev && prev.forId === reportId
            ? { ...prev, report: result.data, errorText: null }
            : prev,
        );
        setPollState((prev) => ({
          forId: reportId,
          count: prev.forId === reportId ? prev.count + 1 : 1,
        }));
      })();
    }, EVIDENCE_POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearTimeout(timerId);
    };
  }, [reportId, isAutoPolling, currentPollCount]);

  useEffect(() => {
    if (!reportId || !isValidReportId) {
      return;
    }
    let active = true;
    const load = async () => {
      const result = await fetchMyReportDetail(reportId);
      if (!active) {
        return;
      }
      if (!result.ok) {
        setFetchedState({
          forId: reportId,
          report: null,
          errorText: result.errorMessage ?? t("myReports.errors.loadFailed"),
          signedImageUrl: null,
        });
        return;
      }

      let signedUrl: string | null = null;
      if (result.data?.storageBucket && result.data.storageObjectPath) {
        setIsImageLoading(true);
        signedUrl = await createPrivateReportImageSignedUrl(
          result.data.storageBucket,
          result.data.storageObjectPath,
          120,
        );
        if (active) {
          setIsImageLoading(false);
        }
      }

      if (active) {
        setFetchedState({
          forId: reportId,
          report: result.data,
          errorText: null,
          signedImageUrl: signedUrl,
        });
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [reportId, isValidReportId, refreshNonce, t]);

  const handleRetryDetail = useCallback(() => {
    setFetchedState(null);
    setRetryMatchingError(null);
    setPollState({ forId: reportId ?? "", count: 0 });
    setRefreshNonce((n) => n + 1);
  }, [reportId]);

  const handleRetryMatching = async () => {
    if (!report || isRetryingMatching) {
      return;
    }
    setIsRetryingMatching(true);
    setRetryMatchingError(null);
    const result = await retryMyReportMatching(report.reportId);
    setIsRetryingMatching(false);
    if (!result.ok) {
      setRetryMatchingError(result.errorMessage ?? t("myReports.errors.retryMatchingFailed"));
      return;
    }
    handleRetryDetail();
  };

  const handleRefreshImageUrl = async () => {
    if (!reportId || !report?.storageBucket || !report.storageObjectPath) {
      return;
    }
    setIsImageLoading(true);
    const url = await createPrivateReportImageSignedUrl(
      report.storageBucket,
      report.storageObjectPath,
      120,
    );
    setFetchedState((prev) =>
      prev && prev.forId === reportId ? { ...prev, signedImageUrl: url } : prev,
    );
    setIsImageLoading(false);
  };

  if (isLoading) {
    return (
      <PageContainer variant="reading">
        <LoadingIndicator label={t("myReports.detail.loading")} />
      </PageContainer>
    );
  }

  if (errorText) {
    return (
      <PageContainer variant="reading">
        <ErrorState
          title={t("myReports.errors.loadTitle")}
          description={errorText}
          retryLabel={t("common.retry")}
          onRetry={handleRetryDetail}
        />
      </PageContainer>
    );
  }

  if (!report) {
    return (
      <PageContainer variant="reading">
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />}
              title={t("myReports.detail.notFoundTitle")}
              description={t("myReports.detail.notFoundDescription")}
              action={
                <Button asChild variant="outline" size="sm">
                  <Link to={ROUTE_PATHS.myReports}>{t("myReports.actions.backToList")}</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      </PageContainer>
    );
  }

  const submittedFormatted = new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(report.submittedAt));

  return (
    <PageContainer variant="reading">
      <PageHeader
        title={isTelugu ? report.categoryNameTe : report.categoryNameEn}
        description={t("myReports.submittedAtLabel", { date: submittedFormatted })}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <StatusIndicator
              variant={getModerationBadgeVariant(report.moderationState)}
              label={t(`myReports.moderationStates.${report.moderationState}`)}
            />
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.myReports}>
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                <span>{t("myReports.actions.backToList")}</span>
              </Link>
            </Button>
          </div>
        }
      />

      {justSubmitted ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-verified-border bg-verified-bg px-4 py-3 text-sm text-verified-text"
        >
          <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="font-semibold">{t("myReports.detail.submittedBannerTitle")}</p>
            <p className="text-xs leading-relaxed">{t("myReports.detail.submittedBannerBody")}</p>
          </div>
        </div>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>{t("myReports.detail.evidenceTitle")}</CardTitle>
          <CardDescription>{t("myReports.detail.evidenceSubtitle")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {isImageLoading ? (
            <LoadingIndicator label={t("myReports.actions.loadingPreview")} />
          ) : signedImageUrl ? (
            <div className="overflow-hidden rounded-[6px] border border-border bg-subtle/40">
              <img
                src={signedImageUrl}
                alt={t("myReports.photoAlt")}
                className="max-h-96 w-full object-contain"
              />
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs text-pending-text">
              <span>{t("myReports.errors.previewUnavailable")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void handleRefreshImageUrl();
                }}
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t("myReports.actions.refreshPreview")}</span>
              </Button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-subtle/30 p-3 text-xs">
            <div className="flex flex-col gap-0.5">
              <span className="text-muted">{t("myReports.detail.processingLabel")}</span>
              <span className="font-medium text-foreground">
                {t(`myReports.processingStates.${report.evidenceProcessingStatus}`)}
              </span>
              {report.widthPx && report.heightPx ? (
                <span className="text-muted tabular-nums">
                  {report.widthPx} x {report.heightPx} px
                  {report.fileSizeBytes !== null
                    ? ` (${Math.round(report.fileSizeBytes / 1024)} KB)`
                    : ""}
                </span>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {isAutoPolling ? (
                <LoadingIndicator label={t("myReports.detail.autoRefreshing")} />
              ) : isEvidencePending ? (
                <Button type="button" variant="outline" size="sm" onClick={handleRetryDetail}>
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("myReports.actions.refreshStatus")}</span>
                </Button>
              ) : null}
            </div>
          </div>
          {isEvidencePending && !isAutoPolling ? (
            <p className="text-xs text-muted">{t("myReports.detail.fallbackCheckNote")}</p>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("myReports.detail.recordTitle")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-xs">
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-muted">{t("myReports.detail.coordinatesLabel")}</dt>
              <dd className="font-mono text-foreground tabular-nums">
                {formatCoordinates(report.reportedLatitude, report.reportedLongitude)}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("myReports.detail.locationSourceLabel")}</dt>
              <dd className="font-medium text-foreground">
                {t(`report.location.sources.${report.locationSource}`)}
                {report.gpsAccuracyMeters !== null
                  ? ` (~${Math.round(report.gpsAccuracyMeters)} m)`
                  : ""}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("myReports.detail.publicMapStatusLabel")}</dt>
              <dd className="font-medium text-foreground">
                {report.linkedPublicHazardId ? (
                  <Link
                    to={`/hazards/${report.linkedPublicHazardId}`}
                    className="underline underline-offset-4 hover:opacity-80"
                  >
                    {t("myReports.linkedToPublicHazard")}
                  </Link>
                ) : (
                  t("myReports.detail.notAutoPublished")
                )}
              </dd>
            </div>
            <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-subtle/30 p-3 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-muted">{t("myReports.detail.assessmentLabel")}</dt>
                <dd>
                  <StatusIndicator
                    variant={getEvidenceAssessmentBadgeVariant(report.evidenceAssessmentStatus)}
                    label={t(`myReports.assessmentStates.${report.evidenceAssessmentStatus}`)}
                  />
                </dd>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {t(`myReports.assessmentDescriptions.${report.evidenceAssessmentStatus}`)}
              </p>
              {report.evidenceAssessmentReasons.length > 0 ? (
                <ul className="list-disc space-y-1 pl-4 text-xs text-foreground">
                  {report.evidenceAssessmentReasons.map((reason) => (
                    <li key={reason}>
                      {t(`myReports.assessmentReasons.${reason}`, { defaultValue: reason })}
                    </li>
                  ))}
                </ul>
              ) : null}
              <p className="text-xs leading-relaxed text-muted">
                {t("myReports.detail.assessmentDisclaimer")}
              </p>
            </div>
            <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-subtle/30 p-3 sm:col-span-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="text-muted">{t("myReports.detail.matchingLabel")}</dt>
                <dd>
                  <StatusIndicator
                    variant={getMatchingBadgeVariant(report.matchingStatus)}
                    label={t(`myReports.matchingStates.${report.matchingStatus}`)}
                  />
                </dd>
              </div>
              <p className="text-xs leading-relaxed text-muted">
                {t("myReports.detail.matchingPrivacyNote")}
              </p>
              {report.matchingStatus === "matching_failed" ? (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={isRetryingMatching}
                    onClick={() => {
                      void handleRetryMatching();
                    }}
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${isRetryingMatching ? "animate-spin" : ""}`}
                      aria-hidden="true"
                    />
                    <span>
                      {isRetryingMatching
                        ? t("myReports.actions.retryingMatching")
                        : t("myReports.actions.retryMatching")}
                    </span>
                  </Button>
                </div>
              ) : null}
              {retryMatchingError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2 text-xs text-hazard-text"
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{retryMatchingError}</span>
                </div>
              ) : null}
            </div>
          </dl>

          {report.landmarkNote ? (
            <div className="border-t border-border pt-2.5">
              <p className="text-muted">{t("report.fields.landmarkLabel")}</p>
              <p className="mt-0.5 text-sm text-foreground">{report.landmarkNote}</p>
            </div>
          ) : null}

          {report.description ? (
            <div className="border-t border-border pt-2.5">
              <p className="text-muted">{t("report.fields.descriptionLabel")}</p>
              <p className="mt-0.5 text-sm leading-relaxed text-foreground">{report.description}</p>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center gap-3">
        <Button asChild variant="primary" size="sm">
          <Link to={ROUTE_PATHS.report}>
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>{t("myReports.actions.reportAnother")}</span>
          </Link>
        </Button>
        <Button asChild variant="outline" size="sm">
          <Link to={ROUTE_PATHS.map}>
            <MapIcon className="h-4 w-4" aria-hidden="true" />
            <span>{t("myReports.actions.openMap")}</span>
          </Link>
        </Button>
      </div>
    </PageContainer>
  );
}
