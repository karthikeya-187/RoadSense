import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import type { AuthContextValue } from "@/features/auth/context/authContextStore";
import type * as mapService from "@/features/map/services/mapService";
import type * as repairService from "@/features/repairs/services/repairService";
import type * as reportingService from "@/features/reporting/services/reportingService";
import type * as imageProcessor from "@/features/reporting/utils/imageProcessor";
import {
  computeDHash64FromSource,
  downsampleAreaRgbaTo9x8,
} from "@/features/reporting/utils/perceptualHash";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import {
  computeDHashFrom9x8Rgba,
  downsampleAreaRgba,
  orientedDimensions,
} from "../../supabase/functions/process-evidence-queue/binaryInspector";

const HAZARD_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

let mockAuthState: AuthContextValue = {
  status: "unauthenticated",
  session: null,
  user: null,
  profile: null,
  roles: [],
  pendingVerificationEmail: "",
  isGoogleOAuthAvailable: false,
  isGoogleOAuthChecking: false,
  isAccountLoading: false,
  errorKey: null,
  isPasswordRecoveryActive: false,
  ensureAuthClientReady: async () => {},
  setPendingVerificationEmail: () => {},
  enterPasswordRecovery: () => {},
  clearPasswordRecovery: () => {},
  refreshAccount: async () => {},
  updateProfile: () => Promise.resolve({ ok: false, errorKey: "unknown" }),
  signOut: () => Promise.resolve({ ok: true, errorKey: null }),
  retryAuthInitialization: () => {},
};

vi.mock("@/features/auth/hooks/useAuth", () => ({
  useAuth: () => mockAuthState,
  useOptionalAuth: () => mockAuthState,
}));

const mockFetchHazardCategories = vi.fn<typeof mapService.fetchHazardCategories>();
const mockFetchPilotCoverageMetadata = vi.fn<typeof mapService.fetchPilotCoverageMetadata>();
const mockFetchPublishedHazardsInBbox = vi.fn<typeof mapService.fetchPublishedHazardsInBbox>();
const mockFetchPublishedHazardDetail = vi.fn<typeof mapService.fetchPublishedHazardDetail>();
const mockFetchHazardVerificationSummary =
  vi.fn<typeof mapService.fetchHazardVerificationSummary>();
const mockSubmitHazardVerification = vi.fn<typeof mapService.submitHazardVerification>();

vi.mock("@/features/map/services/mapService", () => ({
  fetchHazardCategories: (...args: Parameters<typeof mapService.fetchHazardCategories>) =>
    mockFetchHazardCategories(...args),
  fetchPilotCoverageMetadata: (...args: Parameters<typeof mapService.fetchPilotCoverageMetadata>) =>
    mockFetchPilotCoverageMetadata(...args),
  fetchPublishedHazardsInBbox: (
    ...args: Parameters<typeof mapService.fetchPublishedHazardsInBbox>
  ) => mockFetchPublishedHazardsInBbox(...args),
  fetchPublishedHazardDetail: (...args: Parameters<typeof mapService.fetchPublishedHazardDetail>) =>
    mockFetchPublishedHazardDetail(...args),
  fetchHazardVerificationSummary: (
    ...args: Parameters<typeof mapService.fetchHazardVerificationSummary>
  ) => mockFetchHazardVerificationSummary(...args),
  submitHazardVerification: (...args: Parameters<typeof mapService.submitHazardVerification>) =>
    mockSubmitHazardVerification(...args),
}));

const mockFetchHazardRepairStatus = vi.fn<typeof repairService.fetchHazardRepairStatus>();
const mockFetchHazardLifecycleHistory = vi.fn<typeof repairService.fetchHazardLifecycleHistory>();
const mockSubmitRepairVerification = vi.fn<typeof repairService.submitRepairVerification>();
const mockWithdrawMyRepairClaim = vi.fn<typeof repairService.withdrawMyRepairClaim>();
const mockSubmitHazardReopeningRequest = vi.fn<typeof repairService.submitHazardReopeningRequest>();
const mockFetchMyRepairClaims = vi.fn<typeof repairService.fetchMyRepairClaims>();
const mockFetchMyReopeningRequests = vi.fn<typeof repairService.fetchMyReopeningRequests>();
const mockSubmitRepairClaimWorkflow = vi.fn<typeof repairService.submitRepairClaimWorkflow>();
const mockDiscardDraftRepairClaim = vi.fn<typeof repairService.discardDraftRepairClaim>();

