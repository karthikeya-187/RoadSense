import { getLazySupabaseClient } from "@/features/auth/services/authService";
import { uploadVerificationEvidenceSlot } from "@/features/reporting/services/evidenceUploadService";
import type { CompressedEvidenceImage } from "@/features/reporting/types";
import type { Json } from "@/types/database.generated";
import type {
  HazardLifecycleEventRecord,
  HazardRepairStatusSummary,
  MyRepairClaimRecord,
  MyReopeningRequestRecord,
  ReopeningReasonCode,
  RepairClaimSubmissionInput,
  RepairDraftRecoveryState,
  RepairEvidenceAssessmentStatus,
  RepairSubmissionStage,
  RepairVerificationOutcome,
  SubmittedRepairClaimResult,
} from "@/features/repairs/types";

export type RepairErrorCode =
  | "config_missing"
  | "unauthenticated"
  | "pilot_restricted"
  | "account_restricted"
  | "eligibility_pending"
  | "already_open_claim"
  | "too_far_from_hazard"
  | "self_verification"
  | "cooldown"
  | "edit_limit"
  | "rate_limit"
  | "draft_limit"
  | "image_too_large"
  | "unavailable"
  | "network"
  | "unknown";

export interface RepairServiceResult<T> {
  ok: boolean;
  data: T | null;
  errorCode: RepairErrorCode | null;
  errorMessage: string | null;
  recoveryDraft?: RepairDraftRecoveryState | null;
}

export function classifyRepairError(rawMessage: string | undefined): {
  code: RepairErrorCode;
  message: string;
} {
  const msg = rawMessage?.trim() ?? "";
  const lower = msg.toLowerCase();

  if (lower.includes("authentication is required") || lower.includes("jwt")) {
    return { code: "unauthenticated", message: msg };
  }
  if (lower.includes("restricted to approved pilot test accounts")) {
    return { code: "pilot_restricted", message: msg };
  }
  if (lower.includes("temporarily restricted") || lower.includes("restricted from submitting")) {
    return { code: "account_restricted", message: msg };
  }
  if (lower.includes("account_too_new_48h") || lower.includes("needs_valid_contribution_history")) {
    return { code: "eligibility_pending", message: msg };
  }
  if (lower.includes("already open for this hazard") || lower.includes("already have a pending")) {
    return { code: "already_open_claim", message: msg };
  }
  if (lower.includes("250 meters from the hazard")) {
    return { code: "too_far_from_hazard", message: msg };
  }
  if (lower.includes("verify your own repair claim")) {
    return { code: "self_verification", message: msg };
  }
  if (lower.includes("wait at least 20 seconds")) {
    return { code: "cooldown", message: msg };
  }
  if (lower.includes("maximum verification update count")) {
    return { code: "edit_limit", message: msg };
  }
  if (lower.includes("hourly") || lower.includes("daily") || lower.includes("limit reached")) {
    return { code: "rate_limit", message: msg };
  }
  if (lower.includes("too many unsubmitted repair claim drafts")) {
    return { code: "draft_limit", message: msg };
  }
  if (lower.includes("violates the 1 mib") || lower.includes("payload too large")) {
    return { code: "image_too_large", message: msg };
  }
  if (
    lower.includes("not found") ||
    lower.includes("not open") ||
    lower.includes("only published")
  ) {
    return { code: "unavailable", message: msg };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("timeout")
  ) {
    return { code: "network", message: msg };
  }
  return { code: "unknown", message: msg || "Unexpected repair tracking error." };
}

function normalizeAssessmentStatus(
  value: string | null | undefined,
): RepairEvidenceAssessmentStatus | null {
  switch (value) {
    case "pending_processing":
    case "evidence_validated":
    case "review_required":
    case "technically_invalid":
    case "processing_failed":
      return value;
    default:
      return null;
  }
}

