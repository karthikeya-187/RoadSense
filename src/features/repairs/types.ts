import type { Database } from "@/types/database.generated";
import type { CompressedEvidenceImage } from "@/features/reporting/types";

export type RepairClaimReviewState = Database["public"]["Enums"]["repair_claim_review_state"];
export type RepairVerificationOutcome = Database["public"]["Enums"]["repair_verification_outcome"];
export type HazardLifecycleStatus = Database["public"]["Enums"]["hazard_lifecycle_status"];
export type HazardEventType = Database["public"]["Enums"]["hazard_event_type"];
export type EvidenceProcessingStatus = Database["public"]["Enums"]["evidence_processing_status"];

export type RepairEvidenceAssessmentStatus =
  | "pending_processing"
  | "evidence_validated"
  | "review_required"
  | "technically_invalid"
  | "processing_failed";

export type RepairLocationSource =
  "browser_gps" | "gps_adjusted" | "manual_pin" | "hazard_pin_verified";

export type ReopeningReasonCode =
  "recurring_damage" | "incomplete_repair_observed" | "incorrectly_marked_resolved";

export type RepairSubmissionStage =
  "idle" | "creating_draft" | "uploading_photo" | "finalizing" | "submitted";

export interface RepairDraftRecoveryState {
  idempotencyKey: string;
  repairClaimId: string;
  storageBucket: string;
  objectPath: string;
  uploadedToStorage: boolean;
}

export interface RepairClaimSubmissionInput {
  idempotencyKey: string;
  hazardId: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: RepairLocationSource;
  gpsAccuracyMeters: number | null;
  claimNotes: string;
  claimedRepairedAt: string | null;
  image: CompressedEvidenceImage;
}

export interface SubmittedRepairClaimResult {
  repairClaimId: string;
  hazardId: string;
  submissionState: string;
  reviewState: RepairClaimReviewState;
  submittedAt: string;
  imageId: string;
  fileSizeBytes: number;
  alreadySubmitted: boolean;
}

export interface HazardRepairStatusSummary {
  hazardId: string;
  hazardLifecycleStatus: HazardLifecycleStatus;
  currentLifecycleEpisode: number;
  resolvedAt: string | null;
  lastReopenedAt: string | null;
  reopenCount: number;
  activeClaimId: string | null;
  activeClaimReviewState: RepairClaimReviewState | null;
  activeClaimEvidenceStatus: RepairEvidenceAssessmentStatus | null;
  activeClaimSubmittedAt: string | null;
  activeClaimNotes: string | null;
  isMyActiveClaim: boolean;
  confirmedRepairedCount: number;
  incompleteRepairCount: number;
  stillDamagedCount: number;
  inconclusiveCount: number;
  myVerificationOutcome: RepairVerificationOutcome | null;
  myVerificationNotes: string | null;
  canSubmitRepairClaim: boolean;
  submitClaimBlockReason: string;
  canVerifyRepair: boolean;
  verifyBlockReason: string;
  canRequestReopening: boolean;
  reopenBlockReason: string;
  hasPendingReopeningRequest: boolean;
  requiredRepairConfirmations?: number;
  requiredReopenConfirmations?: number;
  pendingReopeningCount?: number;
}

export interface HazardLifecycleEventRecord {
  eventId: string;
  eventType: HazardEventType;
  previousLifecycleStatus: HazardLifecycleStatus | null;
  newLifecycleStatus: HazardLifecycleStatus | null;
  lifecycleEpisode: number;
  actorRoleSnapshot: string;
  summaryCode: string | null;
  occurredAt: string;
}

export interface MyRepairClaimRecord {
  repairClaimId: string;
  hazardId: string;
  categoryCode: string;
  categoryNameEn: string;
  categoryNameTe: string;
  hazardLifecycleStatus: HazardLifecycleStatus;
  submissionState: string;
  reviewState: RepairClaimReviewState;
  evidenceProcessingStatus: EvidenceProcessingStatus;
  evidenceAssessmentStatus: RepairEvidenceAssessmentStatus;
  evidenceAssessmentReasons: string[];
  claimNotes: string | null;
  claimedRepairedAt: string;
  submittedAt: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  storageBucket: string | null;
  storageObjectPath: string | null;
  totalCount: number;
}

export interface MyReopeningRequestRecord {
  requestId: string;
  hazardId: string;
  categoryCode: string;
  categoryNameEn: string;
  categoryNameTe: string;
  hazardLifecycleStatus: HazardLifecycleStatus;
  reasonCode: ReopeningReasonCode;
  requestNotes: string | null;
  reviewState: string;
  decisionReason: string | null;
  decidedAt: string | null;
  createdAt: string;
  totalCount: number;
}
