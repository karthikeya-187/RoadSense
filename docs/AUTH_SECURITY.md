# RoadSense Authentication Security Architecture

## 1. Threat Model & Trust Boundaries

RoadSense treats the entire browser runtime — React state, `localStorage`/`sessionStorage`, URL query/hash strings, and signup `raw_user_meta_data` — as **Untrusted Client Zone**. Authorization guarantees rest exclusively on Supabase GoTrue JWT signatures and PostgreSQL Row Level Security (RLS).

| Threat Vector                               | Implemented Defense                                                                                                                                                                                                                                                                                               | Verification Layer                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **Client-side role escalation**             | Roles live in isolated `public.user_roles`; `profiles` has zero role columns; `handle_new_auth_user()` ignores client role/rep fields.                                                                                                                                                                            | SQL RLS + trigger tests (`Tests 11 & 12`)                            |
| **Unauthorized profile column mutation**    | `GRANT UPDATE (display_name, preferred_language)` restricts writable columns; `profiles_update_own` locks `(SELECT auth.uid()) = id`.                                                                                                                                                                             | Column grant checks (`Test 12`)                                      |
| **Open redirect via `?next=` / OAuth**      | `sanitizeReturnTo` enforces leading single `/`, rejects `//`, `\`, control chars, external origins, and `/auth/*` loops.                                                                                                                                                                                          | Unit tests (`auth.test.tsx`)                                         |
| **Account enumeration**                     | Duplicate signup (`user_already_exists`), `verify-email` resend, and `forgot-password` display neutral guidance without existence leaks.                                                                                                                                                                          | `authService.ts` + UI unit tests                                     |
| **PKCE code double-consumption race**       | `initializeSdkCallbackSession()` awaits `GoTrueClient.initialize()` first (`detectSessionInUrl: true`) and never retries failed codes.                                                                                                                                                                            | `GoTrueClient` inspection + `auth.test.tsx`                          |
| **Cross-user session cache bleed**          | `AuthContext` ties `scopedAccount` (`profile`, `roles`, `user`) explicitly to `activeUserId`, wiping prior user data synchronously.                                                                                                                                                                               | Unit test (`User A -> User B` switch isolation)                      |
| **Recovery route bypass**                   | `ResetPasswordPage` inspects real Supabase recovery session/init state; non-recovery visitors cannot render password update controls.                                                                                                                                                                             | Browser inspection + `auth.test.tsx`                                 |
| **Privileged secret exposure in bundle**    | `config.ts` rejects `sb_secret_`, `service_role`, `postgres://`, `postgresql://`; `dist/` & `119` workspace files scanned (0 hits).                                                                                                                                                                               | Bundle scan + workspace secret audit                                 |
| **Bypass of legal consent / self-deletion** | `handle_new_auth_user()` sets `terms_accepted_at = NULL` unless valid signup metadata exists; `LegalOnboardingGate` blocks first-time OAuth/legacy logins cleanly; `delete-my-account` verifies JWT + `"DELETE"`, purges storage objects, anonymizes DB records, and deletes Auth credentials via `service_role`. | SQL deletion tests (`24/24`) + HTTP auth checks (`15/15`) + UI tests |

---

## 2. Password & Input Validation Policy (Frontend + Server Action Item)

- **Minimum Password Length (Frontend):** `12` characters; **Maximum Length:** `128` characters (supports password managers, spaces, and pasted passphrases cleanly, with show/hide accessible toggle buttons and no arbitrary composition hurdles).
- **Hosted Server-Side Password Policy Check Required:** Public GoTrue `/auth/v1/settings` does not advertise `minimum_password_length`, and the local template `supabase/config.jsonc` reflects default `6`. Because hosted auth policies cannot be altered without authenticated Supabase Dashboard access, the developer must confirm in **Supabase Dashboard -> Authentication -> Providers -> Email (or Auth Security settings)** that **Minimum password length** is set to **`12`** (and optionally leaked-password protection if available under the free plan). Never rely solely on client-side length checks.
- **Display Name Constraints:** Optional (`2..80` characters when provided), trimmed and whitespace-collapsed in both frontend validation (`validateOptionalDisplayName`) and database trigger (`app_internal.handle_new_auth_user`).
- **Resend / Recovery Cooldown:** UI enforces a `60`-second client cooldown matching hosted Supabase settings (`30` auth emails/hour, Brevo `300` emails/day), maps HTTP `5xx` SMTP errors separately from offline `status === 0` network errors, and avoids claiming guaranteed delivery.

---

## 3. PostgreSQL Auth Trigger Security (`SECURITY DEFINER`)

`app_internal.handle_new_auth_user()` runs `AFTER INSERT ON auth.users` with mandatory hardening controls:

1. Explicit `SET search_path = pg_catalog, public, extensions`.
2. Schema-qualified references (`public.profiles`, `public.user_roles`, `public.user_reputation`, `pg_catalog.*`).
3. `REVOKE ALL ON FUNCTION app_internal.handle_new_auth_user() FROM PUBLIC, anon, authenticated`.
4. `ON CONFLICT ... DO NOTHING` idempotency preventing failure or profile/reputation reset on subsequent sign-ins.
5. Client-supplied `display_name` collapses `\s+` to spaces and strips ASCII control characters (`[\x00-\x1F\x7F]`) while rejecting values `< 2` chars and constraining `preferred_language` to `('en', 'te')`.

---

## 4. Session Lifecycle & Sign-Out Security

- **Sign-Out (`signOutRoadSenseSession`):** Clears transient RoadSense `sessionStorage` keys (`roadsense.auth.return_to`, `roadsense.auth.pending_email`) without wiping unrelated browser storage, clears React `scopedAccount` and `isPasswordRecoveryActive`, and calls `supabase.auth.signOut({ scope: "local" })`.
- **Honest Token Expiry Disclosure (`AccountPage`):** Signing out terminates the local browser session without disturbing external Google sessions; previously issued short-lived JWT access tokens remain valid until server expiration (`3600s` default) unless revoked server-side.

---

## 5. Pre-Launch Credential Rotation Requirement

Because development project credentials (`DATABASE_URL` database password, plus any development Google OAuth Client Secret or Brevo SMTP key shared/used during initial setup) were handled during local setup and prompt sessions, **all three credentials MUST be rotated safely before public launch**:

1. **Supabase Database Password:** Reset under **Supabase Dashboard -> Project Settings -> Database**, then update only local `.env.database.local` (`DATABASE_URL` with `sslmode=verify-full&sslrootcert=C:/RoadSense/certs/prod-ca-2021.crt`).
2. **Google OAuth Client Secret:** Generate a new Client Secret in your isolated personal **Google Cloud Console -> APIs & Services -> Credentials**, update **Supabase Dashboard -> Authentication -> Providers -> Google**, verify personal Google login works, then delete the old secret in Google Cloud Console.
3. **Brevo SMTP Key:** Create a new SMTP key in **Brevo -> SMTP & API -> SMTP**, save it in **Supabase Dashboard -> Authentication -> Emails / SMTP Settings** (preserving `smtp-relay.brevo.com:587`), verify signup/reset mail sends cleanly, then revoke the old key in Brevo.

---

## 6. Verification Status Summary

- **Automated & Local/Anonymous Verified:** `33/33` Vitest unit/UI tests, `12/12` rolled-back SQL security tests (preserving `3` real registered user accounts cleanly), `7/7` anonymous live HTTP API checks, `npm audit` (`0` vulnerabilities across prod + dev), `dist/` & workspace secret scans (`0` leaked credentials), and dev (`5173`) + preview (`4174`) multi-viewport browser audits.
- **Developer-Confirmed Phase 4 Closure Verification (All Passed):**
  - Manual authentication tests: `14/14` passed.
  - Authenticated **two-user HTTP authorization matrix** (`http://localhost:5173/dev/auth-matrix`): **`22/22`** passed for User A (email) + **`22/22`** passed for User B (Google) = **`44/44`** combined HTTP checks, with both users holding `'citizen'` roles.
  - Hosted **Supabase Dashboard minimum password length (`12`)** confirmed.
