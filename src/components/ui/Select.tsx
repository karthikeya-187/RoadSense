import { ChevronDown } from "lucide-react";
import { useId, type SelectHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  hint?: string;
  error?: string;
  options?: readonly SelectOption[];
  placeholder?: string;
  containerClassName?: string;
  labelClassName?: string;
}

export function Select({
  id,
  label,
  hint,
  error,
  options,
  placeholder,
  children,
  className,
  containerClassName,
  labelClassName,
  required,
  ...props
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const hintId = hint ? `${selectId}-hint` : undefined;
  const errorId = error ? `${selectId}-error` : undefined;
  const describedBy =
    [errorId, hintId].filter((value): value is string => Boolean(value)).join(" ") || undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", containerClassName)}>
      {label ? (
        <label
          htmlFor={selectId}
          className={cn("text-sm font-medium text-foreground", labelClassName)}
        >
          {label}
          {required ? (
            <span className="ml-1 text-hazard-text" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
      ) : null}
      <div className="relative">
        <select
          id={selectId}
          required={required}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          className={cn(
            "min-h-10 w-full appearance-none rounded-[6px] border bg-card py-2 pr-9 pl-3 text-sm text-foreground transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50 [&::picker-icon]:hidden",
            error
              ? "border-hazard focus-visible:outline-hazard"
              : "border-border-strong hover:border-muted",
            className,
          )}
          {...props}
        >
          {placeholder ? (
            <option value="" disabled>
              {placeholder}
            </option>
          ) : null}
          {options
            ? options.map((option) => (
                <option key={option.value} value={option.value} disabled={option.disabled}>
                  {option.label}
                </option>
              ))
            : children}
        </select>
        <ChevronDown
          className="pointer-events-none absolute top-1/2 right-2.5 h-4 w-4 -translate-y-1/2 text-muted"
          aria-hidden="true"
        />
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
