import { STORAGE_KEYS } from "@/config/constants";
import { readStorageItem, writeStorageItem } from "@/lib/storage";
import type { ResolvedTheme, ThemePreference } from "@/types/theme";

const THEME_META_COLOR: Record<ResolvedTheme, string> = {
  dark: "#0b0b0f",
  light: "#142E4C",
};

export function isThemePreference(value: string | null): value is ThemePreference {
  return value === "light" || value === "dark";
}

export function getStoredThemePreference(): ThemePreference {
  const stored = readStorageItem(STORAGE_KEYS.theme);
  return isThemePreference(stored) ? stored : "dark";
}

export function persistThemePreference(preference: ThemePreference): void {
  writeStorageItem(STORAGE_KEYS.theme, preference);
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference;
}

export interface ApplyThemeOptions {
  /** Skip the temporary transition-suppressing stylesheet (e.g. during CSS cross-fade). */
  skipTransitionSuppression?: boolean;
}

export function applyThemeToDocument(
  preference: ThemePreference,
  options?: ApplyThemeOptions,
): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const isDark = resolved === "dark";
    const themeChanged =
      root.classList.contains("dark") !== isDark || root.dataset.theme !== resolved;

    const updateRoot = () => {
      root.classList.toggle("dark", isDark);
      root.style.colorScheme = resolved;
      root.dataset.theme = resolved;
      root.dataset.themePreference = resolved;
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        metaTheme.setAttribute("content", THEME_META_COLOR[resolved]);
      }
    };

    const suppress = !options?.skipTransitionSuppression;
    if (
      suppress &&
      themeChanged &&
      !root.classList.contains("theme-fade") &&
      document.head &&
      document.body &&
      typeof window !== "undefined"
    ) {
      const style = document.createElement("style");
      style.appendChild(
        document.createTextNode(
          "*,*::before,*::after{-webkit-transition:none!important;transition:none!important}",
        ),
      );
      document.head.appendChild(style);
      updateRoot();
      void window.getComputedStyle(document.body).opacity;
      window.setTimeout(() => {
        style.remove();
      }, 1);
    } else {
      updateRoot();
    }
  }
  return resolved;
}
