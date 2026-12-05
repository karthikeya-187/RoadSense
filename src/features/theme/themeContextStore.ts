import { createContext } from "react";
import type { ResolvedTheme, ThemePreference } from "@/types/theme";

export interface ThemeContextValue {
  preference: ThemePreference;
  resolvedTheme: ResolvedTheme;
  setPreference: (nextPreference: ThemePreference) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);
