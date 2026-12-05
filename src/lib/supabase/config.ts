export type SupabaseConfigErrorCode = "missing_config" | "invalid_config" | null;

const DEFAULT_LOCAL_APP_URL = "http://localhost:5173";

const EAGER_AUTH_PATH_PREFIXES = [
  "/login",
  "/register",
  "/verify-email",
  "/auth/callback",
  "/forgot-password",
  "/reset-password",
  "/account",
  "/dev/auth-matrix",
] as const;

export function isValidSupabaseHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return Boolean(parsed.hostname);
    }
    if (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isDisallowedPrivilegedKey(key: string): boolean {
  const normalized = key.trim().toLowerCase();
  return (
    normalized.startsWith("sb_secret_") ||
    normalized.includes("service_role") ||
    normalized.startsWith("postgres://") ||
    normalized.startsWith("postgresql://")
  );
}

export interface SupabaseEnvConfigResult {
  url: string | null;
  publishableKey: string | null;
  errorCode: SupabaseConfigErrorCode;
}

export function validateSupabaseEnv(
  rawUrl: unknown,
  rawPublishableKey: unknown,
): SupabaseEnvConfigResult {
  const url = typeof rawUrl === "string" ? rawUrl.trim() : "";
  const publishableKey = typeof rawPublishableKey === "string" ? rawPublishableKey.trim() : "";

  if (!url || !publishableKey) {
    return {
      url: null,
      publishableKey: null,
      errorCode: "missing_config",
    };
  }

  if (!isValidSupabaseHttpUrl(url) || isDisallowedPrivilegedKey(publishableKey)) {
    return {
      url: null,
      publishableKey: null,
      errorCode: "invalid_config",
    };
  }

  return {
    url: url.replace(/\/+$/, ""),
    publishableKey,
    errorCode: null,
  };
}

export const publicSupabaseConfig = validateSupabaseEnv(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

export const supabaseConfigError: SupabaseConfigErrorCode = publicSupabaseConfig.errorCode;

/**
 * Resolves the active application origin dynamically so email confirmation, OAuth,
 * and recovery redirects work on localhost during dev and the verified custom domain in production.
 */
export function getAppOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    const { protocol, origin } = window.location;
    if (protocol === "https:" || protocol === "http:") {
      return origin;
    }
  }

  const configuredSiteUrl =
    typeof import.meta.env.VITE_APP_SITE_URL === "string"
      ? import.meta.env.VITE_APP_SITE_URL.trim()
      : "";
  if (configuredSiteUrl && isValidSupabaseHttpUrl(configuredSiteUrl)) {
    return configuredSiteUrl.replace(/\/+$/, "");
  }

  return DEFAULT_LOCAL_APP_URL;
}

/**
 * Allows public informational pages (such as `/`) to avoid downloading the Supabase JS
 * client up front when no active session, PKCE verifier, auth route, or callback URL is present.
 */
export function shouldEagerLoadAuthClient(): boolean {
  if (typeof window === "undefined") {
    return false;
  }

  const pathname = window.location.pathname || "/";
  if (
    EAGER_AUTH_PATH_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    )
  ) {
    return true;
  }

  const search = window.location.search || "";
  const hash = window.location.hash || "";
  if (
    search.includes("code=") ||
    search.includes("error=") ||
    search.includes("error_code=") ||
    search.includes("type=") ||
    hash.includes("access_token=") ||
    hash.includes("error=") ||
    hash.includes("type=")
  ) {
    return true;
  }

  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key && key.startsWith("sb-")) {
        return true;
      }
    }
  } catch {
    return true;
  }

  return false;
}
