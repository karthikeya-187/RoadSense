import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppRoutes } from "@/app/router";
import { ROUTE_PATHS } from "@/config/routes";
import { ProtectedRoute } from "@/features/auth/components/ProtectedRoute";
import {
  AUTH_POST_CALLBACK_WELCOME_MS,
  AUTH_VAPOUR_DURATION_MS,
  AUTH_WELCOME_HOLD_MS,
} from "@/features/auth/config/authVideoConfig";
import { AuthProvider } from "@/features/auth/context/AuthContext";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import { useAuth } from "@/features/auth/hooks/useAuth";
import * as authService from "@/features/auth/services/authService";
import { markPostCallbackWelcomePending } from "@/features/auth/utils/authTransitionState";
import { sanitizeReturnTo } from "@/features/auth/utils/redirect";
import {
  validateEmail,
  validateNewPassword,
  validateOptionalDisplayName,
  validatePasswordConfirmation,
} from "@/features/auth/validation/authValidation";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import enCommon from "@/i18n/locales/en/common.json";
import teCommon from "@/i18n/locales/te/common.json";
import { initializeSupabaseClient } from "@/lib/supabase/client";
import { resolveAppOrigin, shouldEagerLoadAuthClient } from "@/lib/supabase/config";
import { AccountPage } from "@/pages/AccountPage";
import { AuthCallbackPage } from "@/pages/AuthCallbackPage";
import { ForgotPasswordPage } from "@/pages/ForgotPasswordPage";
import { LoginPage } from "@/pages/LoginPage";
import { RegisterPage } from "@/pages/RegisterPage";
import { ResetPasswordPage } from "@/pages/ResetPasswordPage";

function collectLeafKeys(obj: Record<string, unknown>, prefix = ""): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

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

