import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import type {
  fetchHazardVerificationSummary,
  fetchPublishedHazardDetail,
  submitHazardVerification,
} from "@/features/map/services/mapService";
import type {
  createPrivateReportImageSignedUrl,
  fetchMyReportDetail,
  retryMyReportMatching,
} from "@/features/reporting/services/reportingService";
import type { MyHazardReportRecord } from "@/features/reporting/types";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import { HazardDetailPage } from "@/pages/HazardDetailPage";
import { MyReportDetailPage } from "@/pages/MyReportDetailPage";
import {
  computeDHashFrom9x8Rgba,
  EvidenceBinaryValidationError,
  MAX_EVIDENCE_BYTES,
  orientedDimensions,
  timingSafeEqual,
  validateEvidenceImageHeaders,
} from "../../supabase/functions/process-evidence-queue/binaryInspector.ts";

const mockFetchPublishedHazardDetail = vi.fn<typeof fetchPublishedHazardDetail>();
const mockFetchHazardVerificationSummary = vi.fn<typeof fetchHazardVerificationSummary>();
const mockSubmitHazardVerification = vi.fn<typeof submitHazardVerification>();
const mockFetchMyReportDetail = vi.fn<typeof fetchMyReportDetail>();
const mockCreateSignedUrl = vi.fn<typeof createPrivateReportImageSignedUrl>();
const mockRetryMatching = vi.fn<typeof retryMyReportMatching>();

vi.mock("@/features/map/services/mapService", () => ({
  fetchPublishedHazardDetail: (...args: Parameters<typeof fetchPublishedHazardDetail>) =>
    mockFetchPublishedHazardDetail(...args),
  fetchHazardVerificationSummary: (...args: Parameters<typeof fetchHazardVerificationSummary>) =>
    mockFetchHazardVerificationSummary(...args),
  submitHazardVerification: (...args: Parameters<typeof submitHazardVerification>) =>
    mockSubmitHazardVerification(...args),
}));

vi.mock("@/features/reporting/services/reportingService", () => ({
  fetchMyReportDetail: (...args: Parameters<typeof fetchMyReportDetail>) =>
    mockFetchMyReportDetail(...args),
  createPrivateReportImageSignedUrl: (
    ...args: Parameters<typeof createPrivateReportImageSignedUrl>
  ) => mockCreateSignedUrl(...args),
  retryMyReportMatching: (...args: Parameters<typeof retryMyReportMatching>) =>
    mockRetryMatching(...args),
}));

function buildMockAuthValue(authenticated: boolean, userId = "user-verifier-1"): AuthContextValue {
  return {
    status: authenticated ? "authenticated" : "unauthenticated",
    session: null,
    user: authenticated
      ? {
          id: userId,
          app_metadata: {},
          user_metadata: {},
          aud: "authenticated",
          created_at: "2026-12-01T00:00:00Z",
        }
      : null,
    profile: null,
    roles: [],
    pendingVerificationEmail: "",
    isGoogleOAuthAvailable: false,
    isGoogleOAuthChecking: false,
    isAccountLoading: false,
    errorKey: null,
    isPasswordRecoveryActive: false,
    ensureAuthClientReady: () => Promise.resolve(),
    setPendingVerificationEmail: () => {},
    enterPasswordRecovery: () => {},
    clearPasswordRecovery: () => {},
    refreshAccount: () => Promise.resolve(),
    updateProfile: () => Promise.resolve({ ok: true, errorKey: null }),
    signOut: () => Promise.resolve({ ok: true, errorKey: null }),
    retryAuthInitialization: () => {},
  };
}

