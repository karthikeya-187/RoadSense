import { Eye, EyeOff } from "lucide-react";
import { useId, useState, type InputHTMLAttributes } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/cn";

export interface PasswordInputFieldProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "type"
> {
  label: string;
  hint?: string;
  error?: string;
  containerClassName?: string;
}

export function PasswordInputField({
  id,
  label,
  hint,
  error,
  className,
  containerClassName,
  required,
  ...props
}: PasswordInputFieldProps) {
  const { t } = useTranslation("common");
  const [visible, setVisible] = useState(false);
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy =
    [errorId, hintId].filter((value): value is string => Boolean(value)).join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", containerClassName)}>
      <label htmlFor={inputId} className="text-sm font-medium text-foreground">
        {label}
        {required ? (
          <span className="ml-1 text-hazard-text" aria-hidden="true">
            *
          </span>
        ) : null}
      </label>

      <div className="relative">
        <input
          id={inputId}
          type={visible ? "text" : "password"}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            "min-h-10 w-full rounded-[6px] border bg-card py-2 pr-11 pl-3 text-sm text-foreground placeholder:text-muted transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50",
            error
              ? "border-hazard focus-visible:outline-hazard"
              : "border-border-strong hover:border-muted",
            className,
          )}
          {...props}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          aria-label={visible ? t("auth.common.hidePassword") : t("auth.common.showPassword")}
          aria-pressed={visible}
          className="absolute top-1/2 right-1.5 inline-flex min-h-8 min-w-8 -translate-y-1/2 items-center justify-center rounded-[4px] text-muted transition-colors hover:bg-subtle hover:text-foreground"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {hint ? (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} role="alert" className="text-xs font-medium text-hazard-text">
          {error}
        </p>
      ) : null}
    </div>
  );
}
