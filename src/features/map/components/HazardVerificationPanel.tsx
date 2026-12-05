import { AlertTriangle, CheckCircle2, Flag, Info, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { Button } from "@/components/ui/Button";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { ROUTE_PATHS } from "@/config/routes";
import { useOptionalAuth } from "@/features/auth/hooks/useAuth";
import {
  fetchHazardVerificationSummary,
  submitHazardVerification,
  type VerificationErrorCode,
} from "@/features/map/services/mapService";
import type {
  CommunityVerificationStance,
  HazardCommunityVerificationSummary,
} from "@/features/map/types";
import { PhotoEvidenceInput } from "@/features/reporting/components/PhotoEvidenceInput";
import type { CompressedEvidenceImage } from "@/features/reporting/types";

interface HazardVerificationPanelProps {
  hazardId: string;
  onSummaryUpdated?: (summary: HazardCommunityVerificationSummary) => void;
}

export function HazardVerificationPanel({
  hazardId,
  onSummaryUpdated,
}: HazardVerificationPanelProps) {
  const { t } = useTranslation("common");
  const auth = useOptionalAuth();
  const isSignedIn = auth?.status === "authenticated" && Boolean(auth.user);
  const noteInputId = useId();

  const [fetched, setFetched] = useState<{
    forHazardId: string;
    summary: HazardCommunityVerificationSummary | null;
    errorCode: VerificationErrorCode | null;
  } | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteDirty, setNoteDirty] = useState(false);
  const [supportingPhoto, setSupportingPhoto] = useState<CompressedEvidenceImage | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitErrorCode, setSubmitErrorCode] = useState<VerificationErrorCode | null>(null);
  const [submitSuccessNote, setSubmitSuccessNote] = useState<string | null>(null);

  const activeState = fetched && fetched.forHazardId === hazardId ? fetched : null;
  const isLoading = activeState === null;
  const summary = activeState?.summary ?? null;
  const loadErrorCode = activeState?.errorCode ?? null;

  const authUserId = auth?.user?.id ?? null;

  useEffect(() => {
    let active = true;
    const loadSummary = async () => {
      const response = await fetchHazardVerificationSummary(hazardId);
      if (!active) {
        return;
      }
      if (!response.ok || !response.summary) {
        setFetched({
          forHazardId: hazardId,
          summary: null,
          errorCode: response.errorCode ?? "unknown",
        });
        return;
      }
      setFetched({
        forHazardId: hazardId,
        summary: response.summary,
        errorCode: null,
      });
      setNoteDraft(response.summary.myNote ?? "");
      setNoteDirty(false);
      onSummaryUpdated?.(response.summary);
    };
    void loadSummary();
    return () => {
      active = false;
    };
  }, [hazardId, authUserId, refreshTick, onSummaryUpdated]);

  const handleSubmit = useCallback(
    async (stance: CommunityVerificationStance) => {
      if (isSubmitting) {
        return;
      }
      setIsSubmitting(true);
      setSubmitErrorCode(null);
      setSubmitSuccessNote(null);

      const trimmedNote = noteDirty ? noteDraft : noteDraft.trim() || summary?.myNote || null;
      const response = supportingPhoto
        ? await submitHazardVerification(hazardId, stance, trimmedNote, supportingPhoto)
        : await submitHazardVerification(hazardId, stance, trimmedNote);
      setIsSubmitting(false);

      if (!response.ok || !response.result) {
        setSubmitErrorCode(response.errorCode ?? "unknown");
        return;
      }

      if (supportingPhoto?.previewUrl) {
        URL.revokeObjectURL(supportingPhoto.previewUrl);
      }
      setSupportingPhoto(null);

      const nextSummary: HazardCommunityVerificationSummary = {
        hazardId: response.result.hazardId,
        stillExistsCount: response.result.stillExistsCount,
        incorrectInfoCount: response.result.incorrectInfoCount,
        independentConfirmationCount: response.result.independentConfirmationCount,
        myStance: response.result.myStance,
        myNote: response.result.myNote,
        myUpdatedAt: response.result.updatedAt,
        isOriginalReporter: summary?.isOriginalReporter ?? false,
        canVerify: true,
        eligibilityReason: summary?.eligibilityReason ?? "eligible",
        hasOpenConflict:
          response.result.stillExistsCount > 0 && response.result.incorrectInfoCount > 0,
        requiredConfirmations: summary?.requiredConfirmations ?? 2,
        consequentialEligible: summary?.consequentialEligible,
        consequentialBlockReason: summary?.consequentialBlockReason,
        hasMySupportingPhoto: Boolean(supportingPhoto) || summary?.hasMySupportingPhoto,
      };

      setFetched({
        forHazardId: hazardId,
        summary: nextSummary,
        errorCode: null,
      });
      setNoteDraft(response.result.myNote ?? "");
      setNoteDirty(false);
      onSummaryUpdated?.(nextSummary);

      setSubmitSuccessNote(
        response.result.isCountedIndependent
          ? t("map.verification.savedCounted")
          : t("map.verification.savedUnweighted"),
      );
    },
    [hazardId, isSubmitting, noteDirty, noteDraft, onSummaryUpdated, summary, supportingPhoto, t],
  );

  if (isLoading) {
    return (
      <div className="rounded-[6px] border border-border bg-subtle/20 p-3">
        <LoadingIndicator label={t("map.verification.loading")} />
      </div>
    );
  }

  if (loadErrorCode || !summary) {
    return (
      <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-subtle/20 p-3 text-xs">
        <div className="flex items-start gap-2 text-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("map.verification.unavailableSummary")}</span>
        </div>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setRefreshTick((n) => n + 1)}
          >
            {t("common.retry")}
          </Button>
        </div>
      </div>
    );
  }

  const canAct = isSignedIn && summary.canVerify;
  const requiredConfirmations = summary.requiredConfirmations ?? 2;
  const blockedNoticeKey = !isSignedIn
    ? null
    : summary.isOriginalReporter || summary.eligibilityReason === "self_reporter"
      ? "map.verification.blocked.selfReporter"
      : summary.eligibilityReason === "not_on_pilot_allowlist"
        ? "map.verification.blocked.pilotRestricted"
        : summary.eligibilityReason === "account_restricted"
          ? "map.verification.blocked.accountRestricted"
          : summary.eligibilityReason === "hazard_not_open_for_verification" ||
              summary.eligibilityReason === "hazard_not_found" ||
              summary.eligibilityReason === "hazard_closed"
            ? "map.verification.blocked.hazardClosed"
            : null;

  return (
    <section
      aria-label={t("map.verification.sectionTitle")}
      className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/20 p-3 text-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
          <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
          <span>{t("map.verification.sectionTitle")}</span>
        </h3>
      </div>

      <dl className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <div className="rounded-[6px] border border-border bg-card p-2">
          <dt className="text-muted">{t("map.verification.stillExistsLabel")}</dt>
          <dd className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
            {summary.stillExistsCount}
          </dd>
        </div>
        <div className="rounded-[6px] border border-border bg-card p-2">
          <dt className="text-muted">{t("map.verification.incorrectInfoLabel")}</dt>
          <dd className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
            {summary.incorrectInfoCount}
          </dd>
        </div>
        <div className="rounded-[6px] border border-border bg-card p-2">
          <dt className="text-muted">{t("map.verification.trustedCountLabel")}</dt>
          <dd className="mt-0.5 text-sm font-semibold text-foreground tabular-nums">
            {summary.independentConfirmationCount} / {requiredConfirmations}
          </dd>
        </div>
      </dl>

      <p className="leading-relaxed text-muted">
        {t("map.verification.consensusRequirementHint", { count: requiredConfirmations })}
      </p>

      {isSignedIn &&
      canAct &&
      summary.consequentialEligible === false &&
      summary.consequentialBlockReason &&
      summary.consequentialBlockReason !== "eligible" ? (
        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-card p-2.5 text-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            {t(`map.verification.eligibilityReasons.${summary.consequentialBlockReason}`, {
              defaultValue: t("map.verification.savedUnweighted"),
            })}
          </span>
        </div>
      ) : null}

      {summary.hasOpenConflict ? (
        <div className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg p-2.5 text-pending-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("map.verification.conflictNotice")}</span>
        </div>
      ) : null}

      {!isSignedIn ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card p-2.5">
          <span className="text-muted">{t("map.verification.signInPrompt")}</span>
          <Button asChild variant="outline" size="sm">
            <Link to={ROUTE_PATHS.login}>{t("nav.actions.login")}</Link>
          </Button>
        </div>
      ) : blockedNoticeKey ? (
        <div className="flex items-start gap-2 rounded-[6px] border border-border bg-card p-2.5 text-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t(blockedNoticeKey)}</span>
        </div>
      ) : canAct ? (
        <div className="flex flex-col gap-2.5 rounded-[6px] border border-border bg-card p-2.5">
          <div className="flex flex-col gap-1">
            <label htmlFor={noteInputId} className="font-medium text-foreground">
              {t("map.verification.noteLabel")}
            </label>
            <textarea
              id={noteInputId}
              rows={2}
              maxLength={300}
              value={noteDraft}
              onChange={(e) => {
                setNoteDraft(e.target.value);
                setNoteDirty(true);
              }}
              placeholder={t("map.verification.notePlaceholder")}
              className="w-full rounded-[6px] border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="font-medium text-foreground">
              {t("map.verification.supportingPhotoLabel")}
            </span>
            <PhotoEvidenceInput
              image={supportingPhoto}
              disabled={isSubmitting}
              onImageChange={setSupportingPhoto}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={summary.myStance === "still_exists" ? "primary" : "outline"}
              disabled={isSubmitting}
              aria-pressed={summary.myStance === "still_exists"}
              onClick={() => {
                void handleSubmit("still_exists");
              }}
            >
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.verification.actions.stillExists")}</span>
            </Button>

            <Button
              type="button"
              size="sm"
              variant={summary.myStance === "incorrect_info" ? "primary" : "outline"}
              disabled={isSubmitting}
              aria-pressed={summary.myStance === "incorrect_info"}
              onClick={() => {
                void handleSubmit("incorrect_info");
              }}
            >
              <Flag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t("map.verification.actions.incorrectInfo")}</span>
            </Button>
          </div>

          {summary.myStance ? (
            <p className="text-muted">
              {t("map.verification.currentStance", {
                stance: t(`map.verification.stances.${summary.myStance}`),
              })}
            </p>
          ) : null}

          {submitSuccessNote ? (
            <div
              role="status"
              className="flex items-start gap-2 rounded-[6px] border border-verified-border bg-verified-bg px-2.5 py-2 text-verified-text"
            >
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{submitSuccessNote}</span>
            </div>
          ) : null}

          {submitErrorCode ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-2.5 py-2 text-hazard-text"
            >
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t(`map.verification.errors.${submitErrorCode}`)}</span>
            </div>
          ) : null}
        </div>
      ) : null}

      <p className="leading-relaxed text-muted">{t("map.verification.disclaimer")}</p>
    </section>
  );
}
