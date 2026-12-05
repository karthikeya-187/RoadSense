# RoadSense

RoadSense is a crowdsourced road hazard reporting and repair verification platform that uses geospatial matching, image fingerprinting, community evidence, and rule-based verification to help identify and track road infrastructure problems, beginning with an initial pilot in **Nellore, Andhra Pradesh, India**.

> **Current Status:** Phases 1 through 7, Phase 8C (complete AI removal), Phase 9 (server binary evidence verification and anti-abuse controls), Phase 10 (repair claims, deterministic repair assessment, and hazard lifecycle enforcement), Phase 11B (admin removal, automated hazard publication, and citizen-only community consensus automation), Phase 12 (live Recharts & PostGIS analytics and recurring hazard insights at `/analytics`), and Phase 13 (IndexedDB offline reporting drafts, manual reconnection sync, installable PWA shell, and mobile optimizations) are implemented per [`docs/ROADMAP.md`](docs/ROADMAP.md). Public reporting remains gated via `app_internal.reporting_policy` / `reporting_allowlist` until Phase 16 launch, and all submitted citizen photographs remain strictly private.

## Problem Statement

Municipal and citizen road maintenance workflows often suffer from fragmented reporting, duplicate complaints for the same pothole or road collapse, unverifiable repair claims, and no longitudinal record of roads that repeatedly deteriorate after superficial fixes.

## Planned Functionality

- **Public Geospatial Hazard Map:** Interactive MapLibre GL JS + OpenFreeMap explorer for reported hazards and repair states (with explicit notice that lack of reports does not indicate road safety).
- **Citizen Hazard Reporting:** Location-pinned manual reporting with structured hazard categories, compressed photographic evidence, and low-connectivity IndexedDB offline queuing.
- **Duplicate Clustering & Evidence Reliability:** PostGIS proximity checks, SHA-256 and perceptual `dhash_v2` image fingerprinting, independent citizen confirmations with fresh photos, and deterministic server-side consensus rules.
- **Repair Verification & Lifecycle:** Before/after repair evidence tracking, daily stale hazard detection, fresh-photo hazard reopening, and chronic recurring damage analytics.
- **Citizen-Only Governance & Bilingual Access:** Automated citizen-driven consensus without application administrators or moderators, English and Telugu (`en` / `te`) localization, strict private photo isolation, and WCAG-aligned light/dark/system themes.

## Technology Stack

- **Frontend:** React 19, TypeScript 6 (strict mode), Vite 8, Tailwind CSS v4, shadcn/ui patterns (`radix-ui`), Lucide React, React Router v8
- **Internationalization:** `i18next`, `react-i18next`, locally bundled `Inter` and `Noto Sans Telugu` fonts
- **Testing & Quality:** Vitest, React Testing Library, ESLint (flat config), Prettier
- **Database & Auth Backend (Phases 3–4):** Supabase PostgreSQL 17 + PostGIS `3.3.7`, Supabase Auth (PKCE Email + Google OAuth), Brevo custom SMTP (`smtp-relay.brevo.com:587`), `@supabase/supabase-js`, project-local Supabase CLI (`v3.5.0`), Python/psycopg2 DB & HTTP verification tooling
- **Maps, Storage, Analytics & Offline:** Private Supabase Storage upload/processing RLS (Phases 6/11B), MapLibre GL JS + OpenFreeMap (Phases 5/12), Recharts (Phase 12), IndexedDB offline queue (Phase 13)
- **Planned Deployment:** Cloudflare Pages (`*.pages.dev` free static subdomain; no custom domain or paid email purchase required)

## Local Development Instructions

### Prerequisites

- Node.js `^22.22.0` or `>=24.0.0` (verified on Node.js `v24.11.1`; Node 24 LTS recommended, odd-numbered releases such as Node 23/25 are not supported by Vitest)
- npm 10+ (verified on npm `11.6.4`)
- Python 3.11+ with `psycopg2` (optional; only required to execute database preflight, dry-run, inspection, and role-scoped security test scripts in `scripts/db/`)

### Setup & Run

```bash
# Install dependencies strictly from lockfile
npm ci

# Start local development server (default http://localhost:5173)
npm run dev
```

## Available Scripts

