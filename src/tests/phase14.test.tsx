import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getConfiguredPrivacyContactEmail, LEGAL_TERMS_VERSION } from "@/config/privacy";
import { ProtectedRoute } from "@/features/auth/components/ProtectedRoute";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import * as mapService from "@/features/map/services/mapService";
import {
  ConnectivityContext,
  type ConnectivityContextValue,
} from "@/features/offline/context/connectivityContextStore";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";
import * as privacyService from "@/features/privacy/services/privacyService";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import { AccountPage } from "@/pages/AccountPage";
import { CommunityGuidelinesPage } from "@/pages/CommunityGuidelinesPage";
import { HazardDetailPage } from "@/pages/HazardDetailPage";
import { PrivacyPolicyPage } from "@/pages/PrivacyPolicyPage";
import { RegisterPage } from "@/pages/RegisterPage";
import { TermsPage } from "@/pages/TermsPage";

function buildAuthValue(overrides: Partial<AuthContextValue> = {}): AuthContextValue {
  return {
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
    ensureAuthClientReady: vi.fn(() => Promise.resolve()),
    setPendingVerificationEmail: vi.fn(),
    enterPasswordRecovery: vi.fn(),
    clearPasswordRecovery: vi.fn(),
    refreshAccount: vi.fn(() => Promise.resolve()),
    updateProfile: vi.fn(() => Promise.resolve({ ok: true, errorKey: null })),
    signOut: vi.fn(() => Promise.resolve({ ok: true, errorKey: null })),
    retryAuthInitialization: vi.fn(),
    ...overrides,
  };
}

