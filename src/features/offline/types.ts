import type {
  DraftRecoveryState,
  ImageCaptureSource,
  ReportLocationSource,
  SubmittedHazardReportResult,
} from "@/features/reporting/types";
import type { ReportingErrorCode } from "@/features/reporting/services/reportingService";

export type OfflineDraftSyncStatus = "draft" | "ready" | "syncing" | "failed";

export type OfflineStoreErrorCode =
  | "indexeddb_unavailable"
  | "quota_exceeded"
  | "draft_limit_reached"
  | "ownership_mismatch"
  | "not_found"
  | "storage_error";

export type OfflineSyncErrorCode =
  | ReportingErrorCode
  | "offline"
  | "auth_expired"
  | "incomplete_draft"
  | "draft_missing"
  | "ownership_mismatch";

export interface OfflineDraftPhotoMetadata {
  mimeType: "image/webp" | "image/jpeg" | "image/png";
  fileExtension: "webp" | "jpg" | "png";
  widthPx: number;
  heightPx: number;
  byteSize: number;
  originalSizeBytes: number;
  sha256Checksum: string;
  perceptualHash: string | null;
  perceptualHashAlgorithm: "dhash_v1" | "dhash_v2" | null;
  captureSource: ImageCaptureSource;
  originalFileName: string;
}

/**
 * Local IndexedDB draft record strictly partitioned by authenticated `ownerUserId`.
 * Contains zero credentials, tokens, or session secrets.
 */
export interface OfflineHazardDraftRecord {
  id: string;
  ownerUserId: string;
  idempotencyKey: string;
  categoryId: string;
  categoryNameEn: string;
  categoryNameTe: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: ReportLocationSource | null;
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
  description: string;
  landmarkNote: string;
  imageBlob: Blob | null;
  photoMeta: OfflineDraftPhotoMetadata | null;
  recoveryDraft: DraftRecoveryState | null;
  syncStatus: OfflineDraftSyncStatus;
  lastSyncErrorCode: OfflineSyncErrorCode | null;
  lastSyncErrorMessage: string | null;
  lastSyncAttemptAt: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export interface OfflineStoreResult<T> {
  ok: boolean;
  data: T | null;
  errorCode: OfflineStoreErrorCode | null;
  errorMessage: string | null;
}

export interface OfflineSyncResult {
  ok: boolean;
  draftId: string;
  submittedResult: SubmittedHazardReportResult | null;
  errorCode: OfflineSyncErrorCode | null;
  errorMessage: string | null;
  localCleanupWarning: string | null;
}
