import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  Circle,
  FilePlus2,
  FileWarning,
  Info,
  RotateCcw,
  Send,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { Link, useNavigate, useSearchParams } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/ErrorState";
import { Input } from "@/components/ui/Input";
import { LoadingIndicator } from "@/components/ui/LoadingIndicator";
import { Select, type SelectOption } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { ROUTE_PATHS } from "@/config/routes";
import { fetchHazardCategories } from "@/features/map/services/mapService";
import type { HazardCategoryRow } from "@/features/map/types";
import { formatCoordinates } from "@/features/map/utils/geo";
import { isPointWithinIndiaCoverage } from "@/features/map/utils/indiaCoverage";
import { OfflineDraftsPanel } from "@/features/offline/components/OfflineDraftsPanel";
import { useConnectivity } from "@/features/offline/hooks/useConnectivity";
import { readCachedHazardCategories } from "@/features/offline/services/categoryCache";
import {
  getOfflineDraftForUser,
  toCompressedEvidenceImage,
  updateOfflineDraftSyncState,
} from "@/features/offline/services/offlineDraftStore";
import type { OfflineHazardDraftRecord } from "@/features/offline/types";
import {
  HazardLocationPicker,
  type SelectedReportLocation,
} from "@/features/reporting/components/HazardLocationPicker";
import { PhotoEvidenceInput } from "@/features/reporting/components/PhotoEvidenceInput";
import { MAX_COMPRESSED_EVIDENCE_BYTES } from "@/features/reporting/utils/imageProcessor";
import {
  discardDraftReport,
  fetchReportingEligibility,
  submitHazardReportWorkflow,
} from "@/features/reporting/services/reportingService";
import type {
  CompressedEvidenceImage,
  DraftRecoveryState,
  ReportingEligibility,
  SubmissionStage,
} from "@/features/reporting/types";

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

export interface ReportHazardPageProps {
  devEligibilityOverride?: ReportingEligibility;
  devPreviewNotice?: string;
}

