# RoadSense Product Requirements Document

## 1. Purpose & Pilot Scope

RoadSense is a civic technology platform enabling residents to document road hazards, support evidence-backed prioritization, and verify whether municipal repairs actually endure. The initial pilot targets **Nellore, Andhra Pradesh, India**, operating strictly within zero-budget, open-source, and free-tier infrastructure limits.

### Core Epistemic & Trust Principles

1. **Untrusted Client Signals:** Client-side image metadata, browser-computed hashes, UI form inputs, and client-submitted timestamps or coordinates are **untrusted inputs**, never proof of authenticity.
2. **Absence of Evidence Is Not Safety:** The absence of hazard reports on any road segment, neighborhood, or map view **does not establish road safety**; it may reflect low reporting coverage, connectivity barriers, or uninspected roads.
3. **No Fabricated Data:** Production interfaces must never display invented reports, mock counters, synthetic testimonials, or unverified metrics.

---

## 2. Planned Functional Requirements

### 2.1 User Registration and Authentication

- Support account creation and sign-in via Supabase Auth using **Google OAuth** and **email-based authentication** (avoiding paid SMS OTP services).
- Enforce authenticated sessions for submitting hazards, independent confirmations, repair claims, and moderation actions.
- Preserve public read-only visibility of sanitized, approved hazard status summaries without requiring login (once Phase 4/5 permissions are established).
- Support account sign-out, session expiration handling, and clear authentication error feedback.

### 2.2 Public Hazard Map

- Render an interactive map powered by **MapLibre GL JS** and **OpenFreeMap** centered on Nellore, Andhra Pradesh.
- Display hazard markers and clustered views filtered by status (`hazard`, `pending_verification`, `verified_repair`, `reopened`, `stale`) and damage category.
- Clearly present the safety disclaimer that unmapped roads are not verified safe.
- Avoid Google Maps or any billing-gated map tiles.

### 2.3 Location-Based Hazard Reporting

- Allow authenticated users to capture device GPS coordinates (with explicit permission) and manually refine pin location on the map.
- Validate coordinates against pilot geographic bounds (server-side enforcement via PostGIS) and collect structured road/hazard attributes (category, severity self-assessment, landmark notes).
- Guide contributors to capture safe roadside angles without endangering themselves in active traffic.

### 2.4 Photo Upload

- Support selecting or capturing road hazard photos (and later repair-verification photos).
- Enforce client-side compression/resizing before upload and strict server-side MIME type, file size, and storage quota validation in Supabase Storage.
- Strip unnecessary personal EXIF metadata where privacy requires while preserving explicit server-validated upload records.
- Require private/scoped upload paths and signed or policy-controlled public reading per bucket RLS rules.

### 2.5 Manual Category Selection & Deterministic Evidence Prep (AI Permanently Retired)

- RoadSense uses straightforward manual hazard category selection by the contributor paired with deterministic image resizing/compression and SHA-256 / `dhash_v1` fingerprinting.
- Client-side AI/ML inference has been permanently removed from the architecture (Phase 8C) in favor of deterministic verification and rule-based workflows.

### 2.6 Duplicate Detection

- Detect likely duplicate reports server-side using **PostGIS** geospatial proximity queries combined with server-verified **SHA-256** and perceptual **dHash (`dhash_v1`)** image fingerprinting and submission time windows.
- Prompt reporters when an open hazard already exists nearby so they can attach an **independent confirmation** or updated photo rather than creating fragmented duplicate tickets.

### 2.7 Independent Confirmations

- Allow distinct authenticated accounts to corroborate an existing open hazard with fresh evidence or status confirmation.
- Enforce one confirmation per user per active lifecycle window and detect suspicious clustering or coordinated abuse server-side.

### 2.8 Evidence Reliability Scoring

- Compute reliability/trust indicators **exclusively server-side** (PostgreSQL functions / Edge Functions) using auditable factors: independent corroboration count, photo integrity checks, duplicate cluster strength, reporter track record, and moderation state.
- Any client-computed quality hint is discarded or treated solely as untrusted UX feedback.

### 2.9 User Reputation

- Maintain server-managed contributor reputation reflecting verified accurate reports, helpful confirmations, and validated repair updates.
- Prevent self-voting or client tampering via RLS and database triggers/functions.
- Display reputation responsibly without turning civic reporting into spam incentives.

### 2.10 Repair Verification

- Support transitioning a hazard to `Repair Reported` (`repair_reported`) when a repair claim and post-repair photographic evidence are submitted.
- Require independent citizen consensus (`Community Resolved`: `>= 2` eligible independent contributors with fresh time-separated photographs and zero conflicts) before marking status `repair_verified`.
- Preserve before-and-after photo linkage in private Storage for deterministic reuse checks.

