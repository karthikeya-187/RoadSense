import type {
  AuthChangeEvent,
  AuthError,
  Session,
  SupabaseClient,
  User,
} from "@supabase/supabase-js";
import { STORAGE_KEYS } from "@/config/constants";
import { sanitizeReturnTo } from "@/features/auth/utils/redirect";
import {
  normalizeEmail,
  normalizeOptionalDisplayName,
} from "@/features/auth/validation/authValidation";
import { getAppOrigin, publicSupabaseConfig, supabaseConfigError } from "@/lib/supabase/config";
import type { Database } from "@/types/database.generated";
import type { SupportedLanguage } from "@/types/i18n";

export type AppRole = Database["public"]["Enums"]["app_role"];

export interface UserProfileRecord {
  id: string;
  displayName: string | null;
  preferredLanguage: SupportedLanguage;
  termsAcceptedVersion?: string | null;
  termsAcceptedAt?: string | null;
  privacyNoticeAcknowledgedAt?: string | null;
  optionalPrivacyUpdatesConsent?: boolean;
  optionalPrivacyConsentUpdatedAt?: string | null;
  needsLegalOnboarding?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserRoleRecord {
  role: AppRole;
  assignedAt: string;
}

export interface AccountSnapshot {
  profile: UserProfileRecord | null;
  roles: UserRoleRecord[];
  verifiedUser: User;
}

export interface AuthActionResult<T = void> {
  ok: boolean;
  errorKey: string | null;
  data?: T;
}

export interface SdkCallbackInitResult {
  initErrorKey: string | null;
  session: Session | null;
  remainingCode: string | null;
}

let cachedClientPromise: Promise<SupabaseClient<Database> | null> | null = null;

/**
 * Dynamically imports `@supabase/supabase-js` client initialization only when auth
 * routes, callbacks, or stored sessions require it, keeping public `/` lighter.
 */
export async function getLazySupabaseClient(): Promise<SupabaseClient<Database> | null> {
  if (supabaseConfigError !== null) {
    return null;
  }

  if (!cachedClientPromise) {
    cachedClientPromise = import("@/lib/supabase/client")
      .then((mod) => mod.supabase)
      .catch(() => {
        cachedClientPromise = null;
        return null;
      });
  }

  return cachedClientPromise;
}

function getSafeSessionStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

export function saveAuthReturnTo(path: string | null | undefined): void {
  const storage = getSafeSessionStorage();
  if (!storage) {
    return;
  }
  const safePath = sanitizeReturnTo(path);
  storage.setItem(STORAGE_KEYS.authReturnTo, safePath);
}

export function consumeAuthReturnTo(fallback = "/account"): string {
  const storage = getSafeSessionStorage();
  if (!storage) {
    return sanitizeReturnTo(fallback);
  }
  const stored = storage.getItem(STORAGE_KEYS.authReturnTo);
  storage.removeItem(STORAGE_KEYS.authReturnTo);
  return sanitizeReturnTo(stored ?? fallback);
}

export function savePendingVerificationEmail(email: string): void {
  const storage = getSafeSessionStorage();
  if (!storage) {
    return;
  }
  storage.setItem(STORAGE_KEYS.authPendingEmail, normalizeEmail(email));
}

export function readPendingVerificationEmail(): string {
  const storage = getSafeSessionStorage();
  if (!storage) {
    return "";
  }
  return storage.getItem(STORAGE_KEYS.authPendingEmail) ?? "";
}

export function clearPendingAuthTransientState(): void {
  const storage = getSafeSessionStorage();
  if (!storage) {
    return;
  }
  storage.removeItem(STORAGE_KEYS.authReturnTo);
  storage.removeItem(STORAGE_KEYS.authPendingEmail);
}

export function mapAuthErrorToKey(error: unknown): string {
  if (!error || typeof error !== "object") {
    return "auth.errors.genericError";
  }

  const errObj = error as Partial<AuthError> & { message?: string; code?: string; status?: number };
  const code = (errObj.code ?? "").toLowerCase();
  const message = (errObj.message ?? "").toLowerCase();
  const status = typeof errObj.status === "number" ? errObj.status : 0;

  if (import.meta.env.DEV) {
    console.warn("[RoadSense Auth]", {
      name: errObj.name ?? "UnknownAuthError",
      status,
      code: code || undefined,
      message: errObj.message ?? "",
    });
  }

  if (code === "email_not_confirmed" || message.includes("email not confirmed")) {
    return "auth.errors.emailNotConfirmed";
  }
  if (
    code === "invalid_credentials" ||
    message.includes("invalid login credentials") ||
    message.includes("invalid email or password")
  ) {
    return "auth.errors.invalidCredentials";
  }
  if (
    code === "over_email_send_rate_limit" ||
    code === "over_request_rate_limit" ||
    status === 429 ||
    message.includes("rate limit") ||
    message.includes("too many requests")
  ) {
    return "auth.errors.rateLimited";
  }
  if (code === "same_password" || message.includes("should be different from the old password")) {
    return "auth.errors.samePassword";
  }
  if (code === "weak_password" || message.includes("password should be at least")) {
    return "auth.errors.weakPassword";
  }
  if (
    code === "otp_expired" ||
    code === "flow_state_not_found" ||
    message.includes("expired") ||
    message.includes("invalid flow state") ||
    message.includes("code verifier")
  ) {
    return "auth.errors.linkExpiredOrInvalid";
  }
  if (
    code === "email_provider_disabled" ||
    code === "signup_disabled" ||
    message.includes("signups not allowed")
  ) {
    return "auth.errors.authUnavailable";
  }
  if (
    code === "provider_not_enabled" ||
    message.includes("unsupported provider") ||
    message.includes("provider is not enabled")
  ) {
    return "auth.errors.googleNotConfigured";
  }
  if (
    message.includes("error sending") ||
    message.includes("smtp") ||
    (status >= 500 && message.includes("mail"))
  ) {
    return "auth.errors.emailDeliveryFailed";
  }
  if (status >= 500 || code === "unexpected_failure") {
    return "auth.errors.serverError";
  }
  if (
    (errObj.name === "AuthRetryableFetchError" && status === 0) ||
    message.includes("failed to fetch") ||
    message.includes("networkerror") ||
    message.includes("network request failed")
  ) {
    return "auth.errors.networkError";
  }
  if (
    code === "session_not_found" ||
    code === "refresh_token_not_found" ||
    status === 401 ||
    status === 403
  ) {
    return "auth.errors.sessionExpired";
  }

  return "auth.errors.genericError";
}

function getConfiguredConfigErrorKey(): string {
  return supabaseConfigError === "invalid_config"
    ? "auth.errors.configInvalid"
    : "auth.errors.configMissing";
}

export async function subscribeAndGetInitialSession(
  onAuthChange: (event: AuthChangeEvent, session: Session | null) => void,
): Promise<{
  session: Session | null;
  errorKey: string | null;
  unsubscribe: () => void;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      session: null,
      errorKey: getConfiguredConfigErrorKey(),
      unsubscribe: () => {},
    };
  }

  const {
    data: { subscription },
  } = client.auth.onAuthStateChange(onAuthChange);

  if (typeof client.auth.initialize === "function") {
    await client.auth.initialize();
  }

  const { data, error } = await client.auth.getSession();
  if (error) {
    return {
      session: null,
      errorKey: mapAuthErrorToKey(error),
      unsubscribe: () => subscription.unsubscribe(),
    };
  }

  return {
    session: data.session ?? null,
    errorKey: null,
    unsubscribe: () => subscription.unsubscribe(),
  };
}

