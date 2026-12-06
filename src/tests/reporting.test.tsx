import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { INDIA_CAMERA_CENTER } from "@/features/map/config/mapConfig";
import { isPointWithinIndiaCoverage } from "@/features/map/utils/indiaCoverage";
import {
  ImageProcessingError,
  MAX_RAW_UPLOAD_SOURCE_BYTES,
  validateRawImageSelection,
} from "@/features/reporting/utils/imageProcessor";
import {
  computeDHash64FromLuminanceMatrix,
  hammingDistanceHex64,
} from "@/features/reporting/utils/perceptualHash";
import type { fetchHazardCategories } from "@/features/map/services/mapService";
import type {
  createPrivateReportImageSignedUrl,
  discardDraftReport,
  fetchMyReportDetail,
  fetchMyReports,
  fetchReportingEligibility,
  retryMyReportMatching,
  submitHazardReportWorkflow,
} from "@/features/reporting/services/reportingService";
import type { MyHazardReportRecord } from "@/features/reporting/types";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import { MyReportDetailPage } from "@/pages/MyReportDetailPage";
import { MyReportsPage } from "@/pages/MyReportsPage";
import { ReportHazardPage } from "@/pages/ReportHazardPage";

const mockFetchCategories = vi.fn<typeof fetchHazardCategories>();
const mockFetchEligibility = vi.fn<typeof fetchReportingEligibility>();
const mockSubmitWorkflow = vi.fn<typeof submitHazardReportWorkflow>();
const mockDiscardDraft = vi.fn<typeof discardDraftReport>();
const mockFetchMyReports = vi.fn<typeof fetchMyReports>();
const mockFetchMyReportDetail = vi.fn<typeof fetchMyReportDetail>();
const mockCreateSignedUrl = vi.fn<typeof createPrivateReportImageSignedUrl>();
const mockRetryMatching = vi.fn<typeof retryMyReportMatching>();

vi.mock("@/features/map/services/mapService", () => ({
  fetchHazardCategories: (...args: Parameters<typeof fetchHazardCategories>) =>
    mockFetchCategories(...args),
}));

vi.mock("@/features/reporting/services/reportingService", () => ({
  fetchReportingEligibility: (...args: Parameters<typeof fetchReportingEligibility>) =>
    mockFetchEligibility(...args),
  submitHazardReportWorkflow: (...args: Parameters<typeof submitHazardReportWorkflow>) =>
    mockSubmitWorkflow(...args),
  discardDraftReport: (...args: Parameters<typeof discardDraftReport>) => mockDiscardDraft(...args),
  fetchMyReports: (...args: Parameters<typeof fetchMyReports>) => mockFetchMyReports(...args),
  fetchMyReportDetail: (...args: Parameters<typeof fetchMyReportDetail>) =>
    mockFetchMyReportDetail(...args),
  retryMyReportMatching: (...args: Parameters<typeof retryMyReportMatching>) =>
    mockRetryMatching(...args),
  createPrivateReportImageSignedUrl: (
    ...args: Parameters<typeof createPrivateReportImageSignedUrl>
  ) => mockCreateSignedUrl(...args),
}));

const SAMPLE_CATEGORIES = [
  {
    id: "dcd582c9-81a9-473f-b93a-e7a1e4f32869",
    code: "pothole",
    translation_key: "hazards.categories.pothole",
    name_en: "Pothole",
    name_te: "రహదారి గుంత",
    display_order: 1,
    requires_baseline_evidence: false,
    requires_manual_verification: false,
  },
  {
    id: "fa4a0203-47fe-44ea-a300-d53866278c12",
    code: "suspected_missing_road_sign",
    translation_key: "hazards.categories.suspected_missing_road_sign",
    name_en: "Suspected missing road sign",
    name_te: "తప్పిపోయినట్లు అనుమానిస్తున్న రహదారి సూచిక",
    display_order: 5,
    requires_baseline_evidence: true,
    requires_manual_verification: true,
  },
];

