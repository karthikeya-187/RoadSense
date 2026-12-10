# RoadSense Engineering & Agent Guidelines

This document defines the mandatory instructions, design constraints, architectural boundaries, security requirements, and engineering conventions for **RoadSense**. Every human contributor and coding agent must read and follow this file before modifying any part of the repository.

## 1. Mission & Scope Discipline

- **Project:** RoadSense — a crowdsourced road hazard intelligence and repair verification platform.
- **Initial Pilot:** Nellore, Andhra Pradesh, India.
- **Standard:** Production-oriented civic technology platform. Do not treat this repository as a prototype, marketing site, or throwaway demo.
- **Phase Discipline:** Implement only the active phase defined in `docs/ROADMAP.md`. Do not build unrequested future-phase backend stubs, fake APIs, or simulated features presented as working.
- **Governance & Privacy Boundary (Phase 11B):** Operate strictly as a citizen-only, community-driven platform with zero application administrators, moderators, `/admin` UI consoles, or public photograph delivery (`public_display_approved` permanently `false`). Only structured public hazard telemetry and automated community consensus states are published; restricted infrastructure emergency containment lives solely inside DB-only `app_internal.emergency_*` functions.
- **Documentation Integrity:** Update `docs/ROADMAP.md` only when a phase's acceptance criteria have actually been verified.

## 2. Approved Technology Stack

Maintain strict alignment with the approved stack:

- **Frontend:** React, TypeScript, Vite
- **Styling:** Tailwind CSS
- **UI Primitives:** shadcn/ui patterns (with unified `radix-ui` where needed) and accessible native HTML elements
- **Icons:** Lucide React only
- **Routing:** React Router (`react-router`)
- **Backend:** Supabase (PostgreSQL, PostGIS, Supabase Auth with Google OAuth and email via Brevo custom SMTP, private Supabase Storage, Edge Functions; `pgvector` and app moderator/admin roles were retired in Phases 8C and 11B)
- **Client Auth Integration:** `@supabase/supabase-js` (PKCE flow, publishable client key only)
- **Image Processing:** Browser Canvas resizing/compression, deterministic quantized-RGB single-pass 9x8 `dhash_v2` perceptual hashing, and Deno/ImageScript Edge binary inspection (AI/ML/YOLO/ONNX permanently removed in Phase 8C)
- **Maps (Future Phases):** MapLibre GL JS and OpenFreeMap
- **Analytics:** Recharts (backed by bounded PostgreSQL/PostGIS public aggregates)
- **Offline Storage (Future Phases):** IndexedDB
- **Internationalization:** `i18next` and `react-i18next`
- **Testing:** Vitest and React Testing Library
- **Deployment (Future Phase):** Cloudflare Pages (`*.pages.dev` free subdomain; custom domain optional)
- **Version Control:** Git / GitHub (always commit the dependency lockfile `package-lock.json`)

Do not introduce unnecessary libraries or deviate from the approved architecture without documenting the technical justification.

## 3. Financial & Infrastructure Constraints (Zero-Budget Rule)

- Zero paid external APIs.
- No OpenAI, Gemini, or other commercial AI inference APIs.
- No Google Maps API.
- No paid SMS OTP services.
- No services requiring mandatory payment cards or automatic paid upgrades.
- No paid UI templates.
- **Supabase Free Tier:** Bounded by free project limits (currently documented by Supabase as limited database size, file storage, monthly egress, and Edge Function invocations, plus project pausing after prolonged inactivity on free tier). Image compression on upload and aggregate caching are essential to preserve storage and egress.
- **Brevo SMTP Free Tier:** Transactional authentication emails rely on hosted Supabase custom SMTP via Brevo (`smtp-relay.brevo.com:587`), subject to Brevo free-tier daily quota (300 emails/day) and Supabase per-hour auth send caps; no custom domain purchase or paid business email is required. Production auth redirects (`*.pages.dev`) and email deliverability checks are deferred to Phase 16 (custom domain SPF/DKIM/DMARC DNS authentication remains optional if a custom domain is attached later). No Gmail personal SMTP relay or paid SMS OTP service is used.
- All essential functionality must remain developable and testable locally.
- Always document free-tier operational limits rather than promising unlimited scale.

## 4. Mandatory Design & Content Rules

RoadSense must feel like a trustworthy, engineered civic infrastructure platform.

### Strictly Prohibited

- Purple gradients.
- Pill-shaped buttons (`rounded-full` buttons, except the circular Ink Bleed theme toggle button and the blue Liquid Glass navigation controls inside `src/features/landing/components/LandingHeader.tsx`).
- Excessive border radii.
- Fake reviews, testimonials, ratings, or endorsements.
- Fake metrics, counters, hazard counts, or fabricated repair statistics.
- Vague AI startup marketing headlines.
- Emoji icons anywhere in the UI or documentation meant for users.
- Em dashes (`—`) in user-facing website copy.
- Excessive scroll animations or cursor animations.
- AI-generated filler photographs or decorative illustrations.
- Generic AI-generated marketing copy.
- Glassmorphism used for decoration.
- Excessive drop shadows or glowing effects.
- "Made with AI" or tool-generated branding.
- Buttons, links, or controls that pretend to work or lead to nonexistent pages.
- Placeholder functionality presented as completed.

### Required Design System Standards

