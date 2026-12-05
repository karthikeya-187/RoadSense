export type PrivacyReportTargetType =
  "hazard" | "hazard_description" | "privacy_request" | "harassment_abuse" | "other";

export type PrivacyReportCategory =
  | "personal_data_exposure"
  | "face_or_plate_concern"
  | "harassment_or_defamation"
  | "false_or_spam_content"
  | "dpdp_correction_or_grievance"
  | "account_deletion_followup"
  | "other";

export type PrivacyReportStatus =
  "submitted" | "under_review" | "resolved_action_taken" | "dismissed";

export interface SubmitPrivacyReportInput {
  targetType: PrivacyReportTargetType;
  reportCategory: PrivacyReportCategory;
  details: string;
  targetHazardId?: string | null;
  contactEmail?: string | null;
}

export interface PrivacyReportSubmissionResult {
  reportId: string;
  status: PrivacyReportStatus;
  createdAt: string;
}

export interface MyPrivacyReportRecord {
  reportId: string;
  targetType: PrivacyReportTargetType;
  targetHazardId: string | null;
  reportCategory: PrivacyReportCategory;
  details: string;
  status: PrivacyReportStatus;
  resolutionSummary: string | null;
  reviewedAt: string | null;
  createdAt: string;
}

export interface LegalOnboardingResult {
  profileId: string;
  termsAcceptedVersion: string;
  termsAcceptedAt: string;
  privacyNoticeAcknowledgedAt: string;
  optionalPrivacyUpdatesConsent: boolean;
  optionalPrivacyConsentUpdatedAt: string;
}

export interface PrivacyPreferencesResult {
  profileId: string;
  optionalPrivacyUpdatesConsent: boolean;
  optionalPrivacyConsentUpdatedAt: string;
}

export interface AccountDeletionResult {
  ok: boolean;
  purgedStorageObjects: number;
  deletedDraftReports: number;
  anonymizedRecords: number;
  deletedAt: string;
}

export interface PrivacyServiceResult<T> {
  ok: boolean;
  data: T | null;
  errorCode:
    | "unauthenticated"
    | "validation"
    | "rate_limit"
    | "confirmation_required"
    | "config_missing"
    | "network"
    | "unknown"
    | null;
  errorMessage: string | null;
}
