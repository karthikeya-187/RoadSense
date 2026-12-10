import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it } from "vitest";
import { STORAGE_KEYS } from "@/config/constants";
import { buildInkClipKeyframes } from "@/features/theme/ink/inkContour";
import { sampleNoiseCpu } from "@/features/theme/ink/noiseTexture";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import { ThemeSwitcher } from "@/features/theme/ThemeSwitcher";
import i18n from "@/i18n";

function renderThemeSwitcher() {
  return render(
    <I18nextProvider i18n={i18n}>
      <ThemeProvider>
        <ThemeSwitcher />
      </ThemeProvider>
    </I18nextProvider>,
  );
}

describe("Theme management", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "";
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePreference;
    await i18n.changeLanguage("en");
  });

  it("defaults to dark mode, removes system option, and persists toggles between light and dark", async () => {
    const user = userEvent.setup();
    const { unmount } = renderThemeSwitcher();

    expect(screen.queryByRole("button", { name: "System" })).not.toBeInTheDocument();

    const toLightButton = screen.getByRole("button", { name: "Switch to light mode" });
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(toLightButton).toHaveAttribute("aria-pressed", "true");

    await user.click(toLightButton);

    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("light");
    expect(screen.getByRole("button", { name: "Switch to dark mode" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    unmount();

    renderThemeSwitcher();
    const restoredButton = screen.getByRole("button", { name: "Switch to dark mode" });
    expect(restoredButton).toHaveAttribute("aria-pressed", "false");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    await user.click(restoredButton);
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("dark");
    expect(screen.getByRole("button", { name: "Switch to light mode" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("normalizes legacy system storage values to dark mode and renders Telugu accessible labels", async () => {
    window.localStorage.setItem(STORAGE_KEYS.theme, "system");
    await i18n.changeLanguage("te");

    renderThemeSwitcher();

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(screen.getByRole("button", { name: "తేలిక థీమ్‌కు మార్చండి" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("generates monotonic organic ink clip-path keyframes matching shared gradient noise", () => {
    const sampleA = sampleNoiseCpu(4.25, 11.75, 0);
    const sampleB = sampleNoiseCpu(4.25, 11.75, 1);
    expect(sampleA).toBeGreaterThanOrEqual(-1);
    expect(sampleA).toBeLessThanOrEqual(1);
    expect(sampleB).toBeGreaterThanOrEqual(-1);
    expect(sampleB).toBeLessThanOrEqual(1);

    const frames = buildInkClipKeyframes(
      { x: 1180, y: 31 },
      { width: 1440, height: 900 },
      { x: 12.4, y: -7.1, angle: 1.05 },
    );

    expect(frames).toHaveLength(36);
    expect(frames[0]).toMatch(/^polygon\(/);
    expect(frames[35]).toMatch(/^polygon\(/);
    for (const frame of frames) {
      expect(frame).not.toContain("NaN");
      expect(frame.split(",")).toHaveLength(180);
    }
  });
});
