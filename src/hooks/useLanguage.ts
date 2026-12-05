import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_LANGUAGE } from "@/config/constants";
import { isSupportedLanguage } from "@/i18n";
import type { SupportedLanguage } from "@/types/i18n";

export interface UseLanguageResult {
  language: SupportedLanguage;
  setLanguage: (nextLanguage: SupportedLanguage) => Promise<void>;
}

export function useLanguage(): UseLanguageResult {
  const { i18n } = useTranslation("common");
  const current = i18n.resolvedLanguage ?? i18n.language;
  const language: SupportedLanguage = isSupportedLanguage(current) ? current : DEFAULT_LANGUAGE;

  const setLanguage = useCallback(
    async (nextLanguage: SupportedLanguage) => {
      await i18n.changeLanguage(nextLanguage);
    },
    [i18n],
  );

  return { language, setLanguage };
}
