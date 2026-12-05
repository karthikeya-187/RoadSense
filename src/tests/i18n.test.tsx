import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { AppRoutes } from "@/app/router";
import { STORAGE_KEYS } from "@/config/constants";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";
import enCommon from "@/i18n/locales/en/common.json";
import teCommon from "@/i18n/locales/te/common.json";

function collectLeafEntries(record: Record<string, unknown>, prefix = ""): Array<[string, string]> {
  const entries: Array<[string, string]> = [];
  for (const [key, value] of Object.entries(record)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === "string") {
      entries.push([path, value]);
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      entries.push(...collectLeafEntries(value as Record<string, unknown>, path));
    }
  }
  return entries;
}

describe("Internationalization (English and Telugu)", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  it("maintains full key parity and prohibits em dashes in both locale files", () => {
    const enLeaves = collectLeafEntries(enCommon);
    const teLeaves = collectLeafEntries(teCommon);

    expect(enLeaves.map(([key]) => key)).toEqual(teLeaves.map(([key]) => key));

    for (const [key, value] of [...enLeaves, ...teLeaves]) {
      expect(value.trim().length, `Translation key "${key}" must not be empty`).toBeGreaterThan(0);
      expect(value, `Translation key "${key}" must not contain em dashes`).not.toContain("—");
    }
  });

  it("switches between English and Telugu, updates html[lang], and persists selection", async () => {
    const user = userEvent.setup();

    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/"]}>
            <AppRoutes />
          </MemoryRouter>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(document.documentElement.lang).toBe("en");
    const languageSelect = screen.getByLabelText("Language");
    await user.selectOptions(languageSelect, "te");

    expect(document.documentElement.lang).toBe("te");
    expect(window.localStorage.getItem(STORAGE_KEYS.language)).toBe("te");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "రహదారి ప్రమాదాలను నివేదించండి. ధృవీకరించిన మరమ్మతులను అనుసరించండి.",
      }),
    ).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText("భాష"), "en");
    expect(document.documentElement.lang).toBe("en");
    expect(window.localStorage.getItem(STORAGE_KEYS.language)).toBe("en");
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Report road hazards. Track verified repairs.",
      }),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\{\{.+?\}\}/);
  });
});
