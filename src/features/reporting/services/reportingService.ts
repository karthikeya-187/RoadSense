import { getLazySupabaseClient } from "@/features/auth/services/authService";
import type { Database } from "@/types/database.generated";
import type {
  DraftRecoveryState,
  EvidenceAssessmentStatus,
  HazardReportSubmissionInput,
  ImageCaptureSource,
  MyHazardReportRecord,
  ReportingEligibility,
  ReportLocationSource,
  ReportMatchingStatus,
  SubmissionStage,
  SubmittedHazardReportResult,
} from "@/features/reporting/types";

export type ReportingErrorCode =
  | "config_missing"
  | "unauthenticated"
  | "pilot_restricted"
  | "out_of_coverage"
  | "rate_limit_hour"
  | "rate_limit_day"
  | "draft_limit"
  | "image_too_large"
  | "network"
  | "unknown";

export interface ReportingServiceResult<T> {
  ok: boolean;
  data: T | null;
  errorCode: ReportingErrorCode | null;
  errorMessage: string | null;
  recoveryDraft?: DraftRecoveryState | null;
}

export function classifyReportingError(rawMessage: string | undefined): {
  code: ReportingErrorCode;
  message: string;
} {
  const msg = rawMessage?.trim() ?? "";
  const lower = msg.toLowerCase();

  if (lower.includes("authentication is required") || lower.includes("jwt")) {
    return { code: "unauthenticated", message: msg };
  }
  if (
    lower.includes("restricted to approved pilot test accounts") ||
    lower.includes("not eligible")
  ) {
    return { code: "pilot_restricted", message: msg };
  }
  if (
    lower.includes("outside supported india coverage") ||
    lower.includes("india coverage") ||
    lower.includes("outside the nellore pilot coverage radius") ||
    lower.includes("outside the verified pilot")
  ) {
    return { code: "out_of_coverage", message: msg };
  }
  if (lower.includes("hourly reporting limit")) {
    return { code: "rate_limit_hour", message: msg };
  }
  if (lower.includes("daily reporting limit")) {
    return { code: "rate_limit_day", message: msg };
  }
  if (lower.includes("too many unsubmitted hazard drafts")) {
    return { code: "draft_limit", message: msg };
  }
  if (
    lower.includes("exceeds the maximum") ||
    lower.includes("violates the 1 mib") ||
    lower.includes("payload too large")
  ) {
    return { code: "image_too_large", message: msg };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("load failed") ||
    lower.includes("timeout")
  ) {
    return { code: "network", message: msg };
  }
  return { code: "unknown", message: msg || "Unexpected reporting service error." };
}

function normalizeLocationSource(value: string): ReportLocationSource {
  if (value === "browser_gps" || value === "gps_adjusted") {
    return value;
  }
  return "manual_pin";
}

function normalizeCaptureSource(value: string | null): ImageCaptureSource | null {
  if (value === "camera_capture" || value === "gallery_file") {
    return value;
  }
  return null;
}

function normalizeMatchingStatus(value: string | null | undefined): ReportMatchingStatus {
  switch (value) {
    case "candidate_created":
    case "linked_existing":
    case "pending_matching_review":
    case "possible_recurrence":
    case "matching_failed":
    case "pending_evaluation":
      return value;
    default:
      return "pending_evaluation";
  }
}

function normalizeAssessmentStatus(value: string | null | undefined): EvidenceAssessmentStatus {
  switch (value) {
    case "evidence_validated":
    case "review_required":
    case "technically_invalid":
    case "processing_failed":
    case "pending_processing":
      return value;
    default:
      return "pending_processing";
  }
}

type RpcReportRow =
  Database["public"]["Functions"]["get_my_hazard_report_detail"]["Returns"][number];

