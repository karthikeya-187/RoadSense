import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import * as anonymousService from "@/features/anonymousReporting/services/anonymousReportingService";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import * as mapService from "@/features/map/services/mapService";
import {
  ConnectivityContext,
  type ConnectivityContextValue,
} from "@/features/offline/context/connectivityContextStore";
import * as imageProcessor from "@/features/reporting/utils/imageProcessor";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import { AnonymousReportPage } from "@/pages/AnonymousReportPage";

const MINIMAL_VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const SAMPLE_CATEGORIES = [
  {
    id: "11111111-1111-4111-8111-111111111111",
    code: "pothole",
    translation_key: "hazards.categories.pothole",
    name_en: "Pothole",
    name_te: "రహదారి గుంత",
    requires_manual_verification: false,
    display_order: 1,
    is_active: true,
  },
];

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

function buildConnectivityValue(isOnline = true): ConnectivityContextValue {
  return {
    isOnline,
    wasRecentlyReconnected: false,
    dismissReconnectedNotice: vi.fn(),
    drafts: [],
    draftCount: 0,
    readyDraftCount: 0,
    draftsLoading: false,
    draftsError: null,
    storageAvailable: false,
    activeDraftOwnerId: null,
    refreshDrafts: vi.fn(() => Promise.resolve()),
    saveDraft: vi.fn(),
    removeDraft: vi.fn(),
    clearAccountDrafts: vi.fn(),
    syncDraft: vi.fn(),
    syncingDraftIds: {},
    canInstallApp: false,
    isStandalonePwa: false,
    swUpdateWaiting: false,
    promptInstallApp: vi.fn(),
    applySwUpdate: vi.fn(),
  };
}

