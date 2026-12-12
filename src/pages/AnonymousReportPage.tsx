import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Info,
  Map as MapIcon,
  RotateCcw,
  Send,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { Select, type SelectOption } from "@/components/ui/Select";
import { StatusIndicator } from "@/components/ui/StatusIndicator";
import { Textarea } from "@/components/ui/Textarea";
import { ROUTE_PATHS } from "@/config/routes";
import { getConfiguredTurnstileSiteKey } from "@/config/turnstile";
import { TurnstileWidget } from "@/features/anonymousReporting/components/TurnstileWidget";
import {
  fetchAnonymousReportingStatus,
  submitAnonymousHazardReport,
} from "@/features/anonymousReporting/services/anonymousReportingService";
import type {
  AnonymousReportingStatus,
  SubmittedAnonymousReportResult,
} from "@/features/anonymousReporting/types";
import { fetchHazardCategories } from "@/features/map/services/mapService";
import type { HazardCategoryRow } from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";
import { isPointWithinIndiaCoverage } from "@/features/map/utils/indiaCoverage";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import { readCachedHazardCategories } from "@/features/offline/services/categoryCache";
import {
  HazardLocationPicker,
  type SelectedReportLocation,
} from "@/features/reporting/components/HazardLocationPicker";
import { PhotoEvidenceInput } from "@/features/reporting/components/PhotoEvidenceInput";
import type { CompressedEvidenceImage } from "@/features/reporting/types";
import { MAX_COMPRESSED_EVIDENCE_BYTES } from "@/features/reporting/utils/imageProcessor";