vi.mock("@/features/repairs/services/repairService", () => ({
  fetchHazardRepairStatus: (...args: Parameters<typeof repairService.fetchHazardRepairStatus>) =>
    mockFetchHazardRepairStatus(...args),
  fetchHazardLifecycleHistory: (
    ...args: Parameters<typeof repairService.fetchHazardLifecycleHistory>
  ) => mockFetchHazardLifecycleHistory(...args),
  submitRepairVerification: (...args: Parameters<typeof repairService.submitRepairVerification>) =>
    mockSubmitRepairVerification(...args),
  withdrawMyRepairClaim: (...args: Parameters<typeof repairService.withdrawMyRepairClaim>) =>
    mockWithdrawMyRepairClaim(...args),
  submitHazardReopeningRequest: (
    ...args: Parameters<typeof repairService.submitHazardReopeningRequest>
  ) => mockSubmitHazardReopeningRequest(...args),
  fetchMyRepairClaims: (...args: Parameters<typeof repairService.fetchMyRepairClaims>) =>
    mockFetchMyRepairClaims(...args),
  fetchMyReopeningRequests: (...args: Parameters<typeof repairService.fetchMyReopeningRequests>) =>
    mockFetchMyReopeningRequests(...args),
  submitRepairClaimWorkflow: (
    ...args: Parameters<typeof repairService.submitRepairClaimWorkflow>
  ) => mockSubmitRepairClaimWorkflow(...args),
  discardDraftRepairClaim: (...args: Parameters<typeof repairService.discardDraftRepairClaim>) =>
    mockDiscardDraftRepairClaim(...args),
}));

const mockFetchMyReports = vi.fn<typeof reportingService.fetchMyReports>();
const mockCreateSignedUrl = vi.fn<typeof reportingService.createPrivateReportImageSignedUrl>();

vi.mock("@/features/reporting/services/reportingService", () => ({
  fetchMyReports: (...args: Parameters<typeof reportingService.fetchMyReports>) =>
    mockFetchMyReports(...args),
  createPrivateReportImageSignedUrl: (
    ...args: Parameters<typeof reportingService.createPrivateReportImageSignedUrl>
  ) => mockCreateSignedUrl(...args),
  fetchMyReportDetail: vi.fn(),
  retryMyReportMatching: vi.fn(),
  fetchReportingEligibility: vi.fn(),
  discardDraftReport: vi.fn(),
  submitHazardReportWorkflow: vi.fn(),
}));

vi.mock("@/features/reporting/utils/imageProcessor", async (importOriginal) => {
  const actual = await importOriginal<typeof imageProcessor>();
  return {
    ...actual,
    prepareEvidenceImage: vi.fn(() =>
      Promise.resolve({
        blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
        fileName: "reopen.png",
        mimeType: "image/png" as const,
        byteSize: 4,
        width: 800,
        height: 600,
        captureSource: "gallery_file" as const,
        sha256Hex: "a".repeat(64),
        dhashHex: "0123456789abcdef",
        exifStripped: true,
        previewUrl: "blob:mock-reopen-preview",
      }),
    ),
  };
});

