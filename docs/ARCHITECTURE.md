# RoadSense System Architecture

## 1. Architectural Overview

RoadSense follows a zero-budget, browser-first client architecture backed by Supabase managed PostgreSQL/PostGIS services and static frontend delivery on Cloudflare Pages. Because the platform handles public civic claims, photographic evidence, and spatial moderation, **every client-side component (including React state, IndexedDB drafts, client image hashes, and browser GPS) is classified inside the Untrusted Client Zone**.

```mermaid
flowchart TD
    Citizen["Citizen Browser (React + TypeScript + Vite)"]
    Offline["IndexedDB Offline Draft Queue"]
    Prep["Canvas Photo Compression + SHA-256 / dHash Prep (Untrusted Client)"]
    Maps["MapLibre GL JS + OpenFreeMap Tiles"]
    Edge["Supabase Edge Functions (Server Validation)"]
    Auth["Supabase Auth (Google OAuth + Email)"]
    DB["PostgreSQL + PostGIS (RLS Enforced)"]
    Storage["Supabase Storage (Scoped Evidence Buckets)"]

    Citizen --> Offline
    Citizen --> Prep
    Citizen --> Maps
    Citizen --> Auth
    Citizen --> Edge
    Citizen --> Storage
    Edge --> DB
    Storage --> DB
```

---

## 2. Technology Responsibilities

| Layer                             | Technology                                                                      | Responsibility                                                               |
| --------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **Presentation & Routing**        | React, TypeScript, Vite, React Router                                           | Strict-typed SPA, accessible UI primitives, route orchestration              |
| **Design System**                 | Tailwind CSS v4, shadcn/ui patterns, Lucide React                               | Civic navy tokens, light/dark/system themes, accessible components           |
| **Localization**                  | `i18next`, `react-i18next`, `@fontsource/inter`, `@fontsource/noto-sans-telugu` | Bilingual `en`/`te` UI, persisted preference, local font bundling            |
| **Offline Queue (Phase 13)**      | IndexedDB (`roadsense_offline_v1`) + Service Worker                             | Account-scoped local draft storage, static shell PWA cache, and manual sync  |
| **Maps (Phase 5)**                | MapLibre GL JS + OpenFreeMap                                                    | Vector map rendering without Google Maps billing                             |
| **Evidence Prep (Phases 6–11B)**  | HTML Canvas + WebCrypto (`SHA-256` & `dhash_v2`)                                | Client resize/compression (`<= 1 MiB`) and deterministic fingerprint prep    |
| **Analytics (Phase 12)**          | Recharts                                                                        | Charts and tables consuming bounded PostgreSQL/PostGIS public aggregates     |
| **Identity (Phase 4)**            | Supabase Auth                                                                   | Google OAuth and email login issuing signed JWTs                             |
| **Database & Spatial (Phase 3+)** | PostgreSQL + PostGIS                                                            | Relational state, spatial proximity/clustering, deterministic dedup checks   |
| **Server Logic (Phase 6–12)**     | PostgreSQL Functions + Supabase Edge Functions                                  | Authoritative validation, trust scoring, lifecycle transitions, analytics    |
| **Media Storage (Phase 6)**       | Supabase Storage                                                                | Controlled hazard and repair photo storage                                   |
| **Hosting (Phase 16)**            | Cloudflare Pages (`*.pages.dev`)                                                | Static asset delivery over HTTPS via free subdomain (custom domain optional) |

---

## 3. Data Flow Overview (Planned End-to-End Lifecycle)

1. **Draft & Photo Prep (Client):** User manually chooses hazard category, sets location, and captures/uploads a photograph. Client compresses the image (`<= 1 MiB`) and computes SHA-256 / `dhash_v1` fingerprints (unverified hints). If offline, the draft persists in IndexedDB.
2. **Authenticated Submission (Trust Boundary Crossing):** Client submits authenticated request with JWT to Supabase / Edge Function and uploads media to policy-scoped Storage path.
3. **Server Validation & Spatial Deduplication:** PostgreSQL / Edge Functions validate payload shape, file ownership, nationwide India `MultiPolygon` coverage (`app_internal.is_point_in_india_coverage`), PostGIS proximity (`ST_DWithin`), and server-verified fingerprint matches, triggering immediate `pg_net` evidence dispatch with 5-minute `pg_cron` fallback.
4. **Corroboration & Lifecycle:** Distinct users confirm active hazards or submit repair verification evidence. Database functions govern state transitions (`reported -> confirmed -> pending_verification -> verified_repair -> reopened / stale`).
5. **Public Read & Analytics:** Public views expose sanitized hazard aggregates via RLS views/RPCs without leaking contributor PII.

---

## 4. Trust Boundaries & Security Model

### Boundary 1: Browser Environment (Untrusted)