function buildConnectivityValue(
  overrides: Partial<ConnectivityContextValue> = {},
): ConnectivityContextValue {
  return {
    isOnline: true,
    wasRecentlyReconnected: false,
    dismissReconnectedNotice: vi.fn(),
    drafts: [],
    draftCount: 0,
    readyDraftCount: 0,
    draftsLoading: false,
    draftsError: null,
    storageAvailable: true,
    activeDraftOwnerId: null,
    refreshDrafts: vi.fn(() => Promise.resolve()),
    saveDraft: vi.fn(() =>
      Promise.resolve({
        ok: false,
        data: null,
        errorCode: "indexeddb_unavailable" as const,
        errorMessage: null,
      }),
    ),
    removeDraft: vi.fn(() =>
      Promise.resolve({
        ok: false,
        data: null,
        errorCode: "indexeddb_unavailable" as const,
        errorMessage: null,
      }),
    ),
    clearAccountDrafts: vi.fn(() =>
      Promise.resolve({ ok: true, data: 0, errorCode: null, errorMessage: null }),
    ),
    syncDraft: vi.fn((draftId: string) =>
      Promise.resolve({
        ok: false,
        draftId,
        submittedResult: null,
        errorCode: "draft_missing" as const,
        errorMessage: null,
        localCleanupWarning: null,
      }),
    ),
    syncingDraftIds: {},
    canInstallApp: false,
    isStandalonePwa: false,
    swUpdateWaiting: false,
    promptInstallApp: vi.fn(() => Promise.resolve("unavailable" as const)),
    applySwUpdate: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function renderPhase14(
  ui: React.ReactNode,
  {
    route = "/",
    authValue,
    connectivityValue,
  }: {
    route?: string;
    authValue?: Partial<AuthContextValue>;
    connectivityValue?: Partial<ConnectivityContextValue>;
  } = {},
) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={buildAuthValue(authValue)}>
          <ConnectivityContext.Provider value={buildConnectivityValue(connectivityValue)}>
            <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
          </ConnectivityContext.Provider>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 14 Privacy, Legal Documents & Self-Service Data Rights (Isolated Unit Tests)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    await i18n.changeLanguage("en");
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders /privacy, /terms, and /community-guidelines accurately in EN and TE without cookie banners or fake compliance claims", async () => {
    const privacyView = renderPhase14(<PrivacyPolicyPage />, { route: "/privacy" });
    expect(
      screen.getByRole("heading", { level: 1, name: "RoadSense Privacy Policy" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Digital Personal Data Protection Act, 2023/i)).toBeInTheDocument();
    expect(screen.getByText(/May 13, 2027/i)).toBeInTheDocument();
    expect(screen.getByText(/pending independent legal counsel review/i)).toBeInTheDocument();
    expect(screen.getByText(/public = false/i)).toBeInTheDocument();
    expect(screen.getByText(/zero advertising cookies/i)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /accept cookies|cookie/i }),
    ).not.toBeInTheDocument();
    privacyView.unmount();

    const termsView = renderPhase14(<TermsPage />, { route: "/terms" });
    expect(
      screen.getByRole("heading", { level: 1, name: "RoadSense Terms and Conditions" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/NOT a municipal corporation/i)).toBeInTheDocument();
    expect(screen.getByText(/Absence of reports on any stretch of road/i)).toBeInTheDocument();
    termsView.unmount();

    await i18n.changeLanguage("te");
    const teGuidelines = renderPhase14(<CommunityGuidelinesPage />, {
      route: "/community-guidelines",
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "RoadSense సంఘం మార్గదర్శకాలు" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/112/)).toBeInTheDocument();
    expect(screen.queryByText(/^legal\./i)).not.toBeInTheDocument();
    teGuidelines.unmount();
  });

  it("handles configured privacy contact email cleanly and avoids fabricating addresses when unset", () => {
    vi.stubEnv("VITE_PRIVACY_CONTACT_EMAIL", "");
    expect(getConfiguredPrivacyContactEmail()).toBeNull();
    const unsetView = renderPhase14(<PrivacyPolicyPage />, { route: "/privacy" });
    expect(
      screen.getByText(/Direct privacy contact email will be finalized before public launch/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /@/i })).not.toBeInTheDocument();
    unsetView.unmount();

    vi.stubEnv("VITE_PRIVACY_CONTACT_EMAIL", "privacy@roadsense.example");
    expect(getConfiguredPrivacyContactEmail()).toBe("privacy@roadsense.example");
    renderPhase14(<PrivacyPolicyPage />, { route: "/privacy" });
    expect(screen.getByRole("link", { name: "privacy@roadsense.example" })).toHaveAttribute(
      "href",
      "mailto:privacy@roadsense.example",
    );
  });

  it("validates and submits PrivacyReportForm standalone and from HazardDetailPage cleanly", async () => {
    const user = userEvent.setup();
    const submitSpy = vi
      .spyOn(privacyService, "submitPrivacyOrContentReport")
      .mockResolvedValueOnce({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          reportId: "12345678-aaaa-bbbb-cccc-1234567890ab",
          status: "submitted",
          createdAt: "2026-12-05T14:00:00Z",
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        data: null,
        errorCode: "rate_limit",
        errorMessage: "Too many submissions",
      });

    const formView = renderPhase14(
      <PrivacyReportForm
        defaultTargetType="privacy_request"
        defaultCategory="dpdp_correction_or_grievance"
      />,
      { route: "/privacy" },
    );

    await user.type(screen.getByLabelText(/Concern or request details/i), "Short");
    await user.click(screen.getByRole("button", { name: "Submit report" }));
    expect(
      screen.getByText("Please enter between 10 and 1500 characters explaining your concern."),
    ).toBeInTheDocument();
    expect(submitSpy).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/Concern or request details/i));
    await user.type(screen.getByLabelText(/Follow-up email/i), "bad-email");
    await user.type(
      screen.getByLabelText(/Concern or request details/i),
      "Valid DPDP correction request description text.",
    );
    await user.click(screen.getByRole("button", { name: "Submit report" }));
    expect(
      screen.getByText("Please enter a valid contact email address or leave this field blank."),
    ).toBeInTheDocument();
    expect(submitSpy).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/Follow-up email/i));
    await user.type(screen.getByLabelText(/Follow-up email/i), "citizen@example.com");
    await user.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => {
      expect(
        screen.getByText(/Your report has been recorded securely \(reference ID: 12345678\)/i),
      ).toBeInTheDocument();
    });
    expect(submitSpy).toHaveBeenCalledWith({
      targetType: "privacy_request",
      reportCategory: "dpdp_correction_or_grievance",
      details: "Valid DPDP correction request description text.",
      targetHazardId: null,
      contactEmail: "citizen@example.com",
    });

    await user.type(
      screen.getByLabelText(/Concern or request details/i),
      "Second submission triggering rate limit handler.",
    );
    await user.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => {
      expect(
        screen.getByText(
          "Too many reports were submitted recently. Please wait before trying again.",
        ),
      ).toBeInTheDocument();
    });
    formView.unmount();

    const hazardId = "11111111-2222-4333-8444-555555555555";
    vi.spyOn(mapService, "fetchPublishedHazardDetail").mockResolvedValue({
      ok: true,
      errorType: null,
      hazard: {
        id: hazardId,
        categoryId: "cat-1",
        categoryCode: "pothole",
        categoryTranslationKey: "pothole",
        categoryNameEn: "Deep Road Pothole",
        categoryNameTe: "లోతైన గుంత",
        pilotAreaId: "pilot-nellore",
        latitude: 14.4426,
        longitude: 79.9865,
        locationAccuracyMeters: 12,
        lifecycleStatus: "verified_active",
        estimatedSeverity: 3,
        severityUncertainty: "single_reporter",
        evidenceConfidence: 0.9,
        confidenceStatus: "server_verified",
        independentConfirmationCount: 2,
        reportCount: 3,
        firstObservedAt: "2026-12-04T09:00:00Z",
        lastObservedAt: "2026-12-05T09:00:00Z",
        updatedAt: "2026-12-05T10:00:00Z",
      },
    });
    submitSpy.mockResolvedValueOnce({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        reportId: "abcdef01-1111-2222-3333-444444444444",
        status: "submitted",
        createdAt: "2026-12-05T14:05:00Z",
      },
    });

    renderPhase14(
      <Routes>
        <Route path="/hazards/:hazardId" element={<HazardDetailPage />} />
      </Routes>,
      { route: `/hazards/${hazardId}` },
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Deep Road Pothole" }),
    ).toBeInTheDocument();
    await user.type(
      screen.getByLabelText(/Concern or request details/i),
      "Description mentions nearby shop sign.",
    );
    await user.click(screen.getByRole("button", { name: "Submit report" }));
    await waitFor(() => {
      expect(submitSpy).toHaveBeenLastCalledWith(
        expect.objectContaining({
          targetHazardId: hazardId,
          targetType: "hazard",
          reportCategory: "face_or_plate_concern",
        }),
      );
    });
  });

  it("enforces mandatory LegalOnboardingGate for unaccepted OAuth/legacy accounts and separates mandatory vs optional consent", async () => {
    const user = userEvent.setup();
    const recordSpy = vi.spyOn(privacyService, "recordMyLegalOnboarding").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        profileId: "u-oauth-1",
        termsAcceptedVersion: LEGAL_TERMS_VERSION,
        termsAcceptedAt: "2026-12-05T15:00:00Z",
        privacyNoticeAcknowledgedAt: "2026-12-05T15:00:00Z",
        optionalPrivacyUpdatesConsent: false,
        optionalPrivacyConsentUpdatedAt: "2026-12-05T15:00:00Z",
      },
    });
    const refreshSpy = vi.fn(() => Promise.resolve());

    const gateView = renderPhase14(
      <ProtectedRoute>
        <div>Protected Reporting Workspace</div>
      </ProtectedRoute>,
      {
        route: "/report",
        authValue: {
          status: "authenticated",
          user: { id: "u-oauth-1", email: "oauth@example.com" } as never,
          profile: {
            id: "u-oauth-1",
            displayName: "OAuth Citizen",
            preferredLanguage: "en",
            createdAt: "2026-12-05T14:50:00Z",
            updatedAt: "2026-12-05T14:50:00Z",
            termsAcceptedVersion: null,
            termsAcceptedAt: null,
            privacyNoticeAcknowledgedAt: null,
            optionalPrivacyUpdatesConsent: false,
            needsLegalOnboarding: true,
          },
          refreshAccount: refreshSpy,
        },
      },
    );

    expect(screen.queryByText("Protected Reporting Workspace")).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Review Legal Terms & Community Guidelines" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Confirm and continue" }));
    expect(
      screen.getByText(
        "Please accept the mandatory Terms and Conditions, Privacy Policy, and Community Guidelines before continuing.",
      ),
    ).toBeInTheDocument();
    expect(recordSpy).not.toHaveBeenCalled();

    const mandatoryBox = screen.getByRole("checkbox", { name: /\[Required\]/i });
    const optionalBox = screen.getByRole("checkbox", { name: /\[Optional\]/i });
    expect(optionalBox).not.toBeChecked();

    await user.click(mandatoryBox);
    await user.click(screen.getByRole("button", { name: "Confirm and continue" }));

    await waitFor(() => {
      expect(recordSpy).toHaveBeenCalledWith({
        termsVersion: LEGAL_TERMS_VERSION,
        optionalPrivacyConsent: false,
      });
    });
    expect(refreshSpy).toHaveBeenCalledTimes(1);
    gateView.unmount();

    renderPhase14(
      <ProtectedRoute>
        <div>Protected Reporting Workspace</div>
      </ProtectedRoute>,
      {
        route: "/report",
        authValue: {
          status: "authenticated",
          user: { id: "u-oauth-1", email: "oauth@example.com" } as never,
          profile: {
            id: "u-oauth-1",
            displayName: "OAuth Citizen",
            preferredLanguage: "en",
            createdAt: "2026-12-05T14:50:00Z",
            updatedAt: "2026-12-05T15:00:00Z",
            termsAcceptedVersion: LEGAL_TERMS_VERSION,
            termsAcceptedAt: "2026-12-05T15:00:00Z",
            privacyNoticeAcknowledgedAt: "2026-12-05T15:00:00Z",
            optionalPrivacyUpdatesConsent: false,
            needsLegalOnboarding: false,
          },
        },
      },
    );
    expect(screen.getByText("Protected Reporting Workspace")).toBeInTheDocument();

    // RegisterPage must also show separate optional checkbox (unchecked by default)
    const regView = renderPhase14(<RegisterPage />, { route: "/register" });
    expect(screen.getByRole("checkbox", { name: /\[Required\]/i })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: /\[Optional\]/i })).not.toBeChecked();
    regView.unmount();
  });

  it("supports optional consent withdrawal, viewing submitted privacy complaints, and DELETE-confirmed account deletion on /account", async () => {
    const user = userEvent.setup();
    const clearDraftsSpy = vi.fn(() =>
      Promise.resolve({ ok: true, data: 2, errorCode: null, errorMessage: null }),
    );
    const refreshSpy = vi.fn(() => Promise.resolve());
    const signOutSpy = vi.fn(() => Promise.resolve({ ok: true, errorKey: null }));

    vi.spyOn(privacyService, "fetchMyPrivacyAndContentReports").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: [
        {
          reportId: "rep-12345678",
          targetType: "privacy_request",
          targetHazardId: null,
          reportCategory: "dpdp_correction_or_grievance",
          details: "Please remove visible shop phone number from notes.",
          status: "submitted",
          resolutionSummary: null,
          reviewedAt: null,
          createdAt: "2026-12-05T12:00:00Z",
        },
      ],
    });
    const updatePrefSpy = vi.spyOn(privacyService, "updateMyPrivacyPreferences").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        profileId: "u-acct-1",
        optionalPrivacyUpdatesConsent: true,
        optionalPrivacyConsentUpdatedAt: "2026-12-05T15:10:00Z",
      },
    });
    const deleteSpy = vi
      .spyOn(privacyService, "executeSelfServiceAccountDeletion")
      .mockResolvedValue({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          ok: true,
          purgedStorageObjects: 1,
          deletedDraftReports: 0,
          anonymizedRecords: 2,
          deletedAt: "2026-12-05T15:15:00Z",
        },
      });

    renderPhase14(
      <Routes>
        <Route path="/" element={<h1>Home After Deletion</h1>} />
        <Route path="/account" element={<AccountPage />} />
      </Routes>,
      {
        route: "/account",
        authValue: {
          status: "authenticated",
          user: {
            id: "u-acct-1",
            email: "citizen@example.com",
            email_confirmed_at: "2026-12-01T10:00:00Z",
            created_at: "2026-12-01T09:00:00Z",
          } as never,
          profile: {
            id: "u-acct-1",
            displayName: "Privacy User",
            preferredLanguage: "en",
            createdAt: "2026-12-01T09:00:00Z",
            updatedAt: "2026-12-05T10:00:00Z",
            termsAcceptedVersion: LEGAL_TERMS_VERSION,
            termsAcceptedAt: "2026-12-05T10:00:00Z",
            privacyNoticeAcknowledgedAt: "2026-12-05T10:00:00Z",
            optionalPrivacyUpdatesConsent: false,
            needsLegalOnboarding: false,
          },
          roles: [{ role: "citizen", assignedAt: "2026-12-01T09:00:00Z" }],
          refreshAccount: refreshSpy,
          signOut: signOutSpy,
        },
        connectivityValue: {
          draftCount: 2,
          clearAccountDrafts: clearDraftsSpy,
        },
      },
    );

    expect(await screen.findByText(/DPDP correction or privacy grievance/i)).toBeInTheDocument();
    expect(screen.getByText(/Please remove visible shop phone number/i)).toBeInTheDocument();

    const optionalToggle = screen.getByRole("checkbox", { name: /\[Optional\]/i });
    await user.click(optionalToggle);
    await user.click(screen.getByRole("button", { name: "Save privacy preference" }));
    await waitFor(() => {
      expect(updatePrefSpy).toHaveBeenCalledWith(true);
    });
    expect(screen.getByText("Privacy preference saved.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Delete account and personal data" }));
    await user.click(screen.getByRole("button", { name: "Permanently delete account" }));
    expect(
      screen.getByText("Please check the acknowledgment box and type DELETE to proceed."),
    ).toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();

    await user.click(
      screen.getByRole("checkbox", {
        name: /I understand my login credentials and uploaded photographs will be permanently deleted/i,
      }),
    );
    await user.type(screen.getByLabelText("Type DELETE to confirm"), "DELETE");
    await user.click(screen.getByRole("button", { name: "Permanently delete account" }));

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { level: 1, name: "Home After Deletion" }),
      ).toBeInTheDocument();
    });
    expect(clearDraftsSpy).toHaveBeenCalledTimes(1);
    expect(deleteSpy).toHaveBeenCalledWith({
      confirmationText: "DELETE",
      acknowledged: true,
    });
    expect(signOutSpy).toHaveBeenCalledTimes(1);
  });
});
