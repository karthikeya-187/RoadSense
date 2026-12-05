# RoadSense Authentication Architecture & User Flows

## 1. Overview

Phase 4 integrates client authentication through `@supabase/supabase-js` (`v2.120.0`) configured strictly with **PKCE (`flowType: "pkce"`, `detectSessionInUrl: true`)**, automatic token refresh, and reactive PostgreSQL profile/role retrieval. RoadSense supports **Email/Password** and **Google OAuth** sign-in without phone numbers or paid SMS OTP services.

Public routes (`/`, `/about`, `/guide`, `/unavailable`) remain accessible without authentication. When a visitor navigates to `/account` without a valid session, `ProtectedRoute` redirects to `/login?next=/account`, preserving strictly validated internal return paths via `sanitizeReturnTo`.

To keep public `/` fast for citizens on constrained mobile networks, `src/lib/supabase/config.ts` validates environment configuration synchronously while `@supabase/supabase-js` (`src/lib/supabase/client.ts`) is **dynamically imported on demand** only when `shouldEagerLoadAuthClient()` detects an auth route, callback parameters, or stored `sb-*` token/PKCE verifier, or when the user navigates to an auth route (`AuthPageCard`, `ProtectedRoute`, `AuthCallbackPage`, `ResetPasswordPage`).

---

## 2. Implemented Auth Routes & Components

| Route              | Access Control               | Page Component (`React.lazy`) | Primary Responsibility                                                                                 |
| ------------------ | ---------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `/login`           | Public (redirects if auth)   | `LoginPage`                   | Email/password login, Google OAuth entry, verification resend link when `email_not_confirmed`, resets. |
| `/register`        | Public (redirects if auth)   | `RegisterPage`                | Optional display name (`2..80` chars), email, `12..128` char password + confirm, Google OAuth entry.   |
| `/verify-email`    | Public                       | `VerifyEmailPage`             | Displays pending verification instructions, spam/rate-limit guidance, and 60-second resend cooldown.   |
| `/auth/callback`   | Public                       | `AuthCallbackPage`            | Coordinates single-owner SDK PKCE exchange (`initializeSdkCallbackSession`) and error mapping.         |
| `/forgot-password` | Public                       | `ForgotPasswordPage`          | Sends password recovery email via `resetPasswordForEmail` without disclosing account existence.        |
| `/reset-password`  | Recovery Session Gated       | `ResetPasswordPage`           | Blocks unverified visitors; permits password update strictly when recovery verification succeeds.      |
| `/account`         | Protected (`ProtectedRoute`) | `AccountPage`                 | Displays server-verified email, verification badge, read-only role badge, own-profile updates, logout. |

---

## 3. Core Lifecycle, PKCE Ownership & State Isolation

1. **Configuration & Lazy SDK Guard (`src/lib/supabase/config.ts` & `client.ts`):**
   - `validateSupabaseEnv` enforces HTTPS Supabase URLs (allowing `http://localhost` / `http://127.0.0.1` in local dev) and blocks privileged tokens (`sb_secret_`, `service_role`, `postgres://`, `postgresql://`).
   - `@supabase/supabase-js` (`vendor-supabase`, `218.89 kB` raw / `56.75 kB` gzip) is excluded from initial public `/` JS downloads when no `sb-*` session/verifier or callback parameter exists.
2. **Single-Owner PKCE Callback Coordination (`AuthCallbackPage` & `ResetPasswordPage`):**
   - With `detectSessionInUrl: true`, `GoTrueClient.initialize()` owns single-use PKCE `?code=` exchange and URL removal inside an internal lock.
   - `initializeSdkCallbackSession()` awaits `client.auth.initialize()` first (plus a macrotask tick so `PASSWORD_RECOVERY` / `SIGNED_IN` listeners flush) and returns `initErrorKey` immediately on failed/expired links — guaranteeing React Strict Mode or refresh renders never attempt a duplicate `exchangeCodeForSession(code)` call.
   - Only if an unconsumed `?code=` remained (for instance, missing PKCE verifier or test SPA navigation without full reload) does the callback run a one-time-per-code fallback via `processedPkceCodes`, failing safely with `auth.errors.linkExpiredOrInvalid` and cleaning URL parameters via `window.history.replaceState`.
3. **Scoped Cache Isolation (`AuthContext.tsx`):**
   - Loaded account snapshots (`profile`, `roles`, `verifiedUser`) are keyed strictly by `userId` (`scopedAccount`). Switching directly between users immediately invalidates prior cached account data so stale profile fields cannot appear for another account.
   - Cross-tab session updates listen selectively to `storage` events for `sb-*` keys without clearing unrelated browser storage.
4. **Database Auto-Provisioning (`app_internal.handle_new_auth_user`):**
   - Verified across 3 registered accounts in Supabase PostgreSQL (`1` Google OAuth confirmed, `1` email confirmed, `1` pending): each account holds strictly 1 `profiles` record, 1 active `'citizen'` `user_roles` row, and 1 `user_reputation` row (`0.00`, `'neutral'`).

---

## 4. Verification & Completed Phase 4 Criteria

- **Developer-Confirmed Manual Tests (14/14 Passed):** Google Sign-In, email registration, Brevo verification delivery, verification resend, confirmation link, email login, forgot-password email delivery, password reset + sign-in, `/account` real data display, display name edit, session refresh persistence, logout, `'citizen'` role assignment across both accounts, and post-logout `/account` redirect to `/login`.
- **Developer-Confirmed Two-User HTTP Authorization & Password Policy (44/44 Passed):**
  1. Live **two-user HTTP authorization matrix** via `http://localhost:5173/dev/auth-matrix` passed **`22/22`** for User A (email) and **`22/22`** for User B (Google), for **`44/44`** combined authenticated HTTP checks (both assigned `'citizen'` roles).
  2. Hosted **Supabase Dashboard minimum password length (`12`)** confirmed matching frontend validation rules.
- **Deferred Future Features:** Privacy Policy & Terms of Service pages (Phase 14); self-service account deletion Edge Function and data export (privacy/retention phase); IndexedDB offline sync (Phase 13).