function mapMyReportRow(r: RpcReportRow, totalCount: number): MyHazardReportRecord {
  return {
    reportId: r.report_id,
    categoryId: r.category_id,
    categoryCode: r.category_code,
    categoryTranslationKey: r.category_translation_key,
    categoryNameEn: r.category_name_en,
    categoryNameTe: r.category_name_te,
    pilotAreaId: r.pilot_area_id,
    pilotAreaCode: r.pilot_area_code,
    reportedLatitude: r.reported_latitude,
    reportedLongitude: r.reported_longitude,
    locationSource: normalizeLocationSource(r.location_source),
    gpsAccuracyMeters: r.gps_accuracy_meters,
    description: r.description,
    landmarkNote: r.landmark_note,
    submissionState: r.submission_state,
    moderationState: r.moderation_state,
    evidenceProcessingStatus: r.evidence_processing_status,
    hazardId: r.hazard_id,
    submittedAt: r.submitted_at,
    createdAt: r.created_at,
    imageId: r.image_id,
    storageBucket: r.storage_bucket,
    storageObjectPath: r.storage_object_path,
    mimeType: r.mime_type,
    fileSizeBytes: r.file_size_bytes,
    widthPx: r.width_px,
    heightPx: r.height_px,
    privacyStatus: r.privacy_status,
    validationStatus: r.validation_status,
    exifStripped: r.exif_stripped,
    captureSource: normalizeCaptureSource(r.capture_source),
    matchingStatus: normalizeMatchingStatus(r.matching_status),
    matchingEvaluatedAt: r.matching_evaluated_at,
    evidenceAssessmentStatus: normalizeAssessmentStatus(r.evidence_assessment_status),
    evidenceAssessmentReasons: Array.isArray(r.evidence_assessment_reasons)
      ? r.evidence_assessment_reasons
      : [],
    evidenceAssessedAt: r.evidence_assessed_at,
    linkedPublicHazardId: r.linked_public_hazard_id,
    totalCount,
  };
}

export async function fetchReportingEligibility(): Promise<
  ReportingServiceResult<ReportingEligibility>
> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  try {
    const { data, error } = await client.rpc("get_my_reporting_eligibility");
    if (error) {
      const classified = classifyReportingError(error.message);
      return {
        ok: false,
        data: null,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: "Pilot reporting configuration missing.",
      };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        isEligible: row.is_eligible,
        eligibilityReason: row.eligibility_reason,
        pilotAreaId: row.pilot_area_id,
        pilotAreaCode: row.pilot_area_code,
        coverageMode: row.coverage_mode,
        coverageCenterLatitude: row.coverage_center_latitude,
        coverageCenterLongitude: row.coverage_center_longitude,
        coverageRadiusMeters: row.coverage_radius_meters,
        publicReportingEnabled: row.public_reporting_enabled,
        maxReportsPerHour: row.max_reports_per_hour,
        maxReportsPerDay: row.max_reports_per_day,
        maxActiveDrafts: row.max_active_drafts,
        maxImageBytes: row.max_image_bytes,
        reportsLastHour: row.reports_last_hour,
        reportsLastDay: row.reports_last_day,
        activeDrafts: row.active_drafts,
      },
    };
  } catch (err) {
    const classified = classifyReportingError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: classified.code, errorMessage: classified.message };
  }
}

export async function discardDraftReport(
  reportId: string,
  objectPath?: string | null,
): Promise<void> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return;
  }
  try {
    if (objectPath) {
      await client.storage.from("private-evidence-originals").remove([objectPath]);
    }
  } catch {
    // Best-effort draft binary removal; server withdrawal below prevents orphan finalization
  }
  try {
    await client.rpc("discard_draft_hazard_report", { p_report_id: reportId });
  } catch {
    // Ignore non-critical draft withdrawal cleanup errors
  }
}