function createUuidV4(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export interface AnonymousReportPageProps {
  turnstileSiteKeyOverride?: string | null;
}

export function AnonymousReportPage({ turnstileSiteKeyOverride }: AnonymousReportPageProps = {}) {
  const { t, i18n } = useTranslation("common");
  const isTelugu = i18n.resolvedLanguage === "te";
  const privacyCheckboxId = useId();
  const { isOnline } = useConnectivity();

  const configuredSiteKey =
    turnstileSiteKeyOverride !== undefined
      ? turnstileSiteKeyOverride
      : getConfiguredTurnstileSiteKey();

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [categories, setCategories] = useState<HazardCategoryRow[]>([]);
  const [policyStatus, setPolicyStatus] = useState<AnonymousReportingStatus | null>(null);

  const [categoryId, setCategoryId] = useState<string>("");
  const [image, setImage] = useState<CompressedEvidenceImage | null>(null);
  const [location, setLocation] = useState<SelectedReportLocation | null>(null);
  const [description, setDescription] = useState<string>("");
  const [privacyAcknowledged, setPrivacyAcknowledged] = useState<boolean>(false);

  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileResetNonce, setTurnstileResetNonce] = useState<number>(0);

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createUuidV4());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitErrorCode, setSubmitErrorCode] = useState<string | null>(null);
  const [submittedResult, setSubmittedResult] = useState<SubmittedAnonymousReportResult | null>(
    null,
  );
  const [copiedRef, setCopiedRef] = useState(false);

  const imagePreviewRef = useRef<string | null>(null);
  useEffect(() => {
    imagePreviewRef.current = image?.previewUrl ?? null;
  }, [image]);

  useEffect(() => {
    return () => {
      if (imagePreviewRef.current) {
        URL.revokeObjectURL(imagePreviewRef.current);
      }
    };
  }, []);

  const fetchAnonymousPrerequisites = useCallback(async () => {
    const [catResult, statusResult] = await Promise.all([
      fetchHazardCategories(),
      fetchAnonymousReportingStatus(),
    ]);

    let nextCategories: HazardCategoryRow[] | null = null;
    if (catResult.ok && catResult.categories.length > 0) {
      nextCategories = catResult.categories;
    } else {
      const cached = readCachedHazardCategories();
      if (cached && cached.categories.length > 0) {
        nextCategories = cached.categories;
      }
    }

    return { nextCategories, statusResult };
  }, []);

  const applyPrerequisites = useCallback(
    (res: {
      nextCategories: HazardCategoryRow[] | null;
      statusResult: Awaited<ReturnType<typeof fetchAnonymousReportingStatus>>;
    }) => {
      if (!res.nextCategories) {
        setLoadError(t("anonymousReport.errors.loadFailed"));
        setIsInitialLoading(false);
        return;
      }

      setCategories(res.nextCategories);
      setCategoryId((prev) => prev || (res.nextCategories?.[0]?.id ?? ""));

      if (res.statusResult.ok && res.statusResult.data) {
        setPolicyStatus(res.statusResult.data);
      } else {
        setPolicyStatus({
          isEnabled: false,
          maxReportsPerIpPerDay: 3,
          maxImageBytes: MAX_COMPRESSED_EVIDENCE_BYTES,
          resetTimezone: "UTC",
          nextResetAt: new Date().toISOString(),
        });
      }

      setIsInitialLoading(false);
    },
    [t],
  );

  useEffect(() => {
    let active = true;
    void fetchAnonymousPrerequisites().then((res) => {
      if (active) {
        applyPrerequisites(res);
      }
    });
    return () => {
      active = false;
    };
  }, [fetchAnonymousPrerequisites, applyPrerequisites]);

  const handleRetryPrerequisites = () => {
    setIsInitialLoading(true);
    setLoadError(null);
    void fetchAnonymousPrerequisites().then((res) => {
      applyPrerequisites(res);
    });
  };

  const maxImageBytes = policyStatus?.maxImageBytes ?? MAX_COMPRESSED_EVIDENCE_BYTES;
  const maxDailyReports = policyStatus?.maxReportsPerIpPerDay ?? 3;

  const isInsideCoverage = useMemo(() => {
    if (!location) {
      return false;
    }
    return isPointWithinIndiaCoverage(location.longitude, location.latitude);
  }, [location]);

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === categoryId) ?? null,
    [categories, categoryId],
  );

  const categoryOptions: SelectOption[] = useMemo(
    () =>
      categories.map((cat) => ({
        value: cat.id,
        label: isTelugu ? cat.name_te : cat.name_en,
      })),
    [categories, isTelugu],
  );

  const isServiceEnabled = Boolean(policyStatus?.isEnabled) && Boolean(configuredSiteKey);
  const canInteractWithForm = isOnline && isServiceEnabled && !isSubmitting;

  const resetForAnotherSubmission = () => {
    if (imagePreviewRef.current) {
      URL.revokeObjectURL(imagePreviewRef.current);
    }
    setImage(null);
    setLocation(null);
    setDescription("");
    setPrivacyAcknowledged(false);
    setCategoryId(categories[0]?.id ?? "");
    setIdempotencyKey(createUuidV4());
    setValidationError(null);
    setSubmitError(null);
    setSubmitErrorCode(null);
    setSubmittedResult(null);
    setCopiedRef(false);
    setTurnstileToken(null);
    setTurnstileResetNonce((prev) => prev + 1);
  };

  const handleCopyReference = async () => {
    if (
      !submittedResult?.referenceCode ||
      typeof navigator === "undefined" ||
      !navigator.clipboard
    ) {
      return;
    }
    try {
      await navigator.clipboard.writeText(submittedResult.referenceCode);
      setCopiedRef(true);
      window.setTimeout(() => setCopiedRef(false), 2000);
    } catch {
      setCopiedRef(false);
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setValidationError(null);
    setSubmitError(null);
    setSubmitErrorCode(null);

    if (!isOnline) {
      setValidationError(t("anonymousReport.errors.offline"));
      return;
    }
    if (!isServiceEnabled) {
      setValidationError(t("anonymousReport.errors.disabled"));
      return;
    }
    if (!categoryId) {
      setValidationError(t("report.validation.categoryRequired"));
      return;
    }
    if (!image) {
      setValidationError(t("report.validation.photoRequired"));
      return;
    }
    if (!location) {
      setValidationError(t("report.validation.locationRequired"));
      return;
    }
    if (!isInsideCoverage) {
      setValidationError(t("report.location.outsideIndiaError"));
      return;
    }
    const trimmedDescription = description.trim();
    if (trimmedDescription.length > 1000) {
      setValidationError(t("report.validation.descriptionTooLong"));
      return;
    }
    if (!privacyAcknowledged) {
      setValidationError(t("anonymousReport.validation.privacyRequired"));
      return;
    }
    if (!turnstileToken) {
      setValidationError(t("anonymousReport.validation.turnstileRequired"));
      return;
    }

    setIsSubmitting(true);
    const result = await submitAnonymousHazardReport({
      idempotencyKey,
      categoryId,
      latitude: location.latitude,
      longitude: location.longitude,
      locationSource: location.locationSource,
      gpsAccuracyMeters: location.gpsAccuracyMeters,
      clientCapturedAt: location.clientCapturedAt,
      description: trimmedDescription || null,
      privacyAcknowledged,
      turnstileToken,
      image,
    });
    setIsSubmitting(false);

    if (!result.ok || !result.data) {
      setTurnstileToken(null);
      setTurnstileResetNonce((prev) => prev + 1);
      setSubmitErrorCode(result.errorCode);

      if (result.errorCode === "daily_limit_reached") {
        setSubmitError(t("anonymousReport.errors.dailyLimitReached"));
        return;
      }
      if (
        result.errorCode === "rate_limit_burst" ||
        result.errorCode === "global_cap" ||
        result.errorCode === "disabled" ||
        result.errorCode === "turnstile_failed" ||
        result.errorCode === "out_of_coverage" ||
        result.errorCode === "image_too_large" ||
        result.errorCode === "network"
      ) {
        setSubmitError(
          t(`anonymousReport.errors.${result.errorCode}`, {
            defaultValue: result.errorMessage ?? t("anonymousReport.errors.submitFailed"),
          }),
        );
        return;
      }

      setSubmitError(result.errorMessage ?? t("anonymousReport.errors.submitFailed"));
      return;
    }

    if (image.previewUrl) {
      URL.revokeObjectURL(image.previewUrl);
    }
    setImage(null);
    setSubmittedResult(result.data);
  };

  if (isInitialLoading) {
    return (
      <PageContainer variant="reading">
        <LoadingIndicator label={t("anonymousReport.loading")} />
      </PageContainer>
    );
  }

  if (loadError) {
    return (
      <PageContainer variant="standard">
        <PageHeader
          title={t("anonymousReport.header.title")}
          description={t("anonymousReport.header.description")}
        />
        <ErrorState
          title={t("anonymousReport.errors.loadTitle")}
          description={loadError}
          retryLabel={t("common.retry")}
          onRetry={handleRetryPrerequisites}
        />
      </PageContainer>
    );
  }

  if (submittedResult) {
    return (
      <PageContainer variant="reading">
        <div className="flex flex-col gap-6 border-y border-border py-8">
          <div className="flex items-start gap-3">
            <CheckCircle2
              className="mt-0.5 h-6 w-6 shrink-0 text-verified-text"
              aria-hidden="true"
            />
            <div className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight text-foreground">
                {t("anonymousReport.confirmation.title")}
              </h1>
              <p className="text-sm leading-relaxed text-muted">
                {t("anonymousReport.confirmation.subtitle")}
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-3 rounded-[6px] border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted">
                {t("anonymousReport.confirmation.referenceLabel")}
              </span>
              <StatusIndicator
                variant="info"
                label={t("anonymousReport.confirmation.initialStatusBadge")}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <code
                data-testid="anonymous-reference-code"
                className="font-mono text-lg font-semibold tracking-wide text-foreground select-all"
              >
                {submittedResult.referenceCode}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void handleCopyReference();
                }}
              >
                {copiedRef ? (
                  <Check className="h-3.5 w-3.5 text-verified-text" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>
                  {copiedRef
                    ? t("anonymousReport.confirmation.copiedLabel")
                    : t("anonymousReport.confirmation.copyLabel")}
                </span>
              </Button>
            </div>

            <p className="border-t border-border pt-3 text-xs leading-relaxed text-muted">
              {t("anonymousReport.confirmation.verificationClarification")}
            </p>
            <p className="text-xs leading-relaxed text-muted">
              {t("anonymousReport.confirmation.quotaRemainingNote", {
                remaining: submittedResult.remainingDailyReports,
                limit: maxDailyReports,
              })}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="primary" size="md" onClick={resetForAnotherSubmission}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>{t("anonymousReport.confirmation.submitAnother")}</span>
            </Button>
            <Button asChild variant="outline" size="md">
              <Link to={ROUTE_PATHS.map}>
                <MapIcon className="h-4 w-4" aria-hidden="true" />
                <span>{t("anonymousReport.confirmation.exploreMap")}</span>
              </Link>
            </Button>
          </div>
        </div>
      </PageContainer>
    );
  }

  const workflowReadiness = [
    { label: t("report.progress.category"), ready: Boolean(categoryId) },
    { label: t("report.progress.photo"), ready: Boolean(image) },
    { label: t("report.progress.location"), ready: Boolean(location && isInsideCoverage) },
    {
      label: t("anonymousReport.progress.verification"),
      ready: Boolean(privacyAcknowledged && turnstileToken),
    },
  ];

  return (
    <PageContainer variant="standard">
      <PageHeader
        title={t("anonymousReport.header.title")}
        description={t("anonymousReport.header.description")}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to={ROUTE_PATHS.map}>
              <MapIcon className="h-4 w-4" aria-hidden="true" />
              <span>{t("anonymousReport.header.mapCta")}</span>
            </Link>
          </Button>
        }
      />

      <div className="flex items-start gap-2.5 rounded-[6px] border border-hazard-border bg-hazard-bg px-3.5 py-2.5 text-xs leading-relaxed text-hazard-text">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t("report.safetyNotice")}</span>
      </div>

      {!isOnline ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs leading-relaxed text-pending-text"
        >
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("anonymousReport.errors.offline")}</span>
        </div>
      ) : null}

      {!isServiceEnabled ? (
        <div
          role="status"
          className="flex flex-col gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-3 text-xs leading-relaxed text-pending-text"
        >
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="flex flex-col gap-1">
              <p className="font-semibold">{t("anonymousReport.availability.disabledTitle")}</p>
              <p>{t("anonymousReport.availability.disabledBody")}</p>
            </div>
          </div>
          <div className="flex flex-wrap gap-3 pl-6">
            <Link
              to={ROUTE_PATHS.login}
              className="font-medium text-foreground underline underline-offset-4"
            >
              {t("routes.login.label")}
            </Link>
            <Link
              to={ROUTE_PATHS.map}
              className="font-medium text-foreground underline underline-offset-4"
            >
              {t("routes.map.label")}
            </Link>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card px-3.5 py-2.5 text-xs text-muted">
          <span className="text-foreground">{t("anonymousReport.availability.enabledNotice")}</span>
          <span>
            {t("anonymousReport.availability.dailyLimitSummary", {
              limit: maxDailyReports,
            })}
          </span>
        </div>
      )}

      <div
        role="region"
        aria-label={t("report.progress.ariaLabel")}
        className="grid grid-cols-2 divide-y divide-border border-y border-border sm:grid-cols-4 sm:divide-x sm:divide-y-0"
      >
        {workflowReadiness.map((stage) => (
          <div key={stage.label} className="flex items-center gap-2 py-2.5 sm:px-3 first:sm:pl-0">
            {stage.ready ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-verified-text" aria-hidden="true" />
            ) : (
              <Circle className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" />
            )}
            <span
              className={`text-xs font-medium ${stage.ready ? "text-foreground" : "text-muted"}`}
            >
              {stage.label}
            </span>
          </div>
        ))}
      </div>

      <form
        noValidate
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        className="flex flex-col divide-y divide-border"
      >
        <section className="flex flex-col gap-4 pb-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("report.sections.categoryTitle")}
            </h2>
            <p className="text-sm text-muted">{t("report.sections.categoryDescription")}</p>
          </div>

          <div className="max-w-xl">
            <Select
              label={t("report.fields.categoryLabel")}
              value={categoryId}
              options={categoryOptions}
              disabled={!canInteractWithForm || categoryOptions.length === 0}
              required
              onChange={(e) => {
                setCategoryId(e.target.value);
                setValidationError(null);
              }}
            />
          </div>
        </section>

        <section className="flex flex-col gap-4 py-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("report.sections.photoTitle")}
            </h2>
            <p className="text-sm text-muted">{t("report.sections.photoDescription")}</p>
          </div>

          <PhotoEvidenceInput
            image={image}
            maxAllowedBytes={maxImageBytes}
            disabled={!canInteractWithForm}
            onImageChange={(nextImage) => {
              setImage(nextImage);
              setValidationError(null);
            }}
          />
        </section>

        <section className="flex flex-col gap-4 py-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("report.sections.locationTitle")}
            </h2>
            <p className="text-sm text-muted">{t("report.sections.locationDescription")}</p>
          </div>

          <HazardLocationPicker
            value={location}
            disabled={!canInteractWithForm}
            onChange={(nextLoc) => {
              setLocation(nextLoc);
              setValidationError(null);
            }}
          />
        </section>

        <section className="flex flex-col gap-4 py-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("anonymousReport.sections.descriptionTitle")}
            </h2>
            <p className="text-sm text-muted">
              {t("anonymousReport.sections.descriptionSubtitle")}
            </p>
          </div>

          <div className="max-w-2xl">
            <Textarea
              label={t("report.fields.descriptionLabel")}
              hint={t("report.fields.descriptionHint", {
                count: description.trim().length,
                max: 1000,
              })}
              value={description}
              maxLength={1000}
              rows={4}
              disabled={!canInteractWithForm}
              placeholder={t("report.fields.descriptionPlaceholder")}
              onChange={(e) => {
                setDescription(e.target.value);
              }}
            />
          </div>
        </section>

        <section className="flex flex-col gap-5 py-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("anonymousReport.sections.privacyAndSubmitTitle")}
            </h2>
            <p className="text-sm text-muted">
              {t("anonymousReport.sections.privacyAndSubmitSubtitle")}
            </p>
          </div>

          <dl className="grid grid-cols-1 gap-3 border-y border-border py-4 text-xs sm:grid-cols-3">
            <div>
              <dt className="text-muted">{t("report.review.category")}</dt>
              <dd className="mt-1 font-medium text-foreground">
                {selectedCategory
                  ? isTelugu
                    ? selectedCategory.name_te
                    : selectedCategory.name_en
                  : t("report.review.notSet")}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("report.review.coordinates")}</dt>
              <dd className="mt-1 font-mono text-foreground tabular-nums">
                {location
                  ? formatCoordinates(location.latitude, location.longitude)
                  : t("report.review.notSet")}
              </dd>
            </div>
            <div>
              <dt className="text-muted">{t("report.review.initialState")}</dt>
              <dd className="mt-1 font-medium text-foreground">
                {t("anonymousReport.review.unconfirmedPendingNote")}
              </dd>
            </div>
          </dl>

          <p className="text-xs leading-relaxed text-muted">
            {t("anonymousReport.privacySummary")}{" "}
            <Link
              to={ROUTE_PATHS.privacy}
              className="font-medium text-accent underline underline-offset-4"
            >
              {t("routes.privacy.label")}
            </Link>
          </p>

          <label
            htmlFor={privacyCheckboxId}
            className="flex cursor-pointer items-start gap-2.5 rounded-[6px] border border-border bg-card p-3 text-xs leading-relaxed text-foreground"
          >
            <input
              id={privacyCheckboxId}
              type="checkbox"
              checked={privacyAcknowledged}
              disabled={!canInteractWithForm}
              onChange={(e) => {
                setPrivacyAcknowledged(e.target.checked);
                setValidationError(null);
              }}
              className="mt-0.5 h-4 w-4 shrink-0 rounded border-border accent-[var(--rs-accent)]"
            />
            <span>{t("anonymousReport.privacyCheckboxLabel", { limit: maxDailyReports })}</span>
          </label>

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("anonymousReport.turnstile.label")}
            </span>
            <TurnstileWidget
              siteKey={configuredSiteKey}
              resetNonce={turnstileResetNonce}
              disabled={!canInteractWithForm}
              onTokenChange={(nextToken) => {
                setTurnstileToken(nextToken);
                if (nextToken) {
                  setValidationError(null);
                  if (submitErrorCode === "turnstile_failed") {
                    setSubmitError(null);
                    setSubmitErrorCode(null);
                  }
                }
              }}
            />
          </div>

          {validationError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2 text-xs text-hazard-text"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{validationError}</span>
            </div>
          ) : null}

          {submitError ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2.5 text-xs text-hazard-text"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{submitError}</span>
            </div>
          ) : null}

          {isSubmitting ? (
            <div className="rounded-[6px] border border-border bg-subtle/40 px-3 py-2.5">
              <LoadingIndicator label={t("anonymousReport.submitting")} />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="md" disabled={!canInteractWithForm}>
              <Send className="h-4 w-4" aria-hidden="true" />
              <span>{t("anonymousReport.submitButton")}</span>
            </Button>

            <span className="text-xs text-muted">
              {t("anonymousReport.communityVerificationNote")}
            </span>
          </div>
        </section>
      </form>
    </PageContainer>
  );
}
