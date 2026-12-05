import { useContext } from "react";
import { ThemeContext, type ThemeContextValue } from "@/features/theme/themeContextStore";

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (context === null) {
    throw new Error("useTheme must be used within a ThemeProvider.");
  }
  return context;
}