export async function submitHazardReportWorkflow(
  input: HazardReportSubmissionInput,
  recoveryDraft: DraftRecoveryState | null,
  onStageChange?: (stage: SubmissionStage) => void,
): Promise<ReportingServiceResult<SubmittedHazardReportResult>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
      recoveryDraft,
    };
  }

  let workingDraft: DraftRecoveryState | null = recoveryDraft;

  try {
    if (!workingDraft || workingDraft.idempotencyKey !== input.idempotencyKey) {
      onStageChange?.("creating_draft");
      const { data: draftRows, error: draftError } = await client.rpc(
        "create_hazard_report_draft",
        {
          p_idempotency_key: input.idempotencyKey,
          p_category_id: input.categoryId,
          p_latitude: input.latitude,
          p_longitude: input.longitude,
          p_location_source: input.locationSource,
          ...(input.gpsAccuracyMeters !== null
            ? { p_gps_accuracy_meters: input.gpsAccuracyMeters }
            : {}),
          ...(input.description ? { p_description: input.description } : {}),
          ...(input.landmarkNote ? { p_landmark_note: input.landmarkNote } : {}),
          ...(input.clientCapturedAt ? { p_client_captured_at: input.clientCapturedAt } : {}),
          p_image_extension: input.image.fileExtension,
        },
      );

      if (draftError) {
        const classified = classifyReportingError(draftError.message);
        return {
          ok: false,
          data: null,
          errorCode: classified.code,
          errorMessage: classified.message,
          recoveryDraft: null,
        };
      }

      const draft = Array.isArray(draftRows) ? draftRows[0] : draftRows;
      if (!draft) {
        return {
          ok: false,
          data: null,
          errorCode: "unknown",
          errorMessage: "Draft creation did not return a valid report identifier.",
          recoveryDraft: null,
        };
      }

      // If this idempotency key already succeeded in an earlier partial timeout, jump cleanly to finalization check
      if (draft.already_submitted) {
        workingDraft = {
          idempotencyKey: input.idempotencyKey,
          reportId: draft.report_id,
          storageBucket: draft.storage_bucket,
          objectPath: draft.suggested_object_path,
          uploadedToStorage: true,
        };
      } else {
        workingDraft = {
          idempotencyKey: input.idempotencyKey,
          reportId: draft.report_id,
          storageBucket: draft.storage_bucket,
          objectPath: draft.suggested_object_path,
          uploadedToStorage: false,
        };
      }
    }

    if (!workingDraft.uploadedToStorage) {
      onStageChange?.("uploading_photo");
      const { error: uploadError } = await client.storage
        .from(workingDraft.storageBucket)
        .upload(workingDraft.objectPath, input.image.blob, {
          contentType: input.image.mimeType,
          cacheControl: "3600",
          upsert: false,
        });

      if (uploadError) {
        const msg = uploadError.message ?? "";
        const alreadyUploaded = msg.toLowerCase().includes("already exists") || msg.includes("409");
        if (!alreadyUploaded) {
          const classified = classifyReportingError(msg);
          return {
            ok: false,
            data: null,
            errorCode: classified.code,
            errorMessage: classified.message,
            recoveryDraft: workingDraft,
          };
        }
      }

      workingDraft = { ...workingDraft, uploadedToStorage: true };
    }

    onStageChange?.("finalizing");
    const { data: finalRows, error: finalError } = await client.rpc("finalize_hazard_report", {
      p_report_id: workingDraft.reportId,
      p_storage_object_path: workingDraft.objectPath,
      p_mime_type: input.image.mimeType,
      p_width_px: input.image.widthPx,
      p_height_px: input.image.heightPx,
      p_sha256_checksum: input.image.sha256Checksum,
      p_capture_source: input.image.captureSource,
      ...(input.image.perceptualHash
        ? {
            p_perceptual_hash: input.image.perceptualHash,
            p_perceptual_hash_algorithm: input.image.perceptualHashAlgorithm ?? "dhash_v2",
          }
        : {}),
    });

    if (finalError) {
      const classified = classifyReportingError(finalError.message);
      return {
        ok: false,
        data: null,
        errorCode: classified.code,
        errorMessage: classified.message,
        recoveryDraft: workingDraft,
      };
    }

    const fin = Array.isArray(finalRows) ? finalRows[0] : finalRows;
    if (!fin) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: "Report finalization did not return confirmation details.",
        recoveryDraft: workingDraft,
      };
    }

    onStageChange?.("submitted");
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      recoveryDraft: null,
      data: {
        reportId: fin.report_id,
        submissionState: fin.submission_state,
        moderationState: fin.moderation_state,
        submittedAt: fin.submitted_at,
        imageId: fin.image_id,
        fileSizeBytes: fin.file_size_bytes,
        alreadySubmitted: fin.already_submitted,
        matchingStatus: normalizeMatchingStatus(fin.matching_status),
      },
    };
  } catch (err) {
    const classified = classifyReportingError(err instanceof Error ? err.message : undefined);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
      recoveryDraft: workingDraft,
    };
  }
}

