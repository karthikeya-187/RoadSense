import { SUPPORTED_LANGUAGES } from "@/config/constants";
import type { SupportedLanguage } from "@/types/i18n";

export const PASSWORD_POLICY = {
  minLength: 12,
  maxLength: 128,
} as const;

export const DISPLAY_NAME_POLICY = {
  minLength: 2,
  maxLength: 80,
} as const;

export const RESEND_COOLDOWN_SECONDS = 60;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function validateEmail(raw: string): string | null {
  const email = normalizeEmail(raw);
  if (!email) {
    return "auth.validation.emailRequired";
  }
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    return "auth.validation.emailInvalid";
  }
  return null;
}

export function validateLoginPassword(raw: string): string | null {
  if (!raw) {
    return "auth.validation.passwordRequired";
  }
  if (raw.length > PASSWORD_POLICY.maxLength) {
    return "auth.validation.passwordTooLong";
  }
  return null;
}

export function validateNewPassword(raw: string): string | null {
  if (!raw) {
    return "auth.validation.passwordRequired";
  }
  if (raw.length < PASSWORD_POLICY.minLength) {
    return "auth.validation.passwordTooShort";
  }
  if (raw.length > PASSWORD_POLICY.maxLength) {
    return "auth.validation.passwordTooLong";
  }
  return null;
}

export function validatePasswordConfirmation(
  password: string,
  confirmPassword: string,
): string | null {
  if (!confirmPassword) {
    return "auth.validation.confirmPasswordRequired";
  }
  if (password !== confirmPassword) {
    return "auth.validation.passwordMismatch";
  }
  return null;
}

export function normalizeOptionalDisplayName(raw: string): string | null {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  return collapsed.length === 0 ? null : collapsed;
}

export function validateOptionalDisplayName(raw: string): string | null {
  const normalized = normalizeOptionalDisplayName(raw);
  if (normalized === null) {
    return null;
  }
  if (normalized.length < DISPLAY_NAME_POLICY.minLength) {
    return "auth.validation.displayNameTooShort";
  }
  if (normalized.length > DISPLAY_NAME_POLICY.maxLength) {
    return "auth.validation.displayNameTooLong";
  }
  return null;
}

export function isSupportedLanguage(value: string): value is SupportedLanguage {
  return (SUPPORTED_LANGUAGES as readonly string[]).includes(value);
}
