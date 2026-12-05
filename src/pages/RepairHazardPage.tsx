import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  LocateFixed,
  MapPin,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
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
import { useBrowserGeolocation } from "@/features/map/hooks/useBrowserGeolocation";
import {
  fetchPublishedHazardDetail,
  type MapQueryErrorType,
} from "@/features/map/services/mapService";
import type { PublishedHazardDetailRecord } from "@/features/map/types";
import { formatCoordinates, haversineDistanceMeters } from "@/features/map/utils/geo";
import {
  discardDraftRepairClaim,
  fetchHazardRepairStatus,
  submitRepairClaimWorkflow,
} from "@/features/repairs/services/repairService";
import type {
  HazardRepairStatusSummary,
  RepairDraftRecoveryState,
  RepairLocationSource,
  RepairSubmissionStage,
  SubmittedRepairClaimResult,
} from "@/features/repairs/types";
import { PhotoEvidenceInput } from "@/features/reporting/components/PhotoEvidenceInput";
import type { CompressedEvidenceImage } from "@/features/reporting/types";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `repair-${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
}

export function RepairHazardPage() {
  const { hazardId } = useParams<{ hazardId: string }>();
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const isValidHazardId = Boolean(hazardId && UUID_REGEX.test(hazardId));

  const notesInputId = useId();

  const [fetched, setFetched] = useState<{
    forId: string;
    hazard: PublishedHazardDetailRecord | null;
    repairSummary: HazardRepairStatusSummary | null;
    errorType: MapQueryErrorType | null;
  } | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [image, setImage] = useState<CompressedEvidenceImage | null>(null);
  const [claimNotes, setClaimNotes] = useState("");
  const [useGpsOverride, setUseGpsOverride] = useState(false);

  const [idempotencyKey] = useState<string>(() => createIdempotencyKey());
  const [recoveryDraft, setRecoveryDraft] = useState<RepairDraftRecoveryState | null>(null);
  const [submissionStage, setSubmissionStage] = useState<RepairSubmissionStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<SubmittedRepairClaimResult | null>(null);

  const { locationState, requestLocation, clearLocation } = useBrowserGeolocation();

  useEffect(() => {
    if (!hazardId || !isValidHazardId) {
      return;
    }
    let active = true;
    const load = async () => {
      const [detailRes, statusRes] = await Promise.all([
        fetchPublishedHazardDetail(hazardId),
        fetchHazardRepairStatus(hazardId),
      ]);
      if (!active) {
        return;
      }
      setFetched({
        forId: hazardId,
        hazard: detailRes.hazard,
        repairSummary: statusRes.ok ? statusRes.data : null,
        errorType: detailRes.errorType,
      });
    };
    void load();
    return () => {
      active = false;
    };
  }, [hazardId, isValidHazardId, refreshNonce]);

  const activeData = isValidHazardId && fetched?.forId === hazardId ? fetched : null;
  const isLoading = isValidHazardId && activeData === null;
  const hazard = activeData?.hazard ?? null;
  const repairSummary = activeData?.repairSummary ?? null;
  const errorType = activeData?.errorType ?? null;

  const gpsReading =
    useGpsOverride && locationState.status === "granted" ? locationState.reading : null;
  const gpsDistanceMeters =
    hazard && gpsReading
      ? Math.round(
          haversineDistanceMeters(
            hazard.latitude,
            hazard.longitude,
            gpsReading.latitude,
            gpsReading.longitude,
          ),
        )
      : null;
  const isGpsOutOfProximity = gpsDistanceMeters !== null && gpsDistanceMeters > 250;

  const isSubmitting =
    submissionStage === "creating_draft" ||
    submissionStage === "uploading_photo" ||
    submissionStage === "finalizing";

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (!hazard || !image || isSubmitting || isGpsOutOfProximity) {
        if (!image) {
          setSubmitError(t("report.validation.photoRequired"));
        }
        return;
      }

      setSubmitError(null);
      const locationSource: RepairLocationSource = gpsReading
        ? "browser_gps"
        : "hazard_pin_verified";

      const result = await submitRepairClaimWorkflow(
        {
          idempotencyKey,
          hazardId: hazard.id,
          latitude: gpsReading ? gpsReading.latitude : null,
          longitude: gpsReading ? gpsReading.longitude : null,
          locationSource,
          gpsAccuracyMeters: gpsReading?.accuracyMeters ?? null,
          claimNotes,
          claimedRepairedAt: null,
          image,
        },
        recoveryDraft,
        setSubmissionStage,
      );

      if (!result.ok || !result.data) {
        setRecoveryDraft(result.recoveryDraft ?? null);
        setSubmissionStage("idle");
        if (result.recoveryDraft && !result.recoveryDraft.uploadedToStorage) {
          void discardDraftRepairClaim(
            result.recoveryDraft.repairClaimId,
            result.recoveryDraft.objectPath,
          );
          setRecoveryDraft(null);
        }
        setSubmitError(
          result.errorCode
            ? t(`repairs.errors.${result.errorCode}`, {
                defaultValue: result.errorMessage ?? t("repairs.errors.unknown"),
              })
            : (result.errorMessage ?? t("repairs.errors.unknown")),
        );
        return;
      }

      setRecoveryDraft(null);
      setSubmittedResult(result.data);
    },
    [
      hazard,
      image,
      isSubmitting,
      isGpsOutOfProximity,
      gpsReading,
      idempotencyKey,
      claimNotes,
      recoveryDraft,
      t,
    ],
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

  if (submittedResult) {
    return (
      <PageContainer variant="reading">
        <PageHeader
          badge={
            <StatusIndicator
              variant="pending_verification"
              label={t("repairs.submit.submittedBadge")}
            />
          }
          title={t("repairs.submit.successTitle")}
          description={t("repairs.submit.successDescription")}
        />
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <CheckCircle2 className="h-5 w-5 text-verified-text" aria-hidden="true" />
              <span>{categoryLabel}</span>
            </CardTitle>
            <CardDescription className="font-mono">{submittedResult.repairClaimId}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-xs">
            <p className="text-muted">{t("repairs.panel.unverifiedDisclaimer")}</p>
            <div className="flex flex-wrap items-center gap-2 pt-2">
              <Button asChild variant="primary" size="sm">
                <Link to={`/hazards/${hazard.id}`}>{t("repairs.submit.backToHazard")}</Link>
              </Button>
              <Button asChild variant="outline" size="sm">
                <Link to={ROUTE_PATHS.myReports}>{t("routes.myReports.label")}</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </PageContainer>
    );
  }

  const blockedReason =
    repairSummary && !repairSummary.canSubmitRepairClaim
      ? repairSummary.submitClaimBlockReason
      : null;

  return (
    <PageContainer variant="reading">
      <PageHeader
        badge={<StatusIndicator variant="info" label={t("repairs.submit.badge")} />}
        title={t("repairs.submit.title")}
        description={t("repairs.submit.description", { category: categoryLabel })}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to={`/hazards/${hazard.id}`}>
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
              <span>{t("repairs.submit.backToHazard")}</span>
            </Link>
          </Button>
        }
      />

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">{categoryLabel}</CardTitle>
              <CardDescription className="font-mono">
                {formatCoordinates(hazard.latitude, hazard.longitude)}
              </CardDescription>
            </div>
            <HazardStatusBadge status={hazard.lifecycleStatus} />
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg p-3 text-xs text-pending-text">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t("report.safety.trafficWarning")}</span>
          </div>

          {blockedReason ? (
            <div className="flex flex-col gap-3 rounded-[6px] border border-border bg-subtle/40 p-3 text-xs">
              <span className="font-medium text-foreground">
                {t(`repairs.blockReasons.${blockedReason}`, {
                  defaultValue: t("repairs.blockReasons.open_repair_claim_exists"),
                })}
              </span>
              <div>
                <Button asChild variant="outline" size="sm">
                  <Link to={`/hazards/${hazard.id}`}>{t("repairs.submit.backToHazard")}</Link>
                </Button>
              </div>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                void handleSubmit(e);
              }}
              className="flex flex-col gap-5"
            >
              <div className="flex flex-col gap-2">
                <h2 className="text-sm font-semibold text-foreground">
                  {t("repairs.submit.photoSectionTitle")}
                </h2>
                <p className="text-xs text-muted">{t("repairs.submit.photoSectionHint")}</p>
                <PhotoEvidenceInput
                  image={image}
                  disabled={isSubmitting}
                  onImageChange={setImage}
                />
              </div>

              <div className="flex flex-col gap-2 rounded-[6px] border border-border bg-subtle/20 p-3 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <MapPin className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                    <span>{t("repairs.submit.locationSectionTitle")}</span>
                  </div>
                  {!useGpsOverride ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => {
                        setUseGpsOverride(true);
                        requestLocation();
                      }}
                    >
                      <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t("repairs.submit.verifyWithGps")}</span>
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isSubmitting}
                      onClick={() => {
                        setUseGpsOverride(false);
                        clearLocation();
                      }}
                    >
                      <span>{t("repairs.submit.useHazardLocation")}</span>
                    </Button>
                  )}
                </div>

                {!useGpsOverride ? (
                  <p className="text-muted">
                    {t("repairs.submit.usingHazardPin", {
                      coords: formatCoordinates(hazard.latitude, hazard.longitude),
                    })}
                  </p>
                ) : locationState.status === "locating" ? (
                  <LoadingIndicator label={t("map.controls.locating")} />
                ) : locationState.status === "granted" ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-foreground">
                      {t("repairs.submit.gpsMatchedCoords", {
                        coords: formatCoordinates(
                          locationState.reading.latitude,
                          locationState.reading.longitude,
                        ),
                        meters: gpsDistanceMeters ?? 0,
                      })}
                    </span>
                    {isGpsOutOfProximity ? (
                      <span className="font-medium text-hazard-text" role="alert">
                        {t("repairs.errors.too_far_from_hazard")}
                      </span>
                    ) : null}
                  </div>
                ) : locationState.status === "error" ? (
                  <span className="text-pending-text">
                    {t(`map.location.errors.${locationState.reason}`)}
                  </span>
                ) : null}
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={notesInputId} className="text-xs font-medium text-foreground">
                  {t("repairs.submit.notesLabel")}
                </label>
                <textarea
                  id={notesInputId}
                  rows={3}
                  maxLength={1000}
                  disabled={isSubmitting}
                  value={claimNotes}
                  onChange={(e) => setClaimNotes(e.target.value)}
                  placeholder={t("repairs.submit.notesPlaceholder")}
                  className="w-full rounded-[6px] border border-border bg-surface px-3 py-2 text-xs text-foreground placeholder:text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                />
              </div>

              {submitError ? (
                <div
                  role="alert"
                  className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg p-2.5 text-xs text-hazard-text"
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                <span className="text-xs text-muted">
                  {isSubmitting
                    ? t(`repairs.submit.stages.${submissionStage}`)
                    : t("repairs.submit.noAutoResolveNote")}
                </span>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={!image || isSubmitting || isGpsOutOfProximity}
                >
                  <Wrench className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {isSubmitting
                      ? t(`repairs.submit.stages.${submissionStage}`)
                      : t("repairs.actions.submitClaim")}
                  </span>
                </Button>
              </div>
            </form>
          )}
        </CardContent>
      </Card>
    </PageContainer>
  );
}
