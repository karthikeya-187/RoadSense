import {
  PILOT_COVERAGE_CENTER,
  PILOT_COVERAGE_RADIUS_METERS,
} from "@/features/map/config/mapConfig";
import type { ReportingEligibility } from "@/features/reporting/types";
import { MyReportsPage } from "@/pages/MyReportsPage";
import { ReportHazardPage } from "@/pages/ReportHazardPage";

const DEV_PREVIEW_ELIGIBILITY: ReportingEligibility = {
  isEligible: true,
  eligibilityReason: "dev_ui_preview",
  pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
  pilotAreaCode: "nellore_ap_in",
  coverageMode: "radius",
  coverageCenterLatitude: PILOT_COVERAGE_CENTER[1],
  coverageCenterLongitude: PILOT_COVERAGE_CENTER[0],
  coverageRadiusMeters: PILOT_COVERAGE_RADIUS_METERS,
  publicReportingEnabled: false,
  maxReportsPerHour: 5,
  maxReportsPerDay: 20,
  maxActiveDrafts: 3,
  maxImageBytes: 1_048_576,
  reportsLastHour: 0,
  reportsLastDay: 0,
  activeDrafts: 0,
};

/**
 * Local development-only UI preview pages for visually verifying /report and /my-reports
 * layouts without creating synthetic auth accounts or database records.
 * Excluded completely from production bundles via `import.meta.env.DEV`.
 */
export function DevReportingPreviewPage() {
  if (!import.meta.env.DEV) {
    return null;
  }
  return (
    <ReportHazardPage
      devEligibilityOverride={DEV_PREVIEW_ELIGIBILITY}
      devPreviewNotice="Local DEV UI Preview only: MapLibre location picker, client image compression, and active database categories are real; submissions require a signed-in allowlisted account at /report."
    />
  );
}

export function DevMyReportsPreviewPage() {
  if (!import.meta.env.DEV) {
    return null;
  }
  return <MyReportsPage devEmptyOverride />;
}