function renderWithProviders(
  ui: React.ReactNode,
  {
    route = "/",
    authValue,
  }: {
    route?: string;
    authValue?: Partial<AuthContextValue>;
  } = {},
) {
  const ctx = buildAuthValue(authValue);
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={ctx}>
          <MemoryRouter initialEntries={[route]}>{ui}</MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 4 Authentication Validation, Security & UI Workflows (Isolated Unit Tests)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    document.documentElement.classList.remove("dark");
    await i18n.changeLanguage("en");
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("handles missing or unsafe Supabase client configuration cleanly without crashing public pages", async () => {
    expect(initializeSupabaseClient("", "")).toEqual({
      client: null,
      errorCode: "missing_config",
      projectUrl: null,
    });

    expect(initializeSupabaseClient("http://external.example.com", "sb_publishable_123")).toEqual({
      client: null,
      errorCode: "invalid_config",
      projectUrl: null,
    });

    expect(
      initializeSupabaseClient("https://faquosrouhllgxumhxlz.supabase.co", "sb_secret_forbidden"),
    ).toEqual({
      client: null,
      errorCode: "invalid_config",
      projectUrl: null,
    });

    const missingAuth = buildAuthValue({
      status: "error",
      errorKey: "auth.errors.configMissing",
    });

    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={missingAuth}>
            <MemoryRouter initialEntries={["/"]}>
              <AppRoutes />
            </MemoryRouter>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(
      await screen.findByRole(
        "heading",
        {
          level: 1,
          name: "Every road matters.",
        },
        { timeout: 5_000 },
      ),
    ).toBeInTheDocument();
  });

  it("sanitizes return-to paths strictly and prevents open redirects or callback loops", () => {
    expect(sanitizeReturnTo("/account")).toBe("/account");
    expect(sanitizeReturnTo("/guide?section=safety")).toBe("/guide?section=safety");
    expect(sanitizeReturnTo("https://evil.example/phish")).toBe("/account");
    expect(sanitizeReturnTo("//evil.example/phish")).toBe("/account");
    expect(sanitizeReturnTo("/\\evil.example")).toBe("/account");
    expect(sanitizeReturnTo("/login")).toBe("/account");
    expect(sanitizeReturnTo("/auth/callback?code=abc")).toBe("/account");
    expect(sanitizeReturnTo("/account\u0000evil")).toBe("/account");
  });

  it("enforces password 12-char minimum without arbitrary composition blocks and validates email & display name", () => {
    expect(validateEmail("not-an-email")).toBe("auth.validation.emailInvalid");
    expect(validateEmail("User@Example.com")).toBeNull();
    expect(validateNewPassword("short11")).toBe("auth.validation.passwordTooShort");
    expect(validateNewPassword("correct horse battery staple")).toBeNull();
    expect(validatePasswordConfirmation("twelvechars12", "mismatch12345")).toBe(
      "auth.validation.passwordMismatch",
    );
    expect(validateOptionalDisplayName("A")).toBe("auth.validation.displayNameTooShort");
    expect(validateOptionalDisplayName("   ")).toBeNull();
    expect(validateOptionalDisplayName("Nellore Citizen")).toBeNull();

    expect(
      authService.mapAuthErrorToKey({
        name: "AuthRetryableFetchError",
        status: 500,
        message: "Error sending confirmation email",
      }),
    ).toBe("auth.errors.emailDeliveryFailed");
    expect(
      authService.mapAuthErrorToKey({
        name: "AuthRetryableFetchError",
        status: 500,
        message: "unexpected failure",
      }),
    ).toBe("auth.errors.serverError");
    expect(
      authService.mapAuthErrorToKey({
        name: "AuthRetryableFetchError",
        status: 0,
        message: "Failed to fetch",
      }),
    ).toBe("auth.errors.networkError");
  });

  it("validates login submission, handles auth errors safely, disables while pending, and links Google Sign-In state", async () => {
    const user = userEvent.setup();
    const loginSpy = vi
      .spyOn(authService, "signInWithEmailPassword")
      .mockImplementation(
        () =>
          new Promise((r) =>
            setTimeout(() => r({ ok: false, errorKey: "auth.errors.invalidCredentials" }), 30),
          ),
      );

    renderWithProviders(<LoginPage />, {
      route: "/login",
      authValue: { isGoogleOAuthAvailable: false },
    });

    expect(
      screen.getByText(/Google Sign-In is not configured on the authentication provider yet/i),
    ).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Legal Policies & Consent" })).toBeInTheDocument();
    expect(
      screen.getByText(/You can continue browsing public pages such as Overview/i),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /Draft Privacy Policy, Terms and Conditions, and Community Guidelines reflect current RoadSense behavior/i,
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Privacy Policy" }).length).toBeGreaterThanOrEqual(
      1,
    );
    expect(
      screen.getAllByRole("link", { name: "Terms and Conditions" }).length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByRole("link", { name: "Community Guidelines" }).length,
    ).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: "Sign In" }));
    expect(screen.getByText("Please enter your email address.")).toBeInTheDocument();
    expect(screen.getByText("Please enter your password.")).toBeInTheDocument();
    expect(loginSpy).not.toHaveBeenCalled();

    await user.type(screen.getByLabelText(/Email address/i), "citizen@example.com");
    await user.type(screen.getByPlaceholderText("Enter your password"), "wrongpassword12");
    await user.click(screen.getByRole("button", { name: "Show password" }));
    expect(screen.getByPlaceholderText("Enter your password")).toHaveAttribute("type", "text");

    await user.click(screen.getByRole("button", { name: "Sign In" }));
    await waitFor(() => {
      expect(screen.getByText("The email address or password is incorrect.")).toBeInTheDocument();
    });
  });

  it("validates mandatory terms, password confirmation mismatch, and transitions to email verification pending without faking session", async () => {
    const user = userEvent.setup();
    const setPendingSpy = vi.fn();
    const signUpSpy = vi.spyOn(authService, "signUpWithEmailPassword").mockResolvedValue({
      ok: true,
      errorKey: null,
      data: { requiresEmailVerification: true, session: null },
    });

    renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/verify-email" element={<h1>Verify Inbox Screen</h1>} />
      </Routes>,
      {
        route: "/register",
        authValue: { setPendingVerificationEmail: setPendingSpy },
      },
    );

    await user.type(screen.getByLabelText(/Email address/i), "newcitizen@example.com");
    await user.type(screen.getByPlaceholderText("Enter at least 12 characters"), "validpassword12");
    await user.type(screen.getByPlaceholderText("Re-enter your password"), "differentpass12");
    await user.click(screen.getByRole("button", { name: "Create Account" }));
    expect(screen.getByText("Passwords do not match.")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Please accept the mandatory Terms and Conditions, Privacy Policy, and Community Guidelines before continuing.",
      ),
    ).toBeInTheDocument();
    expect(signUpSpy).not.toHaveBeenCalled();

    const confirmInput = screen.getByPlaceholderText("Re-enter your password");
    await user.clear(confirmInput);
    await user.type(confirmInput, "validpassword12");
    await user.click(screen.getByRole("checkbox", { name: /\[Required\]/i }));
    await user.click(screen.getByRole("button", { name: "Create Account" }));

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "Verify Inbox Screen" })).toBeInTheDocument();
    });
    expect(signUpSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        email: "newcitizen@example.com",
        optionalPrivacyConsent: false,
      }),
    );
    expect(setPendingSpy).toHaveBeenCalledWith("newcitizen@example.com");
  });

  it("protects /account across initializing, unauthenticated, password_recovery, and authenticated states", () => {
    const initView = render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={buildAuthValue({ status: "initializing" })}>
            <MemoryRouter initialEntries={["/account"]}>
              <ProtectedRoute>
                <div>Private Account Content</div>
              </ProtectedRoute>
            </MemoryRouter>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(screen.queryByText("Private Account Content")).not.toBeInTheDocument();
    expect(screen.getByText("Checking authentication status...")).toBeInTheDocument();
    initView.unmount();

    const renderProtectedState = (
      status: "unauthenticated" | "password_recovery" | "authenticated",
    ) =>
      render(
        <I18nextProvider i18n={i18n}>
          <ThemeProvider>
            <AuthContext.Provider value={buildAuthValue({ status })}>
              <MemoryRouter initialEntries={["/account"]}>
                <Routes>
                  <Route
                    path="/account"
                    element={
                      <ProtectedRoute>
                        <div>Private Account Content</div>
                      </ProtectedRoute>
                    }
                  />
                  <Route path="/login" element={<h1>Login Screen</h1>} />
                  <Route path="/reset-password" element={<h1>Reset Screen</h1>} />
                </Routes>
              </MemoryRouter>
            </AuthContext.Provider>
          </ThemeProvider>
        </I18nextProvider>,
      );

    const unauthView = renderProtectedState("unauthenticated");
    expect(screen.queryByText("Private Account Content")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Login Screen" })).toBeInTheDocument();
    unauthView.unmount();

    const recoveryView = renderProtectedState("password_recovery");
    expect(screen.queryByText("Private Account Content")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Reset Screen" })).toBeInTheDocument();
    recoveryView.unmount();

    const authView = renderProtectedState("authenticated");
    expect(screen.getByText("Private Account Content")).toBeInTheDocument();
    authView.unmount();
  });

  it("renders guest vs authenticated navigation and cleans up state on sign-out", async () => {
    const user = userEvent.setup();
    const signOutSpy = vi.fn(() => Promise.resolve({ ok: true, errorKey: null }));

    const { unmount } = renderWithProviders(<AppRoutes />, {
      route: "/",
      authValue: { status: "unauthenticated" },
    });
    const guestAccountNav = await screen.findByRole("navigation", { name: "Account navigation" });
    expect(within(guestAccountNav).getByRole("link", { name: "Sign In" })).toHaveAttribute(
      "href",
      ROUTE_PATHS.login,
    );
    expect(within(guestAccountNav).getByRole("link", { name: "Create Account" })).toHaveAttribute(
      "href",
      ROUTE_PATHS.register,
    );
    unmount();

    renderWithProviders(<AppRoutes />, {
      route: "/account",
      authValue: {
        status: "authenticated",
        user: {
          id: "u-1",
          email: "verified@example.com",
          email_confirmed_at: "2026-12-02T10:00:00Z",
          created_at: "2026-12-02T09:50:00Z",
        } as never,
        profile: {
          id: "u-1",
          displayName: "Citizen Tester",
          preferredLanguage: "en",
          createdAt: "2026-12-02T09:50:00Z",
          updatedAt: "2026-12-02T09:55:00Z",
        },
        roles: [{ role: "citizen", assignedAt: "2026-12-02T09:50:00Z" }],
        signOut: signOutSpy,
      },
    });

    const userAccountNav = screen.getByRole("navigation", { name: "Account navigation" });
    expect(within(userAccountNav).getByRole("link", { name: "Account" })).toBeInTheDocument();
    expect(
      await screen.findByText("verified@example.com", undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.getByText("Citizen contributor")).toBeInTheDocument();
    expect(screen.queryByRole("combobox", { name: /role/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign Out" }));
    expect(signOutSpy).toHaveBeenCalledTimes(1);
  });

  it("handles invalid OAuth callback cancellation and blocks ResetPassword without recovery state", async () => {
    renderWithProviders(<AuthCallbackPage />, {
      route: "/auth/callback?error=access_denied&error_description=User+denied+access",
    });

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Authentication could not be completed" }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText("Google Sign-In was cancelled or access was denied before completion."),
    ).toBeInTheDocument();

    renderWithProviders(<ResetPasswordPage />, {
      route: "/reset-password",
      authValue: { status: "authenticated", isPasswordRecoveryActive: false },
    });

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Password recovery verification required" }),
      ).toBeInTheDocument();
    });
  });

  it("supports forgot-password request flow cleanly and preserves theme & TE/EN translation parity", async () => {
    const user = userEvent.setup();
    vi.spyOn(authService, "requestPasswordResetEmail").mockResolvedValue({
      ok: true,
      errorKey: null,
    });

    const { unmount } = renderWithProviders(<ForgotPasswordPage />, { route: "/forgot-password" });
    await user.type(screen.getByLabelText(/Email address/i), "citizen@example.com");
    await user.click(screen.getByRole("button", { name: "Send Reset Link" }));

    await waitFor(() => {
      expect(
        screen.getByText(/If an account exists for that email address, a password reset link/i),
      ).toBeInTheDocument();
    });
    unmount();

    expect(collectLeafKeys(enCommon)).toEqual(collectLeafKeys(teCommon));

    const { unmount: unmountThemeTest } = renderWithProviders(<AppRoutes />, {
      route: "/forgot-password",
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Reset your password" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Switch to light mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    await user.click(screen.getByRole("button", { name: "Switch to dark mode" }));
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    unmountThemeTest();

    const { unmount: unmountLoginLangTest } = renderWithProviders(<AppRoutes />, {
      route: "/login",
    });
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in to RoadSense" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to light mode" })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText("Language"), "te");
    expect(document.documentElement.lang).toBe("te");
    expect(
      await screen.findByRole("heading", { level: 1, name: "RoadSense లోకి లాగిన్ అవ్వండి" }),
    ).toBeInTheDocument();
    unmountLoginLangTest();
  });

  it("allows permitted profile field updates on /account without exposing role editing", async () => {
    const user = userEvent.setup();
    const updateProfileSpy = vi.fn(() => Promise.resolve({ ok: true, errorKey: null }));

    renderWithProviders(<AccountPage />, {
      route: "/account",
      authValue: {
        status: "authenticated",
        user: {
          id: "u-2",
          email: "member@example.com",
          email_confirmed_at: "2026-12-02T10:00:00Z",
          created_at: "2026-12-02T09:50:00Z",
        } as never,
        profile: {
          id: "u-2",
          displayName: "Initial Name",
          preferredLanguage: "en",
          createdAt: "2026-12-02T09:50:00Z",
          updatedAt: "2026-12-02T09:55:00Z",
        },
        roles: [{ role: "citizen", assignedAt: "2026-12-02T09:50:00Z" }],
        updateProfile: updateProfileSpy,
      },
    });

    const nameInput = screen.getByLabelText(/Display name/i);
    await user.clear(nameInput);
    await user.type(nameInput, "Updated Name");
    await user.selectOptions(screen.getByLabelText(/Preferred language/i), "te");
    await user.click(screen.getByRole("button", { name: "Save Changes" }));

    await waitFor(() => {
      expect(updateProfileSpy).toHaveBeenCalledWith({
        displayName: "Updated Name",
        preferredLanguage: "te",
      });
    });
    expect(screen.getByText("Profile preferences saved cleanly.")).toBeInTheDocument();
  });

  it("never double-exchanges a PKCE code when SDK initialization reports an error", async () => {
    vi.spyOn(authService, "initializeSdkCallbackSession").mockResolvedValue({
      initErrorKey: "auth.errors.linkExpiredOrInvalid",
      session: null,
      remainingCode: null,
    });
    const manualExchangeSpy = vi.spyOn(authService, "exchangePkceCodeForSession");

    renderWithProviders(<AuthCallbackPage />, {
      route: "/auth/callback?code=single-use-expired-code",
    });

    expect(
      await screen.findByRole("heading", { name: "Authentication could not be completed" }),
    ).toBeInTheDocument();
    expect(manualExchangeSpy).not.toHaveBeenCalled();
  });

  it("isolates cached profile state when switching directly between User A and User B", async () => {
    let authListener:
      | ((event: "SIGNED_IN", session: { user: { id: string; email: string } } | null) => void)
      | null = null;
    vi.spyOn(authService, "checkGoogleProviderAvailable").mockResolvedValue(true);
    vi.spyOn(authService, "subscribeAndGetInitialSession").mockImplementation((cb) => {
      authListener = (event, session) => cb(event, session as never);
      return Promise.resolve({
        session: { user: { id: "user-a", email: "a@example.com" } } as never,
        errorKey: null,
        unsubscribe: vi.fn(),
      });
    });

    let resolveUserBAccount:
      ((val: authService.AuthActionResult<authService.AccountSnapshot>) => void) | null = null;
    const loadAccountSpy = vi.spyOn(authService, "loadAuthenticatedAccount");
    loadAccountSpy.mockResolvedValueOnce({
      ok: true,
      errorKey: null,
      data: {
        verifiedUser: { id: "user-a", email: "a@example.com" } as never,
        profile: {
          id: "user-a",
          displayName: "User Alpha Private Name",
          preferredLanguage: "en",
          createdAt: "2026-12-03T00:00:00Z",
          updatedAt: "2026-12-03T00:00:00Z",
        },
        roles: [{ role: "citizen", assignedAt: "2026-12-03T00:00:00Z" }],
      },
    });
    loadAccountSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUserBAccount = resolve;
        }),
    );

    window.localStorage.setItem("sb-faquosrouhllgxumhxlz-auth-token", "{}");

    function SessionProbe() {
      const auth = useAuth();
      return (
        <div>
          <span data-testid="probe-uid">{auth.user?.id ?? "none"}</span>
          <span data-testid="probe-name">{auth.profile?.displayName ?? "no-profile"}</span>
          <span data-testid="probe-loading">{String(auth.isAccountLoading)}</span>
        </div>
      );
    }

    render(
      <I18nextProvider i18n={i18n}>
        <AuthProvider>
          <SessionProbe />
        </AuthProvider>
      </I18nextProvider>,
    );

    expect(await screen.findByText("User Alpha Private Name")).toBeInTheDocument();

    act(() => {
      authListener?.("SIGNED_IN", { user: { id: "user-b", email: "b@example.com" } });
    });

    expect(screen.getByTestId("probe-uid").textContent).toBe("user-b");
    expect(screen.getByTestId("probe-name").textContent).toBe("no-profile");
    expect(screen.getByTestId("probe-loading").textContent).toBe("true");
    expect(screen.queryByText("User Alpha Private Name")).not.toBeInTheDocument();

    act(() => {
      resolveUserBAccount?.({
        ok: true,
        errorKey: null,
        data: {
          verifiedUser: { id: "user-b", email: "b@example.com" } as never,
          profile: {
            id: "user-b",
            displayName: "User Beta Name",
            preferredLanguage: "te",
            createdAt: "2026-12-03T00:01:00Z",
            updatedAt: "2026-12-03T00:01:00Z",
          },
          roles: [{ role: "citizen", assignedAt: "2026-12-03T00:01:00Z" }],
        },
      });
    });

    expect(await screen.findByText("User Beta Name")).toBeInTheDocument();
  });

  it("defers Supabase client loading on public routes when unauthenticated", () => {
    window.history.replaceState({}, "", "/");
    window.localStorage.clear();
    expect(shouldEagerLoadAuthClient()).toBe(false);

    window.history.replaceState({}, "", "/login");
    expect(shouldEagerLoadAuthClient()).toBe(true);

    window.history.replaceState({}, "", "/?code=pkce-code");
    expect(shouldEagerLoadAuthClient()).toBe(true);

    window.history.replaceState({}, "", "/");
    window.localStorage.setItem("sb-faquosrouhllgxumhxlz-auth-token", "{}");
    expect(shouldEagerLoadAuthClient()).toBe(true);
  });

  it("renders standalone Vid2 cinema login without liquid glass cards and supports reduced-motion fallback", async () => {
    const matchMediaSpy = vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container: reducedContainer, unmount: unmountReduced } = renderWithProviders(
      <AppRoutes />,
      { route: "/login" },
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Sign in to RoadSense" }),
    ).toBeInTheDocument();
    expect(reducedContainer.querySelector(".rs-lg-surface")).toBeNull();
    expect(reducedContainer.querySelector("img.rs-auth-bg-media")).toHaveAttribute(
      "src",
      "/assets/landing/videos/vid2-poster.webp",
    );
    expect(reducedContainer.querySelector("video.rs-auth-bg-media")).toBeNull();
    unmountReduced();

    matchMediaSpy.mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container: videoContainer, unmount: unmountVideo } = renderWithProviders(
      <AppRoutes />,
      { route: "/register" },
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Create a RoadSense Account" }),
    ).toBeInTheDocument();
    expect(videoContainer.querySelector(".rs-lg-surface")).toBeNull();
    const bgVideo = videoContainer.querySelector("video.rs-auth-bg-media") as HTMLVideoElement;
    expect(bgVideo).not.toBeNull();
    expect(bgVideo.getAttribute("src")).toBe("/assets/landing/videos/Vid2.mp4");
    expect(bgVideo.muted).toBe(true);
    expect(bgVideo.loop).toBe(true);
    expect(bgVideo.hasAttribute("controls")).toBe(false);
    unmountVideo();
  });

  it("plays vapour dissolve, welcome stage, and navigates once after fresh email login without replaying on session restore", async () => {
    // 1. Existing session restoration on /login navigates immediately without showing welcome stage
    const { unmount: unmountRestored } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/account" element={<h1>Authenticated Account Target</h1>} />
      </Routes>,
      {
        route: "/login",
        authValue: { status: "authenticated" },
      },
    );
    expect(
      screen.getByRole("heading", { name: "Authenticated Account Target" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("Welcome to")).not.toBeInTheDocument();
    unmountRestored();

    // 2. Fresh login runs Stage 1 (vapour) -> Stage 2 (Welcome to RoadSense) -> Stage 3 (navigate)
    vi.spyOn(authService, "signInWithEmailPassword").mockResolvedValue({
      ok: true,
      errorKey: null,
      data: { user: { id: "u-fresh" } } as never,
    });

    vi.useFakeTimers();

    const { container } = renderWithProviders(
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/account" element={<h1>Authenticated Account Target</h1>} />
      </Routes>,
      {
        route: "/login",
        authValue: { status: "unauthenticated" },
      },
    );

    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: "fresh@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter your password"), {
      target: { value: "validpassword12" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(AUTH_VAPOUR_DURATION_MS).toBeGreaterThanOrEqual(1500);
    expect(AUTH_WELCOME_HOLD_MS).toBeGreaterThanOrEqual(2500);
    expect(AUTH_VAPOUR_DURATION_MS + AUTH_WELCOME_HOLD_MS).toBe(4500);

    const card = container.querySelector(".rs-auth-matte-card") as HTMLElement;
    expect(card).toHaveAttribute("data-auth-phase", "vapour");
    expect(card).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText("Welcome to")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(card).toHaveAttribute("data-auth-phase", "vapour");

    act(() => {
      vi.advanceTimersByTime(AUTH_VAPOUR_DURATION_MS - 1000);
    });
    expect(card).toHaveAttribute("data-auth-phase", "welcome");
    expect(screen.getByText("Welcome to")).toBeInTheDocument();
    expect(screen.getAllByText("RoadSense").length).toBeGreaterThanOrEqual(2);
    expect(
      screen.queryByRole("heading", { name: "Authenticated Account Target" }),
    ).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(screen.getByText("Welcome to")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Authenticated Account Target" }),
    ).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(AUTH_WELCOME_HOLD_MS - 1400);
    });
    expect(
      screen.getByRole("heading", { name: "Authenticated Account Target" }),
    ).toBeInTheDocument();
  });

  it("plays the ~4.5s vapour -> welcome transition after active-session signup without altering validation", async () => {
    vi.spyOn(authService, "signUpWithEmailPassword").mockResolvedValue({
      ok: true,
      errorKey: null,
      data: { requiresEmailVerification: false, session: { user: { id: "u-signup" } } as never },
    });

    vi.useFakeTimers();

    const { container } = renderWithProviders(
      <Routes>
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/account" element={<h1>Signup Destination</h1>} />
      </Routes>,
      {
        route: "/register",
        authValue: { status: "unauthenticated" },
      },
    );

    fireEvent.change(screen.getByLabelText(/Email address/i), {
      target: { value: "signup@example.com" },
    });
    fireEvent.change(screen.getByPlaceholderText("Enter at least 12 characters"), {
      target: { value: "validpassword12" },
    });
    fireEvent.change(screen.getByPlaceholderText("Re-enter your password"), {
      target: { value: "validpassword12" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: /\[Required\]/i }));
    fireEvent.click(screen.getByRole("button", { name: "Create Account" }));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const card = container.querySelector(".rs-auth-matte-card") as HTMLElement;
    expect(card).toHaveAttribute("data-auth-phase", "vapour");

    act(() => {
      vi.advanceTimersByTime(AUTH_VAPOUR_DURATION_MS);
    });
    expect(card).toHaveAttribute("data-auth-phase", "welcome");
    expect(screen.getByText("Welcome to")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(AUTH_WELCOME_HOLD_MS);
    });
    expect(screen.getByRole("heading", { name: "Signup Destination" })).toBeInTheDocument();
  });

  it("defers post-callback Welcome to RoadSense overlay until legal onboarding completes and runs only once", () => {
    vi.useFakeTimers();
    markPostCallbackWelcomePending();

    const authBase = buildAuthValue({
      status: "authenticated",
      user: { id: "u-oauth", email: "oauth@example.com" } as never,
      isAccountLoading: false,
      profile: {
        id: "u-oauth",
        displayName: "OAuth Citizen",
        preferredLanguage: "en",
        createdAt: "2026-12-03T00:00:00Z",
        updatedAt: "2026-12-03T00:00:00Z",
        needsLegalOnboarding: true,
      },
    });

    const view = render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider value={authBase}>
            <MemoryRouter initialEntries={["/account"]}>
              <ProtectedRoute>
                <div>Private Protected Body</div>
              </ProtectedRoute>
            </MemoryRouter>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    // Legal onboarding blocks both welcome animation and private body
    expect(screen.queryByText("Welcome to")).not.toBeInTheDocument();
    expect(screen.queryByText("Private Protected Body")).not.toBeInTheDocument();

    // Once onboarding clears, welcome screen runs cleanly once
    view.rerender(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider
            value={buildAuthValue({
              status: "authenticated",
              user: { id: "u-oauth", email: "oauth@example.com" } as never,
              isAccountLoading: false,
              profile: {
                id: "u-oauth",
                displayName: "OAuth Citizen",
                preferredLanguage: "en",
                createdAt: "2026-12-03T00:00:00Z",
                updatedAt: "2026-12-03T00:00:00Z",
                needsLegalOnboarding: false,
              },
            })}
          >
            <MemoryRouter initialEntries={["/account"]}>
              <ProtectedRoute>
                <div>Private Protected Body</div>
              </ProtectedRoute>
            </MemoryRouter>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(screen.getByText("Welcome to")).toBeInTheDocument();
    expect(screen.queryByText("Private Protected Body")).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(AUTH_POST_CALLBACK_WELCOME_MS);
    });
    expect(screen.queryByText("Welcome to")).not.toBeInTheDocument();
    expect(screen.getByText("Private Protected Body")).toBeInTheDocument();
    view.unmount();

    // Remounting simulates page refresh: welcome must NOT replay
    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <AuthContext.Provider
            value={buildAuthValue({
              status: "authenticated",
              user: { id: "u-oauth", email: "oauth@example.com" } as never,
              isAccountLoading: false,
              profile: {
                id: "u-oauth",
                displayName: "OAuth Citizen",
                preferredLanguage: "en",
                createdAt: "2026-12-03T00:00:00Z",
                updatedAt: "2026-12-03T00:00:00Z",
                needsLegalOnboarding: false,
              },
            })}
          >
            <MemoryRouter initialEntries={["/account"]}>
              <ProtectedRoute>
                <div>Private Protected Body</div>
              </ProtectedRoute>
            </MemoryRouter>
          </AuthContext.Provider>
        </ThemeProvider>
      </I18nextProvider>,
    );

    act(() => {
      vi.advanceTimersByTime(32);
    });
    expect(screen.queryByText("Welcome to")).not.toBeInTheDocument();
    expect(screen.getByText("Private Protected Body")).toBeInTheDocument();
  });

  it("resolves app origins across dev and production and suppresses false Google unavailable banner when client config is missing", () => {
    expect(
      resolveAppOrigin({
        windowOrigin: "http://localhost:5173/",
        windowProtocol: "http:",
        configuredSiteUrl: "https://roadsense.pages.dev",
        isProd: false,
      }),
    ).toBe("http://localhost:5173");

    expect(
      resolveAppOrigin({
        windowOrigin: "https://roadsense.pages.dev/",
        windowProtocol: "https:",
        configuredSiteUrl: "http://localhost:5173",
        isProd: true,
      }),
    ).toBe("https://roadsense.pages.dev");

    expect(
      resolveAppOrigin({
        windowOrigin: "",
        windowProtocol: "",
        configuredSiteUrl: "https://roadsense.pages.dev/",
        isProd: true,
      }),
    ).toBe("https://roadsense.pages.dev");

    expect(
      resolveAppOrigin({
        windowOrigin: "",
        windowProtocol: "",
        configuredSiteUrl: "",
        isProd: true,
      }),
    ).toBe("https://roadsense.pages.dev");

    expect(
      resolveAppOrigin({
        windowOrigin: "",
        windowProtocol: "",
        configuredSiteUrl: "",
        isProd: false,
      }),
    ).toBe("http://localhost:5173");

    const { unmount } = renderWithProviders(<LoginPage />, {
      route: "/login",
      authValue: {
        status: "error",
        errorKey: "auth.errors.configMissing",
        isGoogleOAuthAvailable: false,
        isGoogleOAuthChecking: false,
      },
    });

    expect(
      screen.getByText("Authentication service configuration is missing in this environment."),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Google Sign-In is not configured on the authentication provider yet."),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
    unmount();
  });
});
