import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { AppRoutes } from "@/app/router";
import { STORAGE_KEYS } from "@/config/constants";
import { AuthContext, type AuthContextValue } from "@/features/auth/context/authContextStore";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

const guestAuthValue: AuthContextValue = {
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
};

function renderApp(initialRoute = "/") {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <AuthContext.Provider value={guestAuthValue}>
          <MemoryRouter initialEntries={[initialRoute]}>
            <AppRoutes />
          </MemoryRouter>
        </AuthContext.Provider>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Phase 2 Application Layout, Navigation, Pages, and Accessibility", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    await i18n.changeLanguage("en");
  });

  it("renders desktop primary navigation links and marks unavailable modules non-interactive", () => {
    renderApp("/");

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    const overviewLink = within(primaryNav).getByRole("link", { name: "Overview" });
    const aboutLink = within(primaryNav).getByRole("link", { name: "About RoadSense" });
    const guideLink = within(primaryNav).getByRole("link", { name: "Reporting Guide" });
    const mapLink = within(primaryNav).getByRole("link", { name: "Hazard Map" });
    const reportLink = within(primaryNav).getByRole("link", { name: "Report Hazard" });
    const repairsLink = within(primaryNav).getByRole("link", { name: "Repair Tracking" });
    const analyticsLink = within(primaryNav).getByRole("link", { name: "Analytics" });

    expect(overviewLink).toHaveAttribute("aria-current", "page");
    expect(aboutLink).not.toHaveAttribute("aria-current");
    expect(guideLink).not.toHaveAttribute("aria-current");
    expect(mapLink).toHaveAttribute("href", "/map");
    expect(reportLink).toHaveAttribute("href", "/report");
    expect(repairsLink).toHaveAttribute("href", "/repairs");
    expect(analyticsLink).toHaveAttribute("href", "/analytics");

    expect(screen.queryByRole("link", { name: /Moderation|Admin/i })).not.toBeInTheDocument();
  });

  it("navigates between Overview, About, and Reporting Guide while updating active states and page titles", async () => {
    const user = userEvent.setup();
    renderApp("/");

    expect(document.title).toBe("RoadSense | Report road hazards. Track verified repairs.");

    const primaryNav = screen.getByRole("navigation", { name: "Primary navigation" });
    await user.click(within(primaryNav).getByRole("link", { name: "About RoadSense" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "About RoadSense" }, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(document.title).toBe("About RoadSense | RoadSense");
    expect(within(primaryNav).getByRole("link", { name: "About RoadSense" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(
      screen.getByText(/not operated by, endorsed by, affiliated with, or officially recognized/i),
    ).toBeInTheDocument();

    await user.click(within(primaryNav).getByRole("link", { name: "Reporting Guide" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "Reporting Guide" }, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Reporting Guide | RoadSense");
    expect(within(primaryNav).getByRole("link", { name: "Reporting Guide" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByText("Potholes")).toBeInTheDocument();
    expect(screen.getByText("Road Cracks")).toBeInTheDocument();
    expect(screen.getByText("Damaged Dividers")).toBeInTheDocument();
    expect(screen.getByText("Damaged or Missing Road Signs")).toBeInTheDocument();
    expect(screen.getByText(/Never enter moving traffic/i)).toBeInTheDocument();
  });

  it("renders public legal pages directly and returns 404 for removed /admin routes", async () => {
    const privacyRender = renderApp("/privacy");
    expect(
      await screen.findByRole("heading", { level: 1, name: "RoadSense Privacy Policy" }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Privacy Policy | RoadSense");
    privacyRender.unmount();

    const termsRender = renderApp("/terms");
    expect(
      await screen.findByRole("heading", { level: 1, name: "RoadSense Terms and Conditions" }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Terms and Conditions | RoadSense");
    termsRender.unmount();

    const guidelinesRender = renderApp("/community-guidelines");
    expect(
      await screen.findByRole("heading", { level: 1, name: "RoadSense Community Guidelines" }),
    ).toBeInTheDocument();
    expect(document.title).toBe("Community Guidelines | RoadSense");
    guidelinesRender.unmount();

    const adminRender = renderApp("/admin");
    expect(
      await screen.findByRole("heading", { level: 1, name: "Page not found" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /Moderation|Admin/i })).not.toBeInTheDocument();
    adminRender.unmount();
  });

  it("opens mobile drawer, closes on Escape restoring focus, and navigates on item click", async () => {
    const user = userEvent.setup();
    renderApp("/");

    const menuButton = screen.getByRole("button", { name: "Open navigation menu" });
    await user.click(menuButton);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(menuButton).toHaveFocus();

    await user.click(menuButton);
    const reopenedDialog = screen.getByRole("dialog");
    const mobileAboutLink = within(reopenedDialog).getByRole("link", { name: "About RoadSense" });
    await user.click(mobileAboutLink);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", { level: 1, name: "About RoadSense" }),
    ).toBeInTheDocument();
  });

  it("preserves language and theme preferences across page navigation", async () => {
    const user = userEvent.setup();
    renderApp("/");

    await user.click(screen.getByRole("button", { name: "Dark" }));
    await user.selectOptions(screen.getByLabelText("Language"), "te");

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.lang).toBe("te");

    const primaryNav = screen.getByRole("navigation", { name: "ప్రధాన నావిగేషన్" });
    await user.click(within(primaryNav).getByRole("link", { name: "నివేదన మార్గదర్శి" }));

    expect(
      await screen.findByRole("heading", { level: 1, name: "నివేదన మార్గదర్శి" }),
    ).toBeInTheDocument();
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.lang).toBe("te");
    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("dark");
    expect(window.localStorage.getItem(STORAGE_KEYS.language)).toBe("te");
    expect(document.title).toBe("నివేదన మార్గదర్శి | RoadSense");
  });
});