export async function fetchMyReports(
  limit = 10,
  offset = 0,
): Promise<ReportingServiceResult<{ reports: MyHazardReportRecord[]; totalCount: number }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  try {
    const { data, error } = await client.rpc("get_my_hazard_reports", {
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      const classified = classifyReportingError(error.message);
      return {
        ok: false,
        data: null,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }

    const rows = data ?? [];
    const totalCount = rows[0]?.total_count ?? 0;
    const reports: MyHazardReportRecord[] = rows.map((r) => mapMyReportRow(r, r.total_count));

    return { ok: true, data: { reports, totalCount }, errorCode: null, errorMessage: null };
  } catch (err) {
    const classified = classifyReportingError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: classified.code, errorMessage: classified.message };
  }
}

export async function fetchMyReportDetail(
  reportId: string,
): Promise<ReportingServiceResult<MyHazardReportRecord | null>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  try {
    const { data, error } = await client.rpc("get_my_hazard_report_detail", {
      p_report_id: reportId,
    });
    if (error) {
      const classified = classifyReportingError(error.message);
      return {
        ok: false,
        data: null,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }

    const r = Array.isArray(data) ? data[0] : data;
    if (!r) {
      return { ok: true, data: null, errorCode: null, errorMessage: null };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: mapMyReportRow(r, 1),
    };
  } catch (err) {
    const classified = classifyReportingError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: classified.code, errorMessage: classified.message };
  }
}

export async function retryMyReportMatching(reportId: string): Promise<
  ReportingServiceResult<{
    reportId: string;
    matchingStatus: ReportMatchingStatus;
    matchingEvaluatedAt: string | null;
  }>
> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  try {
    const { data, error } = await client.rpc("retry_my_report_matching", {
      p_report_id: reportId,
    });
    if (error) {
      const classified = classifyReportingError(error.message);
      return {
        ok: false,
        data: null,
        errorCode: classified.code,
        errorMessage: classified.message,
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: "Matching retry returned no status.",
      };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        reportId: row.report_id,
        matchingStatus: normalizeMatchingStatus(row.matching_status),
        matchingEvaluatedAt: row.matching_evaluated_at,
      },
    };
  } catch (err) {
    const classified = classifyReportingError(err instanceof Error ? err.message : undefined);
    return {
      ok: false,
      data: null,
      errorCode: classified.code,
      errorMessage: classified.message,
    };
  }
}

export async function createPrivateReportImageSignedUrl(
  storageBucket: string,
  objectPath: string,
  expiresInSeconds = 120,
): Promise<string | null> {
  const client = await getLazySupabaseClient();
  if (!client || !storageBucket || !objectPath) {
    return null;
  }
  try {
    const { data, error } = await client.storage
      .from(storageBucket)
      .createSignedUrl(objectPath, expiresInSeconds);
    if (error || !data?.signedUrl) {
      return null;
    }
    return data.signedUrl;
  } catch {
    return null;
  }
}
