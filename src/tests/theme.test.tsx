import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STORAGE_KEYS } from "@/config/constants";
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
    await i18n.changeLanguage("en");
  });

  it("switches between light, dark, and system modes and persists preference", async () => {
    const user = userEvent.setup();
    const { unmount } = renderThemeSwitcher();

    const darkButton = screen.getByRole("button", { name: "Dark" });
    await user.click(darkButton);

    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("dark");
    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("dark");
    expect(darkButton).toHaveAttribute("aria-pressed", "true");

    unmount();

    renderThemeSwitcher();
    expect(screen.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");
    expect(document.documentElement.classList.contains("dark")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Light" }));
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.style.colorScheme).toBe("light");
    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("light");
  });

  it("applies OS dark preference when set to system", async () => {
    const user = userEvent.setup();
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query.includes("dark"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    renderThemeSwitcher();
    await user.click(screen.getByRole("button", { name: "System" }));

    expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe("system");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });
});
