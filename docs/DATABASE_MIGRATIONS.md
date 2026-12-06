# RoadSense Database Migrations & Recovery Guide

## 1. Migration Workflow & Canonical Tooling

All PostgreSQL changes for RoadSense are stored as timestamped, version-controlled SQL migrations under `supabase/migrations/` and managed exclusively through the project-local **Supabase CLI** (`supabase` devDependency in `package.json`) invoked safely via `scripts/db/supabase_cli.py`.

**Single Canonical Apply Path:** Never apply production or hosted schema changes through competing mechanisms (such as ad-hoc Dashboard SQL edits alongside CLI migrations). All hosted schema state MUST remain reproducible solely from `supabase/migrations/*.sql` tracked in `supabase_migrations.schema_migrations`.

### Phase 3 Applied Migration Inventory

| Version          | Migration Filename                                                 | Responsibility                                                                                                                                                                                                                                       |
| ---------------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261202143001` | `20261202143001_enable_extensions_and_internal_schema.sql`         | Creates `app_internal` schema (`REVOKE ALL` from `PUBLIC`, `anon`, `authenticated`), enables `postgis` (`3.3.7`) and `vector` (`0.8.2`) inside `extensions`, and creates immutable `created_at` / `updated_at` trigger helpers.                      |
| `20261202143002` | `20261202143002_create_enums_and_reference_tables.sql`             | Creates all 11 domain ENUM types, `public.hazard_categories` (seeded with 6 official hazard categories), and `public.pilot_areas` (seeded with planned `nellore_ap_in` configuration with `boundary = NULL`, `boundary_enforcement_active = false`). |
| `20261202143003` | `20261202143003_create_identity_roles_and_reputation_tables.sql`   | Creates `public.profiles`, `public.user_roles`, `public.user_reputation`, and `app_internal.current_user_has_any_role(...)`.                                                                                                                         |
| `20261202143004` | `20261202143004_create_hazards_reports_images_tables.sql`          | Creates `public.hazards`, `public.hazard_reports`, and `public.report_images`, including WGS 84 `geography(Point, 4326)` checks, GiST/B-tree indexes, and private metadata constraints.                                                              |
| `20261202143005` | `20261202143005_create_confirmations_repairs_and_audit_tables.sql` | Creates `public.hazard_confirmations`, `public.repair_claims`, `public.repair_verifications`, `public.hazard_events`, and `public.moderation_actions`, plus anti-self-confirmation, anti-self-verification, and append-only audit triggers.          |
| `20261202143006` | `20261202143006_enable_rls_grants_views_and_spatial_functions.sql` | Revokes implicit privileges across all 13 tables, enables RLS everywhere, sets explicit table/column grants, creates `public.published_hazards` (`security_invoker = true`), and installs parameterized PostGIS search helpers.                      |
| `20261202143007` | `20261202143007_prepare_private_storage_buckets.sql`               | Creates private storage buckets `private-evidence-originals` and `private-evidence-redacted` (`public = false`, 10 MiB limit, JPEG/PNG/WebP allowlist) with zero permissive object policies until Phase 6.                                           |

### Phase 4 Applied Migration Inventory

| Version          | Migration Filename                                               | Responsibility                                                                                                                                                                                                                     |
| ---------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261202170001` | `20261202170001_phase4_account_provisioning_and_profile_rls.sql` | Installs `app_internal.handle_new_auth_user()` (`AFTER INSERT ON auth.users`) to idempotently provision `profiles`, `'citizen'` role in `user_roles`, and `'neutral'` `user_reputation`, plus `profiles_update_own` column grants. |
| `20261202170501` | `20261202170501_refine_handle_new_auth_user_whitespace.sql`      | Refines control-character and whitespace normalization in `handle_new_auth_user()` so tabs/newlines normalize cleanly to single spaces before stripping control chars.                                                             |

### Phase 5 Applied Migration Inventory

| Version          | Migration Filename                                  | Responsibility                                                                                                                                                                                       |
| ---------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261203140001` | `20261203140001_phase5_map_bbox_query_function.sql` | Installs bounded PostGIS bounding-box lookup RPC `public.find_published_hazards_in_bbox(...)` (`SECURITY INVOKER`) strictly over sanitized `public.published_hazards` with WGS 84/span/limit guards. |

### Phase 6 Applied Migration Inventory

| Version          | Migration Filename                                         | Responsibility                                                                                                                                                                                                                                                   |
| ---------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261203160001` | `20261203160001_phase6_reporting_workflow_and_storage.sql` | Adds application-defined 10 km Nellore coverage columns on `pilot_areas`, reporting draft/submission/image columns, `app_internal.reporting_policy` & `reporting_allowlist`, `TO authenticated` `storage.objects` policies, and Phase 6 `SECURITY DEFINER` RPCs. |

### Phase 7 Applied Migration Inventory