- **Brand Primary:** Navy blue (`#142E4C` light primary).
- **Light Theme Palette:**
  - Page background: `#F8FAFC`
  - Card background: `#FFFFFF`
  - Primary text: `#0F172A`
  - Secondary text: `#475569`
  - Borders: `#E2E8F0`
  - Hazard accent: `#DC2626` (text paired with `#B91C1C` on tinted surfaces for WCAG AA contrast)
  - Pending verification accent: `#D97706` (text paired with `#B45309` / `#92400E` for WCAG AA contrast)
  - Verified repair: `#15803D`
- **Dark Theme Palette:**
  - Page background: `#0B0B0F`
  - Card background: `#121218`
  - Primary text: `#F2EFE8`
  - Secondary text: `#A1A1AA`
  - Borders: `#26262E`
  - Interactive accent: `#E4E4E7`
- **Themes:** Support Dark (default) and Light modes persisted locally, switched via the Ink Bleed theme toggle (`src/features/theme/`), with pre-paint initialization in `index.html` to prevent theme flash (FOUC).
- **Typography:** Locally bundled `Inter` (with system sans-serif fallback) for English and locally bundled `Noto Sans Telugu` (with Telugu-compatible system fallbacks) for Telugu. Ensure Telugu vowel signs, conjuncts, and line-heights render cleanly without vertical or horizontal clipping.
- **Components:** Rectangular buttons (`6px` corner radius), restrained spacing scale, minimal shadows, thin subtle borders, Lucide icons only, visible keyboard focus indicators (`focus-visible`), accessible `<label>` associations, responsive layouts, and status indicators that always pair text or icons with color.

## 5. Internationalization (i18n) Rules

- Support English (`en`, default) and Telugu (`te`) from Phase 1 onward.
- Store translations separately under `src/i18n/locales/en/` and `src/i18n/locales/te/`.
- Never hardcode user-facing strings inside UI components.
- Persist the selected language locally and update `document.documentElement.lang` whenever the language changes.
- Verify Telugu wrapping and visibility on narrow mobile screens (`360px`, `390px`).
- Keep a clear review marker/comment or tracking inventory for Telugu translations requiring native-speaker review before public launch.

## 6. Security, Environment Isolation & Trust Boundaries

Read and enforce `docs/SECURITY_BOUNDARIES.md` alongside the rules below:

- **Company Credential & Cloud SDK Isolation:** Never run `gcloud`, `gsutil`, or `bq` commands (including version/auth/project checks), never inspect or alter Google Cloud credentials, ADC, or Google Cloud config directories, and never use corporate projects, service accounts, or billing accounts.
- **Host & Profile Isolation:** Never dump system environment variables, query Windows Credential Manager or credential stores, inspect existing browser cookies/passwords/company profiles, modify global Git config or credential helpers, or modify system-wide tools without explicit developer permission.
- **Workspace Boundary & Isolated Auth:** Never access unrelated files or projects outside `C:\RoadSense`. Keep all implementation files, test data, and reports inside the RoadSense workspace. Do not initiate Google OAuth, Supabase, Cloudflare, or GitHub authentication during Phase 1, and future Google Sign-In configuration must use a separately authorized personal account in an isolated browser session. If a task requires a protected resource, stop and ask explicit permission. Do not inspect protected resources to test compliance.
- **Never hardcode credentials, API keys, or secrets** anywhere in source files or tests.
- **Never expose privileged Supabase keys** (`service_role` or admin secrets) in frontend code. Only public `anon`/publishable client keys belong in client bundles once Supabase is integrated, protected by strict PostgreSQL Row Level Security (RLS).
- **Untrusted Client Signals:** AI damage predictions (ONNX Runtime Web), OpenCV metrics, EXIF timestamps, and browser-computed scores are **untrusted inputs**, never proof of authenticity or ground truth.
- **Safety Epistemology:** Absence of hazard reports on any map or list never establishes that a road is safe. Surface clear disclaimers wherever report coverage is shown.
- Use `.env.example` for documented public client configuration and maintain `.gitignore` so `.env*` local secret files are never committed.
- Rotate any development-shared PostgreSQL passwords, Brevo SMTP keys, or Supabase secrets prior to public launch (`docs/LAUNCH_CHECKLIST.md`), and verify server-side auth password policies directly in the Supabase Dashboard (public `/auth/v1/settings` does not expose `minimum_password_length`).
- Never disable TypeScript checks, ESLint rules, or security checks to bypass errors.

## 7. Coding Conventions & Quality Gates

- Enable TypeScript `strict` mode (plus `noUncheckedIndexedAccess`, `noUnusedLocals`, `noUnusedParameters`, `exactOptionalPropertyTypes` where practical). Avoid `any`.
- Separate presentation components (`src/components/ui/`, `src/components/layout/`) from configuration (`src/config/`), domain logic (`src/features/`), hooks (`src/hooks/`), and utilities (`src/lib/`).
- Use meaningful, explicit file and symbol names. Keep components modular and single-purpose.
- Handle errors explicitly; avoid silent `catch` blocks.
- Keep `src/` organized by responsibility; do not create empty placeholder directories or dead files.
- Never execute destructive Git commands (`reset --hard`, `push --force`, etc.).
- Never report a test or check as passing unless you executed it after your latest edit and verified the output.

## 8. Required Verification Before Completing Any Change

1. `npm run typecheck` passes with zero errors.
2. `npm run lint` passes with zero errors or warnings.
3. `npm run format:check` passes.
4. `npm run test:run` executes all Vitest / React Testing Library tests cleanly.
5. `npm run build` produces a clean Vite production bundle.
6. Visual, responsive (`360px`, `390px`, `768px`, `1024px`, `1440px`), keyboard navigation, theme, i18n, and console checks are verified on the running dev server for UI changes.
