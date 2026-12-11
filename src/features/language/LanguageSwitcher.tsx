import { Languages } from "lucide-react";
import { useId, type ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "@/components/ui/Select";
import { useLanguage } from "@/hooks/useLanguage";
import { isSupportedLanguage } from "@/i18n";

export function LanguageSwitcher() {
  const { t } = useTranslation("common");
  const { language, setLanguage } = useLanguage();
  const selectId = useId();

  const handleChange = (event: ChangeEvent<HTMLSelectElement>) => {
    const nextValue = event.target.value;
    if (isSupportedLanguage(nextValue)) {
      void setLanguage(nextValue);
    }
  };

  return (
    <div className="flex items-center gap-1.5 sm:gap-2">
      <label
        htmlFor={selectId}
        className="inline-flex items-center gap-1.5 text-xs font-medium text-muted"
      >
        <Languages className="hidden h-4 w-4 text-accent min-[390px]:block" aria-hidden="true" />
        <span className="sr-only sm:not-sr-only">{t("controls.languageLabel")}</span>
      </label>
      <Select
        id={selectId}
        value={language}
        onChange={handleChange}
        containerClassName="min-w-0 sm:min-w-28"
        className="min-h-9 w-auto py-1.5 pr-6 pl-2 text-xs font-medium sm:w-full sm:pr-8 sm:pl-2.5"
        options={[
          { value: "en", label: t("controls.languageEnglish") },
          { value: "te", label: t("controls.languageTelugu") },
        ]}
      />
    </div>
  );
}