| Command                | Purpose                                                       |
| ---------------------- | ------------------------------------------------------------- |
| `npm run dev`          | Start Vite local development server                           |
| `npm run build`        | Run TypeScript project build check and Vite production bundle |
| `npm run preview`      | Preview the production build locally                          |
| `npm run typecheck`    | Run strict TypeScript type checking without emitting files    |
| `npm run lint`         | Run ESLint across the repository                              |
| `npm run format`       | Format source and configuration files with Prettier           |
| `npm run format:check` | Verify formatting compliance without modifying files          |
| `npm run test`         | Run Vitest in interactive watch mode                          |
| `npm run test:run`     | Run all automated tests once                                  |

## Current Implementation Status

- **Implemented (Phases 1–7, Phase 8C, Phase 9 Evidence Verification, Phase 10 Repair Lifecycle, Phase 11B Citizen Community Automation, Phase 12 Analytics, Phase 13 Offline/PWA & Phase 14 Privacy/Legal):**
  - Permanent architecture, security boundaries, product requirements, routing/navigation documentation, map architecture (`docs/MAP_IMPLEMENTATION.md`), Phase 6 reporting pipeline (`docs/HAZARD_REPORTING.md`), Phase 7 duplicate detection & matching design (`docs/DUPLICATE_DETECTION.md`), Phase 9 evidence verification & abuse prevention architecture (`docs/EVIDENCE_VERIFICATION.md`), Phase 10–11B repair verification, community consensus & lifecycle governance (`docs/HAZARD_LIFECYCLE.md`), auth/SMTP/Google OAuth setup guides, database schema/security/migrations docs, data dictionary, roadmap, and launch checklist.
  - Strict TypeScript, Vite, Tailwind CSS v4, ESLint, Prettier, React Router, Vitest, and React Testing Library setup.
  - Civic design system tokens, Light / Dark / System themes, bilingual English/Telugu localization (`i18next` / `react-i18next`), responsive shell (`Header`, `Sidebar`, mobile `Dialog` drawer), public routes (`/`, `/about`, `/guide`, `/map`, `/hazards/:hazardId`, `/repairs`, `/analytics`, `/privacy`, `/terms`, `/community-guidelines`, `/unavailable`, `*` returning 404 for removed `/admin` paths), Phase 4 authentication routes (`/login`, `/register`, `/verify-email`, `/auth/callback`, `/forgot-password`, `/reset-password`, `/account`), and Phase 6–11B authenticated routes (`/report`, `/hazards/:hazardId/repair`, `/my-reports`, `/my-reports/:reportId` via `ProtectedRoute`, including one-time `LegalOnboardingGate` for OAuth/legacy logins).
  - Phase 5–12 interactive Nellore hazard map & live analytics (`/map` and `/analytics`, MapLibre GL JS `6.20.0` + OpenFreeMap `liberty`/`fiord` styles + Recharts `3.11.3` isolated cleanly in `vendor-maplibre` and `vendor-recharts` chunks) displaying the 7 citizen lifecycle statuses (`Unconfirmed`, `Community Confirmed`, `Disputed`, `Repair Reported`, `Community Resolved`, `Reopened`, `Stale`), live server-computed KPI cards (including median reporting-to-community-resolution consensus time), category distribution, reporting & repair resolution trends, PostGIS ~275m snapped grid hotspots, post-resolution recurring hazard insights with navigation links to `/hazards/:hazardId`, dashed 10 km Nellore pilot coverage radius, manual hazard reporting & after-photo repair claims, deterministic quantized-RGB single-pass 9x8 area `dhash_v2` fingerprinting, idempotent private Storage submission & duplicate-matching retry flow, automated publication of valid unflagged reports as `Unconfirmed`, photo-backed community verification/repair/reopening consensus (requiring 48+ hour account maturity, prior valid contribution history earned automatically, and `>= 30m` time separation), and zero client ML runtimes or admin consoles.
  - Versioned PostgreSQL 17 + PostGIS `3.3.7` Supabase schema (`supabase/migrations/20261202143001`–`20261205180002`) deployed via project-local Supabase CLI (`v3.5.0`) + hosted Edge Functions (`process-evidence-queue` for `pg_cron`/`pg_net` deterministic binary & `dhash_v2` validation and `delete-my-account` for authenticated self-service storage purge, identity anonymization, and Auth deletion), daily stale hazard scanner `roadsense-stale-hazards-daily`, daily retention maintenance `roadsense-retention-cleanup-daily`, bounded public analytics RPCs, tracked privacy/content reporting (`content_privacy_reports`), and DB-only infrastructure emergency containment helpers `app_internal.emergency_*`), CLI-generated TypeScript types (`src/types/database.generated.ts`), transactional SQL/concurrency/lock security tests, anonymous HTTP checks, and complete Vitest suite verified.
  - Phase 13 offline hazard drafting, privacy-strict PWA (`public/manifest.webmanifest`, `public/sw.js`, PNG brand icons), connectivity indicators (`ConnectivityStatusBar`, `MobileNavigation`), account-scoped IndexedDB draft queue (`roadsense_offline_v1`, max 10 drafts / 12 MiB per account, 7-day auto-expiry, zero stored credentials), public category cache fallback, offline manual coordinate entry on `HazardLocationPicker`, explicit manual reconnection sync preserving `idempotencyKey` and `DraftRecoveryState` (revalidating server session/quotas/pilot zone before removing local blobs solely after confirmed finalization, without silent auto-submit or Background Sync dependency), and shared-device logout warnings for unsent drafts (`/account`).
  - Phase 14 bilingual legal drafts (`/privacy`, `/terms`, `/community-guidelines` aligning documentation with India's DPDP Act, 2023 & DPDP Rules, 2025 staggered rollout timelines, configurable `VITE_PRIVACY_CONTACT_EMAIL`, independent platform & `112` emergency disclaimers), mandatory vs optional consent controls (`/register`, `LegalOnboardingGate`, `/account`), in-app privacy/content violation reporting (`PrivacyReportForm` on `/privacy`, `/community-guidelines`, `/hazards/:hazardId`, tracked on `/account`), and explicit `DELETE`-phrase self-service account deletion.
- **Not Yet Implemented / Pending:** Formal independent legal counsel review & `VITE_PRIVACY_CONTACT_EMAIL` configuration prior to public launch, comprehensive pre-launch review (Phase 15), and Cloudflare Pages (`*.pages.dev`) public deployment & production auth/email deliverability checks (Phase 16).

## Known Limitations

- **Development Stage:** Public shell, database foundation, authentication, interactive Nellore map, live analytics, offline reporting drafts & PWA shell, access-gated manual hazard reporting/photo uploads, geospatial/fingerprint duplicate detection, Phase 8C AI removal, Phase 9 server binary evidence verification, Phase 10 repair tracking, and Phase 11B admin removal & community consensus automation are completed; public reporting remains closed (`public_reporting_enabled = false`) except for allowlisted tester accounts, citizen photographs remain strictly private (`public_display_approved = false`), and the database retains the clean baseline (`0` published hazards on `/map` and `/analytics`, `1` private `pending_review` report, `2` citizen accounts, `0` active admins/moderators).
- **Pilot Coverage Boundary Pending:** `public.pilot_areas` configures `nellore_ap_in` with `boundary = NULL`, `boundary_enforcement_active = false`, and `reporting_enabled = false` until an authoritative, appropriately licensed municipal boundary dataset is verified.
- **Database TLS Verification Resolved:** Local DB scripts (`scripts/db/`) enforce `sslmode=verify-full` against `C:/RoadSense/certs/prod-ca-2021.crt` (`TLSv1.3` verified).
- **Zero-Budget Infrastructure Constraints:** Backend and hosting capabilities rely strictly on free-tier quotas (Supabase Free plan `500 MB` DB / `1 GB` storage / egress limits and inactivity pausing; Brevo SMTP free tier `300 emails/day` and Supabase `30 auth emails/hour` default cap with no custom domain purchase required; OpenFreeMap community fair-use tiles; Cloudflare Pages free `*.pages.dev` static limits). Production Google OAuth origin/redirect updates and Brevo email deliverability checks are deferred to Phase 16. No paid APIs or SMS OTP services are used.
- **Telugu Localization Review:** UI copy and initial seeded Telugu category/pilot labels require native-speaker review (`src/i18n/locales/te/TRANSLATION_REVIEW.md`) prior to public launch.
- **No Unverified Safety Inference:** Absence of hazard reports in any area never establishes road safety.

## License Status

**License not yet selected.** No open-source or proprietary license has been assigned to this repository yet. Until an explicit `LICENSE` file is added by the project owner, all rights remain reserved and no license grant is implied.