### 2.11 Stale Hazard Identification

- Identify unresolved hazards that have received no recent activity or confirmation after configurable thresholds (`60` days default) via scheduled `pg_cron` execution (`stale`).
- Surface `Stale` clearly in public views without silently resolving or deleting hazards.

### 2.12 Hazard Reopening

- Allow eligible verified contributors to reopen a `Community Resolved` (`repair_verified`) hazard with fresh post-resolution recurrence photography (`>= 2` independent time-separated supporters) if road damage resurfaces or repairs fail prematurely.
- Maintain immutable status history transitions and episode numbers for accountability.

### 2.13 Recurring Road Damage Tracking

- Aggregate spatial clusters over time using PostGIS to identify recurring failure corridors and repeat patch breakdowns along Nellore road segments.
- Surface recurrence counts transparently alongside repair history.

### 2.14 Citizen-Only Governance (Admin Moderation Retired in Phase 11B)

- Application `/admin` UI panels, moderator roles, and routine manual approvals were permanently retired in Phase 11B in favor of deterministic server evidence checks and conservative community consensus.
- Emergency infrastructure containment (`app_internal.emergency_*`) remains strictly restricted to database owners / `service_role` with mandatory audit logging inside `public.moderation_actions`.

### 2.15 Analytics

- Build transparent civic dashboards (`/analytics`) using **Recharts** and **MapLibre** backed exclusively by bounded PostgreSQL and PostGIS aggregates: hazard category distribution, reporting trends over time, active vs resolved hazards, repair resolution trends, frequently recurring hazard categories, geographic grid hotspots, and median reporting-to-community-resolution time.
- Avoid double-counting merged duplicate reports or multiple episodes, never describe citizen repair-verification duration as official government repair time, never classify unrelated nearby hazards as recurring solely by distance, exclude private/rejected/suspicious rows, and render explicit empty states rather than fabricated charts.
- Explicitly note sample limitations and avoid extrapolated safety claims.

### 2.16 Privacy and Security

- Collect minimal user profile data; never expose reporter email addresses or private identifiers in public hazard views.
- Enforce strict Row Level Security (RLS) on every PostgreSQL table and Storage bucket.
- Protect against XSS, CSRF, unsafe uploads, SQL injection, and privilege escalation.
- Publish transparent Privacy Policy and Terms and Conditions reviewed against actual data flows prior to launch.

### 2.17 Offline Reporting

- Persist draft hazard reports and compressed image blobs in **IndexedDB** when mobile connectivity in Nellore is degraded or unavailable.
- Clearly display queued local drafts (`pending sync`) and synchronize safely when connectivity resumes, handling conflicts and duplicate prompts cleanly.

### 2.18 English and Telugu Language Support

- Support English (`en`, default) and Telugu (`te`) across navigation, forms, status badges, validation errors, map controls, and disclosures.
- Persist language selection locally, synchronize `<html lang>`, bundle `Noto Sans Telugu` locally so characters render without clipping on mobile and desktop, and track Telugu copy requiring native human review.

### 2.19 Public Informational Pages & Responsive Navigation (Phase 2 Foundation)

- Provide a centralized route registry separating available informational/analytics views (`/`, `/about`, `/guide`, `/map`, `/repairs`, `/analytics`, `/hazards/:hazardId`) from authenticated citizen routes (`/report`, `/hazards/:hazardId/repair`, `/my-reports`, `/my-reports/:reportId`, `/account`) and planned legal modules (`/privacy`, `/terms`), returning 404 for removed `/admin*` paths.
- Deliver an accessible responsive shell across desktop (`248px` sidebar), tablet (compact horizontal navigation), and mobile (Radix `Dialog` drawer with `Escape`-to-close and focus restoration).
- Communicate platform independence (not operated or endorsed by any government agency), non-emergency scope, safety rules against entering active traffic, and privacy framing guidance prior to launching submission workflows.

### 2.20 Relational & Geospatial Database Foundation (Phase 3 Foundation)

- Enforce server-side relational integrity across 13 core domain tables (`hazard_categories`, `pilot_areas`, `profiles`, `user_roles`, `user_reputation`, `hazards`, `hazard_reports`, `report_images`, `hazard_confirmations`, `repair_claims`, `repair_verifications`, `hazard_events`, `moderation_actions`), enabled PostGIS `3.3.7` extension (with the unused experimental `vector` extension retired in Phase 8C), explicit RLS least-privilege grants, anti-self-verification triggers, and append-only audit ledgers.
- Require an authoritative, appropriately licensed municipal boundary polygon for `nellore_ap_in` in `public.pilot_areas` before activating `boundary_enforcement_active` or enabling public hazard submissions.
