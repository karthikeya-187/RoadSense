import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import { DEFAULT_LANGUAGE, STORAGE_KEYS, SUPPORTED_LANGUAGES } from "@/config/constants";
import enCommon from "@/i18n/locales/en/common.json";
import teCommon from "@/i18n/locales/te/common.json";
import { readStorageItem, writeStorageItem } from "@/lib/storage";
import type { SupportedLanguage } from "@/types/i18n";

export const resources = {
  en: {
    common: enCommon,
  },
  te: {
    common: teCommon,
  },
} as const;

export function isSupportedLanguage(value: string | null | undefined): value is SupportedLanguage {
  return SUPPORTED_LANGUAGES.some((lang) => lang === value);
}

export function getInitialLanguage(): SupportedLanguage {
  if (typeof window === "undefined") {
    return DEFAULT_LANGUAGE;
  }
  const stored = readStorageItem(STORAGE_KEYS.language);
  return isSupportedLanguage(stored) ? stored : DEFAULT_LANGUAGE;
}

export function syncDocumentLanguage(language: SupportedLanguage): void {
  if (typeof document !== "undefined") {
    document.documentElement.lang = language;
  }
}

const initialLanguage = getInitialLanguage();
syncDocumentLanguage(initialLanguage);

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLanguage,
  fallbackLng: DEFAULT_LANGUAGE,
  defaultNS: "common",
  ns: ["common"],
  supportedLngs: [...SUPPORTED_LANGUAGES],
  interpolation: {
    escapeValue: false,
  },
});

i18n.on("languageChanged", (nextLanguage) => {
  const resolved: SupportedLanguage = isSupportedLanguage(nextLanguage)
    ? nextLanguage
    : DEFAULT_LANGUAGE;
  syncDocumentLanguage(resolved);
  if (typeof window !== "undefined") {
    writeStorageItem(STORAGE_KEYS.language, resolved);
  }
});

export default i18n;
