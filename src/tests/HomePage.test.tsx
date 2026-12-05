import { render, screen, within } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { AppRoutes } from "@/app/router";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

function renderAtRoute(route: string) {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[route]}>
          <AppRoutes />
        </MemoryRouter>
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Public Overview HomePage and Recovery", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  it("renders required overview copy, landmarks, workflow steps, and safety disclaimers without fake data", () => {
    renderAtRoute("/");

    const banner = screen.getByRole("banner");
    expect(banner).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();

    expect(within(banner).getByRole("link", { name: "RoadSense" })).toHaveAttribute("href", "/");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Report road hazards. Track verified repairs.",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "RoadSense is a crowdsourced road hazard reporting and repair verification platform that uses geospatial matching, image fingerprinting, community evidence, and rule-based verification to help identify and track road infrastructure problems.",
      ),
    ).toBeInTheDocument();

    expect(screen.getByText("Nellore Citizen Pilot (Pre-Launch)")).toBeInTheDocument();
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Open Hazard Map" }),
    ).toHaveAttribute("href", "/map");
    expect(
      within(screen.getByRole("main")).getByRole("link", { name: "Report Hazard" }),
    ).toHaveAttribute("href", "/report");
    expect(
      screen.getByText("The absence of reports does not mean a road is safe."),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Single submitted reports are not proof of authenticity."),
    ).toBeInTheDocument();
    expect(screen.getByText("RoadSense does not guarantee government action.")).toBeInTheDocument();
    expect(screen.getByText("RoadSense is not an emergency response service.")).toBeInTheDocument();
    expect(
      screen.getByText("Report a road hazard with a photograph and location."),
    ).toBeInTheDocument();
  });

  it("renders a localized NotFoundPage with recovery links for unknown routes", () => {
    renderAtRoute("/nonexistent-route");

    const main = screen.getByRole("main");
    expect(
      within(main).getByRole("heading", { level: 1, name: "Page not found" }),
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
