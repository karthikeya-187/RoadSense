// Adapted from Ink Bleed (Copyright (c) 2026 Codemure, MIT License).
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { InkTransition } from "@/features/theme/ink/inkTransition";
import { useTheme } from "@/hooks/useTheme";

export function ThemeSwitcher() {
  const { t } = useTranslation("common");
  const { resolvedTheme, setPreference } = useTheme();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const inkRef = useRef<InkTransition | null>(null);
  const setPreferenceRef = useRef(setPreference);

  useEffect(() => {
    setPreferenceRef.current = setPreference;
  }, [setPreference]);

  useEffect(() => {
    const button = buttonRef.current;
    if (!button) {
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.className = "rs-ink-overlay";
    canvas.setAttribute("aria-hidden", "true");
    document.body.append(canvas);

    const initialTheme = document.documentElement.classList.contains("dark") ? "dark" : "light";
    const ink = new InkTransition(canvas, button, initialTheme, (nextTheme) => {
      setPreferenceRef.current(nextTheme);
    });
    inkRef.current = ink;

    return () => {
      ink.destroy();
      inkRef.current = null;
    };
  }, []);

  useEffect(() => {
    inkRef.current?.syncTheme(resolvedTheme);
  }, [resolvedTheme]);

  const isDark = resolvedTheme === "dark";
  const actionLabel = isDark ? t("controls.themeSwitchToLight") : t("controls.themeSwitchToDark");

  return (
    <button
      ref={buttonRef}
      type="button"
      className="rs-theme-toggle"
      aria-label={actionLabel}
      aria-pressed={isDark}
      title={actionLabel}
      onClick={(event) => {
        // detail === 0 means a keyboard-activated click (Enter/Space): spread from the toggle center.
        inkRef.current?.toggle(
          event.detail === 0 ? undefined : { x: event.clientX, y: event.clientY },
        );
      }}
    >
      <svg
        className="rs-theme-toggle__icon"
        viewBox="0 0 24 24"
        width="20"
        height="20"
        aria-hidden="true"
      >
        <path className="rs-theme-toggle__body" d="M12 7a5 5 0 1 1 0 10a5 5 0 1 1 0-10z" />
        <g className="rs-theme-toggle__rays">
          <line x1="12" y1="1.5" x2="12" y2="3.5" />
          <line x1="12" y1="20.5" x2="12" y2="22.5" />
          <line x1="1.5" y1="12" x2="3.5" y2="12" />
          <line x1="20.5" y1="12" x2="22.5" y2="12" />
          <line x1="4.58" y1="4.58" x2="6" y2="6" />
          <line x1="18" y1="18" x2="19.42" y2="19.42" />
          <line x1="4.58" y1="19.42" x2="6" y2="18" />
          <line x1="18" y1="6" x2="19.42" y2="4.58" />
        </g>
      </svg>
    </button>
  );
}
