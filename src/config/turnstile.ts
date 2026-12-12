/**
 * Returns the configured public Cloudflare Turnstile site key for client-side
 * challenge rendering on `/report-anonymous`, or `null` when unavailable.
 * Turnstile secrets belong strictly in backend Edge Function environment secrets.
 */
export function getConfiguredTurnstileSiteKey(): string | null {
  const raw = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? "";
  const trimmed = raw.trim();
  if (trimmed.length >= 10 && trimmed.length <= 128 && !/\s/.test(trimmed)) {
    return trimmed;
  }
  return null;
}
