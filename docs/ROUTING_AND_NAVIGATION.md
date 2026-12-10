# RoadSense Routing and Navigation Architecture

This document defines the centralized route registry, responsive navigation shell, availability boundaries, localization rules, and future hosting requirements for **RoadSense**.

## 1. Centralized Route Inventory

All application routes are declared in a single typed registry at `src/config/routes.ts` (`APP_ROUTES` and `ROUTE_PATHS`), ensuring navigation links, browser titles, icons, access levels, and unavailable-feature views stay synchronized without duplication. In development builds only (`import.meta.env.DEV`), `/dev/auth-matrix` mounts an internal two-user HTTP verification harness excluded from production bundles (where it resolves to `*` 404). Non-home routes use `React.lazy` code splitting alongside vendor chunking so initial `/` visits defer `@supabase/supabase-js` unless PKCE/OAuth/recovery callback tokens are present on load.

| Path                        | Purpose                     | Status      | Target Phase     | Access Level  | Nav Visibility                                  |
| --------------------------- | --------------------------- | ----------- | ---------------- | ------------- | ----------------------------------------------- |
| `/`                         | Public overview             | Implemented | Phase 2          | Public        | Primary navigation                              |
| `/about`                    | About RoadSense             | Implemented | Phase 2          | Public        | Primary navigation                              |
| `/guide`                    | Reporting guide             | Implemented | Phase 2          | Public        | Primary navigation                              |
| `/map`                      | Interactive hazard map      | Implemented | Phase 5          | Public        | Primary navigation                              |
| `/report`                   | Submit road hazard          | Implemented | Phase 6          | Authenticated | Primary navigation (`ProtectedRoute`)           |
| `/hazards/:hazardId`        | Individual hazard details   | Implemented | Phase 5 / 9 / 10 | Public        | Hidden (dynamic detail route)                   |
| `/hazards/:hazardId/repair` | Submit hazard repair claim  | Implemented | Phase 10         | Authenticated | Hidden (linked from hazard detail)              |
| `/repairs`                  | Repair tracking & lifecycle | Implemented | Phase 10         | Public        | Primary navigation                              |
| `/analytics`                | Road hazard analytics       | Implemented | Phase 12         | Public        | Primary navigation                              |
| `/my-reports`               | Personal reporting history  | Implemented | Phase 6          | Authenticated | Account nav (authenticated state only)          |
| `/my-reports/:reportId`     | Submitted report details    | Implemented | Phase 6          | Authenticated | Hidden (dynamic owner detail route)             |
| `/login`                    | Account sign-in             | Implemented | Phase 4          | Public        | Account nav (guest state only)                  |
| `/register`                 | Account registration        | Implemented | Phase 4          | Public        | Account nav (guest state only)                  |
| `/verify-email`             | Email verification notice   | Implemented | Phase 4          | Public        | Hidden (signup/login flow route)                |
| `/auth/callback`            | OAuth / email PKCE handler  | Implemented | Phase 4          | Public        | Hidden (callback exchange route)                |
| `/forgot-password`          | Password recovery request   | Implemented | Phase 4          | Public        | Hidden (linked from `/login`)                   |
| `/reset-password`           | Recovery password update    | Implemented | Phase 4          | Recovery Gate | Hidden (recovery session gated)                 |
| `/account`                  | Contributor profile/account | Implemented | Phase 4          | Authenticated | Account nav (authenticated state only)          |
| `/privacy`                  | Privacy Policy              | Implemented | Phase 14         | Public        | Footer, legal onboarding & auth cards           |
| `/terms`                    | Terms and Conditions        | Implemented | Phase 14         | Public        | Footer, legal onboarding & auth cards           |
| `/community-guidelines`     | Community Guidelines        | Implemented | Phase 14         | Public        | Footer, legal onboarding & auth cards           |
| `*`                         | Unknown route recovery      | Implemented | Phase 1 / 2      | Public        | Catch-all 404 page (includes retired `/admin*`) |

## 2. Public vs. Future Authenticated & Role-Gated Routes