/**
 * Coordinates single-owner PKCE URL processing with `GoTrueClient.initialize()` (`detectSessionInUrl: true`)
 * so strict mode mounts or callback refreshes never attempt to exchange the same `?code=` twice.
 */
export async function initializeSdkCallbackSession(): Promise<SdkCallbackInitResult> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      initErrorKey: getConfiguredConfigErrorKey(),
      session: null,
      remainingCode: null,
    };
  }

  if (typeof client.auth.initialize === "function") {
    const initResult = await client.auth.initialize();
    if (initResult?.error) {
      return {
        initErrorKey: mapAuthErrorToKey(initResult.error),
        session: null,
        remainingCode: null,
      };
    }
  }

  // Allow GoTrueClient's queued post-init notification tick (`SIGNED_IN` / `PASSWORD_RECOVERY`)
  // to reach AuthContext listeners cleanly before route navigation inspects recovery state.
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, 0);
  });

  const { data, error } = await client.auth.getSession();
  if (error) {
    return {
      initErrorKey: mapAuthErrorToKey(error),
      session: null,
      remainingCode: null,
    };
  }

  const remainingCode = new URLSearchParams(window.location.search).get("code");
  return {
    initErrorKey: null,
    session: data.session ?? null,
    remainingCode,
  };
}

