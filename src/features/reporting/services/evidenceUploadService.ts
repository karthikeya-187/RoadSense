import { getLazySupabaseClient } from "@/features/auth/services/authService";
import type { CompressedEvidenceImage } from "@/features/reporting/types";

export type VerificationUploadTargetKind =
  "hazard_confirmation" | "repair_verification" | "reopening_request";

export interface VerificationEvidenceRpcPayload {
  uploadId: string;
  storageObjectPath: string;
  mimeType: string;
  widthPx: number;
  heightPx: number;
  sha256Checksum: string;
  perceptualHash: string | null;
  perceptualHashAlgorithm: string;
  captureSource: string;
}

function extensionFromMime(mimeType: string): "jpg" | "png" | "webp" {
  if (mimeType === "image/png") {
    return "png";
  }
  if (mimeType === "image/jpeg") {
    return "jpg";
  }
  return "webp";
}

export async function uploadVerificationEvidenceSlot(
  targetKind: VerificationUploadTargetKind,
  targetId: string,
  image: CompressedEvidenceImage,
): Promise<{
  ok: boolean;
  payload: VerificationEvidenceRpcPayload | null;
  errorMessage: string | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      payload: null,
      errorMessage: "Supabase client configuration is missing.",
    };
  }

  try {
    const { data: slotRows, error: slotErr } = await client.rpc(
      "begin_verification_evidence_upload",
      {
        p_target_kind: targetKind,
        p_target_id: targetId,
      },
    );

    if (slotErr) {
      return {
        ok: false,
        payload: null,
        errorMessage: slotErr.message,
      };
    }

    const slot = Array.isArray(slotRows) ? slotRows[0] : slotRows;
    if (!slot) {
      return {
        ok: false,
        payload: null,
        errorMessage: "Could not reserve private verification upload slot.",
      };
    }

    const ext = extensionFromMime(image.mimeType);
    const objectPath = `${slot.storage_object_prefix}/evidence.${ext}`;

    const { error: uploadErr } = await client.storage
      .from(slot.storage_bucket)
      .upload(objectPath, image.blob, {
        contentType: image.mimeType,
        cacheControl: "3600",
        upsert: false,
      });

    if (uploadErr) {
      return {
        ok: false,
        payload: null,
        errorMessage: uploadErr.message,
      };
    }

    return {
      ok: true,
      errorMessage: null,
      payload: {
        uploadId: slot.upload_id,
        storageObjectPath: objectPath,
        mimeType: image.mimeType,
        widthPx: image.widthPx,
        heightPx: image.heightPx,
        sha256Checksum: image.sha256Checksum,
        perceptualHash: image.perceptualHash ?? null,
        perceptualHashAlgorithm: image.perceptualHashAlgorithm ?? "dhash_v2",
        captureSource: image.captureSource,
      },
    };
  } catch (err) {
    return {
      ok: false,
      payload: null,
      errorMessage: err instanceof Error ? err.message : "Failed to upload supporting photo.",
    };
  }
}