| Version          | Migration Filename                                           | Responsibility                                                                                                                                                                                                                                                                                                                |
| ---------------- | ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261203180001` | `20261203180001_phase7_duplicate_detection_and_matching.sql` | Adds `matching_status` + `fingerprint_trust_state` + server hash columns, 4-band perceptual B-tree indexes, `app_internal.duplicate_detection_config`, `duplicate_match_evaluations`, `hazard_report_links`, 3x3 sorted advisory lock matching engine, merge/split/reassign functions, and `public.retry_my_report_matching`. |

### Phase 8 Applied Migration Inventory (Historical — Retired in Phase 8C)

| Version          | Migration Filename                                     | Responsibility                                                                                                                                                                                                                                                  |
| ---------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261203200001` | `20261203200001_phase8_ai_analysis_and_embeddings.sql` | Historical experimental AI migration adding `ai_damage_analyses`, `report_image_embeddings`, `record_my_report_ai_analysis`, `get_my_report_ai_analysis`, and `find_similar_candidate_embeddings` (retired cleanly forward-only in Migration `20261204120001`). |

### Phase 8C Applied Migration Inventory

| Version          | Migration Filename                                             | Responsibility                                                                                                                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261204120001` | `20261204120001_phase8c_retire_ai_analysis_and_embeddings.sql` | Safely revokes privileges and drops retired AI RPCs, confirmed-empty `ai_damage_analyses` & `report_image_embeddings` tables, the empty NULL `report_images.embedding` column, and unused `vector` extension without `DROP CASCADE` or data loss, then refreshes PostgREST. |

### Phase 9 Applied Migration Inventory

| Version          | Migration Filename                                                     | Responsibility                                                                                                                                                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261204160001` | `20261204160001_phase9_evidence_verification_and_abuse_prevention.sql` | Enables `pg_net` & `pg_cron`; creates `app_internal` worker queue, moderation review queue, verification log, and reputation ledger tables; adds worker/assessment/verification/moderation RPCs; backfills unverified reports; schedules 5-min cron; adds `service_role`-only `public.worker_*` wrappers. |
| `20261204160002` | `20261204160002_phase9_hotfix_worker_cast_and_verification_gating.sql` | Adds explicit `image_privacy_status` / `evidence_processing_status` enum casts and tightens pilot allowlist, self-reporter blocking, and active-reputation confirmation weighting inside `submit_hazard_verification`.                                                                                    |
| `20261204160003` | `20261204160003_phase9_fix_hazard_report_links_column_ref.sql`         | Fixes `hazard_report_links` join column references (`new_hazard_id` / `previous_hazard_id`) and counts only `'updated'` verification actions toward the 24h max-3-edits limit.                                                                                                                            |
| `20261204160004` | `20261204160004_phase9_fix_record_reputation_signal_conflict.sql`      | Resolves PL/pgSQL `user_id` OUT-parameter conflict inside `app_internal.record_reputation_signal` via `ON CONSTRAINT user_reputation_pkey`.                                                                                                                                                               |

### Phase 10 Applied Migration Inventory

| Version          | Migration Filename                                                    | Responsibility                                                                                                                                                                                                                                       |
| ---------------- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261204200001` | `20261204200001_phase10_repair_verification_and_hazard_lifecycle.sql` | Adds lifecycle state matrix & transition trigger, `hazard_reopening_requests`, `repair_verification_action_log`, `job_kind = 'repair_evidence'`, deterministic repair assessment, citizen draft/finalize/withdraw/verify/reopen & staff review RPCs. |
| `20261204200002` | `20261204200002_phase10_restrict_repair_claims_select_columns.sql`    | Tightens `public.repair_claims` authenticated `SELECT` grants to safe non-staff columns (`decided_by`, `before_after_comparison`, `client_idempotency_key` withheld).                                                                                |
| `20261204200003` | `20261204200003_phase10_fix_split_report_action_type.sql`             | Restores `'split_restored'` ledger action type in `app_internal.split_report_from_canonical_hazard` alongside repair-claim safety checks.                                                                                                            |
| `20261204200004` | `20261204200004_phase10_fix_compare_repair_record_var.sql`            | Fixes `%ROWTYPE` field access inside `app_internal.compare_and_assess_repair_claim`.                                                                                                                                                                 |
| `20261204200005` | `20261204200005_phase10_qualify_moderation_queue_review_state.sql`    | Qualifies `mrq.review_state` inside `review_repair_claim_decision` and `review_hazard_reopening_decision`.                                                                                                                                           |

### Phase 11 (Retired) & Phase 11B Applied Migration Inventory

| Version                           | Migration Filename                                                        | Responsibility                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261205100001`–`20261205100005` | `20261205100001_phase11_admin_moderation_and_redaction.sql` (+4 hotfixes) | Historical Phase 11 staff moderation/redaction framework superseded forward-only in Phase 11B.                                                                                                                                                                                                                                                                |
| `20261205120001`                  | `20261205120001_phase11b_admin_removal_and_community_automation.sql`      | Removes moderator/admin roles (`trg_user_roles_citizen_only`) and approval/redaction RPCs, locks `public_display_approved = false`, automates publication of clean `evidence_validated` reports (`Unconfirmed`), adds configurable community consensus, daily `pg_cron` staleness (`roadsense-stale-hazards-daily`), and `app_internal.emergency_*` controls. |
| `20261205120002`                  | `20261205120002_phase11b_fix_report_images_rls_owner_helper.sql`          | Adds `SECURITY DEFINER` `app_internal.user_owns_report_image_parent(...)` for `report_images_select_own` RLS over column-withheld `requester_id`.                                                                                                                                                                                                             |
| `20261205120003`                  | `20261205120003_phase11b_fix_reputation_conflict_and_privacy_guard.sql`   | Fixes `ON CONFLICT ON CONSTRAINT user_reputation_pkey` inside `record_reputation_signal` and tightens `enforce_report_image_privacy_guard()` on INSERT/UPDATE.                                                                                                                                                                                                |

