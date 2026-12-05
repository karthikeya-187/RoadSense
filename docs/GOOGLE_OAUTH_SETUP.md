# RoadSense Google OAuth Setup & Isolation Policy

## 1. Security & Account Isolation Rules

Per `docs/SECURITY_BOUNDARIES.md` and `AGENTS.md`:

- **Strictly Separate Personal Account:** Provision Google OAuth credentials solely under a separately authorized personal account, completely isolated from any corporate Google Cloud projects, accounts, or billing profiles.
- **Zero Google Cloud SDK Usage:** Never use `gcloud`, `gsutil`, `bq`, Application Default Credentials (ADC), or corporate CLI sessions to inspect or manage Google OAuth clients.
- **Secret Containment:** Only the public OAuth **Client ID** may appear in project configuration notes if desired; the **Client Secret** belongs strictly inside the Supabase Dashboard Auth provider settings (`Authentication > Providers > Google`). Never place the Client Secret in `.env*`, frontend code, `VITE_*`, Git history, or reports.

---

## 2. Google Cloud Console Configuration Checklist

Within Google Cloud Console (accessed strictly in an isolated personal browser session):

1. **Project:** Personal free-tier OAuth project created solely for RoadSense (no billed APIs enabled).
2. **Authorized Scopes (Minimal):** Configure only standard OpenID Connect identity scopes:
   - `openid`
   - `.../auth/userinfo.email`
   - `.../auth/userinfo.profile`
     RoadSense frontend calls `supabase.auth.signInWithOAuth({ provider: "google", options: { redirectTo, scopes: "openid email profile" } })`.
3. **Authorized JavaScript Origins:**
   - Development: `http://localhost:5173`
   - Production (Phase 16 launch): Verified Cloudflare Pages HTTPS origin (`https://<project>.pages.dev`; custom domain optional)
4. **Authorized Redirect URIs (Google -> Supabase Callback):**
   - Strictly the Supabase GoTrue callback endpoint:
     `https://<project-ref>.supabase.co/auth/v1/callback`

---

## 3. Supabase Dashboard Auth URL Configuration

In Supabase Dashboard (`Authentication > URL Configuration`):

- **Site URL:** `http://localhost:5173` during local development (updated to verified Cloudflare Pages HTTPS origin `https://<project>.pages.dev` in Phase 16).
- **Additional Redirect URLs:**
  - `http://localhost:5173/auth/callback`
  - `http://localhost:5173/reset-password`
  - Production `https://<project>.pages.dev/*` equivalents deferred to Phase 16 cutover without requiring custom domain purchase.

---

## 4. Verification & Pre-Launch Rotation Status

- Confirmed via `GET https://<project-ref>.supabase.co/auth/v1/settings` that GoTrue reports `"external": { "google": true }`.
- **Developer-Confirmed Manual Results (Passed):** Live Google Sign-In completed successfully in an isolated personal browser session, provisioning a verified Google identity (`providers=['google']`) with 1:1 `public.profiles`, `'citizen'` role in `public.user_roles`, and `0.00`/`'neutral'` row in `public.user_reputation`.
- **Verified Consent Cancellation:** Confirmed automated & browser UI handling of `?error=access_denied` on `/auth/callback` safely displays the localized cancellation message without exposing raw OAuth error details.
- **Pre-Launch Rotation Gate (Deferred to Phase 16):** Rotate the Google OAuth Client Secret prior to public launch (`docs/LAUNCH_CHECKLIST.md`) and restrict production origins/redirects exclusively to the deployed Cloudflare Pages HTTPS origin (`https://<project>.pages.dev`, or an optional custom domain if configured later).
