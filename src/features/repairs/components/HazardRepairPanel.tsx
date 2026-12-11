import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  HelpCircle,
  History,
  Info,
  RotateCcw,
  ShieldAlert,
  Wrench,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import {
  fetchHazardLifecycleHistory,
  fetchHazardRepairStatus,
  submitHazardReopeningRequest,
  submitRepairVerification,
  withdrawMyRepairClaim,
  type RepairErrorCode,
} from "@/features/repairs/services/repairService";
import type {
  HazardLifecycleEventRecord,
  HazardRepairStatusSummary,
  ReopeningReasonCode,
  RepairVerificationOutcome,
} from "@/features/repairs/types";
import { PhotoEvidenceInput } from "@/features/reporting/components/PhotoEvidenceInput";
import type { CompressedEvidenceImage } from "@/features/reporting/types";

interface HazardRepairPanelProps {
  hazardId: string;
  onLifecycleChanged?: () => void;
}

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

function getClaimStateBadgeVariant(
  state: string,
): "info" | "pending_verification" | "verified_repair" | "hazard" | "neutral" {
  switch (state) {
    case "verified":
      return "verified_repair";
    case "rejected":
    case "disputed":
      return "hazard";
    case "under_review":
    case "pending_verification":
      return "pending_verification";
    default:
      return "neutral";
  }
}

