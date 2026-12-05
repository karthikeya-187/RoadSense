# RoadSense Email Delivery & Brevo SMTP Configuration

## 1. Zero-Budget Custom SMTP Choice (Brevo)

Supabase's built-in shared mailer imposes strict low hourly sandbox caps intended only for initial experiments. To support reliable citizen signup confirmation and password recovery without paid email plans or commercial SMS OTP services, RoadSense uses **Brevo Custom SMTP** integrated directly into Supabase Auth (`Authentication > Email / SMTP Settings`).

### Why Brevo Fits RoadSense Constraints

- **No Mandatory Paid Plan:** Brevo offers a free transactional SMTP tier without requiring upfront credit card billing for core relay use.
- **No Corporate Credential Coupling:** Configured strictly under dedicated personal/project credentials isolated inside Supabase Dashboard server-side SMTP settings (`smtp-relay.brevo.com`, port `587` STARTTLS).
- **Zero Frontend Exposure:** SMTP credentials (`SMTP_HOST`, login username, SMTP relay key/password) reside strictly on the hosted Supabase GoTrue backend — never inside React bundles, `VITE_*` variables, `.env.local`, scripts, or documentation.

---

## 2. Verified Working Configuration

| Setting                  | Working Value                                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------ |
| **SMTP Provider**        | Brevo (`smtp-relay.brevo.com`)                                                                   |
| **SMTP Port**            | `587` (STARTTLS)                                                                                 |
| **Sender Display Name**  | `RoadSense`                                                                                      |
| **Email Confirmation**   | Enabled (`mailer_autoconfirm = false`)                                                           |
| **Minimum Interval**     | `60` seconds client + server cooldown between consecutive verification/recovery dispatches       |
| **Auth Rate Limit**      | `30` emails per hour (hosted Supabase Auth setting)                                              |
| **Redirect Targets**     | Sign-up confirmation -> `<origin>/auth/callback`; Password recovery -> `<origin>/reset-password` |
| **Credential Placement** | Stored exclusively inside hosted Supabase Dashboard SMTP config (never committed to Git)         |

---

## 3. SMTP Port Incident & Resolution Record

- **Initial Failure:** Early Phase 4 registration attempts rolled back on GoTrue with HTTP `500` after `INSERT INTO auth.users`, surfaced initially via `@supabase/auth-js` `AuthRetryableFetchError`. The root cause of the SMTP failure was an incorrect SMTP port **`586`** entered in Supabase Dashboard settings.
- **Resolution:** The developer corrected the hosted Supabase SMTP configuration from port **`586`** to port **`587`** (`smtp-relay.brevo.com`). Also, [authService.ts](../../src/features/auth/services/authService.ts) (`mapAuthErrorToKey`) was updated so HTTP `5xx` mail/server responses map distinctly to `auth.errors.emailDeliveryFailed` / `auth.errors.serverError` rather than `networkError`.
- **Resend Verification Resolution:** A subsequent email resend verification issue was also resolved during developer manual verification; the exact underlying root cause of that transient resend issue was not conclusively established and is documented honestly as resolved per manual testing without inventing a speculative cause.

---

## 4. Free-Tier Operational Limits & Pre-Launch Requirements

Contributors and evaluators must design strictly around documented free-tier limits:

1. **Brevo Free Tier Limit:** Documented up to **300 emails/day** across transactional verification, password reset, and confirmation emails (subject to current provider terms and sender reputation policies).
2. **Supabase Auth Email Quota:** Configured at **30 emails/hour** with a **60-second** minimum interval between consecutive emails per address.
3. **UX Rate-Limit Handling:** `VerifyEmailPage` and `ForgotPasswordPage` enforce a `60`-second countdown after submission, avoid promising guaranteed inbox arrival, map HTTP `429` limits cleanly to `auth.errors.rateLimited`, and direct users to inspect spam/junk folders.
4. **Zero-Budget Domain & Deliverability Policy (Phase 16 Cutover):** RoadSense deploys on a free **Cloudflare Pages** subdomain (`*.pages.dev`) and preserves existing **Brevo Custom SMTP** (`smtp-relay.brevo.com:587`) without requiring paid domain purchases or custom business email accounts. Custom domain DNS records (**SPF**, **DKIM**, and **DMARC**) remain strictly optional if a developer later attaches a domain. Live production authentication redirect updates, SMTP key rotation, and end-to-end email deliverability checks are deferred cleanly to Phase 16 (`docs/LAUNCH_CHECKLIST.md`).

---

## 5. Verification Status

- Verified via `GET https://<project-ref>.supabase.co/auth/v1/settings` that email authentication is enabled (`"email": true`, `"disable_signup": false`, `"mailer_autoconfirm": false`).
- **Developer-Confirmed Manual Results (Passed):** Email registration, Brevo verification email delivery, verification email resend, verification link completion, email/password sign-in, forgot-password email delivery, and password reset login all passed cleanly after correcting the port to `587`.
- **Note:** Repeated transactional email testing was avoided during automated Phase 4D verification to conserve Brevo daily quotas.