export async function fetchHazardRepairStatus(
  hazardId: string,
): Promise<RepairServiceResult<HazardRepairStatusSummary | null>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    const { data, error } = await client.rpc("get_hazard_repair_status_and_verifications", {
      p_hazard_id: hazardId,
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const r = Array.isArray(data) ? data[0] : data;
    if (!r) {
      return { ok: true, data: null, errorCode: null, errorMessage: null };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: r.hazard_id,
        hazardLifecycleStatus: r.hazard_lifecycle_status,
        currentLifecycleEpisode: r.current_lifecycle_episode,
        resolvedAt: r.resolved_at,
        lastReopenedAt: r.last_reopened_at,
        reopenCount: r.reopen_count,
        activeClaimId: r.active_claim_id,
        activeClaimReviewState: r.active_claim_review_state,
        activeClaimEvidenceStatus: normalizeAssessmentStatus(r.active_claim_evidence_status),
        activeClaimSubmittedAt: r.active_claim_submitted_at,
        activeClaimNotes: r.active_claim_notes,
        isMyActiveClaim: r.is_my_active_claim,
        confirmedRepairedCount: r.confirmed_repaired_count,
        incompleteRepairCount: r.incomplete_repair_count,
        stillDamagedCount: r.still_damaged_count,
        inconclusiveCount: r.inconclusive_count,
        myVerificationOutcome: r.my_verification_outcome,
        myVerificationNotes: r.my_verification_notes,
        canSubmitRepairClaim: r.can_submit_repair_claim,
        submitClaimBlockReason: r.submit_claim_block_reason,
        canVerifyRepair: r.can_verify_repair,
        verifyBlockReason: r.verify_block_reason,
        canRequestReopening: r.can_request_reopening,
        reopenBlockReason: r.reopen_block_reason,
        hasPendingReopeningRequest: r.has_pending_reopening_request,
        requiredRepairConfirmations: Number(r.required_repair_confirmations ?? 2),
        requiredReopenConfirmations: Number(r.required_reopen_confirmations ?? 2),
        pendingReopeningCount: Number(r.pending_reopening_count ?? 0),
      },
    };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function fetchHazardLifecycleHistory(
  hazardId: string,
): Promise<RepairServiceResult<HazardLifecycleEventRecord[]>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    const { data, error } = await client.rpc("get_hazard_lifecycle_history", {
      p_hazard_id: hazardId,
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const rows = (data ?? []).map((r) => ({
      eventId: r.event_id,
      eventType: r.event_type,
      previousLifecycleStatus: r.previous_lifecycle_status,
      newLifecycleStatus: r.new_lifecycle_status,
      lifecycleEpisode: r.lifecycle_episode,
      actorRoleSnapshot: r.actor_role_snapshot,
      summaryCode: r.summary_code,
      occurredAt: r.occurred_at,
    }));
    return { ok: true, data: rows, errorCode: null, errorMessage: null };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function discardDraftRepairClaim(
  repairClaimId: string,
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
    // Best-effort draft photo removal
  }
  try {
    await client.rpc("discard_draft_repair_claim", { p_repair_claim_id: repairClaimId });
  } catch {
    // Ignore non-critical draft withdrawal cleanup errors
  }
}

export async function submitRepairClaimWorkflow(
  input: RepairClaimSubmissionInput,
  recoveryDraft: RepairDraftRecoveryState | null,
  onStageChange?: (stage: RepairSubmissionStage) => void,
): Promise<RepairServiceResult<SubmittedRepairClaimResult>> {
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

  let workingDraft: RepairDraftRecoveryState | null = recoveryDraft;

  try {
    if (!workingDraft || workingDraft.idempotencyKey !== input.idempotencyKey) {
      onStageChange?.("creating_draft");
      const { data: draftRows, error: draftError } = await client.rpc("create_repair_claim_draft", {
        p_idempotency_key: input.idempotencyKey,
        p_hazard_id: input.hazardId,
        ...(input.latitude !== null ? { p_latitude: input.latitude } : {}),
        ...(input.longitude !== null ? { p_longitude: input.longitude } : {}),
        p_location_source: input.locationSource,
        ...(input.gpsAccuracyMeters !== null
          ? { p_gps_accuracy_meters: input.gpsAccuracyMeters }
          : {}),
        ...(input.claimNotes.trim() ? { p_claim_notes: input.claimNotes.trim() } : {}),
        p_image_extension: input.image.fileExtension,
      });

      if (draftError) {
        const c = classifyRepairError(draftError.message);
        return {
          ok: false,
          data: null,
          errorCode: c.code,
          errorMessage: c.message,
          recoveryDraft: null,
        };
      }

      const draft = Array.isArray(draftRows) ? draftRows[0] : draftRows;
      if (!draft) {
        return {
          ok: false,
          data: null,
          errorCode: "unknown",
          errorMessage: "Draft creation did not return a repair claim identifier.",
          recoveryDraft: null,
        };
      }

      workingDraft = {
        idempotencyKey: input.idempotencyKey,
        repairClaimId: draft.repair_claim_id,
        storageBucket: draft.storage_bucket,
        objectPath: draft.suggested_object_path,
        uploadedToStorage: draft.already_submitted,
      };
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
        const msg = uploadError.message.toLowerCase();
        if (!msg.includes("already exists") && !msg.includes("duplicate")) {
          const c = classifyRepairError(uploadError.message);
          return {
            ok: false,
            data: null,
            errorCode: c.code,
            errorMessage: c.message,
            recoveryDraft: workingDraft,
          };
        }
      }
      workingDraft = { ...workingDraft, uploadedToStorage: true };
    }

    onStageChange?.("finalizing");
    const { data: finRows, error: finError } = await client.rpc("finalize_repair_claim", {
      p_repair_claim_id: workingDraft.repairClaimId,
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
      ...(input.claimedRepairedAt ? { p_claimed_repaired_at: input.claimedRepairedAt } : {}),
    });

    if (finError) {
      const c = classifyRepairError(finError.message);
      return {
        ok: false,
        data: null,
        errorCode: c.code,
        errorMessage: c.message,
        recoveryDraft: workingDraft,
      };
    }

    const fin = Array.isArray(finRows) ? finRows[0] : finRows;
    if (!fin) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: "Repair claim finalization did not return confirmation details.",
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
        repairClaimId: fin.repair_claim_id,
        hazardId: fin.hazard_id,
        submissionState: fin.submission_state,
        reviewState: fin.review_state,
        submittedAt: fin.submitted_at,
        imageId: fin.image_id,
        fileSizeBytes: fin.file_size_bytes,
        alreadySubmitted: fin.already_submitted,
      },
    };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return {
      ok: false,
      data: null,
      errorCode: c.code,
      errorMessage: c.message,
      recoveryDraft: workingDraft,
    };
  }
}