const ELIGIBLE_PILOT = {
  isEligible: true,
  eligibilityReason: "allowlisted",
  pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
  pilotAreaCode: "india_in",
  coverageMode: "verified_polygon",
  coverageCenterLatitude: INDIA_CAMERA_CENTER[1],
  coverageCenterLongitude: INDIA_CAMERA_CENTER[0],
  coverageRadiusMeters: 0,
  publicReportingEnabled: false,
  maxReportsPerHour: 5,
  maxReportsPerDay: 20,
  maxActiveDrafts: 3,
  maxImageBytes: 1_048_576,
  reportsLastHour: 0,
  reportsLastDay: 0,
  activeDrafts: 0,
};

function renderWithProviders(route: string) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[route]}>
          <Routes>
            <Route path="/report" element={<ReportHazardPage />} />
            <Route path="/my-reports" element={<MyReportsPage />} />
            <Route path="/my-reports/:reportId" element={<MyReportDetailPage />} />
          </Routes>
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 6 Hazard Reporting, Validation, and My Reports", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    vi.clearAllMocks();

    mockFetchCategories.mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES,
      errorType: null,
    });
    mockFetchEligibility.mockResolvedValue({
      ok: true,
      data: ELIGIBLE_PILOT,
      errorCode: null,
      errorMessage: null,
    });
    mockDiscardDraft.mockResolvedValue(undefined);
  });

  it("enforces image validation rules for SVG, HEIC, empty files, and raw oversize files", () => {
    const emptyFile = new File([], "empty.jpg", { type: "image/jpeg" });
    expect(() => validateRawImageSelection(emptyFile)).toThrowError(ImageProcessingError);

    const svgFile = new File(["<svg/>"], "hazard.svg", { type: "image/svg+xml" });
    try {
      validateRawImageSelection(svgFile);
      throw new Error("Expected SVG rejection");
    } catch (err) {
      expect(err).toBeInstanceOf(ImageProcessingError);
      expect((err as ImageProcessingError).code).toBe("unsupported_format");
    }

    const heicFile = new File(["fake"], "IMG_001.heic", { type: "image/heic" });
    try {
      validateRawImageSelection(heicFile);
      throw new Error("Expected HEIC rejection");
    } catch (err) {
      expect((err as ImageProcessingError).code).toBe("heic_unsupported");
    }

    const validJpg = new File([new Uint8Array(128)], "road.jpg", { type: "image/jpeg" });
    expect(() => validateRawImageSelection(validJpg)).not.toThrow();

    const hugeFile = {
      name: "huge.jpg",
      type: "image/jpeg",
      size: MAX_RAW_UPLOAD_SOURCE_BYTES + 1,
    } as File;
    try {
      validateRawImageSelection(hugeFile);
      throw new Error("Expected oversize rejection");
    } catch (err) {
      expect((err as ImageProcessingError).code).toBe("raw_too_large");
    }
  });

  it("enforces nationwide India MultiPolygon coverage (non-rectangle boundary across Indian states & islands)", () => {
    const indianCities: ReadonlyArray<[string, number, number]> = [
      ["Nellore", 79.9874, 14.4494],
      ["Chennai", 80.2707, 13.0827],
      ["Bengaluru", 77.5946, 12.9716],
      ["Mumbai", 72.8777, 19.076],
      ["New Delhi", 77.209, 28.6139],
      ["Guwahati", 91.7362, 26.1445],
      ["Srinagar", 74.7973, 34.0837],
      ["Rameswaram", 79.3129, 9.2876],
      ["Port Blair", 92.7265, 11.6234],
      ["Kavaratti", 72.6358, 10.5593],
    ];
    for (const [label, lng, lat] of indianCities) {
      expect(isPointWithinIndiaCoverage(lng, lat), `${label} should be inside India`).toBe(true);
    }

    // Foreign locations INSIDE the coarse India bounding rectangle must be rejected
    const foreignCitiesInBbox: ReadonlyArray<[string, number, number]> = [
      ["Lahore, Pakistan", 74.3587, 31.5204],
      ["Dhaka, Bangladesh", 90.4125, 23.8103],
      ["Kathmandu, Nepal", 85.324, 27.7172],
      ["Colombo, Sri Lanka", 79.8612, 6.9271],
      ["Thimphu, Bhutan", 89.639, 27.4728],
    ];
    for (const [label, lng, lat] of foreignCitiesInBbox) {
      expect(isPointWithinIndiaCoverage(lng, lat), `${label} must stay outside India`).toBe(false);
    }
  });

  it("shows pre-launch restriction banner and blocks submission when account is not allowlisted", async () => {
    mockFetchEligibility.mockResolvedValueOnce({
      ok: true,
      data: { ...ELIGIBLE_PILOT, isEligible: false, eligibilityReason: "pilot_restricted" },
      errorCode: null,
      errorMessage: null,
    });

    renderWithProviders("/report");

    expect(
      await screen.findByText("Pre-launch reporting access is currently limited"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit Hazard Report" })).toBeDisabled();
  });

  it("validates required evidence and displays suspected missing sign guidance cleanly", async () => {
    const user = userEvent.setup();
    renderWithProviders("/report");

    await screen.findByText(/Account active for pre-launch hazard submissions anywhere in India/i);
    expect(screen.queryByRole("button", { name: /Analyze photograph/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Optional Local AI Screening/i)).not.toBeInTheDocument();

    // Attempt submit before attaching photo -> displays honest inline validation error
    await user.click(screen.getByRole("button", { name: "Submit Hazard Report" }));
    expect(
      await screen.findByText(/Please capture or select a compressed road photograph/i),
    ).toBeInTheDocument();
    expect(mockSubmitWorkflow).not.toHaveBeenCalled();

    // Selecting suspected missing road sign surfaces explicit manual verification notice
    await user.selectOptions(
      screen.getByLabelText(/Hazard category/i),
      "fa4a0203-47fe-44ea-a300-d53866278c12",
    );
    expect(
      await screen.findByText(/Suspected missing road signs require baseline evidence/i),
    ).toBeInTheDocument();
  });

  it("renders My Reports list, lazy signed preview loading, and invalid report detail state", async () => {
    const user = userEvent.setup();
    mockFetchMyReports.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        totalCount: 1,
        reports: [
          {
            reportId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            categoryId: SAMPLE_CATEGORIES[0]!.id,
            categoryCode: "pothole",
            categoryTranslationKey: "hazards.categories.pothole",
            categoryNameEn: "Pothole",
            categoryNameTe: "రహదారి గుంత",
            pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
            pilotAreaCode: "nellore_ap_in",
            reportedLatitude: 14.44937,
            reportedLongitude: 79.98737,
            locationSource: "manual_pin",
            gpsAccuracyMeters: null,
            description: "Deep carriageway defect near intersection",
            landmarkNote: "Trunk Road North",
            submissionState: "submitted",
            moderationState: "pending_review",
            matchingStatus: "candidate_created",
            matchingEvaluatedAt: "2026-12-03T10:00:05Z",
            evidenceAssessmentStatus: "pending_processing",
            evidenceAssessmentReasons: ["fingerprint_pending", "manual_location_selection"],
            evidenceAssessedAt: "2026-12-03T10:00:05Z",
            evidenceProcessingStatus: "pending",
            hazardId: null,
            linkedPublicHazardId: null,
            submittedAt: "2026-12-03T10:00:00Z",
            createdAt: "2026-12-03T10:00:00Z",
            imageId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
            storageBucket: "private-evidence-originals",
            storageObjectPath: "user-1/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/test.webp",
            mimeType: "image/webp",
            fileSizeBytes: 142000,
            widthPx: 1280,
            heightPx: 960,
            privacyStatus: "unprocessed",
            validationStatus: "pending",
            exifStripped: false,
            captureSource: "gallery_file",
            totalCount: 1,
          },
        ],
      },
    });
    mockCreateSignedUrl.mockResolvedValueOnce("https://example.invalid/signed-preview.webp");

    const { unmount } = renderWithProviders("/my-reports");

    expect(await screen.findByText("Pothole")).toBeInTheDocument();
    expect(screen.getByText("Held Private")).toBeInTheDocument();
    expect(screen.getByText("Report received")).toBeInTheDocument();
    expect(screen.getByText(/Trunk Road North/)).toBeInTheDocument();

    // Preview image is NOT eagerly downloaded on list load
    expect(mockCreateSignedUrl).not.toHaveBeenCalled();

    // Clicking "Load photo preview" fetches signed URL lazily
    await user.click(screen.getByRole("button", { name: "Load photo preview" }));
    await waitFor(() => {
      expect(mockCreateSignedUrl).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByAltText("Submitted road hazard photograph preview")).toHaveAttribute(
      "src",
      "https://example.invalid/signed-preview.webp",
    );
    unmount();

    // Non-UUID report detail handles gracefully without RPC error
    renderWithProviders("/my-reports/not-a-valid-uuid");
    expect(await screen.findByText("Report not found or inaccessible")).toBeInTheDocument();
    expect(mockFetchMyReportDetail).not.toHaveBeenCalled();
  });

  it("computes deterministic 64-bit dhash_v1 fingerprints and Hamming distances", () => {
    const ascending = new Float64Array(72);
    const descending = new Float64Array(72);
    for (let row = 0; row < 8; row += 1) {
      for (let col = 0; col < 9; col += 1) {
        ascending[row * 9 + col] = col * 20;
        descending[row * 9 + col] = (8 - col) * 20;
      }
    }

    const hashAsc = computeDHash64FromLuminanceMatrix(ascending);
    const hashDesc = computeDHash64FromLuminanceMatrix(descending);
    expect(hashAsc).toBe("ffffffffffffffff");
    expect(hashDesc).toBe("0000000000000000");
    expect(hammingDistanceHex64(hashAsc, hashAsc)).toBe(0);
    expect(hammingDistanceHex64(hashAsc, hashDesc)).toBe(64);
    expect(hammingDistanceHex64("0123456789abcdef", "0123456789abcde3")).toBe(2);
    expect(hammingDistanceHex64("not-hex", hashAsc)).toBeNull();
  });

  it("supports retrying failed duplicate matching and only links public hazards when published", async () => {
    const user = userEvent.setup();
    const baseReport: MyHazardReportRecord = {
      reportId: "11111111-1111-4111-8111-111111111111",
      categoryId: SAMPLE_CATEGORIES[0]!.id,
      categoryCode: "pothole",
      categoryTranslationKey: "hazards.categories.pothole",
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
      pilotAreaCode: "nellore_ap_in",
      reportedLatitude: 14.44937,
      reportedLongitude: 79.98737,
      locationSource: "browser_gps",
      gpsAccuracyMeters: 9,
      description: "Roadway pothole near junction",
      landmarkNote: "Madras Bus Stand",
      submissionState: "submitted",
      moderationState: "pending_review",
      matchingStatus: "matching_failed",
      matchingEvaluatedAt: "2026-12-03T11:00:00Z",
      evidenceAssessmentStatus: "processing_failed",
      evidenceAssessmentReasons: ["fingerprint_pending"],
      evidenceAssessedAt: "2026-12-03T11:00:00Z",
      evidenceProcessingStatus: "pending",
      hazardId: null,
      linkedPublicHazardId: null,
      submittedAt: "2026-12-03T10:59:55Z",
      createdAt: "2026-12-03T10:59:50Z",
      imageId: "22222222-2222-4222-8222-222222222222",
      storageBucket: "private-evidence-originals",
      storageObjectPath: "user-1/11111111-1111-4111-8111-111111111111/test.webp",
      mimeType: "image/webp",
      fileSizeBytes: 12000,
      widthPx: 640,
      heightPx: 480,
      privacyStatus: "unprocessed",
      validationStatus: "pending",
      exifStripped: true,
      captureSource: "camera_capture",
      totalCount: 1,
    };

    mockCreateSignedUrl.mockResolvedValue("https://example.invalid/signed.webp");
    mockFetchMyReportDetail
      .mockResolvedValueOnce({ ok: true, errorCode: null, errorMessage: null, data: baseReport })
      .mockResolvedValueOnce({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          ...baseReport,
          matchingStatus: "pending_matching_review",
        },
      });
    mockRetryMatching
      .mockResolvedValueOnce({
        ok: false,
        errorCode: "network",
        errorMessage: "Temporary connection error",
        data: null,
      })
      .mockResolvedValueOnce({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          reportId: baseReport.reportId,
          matchingStatus: "pending_matching_review",
          matchingEvaluatedAt: "2026-12-03T11:05:00Z",
        },
      });

    renderWithProviders(`/my-reports/${baseReport.reportId}`);

    expect(await screen.findByText("Nearby check incomplete")).toBeInTheDocument();
    expect(screen.getByText("Private (checking or held)")).toBeInTheDocument();
    expect(screen.queryByText(baseReport.reportId)).not.toBeInTheDocument();

    const retryBtn = screen.getByRole("button", { name: "Retry matching check" });
    await user.click(retryBtn);
    expect(await screen.findByRole("alert")).toHaveTextContent("Temporary connection error");

    await user.click(retryBtn);
    await waitFor(() => {
      expect(mockRetryMatching).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("Checking nearby reports")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry matching check" })).not.toBeInTheDocument();
  });

  it("automatically polls pending report evidence and stops cleanly once processing completes or component unmounts", async () => {
    vi.useFakeTimers();
    try {
      const pendingReport: MyHazardReportRecord = {
        reportId: "33333333-3333-4333-8333-333333333333",
        categoryId: SAMPLE_CATEGORIES[0]!.id,
        categoryCode: "pothole",
        categoryTranslationKey: "hazards.categories.pothole",
        categoryNameEn: "Pothole",
        categoryNameTe: "రహదారి గుంత",
        pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
        pilotAreaCode: "india_in",
        reportedLatitude: 17.385,
        reportedLongitude: 78.4867,
        locationSource: "browser_gps",
        gpsAccuracyMeters: 12,
        description: "Test highway defect",
        landmarkNote: null,
        submissionState: "submitted",
        moderationState: "pending_review",
        matchingStatus: "candidate_created",
        matchingEvaluatedAt: "2026-12-06T08:00:00Z",
        evidenceAssessmentStatus: "pending_processing",
        evidenceAssessmentReasons: ["fingerprint_pending"],
        evidenceAssessedAt: null,
        evidenceProcessingStatus: "pending",
        hazardId: null,
        linkedPublicHazardId: null,
        submittedAt: "2026-12-06T08:00:00Z",
        createdAt: "2026-12-06T07:59:55Z",
        imageId: "44444444-4444-4444-8444-444444444444",
        storageBucket: "private-evidence-originals",
        storageObjectPath: "user-1/33333333-3333-4333-8333-333333333333/test.webp",
        mimeType: "image/webp",
        fileSizeBytes: 12000,
        widthPx: 640,
        heightPx: 480,
        privacyStatus: "unprocessed",
        validationStatus: "pending",
        exifStripped: true,
        captureSource: "camera_capture",
        totalCount: 1,
      };

      const completedReport: MyHazardReportRecord = {
        ...pendingReport,
        moderationState: "published",
        evidenceProcessingStatus: "processed",
        evidenceAssessmentStatus: "evidence_validated",
        evidenceAssessmentReasons: [],
        evidenceAssessedAt: "2026-12-06T08:00:04Z",
        linkedPublicHazardId: "55555555-5555-4555-8555-555555555555",
      };

      mockCreateSignedUrl.mockResolvedValue("https://example.invalid/signed.webp");
      mockFetchMyReportDetail
        .mockResolvedValueOnce({
          ok: true,
          errorCode: null,
          errorMessage: null,
          data: pendingReport,
        })
        .mockResolvedValueOnce({
          ok: true,
          errorCode: null,
          errorMessage: null,
          data: completedReport,
        });

      const view = renderWithProviders(`/my-reports/${pendingReport.reportId}`);
      await vi.waitFor(() => {
        expect(screen.getByText("Checking your report")).toBeInTheDocument();
      });
      expect(mockFetchMyReportDetail).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(3100);
      await vi.waitFor(() => {
        expect(screen.getByText("Evidence checked")).toBeInTheDocument();
      });
      expect(mockFetchMyReportDetail).toHaveBeenCalledTimes(2);

      // Polling must stop completely once processed (no further calls on timer advance)
      await vi.advanceTimersByTimeAsync(15000);
      expect(mockFetchMyReportDetail).toHaveBeenCalledTimes(2);

      // Verify clean unmount cancels any active pending timer
      mockFetchMyReportDetail.mockResolvedValue({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: pendingReport,
      });
      view.unmount();
      const view2 = renderWithProviders(`/my-reports/${pendingReport.reportId}`);
      await vi.waitFor(() => {
        expect(mockFetchMyReportDetail).toHaveBeenCalledTimes(3);
      });
      view2.unmount();
      await vi.advanceTimersByTimeAsync(10000);
      expect(mockFetchMyReportDetail).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});