export function ReportHazardPage({
  devEligibilityOverride,
  devPreviewNotice,
}: ReportHazardPageProps = {}) {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const isTelugu = i18n.resolvedLanguage === "te";
  const locale = isTelugu ? "te-IN" : "en-IN";

  const {
    isOnline,
    drafts: offlineDrafts,
    draftsError: offlineDraftsError,
    storageAvailable: offlineStorageAvailable,
    activeDraftOwnerId,
    syncingDraftIds,
    saveDraft,
    removeDraft,
    syncDraft,
  } = useConnectivity();

  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [categories, setCategories] = useState<HazardCategoryRow[]>([]);
  const [isUsingCachedCategories, setIsUsingCachedCategories] = useState(false);
  const [isUncachedOffline, setIsUncachedOffline] = useState(false);
  const [eligibility, setEligibility] = useState<ReportingEligibility | null>(
    () => devEligibilityOverride ?? null,
  );
  const [isOfflineEligibilityDeferred, setIsOfflineEligibilityDeferred] = useState(false);

  const [categoryId, setCategoryId] = useState<string>("");
  const [resumedDraftCategoryFallback, setResumedDraftCategoryFallback] = useState<{
    id: string;
    nameEn: string;
    nameTe: string;
  } | null>(null);
  const [image, setImage] = useState<CompressedEvidenceImage | null>(null);
  const [location, setLocation] = useState<SelectedReportLocation | null>(null);
  const [landmarkNote, setLandmarkNote] = useState<string>("");
  const [description, setDescription] = useState<string>("");

  const [activeLocalDraftId, setActiveLocalDraftId] = useState<string | null>(null);
  const [activeDraftUpdatedAt, setActiveDraftUpdatedAt] = useState<string | null>(null);
  const [draftActionNotice, setDraftActionNotice] = useState<{
    tone: "success" | "warning" | "error";
    text: string;
  } | null>(null);
  const [isSavingDraft, setIsSavingDraft] = useState(false);

  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => createUuidV4());
  const [recoveryDraft, setRecoveryDraft] = useState<DraftRecoveryState | null>(null);
  const [submissionStage, setSubmissionStage] = useState<SubmissionStage>("idle");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const loadedQueryDraftIdRef = useRef<string | null>(null);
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

  const applyDraftToEditor = useCallback((draft: OfflineHazardDraftRecord) => {
    if (imagePreviewRef.current) {
      URL.revokeObjectURL(imagePreviewRef.current);
    }

    const restoredImage = toCompressedEvidenceImage(draft);
    setImage(restoredImage);
    setCategoryId(draft.categoryId || "");
    if (draft.categoryId) {
      setResumedDraftCategoryFallback({
        id: draft.categoryId,
        nameEn: draft.categoryNameEn,
        nameTe: draft.categoryNameTe,
      });
    }
    setLocation(
      draft.latitude !== null && draft.longitude !== null && draft.locationSource !== null
        ? {
            latitude: draft.latitude,
            longitude: draft.longitude,
            locationSource: draft.locationSource,
            gpsAccuracyMeters: draft.gpsAccuracyMeters,
            clientCapturedAt: draft.clientCapturedAt,
          }
        : null,
    );
    setLandmarkNote(draft.landmarkNote);
    setDescription(draft.description);
    setIdempotencyKey(draft.idempotencyKey);
    setRecoveryDraft(draft.recoveryDraft);
    setActiveLocalDraftId(draft.id);
    setActiveDraftUpdatedAt(draft.updatedAt);
    setValidationError(null);
    setSubmitError(null);
    setDraftActionNotice(null);
  }, []);

  const loadFormPrerequisites = useCallback(async () => {
    setIsInitialLoading(true);
    setLoadError(null);
    setIsUsingCachedCategories(false);
    setIsUncachedOffline(false);
    setIsOfflineEligibilityDeferred(false);

    const browserOffline = typeof navigator !== "undefined" && navigator.onLine === false;

    const [catResult, eligResult] = await Promise.all([
      fetchHazardCategories(),
      devEligibilityOverride
        ? Promise.resolve({
            ok: true,
            data: devEligibilityOverride,
            errorCode: null,
            errorMessage: null,
          })
        : fetchReportingEligibility(),
    ]);

    if (catResult.ok && catResult.categories.length > 0) {
      setCategories(catResult.categories);
      setCategoryId((prev) => prev || (catResult.categories[0]?.id ?? ""));
    } else {
      const cached = readCachedHazardCategories();
      if (cached && cached.categories.length > 0) {
        setCategories(cached.categories);
        setCategoryId((prev) => prev || (cached.categories[0]?.id ?? ""));
        setIsUsingCachedCategories(true);
      } else if (browserOffline || catResult.errorType === "network") {
        setCategories([]);
        setIsUncachedOffline(true);
      } else {
        setLoadError(t("report.errors.loadFailed"));
        setIsInitialLoading(false);
        return;
      }
    }

    if (eligResult.ok && eligResult.data) {
      setEligibility(eligResult.data);
      setIsOfflineEligibilityDeferred(false);
      setIsInitialLoading(false);
      return;
    }

    if (browserOffline || eligResult.errorCode === "network") {
      setEligibility(null);
      setIsOfflineEligibilityDeferred(true);
      setIsInitialLoading(false);
      return;
    }

    setLoadError(eligResult.errorMessage ?? t("report.errors.loadFailed"));
    setIsInitialLoading(false);
  }, [devEligibilityOverride, t]);

  useEffect(() => {
    let active = true;
    const init = async () => {
      const browserOffline = typeof navigator !== "undefined" && navigator.onLine === false;
      const [catResult, eligResult] = await Promise.all([
        fetchHazardCategories(),
        devEligibilityOverride
          ? Promise.resolve({
              ok: true,
              data: devEligibilityOverride,
              errorCode: null,
              errorMessage: null,
            })
          : fetchReportingEligibility(),
      ]);
      if (!active) {
        return;
      }

      if (catResult.ok && catResult.categories.length > 0) {
        setCategories(catResult.categories);
        setCategoryId((prev) => prev || (catResult.categories[0]?.id ?? ""));
        setIsUsingCachedCategories(false);
        setIsUncachedOffline(false);
      } else {
        const cached = readCachedHazardCategories();
        if (cached && cached.categories.length > 0) {
          setCategories(cached.categories);
          setCategoryId((prev) => prev || (cached.categories[0]?.id ?? ""));
          setIsUsingCachedCategories(true);
          setIsUncachedOffline(false);
        } else if (browserOffline || catResult.errorType === "network") {
          setCategories([]);
          setIsUncachedOffline(true);
        } else {
          setLoadError(t("report.errors.loadFailed"));
          setIsInitialLoading(false);
          return;
        }
      }

      if (eligResult.ok && eligResult.data) {
        setEligibility(eligResult.data);
        setIsOfflineEligibilityDeferred(false);
        setIsInitialLoading(false);
        return;
      }

      if (browserOffline || eligResult.errorCode === "network") {
        setEligibility(null);
        setIsOfflineEligibilityDeferred(true);
        setIsInitialLoading(false);
        return;
      }

      setLoadError(eligResult.errorMessage ?? t("report.errors.loadFailed"));
      setIsInitialLoading(false);
    };
    void init();
    return () => {
      active = false;
    };
  }, [devEligibilityOverride, t]);

  const queryDraftId = searchParams.get("draftId");
  useEffect(() => {
    if (!queryDraftId || !activeDraftOwnerId || loadedQueryDraftIdRef.current === queryDraftId) {
      return;
    }
    let cancelled = false;
    void getOfflineDraftForUser(queryDraftId, activeDraftOwnerId).then((res) => {
      if (cancelled) {
        return;
      }
      loadedQueryDraftIdRef.current = queryDraftId;
      if (res.ok && res.data) {
        applyDraftToEditor(res.data);
      } else if (res.errorCode) {
        setDraftActionNotice({
          tone: "error",
          text: t(`offline.errors.${res.errorCode}`, {
            defaultValue: res.errorMessage ?? t("offline.errors.not_found"),
          }),
        });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [activeDraftOwnerId, applyDraftToEditor, queryDraftId, t]);

  const invalidatePendingRecoveryDraft = useCallback(() => {
    if (recoveryDraft) {
      void discardDraftReport(
        recoveryDraft.reportId,
        recoveryDraft.uploadedToStorage ? recoveryDraft.objectPath : null,
      );
      setRecoveryDraft(null);
    }
    setIdempotencyKey(createUuidV4());
  }, [recoveryDraft]);

  const maxImageBytes = eligibility?.maxImageBytes ?? MAX_COMPRESSED_EVIDENCE_BYTES;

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

  const categoryOptions: SelectOption[] = useMemo(() => {
    const base = categories.map((cat) => ({
      value: cat.id,
      label: isTelugu ? cat.name_te : cat.name_en,
    }));
    if (
      resumedDraftCategoryFallback &&
      resumedDraftCategoryFallback.id &&
      !base.some((opt) => opt.value === resumedDraftCategoryFallback.id)
    ) {
      base.unshift({
        value: resumedDraftCategoryFallback.id,
        label: isTelugu
          ? resumedDraftCategoryFallback.nameTe || resumedDraftCategoryFallback.nameEn
          : resumedDraftCategoryFallback.nameEn || resumedDraftCategoryFallback.nameTe,
      });
    }
    return base;
  }, [categories, isTelugu, resumedDraftCategoryFallback]);

  const isSubmitting =
    submissionStage === "creating_draft" ||
    submissionStage === "uploading_photo" ||
    submissionStage === "finalizing";

  const isFormUnlocked =
    Boolean(eligibility?.isEligible) ||
    (!eligibility &&
      isOfflineEligibilityDeferred &&
      (Boolean(activeDraftOwnerId) || Boolean(devEligibilityOverride)));
  const isAccessAllowed = Boolean(eligibility?.isEligible);
  const canSubmitOnline = isOnline && isAccessAllowed;
  const canSaveLocalDraft =
    Boolean(activeDraftOwnerId && offlineStorageAvailable) &&
    !(eligibility && !eligibility.isEligible);

  const resetEditorToBlank = useCallback(() => {
    if (imagePreviewRef.current) {
      URL.revokeObjectURL(imagePreviewRef.current);
    }
    setImage(null);
    setLocation(null);
    setLandmarkNote("");
    setDescription("");
    setCategoryId(categories[0]?.id ?? "");
    setResumedDraftCategoryFallback(null);
    setActiveLocalDraftId(null);
    setActiveDraftUpdatedAt(null);
    setRecoveryDraft(null);
    setIdempotencyKey(createUuidV4());
    setValidationError(null);
    setSubmitError(null);
    if (searchParams.has("draftId")) {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete("draftId");
      setSearchParams(nextParams, { replace: true });
    }
  }, [categories, searchParams, setSearchParams]);

  const handleSaveLocalDraft = async () => {
    if (isSavingDraft || isSubmitting || !canSaveLocalDraft) {
      return;
    }

    setValidationError(null);
    setSubmitError(null);
    setDraftActionNotice(null);

    const hasMeaningfulContent =
      Boolean(image) ||
      Boolean(location) ||
      Boolean(landmarkNote.trim()) ||
      Boolean(description.trim());

    if (!hasMeaningfulContent) {
      setDraftActionNotice({
        tone: "warning",
        text: t("offline.reportMode.draftSaveNeedContent"),
      });
      return;
    }

    const catEn = selectedCategory?.name_en ?? resumedDraftCategoryFallback?.nameEn ?? "";
    const catTe = selectedCategory?.name_te ?? resumedDraftCategoryFallback?.nameTe ?? "";

    setIsSavingDraft(true);
    const saveResult = await saveDraft({
      draftId: activeLocalDraftId ?? undefined,
      idempotencyKey,
      categoryId,
      categoryNameEn: catEn,
      categoryNameTe: catTe,
      latitude: location?.latitude ?? null,
      longitude: location?.longitude ?? null,
      locationSource: location?.locationSource ?? null,
      gpsAccuracyMeters: location?.gpsAccuracyMeters ?? null,
      clientCapturedAt: location?.clientCapturedAt ?? null,
      description,
      landmarkNote,
      image,
      recoveryDraft,
    });
    setIsSavingDraft(false);

    if (!saveResult.ok || !saveResult.data) {
      const msg = saveResult.errorCode
        ? t(`offline.errors.${saveResult.errorCode}`, {
            defaultValue: saveResult.errorMessage ?? t("offline.errors.storage_error"),
          })
        : (saveResult.errorMessage ?? t("offline.errors.storage_error"));
      setDraftActionNotice({ tone: "error", text: msg });
      return;
    }

    const wasUpdate = Boolean(activeLocalDraftId);
    setActiveLocalDraftId(saveResult.data.id);
    setActiveDraftUpdatedAt(saveResult.data.updatedAt);
    setDraftActionNotice({
      tone: "success",
      text: wasUpdate
        ? t("offline.reportMode.draftUpdatedSuccess")
        : t("offline.reportMode.draftSavedSuccess"),
    });
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting || !canSubmitOnline || !eligibility) {
      return;
    }

    setValidationError(null);
    setSubmitError(null);

    if (!eligibility.isEligible) {
      setValidationError(t("report.access.restrictedError"));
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

    if (!categoryId) {
      setValidationError(t("report.validation.categoryRequired"));
      return;
    }

    const trimmedLandmark = landmarkNote.trim();
    if (trimmedLandmark.length > 200) {
      setValidationError(t("report.validation.landmarkTooLong"));
      return;
    }

    const trimmedDescription = description.trim();
    if (trimmedDescription.length > 1000) {
      setValidationError(t("report.validation.descriptionTooLong"));
      return;
    }

    const result = await submitHazardReportWorkflow(
      {
        idempotencyKey,
        categoryId,
        latitude: location.latitude,
        longitude: location.longitude,
        locationSource: location.locationSource,
        gpsAccuracyMeters: location.gpsAccuracyMeters,
        clientCapturedAt: location.clientCapturedAt,
        description: trimmedDescription || null,
        landmarkNote: trimmedLandmark || null,
        image,
      },
      recoveryDraft,
      setSubmissionStage,
    );

    if (!result.ok || !result.data) {
      setSubmissionStage("idle");
      const nextRecovery = result.recoveryDraft ?? null;
      setRecoveryDraft(nextRecovery);
      if (activeLocalDraftId && activeDraftOwnerId) {
        void updateOfflineDraftSyncState(activeLocalDraftId, activeDraftOwnerId, {
          recoveryDraft: nextRecovery,
          syncStatus: "failed",
          lastSyncErrorCode: result.errorCode ?? "unknown",
          lastSyncErrorMessage: result.errorMessage ?? null,
          lastSyncAttemptAt: new Date().toISOString(),
        });
      }
      if (result.errorCode && result.errorCode !== "unknown") {
        setSubmitError(
          t(`report.errors.codes.${result.errorCode}`, {
            defaultValue: result.errorMessage ?? t("report.errors.submitFailed"),
          }),
        );
      } else {
        setSubmitError(result.errorMessage ?? t("report.errors.submitFailed"));
      }
      return;
    }

    if (activeLocalDraftId) {
      await removeDraft(activeLocalDraftId);
      setActiveLocalDraftId(null);
      setActiveDraftUpdatedAt(null);
    }

    if (image.previewUrl) {
      URL.revokeObjectURL(image.previewUrl);
    }

    void navigate(`${ROUTE_PATHS.myReports}/${result.data.reportId}?submitted=1`, {
      replace: true,
    });
  };

  const handleSyncOfflineDraftFromPanel = async (draftId: string) => {
    setDraftActionNotice(null);
    const result = await syncDraft(draftId, setSubmissionStage);
    setSubmissionStage("idle");

    if (result.ok && result.submittedResult) {
      if (draftId === activeLocalDraftId) {
        resetEditorToBlank();
      }
      setDraftActionNotice({
        tone: result.localCleanupWarning ? "warning" : "success",
        text: result.localCleanupWarning
          ? t("offline.drafts.partialCleanupWarning")
          : t("offline.drafts.syncSuccessNotice"),
      });
      void loadFormPrerequisites();
      return;
    }

    const msg = result.errorCode
      ? t(`offline.errors.${result.errorCode}`, {
          defaultValue: result.errorMessage ?? t("offline.errors.unknown"),
        })
      : (result.errorMessage ?? t("offline.errors.unknown"));
    setDraftActionNotice({ tone: "error", text: msg });
  };

  const handleDeleteOfflineDraftFromPanel = async (draftId: string) => {
    setDraftActionNotice(null);
    const res = await removeDraft(draftId);
    if (!res.ok) {
      setDraftActionNotice({
        tone: "error",
        text: res.errorCode
          ? t(`offline.errors.${res.errorCode}`, {
              defaultValue: res.errorMessage ?? t("offline.errors.storage_error"),
            })
          : (res.errorMessage ?? t("offline.errors.storage_error")),
      });
      return;
    }
    if (draftId === activeLocalDraftId) {
      setActiveLocalDraftId(null);
      setActiveDraftUpdatedAt(null);
    }
  };

  const handleDiscardRecoveryDraft = () => {
    invalidatePendingRecoveryDraft();
    setSubmitError(null);
    setSubmissionStage("idle");
  };

  if (isInitialLoading) {
    return (
      <PageContainer variant="reading">
        <LoadingIndicator label={t("report.loading")} />
      </PageContainer>
    );
  }

  if (loadError) {
    return (
      <PageContainer variant="standard">
        <PageHeader title={t("report.header.title")} description={t("report.header.description")} />
        <ErrorState
          title={t("report.errors.loadTitle")}
          description={loadError}
          retryLabel={t("common.retry")}
          onRetry={() => {
            void loadFormPrerequisites();
          }}
        />
      </PageContainer>
    );
  }

  const workflowReadiness = [
    { label: t("report.progress.category"), ready: Boolean(categoryId) },
    { label: t("report.progress.photo"), ready: Boolean(image) },
    { label: t("report.progress.location"), ready: Boolean(location && isInsideCoverage) },
    {
      label: t("report.progress.details"),
      ready: Boolean(landmarkNote.trim() || description.trim()),
    },
    {
      label: t("report.progress.review"),
      ready: Boolean(categoryId && image && location && isInsideCoverage),
    },
  ];

  return (
    <PageContainer variant="standard">
      <PageHeader
        title={t("report.header.title")}
        description={t("report.header.description")}
        actions={
          <Button asChild variant="outline" size="sm">
            <Link to={ROUTE_PATHS.myReports}>{t("report.header.myReportsCta")}</Link>
          </Button>
        }
      />

      <div className="flex items-start gap-2.5 rounded-[6px] border border-hazard-border bg-hazard-bg px-3.5 py-2.5 text-xs leading-relaxed text-hazard-text">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
        <span>{t("report.safetyNotice")}</span>
      </div>

      {devPreviewNotice ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs leading-relaxed text-pending-text"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{devPreviewNotice}</span>
        </div>
      ) : null}

      {isOfflineEligibilityDeferred || !isOnline ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs leading-relaxed text-pending-text"
        >
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t("offline.reportMode.offlineDeferredNotice")}</span>
        </div>
      ) : null}

      {isUsingCachedCategories ? (
        <div className="flex items-start gap-2.5 rounded-[6px] border border-border bg-card px-3.5 py-2 text-xs text-muted">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
          <span>{t("offline.reportMode.cachedCategoriesNotice")}</span>
        </div>
      ) : null}

      {isUncachedOffline ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-2.5 text-xs text-pending-text"
        >
          <span>{t("offline.reportMode.uncachedCategoriesWarning")}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadFormPrerequisites()}
          >
            {t("common.retry")}
          </Button>
        </div>
      ) : null}

      {activeLocalDraftId && activeDraftUpdatedAt ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-info-border bg-info-bg px-3.5 py-2 text-xs text-info-text">
          <span>
            {t("offline.reportMode.editingDraftBanner", {
              updatedAt: new Intl.DateTimeFormat(locale, {
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(activeDraftUpdatedAt)),
            })}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isSubmitting}
            onClick={resetEditorToBlank}
          >
            <FilePlus2 className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t("offline.reportMode.newDraftButton")}</span>
          </Button>
        </div>
      ) : null}

      {activeDraftOwnerId !== null &&
      (offlineDrafts.length > 0 ||
        Boolean(offlineDraftsError) ||
        !isOnline ||
        Boolean(draftActionNotice)) ? (
        <OfflineDraftsPanel
          mode="editor"
          drafts={offlineDrafts}
          isOnline={isOnline}
          storageAvailable={offlineStorageAvailable}
          loadError={offlineDraftsError}
          syncingDraftIds={syncingDraftIds}
          activeDraftId={activeLocalDraftId}
          syncNotice={draftActionNotice}
          onResumeDraft={applyDraftToEditor}
          onSyncDraft={handleSyncOfflineDraftFromPanel}
          onDeleteDraft={handleDeleteOfflineDraftFromPanel}
        />
      ) : null}

      {eligibility && !eligibility.isEligible ? (
        <div
          role="status"
          className="flex items-start gap-2.5 rounded-[6px] border border-pending-border bg-pending-bg px-3.5 py-3 text-xs leading-relaxed text-pending-text"
        >
          <FileWarning className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <div className="flex flex-col gap-1">
            <p className="font-semibold">{t("report.access.restrictedTitle")}</p>
            <p>{t("report.access.restrictedBody")}</p>
          </div>
        </div>
      ) : eligibility ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] border border-border bg-card px-3.5 py-2 text-xs text-muted">
          <span className="flex items-center gap-2 text-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-verified-text" aria-hidden="true" />
            <span>{t("report.access.eligibleNotice")}</span>
          </span>
          <span className="tabular-nums">
            {t("report.access.quotaSummary", {
              hourly: eligibility.reportsLastHour,
              maxHourly: eligibility.maxReportsPerHour,
              daily: eligibility.reportsLastDay,
              maxDaily: eligibility.maxReportsPerDay,
            })}
          </span>
        </div>
      ) : null}

      <div
        role="region"
        aria-label={t("report.progress.ariaLabel")}
        className="grid grid-cols-2 divide-y divide-border border-y border-border sm:grid-cols-5 sm:divide-x sm:divide-y-0"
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
              disabled={isSubmitting || !isFormUnlocked || categoryOptions.length === 0}
              required
              onChange={(e) => {
                invalidatePendingRecoveryDraft();
                setCategoryId(e.target.value);
                setValidationError(null);
              }}
            />
          </div>

          {selectedCategory?.code === "suspected_missing_road_sign" ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-pending-border bg-pending-bg px-3 py-2 text-xs leading-relaxed text-pending-text">
              <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{t("report.fields.missingSignGuidance")}</span>
            </div>
          ) : null}

          {selectedCategory?.requires_manual_verification &&
          selectedCategory.code !== "suspected_missing_road_sign" ? (
            <div className="flex items-start gap-2 rounded-[6px] border border-border bg-subtle/50 px-3 py-2 text-xs leading-relaxed text-muted">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              <span>{t("report.fields.manualReviewGuidance")}</span>
            </div>
          ) : null}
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
            disabled={isSubmitting || !isFormUnlocked}
            onImageChange={(nextImg) => {
              invalidatePendingRecoveryDraft();
              setImage(nextImg);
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
            disabled={isSubmitting || !isFormUnlocked}
            onChange={(nextLoc) => {
              invalidatePendingRecoveryDraft();
              setLocation(nextLoc);
              setValidationError(null);
            }}
          />
        </section>

        <section className="flex flex-col gap-4 py-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("report.sections.detailsTitle")}
            </h2>
            <p className="text-sm text-muted">{t("report.sections.detailsDescription")}</p>
          </div>

          <div className="flex max-w-2xl flex-col gap-4">
            <Input
              label={t("report.fields.landmarkLabel")}
              hint={t("report.fields.landmarkHint")}
              value={landmarkNote}
              maxLength={200}
              disabled={isSubmitting || !isFormUnlocked}
              placeholder={t("report.fields.landmarkPlaceholder")}
              onChange={(e) => {
                invalidatePendingRecoveryDraft();
                setLandmarkNote(e.target.value);
              }}
            />

            <Textarea
              label={t("report.fields.descriptionLabel")}
              hint={t("report.fields.descriptionHint", {
                count: description.trim().length,
                max: 1000,
              })}
              value={description}
              maxLength={1000}
              rows={4}
              disabled={isSubmitting || !isFormUnlocked}
              placeholder={t("report.fields.descriptionPlaceholder")}
              onChange={(e) => {
                invalidatePendingRecoveryDraft();
                setDescription(e.target.value);
              }}
            />
          </div>
        </section>

        <section className="flex flex-col gap-4 pt-8">
          <div className="flex flex-col gap-1">
            <h2 className="text-lg font-semibold text-foreground">
              {t("report.sections.reviewTitle")}
            </h2>
            <p className="text-sm text-muted">{t("report.sections.reviewDescription")}</p>
          </div>

          <div className="flex flex-col gap-4 rounded-[8px] border border-border bg-card p-5">
            <dl className="grid grid-cols-1 gap-3 border-b border-border pb-4 text-xs sm:grid-cols-2 lg:grid-cols-4">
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
                <dt className="text-muted">{t("report.review.photo")}</dt>
                <dd className="mt-1 font-medium text-foreground">
                  {image
                    ? `${image.widthPx}x${image.heightPx} px (${Math.round(image.byteSize / 1024)} KB)`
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
                  {t("report.review.pendingReviewQueue")}
                </dd>
              </div>
            </dl>

            <p className="text-xs leading-relaxed text-muted">
              {t("report.review.publicationNote")}
            </p>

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
                className="flex flex-col gap-2 rounded-[6px] border border-hazard-border bg-hazard-bg px-3 py-2.5 text-xs text-hazard-text"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{submitError}</span>
                </div>
                {recoveryDraft ? (
                  <p className="text-muted">{t("report.errors.recoveryAvailableNote")}</p>
                ) : null}
              </div>
            ) : null}

            {isSubmitting ? (
              <div className="rounded-[6px] border border-border bg-subtle/40 px-3 py-2.5">
                <LoadingIndicator label={t(`report.stages.${submissionStage}`)} />
              </div>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                variant="primary"
                size="md"
                disabled={isSubmitting || !canSubmitOnline}
              >
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>
                  {recoveryDraft ? t("report.actions.retrySubmission") : t("report.actions.submit")}
                </span>
              </Button>

              {canSaveLocalDraft ? (
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  disabled={isSubmitting || isSavingDraft}
                  onClick={() => void handleSaveLocalDraft()}
                >
                  <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                  <span>
                    {activeLocalDraftId
                      ? t("offline.reportMode.updatingDraftButton")
                      : t("offline.reportMode.saveDraftButton")}
                  </span>
                </Button>
              ) : null}

              {recoveryDraft && !isSubmitting ? (
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  onClick={handleDiscardRecoveryDraft}
                >
                  <RotateCcw className="h-4 w-4" aria-hidden="true" />
                  <span>{t("report.actions.discardDraft")}</span>
                </Button>
              ) : null}
            </div>

            {!isOnline && canSaveLocalDraft ? (
              <p className="text-xs leading-relaxed text-pending-text">
                {t("offline.reportMode.offlineSubmitBlocked")}
              </p>
            ) : null}
          </div>
        </section>
      </form>
    </PageContainer>
  );
}