export async function signInWithEmailPassword(
  email: string,
  password: string,
): Promise<AuthActionResult<Session>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const normalized = normalizeEmail(email);
  const { data, error } = await client.auth.signInWithPassword({
    email: normalized,
    password,
  });

  if (error) {
    const errorKey = mapAuthErrorToKey(error);
    if (errorKey === "auth.errors.emailNotConfirmed") {
      savePendingVerificationEmail(normalized);
    }
    return { ok: false, errorKey };
  }

  if (!data.session) {
    return { ok: false, errorKey: "auth.errors.genericError" };
  }

  clearPendingAuthTransientState();
  return { ok: true, errorKey: null, data: data.session };
}

export async function signUpWithEmailPassword(params: {
  email: string;
  password: string;
  displayName: string;
  preferredLanguage: SupportedLanguage;
  termsAcceptedVersion?: string;
  optionalPrivacyConsent?: boolean;
}): Promise<AuthActionResult<{ requiresEmailVerification: boolean; session: Session | null }>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const normalizedEmail = normalizeEmail(params.email);
  const cleanName = normalizeOptionalDisplayName(params.displayName);
  const origin = getAppOrigin();

  const { data, error } = await client.auth.signUp({
    email: normalizedEmail,
    password: params.password,
    options: {
      emailRedirectTo: `${origin}/auth/callback`,
      data: {
        ...(cleanName ? { display_name: cleanName } : {}),
        preferred_language: params.preferredLanguage,
        ...(params.termsAcceptedVersion
          ? { terms_accepted_version: params.termsAcceptedVersion }
          : {}),
        optional_privacy_updates_consent: Boolean(params.optionalPrivacyConsent),
      },
    },
  });

  if (error) {
    const code = ((error as Partial<AuthError>).code ?? "").toLowerCase();
    // Avoid disclosing whether an email is already registered on duplicate signup attempts.
    if (code === "user_already_exists") {
      savePendingVerificationEmail(normalizedEmail);
      return {
        ok: true,
        errorKey: null,
        data: { requiresEmailVerification: true, session: null },
      };
    }
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  if (!data.session) {
    savePendingVerificationEmail(normalizedEmail);
    return {
      ok: true,
      errorKey: null,
      data: { requiresEmailVerification: true, session: null },
    };
  }

  clearPendingAuthTransientState();
  return {
    ok: true,
    errorKey: null,
    data: { requiresEmailVerification: false, session: data.session },
  };
}

export async function resendSignupVerificationEmail(email: string): Promise<AuthActionResult> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const normalized = normalizeEmail(email);
  const { error } = await client.auth.resend({
    type: "signup",
    email: normalized,
    options: {
      emailRedirectTo: `${getAppOrigin()}/auth/callback`,
    },
  });

  if (error) {
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  return { ok: true, errorKey: null };
}