export function HazardRepairPanel({ hazardId, onLifecycleChanged }: HazardRepairPanelProps) {
  const { t, i18n } = useTranslation("common");
  const auth = useOptionalAuth();
  const isSignedIn = auth?.status === "authenticated" && Boolean(auth.user);
  const authUserId = auth?.user?.id ?? null;
  const language = i18n.resolvedLanguage ?? "en";

  const verifyNoteId = useId();
  const reopenReasonId = useId();
  const reopenNoteId = useId();

  const [fetched, setFetched] = useState<{
    forHazardId: string;
    summary: HazardRepairStatusSummary | null;
    events: HazardLifecycleEventRecord[];
    errorCode: RepairErrorCode | null;
  } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const [verifyNoteDraft, setVerifyNoteDraft] = useState("");
  const [verifyNoteDirty, setVerifyNoteDirty] = useState(false);
  const [verifyPhoto, setVerifyPhoto] = useState<CompressedEvidenceImage | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const [verifyErrorCode, setVerifyErrorCode] = useState<RepairErrorCode | null>(null);
  const [verifySuccessMsg, setVerifySuccessMsg] = useState<string | null>(null);

  const [isWithdrawing, setIsWithdrawing] = useState(false);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);

  const [reopenReason, setReopenReason] = useState<ReopeningReasonCode>("recurring_damage");
  const [reopenNotes, setReopenNotes] = useState("");
  const [reopenPhoto, setReopenPhoto] = useState<CompressedEvidenceImage | null>(null);
  const [isSubmittingReopen, setIsSubmittingReopen] = useState(false);
  const [reopenError, setReopenError] = useState<string | null>(null);
  const [reopenSubmitted, setReopenSubmitted] = useState(false);

  const activeData = fetched && fetched.forHazardId === hazardId ? fetched : null;
  const isLoading = activeData === null;
  const summary = activeData?.summary ?? null;
  const events = activeData?.events ?? [];
  const loadError = activeData?.errorCode ?? null;

  useEffect(() => {
    let active = true;
    const loadAll = async () => {
      const [statusRes, historyRes] = await Promise.all([
        fetchHazardRepairStatus(hazardId),
        fetchHazardLifecycleHistory(hazardId),
      ]);
      if (!active) {
        return;
      }
      if (!statusRes.ok) {
        setFetched({
          forHazardId: hazardId,
          summary: null,
          events: [],
          errorCode: statusRes.errorCode ?? "unknown",
        });
        return;
      }
      setFetched({
        forHazardId: hazardId,
        summary: statusRes.data,
        events: historyRes.ok && historyRes.data ? historyRes.data : [],
        errorCode: null,
      });
      setVerifyNoteDraft(statusRes.data?.myVerificationNotes ?? "");
      setVerifyNoteDirty(false);
    };
    void loadAll();
    return () => {
      active = false;
    };
  }, [hazardId, authUserId, refreshTick]);

  const handleVerifySubmit = useCallback(
    async (outcome: RepairVerificationOutcome) => {
      if (!summary?.activeClaimId || isVerifying) {
        return;
      }
      setIsVerifying(true);
      setVerifyErrorCode(null);
      setVerifySuccessMsg(null);
      const trimmedVerifyNote = verifyNoteDirty
        ? verifyNoteDraft
        : verifyNoteDraft.trim() || summary.myVerificationNotes;
      const res = verifyPhoto
        ? await submitRepairVerification(
            summary.activeClaimId,
            outcome,
            trimmedVerifyNote,
            verifyPhoto,
          )
        : await submitRepairVerification(summary.activeClaimId, outcome, trimmedVerifyNote);
      setIsVerifying(false);
      if (!res.ok) {
        setVerifyErrorCode(res.errorCode ?? "unknown");
        return;
      }
      if (verifyPhoto?.previewUrl) {
        URL.revokeObjectURL(verifyPhoto.previewUrl);
      }
      setVerifyPhoto(null);
      setVerifySuccessMsg(t("repairs.verification.savedNotice"));
      setVerifyNoteDirty(false);
      setRefreshTick((n) => n + 1);
      onLifecycleChanged?.();
    },
    [summary, isVerifying, verifyNoteDirty, verifyNoteDraft, verifyPhoto, t, onLifecycleChanged],
  );

  const handleWithdrawClaim = useCallback(async () => {
    if (!summary?.activeClaimId || isWithdrawing) {
      return;
    }
    setIsWithdrawing(true);
    setWithdrawError(null);
    const res = await withdrawMyRepairClaim(summary.activeClaimId);
    setIsWithdrawing(false);
    if (!res.ok) {
      setWithdrawError(res.errorMessage ?? t("repairs.errors.unknown"));
      return;
    }
    setRefreshTick((n) => n + 1);
    onLifecycleChanged?.();
  }, [summary, isWithdrawing, t, onLifecycleChanged]);

  const handleReopenSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (isSubmittingReopen) {
        return;
      }
      const trimmed = reopenNotes.trim();
      if (trimmed.length < 5) {
        setReopenError(t("repairs.reopen.notesMinError"));
        return;
      }
      if (!reopenPhoto) {
        setReopenError(t("repairs.reopen.photoRequiredError"));
        return;
      }
      setIsSubmittingReopen(true);
      setReopenError(null);
      const res = await submitHazardReopeningRequest(hazardId, reopenReason, trimmed, reopenPhoto);
      setIsSubmittingReopen(false);
      if (!res.ok) {
        setReopenError(res.errorMessage ?? t("repairs.errors.unknown"));
        return;
      }
      if (reopenPhoto.previewUrl) {
        URL.revokeObjectURL(reopenPhoto.previewUrl);
      }
      setReopenPhoto(null);
      setReopenSubmitted(true);
      setReopenNotes("");
      setRefreshTick((n) => n + 1);
      onLifecycleChanged?.();
    },
    [hazardId, reopenReason, reopenNotes, reopenPhoto, isSubmittingReopen, t, onLifecycleChanged],
  );

  if (isLoading) {
    return (
      <section className="rounded-[6px] border border-border bg-subtle/20 p-3.5">
        <LoadingIndicator label={t("repairs.panel.loading")} />
      </section>
    );
  }

  if (loadError || !summary) {
    return (
      <section className="rounded-[6px] border border-border bg-subtle/20 p-3.5 text-xs text-muted">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 shrink-0 text-pending-text" aria-hidden="true" />
          <span>{t("repairs.panel.loadUnavailable")}</span>
        </div>
      </section>
    );
  }

  const isUnverifiedRepairStage =
    summary.hazardLifecycleStatus === "repair_reported" ||
    summary.hazardLifecycleStatus === "awaiting_verification";

  return (
    <section
      aria-label={t("repairs.panel.sectionTitle")}
      className="flex flex-col gap-4 rounded-[8px] border border-border bg-card p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Wrench className="h-4 w-4 text-accent" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            {t("repairs.panel.sectionTitle")}
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-[6px] border border-border bg-subtle px-2 py-0.5 text-xs font-medium text-foreground">
            {t("repairs.panel.episodeBadge", { count: summary.currentLifecycleEpisode })}
          </span>
          {summary.reopenCount > 0 ? (
            <span className="rounded-[6px] border border-border bg-subtle px-2 py-0.5 text-xs text-muted">
              {t("repairs.panel.reopenCountBadge", { count: summary.reopenCount })}
            </span>
          ) : null}
        </div>
      </div>

      {isUnverifiedRepairStage ? (
        <div className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg p-2.5 text-xs text-pending-text">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("repairs.panel.unverifiedDisclaimer")}</span>
        </div>
      ) : null}

      {summary.activeClaimId ? (
        <div className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/30 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-foreground">
              {t("repairs.claim.activeHeading")}
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {summary.activeClaimReviewState ? (
                <StatusIndicator
                  variant={getClaimStateBadgeVariant(summary.activeClaimReviewState)}
                  label={t(`repairs.claimStates.${summary.activeClaimReviewState}`)}
                />
              ) : null}
              {summary.activeClaimEvidenceStatus ? (
                <StatusIndicator
                  variant={
                    summary.activeClaimEvidenceStatus === "evidence_validated"
                      ? "verified_repair"
                      : summary.activeClaimEvidenceStatus === "technically_invalid"
                        ? "hazard"
                        : "neutral"
                  }
                  label={t(`myReports.assessmentStates.${summary.activeClaimEvidenceStatus}`)}
                />
              ) : null}
            </div>
          </div>

          {summary.activeClaimSubmittedAt ? (
            <div className="flex items-center gap-1.5 text-muted">
              <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                {t("repairs.claim.submittedAt", {
                  date: formatDateTime(summary.activeClaimSubmittedAt, language),
                })}
              </span>
            </div>
          ) : null}

          {summary.activeClaimNotes ? (
            <p className="rounded-[6px] border border-border bg-card p-2 text-foreground">
              {summary.activeClaimNotes}
            </p>
          ) : null}

          {summary.isMyActiveClaim &&
          summary.activeClaimReviewState !== "verified" &&
          summary.activeClaimReviewState !== "rejected" ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2">
              <span className="text-muted">{t("repairs.claim.selfOwnerNotice")}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isWithdrawing}
                onClick={() => {
                  void handleWithdrawClaim();
                }}
              >
                <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>
                  {isWithdrawing ? t("repairs.actions.withdrawing") : t("repairs.actions.withdraw")}
                </span>
              </Button>
            </div>
          ) : null}

          {withdrawError ? (
            <p className="text-hazard-text" role="alert">
              {withdrawError}
            </p>
          ) : null}

          {/* Independent Repair Verification Tally & Controls */}
          <div className="flex flex-col gap-2.5 border-t border-border pt-2.5">
            <span className="font-semibold text-foreground">
              {t("repairs.verification.tallyHeading")}
            </span>
            <p className="text-muted">
              {t("repairs.verification.consensusHint", {
                count: summary.requiredRepairConfirmations ?? 2,
              })}
            </p>
            <div className="grid grid-cols-2 divide-x divide-y divide-border border border-border bg-subtle/20 sm:grid-cols-4 sm:divide-y-0">
              <div className="p-2.5">
                <div className="text-muted">{t("repairs.outcomes.confirmed_repaired")}</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {summary.confirmedRepairedCount}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-muted">{t("repairs.outcomes.incomplete_repair")}</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {summary.incompleteRepairCount}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-muted">{t("repairs.outcomes.still_damaged")}</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {summary.stillDamagedCount}
                </div>
              </div>
              <div className="p-2.5">
                <div className="text-muted">{t("repairs.outcomes.inconclusive")}</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
                  {summary.inconclusiveCount}
                </div>
              </div>
            </div>

            <div className="flex flex-col gap-2.5 pt-1">
              {!isSignedIn ? (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-subtle/40 p-2.5">
                  <span className="text-muted">{t("repairs.verification.signInPrompt")}</span>
                  <Button asChild variant="outline" size="sm">
                    <Link to={ROUTE_PATHS.login}>{t("routes.login.label")}</Link>
                  </Button>
                </div>
              ) : !summary.canVerifyRepair ? (
                <p className="rounded-[6px] border border-border bg-subtle/40 p-2.5 text-muted">
                  {t(`repairs.blockReasons.${summary.verifyBlockReason}`, {
                    defaultValue: t("repairs.blockReasons.no_open_repair_claim"),
                  })}
                </p>
              ) : (
                <>
                  {summary.myVerificationOutcome ? (
                    <div className="font-medium text-foreground">
                      {t("repairs.verification.yourVote", {
                        outcome: t(`repairs.outcomes.${summary.myVerificationOutcome}`),
                      })}
                    </div>
                  ) : null}

                  <div className="flex flex-col gap-1">
                    <label htmlFor={verifyNoteId} className="font-medium text-foreground">
                      {t("repairs.verification.noteLabel")}
                    </label>
                    <textarea
                      id={verifyNoteId}
                      rows={2}
                      maxLength={1000}
                      value={verifyNoteDraft}
                      onChange={(e) => {
                        setVerifyNoteDraft(e.target.value);
                        setVerifyNoteDirty(true);
                      }}
                      placeholder={t("repairs.verification.notePlaceholder")}
                      className="w-full rounded-[6px] border border-border-strong bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                    />
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="font-medium text-foreground">
                      {t("repairs.verification.photoLabel")}
                    </span>
                    <PhotoEvidenceInput
                      image={verifyPhoto}
                      disabled={isVerifying}
                      onImageChange={setVerifyPhoto}
                    />
                  </div>
                </>
              )}

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Button
                  type="button"
                  size="sm"
                  variant={
                    summary.myVerificationOutcome === "confirmed_repaired" ? "primary" : "outline"
                  }
                  disabled={!isSignedIn || !summary.canVerifyRepair || isVerifying}
                  onClick={() => void handleVerifySubmit("confirmed_repaired")}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.outcomes.confirmed_repaired")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={
                    summary.myVerificationOutcome === "incomplete_repair" ? "primary" : "outline"
                  }
                  disabled={!isSignedIn || !summary.canVerifyRepair || isVerifying}
                  onClick={() => void handleVerifySubmit("incomplete_repair")}
                >
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.outcomes.incomplete_repair")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={
                    summary.myVerificationOutcome === "still_damaged" ? "primary" : "outline"
                  }
                  disabled={!isSignedIn || !summary.canVerifyRepair || isVerifying}
                  onClick={() => void handleVerifySubmit("still_damaged")}
                >
                  <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.outcomes.still_damaged")}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={summary.myVerificationOutcome === "inconclusive" ? "primary" : "outline"}
                  disabled={!isSignedIn || !summary.canVerifyRepair || isVerifying}
                  onClick={() => void handleVerifySubmit("inconclusive")}
                >
                  <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.outcomes.inconclusive")}</span>
                </Button>
              </div>

              {verifySuccessMsg ? (
                <p className="font-medium text-verified-text">{verifySuccessMsg}</p>
              ) : null}
              {verifyErrorCode ? (
                <p className="font-medium text-hazard-text" role="alert">
                  {t(`repairs.errors.${verifyErrorCode}`, {
                    defaultValue: t("repairs.errors.unknown"),
                  })}
                </p>
              ) : null}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-subtle/30 p-3 text-xs">
          <span className="text-muted">{t("repairs.claim.noneActive")}</span>
          {!isSignedIn ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="primary" size="sm" disabled>
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.actions.reportRepair")}</span>
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link to={ROUTE_PATHS.login}>{t("routes.login.label")}</Link>
                </Button>
              </div>
              <span className="text-muted">{t("repairs.claim.signInToReport")}</span>
            </div>
          ) : summary.canSubmitRepairClaim ? (
            <div>
              <Button asChild variant="primary" size="sm">
                <Link to={`/hazards/${hazardId}/repair`}>
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.actions.reportRepair")}</span>
                </Link>
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              <div>
                <Button type="button" variant="primary" size="sm" disabled>
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t("repairs.actions.reportRepair")}</span>
                </Button>
              </div>
              <span className="text-muted">
                {t(`repairs.blockReasons.${summary.submitClaimBlockReason}`, {
                  defaultValue: t("repairs.blockReasons.open_repair_claim_exists"),
                })}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Reopening Request Workflow on Resolved Hazards */}
      {summary.hazardLifecycleStatus === "repair_verified" ? (
        <div className="flex flex-col gap-2.5 rounded-[6px] border border-border bg-subtle/20 p-3 text-xs">
          <div className="flex items-center gap-2 font-semibold text-foreground">
            <RotateCcw className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>{t("repairs.reopen.heading")}</span>
          </div>
          {summary.hasPendingReopeningRequest || reopenSubmitted ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg p-2 text-pending-text">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t("repairs.reopen.pendingNotice")}</span>
            </div>
          ) : !isSignedIn ? (
            <span className="text-muted">{t("repairs.reopen.signInPrompt")}</span>
          ) : summary.canRequestReopening ? (
            <form
              onSubmit={(e) => {
                void handleReopenSubmit(e);
              }}
              className="flex flex-col gap-2"
            >
              <div className="flex flex-col gap-1">
                <label htmlFor={reopenReasonId} className="font-medium text-foreground">
                  {t("repairs.reopen.reasonLabel")}
                </label>
                <select
                  id={reopenReasonId}
                  value={reopenReason}
                  onChange={(e) => setReopenReason(e.target.value as ReopeningReasonCode)}
                  className="rounded-[6px] border border-border-strong bg-card px-2.5 py-1.5 text-xs text-foreground"
                >
                  <option value="recurring_damage">
                    {t("repairs.reopen.reasons.recurring_damage")}
                  </option>
                  <option value="incomplete_repair_observed">
                    {t("repairs.reopen.reasons.incomplete_repair_observed")}
                  </option>
                  <option value="incorrectly_marked_resolved">
                    {t("repairs.reopen.reasons.incorrectly_marked_resolved")}
                  </option>
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={reopenNoteId} className="font-medium text-foreground">
                  {t("repairs.reopen.notesLabel")}
                </label>
                <textarea
                  id={reopenNoteId}
                  rows={2}
                  maxLength={800}
                  value={reopenNotes}
                  onChange={(e) => setReopenNotes(e.target.value)}
                  placeholder={t("repairs.reopen.notesPlaceholder")}
                  className="rounded-[6px] border border-border-strong bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted"
                />
              </div>
              <div className="flex flex-col gap-1">
                <span className="font-medium text-foreground">
                  {t("repairs.reopen.photoLabel")}
                </span>
                <PhotoEvidenceInput
                  image={reopenPhoto}
                  disabled={isSubmittingReopen}
                  onImageChange={setReopenPhoto}
                />
              </div>
              {reopenError ? (
                <p className="font-medium text-hazard-text" role="alert">
                  {reopenError}
                </p>
              ) : null}
              <div>
                <Button type="submit" variant="outline" size="sm" disabled={isSubmittingReopen}>
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {isSubmittingReopen
                      ? t("repairs.actions.submittingReopen")
                      : t("repairs.actions.requestReopen")}
                  </span>
                </Button>
              </div>
            </form>
          ) : (
            <span className="text-muted">
              {t(`repairs.blockReasons.${summary.reopenBlockReason}`, {
                defaultValue: t("repairs.blockReasons.not_repair_verified"),
              })}
            </span>
          )}
        </div>
      ) : null}

      {/* Sanitized Lifecycle History Timeline */}
      <div className="flex flex-col gap-3 border-t border-border pt-4 text-xs">
        <div className="flex items-center gap-1.5 font-semibold text-foreground">
          <History className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
          <span>{t("repairs.timeline.heading")}</span>
        </div>

        {events.length === 0 ? (
          <p className="text-muted">{t("repairs.timeline.empty")}</p>
        ) : (
          <ol className="relative ml-1.5 flex flex-col gap-4 border-l border-border pl-5">
            {events.map((ev) => (
              <li key={ev.eventId} className="relative flex flex-col gap-1">
                <span
                  aria-hidden="true"
                  className="absolute top-1 -left-[25px] h-2 w-2 rounded-[2px] border border-border-strong bg-primary"
                />
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {t(`repairs.eventTypes.${ev.eventType}`, { defaultValue: ev.eventType })}
                  </span>
                  <span className="text-muted">{formatDateTime(ev.occurredAt, language)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2.5 text-muted">
                  <span>{t("repairs.panel.episodeBadge", { count: ev.lifecycleEpisode })}</span>
                  <span>{t("repairs.timeline.actorRole", { role: ev.actorRoleSnapshot })}</span>
                  {ev.newLifecycleStatus && ev.newLifecycleStatus !== "rejected" ? (
                    <HazardStatusBadge status={ev.newLifecycleStatus} />
                  ) : null}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
