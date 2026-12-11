import { render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { AppRoutes } from "@/app/router";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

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
    ensureAuthClientReady: () => Promise.resolve(),
    setPendingVerificationEmail: () => {},
    enterPasswordRecovery: () => {},
    clearPasswordRecovery: () => {},
    refreshAccount: () => Promise.resolve(),
    updateProfile: () => Promise.resolve({ ok: true, errorKey: null }),
    signOut: () => Promise.resolve({ ok: true, errorKey: null }),
    retryAuthInitialization: () => {},
    ...overrides,
  };
}

function renderAtRoute(route: string, authValue?: Partial<AuthContextValue>) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={buildAuthValue(authValue)}>
          <MemoryRouter initialEntries={[route]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Public Overview HomePage, Liquid Glass Landing Gate, and Recovery", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  it("renders the standalone liquid glass landing page for unauthenticated visitors without dashboard chrome", async () => {
    renderAtRoute("/", { status: "unauthenticated" });

    expect(
      await screen.findByRole(
        "heading",
        { level: 1, name: "Every road matters." },
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();

    const banner = screen.getByRole("banner");
    const main = screen.getByRole("main");
    const contentinfo = screen.getByRole("contentinfo");

    expect(banner).toBeInTheDocument();
    expect(main).toBeInTheDocument();
    expect(contentinfo).toBeInTheDocument();

    expect(within(banner).getByRole("link", { name: "RoadSense" })).toHaveAttribute("href", "/");
    expect(within(banner).getByRole("link", { name: "About" })).toHaveAttribute(
      "href",
      "#chapter-about",
    );
    expect(within(banner).getByRole("link", { name: "How It Works" })).toHaveAttribute(
      "href",
      "#chapter-how-it-works",
    );
    expect(within(banner).getByRole("link", { name: "Explore Map" })).toHaveAttribute(
      "href",
      "#landing-map-preview",
    );

    const accountNav = within(banner).getByRole("navigation", { name: "Account navigation" });
    expect(within(accountNav).getByRole("link", { name: "Sign In" })).toHaveAttribute(
      "href",
      "/login",
    );
    expect(within(accountNav).getByRole("link", { name: "Create Account" })).toHaveAttribute(
      "href",
      "/register",
    );

    // Dashboard sidebar and Ink Bleed theme switcher must not appear on the unauthenticated landing page.
    expect(
      screen.queryByRole("navigation", { name: "Platform navigation sidebar" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to light mode" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch to dark mode" })).not.toBeInTheDocument();

    expect(within(main).getByText("CHAPTER 01 : INTRODUCTION")).toBeInTheDocument();
    expect(
      within(main).getByRole("heading", { level: 2, name: "Make the unseen visible." }),
    ).toBeInTheDocument();
    expect(
      within(main).getByRole("heading", { level: 2, name: "See it. Report it." }),
    ).toBeInTheDocument();
    expect(within(main).getByText("Report a hazard")).toBeInTheDocument();
    expect(within(main).getByText("Verify together")).toBeInTheDocument();
    expect(within(main).getByText("Track repairs")).toBeInTheDocument();
    expect(
      within(main).getByRole("heading", { level: 2, name: "Better roads begin with us." }),
    ).toBeInTheDocument();
    expect(within(main).getByText(/Pre-launch status:/i)).toBeInTheDocument();
    expect(
      within(contentinfo).getByText(/Not affiliated with or endorsed by any government authority/i),
    ).toBeInTheDocument();
  });

  it("renders loading indicator without flashing landing or dashboard while auth initializes", () => {
    renderAtRoute("/", { status: "initializing" });

    expect(screen.getByRole("status")).toBeInTheDocument();
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { level: 1, name: "Every road matters." }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", {
        level: 1,
        name: "Report road hazards. Track verified repairs.",
      }),
    ).not.toBeInTheDocument();
  });

  it("renders required overview dashboard copy, landmarks, workflow steps, and safety disclaimers for authenticated users", () => {
    renderAtRoute("/", {
      status: "authenticated",
      profile: {
        id: "u-home-1",
        displayName: "Ananya",
        preferredLanguage: "en",
        preferredTheme: "dark",
        legalAcceptedAt: "2026-12-02T10:00:00Z",
        legalAcceptedVersion: "v1",
      } as never,
      user: {
        id: "u-home-1",
        email: "citizen@example.com",
        email_confirmed_at: "2026-12-02T10:00:00Z",
        created_at: "2026-12-02T09:50:00Z",
      } as never,
    });

    const banner = screen.getByRole("banner");
    expect(banner).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();

    expect(within(banner).getByRole("link", { name: "RoadSense" })).toHaveAttribute("href", "/");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Welcome back, Ananya",
      }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Submit road hazard photographs/i)).toBeInTheDocument();
    expect(screen.queryByText("India Civic Platform (Pre-Launch)")).not.toBeInTheDocument();
    expect(
      screen.getByText("All of India (initial field testing began in Nellore, Andhra Pradesh)"),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("main"))
        .getAllByRole("link", { name: "Open Hazard Map" })
        .some((link) => link.getAttribute("href") === "/map"),
    ).toBe(true);
    expect(
      within(screen.getByRole("main"))
        .getAllByRole("link", { name: "Report Hazard" })
        .some((link) => link.getAttribute("href") === "/report"),
    ).toBe(true);
    expect(screen.getByText("No reports submitted from this account yet")).toBeInTheDocument();
    expect(
      screen.getByText("The absence of reports does not mean a road is safe."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Single submitted reports are not proof of road conditions or truthfulness.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText("RoadSense does not guarantee government action.")).toBeInTheDocument();
    expect(screen.getByText("RoadSense is not an emergency response service.")).toBeInTheDocument();
    expect(
      screen.getByText("Report a road hazard with a photograph and location."),
    ).toBeInTheDocument();
  });

  it("renders a localized NotFoundPage with recovery links for unknown routes", async () => {
    renderAtRoute("/nonexistent-route");

    const main = await screen.findByRole("main");
    expect(
      await within(main).findByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeInTheDocument();
    expect(within(main).getByRole("link", { name: "Return to Overview" })).toHaveAttribute(
      "href",
      "/",
    );
    expect(within(main).getByRole("link", { name: "About RoadSense" })).toHaveAttribute(
      "href",
      "/about",
    );
    expect(within(main).getByRole("link", { name: "Reporting Guide" })).toHaveAttribute(
      "href",
      "/guide",
    );
  });
});
