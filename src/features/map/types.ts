import type { Database } from "@/types/database.generated";

export type HazardLifecycleStatus = Database["public"]["Enums"]["hazard_lifecycle_status"];
export type PublicHazardLifecycleStatus = Exclude<HazardLifecycleStatus, "rejected">;

export type HazardCategoryRow = Pick<
  Database["public"]["Tables"]["hazard_categories"]["Row"],
  | "id"
  | "code"
  | "translation_key"
  | "name_en"
  | "name_te"
  | "display_order"
  | "requires_baseline_evidence"
  | "requires_manual_verification"
>;

export interface PilotCoverageMetadata {
  id: string;
  code: string;
  nameEn: string;
  nameTe: string;
  isActive: boolean;
  reportingEnabled: boolean;
  boundaryEnforcementActive: boolean;
  coverageMode: "radius" | "verified_polygon";
  coverageCenterLat: number | null;
  coverageCenterLng: number | null;
  coverageRadiusMeters: number | null;
}

export interface PublishedHazardMapRecord {
  id: string;
  categoryId: string;
  categoryCode: string;
  categoryTranslationKey: string;
  pilotAreaId: string | null;
  latitude: number;
  longitude: number;
  locationAccuracyMeters: number | null;
  lifecycleStatus: PublicHazardLifecycleStatus;
  estimatedSeverity: number | null;
  severityUncertainty: string;
  evidenceConfidence: number | null;
  confidenceStatus: string;
  independentConfirmationCount: number;
  reportCount: number;
  firstObservedAt: string;
  lastObservedAt: string;
  updatedAt: string;
}

export interface MapBoundingBox {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
}

export interface HazardBboxQueryResult {
  hazards: PublishedHazardMapRecord[];
  totalMatching: number;
  isTruncated: boolean;
}

export interface BrowserLocationReading {
  longitude: number;
  latitude: number;
  accuracyMeters: number | null;
  capturedAt: string;
  isLowAccuracy: boolean;
  approximateDistanceFromNelloreKm: number;
  outsideReferenceRadius: boolean;
}

export type GeolocationState =
  | { status: "idle" }
  | { status: "locating" }
  | { status: "granted"; reading: BrowserLocationReading }
  | {
      status: "error";
      reason: "unsupported" | "permission_denied" | "position_unavailable" | "timeout" | "unknown";
    };

export type HazardMapDataStatus = "idle" | "loading" | "ready" | "error";

export type MapThemeMode = "light" | "dark";

export interface HazardMapFilters {
  categoryId: string;
  lifecycleStatus: "all" | PublicHazardLifecycleStatus;
}

export type CommunityVerificationStance = "still_exists" | "incorrect_info";

export interface PublishedHazardDetailRecord extends PublishedHazardMapRecord {
  categoryNameEn: string;
  categoryNameTe: string;
}

export interface HazardCommunityVerificationSummary {
  hazardId: string;
  stillExistsCount: number;
  incorrectInfoCount: number;
  independentConfirmationCount: number;
  myStance: CommunityVerificationStance | null;
  myNote: string | null;
  myUpdatedAt: string | null;
  isOriginalReporter: boolean;
  canVerify: boolean;
  eligibilityReason: string;
  hasOpenConflict: boolean;
  requiredConfirmations?: number;
  consequentialEligible?: boolean;
  consequentialBlockReason?: string;
  hasMySupportingPhoto?: boolean;
}

export interface SubmittedHazardVerificationResult {
  hazardId: string;
  myStance: CommunityVerificationStance;
  myNote: string | null;
  isCountedIndependent: boolean;
  stillExistsCount: number;
  incorrectInfoCount: number;
  independentConfirmationCount: number;
  updatedAt: string;
}
