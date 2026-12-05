import { STORAGE_KEYS } from "@/config/constants";
import { readStorageItem, writeStorageItem } from "@/lib/storage";
import type { ResolvedTheme, ThemePreference } from "@/types/theme";

const DARK_MEDIA_QUERY = "(prefers-color-scheme: dark)";

export function isThemePreference(value: string | null): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function getStoredThemePreference(): ThemePreference {
  const stored = readStorageItem(STORAGE_KEYS.theme);
  return isThemePreference(stored) ? stored : "system";
}

export function persistThemePreference(preference: ThemePreference): void {
  writeStorageItem(STORAGE_KEYS.theme, preference);
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia(DARK_MEDIA_QUERY).matches ? "dark" : "light";
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system" ? getSystemTheme() : preference;
}

export function applyThemeToDocument(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    const isDark = resolved === "dark";
    const themeChanged = root.classList.contains("dark") !== isDark;

    const updateRoot = () => {
      root.classList.toggle("dark", isDark);
      root.style.colorScheme = resolved;
      root.dataset.themePreference = preference;
    };

    if (themeChanged && document.head && document.body && typeof window !== "undefined") {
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

export function subscribeToSystemTheme(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }

  const mediaQuery = window.matchMedia(DARK_MEDIA_QUERY);
  const handleChange = () => {
    onChange();
  };

  if (typeof mediaQuery.addEventListener === "function") {
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }

  return () => {};
}
