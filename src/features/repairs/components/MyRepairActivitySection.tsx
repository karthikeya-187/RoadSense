import {
  AlertTriangle,
  ExternalLink,
  Image as ImageIcon,
  RotateCcw,
  Wrench,
  XCircle,
} from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { EmptyState } from "@/components/ui/EmptyState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import {
  fetchMyRepairClaims,
  fetchMyReopeningRequests,
  withdrawMyRepairClaim,
} from "@/features/repairs/services/repairService";
import type { MyRepairClaimRecord, MyReopeningRequestRecord } from "@/features/repairs/types";
import { createPrivateReportImageSignedUrl } from "@/features/reporting/services/reportingService";

function formatDateTime(iso: string | null, language: string): string {
  if (!iso) {
    return "";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return new Intl.DateTimeFormat(language === "te" ? "te-IN" : "en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

export function MyRepairActivitySection() {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const locale = isTelugu ? "te-IN" : "en-IN";

  const [claims, setClaims] = useState<MyRepairClaimRecord[]>([]);
  const [requests, setRequests] = useState<MyReopeningRequestRecord[]>([]);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [withdrawingId, setWithdrawingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [loadingPreviews, setLoadingPreviews] = useState<Record<string, boolean>>({});

  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    let active = true;
    const loadData = async () => {
      const [claimsRes, reqRes] = await Promise.all([
        fetchMyRepairClaims(10, 0),
        fetchMyReopeningRequests(10, 0),
      ]);
      if (!active) {
        return;
      }
      if (!claimsRes.ok && claimsRes.errorCode !== "config_missing") {
        setStatus("error");
        return;
      }

      setClaims(claimsRes.ok && claimsRes.data ? claimsRes.data.claims : []);
      setRequests(reqRes.ok && reqRes.data ? reqRes.data.requests : []);
      setStatus("ready");
    };
    void loadData();
    return () => {
      active = false;
    };
  }, [refreshTick]);

  const handleLoadPreview = async (claim: MyRepairClaimRecord) => {
    if (!claim.storageBucket || !claim.storageObjectPath || previewUrls[claim.repairClaimId]) {
      return;
    }
    setLoadingPreviews((prev) => ({ ...prev, [claim.repairClaimId]: true }));
    const signedUrl = await createPrivateReportImageSignedUrl(
      claim.storageBucket,
      claim.storageObjectPath,
      120,
    );
    setLoadingPreviews((prev) => ({ ...prev, [claim.repairClaimId]: false }));
    if (signedUrl) {
      setPreviewUrls((prev) => ({ ...prev, [claim.repairClaimId]: signedUrl }));
    }
  };

  const handleWithdraw = async (repairClaimId: string) => {
    if (withdrawingId) {
      return;
    }
    setWithdrawingId(repairClaimId);
    setActionError(null);
    const res = await withdrawMyRepairClaim(repairClaimId);
    setWithdrawingId(null);
    if (!res.ok) {
      setActionError(res.errorMessage ?? t("repairs.errors.unknown"));
      return;
    }
    setRefreshTick((n) => n + 1);
  };

  return (
    <section
      aria-label={t("repairs.myActivity.sectionTitle")}
      className="flex flex-col gap-4 border-t border-border pt-6"
    >
      <div className="flex flex-col gap-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <Wrench className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>{t("repairs.myActivity.sectionTitle")}</span>
        </h2>
        <p className="text-xs text-muted">{t("repairs.myActivity.sectionDescription")}</p>
      </div>

      {actionError ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg p-2.5 text-xs text-hazard-text"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{actionError}</span>
        </div>
      ) : null}

      {status === "loading" ? (
        <LoadingIndicator label={t("repairs.myActivity.loading")} />
      ) : status === "error" ? (
        <p className="text-xs text-muted">{t("repairs.myActivity.loadError")}</p>
      ) : claims.length === 0 && requests.length === 0 ? (
        <Card>
          <CardContent className="py-6">
            <EmptyState
              icon={<Wrench className="h-5 w-5" aria-hidden="true" />}
              title={t("repairs.myActivity.emptyTitle")}
              description={t("repairs.myActivity.emptyDescription")}
            />
          </CardContent>
        </Card>
      ) : (
        <div className="flex flex-col gap-4">
          {claims.length > 0 ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {claims.map((claim) => {
                const canWithdraw =
                  claim.submissionState === "submitted" &&
                  (claim.reviewState === "pending_verification" ||
                    claim.reviewState === "under_review" ||
                    claim.reviewState === "disputed");
                const previewUrl = previewUrls[claim.repairClaimId];

                return (
                  <Card key={claim.repairClaimId}>
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="text-base">
                          {isTelugu ? claim.categoryNameTe : claim.categoryNameEn}
                        </CardTitle>
                        <StatusIndicator
                          variant={
                            claim.submissionState === "withdrawn"
                              ? "neutral"
                              : claim.reviewState === "verified"
                                ? "verified_repair"
                                : claim.reviewState === "rejected" ||
                                    claim.reviewState === "disputed"
                                  ? "hazard"
                                  : "pending_verification"
                          }
                          label={
                            claim.submissionState === "withdrawn"
                              ? t("repairs.claimStates.withdrawn")
                              : t(`repairs.claimStates.${claim.reviewState}`)
                          }
                        />
                      </div>
                      <CardDescription>
                        {claim.submittedAt
                          ? t("repairs.claim.submittedAt", {
                              date: formatDateTime(claim.submittedAt, locale),
                            })
                          : ""}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-3 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        {claim.hazardLifecycleStatus !== "rejected" ? (
                          <HazardStatusBadge status={claim.hazardLifecycleStatus} />
                        ) : null}
                        <StatusIndicator
                          variant={
                            claim.evidenceAssessmentStatus === "evidence_validated"
                              ? "verified_repair"
                              : claim.evidenceAssessmentStatus === "technically_invalid"
                                ? "hazard"
                                : "neutral"
                          }
                          label={t(`myReports.assessmentStates.${claim.evidenceAssessmentStatus}`)}
                        />
                      </div>

                      {claim.claimNotes ? (
                        <p className="text-foreground">{claim.claimNotes}</p>
                      ) : null}

                      {claim.decisionReason ? (
                        <p className="text-muted">
                          <span className="font-medium text-foreground">
                            {t("repairs.myActivity.decisionReasonLabel")}:{" "}
                          </span>
                          {claim.decisionReason}
                        </p>
                      ) : null}

                      {previewUrl ? (
                        <div className="overflow-hidden rounded-[6px] border border-border bg-subtle/40">
                          <img
                            src={previewUrl}
                            alt={t("myReports.photoAlt")}
                            className="h-36 w-full object-cover"
                          />
                        </div>
                      ) : null}

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {!previewUrl && claim.storageBucket && claim.storageObjectPath ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={Boolean(loadingPreviews[claim.repairClaimId])}
                              onClick={() => {
                                void handleLoadPreview(claim);
                              }}
                            >
                              <ImageIcon className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{t("myReports.actions.loadPreview")}</span>
                            </Button>
                          ) : null}
                          {canWithdraw ? (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={withdrawingId === claim.repairClaimId}
                              onClick={() => {
                                void handleWithdraw(claim.repairClaimId);
                              }}
                            >
                              <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{t("repairs.actions.withdraw")}</span>
                            </Button>
                          ) : null}
                        </div>

                        <Button asChild variant="secondary" size="sm">
                          <Link to={`/hazards/${claim.hazardId}`}>
                            <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>{t("map.details.openFullRecord")}</span>
                          </Link>
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          ) : null}

          {requests.length > 0 ? (
            <div className="flex flex-col gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                <RotateCcw className="h-4 w-4 text-primary" aria-hidden="true" />
                <span>{t("repairs.myActivity.reopeningHeading")}</span>
              </h3>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {requests.map((req) => (
                  <Card key={req.requestId}>
                    <CardHeader>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <CardTitle className="text-sm">
                          {isTelugu ? req.categoryNameTe : req.categoryNameEn}
                        </CardTitle>
                        <StatusIndicator
                          variant={
                            req.reviewState === "approved"
                              ? "verified_repair"
                              : req.reviewState === "rejected"
                                ? "hazard"
                                : "pending_verification"
                          }
                          label={t(`repairs.reopenStates.${req.reviewState}`, {
                            defaultValue: req.reviewState,
                          })}
                        />
                      </div>
                      <CardDescription>
                        {t(`repairs.reopen.reasons.${req.reasonCode}`, {
                          defaultValue: req.reasonCode,
                        })}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-col gap-2 text-xs">
                      {req.requestNotes ? (
                        <p className="text-foreground">{req.requestNotes}</p>
                      ) : null}
                      {req.decisionReason ? (
                        <p className="text-muted">
                          <span className="font-medium text-foreground">
                            {t("repairs.myActivity.decisionReasonLabel")}:{" "}
                          </span>
                          {req.decisionReason}
                        </p>
                      ) : null}
                      <div className="pt-1">
                        <Button asChild variant="outline" size="sm">
                          <Link to={`/hazards/${req.hazardId}`}>
                            <span>{t("map.details.openFullRecord")}</span>
                          </Link>
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}