function renderPhase9Route(initialPath: string, authenticated: boolean, userId?: string) {
  const authValue = buildMockAuthValue(authenticated, userId);
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={[initialPath]}>
            <Routes>
              <Route path="/hazards/:hazardId" element={<HazardDetailPage />} />
              <Route path="/my-reports/:reportId" element={<MyReportDetailPage />} />
            </Routes>
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 9 Evidence Binary Inspector, Assessment Display & Community Verification", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  it("validates image magic signatures, decompression bomb headers, EXIF detection, and dHash determinism", async () => {
    await expect(validateEvidenceImageHeaders(new Uint8Array(0), "image/webp")).rejects.toThrow(
      EvidenceBinaryValidationError,
    );

    const oversized = new Uint8Array(MAX_EVIDENCE_BYTES + 1);
    oversized.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    await expect(validateEvidenceImageHeaders(oversized, "image/png")).rejects.toMatchObject({
      code: "evidence_exceeds_byte_limit",
    });

    const disguisedSvg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    await expect(validateEvidenceImageHeaders(disguisedSvg, "image/jpeg")).rejects.toMatchObject({
      code: "unsupported_image_signature",
    });

    // Decompression bomb PNG header (5000 x 5000 IHDR, tiny payload)
    const bombPng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x00, 0x00, 0x13, 0x88, 0x00, 0x00, 0x13, 0x88, 0x08, 0x02, 0x00, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00,
    ]);
    await expect(validateEvidenceImageHeaders(bombPng, "image/png")).rejects.toMatchObject({
      code: "decompression_bomb_or_oversized_dimensions",
    });

    // Valid tiny 2x2 PNG bytes but declared as JPEG -> rejects mime mismatch
    const valid2x2Png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x02, 0x08, 0x02, 0x00, 0x00, 0x00, 0xfd,
      0xd4, 0x9a, 0x73, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    await expect(validateEvidenceImageHeaders(valid2x2Png, "image/jpeg")).rejects.toMatchObject({
      code: "mime_signature_mismatch",
    });

    const pngMeta = await validateEvidenceImageHeaders(valid2x2Png, "image/png");
    expect(pngMeta.headerWidth).toBe(2);
    expect(pngMeta.headerHeight).toBe(2);
    expect(pngMeta.exifPresent).toBe(false);
    expect(pngMeta.sha256Hex).toMatch(/^[0-9a-f]{64}$/);

    // JPEG with APP1 Exif + TIFF LE Orientation=6 and GPS IFD pointer 0x8825 + SOF0 320x240
    const exifJpeg = new Uint8Array([
      0xff,
      0xd8,
      0xff,
      0xe1,
      0x00,
      0x2a,
      0x45,
      0x78,
      0x69,
      0x66,
      0x00,
      0x00, // Exif\0\0
      0x49,
      0x49,
      0x2a,
      0x00,
      0x08,
      0x00,
      0x00,
      0x00, // TIFF II 42 @ 8
      0x02,
      0x00, // 2 tags
      0x12,
      0x01,
      0x03,
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
      0x06,
      0x00,
      0x00,
      0x00, // Orientation = 6
      0x25,
      0x88,
      0x04,
      0x00,
      0x01,
      0x00,
      0x00,
      0x00,
      0x22,
      0x00,
      0x00,
      0x00, // GPS IFD tag
      0xff,
      0xc0,
      0x00,
      0x0b,
      0x08,
      0x00,
      0xf0,
      0x01,
      0x40,
      0x03,
      0x01,
      0x11,
      0x00, // SOF0 240h x 320w
      0xff,
      0xd9,
    ]);
    const exifMeta = await validateEvidenceImageHeaders(exifJpeg, "image/jpeg");
    expect(exifMeta.exifPresent).toBe(true);
    expect(exifMeta.exifGpsPresent).toBe(true);
    expect(exifMeta.exifOrientation).toBe(6);
    expect(
      orientedDimensions(exifMeta.headerWidth, exifMeta.headerHeight, exifMeta.exifOrientation),
    ).toEqual({
      width: 240,
      height: 320,
    });

    // Deterministic dHash gradient check & constant-time compare
    const rgba9x8 = new Uint8Array(9 * 8 * 4);
    for (let row = 0; row < 8; row++) {
      for (let col = 0; col < 9; col++) {
        const i = (row * 9 + col) * 4;
        const val = col * 25;
        rgba9x8[i] = val;
        rgba9x8[i + 1] = val;
        rgba9x8[i + 2] = val;
        rgba9x8[i + 3] = 255;
      }
    }
    expect(computeDHashFrom9x8Rgba(rgba9x8)).toBe("ffffffffffffffff");
    expect(timingSafeEqual("worker-secret-xyz", "worker-secret-xyz")).toBe(true);
    expect(timingSafeEqual("worker-secret-xyz", "worker-secret-abc")).toBe(false);
    expect(timingSafeEqual("short", "longer-secret")).toBe(false);
  });

  it("renders Phase 9 evidence assessment state, explainable reasons, and public hazard link on MyReportDetailPage", async () => {
    const reportId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const hazardId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const record: MyHazardReportRecord = {
      reportId,
      categoryId: "dcd582c9-81a9-473f-b93a-e7a1e4f32869",
      categoryCode: "pothole",
      categoryTranslationKey: "hazards.categories.pothole",
      categoryNameEn: "Pothole",
      categoryNameTe: "రహదారి గుంత",
      pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
      pilotAreaCode: "india_in",
      reportedLatitude: 14.44937,
      reportedLongitude: 79.98737,
      locationSource: "manual_pin",
      gpsAccuracyMeters: null,
      description: "Large damaged patch on trunk road",
      landmarkNote: "Near Gandhi Statue",
      submissionState: "submitted",
      moderationState: "published",
      evidenceProcessingStatus: "processed",
      hazardId,
      submittedAt: "2026-12-04T09:00:00Z",
      createdAt: "2026-12-04T08:59:50Z",
      imageId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      storageBucket: "private-evidence-originals",
      storageObjectPath: `${reportId}/photo.webp`,
      mimeType: "image/webp",
      fileSizeBytes: 24500,
      widthPx: 1200,
      heightPx: 900,
      privacyStatus: "unprocessed",
      validationStatus: "validated",
      exifStripped: true,
      captureSource: "gallery_file",
      matchingStatus: "candidate_created",
      matchingEvaluatedAt: "2026-12-04T09:01:00Z",
      evidenceAssessmentStatus: "review_required",
      evidenceAssessmentReasons: ["exif_metadata_present", "manual_location_selection"],
      evidenceAssessedAt: "2026-12-04T09:01:10Z",
      linkedPublicHazardId: hazardId,
      totalCount: 1,
    };

    mockFetchMyReportDetail.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: record,
    });
    mockCreateSignedUrl.mockResolvedValueOnce("https://example.invalid/signed-photo.webp");

    renderPhase9Route(`/my-reports/${reportId}`, true);

    expect(await screen.findByText("Kept private for review")).toBeInTheDocument();
    expect(
      screen.getByText(/Hidden camera metadata could not be removed from this image/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Location was selected manually on the map without device GPS verification/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/never certify photograph authenticity/i)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Linked to public hazard record" })).toHaveAttribute(
      "href",
      `/hazards/${hazardId}`,
    );
  });

  it("supports public hazard detail page and full community verification lifecycle including anti-abuse error states", async () => {
    const user = userEvent.setup();
    const hazardId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

    mockFetchPublishedHazardDetail.mockResolvedValue({
      ok: true,
      errorType: null,
      hazard: {
        id: hazardId,
        categoryId: "dcd582c9-81a9-473f-b93a-e7a1e4f32869",
        categoryCode: "pothole",
        categoryTranslationKey: "hazards.categories.pothole",
        categoryNameEn: "Pothole",
        categoryNameTe: "రహదారి గుంత",
        pilotAreaId: "4e807895-748d-474a-8c3a-e54e692dab58",
        latitude: 14.4494,
        longitude: 79.9874,
        locationAccuracyMeters: 12,
        lifecycleStatus: "verified_active",
        estimatedSeverity: 4,
        severityUncertainty: "preliminary",
        evidenceConfidence: 0.75,
        confidenceStatus: "preliminary",
        independentConfirmationCount: 1,
        reportCount: 2,
        firstObservedAt: "2026-12-03T07:00:00Z",
        lastObservedAt: "2026-12-04T07:00:00Z",
        updatedAt: "2026-12-04T07:00:00Z",
      },
    });

    // 1. Eligible independent user submits "Still exists" (unweighted neutral account note) and later receives cooldown on rapid re-edit
    mockFetchHazardVerificationSummary.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      summary: {
        hazardId,
        stillExistsCount: 1,
        incorrectInfoCount: 1,
        independentConfirmationCount: 1,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: true,
        eligibilityReason: "eligible",
        hasOpenConflict: true,
      },
    });
    mockSubmitHazardVerification
      .mockResolvedValueOnce({
        ok: true,
        errorCode: null,
        errorMessage: null,
        result: {
          hazardId,
          myStance: "still_exists",
          myNote: "Water pooling in the crater",
          isCountedIndependent: false,
          stillExistsCount: 2,
          incorrectInfoCount: 1,
          independentConfirmationCount: 1,
          updatedAt: "2026-12-04T10:00:00Z",
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        result: null,
        errorCode: "cooldown",
        errorMessage: "Please wait before updating verification",
      });

    const firstRender = renderPhase9Route(`/hazards/${hazardId}`, true);

    expect(
      await screen.findByText(/Conflicting community observations were recorded/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Community consensus thresholds enforce conservative deterministic checks/i),
    ).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("Optional observation note"),
      "Water pooling in the crater",
    );
    await user.click(screen.getByRole("button", { name: "Hazard still exists" }));

    expect(
      await screen.findByText(
        /Feedback saved\. Your vote counts toward confirmation once your account is 48\+ hours old, has 1 prior valid contribution, and includes a fresh photo\./i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/Your recorded stance: Confirmed still present/i)).toBeInTheDocument();

    // Rapid second toggle hits cooldown feedback cleanly
    await user.click(screen.getByRole("button", { name: "Report incorrect information" }));
    expect(
      await screen.findByText(/Wait at least 30 seconds before updating this hazard again/i),
    ).toBeInTheDocument();
    firstRender.unmount();

    // 2. Original reporter sees disabled confirmation actions alongside clear self-confirmation explanation
    mockFetchHazardVerificationSummary.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      summary: {
        hazardId,
        stillExistsCount: 2,
        incorrectInfoCount: 1,
        independentConfirmationCount: 1,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: true,
        canVerify: false,
        eligibilityReason: "self_reporter",
        hasOpenConflict: true,
      },
    });

    const selfRender = renderPhase9Route(`/hazards/${hazardId}`, true);
    expect(
      await screen.findByText(
        /You cannot verify a hazard associated with your own report submission/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hazard still exists" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Report incorrect information" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Report a Repair" })).toBeInTheDocument();
    selfRender.unmount();

    // 3. Unauthenticated visitor sees sign-in prompt and switches cleanly to Telugu
    mockFetchHazardVerificationSummary.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      summary: {
        hazardId,
        stillExistsCount: 2,
        incorrectInfoCount: 1,
        independentConfirmationCount: 1,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: false,
        eligibilityReason: "sign_in_required",
        hasOpenConflict: true,
      },
    });
    await i18n.changeLanguage("te");
    renderPhase9Route(`/hazards/${hazardId}`, false);

    await waitFor(() => {
      expect(screen.getByText("సమాజ ధృవీకరణ")).toBeInTheDocument();
    });
    expect(
      screen.getByText(/ఈ ప్రమాదం ఇంకా ఉందో లేదో లేదా సమీక్ష అవసరమో తెలియజేయడానికి లాగిన్ చేయండి/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "లాగిన్" })).toHaveAttribute("href", "/login");
  });
});