export async function withdrawMyRepairClaim(
  repairClaimId: string,
  reason?: string,
): Promise<RepairServiceResult<{ hazardId: string; hazardLifecycleStatus: string }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    const { data, error } = await client.rpc("withdraw_my_repair_claim", {
      p_repair_claim_id: repairClaimId,
      ...(reason?.trim() ? { p_reason: reason.trim() } : {}),
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: false, data: null, errorCode: "unknown", errorMessage: "Withdrawal failed." };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: row.hazard_id,
        hazardLifecycleStatus: row.hazard_lifecycle_status,
      },
    };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function submitRepairVerification(
  repairClaimId: string,
  outcome: RepairVerificationOutcome,
  note?: string | null,
  evidenceImage?: CompressedEvidenceImage | null,
): Promise<
  RepairServiceResult<{
    repairClaimId: string;
    reviewState: string;
    hazardLifecycleStatus: string;
    myOutcome: RepairVerificationOutcome;
    confirmedRepairedCount: number;
    incompleteRepairCount: number;
    stillDamagedCount: number;
    inconclusiveCount: number;
    updatedAt: string;
  }>
> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    let uploadedPayload: Record<string, unknown> | null = null;
    if (evidenceImage) {
      const slotRes = await uploadVerificationEvidenceSlot(
        "repair_verification",
        repairClaimId,
        evidenceImage,
      );
      if (!slotRes.ok || !slotRes.payload) {
        const c = classifyRepairError(slotRes.errorMessage ?? undefined);
        return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
      }
      uploadedPayload = slotRes.payload as unknown as Record<string, unknown>;
    }

    const { data, error } = await client.rpc("submit_repair_verification", {
      p_repair_claim_id: repairClaimId,
      p_outcome: outcome,
      ...(note?.trim() ? { p_note: note.trim() } : {}),
      ...(uploadedPayload ? { p_evidence: uploadedPayload as unknown as Json } : {}),
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: false, data: null, errorCode: "unknown", errorMessage: "Verification failed." };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        repairClaimId: row.repair_claim_id,
        reviewState: row.review_state,
        hazardLifecycleStatus: row.hazard_lifecycle_status,
        myOutcome: row.my_outcome,
        confirmedRepairedCount: row.confirmed_repaired_count,
        incompleteRepairCount: row.incomplete_repair_count,
        stillDamagedCount: row.still_damaged_count,
        inconclusiveCount: row.inconclusive_count,
        updatedAt: row.updated_at,
      },
    };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function submitHazardReopeningRequest(
  hazardId: string,
  reasonCode: ReopeningReasonCode,
  notes: string,
  evidenceImage?: CompressedEvidenceImage | null,
): Promise<RepairServiceResult<{ requestId: string; reviewState: string }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    let uploadedPayload: Record<string, unknown> | null = null;
    if (evidenceImage) {
      const slotRes = await uploadVerificationEvidenceSlot(
        "reopening_request",
        hazardId,
        evidenceImage,
      );
      if (!slotRes.ok || !slotRes.payload) {
        const c = classifyRepairError(slotRes.errorMessage ?? undefined);
        return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
      }
      uploadedPayload = slotRes.payload as unknown as Record<string, unknown>;
    }

    const { data, error } = await client.rpc("submit_hazard_reopening_request", {
      p_hazard_id: hazardId,
      p_reason_code: reasonCode,
      p_notes: notes.trim(),
      ...(uploadedPayload ? { p_evidence: uploadedPayload as unknown as Json } : {}),
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: "Reopening request failed.",
      };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { requestId: row.request_id, reviewState: row.review_state },
    };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function fetchMyRepairClaims(
  limit = 10,
  offset = 0,
): Promise<RepairServiceResult<{ claims: MyRepairClaimRecord[]; totalCount: number }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    const { data, error } = await client.rpc("get_my_repair_claims", {
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const rows = data ?? [];
    const totalCount = rows[0]?.total_count ?? 0;
    const claims: MyRepairClaimRecord[] = rows.map((r) => ({
      repairClaimId: r.repair_claim_id,
      hazardId: r.hazard_id,
      categoryCode: r.category_code,
      categoryNameEn: r.category_name_en,
      categoryNameTe: r.category_name_te,
      hazardLifecycleStatus: r.hazard_lifecycle_status,
      submissionState: r.submission_state,
      reviewState: r.review_state,
      evidenceProcessingStatus: r.evidence_processing_status,
      evidenceAssessmentStatus:
        normalizeAssessmentStatus(r.evidence_assessment_status) ?? "pending_processing",
      evidenceAssessmentReasons: Array.isArray(r.evidence_assessment_reasons)
        ? r.evidence_assessment_reasons
        : [],
      claimNotes: r.claim_notes,
      claimedRepairedAt: r.claimed_repaired_at,
      submittedAt: r.submitted_at,
      decidedAt: r.decided_at,
      decisionReason: r.decision_reason,
      storageBucket: r.storage_bucket,
      storageObjectPath: r.storage_object_path,
      totalCount,
    }));
    return { ok: true, errorCode: null, errorMessage: null, data: { claims, totalCount } };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}

export async function fetchMyReopeningRequests(
  limit = 10,
  offset = 0,
): Promise<RepairServiceResult<{ requests: MyReopeningRequestRecord[]; totalCount: number }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorCode: "config_missing", errorMessage: "Config missing." };
  }

  try {
    const { data, error } = await client.rpc("get_my_reopening_requests", {
      p_limit: limit,
      p_offset: offset,
    });
    if (error) {
      const c = classifyRepairError(error.message);
      return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
    }
    const rows = data ?? [];
    const totalCount = rows[0]?.total_count ?? 0;
    const requests: MyReopeningRequestRecord[] = rows.map((r) => ({
      requestId: r.request_id,
      hazardId: r.hazard_id,
      categoryCode: r.category_code,
      categoryNameEn: r.category_name_en,
      categoryNameTe: r.category_name_te,
      hazardLifecycleStatus: r.hazard_lifecycle_status,
      reasonCode: r.reason_code as ReopeningReasonCode,
      requestNotes: r.request_notes,
      reviewState: r.review_state,
      decisionReason: r.decision_reason,
      decidedAt: r.decided_at,
      createdAt: r.created_at,
      totalCount,
    }));
    return { ok: true, errorCode: null, errorMessage: null, data: { requests, totalCount } };
  } catch (err) {
    const c = classifyRepairError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: c.code, errorMessage: c.message };
  }
}
