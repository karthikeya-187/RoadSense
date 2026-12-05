export const STORAGE_KEYS = {
  theme: "roadsense.theme",
  language: "roadsense.language",
  authReturnTo: "roadsense.auth.returnTo",
  authPendingEmail: "roadsense.auth.pendingEmail",
  offlineCategoriesCache: "roadsense.offline.categories.v1",
} as const;

export const SUPPORTED_LANGUAGES = ["en", "te"] as const;
export const DEFAULT_LANGUAGE = "en" as const;

export const PILOT_REGION = {
  city: "Nellore",
  state: "Andhra Pradesh",
  country: "India",
} as const;