export async function startGoogleOAuthSignIn(returnTo?: string): Promise<AuthActionResult> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  saveAuthReturnTo(returnTo);
  const { error } = await client.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${getAppOrigin()}/auth/callback`,
      scopes: "openid email profile",
    },
  });

  if (error) {
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  return { ok: true, errorKey: null };
}

export async function requestPasswordResetEmail(email: string): Promise<AuthActionResult> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const normalized = normalizeEmail(email);
  const { error } = await client.auth.resetPasswordForEmail(normalized, {
    redirectTo: `${getAppOrigin()}/reset-password`,
  });

  if (error) {
    const errorKey = mapAuthErrorToKey(error);
    if (
      errorKey === "auth.errors.rateLimited" ||
      errorKey === "auth.errors.networkError" ||
      errorKey === "auth.errors.emailDeliveryFailed" ||
      errorKey === "auth.errors.serverError" ||
      errorKey === "auth.errors.authUnavailable"
    ) {
      return { ok: false, errorKey };
    }
    // Suppress account existence signals for arbitrary email checks.
    return { ok: true, errorKey: null };
  }

  return { ok: true, errorKey: null };
}

export async function updateAuthenticatedPassword(newPassword: string): Promise<AuthActionResult> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const { error } = await client.auth.updateUser({
    password: newPassword,
  });

  if (error) {
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  return { ok: true, errorKey: null };
}

export async function exchangePkceCodeForSession(code: string): Promise<AuthActionResult<Session>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const { data, error } = await client.auth.exchangeCodeForSession(code);
  if (error || !data.session) {
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  return { ok: true, errorKey: null, data: data.session };
}

export async function loadAuthenticatedAccount(): Promise<AuthActionResult<AccountSnapshot>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const { data: userResult, error: userError } = await client.auth.getUser();
  if (userError || !userResult.user) {
    return { ok: false, errorKey: mapAuthErrorToKey(userError) };
  }

  const user = userResult.user;

  const [profileResponse, rolesResponse] = await Promise.all([
    client
      .from("profiles")
      .select(
        "id, display_name, preferred_language, terms_accepted_version, terms_accepted_at, privacy_notice_acknowledged_at, optional_privacy_updates_consent, optional_privacy_consent_updated_at, created_at, updated_at",
      )
      .eq("id", user.id)
      .maybeSingle(),
    client
      .from("user_roles")
      .select("role, assigned_at")
      .eq("user_id", user.id)
      .is("revoked_at", null),
  ]);

  if (profileResponse.error || rolesResponse.error) {
    return { ok: false, errorKey: "auth.errors.accountLoadFailed" };
  }

  const profileData = profileResponse.data;
  const profile: UserProfileRecord | null = profileData
    ? {
        id: profileData.id,
        displayName: profileData.display_name,
        preferredLanguage: profileData.preferred_language === "te" ? "te" : "en",
        termsAcceptedVersion: profileData.terms_accepted_version,
        termsAcceptedAt: profileData.terms_accepted_at,
        privacyNoticeAcknowledgedAt: profileData.privacy_notice_acknowledged_at,
        optionalPrivacyUpdatesConsent: Boolean(profileData.optional_privacy_updates_consent),
        optionalPrivacyConsentUpdatedAt: profileData.optional_privacy_consent_updated_at,
        needsLegalOnboarding: profileData.terms_accepted_at === null,
        createdAt: profileData.created_at,
        updatedAt: profileData.updated_at,
      }
    : null;

  const roles: UserRoleRecord[] = (rolesResponse.data ?? []).map((item) => ({
    role: item.role,
    assignedAt: item.assigned_at,
  }));

  return {
    ok: true,
    errorKey: null,
    data: {
      profile,
      roles,
      verifiedUser: user,
    },
  };
}

export async function updateOwnProfileFields(params: {
  userId: string;
  displayName: string;
  preferredLanguage: SupportedLanguage;
}): Promise<AuthActionResult<UserProfileRecord>> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, errorKey: getConfiguredConfigErrorKey() };
  }

  const cleanName = normalizeOptionalDisplayName(params.displayName);
  const { data, error } = await client
    .from("profiles")
    .update({
      display_name: cleanName,
      preferred_language: params.preferredLanguage,
    })
    .eq("id", params.userId)
    .select("id, display_name, preferred_language, created_at, updated_at")
    .single();

  if (error || !data) {
    return { ok: false, errorKey: "auth.errors.profileUpdateFailed" };
  }

  return {
    ok: true,
    errorKey: null,
    data: {
      id: data.id,
      displayName: data.display_name,
      preferredLanguage: data.preferred_language === "te" ? "te" : "en",
      createdAt: data.created_at,
      updatedAt: data.updated_at,
    },
  };
}

export async function signOutRoadSenseSession(): Promise<AuthActionResult> {
  clearPendingAuthTransientState();
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: true, errorKey: null };
  }

  const { error } = await client.auth.signOut({ scope: "local" });
  if (error) {
    return { ok: false, errorKey: mapAuthErrorToKey(error) };
  }

  return { ok: true, errorKey: null };
}

export async function checkGoogleProviderAvailable(): Promise<boolean> {
  if (
    supabaseConfigError !== null ||
    !publicSupabaseConfig.url ||
    !publicSupabaseConfig.publishableKey ||
    typeof fetch !== "function"
  ) {
    return false;
  }

  try {
    const response = await fetch(`${publicSupabaseConfig.url}/auth/v1/settings`, {
      method: "GET",
      headers: {
        apikey: publicSupabaseConfig.publishableKey,
      },
    });
    if (!response.ok) {
      return false;
    }
    const parsed = (await response.json()) as { external?: { google?: boolean } };
    return Boolean(parsed?.external?.google);
  } catch {
    return false;
  }
}