- **Public Routes:** `/`, `/about`, `/guide`, `/map`, `/hazards/:hazardId`, `/repairs`, `/analytics`, `/privacy`, `/terms`, `/community-guidelines`, `/login`, `/register`, `/verify-email`, `/auth/callback`, `/forgot-password` (implemented).
- **Recovery-Gated Route:** `/reset-password` blocks password update forms unless an active recovery session / link exchange exists.
- **Authenticated Routes:** `/account`, `/report`, `/hazards/:hazardId/repair`, `/my-reports`, and `/my-reports/:reportId` (implemented via `ProtectedRoute`), enforced by verified Supabase Auth JWTs, PostgreSQL Row Level Security (RLS), and Phase 6/10 pilot allowlist and rate-limit RPCs.
- **Citizen-Only Architecture (Phase 11B):** Application `/admin` routes, staff navigation items, and admin/moderator UI consoles were permanently retired in Phase 11B. Direct requests to `/admin` or any `/admin/*` subpath render `NotFoundPage` (`<h1>Page not found</h1>`).
- **Authorization Boundary:** Hiding navigation items or redirecting routes in React is strictly a UX concern and **never** an authorization mechanism. Server-side authorization rests exclusively on Supabase Auth JWTs, PostgreSQL RLS policies, citizen-only role triggers, and database consensus functions.

## 3. Unavailable-Feature Behavior

- When upcoming navigation items exist in `UPCOMING_NAV_ROUTES`, `NavigationItem` renders them as non-interactive `<div aria-disabled="true">` items with explicit `Phase X` badges instead of clickable dead links or fake buttons; when `UPCOMING_NAV_ROUTES` is empty, `Sidebar` and `MobileNavigation` omit the upcoming section heading cleanly.
- Direct URL requests to reserved unavailable routes (`/unavailable` or any module configured with `status: "planned"`) render `FeatureUnavailablePage` (`FeatureUnavailable`), explaining the target phase and offering working links back to `/` and `/guide`.
- Truly invalid paths (`*`) and retired `/admin*` paths render `NotFoundPage` (`<h1>Page not found</h1>`) with working recovery links to `/`, `/about`, and `/guide`.

## 4. Responsive Navigation Architecture

The shell (`AppShell.tsx`) adapts cleanly across desktop, tablet, and mobile breakpoints without horizontal overflow:

- **Desktop (`>= 1024px`, `lg:`):** Compact `60px` (`min-h-15`) top `Header` (brand mark, India coverage badge, compact account navigation, circular Ink Bleed ThemeSwitcher, LanguageSwitcher) paired with a fixed `248px` (`lg:w-[248px]`) left `Sidebar` containing `Platform` links, non-interactive `Planned Modules`, and reactive `Account` links (`Sign In` / `Create Account` for guests, `Account` when signed in).
- **Tablet (`768px` to `1023px`, `md:`):** Compact horizontal navigation strip (`hidden md:block lg:hidden`) inside `Header` displaying available primary links with flex wrapping to accommodate longer Telugu labels cleanly.
- **Mobile (`< 768px`, including `360px`, `390px`, and `1440px` at `200%` zoom = `720px` CSS width):** Accessible `MobileNavigation` drawer powered by `radix-ui` `Dialog` displaying compact connection/draft status and optional PWA install action:
  - Clearly labeled `"Menu"` / `"మెను"` trigger button with `aria-expanded` and `aria-controls`.
  - Focus trapping inside the open drawer, `Escape`-to-close, backdrop blocking of background content, and automatic focus restoration to the trigger button upon close.
  - Automatic closing when a route is selected, when browser history changes `location.pathname`, or when viewport width crosses `>= 768px`.

## 5. Route Localization & Accessibility

- Active `<NavLink>` items receive `aria-current="page"` and high-contrast primary background styling.
- `AppShell` updates `document.title` dynamically from `resolveTitleKeyForPath(location.pathname)` in both `en` and `te`, announces route transitions via a visually hidden `aria-live="polite"` region, and shifts programmatic focus to `<main id="main-content" tabIndex={-1}>` on route changes while preserving the top skip-to-content link.
- All navigation, route titles, unavailable messages, and 404 actions are externalized in `src/i18n/locales/en/common.json` and `src/i18n/locales/te/common.json` (flagged for native Telugu speaker review in `src/i18n/locales/te/TRANSLATION_REVIEW.md`).

## 6. Future Cloudflare Pages SPA Fallback Requirement

RoadSense uses React Router `BrowserRouter` for clean URLs (`/about`, `/guide`, `/map`, `/analytics`, `/hazards/:hazardId`). When deployed to **Cloudflare Pages** (`*.pages.dev` free subdomain; custom domain optional) in Phase 16, static hosting must be configured with SPA fallback routing (e.g., serving `dist/index.html` with HTTP `200` for unknown static file paths while preserving real static asset 404s or configuring `_redirects` / Cloudflare Pages SPA mode) so direct refreshes and shared links to client-side routes load the React application rather than a host-level 404 page. Public deployment and production auth/email deliverability checks remain deferred to Phase 16 launch checklist sign-off.
