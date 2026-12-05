import type {
  EvidenceAssessmentStatus,
  ModerationPublicationStatus,
  ReportMatchingStatus,
} from "@/features/reporting/types";

export type ReportBadgeVariant = "pending_verification" | "verified_repair" | "hazard" | "neutral";

/** Maps report moderation state to consistent semantic indicator variants. */
export function getModerationBadgeVariant(status: ModerationPublicationStatus): ReportBadgeVariant {
  switch (status) {
    case "published":
      return "verified_repair";
    case "rejected":
      return "hazard";
    case "held":
      return "neutral";
    case "pending_review":
    default:
      return "pending_verification";
  }
}

/**
 * Maps internal duplicate-matching state to semantic UI badges without exposing
 * private candidate identifiers, heuristic scores, or unpublished record existence.
 */
export function getMatchingBadgeVariant(status: ReportMatchingStatus): ReportBadgeVariant {
  switch (status) {
    case "matching_failed":
      return "hazard";
    case "pending_evaluation":
    case "pending_matching_review":
    case "possible_recurrence":
      return "pending_verification";
    case "candidate_created":
    case "linked_existing":
    default:
      return "neutral";
  }
}

/**
 * Maps deterministic Phase 9 evidence assessment states to semantic UI indicators
 * without inflating confidence or presenting heuristic checks as authenticity proof.
 */
export function getEvidenceAssessmentBadgeVariant(
  status: EvidenceAssessmentStatus,
): ReportBadgeVariant {
  switch (status) {
    case "evidence_validated":
      return "verified_repair";
    case "technically_invalid":
    case "processing_failed":
      return "hazard";
    case "review_required":
    case "pending_processing":
    default:
      return "pending_verification";
  }
}
