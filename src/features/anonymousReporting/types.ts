import type { CompressedEvidenceImage, ReportLocationSource } from "@/features/reporting/types";

export interface AnonymousReportingStatus {
  isEnabled: boolean;
  maxReportsPerIpPerDay: number;
  maxImageBytes: number;
  resetTimezone: string;
  nextResetAt: string;
}

export interface AnonymousReportSubmissionInput {
  idempotencyKey: string;
  categoryId: string;
  latitude: number;
  longitude: number;
  locationSource: ReportLocationSource;
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
  description: string | null;
  privacyAcknowledged: boolean;
  turnstileToken: string;
  image: CompressedEvidenceImage;
}

export interface SubmittedAnonymousReportResult {
  reportId: string;
  referenceCode: string;
  isIdempotentReplay: boolean;
  evidenceProcessingStatus: string | null;
  moderationState: string | null;
  hazardId: string | null;
  remainingDailyReports: number;
  nextResetAt: string | null;
}

export type AnonymousReportingErrorCode =
  | "config_missing"
  | "disabled"
  | "daily_limit_reached"
  | "rate_limit_burst"
  | "global_cap"
  | "turnstile_failed"
  | "out_of_coverage"
  | "image_too_large"
  | "validation"
  | "network"
  | "unknown";

export interface AnonymousReportingServiceResult<T> {
  ok: boolean;
  data: T | null;
  errorCode: AnonymousReportingErrorCode | null;
  errorMessage: string | null;
  nextResetAt?: string | null;
}