### Phase 12 Applied Migration Inventory

| Version          | Migration Filename                                                     | Responsibility                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261205150001` | `20261205150001_phase12_analytics_and_recurring_hazards.sql`           | Adds partial canonical analytics & recurrence indexes (`idx_hazards_published_canonical_analytics`, `idx_hazards_published_recurring`), bounded `app_internal.normalize_analytics_date_window`, and 5 public analytics RPCs (`get_public_analytics_overview`, `get_public_analytics_category_breakdown`, `get_public_analytics_trends`, `get_public_analytics_hotspots`, `get_public_recurring_hazards`). |
| `20261205150002` | `20261205150002_phase12_fix_category_breakdown_display_order_cast.sql` | Casts `hazard_categories.display_order::integer` inside `get_public_analytics_category_breakdown` for strict PostgreSQL `RETURN QUERY` parity.                                                                                                                                                                                                                                                            |

### Pre-Deployment Improvements (India Coverage & Immediate Worker Trigger)

| Version          | Migration Filename                                                | Responsibility                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `20261206120001` | `20261206120001_phase15b_india_coverage_and_immediate_worker.sql` | Activates `india_in` Survey of India / DataMeet `MultiPolygon` coverage (`app_internal.coverage_boundary_tiles` with `680` GIST tiles, `public.check_point_in_india_coverage`), widens bbox span limit to `45.0` deg, preserves legacy `nellore_ap_in`, adds `app_internal.request_immediate_evidence_processing` (`pg_net` cooldown/minute caps + `worker_budget_deferred` safe requeue), and wires immediate trigger calls on report/repair/verification finalizations while keeping `public_reporting_enabled = false`. |

## 2. Local Environment Configuration

1. Keep `DATABASE_URL` solely inside the Git-ignored `.env.database.local` file at the repository root (see `.env.example` for template documentation).
2. Require verified TLS (`?sslmode=verify-full&sslrootcert=C:/RoadSense/certs/prod-ca-2021.crt`, with `*.crt` Git-ignored).
3. Never use the `VITE_` prefix for `DATABASE_URL` or pass credentials on shell commands logged to files/reports.

## 3. Execution Runbook

Run scripts strictly in order from `C:\RoadSense`:

1. **Read-Only Preflight Check:**
   `python scripts/db/preflight.py`
   Confirms target identity (`faquosrouhllgxumhxlz`), PostgreSQL version, SSL state, installed/available extensions, and zero unexpected schema collisions.
2. **Transactional SQL Dry Run (Rolled Back):**
   `python scripts/db/dry_run.py`
   Executes all migrations inside a single rolled-back transaction (`BEGIN ... ROLLBACK`) before any hosted change.
3. **Official CLI Dry-Run Plan:**
   `python scripts/db/supabase_cli.py push --dry-run`
4. **Apply Pending Migrations:**
   `python scripts/db/supabase_cli.py push`
5. **Post-Migration Verification & Type Generation:**
   - `python scripts/db/run_security_tests.py` (executes role-scoped security, constraint, and spatial checks inside a rolled-back transaction while snapshotting `auth.users`, `profiles`, `user_roles`, `user_reputation`, and `hazards` counts before and after rollback to confirm zero modification to real user rows).
   - `python scripts/db/inspect_schema.py` (verifies extensions, indexes, grants, RLS policies, buckets, and zero leftover test fixtures).
   - `python scripts/db/supabase_cli.py gen-types --out src/types/database.generated.ts` (regenerates Supabase TypeScript definitions cleanly).

## 4. Recovery & Rollback Procedures

- **Do Not Reset Hosted Environments:** Never run `supabase db reset` or drop unrelated schemas/extensions against the shared/hosted RoadSense project.
- **Additive Forward Fixes:** Once a timestamped migration is applied and recorded in `supabase_migrations.schema_migrations`, remediate schema issues using a **new** forward timestamped migration (`supabase/migrations/<new_ts>_...sql`) rather than mutating committed migration history.
- **Partial Failure Handling:** Because each migration file uses standard PostgreSQL DDL/DML executed transactionally by `supabase db push`, an error inside a migration rolls back that failing migration cleanly before recording it in `schema_migrations`. Diagnose and correct the failing script rather than re-running blind patches.
- **Supabase Free-Tier Backup Limits:** Free-tier Supabase projects do **not** include automated point-in-time recovery (PITR) or paid automated backup retention. Take periodic logical schema/metadata backups locally (stored safely outside Git) prior to major migrations once live citizen records exist.