- Frontend code, local storage preferences, IndexedDB drafts, client image hashes, and client GPS coordinates can be inspected or forged by any user.
- **Rule:** Never trust client-supplied `reliability_score`, `fingerprint_trust_state`, `role`, or `status` overrides.

### Boundary 2: Supabase Auth & PostgreSQL RLS (Enforced)

- Every application table in `public` enables Row Level Security (`rls_enabled = true`) and strips implicit `PUBLIC`/`anon`/`authenticated` default privileges via explicit `REVOKE ALL`.
- Internal security functions and sensitive lookup predicates reside in the isolated `app_internal` schema. Public read views (`public.published_hazards`) use `WITH (security_invoker = true)` and parameterized spatial queries (`public.find_published_hazards_within_meters`) use `SECURITY INVOKER` so caller authorization cannot be bypassed.
- Write policies remain enforced by database RLS and `SECURITY DEFINER` RPCs across feature phases (4, 6, 7, 9, 10, 11B); authorization roles live in `public.user_roles`, restricted strictly to `'citizen'` via `trg_user_roles_citizen_only`, completely separated from user-editable `public.profiles`.

### Boundary 3: Storage & Media Integrity

- Two private Supabase Storage buckets (`private-evidence-originals`, `private-evidence-redacted`, `public = false`, `JPEG/PNG/WebP` allowlist; `private-evidence-originals` tightened to `1 MiB` in Phase 6).
- Phase 6–11B client preparation resizes photographs (`max edge <= 1600 px`), compresses under `1 MiB` (`WebP`/`JPEG`), strips metadata where supported by Canvas, computes SHA-256 checksums and quantized `dhash_v2` hashes, and uploads solely into scoped `TO authenticated` Storage prefixes (`<user_id>/<report_id>/...` or `<user_id>/verification-evidence/<upload_id>/...`). All submitted citizen photographs remain strictly private (`public_display_approved = false` permanently locked by database trigger `enforce_report_image_privacy_guard()`); `redact-evidence-image` and `public-hazard-photo` were retired in Phase 11B.

### Boundary 4: Developer Environment & Credential Isolation

See `docs/SECURITY_BOUNDARIES.md` for the full mandatory policy:

- **Zero Corporate Credential or Cloud SDK Access:** RoadSense must never invoke `gcloud`, `gsutil`, `bq`, or Google Cloud SDK, read Application Default Credentials (ADC), inspect Google Cloud config directories, query Windows Credential Manager, dump system environment variables, or touch corporate browser profiles, cookies, or saved passwords.
- **Workspace & Toolchain Containment:** Keep all code, config, test artifacts, and reports inside `C:\RoadSense`. Do not modify global Git configuration, credential helpers, or system-wide tools without explicit developer permission, and never access unrelated files outside the repository.
- **Isolated Future Authentication:** Future Google Sign-In, Supabase, Cloudflare, and GitHub integrations must use separately authorized personal accounts in isolated browser sessions without relying on existing corporate accounts or Google Cloud SDK.

---

## 5. Free-Tier Operational Limits & Constraints

Because RoadSense targets strict zero-budget operation:

- **Supabase Free Tier:** Bounded by free project limits (currently documented by Supabase as limited database size, file storage, monthly egress, and Edge Function invocations, plus project pausing after prolonged inactivity on free tier). Image compression on upload and aggregate caching are essential to preserve storage and egress.
- **Brevo SMTP Free Tier (Auth Email):** Signup verification and password recovery use hosted Supabase Custom SMTP (`smtp-relay.brevo.com:587`) via Brevo (free tier capped at 300 emails/day; Supabase default 30 auth emails/hour and 60-second resend intervals). Custom domain purchase/DNS SPF/DKIM/DMARC is optional; live production auth redirects (`*.pages.dev`) and email deliverability checks are deferred to Phase 16.
- **OpenFreeMap:** Relies on community-hosted free map tiles subject to reasonable fair-use traffic rather than guaranteed commercial SLA.
- **Cloudflare Pages Free Tier:** Static frontend hosting via free `*.pages.dev` subdomain with generous bandwidth and build limits; no custom domain purchase or paid edge compute add-ons assumed.

---

## 6. Current Architecture State (Phases 1–7, 8C, 9, 10, 11B, 12, 13, and 14 Active)

Phase 8C permanently simplified RoadSense back to deterministic conventional engineering, Phase 9 deployed the hosted automated evidence processor, Phase 10 added repair claim workflows and lifecycle governance, Phase 11B converted RoadSense into a citizen-only platform with automated publication and conservative community consensus (`docs/HAZARD_LIFECYCLE.md`), Phase 12 implemented live PostgreSQL/PostGIS + Recharts analytics at `/analytics`, Phase 13 implemented offline IndexedDB reporting drafts, manual reconnection sync, PWA shell installability, and mobile ergonomics, and Phase 14 implemented bilingual legal/privacy documents (`/privacy`, `/terms`, `/community-guidelines`), consent onboarding, tracked privacy/content complaints, daily retention maintenance, and self-service account deletion:

