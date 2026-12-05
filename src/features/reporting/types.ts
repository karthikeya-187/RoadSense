import type { Database } from "@/types/database.generated";

export type ModerationPublicationStatus =
  Database["public"]["Enums"]["moderation_publication_status"];
export type EvidenceProcessingStatus = Database["public"]["Enums"]["evidence_processing_status"];
export type ImagePrivacyStatus = Database["public"]["Enums"]["image_privacy_status"];
export type ImageValidationStatus = Database["public"]["Enums"]["image_validation_status"];

export type ReportLocationSource = "browser_gps" | "manual_pin" | "gps_adjusted";
export type ImageCaptureSource = "camera_capture" | "gallery_file";
export type ReportMatchingStatus =
  | "pending_evaluation"
  | "candidate_created"
  | "linked_existing"
  | "pending_matching_review"
  | "possible_recurrence"
  | "matching_failed";

export type EvidenceAssessmentStatus =
  | "pending_processing"
  | "evidence_validated"
  | "review_required"
  | "technically_invalid"
  | "processing_failed";

export interface ReportingEligibility {
  isEligible: boolean;
  eligibilityReason: string;
  pilotAreaId: string;
  pilotAreaCode: string;
  coverageMode: string;
  coverageCenterLatitude: number;
  coverageCenterLongitude: number;
  coverageRadiusMeters: number;
  publicReportingEnabled: boolean;
  maxReportsPerHour: number;
  maxReportsPerDay: number;
  maxActiveDrafts: number;
  maxImageBytes: number;
  reportsLastHour: number;
  reportsLastDay: number;
  activeDrafts: number;
}

export interface CompressedEvidenceImage {
  blob: Blob;
  mimeType: "image/webp" | "image/jpeg" | "image/png";
  fileExtension: "webp" | "jpg" | "png";
  widthPx: number;
  heightPx: number;
  byteSize: number;
  originalSizeBytes: number;
  sha256Checksum: string;
  perceptualHash: string | null;
  perceptualHashAlgorithm: "dhash_v1" | "dhash_v2" | null;
  previewUrl: string;
  captureSource: ImageCaptureSource;
  originalFileName: string;
}

export interface DraftRecoveryState {
  idempotencyKey: string;
  reportId: string;
  storageBucket: string;
  objectPath: string;
  uploadedToStorage: boolean;
}

export type SubmissionStage =
  "idle" | "creating_draft" | "uploading_photo" | "finalizing" | "submitted";

export interface HazardReportSubmissionInput {
  idempotencyKey: string;
  categoryId: string;
  latitude: number;
  longitude: number;
  locationSource: ReportLocationSource;
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
  description: string | null;
  landmarkNote: string | null;
  image: CompressedEvidenceImage;
}

export interface SubmittedHazardReportResult {
  reportId: string;
  submissionState: string;
  moderationState: ModerationPublicationStatus;
  submittedAt: string;
  imageId: string;
  fileSizeBytes: number;
  alreadySubmitted: boolean;
  matchingStatus: ReportMatchingStatus;
}

export interface MyHazardReportRecord {
  reportId: string;
  categoryId: string;
  categoryCode: string;
  categoryTranslationKey: string;
  categoryNameEn: string;
  categoryNameTe: string;
  pilotAreaId: string | null;
  pilotAreaCode: string | null;
  reportedLatitude: number;
  reportedLongitude: number;
  locationSource: ReportLocationSource;
  gpsAccuracyMeters: number | null;
  description: string | null;
  landmarkNote: string | null;
  submissionState: string;
  moderationState: ModerationPublicationStatus;
  evidenceProcessingStatus: EvidenceProcessingStatus;
  hazardId: string | null;
  submittedAt: string;
  createdAt: string;
  imageId: string | null;
  storageBucket: string | null;
  storageObjectPath: string | null;
  mimeType: string | null;
  fileSizeBytes: number | null;
  widthPx: number | null;
  heightPx: number | null;
  privacyStatus: ImagePrivacyStatus | null;
  validationStatus: ImageValidationStatus | null;
  exifStripped: boolean | null;
  captureSource: ImageCaptureSource | null;
  matchingStatus: ReportMatchingStatus;
  matchingEvaluatedAt: string | null;
  evidenceAssessmentStatus: EvidenceAssessmentStatus;
  evidenceAssessmentReasons: string[];
  evidenceAssessedAt: string | null;
  linkedPublicHazardId: string | null;
  totalCount: number;
}
