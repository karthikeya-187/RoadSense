const DEFAULT_AUTHENTICATED_PATH = "/account";

const DISALLOWED_RETURN_PATHS = new Set([
  "/login",
  "/register",
  "/verify-email",
  "/auth/callback",
  "/forgot-password",
  "/reset-password",
]);

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) {
      return true;
    }
  }
  return false;
}

/**
 * Validates return-to paths strictly against internal RoadSense origins to prevent open redirects.
 * Rejects external URLs, protocol-relative paths, backslashes, control chars, and auth callback loops.
 */
export function sanitizeReturnTo(rawPath: string | null | undefined): string {
  if (!rawPath || typeof rawPath !== "string") {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  const trimmed = rawPath.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  if (hasControlCharacters(trimmed)) {
    return DEFAULT_AUTHENTICATED_PATH;
  }

  try {
    const parsed = new URL(trimmed, "https://roadsense.internal");
    if (parsed.origin !== "https://roadsense.internal") {
      return DEFAULT_AUTHENTICATED_PATH;
    }

    const normalizedPathname =
      parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;

    if (DISALLOWED_RETURN_PATHS.has(normalizedPathname)) {
      return DEFAULT_AUTHENTICATED_PATH;
    }

    return `${normalizedPathname}${parsed.search}${parsed.hash}`;
  } catch {
    return DEFAULT_AUTHENTICATED_PATH;
  }
}