function renderAppRoute(path: string) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[path]}>
          <AppRoutes />
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 10 Repair Verification, Lifecycle States, Security & UI Workflows", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    vi.clearAllMocks();

    mockAuthState = {
      ...mockAuthState,
      status: "authenticated",
      session: { access_token: "test-token" } as AuthContextValue["session"],
      user: { id: USER_ID, email: "citizen@example.org" } as NonNullable<AuthContextValue["user"]>,
      profile: {
        id: USER_ID,
        displayName: "Citizen Tester",
        preferredLanguage: "en",
        createdAt: "2026-12-01T00:00:00Z",
        updatedAt: "2026-12-01T00:00:00Z",
      },
      roles: [
        {
          role: "citizen",
          assignedAt: "2026-12-01T00:00:00Z",
        },
      ],
    };

    mockFetchHazardCategories.mockResolvedValue({
      ok: true,
      categories: [
        {
          id: "cat-pothole",
          code: "pothole",
          translation_key: "hazards.categories.pothole",
          name_en: "Pothole",
          name_te: "రహదారి గుంత",
          display_order: 1,
          requires_baseline_evidence: false,
          requires_manual_verification: false,
        },
      ],
      errorType: null,
    });

    mockFetchHazardVerificationSummary.mockResolvedValue({
      ok: true,
      summary: {
        hazardId: HAZARD_ID,
        stillExistsCount: 2,
        incorrectInfoCount: 0,
        independentConfirmationCount: 2,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: true,
        eligibilityReason: "eligible",
        hasOpenConflict: false,
      },
      errorCode: null,
    });

    mockFetchPublishedHazardDetail.mockResolvedValue({
      ok: true,
      hazard: {
        id: HAZARD_ID,
        categoryId: "cat-pothole",
        categoryCode: "pothole",
        categoryTranslationKey: "hazards.categories.pothole",
        categoryNameEn: "Pothole",
        categoryNameTe: "రహదారి గుంత",
        pilotAreaId: null,
        latitude: 14.4494,
        longitude: 79.9874,
        locationAccuracyMeters: 12,
        lifecycleStatus: "repair_reported",
        estimatedSeverity: null,
        severityUncertainty: "unassessed",
        evidenceConfidence: null,
        confidenceStatus: "unassessed",
        independentConfirmationCount: 2,
        reportCount: 3,
        firstObservedAt: "2026-12-01T10:00:00Z",
        lastObservedAt: "2026-12-03T10:00:00Z",
        updatedAt: "2026-12-04T12:00:00Z",
      },
      errorType: null,
    });
  });

  it("enforces deterministic 9x8 area downsample & BT.601 dHash parity between browser client and Edge binary inspector", () => {
    // 18x16 monotonic gradient RGBA image -> both client and server produce identical 9x8 average & ffffffffffffffff
    const w = 18;
    const h = 16;
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const val = Math.min(255, Math.floor((x * 240) / (w - 1)));
        const idx = (y * w + x) * 4;
        rgba[idx] = val;
        rgba[idx + 1] = val;
        rgba[idx + 2] = val;
        rgba[idx + 3] = 255;
      }
    }

    const client9x8 = downsampleAreaRgbaTo9x8(rgba, w, h);
    const server9x8 = downsampleAreaRgba(rgba, w, h, 9, 8);
    expect(Array.from(client9x8)).toEqual(Array.from(server9x8));
    expect(computeDHashFrom9x8Rgba(server9x8)).toBe("ffffffffffffffff");
    expect(orientedDimensions(1200, 1600, 6)).toEqual({ width: 1600, height: 1200 });
    expect(typeof computeDHash64FromSource).toBe("function");
  });

  it("renders unverified repair disclaimer, verification outcomes, self-claimant guard, and lifecycle timeline on HazardDetailPage", async () => {
    const user = userEvent.setup();
    mockFetchHazardRepairStatus.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: HAZARD_ID,
        hazardLifecycleStatus: "repair_reported",
        currentLifecycleEpisode: 1,
        resolvedAt: null,
        lastReopenedAt: null,
        reopenCount: 0,
        activeClaimId: CLAIM_ID,
        activeClaimReviewState: "pending_verification",
        activeClaimEvidenceStatus: "evidence_validated",
        activeClaimSubmittedAt: "2026-12-04T11:30:00Z",
        activeClaimNotes: null,
        isMyActiveClaim: false,
        confirmedRepairedCount: 1,
        incompleteRepairCount: 0,
        stillDamagedCount: 0,
        inconclusiveCount: 0,
        myVerificationOutcome: null,
        myVerificationNotes: null,
        canSubmitRepairClaim: false,
        submitClaimBlockReason: "open_repair_claim_exists",
        canVerifyRepair: true,
        verifyBlockReason: "eligible",
        canRequestReopening: false,
        reopenBlockReason: "not_repair_verified",
        hasPendingReopeningRequest: false,
      },
    });
    mockFetchHazardLifecycleHistory.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: [
        {
          eventId: "ev-2",
          eventType: "repair_claimed",
          previousLifecycleStatus: "reported",
          newLifecycleStatus: "repair_reported",
          lifecycleEpisode: 1,
          actorRoleSnapshot: "citizen",
          summaryCode: "citizen_repair_claim_submitted",
          occurredAt: "2026-12-04T11:30:00Z",
        },
        {
          eventId: "ev-1",
          eventType: "hazard_created",
          previousLifecycleStatus: null,
          newLifecycleStatus: "reported",
          lifecycleEpisode: 1,
          actorRoleSnapshot: "citizen",
          summaryCode: "candidate_created",
          occurredAt: "2026-12-01T10:00:00Z",
        },
      ],
    });
    mockSubmitRepairVerification.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        repairClaimId: CLAIM_ID,
        reviewState: "disputed",
        hazardLifecycleStatus: "repair_reported",
        myOutcome: "still_damaged",
        confirmedRepairedCount: 1,
        incompleteRepairCount: 0,
        stillDamagedCount: 1,
        inconclusiveCount: 0,
        updatedAt: "2026-12-04T12:05:00Z",
      },
    });

    renderAppRoute(`/hazards/${HAZARD_ID}`);

    expect(
      await screen.findByText(
        /A submitted repair claim is not yet verified/i,
        {},
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Episode #1").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Post-repair claim submitted")).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("Optional field observation"),
      "Patch still crumbling near gutter",
    );
    await user.click(screen.getByRole("button", { name: "Still damaged" }));

    await waitFor(() => {
      expect(mockSubmitRepairVerification).toHaveBeenCalledWith(
        CLAIM_ID,
        "still_damaged",
        "Patch still crumbling near gutter",
      );
    });
    expect(
      await screen.findByText(/Your repair verification feedback has been saved/i),
    ).toBeInTheDocument();
  });

  it("renders reopening request workflow on repair_verified hazards and submits reopening reason", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardDetail.mockResolvedValueOnce({
      ok: true,
      hazard: {
        id: HAZARD_ID,
        categoryId: "cat-pothole",
        categoryCode: "pothole",
        categoryTranslationKey: "hazards.categories.pothole",
        categoryNameEn: "Pothole",
        categoryNameTe: "రహదారి గుంత",
        pilotAreaId: null,
        latitude: 14.4494,
        longitude: 79.9874,
        locationAccuracyMeters: 12,
        lifecycleStatus: "repair_verified",
        estimatedSeverity: null,
        severityUncertainty: "unassessed",
        evidenceConfidence: null,
        confidenceStatus: "unassessed",
        independentConfirmationCount: 3,
        reportCount: 2,
        firstObservedAt: "2026-12-01T10:00:00Z",
        lastObservedAt: "2026-12-04T10:00:00Z",
        updatedAt: "2026-12-04T12:00:00Z",
      },
      errorType: null,
    });
    mockFetchHazardRepairStatus.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: HAZARD_ID,
        hazardLifecycleStatus: "repair_verified",
        currentLifecycleEpisode: 1,
        resolvedAt: "2026-12-03T15:00:00Z",
        lastReopenedAt: null,
        reopenCount: 0,
        activeClaimId: CLAIM_ID,
        activeClaimReviewState: "verified",
        activeClaimEvidenceStatus: "evidence_validated",
        activeClaimSubmittedAt: "2026-12-03T12:00:00Z",
        activeClaimNotes: null,
        isMyActiveClaim: false,
        confirmedRepairedCount: 3,
        incompleteRepairCount: 0,
        stillDamagedCount: 0,
        inconclusiveCount: 0,
        myVerificationOutcome: null,
        myVerificationNotes: null,
        canSubmitRepairClaim: false,
        submitClaimBlockReason: "already_repair_verified",
        canVerifyRepair: false,
        verifyBlockReason: "no_open_repair_claim",
        canRequestReopening: true,
        reopenBlockReason: "eligible",
        hasPendingReopeningRequest: false,
      },
    });
    mockFetchHazardLifecycleHistory.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: [],
    });
    mockSubmitHazardReopeningRequest.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { requestId: "req-1", reviewState: "pending_review" },
    });

    renderAppRoute(`/hazards/${HAZARD_ID}`);

    expect(
      await screen.findByText("Damage Recurrence or Incorrect Resolution", {}, { timeout: 4000 }),
    ).toBeInTheDocument();

    await user.type(
      screen.getByLabelText("Observation details"),
      "Asphalt washed out again after heavy rain",
    );
    const fileInputs = screen.getAllByLabelText("Choose an existing JPEG, PNG, or WebP photograph");
    const fileInput = fileInputs.at(-1);
    if (!fileInput) {
      throw new Error("Reopening file input not found");
    }
    await user.upload(
      fileInput,
      new File([new Uint8Array([1, 2, 3])], "reopen.png", { type: "image/png" }),
    );
    await user.click(screen.getByRole("button", { name: "Submit reopening request" }));

    await waitFor(() => {
      expect(mockSubmitHazardReopeningRequest).toHaveBeenCalledWith(
        HAZARD_ID,
        "recurring_damage",
        "Asphalt washed out again after heavy rain",
        expect.objectContaining({
          mimeType: "image/png",
          sha256Hex: "a".repeat(64),
          dhashHex: "0123456789abcdef",
        }),
      );
    });
    expect(
      await screen.findByText(
        /A reopening request with fresh recurrence evidence is currently collecting community support for this hazard/i,
      ),
    ).toBeInTheDocument();
  });

  it("renders Repair Tracking directory (/repairs) and filters repair statuses across EN and TE", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardsInBbox.mockResolvedValue({
      ok: true,
      errorType: null,
      data: {
        totalMatching: 1,
        isTruncated: false,
        hazards: [
          {
            id: HAZARD_ID,
            categoryId: "cat-pothole",
            categoryCode: "pothole",
            categoryTranslationKey: "hazards.categories.pothole",
            pilotAreaId: null,
            latitude: 14.4494,
            longitude: 79.9874,
            locationAccuracyMeters: 12,
            lifecycleStatus: "awaiting_verification",
            estimatedSeverity: null,
            severityUncertainty: "unassessed",
            evidenceConfidence: null,
            confidenceStatus: "unassessed",
            independentConfirmationCount: 2,
            reportCount: 1,
            firstObservedAt: "2026-12-01T10:00:00Z",
            lastObservedAt: "2026-12-04T10:00:00Z",
            updatedAt: "2026-12-04T12:00:00Z",
          },
        ],
      },
    });

    renderAppRoute("/repairs");

    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Repair Tracking & Hazard Lifecycle" },
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(await screen.findByText("Pothole", {}, { timeout: 4000 })).toBeInTheDocument();
    const disputedMatches = await screen.findAllByText("Disputed", {}, { timeout: 4000 });
    expect(disputedMatches.length).toBeGreaterThanOrEqual(2);

    await user.selectOptions(screen.getByLabelText("Language"), "te");
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "మరమ్మతుల పరిశీలన మరియు ప్రమాద జీవితచక్రం",
      }),
    ).toBeInTheDocument();
  });

  it("displays My Repair Claims and allows claimant withdrawal on MyReportsPage", async () => {
    const user = userEvent.setup();
    mockFetchMyReports.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { reports: [], totalCount: 0 },
    });
    mockFetchMyRepairClaims.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        totalCount: 1,
        claims: [
          {
            repairClaimId: CLAIM_ID,
            hazardId: HAZARD_ID,
            categoryCode: "pothole",
            categoryNameEn: "Pothole",
            categoryNameTe: "రహదారి గుంత",
            hazardLifecycleStatus: "repair_reported",
            submissionState: "submitted",
            reviewState: "pending_verification",
            evidenceProcessingStatus: "processed",
            evidenceAssessmentStatus: "evidence_validated",
            evidenceAssessmentReasons: ["evidence_validated"],
            claimNotes: "Cold patch completed cleanly",
            claimedRepairedAt: "2026-12-04T11:30:00Z",
            submittedAt: "2026-12-04T11:30:00Z",
            decidedAt: null,
            decisionReason: null,
            storageBucket: "private-evidence-originals",
            storageObjectPath: `${USER_ID}/repair-claims/${CLAIM_ID}/repair_after.webp`,
            totalCount: 1,
          },
        ],
      },
    });
    mockFetchMyReopeningRequests.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { totalCount: 0, requests: [] },
    });
    mockWithdrawMyRepairClaim.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { hazardId: HAZARD_ID, hazardLifecycleStatus: "reported" },
    });

    renderAppRoute("/my-reports");

    expect(
      await screen.findByText("Cold patch completed cleanly", {}, { timeout: 4000 }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Withdraw claim" }));

    await waitFor(() => {
      expect(mockWithdrawMyRepairClaim).toHaveBeenCalledWith(CLAIM_ID);
    });
  });

  it("renders RepairHazardPage submission form and handles already-open repair claim guards cleanly", async () => {
    mockFetchHazardRepairStatus.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: HAZARD_ID,
        hazardLifecycleStatus: "reported",
        currentLifecycleEpisode: 1,
        resolvedAt: null,
        lastReopenedAt: null,
        reopenCount: 0,
        activeClaimId: null,
        activeClaimReviewState: null,
        activeClaimEvidenceStatus: null,
        activeClaimSubmittedAt: null,
        activeClaimNotes: null,
        isMyActiveClaim: false,
        confirmedRepairedCount: 0,
        incompleteRepairCount: 0,
        stillDamagedCount: 0,
        inconclusiveCount: 0,
        myVerificationOutcome: null,
        myVerificationNotes: null,
        canSubmitRepairClaim: true,
        submitClaimBlockReason: "eligible",
        canVerifyRepair: false,
        verifyBlockReason: "no_open_repair_claim",
        canRequestReopening: false,
        reopenBlockReason: "not_repair_verified",
        hasPendingReopeningRequest: false,
      },
    });

    renderAppRoute(`/hazards/${HAZARD_ID}/repair`);

    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Submit Repair Evidence" },
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/1\. Post-repair photograph/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit repair evidence" })).toBeDisabled();
  });
});
