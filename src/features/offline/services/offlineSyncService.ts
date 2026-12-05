import { getLazySupabaseClient } from "@/features/auth/services/authService";
import { isWithinCoverageRadius } from "@/features/map/utils/geo";
import {
  deleteOfflineDraftForUser,
  getOfflineDraftForUser,
  isDraftCompleteForSubmission,
  toCompressedEvidenceImage,
  updateOfflineDraftSyncState,
} from "@/features/offline/services/offlineDraftStore";
import type { OfflineSyncErrorCode, OfflineSyncResult } from "@/features/offline/types";
import {
  fetchReportingEligibility,
  submitHazardReportWorkflow,
} from "@/features/reporting/services/reportingService";
import type { SubmissionStage } from "@/features/reporting/types";

function mapFailureResult(
  draftId: string,
  errorCode: OfflineSyncErrorCode,
  errorMessage: string,
): OfflineSyncResult {
  return {
    ok: false,
    draftId,
    submittedResult: null,
    errorCode,
    errorMessage,
    localCleanupWarning: null,
  };
}

/**
 * Synchronizes a single complete local draft for `expectedUserId`.
 * Revalidates session ownership, server eligibility, pilot boundary, quotas,
 * and upload size on the backend before removing local draft blobs on confirmation.
 */
export async function syncOfflineDraftById(params: {
  draftId: string;
  expectedUserId: string;
  onStageChange?: (stage: SubmissionStage) => void;
}): Promise<OfflineSyncResult> {
  const { draftId, expectedUserId, onStageChange } = params;

  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return mapFailureResult(
      draftId,
      "offline",
      "Internet connection is required to submit saved drafts.",
    );
  }

  const draftResult = await getOfflineDraftForUser(draftId, expectedUserId);
  if (!draftResult.ok || !draftResult.data) {
    const code: OfflineSyncErrorCode =
      draftResult.errorCode === "ownership_mismatch" ? "ownership_mismatch" : "draft_missing";
    return mapFailureResult(
      draftId,
      code,
      draftResult.errorMessage ?? "Saved draft could not be loaded.",
    );
  }

  const draft = draftResult.data;

  if (!isDraftCompleteForSubmission(draft)) {
    return mapFailureResult(
      draftId,
      "incomplete_draft",
      "Finish adding the hazard photo, location, and category before submitting.",
    );
  }

  const client = await getLazySupabaseClient();
  if (!client) {
    return mapFailureResult(
      draftId,
      "config_missing",
      "Supabase backend configuration is missing.",
    );
  }

  let verifiedUserId: string;
  try {
    const { data, error } = await client.auth.getUser();
    if (error || !data.user) {
      const lower = (error?.message ?? "").toLowerCase();
      if (lower.includes("failed to fetch") || lower.includes("network")) {
        return mapFailureResult(
          draftId,
          "network",
          "Network error while verifying session. Draft kept safely on this device.",
        );
      }
      await updateOfflineDraftSyncState(draftId, expectedUserId, {
        syncStatus: "failed",
        lastSyncErrorCode: "auth_expired",
        lastSyncErrorMessage: "Your sign-in session expired. Sign in again to submit this draft.",
        lastSyncAttemptAt: new Date().toISOString(),
      });
      return mapFailureResult(
        draftId,
        "auth_expired",
        "Your sign-in session expired. Sign in again to submit this draft.",
      );
    }
    verifiedUserId = data.user.id;
  } catch {
    return mapFailureResult(
      draftId,
      "network",
      "Network error while verifying session. Draft kept safely on this device.",
    );
  }

  if (verifiedUserId !== expectedUserId || draft.ownerUserId !== verifiedUserId) {
    return mapFailureResult(
      draftId,
      "ownership_mismatch",
      "Active signed-in account does not match this draft owner.",
    );
  }

  const eligResult = await fetchReportingEligibility();
  if (!eligResult.ok || !eligResult.data) {
    const code: OfflineSyncErrorCode = eligResult.errorCode ?? "network";
    const msg =
      eligResult.errorMessage ?? "Unable to confirm reporting eligibility with the server.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: code,
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, code, msg);
  }

  const eligibility = eligResult.data;
  if (!eligibility.isEligible) {
    const msg = "Reporting is currently restricted on this pilot account.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: "pilot_restricted",
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, "pilot_restricted", msg);
  }

  if (eligibility.reportsLastHour >= eligibility.maxReportsPerHour) {
    const msg = "Hourly reporting quota reached. Your draft remains saved for later retry.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: "rate_limit_hour",
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, "rate_limit_hour", msg);
  }

  if (eligibility.reportsLastDay >= eligibility.maxReportsPerDay) {
    const msg = "Daily reporting quota reached. Your draft remains saved for later retry.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: "rate_limit_day",
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, "rate_limit_day", msg);
  }

  if (
    draft.latitude !== null &&
    draft.longitude !== null &&
    !isWithinCoverageRadius(
      draft.longitude,
      draft.latitude,
      eligibility.coverageCenterLongitude,
      eligibility.coverageCenterLatitude,
      eligibility.coverageRadiusMeters,
    )
  ) {
    const msg = "Saved location lies outside the active Nellore pilot coverage zone.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: "out_of_coverage",
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, "out_of_coverage", msg);
  }

  const evidenceImage = toCompressedEvidenceImage(draft);
  if (!evidenceImage) {
    return mapFailureResult(
      draftId,
      "incomplete_draft",
      "Saved photograph is missing. Resume the draft to attach a photo.",
    );
  }

  if (evidenceImage.byteSize > eligibility.maxImageBytes) {
    URL.revokeObjectURL(evidenceImage.previewUrl);
    const msg = "Saved photograph exceeds current server upload size limits.";
    await updateOfflineDraftSyncState(draftId, expectedUserId, {
      syncStatus: "failed",
      lastSyncErrorCode: "image_too_large",
      lastSyncErrorMessage: msg,
      lastSyncAttemptAt: new Date().toISOString(),
    });
    return mapFailureResult(draftId, "image_too_large", msg);
  }

  await updateOfflineDraftSyncState(draftId, expectedUserId, {
    syncStatus: "syncing",
    lastSyncErrorCode: null,
    lastSyncErrorMessage: null,
    lastSyncAttemptAt: new Date().toISOString(),
  });

  try {
    const submitResult = await submitHazardReportWorkflow(
      {
        idempotencyKey: draft.idempotencyKey,
        categoryId: draft.categoryId,
        latitude: draft.latitude!,
        longitude: draft.longitude!,
        locationSource: draft.locationSource!,
        gpsAccuracyMeters: draft.gpsAccuracyMeters,
        clientCapturedAt: draft.clientCapturedAt,
        description: draft.description.trim() || null,
        landmarkNote: draft.landmarkNote.trim() || null,
        image: evidenceImage,
      },
      draft.recoveryDraft,
      onStageChange,
    );

    if (!submitResult.ok || !submitResult.data) {
      const code: OfflineSyncErrorCode = submitResult.errorCode ?? "unknown";
      const msg =
        submitResult.errorMessage ??
        "Submission could not complete. Saved draft was preserved for retry.";
      await updateOfflineDraftSyncState(draftId, expectedUserId, {
        recoveryDraft: submitResult.recoveryDraft ?? draft.recoveryDraft,
        syncStatus: "failed",
        lastSyncErrorCode: code,
        lastSyncErrorMessage: msg,
        lastSyncAttemptAt: new Date().toISOString(),
      });
      return mapFailureResult(draftId, code, msg);
    }

    const deleteRes = await deleteOfflineDraftForUser(draftId, expectedUserId);
    return {
      ok: true,
      draftId,
      submittedResult: submitResult.data,
      errorCode: null,
      errorMessage: null,
      localCleanupWarning: deleteRes.ok
        ? null
        : "Report submitted to the server, but local draft removal did not complete.",
    };
  } finally {
    if (evidenceImage.previewUrl) {
      URL.revokeObjectURL(evidenceImage.previewUrl);
    }
  }
}
