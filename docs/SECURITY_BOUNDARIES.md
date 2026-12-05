# RoadSense Environment Isolation & Security Boundaries

This policy establishes mandatory, permanent isolation between **RoadSense** and any corporate, personal, or pre-existing local credentials on developer machines. Every contributor and coding agent must adhere to these boundaries without exception.

## 1. Company Credential & Google Cloud SDK Isolation

Developer workstations may contain pre-authenticated corporate tools (including Google Cloud SDK credentials). RoadSense must **never** touch, read, invoke, or piggyback on those accounts or environments.

### Strictly Prohibited Actions

- **No Google Cloud SDK Usage:** Never execute `gcloud`, `gsutil`, `bq`, or any Google Cloud SDK commands, including version checks, authentication checks, or project listings.
- **No Credential or ADC Access:** Never inspect, modify, copy, delete, or revoke existing Google Cloud credentials, Application Default Credentials (ADC), or Google Cloud configuration directories.
- **No Corporate Cloud Resources:** Never use existing Google Cloud projects, service accounts, billing accounts, or corporate infrastructure.
- **No Credential Discovery:** Never read, search for, or print corporate credentials, never dump system environment variables, and never query Windows Credential Manager or host credential stores.
- **No Existing Browser Profile Access:** Never access existing browser cookies, saved passwords, or authenticated company browser profiles. Browser verification must always run inside an isolated, clean browser session without company account access.
- **No Global Tool or Auth Modification:** Never modify global Git configuration, credential helpers, or existing authentication sessions, and never install, uninstall, upgrade, or modify system-wide development tools without explicit developer permission.
- **No Premature External Auth or Deployment:** Do not initiate Google OAuth, Supabase, Cloudflare, or GitHub authentication during Phase 1, and never deploy RoadSense using existing company accounts or infrastructure.
- **No Out-of-Workspace Filesystem Access:** Never access unrelated files or projects outside `C:\RoadSense`.

## 2. Permitted Local Workspace Operations

- Keep all project implementation files, configuration, test data, and reports inside the `C:\RoadSense` workspace.
- Ordinary execution of already-installed Node.js and project-scoped npm scripts (`npm run typecheck`, `npm run lint`, `npm run format:check`, `npm run test:run`, `npm run build`, `npm run dev`, `npm run preview`, `npm audit`) is permitted within `C:\RoadSense`.
- If a task requires access to a protected resource, stop immediately and request explicit developer permission rather than attempting any workaround.

## 3. Future Authentication & OAuth Separation

- Future Google Sign-In integration (Phase 4+) must be provisioned strictly under a **separately authorized personal account** using free-tier OAuth credentials and verified inside an **isolated browser session**.
- Google Cloud SDK (`gcloud`, `gsutil`, `bq`, ADC) must remain completely untouched throughout the entire RoadSense project lifecycle.
- Do **not** inspect protected resources or credential stores to verify compliance with this policy.
