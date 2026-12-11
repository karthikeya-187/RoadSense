export const STORAGE_KEYS = {
  theme: "roadsense.theme",
  language: "roadsense.language",
  sidebarCollapsed: "roadsense.sidebar.collapsed",
  authReturnTo: "roadsense.auth.returnTo",
  authPendingEmail: "roadsense.auth.pendingEmail",
  offlineCategoriesCache: "roadsense.offline.categories.v1",
} as const;

export const SUPPORTED_LANGUAGES = ["en", "te"] as const;
export const DEFAULT_LANGUAGE = "en" as const;

export const COVERAGE_REGION = {
  country: "India",
} as const;