describe("Phase 18 Anonymous Reporting UI & Landing Navigation", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    delete window.turnstile;
    vi.restoreAllMocks();
  });

  it("renders AnonymousReportPage without auth fields, supports photo remove and India validation, shows confirmation with reference number, and surfaces daily limit errors", async () => {
    const user = userEvent.setup();

    vi.spyOn(mapService, "fetchHazardCategories").mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES as never,
      errorType: null,
    });
    vi.spyOn(anonymousService, "fetchAnonymousReportingStatus").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        isEnabled: true,
        maxReportsPerIpPerDay: 3,
        maxImageBytes: 1_048_576,
        resetTimezone: "UTC",
        nextResetAt: "2026-12-13T00:00:00Z",
      },
    });
    vi.spyOn(imageProcessor, "prepareEvidenceImage").mockResolvedValue({
      blob: new Blob([MINIMAL_VALID_PNG], { type: "image/png" }),
      mimeType: "image/webp",
      fileExtension: "webp",
      widthPx: 1200,
      heightPx: 900,
      byteSize: 42_000,
      originalSizeBytes: 300_000,
      sha256Checksum: "a".repeat(64),
      perceptualHash: "0123456789abcdef",
      perceptualHashAlgorithm: "dhash_v2",
      previewUrl: "blob:mock-preview",
      captureSource: "camera_capture",
      originalFileName: "hazard.jpg",
    });

    const submitSpy = vi
      .spyOn(anonymousService, "submitAnonymousHazardReport")
      .mockResolvedValueOnce({
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          reportId: "rep-anon-001",
          referenceCode: "RS-ANON-9X4K2M7PQR",
          isIdempotentReplay: false,
          evidenceProcessingStatus: "pending",
          moderationState: "pending_review",
          hazardId: null,
          remainingDailyReports: 2,
          nextResetAt: "2026-12-13T00:00:00Z",
        },
      })
      .mockResolvedValueOnce({
        ok: false,
        data: null,
        errorCode: "daily_limit_reached",
        errorMessage: anonymousService.DAILY_LIMIT_REACHED_FALLBACK_MESSAGE,
        nextResetAt: "2026-12-13T00:00:00Z",
      });

    let lastCallback: ((token: string) => void) | undefined;
    window.turnstile = {
      render: (_el, opts) => {
        lastCallback = opts.callback;
        queueMicrotask(() => {
          opts.callback?.("mock-turnstile-token-1");
        });
        return "widget-1";
      },
      reset: () => {
        queueMicrotask(() => {
          lastCallback?.("mock-turnstile-token-2");
        });
      },
      remove: vi.fn(),
    };

    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue()}>
            <ConnectivityContext.Provider value={buildConnectivityValue(true)}>
              <MemoryRouter initialEntries={["/report-anonymous"]}>
                <AnonymousReportPage turnstileSiteKeyOverride="1x00000000000000000000AA" />
              </MemoryRouter>
            </ConnectivityContext.Provider>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Report a Hazard Without an Account" }),
    ).toBeInTheDocument();

    expect(screen.queryByLabelText(/email/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/phone/i)).not.toBeInTheDocument();

    const cameraInput = screen.getByLabelText("Capture a new hazard photograph using camera");
    const sampleFile = new File([MINIMAL_VALID_PNG], "road.png", { type: "image/png" });
    await user.upload(cameraInput, sampleFile);
    expect(await screen.findByAltText("Compressed hazard photograph preview")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Remove photo" }));
    expect(screen.queryByAltText("Compressed hazard photograph preview")).not.toBeInTheDocument();

    const galleryInput = screen.getByLabelText("Choose an existing JPEG, PNG, or WebP photograph");
    await user.upload(galleryInput, sampleFile);
    expect(await screen.findByAltText("Compressed hazard photograph preview")).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Latitude"));
    await user.type(screen.getByLabelText("Latitude"), "51.507200");
    await user.clear(screen.getByLabelText("Longitude"));
    await user.type(screen.getByLabelText("Longitude"), "-0.127600");
    await user.click(screen.getByRole("button", { name: "Set Coordinates" }));
    expect(
      await screen.findByText(
        "Selected coordinates fall outside RoadSense coverage boundaries for India.",
      ),
    ).toBeInTheDocument();

    await user.clear(screen.getByLabelText("Latitude"));
    await user.type(screen.getByLabelText("Latitude"), "17.385000");
    await user.clear(screen.getByLabelText("Longitude"));
    await user.type(screen.getByLabelText("Longitude"), "78.486700");
    await user.click(screen.getByRole("button", { name: "Set Coordinates" }));
    expect(await screen.findByText("Inside India coverage")).toBeInTheDocument();

    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Submit Report" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Report received" }),
    ).toBeInTheDocument();
    expect(screen.getByTestId("anonymous-reference-code")).toHaveTextContent("RS-ANON-9X4K2M7PQR");
    expect(screen.getByText(/This submission is not community-confirmed/i)).toBeInTheDocument();
    expect(submitSpy).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole("button", { name: "Submit another hazard" }));
    const fileInput2 = await screen.findByLabelText(
      "Choose an existing JPEG, PNG, or WebP photograph",
    );
    await user.upload(fileInput2, sampleFile);
    await user.clear(screen.getByLabelText("Latitude"));
    await user.type(screen.getByLabelText("Latitude"), "17.385000");
    await user.clear(screen.getByLabelText("Longitude"));
    await user.type(screen.getByLabelText("Longitude"), "78.486700");
    await user.click(screen.getByRole("button", { name: "Set Coordinates" }));
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Submit Report" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      anonymousService.DAILY_LIMIT_REACHED_FALLBACK_MESSAGE,
    );
  });

  it("navigates directly from Landing Page Report a Hazard CTA to /report-anonymous and discloses anonymous privacy rules on /privacy", async () => {
    vi.spyOn(mapService, "fetchHazardCategories").mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES as never,
      errorType: null,
    });
    vi.spyOn(anonymousService, "fetchAnonymousReportingStatus").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        isEnabled: false,
        maxReportsPerIpPerDay: 3,
        maxImageBytes: 1_048_576,
        resetTimezone: "UTC",
        nextResetAt: "2026-12-13T00:00:00Z",
      },
    });

    const user = userEvent.setup();
    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue()}>
            <ConnectivityContext.Provider value={buildConnectivityValue(true)}>
              <MemoryRouter initialEntries={["/"]}>
                <AppRoutes />
              </MemoryRouter>
            </ConnectivityContext.Provider>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    const reportBtn = await screen.findByRole(
      "link",
      { name: "Report a Hazard" },
      { timeout: 5000 },
    );
    expect(reportBtn).toHaveAttribute("href", "/report-anonymous");
    expect(screen.getByText("No account required.")).toBeInTheDocument();

    await user.click(reportBtn);
    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Report a Hazard Without an Account" },
        { timeout: 10_000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Submit Report" })).toBeDisabled();

    const footer = screen.getByRole("contentinfo");
    await user.click(within(footer).getByRole("link", { name: "Privacy Policy" }));
    expect(
      await screen.findByRole(
        "heading",
        {
          level: 2,
          name: "5. Anonymous Reporting, Keyed IP Hashes, and Daily Quota",
        },
        { timeout: 10_000 },
      ),
    ).toBeInTheDocument();
  }, 25_000);

  it("clears stale Turnstile errors on retry/recovery, ignores replaced widget callbacks, and resets without duplicate renders", async () => {
    const user = userEvent.setup();

    vi.spyOn(mapService, "fetchHazardCategories").mockResolvedValue({
      ok: true,
      categories: SAMPLE_CATEGORIES as never,
      errorType: null,
    });
    vi.spyOn(anonymousService, "fetchAnonymousReportingStatus").mockResolvedValue({
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        isEnabled: true,
        maxReportsPerIpPerDay: 3,
        maxImageBytes: 1_048_576,
        resetTimezone: "UTC",
        nextResetAt: "2026-12-13T00:00:00Z",
      },
    });
    vi.spyOn(imageProcessor, "prepareEvidenceImage").mockResolvedValue({
      blob: new Blob([MINIMAL_VALID_PNG], { type: "image/png" }),
      mimeType: "image/webp",
      fileExtension: "webp",
      widthPx: 1200,
      heightPx: 900,
      byteSize: 42_000,
      originalSizeBytes: 300_000,
      sha256Checksum: "a".repeat(64),
      perceptualHash: "0123456789abcdef",
      perceptualHashAlgorithm: "dhash_v2",
      previewUrl: "blob:mock-preview",
      captureSource: "camera_capture",
      originalFileName: "hazard.jpg",
    });

    vi.spyOn(anonymousService, "submitAnonymousHazardReport").mockResolvedValueOnce({
      ok: false,
      data: null,
      errorCode: "turnstile_failed",
      errorMessage: "Security verification did not pass. Please complete the check again.",
      nextResetAt: "2026-12-13T00:00:00Z",
    });

    const renderedCallbacks: Array<{
      callback?: (token: string) => void;
      "expired-callback"?: () => void;
      "error-callback"?: (code?: string) => void;
    }> = [];
    const renderSpy = vi.fn((_el: HTMLElement, opts: (typeof renderedCallbacks)[number]) => {
      renderedCallbacks.push(opts);
      return `widget-${renderedCallbacks.length}`;
    });
    const resetSpy = vi.fn();
    const removeSpy = vi.fn();

    window.turnstile = {
      render: renderSpy,
      reset: resetSpy,
      remove: removeSpy,
    };

    const { rerender } = render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue()}>
            <ConnectivityContext.Provider value={buildConnectivityValue(true)}>
              <MemoryRouter initialEntries={["/report-anonymous"]}>
                <AnonymousReportPage turnstileSiteKeyOverride="1x00000000000000000000AA" />
              </MemoryRouter>
            </ConnectivityContext.Provider>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole("heading", { level: 1, name: "Report a Hazard Without an Account" }),
    ).toBeInTheDocument();
    expect(renderSpy).toHaveBeenCalledTimes(1);

    // 1. Transient error followed by widget success clears the error cleanly
    const firstWidget = renderedCallbacks[0]!;
    firstWidget["error-callback"]?.("timeout");
    expect(
      await screen.findByText(
        "Security check failed to complete. Refresh the challenge and try again.",
      ),
    ).toBeInTheDocument();

    firstWidget.callback?.("token-recovered");
    expect(await screen.findByText("Security verification completed.")).toBeInTheDocument();
    expect(
      screen.queryByText("Security check failed to complete. Refresh the challenge and try again."),
    ).not.toBeInTheDocument();

    // 2. Expiration transitions to expired and re-solving restores verified status
    firstWidget["expired-callback"]?.();
    expect(
      await screen.findByText(
        "Verification challenge expired. Please complete it again before submitting.",
      ),
    ).toBeInTheDocument();
    firstWidget.callback?.("token-refreshed");
    expect(await screen.findByText("Security verification completed.")).toBeInTheDocument();

    // 3. Submit failure resets via turnstile.reset() without duplicate render(), and solving clears submitError
    const fileInput = screen.getByLabelText("Choose an existing JPEG, PNG, or WebP photograph");
    await user.upload(fileInput, new File([MINIMAL_VALID_PNG], "road.png", { type: "image/png" }));
    await user.clear(screen.getByLabelText("Latitude"));
    await user.type(screen.getByLabelText("Latitude"), "17.385000");
    await user.clear(screen.getByLabelText("Longitude"));
    await user.type(screen.getByLabelText("Longitude"), "78.486700");
    await user.click(screen.getByRole("button", { name: "Set Coordinates" }));
    await user.click(screen.getByRole("checkbox"));
    await user.click(screen.getByRole("button", { name: "Submit Report" }));

    expect(
      await screen.findByText(
        "Security verification did not pass. Please complete the check again.",
      ),
    ).toBeInTheDocument();
    expect(resetSpy).toHaveBeenCalledWith("widget-1");
    expect(renderSpy).toHaveBeenCalledTimes(1);

    firstWidget.callback?.("token-after-retry");
    expect(await screen.findByText("Security verification completed.")).toBeInTheDocument();
    expect(
      screen.queryByText("Security verification did not pass. Please complete the check again."),
    ).not.toBeInTheDocument();

    // 4. Stale widget callback after language change / re-render cannot overwrite active verified state
    await i18n.changeLanguage("te");
    rerender(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue()}>
            <ConnectivityContext.Provider value={buildConnectivityValue(true)}>
              <MemoryRouter initialEntries={["/report-anonymous"]}>
                <AnonymousReportPage turnstileSiteKeyOverride="1x00000000000000000000AA" />
              </MemoryRouter>
            </ConnectivityContext.Provider>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );
    await i18n.changeLanguage("en");
    rerender(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue()}>
            <ConnectivityContext.Provider value={buildConnectivityValue(true)}>
              <MemoryRouter initialEntries={["/report-anonymous"]}>
                <AnonymousReportPage turnstileSiteKeyOverride="1x00000000000000000000AA" />
              </MemoryRouter>
            </ConnectivityContext.Provider>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    const latestWidget = renderedCallbacks[renderedCallbacks.length - 1]!;
    latestWidget.callback?.("token-latest");
    expect(await screen.findByText("Security verification completed.")).toBeInTheDocument();

    firstWidget["error-callback"]?.("stale-error");
    expect(screen.getByText("Security verification completed.")).toBeInTheDocument();
    expect(
      screen.queryByText("Security check failed to complete. Refresh the challenge and try again."),
    ).not.toBeInTheDocument();
  });
});
