# RoadSense Official Launch Checklist

**Release Gate Policy:** RoadSense must **not** be officially launched to the public until every item below is verified and checked off. Production deployment uses a free Cloudflare Pages HTTPS subdomain (`*.pages.dev`); custom domain ownership and custom business email are not required.

## Hosting Origin, Transport & Branding

- [ ] **Cloudflare Pages origin configured (Phase 16):** Public frontend deployed to a free HTTPS `*.pages.dev` Cloudflare Pages subdomain with SPA routing verified (optional custom domain DNS only if owned separately; `public/_redirects` and `public/_headers` prepared in Phase 15).
- [ ] **HTTPS functional:** Valid TLS certificate active with automatic HTTP-to-HTTPS redirect and Cloudflare Pages security headers (`public/_headers`) verified on live deployment.
- [x] **Custom favicon added:** Production-ready brand favicon set (`public/favicon.svg`, `192x192`, `512x512`, maskable `512x512`, Apple touch icon, `public/manifest.webmanifest`) verified cleanly.
- [x] **Development & obsolete branding removed:** Obsolete Phase 2/6 scaffold notices, developer queue jargon, raw database UUID headers, and Nellore-only UI restrictions cleaned across Overview/About/Map/Report/Analytics/MyReports/Privacy copy (`en`/`te`), while `DEV`-only `/dev/*` routes stay excluded from production `dist/`.

## Legal & Compliance

- [x] **Privacy Policy draft published (Phase 14):** Publicly accessible `/privacy` route implemented covering personal data, strictly private EXIF-stripped photographs (`public = false`), location boundaries, IndexedDB draft/retention limits, free-tier processors, and Indian DPDP Act 2023 / DPDP Rules 2025 staggered timelines (pending formal legal review below).
- [x] **Terms and Conditions & Community Guidelines drafts published (Phase 14):** Publicly accessible `/terms` and `/community-guidelines` routes implemented covering independent non-government scope, `112` safety disclaimers, consent rules, prohibited content, and community consensus limitations (pending formal legal review below).
- [ ] **Formal legal counsel review, native Telugu review & privacy contact finalized:** Independent legal review of `/privacy`, `/terms`, and `/community-guidelines` and native Telugu wording review (`src/i18n/locales/te/TRANSLATION_REVIEW.md`) completed prior to public pilot launch; direct grievance email configured via `VITE_PRIVACY_CONTACT_EMAIL`.
- [x] **Free-tier limits, retention & deletion controls implemented (Phase 14/15):** Self-service `DELETE` account deletion (`delete-my-account` Edge Function + storage purge + database anonymization + local draft cleanup with partial-retry path scrubbing), automated daily retention cleanup cron (`roadsense-retention-cleanup-daily`), and tracked in-app privacy/content complaint reporting implemented.

## Security & Access Control

- [ ] **Authentication verified (Deferred to Phase 16):** Live Google OAuth (`https://<project>.pages.dev/auth/callback`), Brevo custom SMTP (`smtp-relay.brevo.com:587`) email confirmation, password recovery link flow, Supabase server-side `minimum_password_length >= 12`, token expiry/refresh, two-user (`User A` / `User B`) live E2E reporting/repair/deletion checks tested on the deployed `*.pages.dev` origin.
- [ ] **Production OAuth, SMTP deliverability & credential rotation completed (Deferred to Phase 16):** Google Cloud Console Authorized Origins/Redirects and Supabase Site URL/Redirect URLs updated to the deployed `https://<project>.pages.dev` origin; live Brevo SMTP free-tier (`300 emails/day`) deliverability verified (with custom domain SPF/DKIM/DMARC optional if a domain is attached later); development-shared Postgres password, SMTP key, and client auth credentials rotated prior to public launch.
- [x] **Database Row Level Security & server onboarding enforcement tested:** `25/25` rolled-back SQL/concurrency/RLS checks and `16/16` live anonymous HTTP checks executed, verifying server-side `terms_accepted_at IS NOT NULL` enforcement, deleted-profile JWT lockout, disabled `public_reporting_enabled = false`, zero active admin/moderator roles, and retired admin RPC `404`s.
- [x] **Image storage permissions & binary parity tested:** Direct anonymous Storage denial (`400`), private upload RLS + `1 MiB` byte limit, bomb/MIME guards, permanent private photo lock (`public_display_approved = false`), and bit-identical `dhash_v2` parity across near-1 MiB JPEG, PNG, and WebP verified.
- [x] **No secrets or vulnerable dependencies exposed:** `dist/` bundle scanned (`0` leaked credentials or `/dev/*` chunks) and `npm audit` verified `0` vulnerabilities.
- [ ] **Environment & credential isolation verified (Final Phase 16 deployment sign-off):** Local/DB development confirmed clean per `docs/SECURITY_BOUNDARIES.md` (zero company credentials or `gcloud`/`gsutil`/`bq`/ADC usage); confirm final personal Cloudflare Pages & production OAuth account isolation on deployment.

## Quality, Accessibility & Reliability

- [x] **Accessibility checks completed:** WCAG AA contrast, semantic headings, keyboard Tab focus, mobile Drawer `Escape` focus restoration, visible disabled verification controls with plain explanations, and Telugu rendering verified across `360px`–`1440px`, pending native Telugu speaker review.
- [x] **Mobile and desktop testing completed:** Verified across mobile (`360px`, `390px`) and desktop (`1440px`) viewports in English and Telugu across Light/Dark/System themes with `0` horizontal overflow.
- [x] **Broken links eliminated:** Public, legal, auth, and `404` recovery routes verified cleanly in production preview (`0` broken links; `/admin` and `/dev/auth-matrix` render `Page not found`).
- [x] **Production error handling & PWA offline boundaries verified:** `RouteErrorBoundary` handles lazy-chunk offline errors cleanly; Vitest (`15/15` suites) + preview verified loading/empty/error/offline/quota states and strict SW cache isolation (`public/sw.js`).

## Phase 16 Pre-Deployment Developer Action Checklist

1. Deploy production Vite bundle (`dist/`, including `_headers` and `_redirects`) to a free `https://<project>.pages.dev` Cloudflare Pages site using public build env vars (`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_APP_PILOT_CITY`, `VITE_APP_SITE_URL`, and `VITE_PRIVACY_CONTACT_EMAIL`).
2. Update Google Cloud Console Authorized Origins & Redirects and Supabase Dashboard Site URL & Redirect URLs (`https://<project>.pages.dev/auth/callback` and `https://<project>.pages.dev/**`).
3. Verify live Brevo SMTP signup confirmation and password recovery email deliverability (`300 emails/day` free limit), and confirm Supabase Dashboard `minimum_password_length >= 12`.
4. Rotate development-shared PostgreSQL password, Brevo SMTP key, and Google OAuth Client Secret per `docs/AUTH_SECURITY.md`.
5. Complete independent legal review of `/privacy`, `/terms`, and `/community-guidelines` and native Telugu speaker review (`src/i18n/locales/te/TRANSLATION_REVIEW.md`).
6. Using disposable personal test accounts (`User A` / `User B`) and `allowlist`, run live deployed `*.pages.dev` E2E verification (including scheduled worker processing, multi-user verification/repair/reopening, real mobile PWA offline/restart/sync, and live self-service account deletion) before deciding whether to open `public_reporting_enabled`.