- **Frontend (`src/`):** Civic design tokens, localized EN/TE UI shell (`AppShell`, `Header`, `Sidebar`, `MobileNavigation`, `ConnectivityStatusBar`) exposing zero `/admin` routes or staff links, centralized route registry (`src/config/routes.ts`), public routes (`/`, `/about`, `/guide`, `/map`, `/hazards/:hazardId`, `/repairs`, `/analytics`, `/unavailable`, `*`), lazy-loaded interactive India hazard map (`/map` using `maplibre-gl` `6.20.0` + OpenFreeMap `liberty`/`fiord` styles fitting India overview bounds or centering on user location when permission is granted), Phase 12 analytics dashboard (`/analytics` using isolated `vendor-recharts` chunk + MapLibre spatial hotspot map + recurring hazard insights), `HazardVerificationPanel` & `HazardRepairPanel` supporting compressed evidence uploads via `uploadVerificationEvidenceSlot`, confirmation progress meters, and visible disabled action explanations, `HazardDetailPage` showing citizen telemetry + privacy protection notices without public photos or advisory confidence scores, Phase 4 authentication routes (`/login`, `/register`, `/verify-email`, `/auth/callback`, `/forgot-password`, `/reset-password`, `/account`), authenticated reporting/repair routes (`/report`, `/hazards/:hazardId/repair`, `/my-reports`, `/my-reports/:reportId` with bounded status polling), Phase 13 account-scoped IndexedDB offline drafting & manual reconnection sync (`OfflineDraftsPanel`, `offlineDraftStore`, `offlineSyncService` validated against `indiaBoundaryData.ts`), privacy-strict static shell PWA (`public/manifest.webmanifest`, `public/sw.js` excluding all Supabase/auth/token/OpenFreeMap requests), Phase 14 privacy/legal pages (`/privacy`, `/terms`, `/community-guidelines`, `PrivacyReportForm`, `LegalOnboardingGate`, and explicit `DELETE`-phrase account deletion on `/account`), deterministic quantized-RGB single-pass 9x8 area `dhash_v2` hashing, MapLibre + offline numeric coordinate `HazardLocationPicker`, idempotent draft/upload/finalize retry recovery, lazy owner signed-URL previews (`createSignedUrl`), and zero client ML runtimes or admin modules.
- **Database & Edge Worker (`supabase/`, `scripts/db/`):** Timestamped SQL migrations (`20261202143001`–`20261206120001`) deployed via project-local Supabase CLI (`v3.5.0`) to personal RoadSense Supabase project (`faquosrouhllgxumhxlz`, PostgreSQL 17.12) enabling `postgis` (`3.3.7`), `pg_cron` (`1.6.4`), and `pg_net` (`0.20.4`), nationwide Survey of India / DataMeet `MultiPolygon` coverage (`india_in`, `app_internal.coverage_boundary_tiles` `680` GIST-indexed tiles, `public.check_point_in_india_coverage`), immediate `pg_net` evidence worker trigger (`app_internal.request_immediate_evidence_processing`) with cooldown/minute rate guards alongside 5-minute `pg_cron` fallback (`roadsense-evidence-worker-5m`), Phase 12 bounded analytics RPCs (`get_public_analytics_*`, `get_public_recurring_hazards`) & partial canonical indexes, Phase 14 consent/complaint RPCs (`record_my_legal_onboarding`, `update_my_privacy_preferences`, `submit_privacy_or_content_report`, `get_my_privacy_and_content_reports`), daily retention cron `roadsense-retention-cleanup-daily`, hosted `delete-my-account` Edge Function, hosted Edge Function `process-evidence-queue` authenticated via `EVIDENCE_WORKER_SECRET` and Supabase Vault (`project_url`, `evidence_worker_secret`), daily stale hazard scheduler `roadsense-stale-hazards-daily`, DB-only `app_internal.emergency_*` emergency controls, `25/25` transactional SQL/concurrency/advisory-lock tests, and `16/16` anonymous HTTP checks.
- **Detailed References:** See `docs/HAZARD_LIFECYCLE.md`, `docs/EVIDENCE_VERIFICATION.md`, `docs/DUPLICATE_DETECTION.md`, `docs/HAZARD_REPORTING.md`, `docs/MAP_IMPLEMENTATION.md`, `docs/DATABASE_SCHEMA.md`, `docs/DATABASE_SECURITY.md`, `docs/DATABASE_MIGRATIONS.md`, and `docs/DATA_DICTIONARY.md`. Future Cloudflare Pages `*.pages.dev` deployment (Phase 16) will require SPA fallback routing to `index.html` for direct browser navigation to client-side routes.
