import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Image as ImageIcon,
  Map as MapIcon,
  Plus,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { OfflineDraftsPanel } from "@/features/offline/components/OfflineDraftsPanel";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import { MyRepairActivitySection } from "@/features/repairs/components/MyRepairActivitySection";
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
  fetchMyReports,
} from "@/features/reporting/services/reportingService";
import type { MyHazardReportRecord } from "@/features/reporting/types";
import {
  getEvidenceAssessmentBadgeVariant,
  getMatchingBadgeVariant,
  getModerationBadgeVariant,
} from "@/features/reporting/utils/reportStatus";

const PAGE_SIZE = 10;
const LIST_POLL_INTERVAL_MS = 4000;
const MAX_LIST_POLL_ATTEMPTS = 6;

export interface MyReportsPageProps {
  devEmptyOverride?: boolean;
}

export function MyReportsPage({ devEmptyOverride = false }: MyReportsPageProps = {}) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const locale = isTelugu ? "te-IN" : "en-IN";
  const {
    isOnline,
    drafts: offlineDrafts,
    draftsError: offlineDraftsError,
    storageAvailable: offlineStorageAvailable,
    activeDraftOwnerId,
    syncingDraftIds,
    syncDraft,
    removeDraft,
  } = useConnectivity();
  const [offlineSyncNotice, setOfflineSyncNotice] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);

  const [page, setPage] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [listPollState, setListPollState] = useState<{ page: number; count: number }>({
    page: 0,
    count: 0,
  });
  const [fetchedPage, setFetchedPage] = useState<{
    page: number;
    reports: MyHazardReportRecord[];
    totalCount: number;
    errorText: string | null;
  } | null>(null);
  const [signedPreviewUrls, setSignedPreviewUrls] = useState<Record<string, string>>({});
  const [loadingPreviewIds, setLoadingPreviewIds] = useState<Record<string, boolean>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, boolean>>({});

  const isLoading = !devEmptyOverride && fetchedPage?.page !== page;
  const reports = !devEmptyOverride && fetchedPage?.page === page ? fetchedPage.reports : [];
  const totalCount = !devEmptyOverride && fetchedPage?.page === page ? fetchedPage.totalCount : 0;
  const errorText = !devEmptyOverride && fetchedPage?.page === page ? fetchedPage.errorText : null;

  const loadReports = useCallback(() => {
    setFetchedPage(null);
    setListPollState({ page, count: 0 });
    setRefreshNonce((n) => n + 1);
  }, [page]);

  const currentListPollCount = listPollState.page === page ? listPollState.count : 0;
  const hasPendingEvidenceInList =
    !devEmptyOverride &&
    reports.some(
      (r) =>
        r.evidenceProcessingStatus === "pending" || r.evidenceProcessingStatus === "processing",
    );
  const isListPolling =
    !devEmptyOverride &&
    !isLoading &&
    errorText === null &&
    hasPendingEvidenceInList &&
    currentListPollCount < MAX_LIST_POLL_ATTEMPTS;

  useEffect(() => {
    if (!isListPolling) {
      return;
    }
    let active = true;
    const timerId = window.setTimeout(() => {
      void (async () => {
        const result = await fetchMyReports(PAGE_SIZE, page * PAGE_SIZE);
        if (!active) {
          return;
        }
        if (!result.ok || !result.data) {
          setListPollState({ page, count: MAX_LIST_POLL_ATTEMPTS });
          return;
        }
        setFetchedPage({
          page,
          reports: result.data.reports,
          totalCount: result.data.totalCount,
          errorText: null,
        });
        setListPollState((prev) => ({
          page,
          count: prev.page === page ? prev.count + 1 : 1,
        }));
      })();
    }, LIST_POLL_INTERVAL_MS);

    return () => {
      active = false;
      window.clearTimeout(timerId);
    };
  }, [isListPolling, page, currentListPollCount]);

  useEffect(() => {
    if (devEmptyOverride) {
      return;
    }
    let active = true;
    const load = async () => {
      const result = await fetchMyReports(PAGE_SIZE, page * PAGE_SIZE);
      if (!active) {
        return;
      }
      if (!result.ok || !result.data) {
        setFetchedPage({
          page,
          reports: [],
          totalCount: 0,
          errorText: result.errorMessage ?? t("myReports.errors.loadFailed"),
        });
        return;
      }
      setFetchedPage({
        page,
        reports: result.data.reports,
        totalCount: result.data.totalCount,
        errorText: null,
      });
    };
    void load();
    return () => {
      active = false;
    };
  }, [devEmptyOverride, page, refreshNonce, t]);

  const handleLoadPreview = async (report: MyHazardReportRecord) => {
    if (!report.storageBucket || !report.storageObjectPath || loadingPreviewIds[report.reportId]) {
      return;
    }
    setLoadingPreviewIds((prev) => ({ ...prev, [report.reportId]: true }));
    setPreviewErrors((prev) => ({ ...prev, [report.reportId]: false }));
    const url = await createPrivateReportImageSignedUrl(
      report.storageBucket,
      report.storageObjectPath,
      120,
    );
    setLoadingPreviewIds((prev) => ({ ...prev, [report.reportId]: false }));
    if (!url) {
      setPreviewErrors((prev) => ({ ...prev, [report.reportId]: true }));
      return;
    }
    setSignedPreviewUrls((prev) => ({ ...prev, [report.reportId]: url }));
  };

  const handleSyncOfflineDraft = async (draftId: string) => {
    setOfflineSyncNotice(null);
    const result = await syncDraft(draftId);
    if (result.ok) {
      setOfflineSyncNotice({
        tone: result.localCleanupWarning ? "warning" : "success",
        text: result.localCleanupWarning
          ? t("offline.drafts.partialCleanupWarning")
          : t("offline.drafts.syncSuccessNotice"),
      });
      loadReports();
      return;
    }
    const errText = result.errorCode
      ? t(`offline.errors.${result.errorCode}`, {
          defaultValue: result.errorMessage ?? t("offline.errors.unknown"),
        })
      : (result.errorMessage ?? t("offline.errors.unknown"));
    setOfflineSyncNotice({ tone: "error", text: errText });
  };

  const handleDeleteOfflineDraft = async (draftId: string) => {
    setOfflineSyncNotice(null);
    const res = await removeDraft(draftId);
    if (!res.ok) {
      setOfflineSyncNotice({
        tone: "error",
        text: res.errorCode
          ? t(`offline.errors.${res.errorCode}`, {
              defaultValue: res.errorMessage ?? t("offline.errors.storage_error"),
            })
          : (res.errorMessage ?? t("offline.errors.storage_error")),
      });
    }
  };

  const showOfflineDraftsSection =
    !devEmptyOverride &&
    activeDraftOwnerId !== null &&
    (offlineDrafts.length > 0 ||
      Boolean(offlineDraftsError) ||
      !isOnline ||
      Boolean(offlineSyncNotice) ||
      !offlineStorageAvailable);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));

  return (
    <PageContainer variant="standard">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("myReports.header.badge")} />}
        title={t("myReports.header.title")}
        description={t("myReports.header.description")}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="primary" size="sm">
              <Link to={ROUTE_PATHS.report}>
                <Plus className="h-4 w-4" aria-hidden="true" />
                <span>{t("myReports.actions.reportHazard")}</span>
              </Link>
            </Button>
            <Button asChild variant="outline" size="sm">
              <Link to={ROUTE_PATHS.map}>
                <MapIcon className="h-4 w-4" aria-hidden="true" />
                <span>{t("myReports.actions.openMap")}</span>
              </Link>
            </Button>
          </div>
        }
      />

      {showOfflineDraftsSection ? (
        <OfflineDraftsPanel
          mode="list"
          drafts={offlineDrafts}
          isOnline={isOnline}
          storageAvailable={offlineStorageAvailable}
          loadError={offlineDraftsError}
          syncingDraftIds={syncingDraftIds}
          syncNotice={offlineSyncNotice}
          onSyncDraft={handleSyncOfflineDraft}
          onDeleteDraft={handleDeleteOfflineDraft}
        />
      ) : null}

      {isLoading ? (
        <LoadingIndicator label={t("myReports.loading")} />
      ) : errorText ? (
        <ErrorState
          title={t("myReports.errors.loadTitle")}
          description={errorText}
          retryLabel={t("common.retry")}
          onRetry={loadReports}
        />
      ) : reports.length === 0 ? (
        <Card>
          <CardContent className="py-8">
            <EmptyState
              icon={<FileText className="h-5 w-5" aria-hidden="true" />}
              title={t("myReports.empty.title")}
              description={t("myReports.empty.description")}
              action={
                <Button asChild variant="primary" size="sm">
                  <Link to={ROUTE_PATHS.report}>{t("myReports.actions.reportHazard")}</Link>
                </Button>
              }
            />
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          <div className="flex items-center justify-between text-xs text-muted">
            <span>{t("myReports.summaryCount", { count: totalCount })}</span>
            <span>{t("myReports.pageIndicator", { current: page + 1, total: totalPages })}</span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {reports.map((report) => {
              const previewUrl = signedPreviewUrls[report.reportId];
              const isPreviewLoading = Boolean(loadingPreviewIds[report.reportId]);
              const hasPreviewError = Boolean(previewErrors[report.reportId]);
              const formattedDate = new Intl.DateTimeFormat(locale, {
                dateStyle: "medium",
                timeStyle: "short",
              }).format(new Date(report.submittedAt));

              return (
                <Card key={report.reportId}>
                  <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle className="text-base">
                        {isTelugu ? report.categoryNameTe : report.categoryNameEn}
                      </CardTitle>
                      <StatusIndicator
                        variant={getModerationBadgeVariant(report.moderationState)}
                        label={t(`myReports.moderationStates.${report.moderationState}`)}
                      />
                    </div>
                    <CardDescription>
                      {t("myReports.submittedAtLabel", { date: formattedDate })}
                    </CardDescription>
                  </CardHeader>

                  <CardContent className="flex flex-col gap-3 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusIndicator
                        variant={getEvidenceAssessmentBadgeVariant(report.evidenceAssessmentStatus)}
                        label={t(`myReports.assessmentStates.${report.evidenceAssessmentStatus}`)}
                      />
                      <StatusIndicator
                        variant={getMatchingBadgeVariant(report.matchingStatus)}
                        label={t(`myReports.matchingStates.${report.matchingStatus}`)}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-muted">
                      <span>{t(`report.location.sources.${report.locationSource}`)}</span>
                      <span className="font-mono text-foreground tabular-nums">
                        {formatCoordinates(report.reportedLatitude, report.reportedLongitude)}
                      </span>
                    </div>

                    {report.landmarkNote ? (
                      <p className="text-foreground">
                        <span className="text-muted">{t("myReports.landmarkPrefix")}: </span>
                        {report.landmarkNote}
                      </p>
                    ) : null}

                    {report.description ? (
                      <p className="line-clamp-2 text-muted">{report.description}</p>
                    ) : null}

                    {previewUrl ? (
                      <div className="overflow-hidden rounded-[6px] border border-border bg-subtle/40">
                        <img
                          src={previewUrl}
                          alt={t("myReports.photoAlt")}
                          className="h-40 w-full object-cover"
                        />
                      </div>
                    ) : null}

                    {hasPreviewError ? (
                      <div className="flex items-center gap-1.5 text-pending-text">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span>{t("myReports.errors.previewUnavailable")}</span>
                      </div>
                    ) : null}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                      {!previewUrl && report.storageBucket && report.storageObjectPath ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={isPreviewLoading}
                          onClick={() => {
                            void handleLoadPreview(report);
                          }}
                        >
                          <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>
                            {isPreviewLoading
                              ? t("myReports.actions.loadingPreview")
                              : t("myReports.actions.loadPreview")}
                          </span>
                        </Button>
                      ) : report.linkedPublicHazardId ? (
                        <Link
                          to={`/hazards/${report.linkedPublicHazardId}`}
                          className="font-medium text-foreground underline underline-offset-4 hover:opacity-80"
                        >
                          {t("myReports.linkedToPublicHazard")}
                        </Link>
                      ) : (
                        <span className="text-muted">{t("myReports.privateQueueOnly")}</span>
                      )}

                      <Button asChild variant="secondary" size="sm">
                        <Link to={`${ROUTE_PATHS.myReports}/${report.reportId}`}>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{t("myReports.actions.viewDetails")}</span>
                        </Link>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {totalPages > 1 ? (
            <div className="flex items-center justify-between border-t border-border pt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
              >
                <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                <span>{t("myReports.pagination.previous")}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page + 1 >= totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                <span>{t("myReports.pagination.next")}</span>
                <ChevronRight className="h-4 w-4" aria-hidden="true" />
              </Button>
            </div>
          ) : null}
        </div>
      )}

      <MyRepairActivitySection />
    </PageContainer>
  );
}
