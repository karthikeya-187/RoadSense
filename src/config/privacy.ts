export const LEGAL_TERMS_VERSION = "2026-12-05-v1";
export const LEGAL_LAST_UPDATED_DATE = "2026-12-05";

/**
 * Returns the authorized personal project contact email if explicitly configured
 * via `VITE_PRIVACY_CONTACT_EMAIL`. Returns `null` rather than inventing placeholder contacts.
 */
export function getConfiguredPrivacyContactEmail(): string | null {
  const raw = (import.meta.env.VITE_PRIVACY_CONTACT_EMAIL as string | undefined) ?? "";
  const trimmed = raw.trim();
  if (trimmed.length >= 5 && trimmed.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}
