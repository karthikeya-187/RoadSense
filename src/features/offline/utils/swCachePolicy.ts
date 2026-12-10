export type SwCacheClassification =
  | "ignore_non_get"
  | "ignore_auth_header"
  | "ignore_cross_origin"
  | "ignore_private_api"
  | "ignore_dev_asset"
  | "ignore_landing_media"
  | "navigation_shell"
  | "static_asset";

const PRIVATE_PATH_PREFIXES = [
  "/rest/",
  "/auth/",
  "/storage/",
  "/functions/",
  "/realtime/",
  "/api/",
] as const;

const DEV_RUNTIME_PREFIXES = ["/@vite", "/@react-refresh", "/src/", "/node_modules/"] as const;
const LANDING_MEDIA_PREFIX = "/assets/landing/";

const SENSITIVE_QUERY_KEYS = [
  "token",
  "access_token",
  "refresh_token",
  "code",
  "sig",
  "x-amz-signature",
] as const;

const STATIC_PATH_PREFIXES = ["/assets/", "/icons/"] as const;
const EXACT_SHELL_ASSETS = new Set(["/manifest.webmanifest", "/favicon.svg"]);
const STATIC_EXTENSION_PATTERN = /\.(?:js|css|woff2?|svg|png|webp|webmanifest)$/i;

/**
 * Privacy-strict cache eligibility policy mirrored by `public/sw.js`.
 * Never caches Supabase requests, auth tokens, signed photo URLs, or third-party map tiles.
 */
export function classifyRequestForSwCache(params: {
  requestUrl: string;
  appOrigin: string;
  method?: string;
  hasAuthorizationHeader?: boolean;
  mode?: string;
}): SwCacheClassification {
  const method = (params.method ?? "GET").toUpperCase();
  if (method !== "GET") {
    return "ignore_non_get";
  }

  if (params.hasAuthorizationHeader) {
    return "ignore_auth_header";
  }

  let parsed: URL;
  try {
    parsed = new URL(params.requestUrl, params.appOrigin);
  } catch {
    return "ignore_cross_origin";
  }

  if (parsed.origin !== params.appOrigin) {
    return "ignore_cross_origin";
  }

  const lowerPath = parsed.pathname.toLowerCase();

  if (DEV_RUNTIME_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) {
    return "ignore_dev_asset";
  }

  if (lowerPath.startsWith(LANDING_MEDIA_PREFIX)) {
    return "ignore_landing_media";
  }

  if (PRIVATE_PATH_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) {
    return "ignore_private_api";
  }

  for (const key of SENSITIVE_QUERY_KEYS) {
    if (parsed.searchParams.has(key)) {
      return "ignore_private_api";
    }
  }

  if (params.mode === "navigate") {
    return "navigation_shell";
  }

  if (
    EXACT_SHELL_ASSETS.has(lowerPath) ||
    STATIC_PATH_PREFIXES.some((prefix) => lowerPath.startsWith(prefix)) ||
    STATIC_EXTENSION_PATTERN.test(lowerPath)
  ) {
    return "static_asset";
  }

  return "ignore_private_api";
}
