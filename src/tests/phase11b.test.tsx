import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import type { AuthContextValue } from "@/features/auth/context/authContextStore";
import { HazardStatusBadge } from "@/features/map/components/HazardStatusBadge";
import type * as mapService from "@/features/map/services/mapService";
import type { PublicHazardLifecycleStatus } from "@/features/map/types";
import type * as repairService from "@/features/repairs/services/repairService";
import type * as imageProcessor from "@/features/reporting/utils/imageProcessor";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

const HAZARD_ID = "11111111-1111-4111-8111-111111111111";
const CLAIM_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "33333333-3333-4333-8333-333333333333";

const mockAuthState: AuthContextValue = {
  status: "authenticated",
  session: { access_token: "test-token" } as AuthContextValue["session"],
  user: { id: USER_ID, email: "citizen@example.org" } as NonNullable<AuthContextValue["user"]>,
  profile: {
    id: USER_ID,
    displayName: "Citizen Contributor",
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

const mockFetchPublishedHazardDetail = vi.fn<typeof mapService.fetchPublishedHazardDetail>();
const mockFetchHazardVerificationSummary =
  vi.fn<typeof mapService.fetchHazardVerificationSummary>();
const mockSubmitHazardVerification = vi.fn<typeof mapService.submitHazardVerification>();

vi.mock("@/features/map/services/mapService", () => ({
  fetchHazardCategories: vi.fn(() => Promise.resolve({ ok: true, categories: [] })),
  fetchPilotCoverageMetadata: vi.fn(() => Promise.resolve(null)),
  fetchPublishedHazardsInBbox: vi.fn(() =>
    Promise.resolve({
      ok: true,
      errorType: null,
      data: { hazards: [], totalMatching: 0, isTruncated: false },
    }),
  ),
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
const mockSubmitHazardReopeningRequest = vi.fn<typeof repairService.submitHazardReopeningRequest>();

vi.mock("@/features/repairs/services/repairService", () => ({
  fetchHazardRepairStatus: (...args: Parameters<typeof repairService.fetchHazardRepairStatus>) =>
    mockFetchHazardRepairStatus(...args),
  fetchHazardLifecycleHistory: (
    ...args: Parameters<typeof repairService.fetchHazardLifecycleHistory>
  ) => mockFetchHazardLifecycleHistory(...args),
  submitRepairVerification: (...args: Parameters<typeof repairService.submitRepairVerification>) =>
    mockSubmitRepairVerification(...args),
  withdrawMyRepairClaim: vi.fn(),
  submitHazardReopeningRequest: (
    ...args: Parameters<typeof repairService.submitHazardReopeningRequest>
  ) => mockSubmitHazardReopeningRequest(...args),
  fetchMyRepairClaims: vi.fn(() =>
    Promise.resolve({
      ok: true,
      data: [],
      errorCode: null,
      errorMessage: null,
    }),
  ),
  fetchMyReopeningRequests: vi.fn(() =>
    Promise.resolve({
      ok: true,
      data: [],
      errorCode: null,
      errorMessage: null,
    }),
  ),
  submitRepairClaimWorkflow: vi.fn(),
  discardDraftRepairClaim: vi.fn(),
}));

vi.mock("@/features/reporting/services/reportingService", () => ({
  fetchMyReports: vi.fn(() =>
    Promise.resolve({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: { items: [], totalCount: 0, page: 1, pageSize: 10 },
    }),
  ),
  createPrivateReportImageSignedUrl: vi.fn(() => Promise.resolve(null)),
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
    prepareEvidenceImage: vi.fn((file: File) =>
      Promise.resolve({
        blob: new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }),
        fileName: file.name,
        mimeType: "image/png" as const,
        byteSize: 4,
        width: 800,
        height: 600,
        captureSource: "gallery_file" as const,
        sha256Hex: "b".repeat(64),
        dhashHex: "fedcba9876543210",
        exifStripped: true,
        previewUrl: "blob:mock-evidence-preview",
      }),
    ),
  };
});

function renderRoute(path: string) {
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

describe("Phase 11B Admin Removal & Community Consensus Workflows", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
    vi.clearAllMocks();
  });

  it("removes all /admin routes and exposes zero admin links in navigation or account pages", async () => {
    for (const adminPath of [
      "/admin",
      "/admin/reports",
      "/admin/evidence",
      "/admin/users",
      "/admin/audit",
    ]) {
      const rendered = renderRoute(adminPath);
      expect(
        await screen.findByRole("heading", { level: 1, name: "Page not found" }),
      ).toBeInTheDocument();
      expect(screen.queryByRole("link", { name: /Moderation|Admin/i })).not.toBeInTheDocument();
      rendered.unmount();
    }

    const accountRender = renderRoute("/account");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Account & Preferences" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Citizen contributor")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Moderation|Admin/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/Moderation Console/i)).not.toBeInTheDocument();
    accountRender.unmount();
  });

  it("renders all 7 Phase 11B hazard status labels accurately in English and Telugu", async () => {
    const statuses: PublicHazardLifecycleStatus[] = [
      "reported",
      "verified_active",
      "awaiting_verification",
      "repair_reported",
      "repair_verified",
      "reopened",
      "stale",
    ];

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <div>
          {statuses.map((s) => (
            <HazardStatusBadge key={s} status={s} />
          ))}
        </div>
      </I18nextProvider>,
    );

    expect(screen.getByText("Unconfirmed")).toBeInTheDocument();
    expect(screen.getByText("Community Confirmed")).toBeInTheDocument();
    expect(screen.getByText("Disputed")).toBeInTheDocument();
    expect(screen.getByText("Repair Reported")).toBeInTheDocument();
    expect(screen.getByText("Community Resolved")).toBeInTheDocument();
    expect(screen.getByText("Reopened")).toBeInTheDocument();
    expect(screen.getByText("Stale")).toBeInTheDocument();

    await i18n.changeLanguage("te");
    rerender(
      <I18nextProvider i18n={i18n}>
        <div>
          {statuses.map((s) => (
            <HazardStatusBadge key={s} status={s} />
          ))}
        </div>
      </I18nextProvider>,
    );

    expect(screen.getByText("నిర్ధారించబడనిది")).toBeInTheDocument();
    expect(screen.getByText("సముదాయం నిర్ధారించింది")).toBeInTheDocument();
    expect(screen.getByText("వివాదాస్పదం")).toBeInTheDocument();
    expect(screen.getByText("మరమ్మతు నివేదించబడింది")).toBeInTheDocument();
    expect(screen.getByText("సముదాయం పరిష్కరించింది")).toBeInTheDocument();
    expect(screen.getByText("తిరిగి తెరవబడింది")).toBeInTheDocument();
    expect(screen.getByText("పాతదిగా గుర్తించబడింది")).toBeInTheDocument();
  });

  it("enforces photo privacy, surfaces 48h eligibility hints, and attaches fresh supporting photos on confirmations", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardDetail.mockResolvedValue({
      ok: true,
      errorType: null,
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
        locationAccuracyMeters: 10,
        lifecycleStatus: "reported",
        estimatedSeverity: 3,
        severityUncertainty: "preliminary",
        evidenceConfidence: 0.72,
        confidenceStatus: "preliminary",
        independentConfirmationCount: 1,
        reportCount: 1,
        firstObservedAt: "2026-12-02T09:00:00Z",
        lastObservedAt: "2026-12-03T09:00:00Z",
        updatedAt: "2026-12-03T09:00:00Z",
      },
    });
    mockFetchHazardVerificationSummary.mockResolvedValue({
      ok: true,
      errorCode: null,
      summary: {
        hazardId: HAZARD_ID,
        stillExistsCount: 1,
        incorrectInfoCount: 0,
        independentConfirmationCount: 1,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: true,
        eligibilityReason: "eligible",
        hasOpenConflict: false,
        requiredConfirmations: 2,
        consequentialEligible: false,
        consequentialBlockReason: "account_too_new_48h",
        hasMySupportingPhoto: false,
      },
    });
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
        canSubmitRepairClaim: false,
        submitClaimBlockReason: "account_too_new_48h",
        canVerifyRepair: false,
        verifyBlockReason: "no_open_repair_claim",
        canRequestReopening: false,
        reopenBlockReason: "not_repair_verified",
        hasPendingReopeningRequest: false,
      },
    });
    mockFetchHazardLifecycleHistory.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: [],
    });
    mockSubmitHazardVerification.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      result: {
        hazardId: HAZARD_ID,
        myStance: "still_exists",
        myNote: "Fresh photo recorded",
        isCountedIndependent: false,
        stillExistsCount: 2,
        incorrectInfoCount: 0,
        independentConfirmationCount: 1,
        updatedAt: "2026-12-05T10:00:00Z",
      },
    });

    renderRoute(`/hazards/${HAZARD_ID}`);

    expect(
      await screen.findByText(
        /Submitted photographs stay strictly private and are never delivered publicly/i,
        {},
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(document.querySelectorAll("img").length).toBe(0);
    expect(
      await screen.findByText(
        /consequential consensus votes require an account age of at least 48 hours/i,
      ),
    ).toBeInTheDocument();

    const fileInput = screen.getByLabelText("Choose an existing JPEG, PNG, or WebP photograph");
    await user.upload(
      fileInput,
      new File([new Uint8Array([137, 80, 78, 71])], "confirm.png", { type: "image/png" }),
    );
    await user.type(screen.getByLabelText("Optional observation note"), "Fresh photo recorded");
    await user.click(screen.getByRole("button", { name: "Hazard still exists" }));

    await waitFor(() => {
      expect(mockSubmitHazardVerification).toHaveBeenCalledWith(
        HAZARD_ID,
        "still_exists",
        "Fresh photo recorded",
        expect.objectContaining({
          fileName: "confirm.png",
          sha256Hex: "b".repeat(64),
        }),
      );
    });
  });

  it("requires a fresh recurrence photo before reopening a Community Resolved hazard", async () => {
    const user = userEvent.setup();
    mockFetchPublishedHazardDetail.mockResolvedValue({
      ok: true,
      errorType: null,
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
        locationAccuracyMeters: 10,
        lifecycleStatus: "repair_verified",
        estimatedSeverity: 2,
        severityUncertainty: "preliminary",
        evidenceConfidence: 0.9,
        confidenceStatus: "preliminary",
        independentConfirmationCount: 2,
        reportCount: 2,
        firstObservedAt: "2026-12-01T09:00:00Z",
        lastObservedAt: "2026-12-03T09:00:00Z",
        updatedAt: "2026-12-04T09:00:00Z",
      },
    });
    mockFetchHazardVerificationSummary.mockResolvedValue({
      ok: true,
      errorCode: null,
      summary: {
        hazardId: HAZARD_ID,
        stillExistsCount: 2,
        incorrectInfoCount: 0,
        independentConfirmationCount: 2,
        myStance: null,
        myNote: null,
        myUpdatedAt: null,
        isOriginalReporter: false,
        canVerify: false,
        eligibilityReason: "hazard_closed",
        hasOpenConflict: false,
      },
    });
    mockFetchHazardRepairStatus.mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        hazardId: HAZARD_ID,
        hazardLifecycleStatus: "repair_verified",
        currentLifecycleEpisode: 1,
        resolvedAt: "2026-12-04T09:00:00Z",
        lastReopenedAt: null,
        reopenCount: 0,
        activeClaimId: CLAIM_ID,
        activeClaimReviewState: "verified",
        activeClaimEvidenceStatus: "evidence_validated",
        activeClaimSubmittedAt: "2026-12-03T12:00:00Z",
        activeClaimNotes: null,
        isMyActiveClaim: false,
        confirmedRepairedCount: 2,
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

    renderRoute(`/hazards/${HAZARD_ID}`);

    expect(
      await screen.findByText("Community Resolved", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
    const notesInput = await screen.findByLabelText("Observation details", {}, { timeout: 5000 });
    await user.type(notesInput, "Pothole reappeared next to the patch");
    await user.click(screen.getByRole("button", { name: "Submit reopening request" }));

    expect(
      await screen.findByText(
        /Please attach a fresh compressed photograph documenting the recurring damage/i,
      ),
    ).toBeInTheDocument();
    expect(mockSubmitHazardReopeningRequest).not.toHaveBeenCalled();
  });
});
