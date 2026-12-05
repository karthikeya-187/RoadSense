import { Monitor, Moon, Sun, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/Button";
import { useTheme } from "@/hooks/useTheme";
import { cn } from "@/lib/cn";
import type { ThemePreference } from "@/types/theme";

interface ThemeOption {
  value: ThemePreference;
  labelKey: "controls.themeLight" | "controls.themeDark" | "controls.themeSystem";
  Icon: LucideIcon;
}

const THEME_OPTIONS: readonly ThemeOption[] = [
  { value: "light", labelKey: "controls.themeLight", Icon: Sun },
  { value: "dark", labelKey: "controls.themeDark", Icon: Moon },
  { value: "system", labelKey: "controls.themeSystem", Icon: Monitor },
];

export function ThemeSwitcher() {
  const { t } = useTranslation("common");
  const { preference, setPreference } = useTheme();

  return (
    <div
      role="group"
      aria-label={t("controls.themeLabel")}
      className="inline-flex flex-wrap items-center gap-1 rounded-[6px] border border-border bg-subtle p-1"
    >
      {THEME_OPTIONS.map(({ value, labelKey, Icon }) => {
        const isActive = preference === value;
        return (
          <Button
            key={value}
            type="button"
            variant={isActive ? "primary" : "ghost"}
            size="sm"
            aria-pressed={isActive}
            onClick={() => setPreference(value)}
            className={cn(
              "min-h-8 px-2.5 py-1 text-xs font-medium",
              !isActive && "text-muted hover:text-foreground",
            )}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t(labelKey)}</span>
          </Button>
        );
      })}
    </div>
  );
}
