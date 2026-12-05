# RoadSense Database Schema Architecture

## 1. Target Environment & PostgreSQL Platform

- **Database Engine:** PostgreSQL 17.12 (`aarch64-unknown-linux-gnu`)
- **Platform:** Personal RoadSense Supabase Free-tier project (`faquosrouhllgxumhxlz`)
- **Schemas Used:**
  - `public`: Core application tables (14 domain tables), domain `ENUM` types, sanitized `published_hazards` view (`security_invoker = true`), and parameterized public spatial query `public.find_published_hazards_within_meters`.
  - `extensions`: Houses `postgis` (`3.3.7`), `pgcrypto` (`1.3`), `uuid-ossp` (`1.1`), and `pg_stat_statements` (`1.11`) so extension metadata (`spatial_ref_sys`, etc.) never clutters the Data API `public` namespace (`vector` extension was cleanly retired in Phase 8C Migration `20261204120001`).
  - `app_internal`: Isolated schema holding privileged trigger functions, internal authorization role predicate (`app_internal.current_user_has_any_role`), and internal duplicate-candidate triage query (`app_internal.find_nearby_hazard_candidates`). Direct schema/table access is revoked from `PUBLIC` and `anon`.
  - `auth` and `storage`: Supabase-managed identity and object storage schemas referenced cleanly via foreign keys (`auth.users(id)`) and private storage buckets (`storage.buckets`).
  - `supabase_migrations`: Tracks versioned migration execution history (`schema_migrations`).

## 2. Entity Relationship Diagram

```mermaid
erDiagram
  auth_users ||--o| profiles : "1:0..1 (CASCADE)"
  auth_users ||--o{ user_roles : "1:0..N (CASCADE)"
  auth_users ||--o| user_reputation : "1:0..1 (CASCADE)"

  hazard_categories ||--o{ hazards : "categorizes (RESTRICT)"
  hazard_categories ||--o{ hazard_reports : "reported_as (RESTRICT)"
  pilot_areas ||--o{ hazards : "scopes (RESTRICT)"

  hazards ||--o{ hazards : "canonical_merge (SET NULL)"
  hazards ||--o{ hazard_reports : "backed_by (RESTRICT)"
  hazards ||--o{ hazard_confirmations : "confirmed_by (RESTRICT)"
  hazards ||--o{ repair_claims : "repair_targeted (RESTRICT)"
  hazards ||--o{ hazard_reopening_requests : "reopening_requested (RESTRICT)"
  hazards ||--o{ hazard_events : "audit_trail (RESTRICT)"

  auth_users ||--o{ hazard_reports : "submits (SET NULL)"
  hazard_reports ||--o{ report_images : "attaches (RESTRICT)"
  auth_users ||--o{ report_images : "uploads (SET NULL)"

  auth_users ||--o{ hazard_confirmations : "confirms (SET NULL)"
  report_images ||--o{ hazard_confirmations : "evidences (SET NULL)"

  auth_users ||--o{ repair_claims : "claims (SET NULL)"
  report_images ||--o{ repair_claims : "before_photo (SET NULL)"
  report_images ||--o{ repair_claims : "after_photo (SET NULL)"
  repair_claims ||--o{ repair_verifications : "reviewed_by (RESTRICT)"

  auth_users ||--o{ repair_verifications : "verifies (SET NULL)"
  report_images ||--o{ repair_verifications : "evidences (SET NULL)"

  auth_users ||--o{ moderation_actions : "acts (SET NULL)"
  hazard_events ||--o{ user_reputation : "last_event (SET NULL)"
  moderation_actions ||--o{ user_reputation : "last_moderation (SET NULL)"
```

## 3. Core Entities Overview (14 Tables + 1 Public View)

1. **`public.hazard_categories`**: Controlled reference table defining the 6 valid infrastructure categories (`pothole`, `road_crack`, `damaged_divider`, `damaged_road_sign`, `suspected_missing_road_sign`, `other_road_infrastructure_hazard`). Documents baseline-evidence and manual-review flags (`requires_baseline_evidence = true` for suspected missing signs).
2. **`public.pilot_areas`**: Configurable geographic coverage catalog. Seeds `nellore_ap_in` (Nellore, Andhra Pradesh, IN) with `boundary = NULL`, `boundary_enforcement_active = false`, `reporting_enabled = false`, and `is_active = false` until an authoritative administrative boundary polygon is verified. Migration `20261203160001` adds application-defined radius coverage columns (`coverage_mode = 'radius'`, `coverage_center = (14.4493717, 79.9873763)`, `coverage_radius_meters = 10000`) enforced by Phase 6 draft creation.
3. **`public.profiles`**: Minimal user preferences (`display_name`, `preferred_language`) keyed 1:1 to `auth.users(id)`. Deliberately stores no email, phone, password, precise user GPS, or role data. Provisioned automatically on signup via `app_internal.handle_new_auth_user()` with narrow `authenticated` `UPDATE (display_name, preferred_language)` column grants.
4. **`public.user_roles`**: Server-controlled authorization role table constrained strictly to `'citizen'` via `trg_user_roles_citizen_only` (`moderator` and `administrator` assignments permanently disabled in Phase 11B) and isolated from `profiles`. Supports active and revoked role records (`uq_user_roles_active_user_role`). Zero active staff roles exist.
5. **`public.user_reputation`**: Prepares neutral foundation (`reputation_score = 0.00`, `reputation_state = 'neutral'`, `last_recalculated_at = NULL`) with optional history pointers to `hazard_events` and `moderation_actions`. No scoring formula is active in Phase 3.
6. **`public.hazards`**: Canonical road hazard record independent of duplicate reports. Separates `lifecycle_status` (`reported` .. `rejected`) from `moderation_status` (`pending_review`, `published`, `held`, `rejected`, `archived`). Stores `extensions.geography(Point, 4326)` synchronized and cross-checked with `latitude` and `longitude`. Severity and confidence remain nullable/uncertain (`unassessed`) until validated evidence is processed.
7. **`public.hazard_reports`**: Individual citizen submission record. Preserves original citizen coordinates (`reported_location`), `location_source` (`browser_gps | manual_pin | gps_adjusted`), GPS accuracy, separated `client_captured_at` vs `server_received_at`, `submitted_at`, optional `landmark_note` (`<= 200` chars) and `description` (`<= 1000` chars), `client_idempotency_key` deduplication `(reporter_id, client_idempotency_key)`, `expires_at` draft TTL, and retention of source reports after canonical hazard merges.
8. **`public.report_images`**: Storage metadata for photos held in private Supabase Storage buckets (`private-evidence-originals` tightened to `1 MiB` in Phase 6; `private-evidence-redacted` up to `10 MiB`). Enforces MIME allowlist (`image/jpeg`, `image/png`, `image/webp`), SHA-256 checksums, `perceptual_hash` (`dhash_v1`), server-verified fingerprint columns (`server_sha256_checksum`, `server_perceptual_hash`, `fingerprint_trust_state`), `capture_source` (`camera_capture | gallery_file`), single hazard photo per report (`uq_report_images_single_hazard_photo`), redaction/privacy state, and EXIF strip flag (`false` until server verification). Unused Phase 3 `embedding` column was retired in Phase 8C (`20261204120001`). Stores zero raw image binaries (`bytea`) and zero raw EXIF dumps.

Additional internal policy tables (`app_internal` schema, hidden from `anon`/`authenticated`):

- **`app_internal.reporting_policy`**: Singleton configuration enforcing `public_reporting_enabled = false` by default, hourly (`5`), daily (`20`), concurrent active draft (`3`), photo per report (`1`), compressed byte cap (`1 MiB`), and draft expiration (`60 min`).
- **`app_internal.reporting_allowlist`**: Operator-controlled tester allowlist granting reporting access while `public_reporting_enabled = false`.
- **`app_internal.duplicate_detection_config`**: Singleton versioned heuristic matching thresholds (`v1.0.0`, `50–100 m` search envelope, `45 m` max GPS uncertainty cap, `60 m` recurrence horizon, `<= 10` dHash near-match cap, `72` strong-match heuristic threshold, `15`-point single-leader margin).
- **`app_internal.duplicate_match_evaluations`**: Immutable audit trail of candidate evaluations, distances, GPS uncertainty, heuristic score breakdown (`score_components`), evidence trust states, and reuse/recurrence flags (zero `anon`/`authenticated` visibility).
- **`app_internal.hazard_report_links`**: Append-only report-to-hazard assignment, auto-link, merge, split, and manual reassignment ledger.
- **`app_internal.evidence_processing_jobs` & `worker_scheduler_config`**: Durable server-side binary evidence processing queue (`UNIQUE (image_id, image_version)`), worker lease/backoff state, CPU/wall timing telemetry, and `pg_cron`/`pg_net` dispatch configuration with empty-queue short-circuiting.
- **`app_internal.moderation_review_queue` & `community_consensus_config`**: Strictly private internal queues/thresholds (`REVOKE ALL` from `anon`/`authenticated`; `service_role` only). `community_consensus_config` enforces `min_account_age_hours = 48`, `min_hazard_confirmations = 2`, `min_repair_confirmations = 2`, `min_reopen_confirmations = 2`, `min_observation_separation_minutes = 30`, `stale_after_days = 60`, and `active_reputation_min_score = 3.00`.
- **`app_internal.verification_action_log`, `repair_verification_action_log` & `reputation_events`**: Internal audit ledgers backing per-hazard/per-claim verification cooldown/edit/rate caps, burst detection, and explainable `user_reputation` updates.

9. **`public.hazard_confirmations`**: Records citizen confirmations/disputes per hazard observation cycle (`confirmation_epoch`). Prevents duplicate confirmations by the same account in the same cycle (`uq_hazard_confirmations_user_cycle`) and prevents an original reporter from marking their own report as independent evidence (`trg_hazard_confirmations_integrity`).
10. **`public.repair_claims`**: Records claims that a hazard has been repaired with lifecycle episode tracking, before/after `report_images` links, idempotency, draft/submitted/withdrawn states, deterministic before/after assessment signals (`before_after_comparison` withheld from citizen `SELECT`), and strict `uq_repair_claims_one_open_per_hazard`. Submitting a claim never automatically transitions `hazards.lifecycle_status` to `repair_verified`.
11. **`public.repair_verifications`**: Independent reviews (`confirmed_repaired`, `incomplete_repair`, `still_damaged`, `inconclusive`) on a `repair_claims` row with `lifecycle_episode`, `vote_weight`, and reputation snapshots. Prevents claimant self-verification (`trg_repair_verifications_integrity`) and duplicate verifier voting (`uq_repair_verifications_claim_verifier`) while allowing conflicting independent outcomes.
12. **`public.hazard_reopening_requests`**: Structured citizen reopening requests (`recurring_damage`, `incomplete_repair_observed`, `incorrectly_marked_resolved`) backed by fresh post-resolution photos (`supporting_image_id` or `evidence_report_id`) on `Community Resolved` hazards, automatically reopening via `evaluate_reopening_consensus` once time-separated threshold support accumulates.
13. **`public.hazard_events`**: Append-only lifecycle event ledger (`UPDATE`/`DELETE` blocked via `trg_hazard_events_append_only` except `ON DELETE SET NULL` user anonymization) capturing creation, confirmations, consensus verification, status changes (`lifecycle_episode`), merges/splits, repair workflow, reopening, and emergency containment.
14. **`public.moderation_actions`**: Internal append-only audit table (`SELECT` revoked from `anon` and `authenticated` in Phase 11B; readable strictly by DB owner / `service_role`) recording DB-only `infrastructure_owner` emergency containment actions (`emergency_hold`, `emergency_archive`, `emergency_reject`, `emergency_restrict_user`, `emergency_restore_user`) alongside historical audit entries.
15. **`public.published_hazards` (View)**: `WITH (security_invoker = true)` sanitized read projection joining published, non-rejected hazards with active categories and Phase 10 episode metadata.

## 4. Index Inventory (PostgreSQL Verified)

| Table                  | Index Name                                    | Kind / Definition Summary                                                                                               |
| ---------------------- | --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `hazard_categories`    | `hazard_categories_pkey`                      | B-tree UNIQUE (`id`)                                                                                                    |
| `hazard_categories`    | `hazard_categories_code_key`                  | B-tree UNIQUE (`code`)                                                                                                  |
| `hazard_categories`    | `hazard_categories_translation_key_key`       | B-tree UNIQUE (`translation_key`)                                                                                       |
| `pilot_areas`          | `pilot_areas_pkey`                            | B-tree UNIQUE (`id`)                                                                                                    |
| `pilot_areas`          | `pilot_areas_code_key`                        | B-tree UNIQUE (`code`)                                                                                                  |
| `pilot_areas`          | `idx_pilot_areas_boundary_gist`               | GiST spatial (`boundary`) `WHERE (boundary IS NOT NULL)`                                                                |
| `profiles`             | `profiles_pkey`                               | B-tree UNIQUE (`id`)                                                                                                    |
| `user_roles`           | `user_roles_pkey`                             | B-tree UNIQUE (`id`)                                                                                                    |
| `user_roles`           | `uq_user_roles_active_user_role`              | B-tree UNIQUE (`user_id`, `role`) `WHERE (revoked_at IS NULL)`                                                          |
| `user_roles`           | `idx_user_roles_user_id_active`               | B-tree (`user_id`) `WHERE (revoked_at IS NULL)`                                                                         |
| `user_reputation`      | `user_reputation_pkey`                        | B-tree UNIQUE (`user_id`)                                                                                               |
| `hazards`              | `hazards_pkey`                                | B-tree UNIQUE (`id`)                                                                                                    |
| `hazards`              | `idx_hazards_location_gist`                   | GiST spatial (`location`)                                                                                               |
| `hazards`              | `idx_hazards_moderation_lifecycle`            | B-tree (`moderation_status`, `lifecycle_status`)                                                                        |
| `hazards`              | `idx_hazards_category_id`                     | B-tree (`category_id`)                                                                                                  |
| `hazards`              | `idx_hazards_pilot_area_id`                   | B-tree (`pilot_area_id`) `WHERE (pilot_area_id IS NOT NULL)`                                                            |
| `hazards`              | `idx_hazards_canonical_hazard_id`             | B-tree (`canonical_hazard_id`) `WHERE (canonical_hazard_id IS NOT NULL)`                                                |
| `hazards`              | `idx_hazards_last_observed_desc`              | B-tree (`last_observed_at DESC`)                                                                                        |
| `hazards`              | `idx_hazards_published_canonical_analytics`   | Partial B-tree (`category_id`, `lifecycle_status`, `first_observed_at DESC`) on canonical published rows                |
| `hazards`              | `idx_hazards_published_recurring`             | Partial B-tree (`last_reopened_at DESC`, `first_observed_at DESC`) where `reopen_count > 0` on canonical published rows |
| `hazard_reports`       | `hazard_reports_pkey`                         | B-tree UNIQUE (`id`)                                                                                                    |
| `hazard_reports`       | `idx_hazard_reports_location_gist`            | GiST spatial (`reported_location`)                                                                                      |
| `hazard_reports`       | `uq_hazard_reports_reporter_idempotency`      | B-tree UNIQUE (`reporter_id`, `client_idempotency_key`)                                                                 |
| `hazard_reports`       | `idx_hazard_reports_reporter_created_desc`    | B-tree (`reporter_id`, `created_at DESC`) `WHERE (reporter_id IS NOT NULL)`                                             |
| `hazard_reports`       | `idx_hazard_reports_hazard_id`                | B-tree (`hazard_id`) `WHERE (hazard_id IS NOT NULL)`                                                                    |
| `hazard_reports`       | `idx_hazard_reports_moderation_received_desc` | B-tree (`moderation_state`, `server_received_at DESC`)                                                                  |
| `hazard_reports`       | `idx_hazard_reports_reporter_state_submitted` | B-tree (`reporter_id`, `submission_state`, `submitted_at DESC`) `WHERE (reporter_id IS NOT NULL)`                       |
| `hazard_reports`       | `idx_hazard_reports_draft_expires`            | B-tree (`expires_at`) `WHERE (submission_state = 'draft_pending_evidence')`                                             |
| `report_images`        | `report_images_pkey`                          | B-tree UNIQUE (`id`)                                                                                                    |
| `report_images`        | `uq_report_images_single_hazard_photo`        | B-tree UNIQUE (`report_id`) `WHERE (evidence_role = 'hazard_report')`                                                   |
| `report_images`        | `uq_report_images_bucket_object`              | B-tree UNIQUE (`storage_bucket`, `storage_object_path`)                                                                 |
| `report_images`        | `idx_report_images_report_id`                 | B-tree (`report_id`)                                                                                                    |
| `report_images`        | `idx_report_images_sha256`                    | B-tree (`sha256_checksum`)                                                                                              |
| `report_images`        | `idx_report_images_privacy_validation`        | B-tree (`privacy_status`, `validation_status`)                                                                          |
| `hazard_confirmations` | `hazard_confirmations_pkey`                   | B-tree UNIQUE (`id`)                                                                                                    |
| `hazard_confirmations` | `uq_hazard_confirmations_user_cycle`          | B-tree UNIQUE (`hazard_id`, `confirming_user_id`, `confirmation_epoch`)                                                 |
| `hazard_confirmations` | `idx_hazard_confirmations_hazard_id_created`  | B-tree (`hazard_id`, `created_at DESC`)                                                                                 |
| `hazard_confirmations` | `idx_hazard_confirmations_user_id`            | B-tree (`confirming_user_id`) `WHERE (confirming_user_id IS NOT NULL)`                                                  |
| `repair_claims`        | `repair_claims_pkey`                          | B-tree UNIQUE (`id`)                                                                                                    |
| `repair_claims`        | `idx_repair_claims_hazard_id_submitted`       | B-tree (`hazard_id`, `server_submitted_at DESC`)                                                                        |
| `repair_claims`        | `idx_repair_claims_claimant_id`               | B-tree (`claimant_id`) `WHERE (claimant_id IS NOT NULL)`                                                                |
| `repair_claims`        | `idx_repair_claims_review_state`              | B-tree (`review_state`, `server_submitted_at DESC`)                                                                     |
| `repair_verifications` | `repair_verifications_pkey`                   | B-tree UNIQUE (`id`)                                                                                                    |
| `repair_verifications` | `uq_repair_verifications_claim_verifier`      | B-tree UNIQUE (`repair_claim_id`, `verifier_id`)                                                                        |
| `repair_verifications` | `idx_repair_verifications_claim_id`           | B-tree (`repair_claim_id`, `created_at DESC`)                                                                           |
| `repair_verifications` | `idx_repair_verifications_verifier_id`        | B-tree (`verifier_id`) `WHERE (verifier_id IS NOT NULL)`                                                                |
| `hazard_events`        | `hazard_events_pkey`                          | B-tree UNIQUE (`id`)                                                                                                    |
| `hazard_events`        | `idx_hazard_events_hazard_id_occurred`        | B-tree (`hazard_id`, `occurred_at DESC`)                                                                                |
| `hazard_events`        | `idx_hazard_events_event_type_occurred`       | B-tree (`event_type`, `occurred_at DESC`)                                                                               |
| `moderation_actions`   | `moderation_actions_pkey`                     | B-tree UNIQUE (`id`)                                                                                                    |
| `moderation_actions`   | `idx_moderation_actions_target_created`       | B-tree (`target_type`, `target_id`, `created_at DESC`)                                                                  |
| `moderation_actions`   | `idx_moderation_actions_actor_created`        | B-tree (`actor_user_id`, `created_at DESC`) `WHERE (actor_user_id IS NOT NULL)`                                         |

## 5. Geospatial Query Foundations & Duplicate Detection Rules

- **Coordinate System & Ordering:** All stored point locations use `extensions.geography(Point, 4326)` (WGS 84) with `(longitude, latitude)` argument ordering to `ST_MakePoint`. Explicit table `CHECK` constraints verify `ST_SRID = 4326`, `ST_IsValid`, `NOT ST_IsEmpty`, `GeometryType = 'POINT'`, coordinate ranges, and numeric agreement (`< 1e-7`) between `(longitude, latitude)` columns and the geography point so accidental latitude/longitude swaps fail immediately.
- **Meter-Based Query Functions:**
  - `public.find_published_hazards_within_meters` / `public.find_published_hazards_in_bbox` (`SECURITY INVOKER`): safe public/citizen spatial queries filtered by RLS (`moderation_status = 'published'` and `lifecycle_status <> 'rejected'`).
  - `app_internal.find_nearby_hazard_candidates` & `app_internal.evaluate_report_duplicate_matching` (`REVOKE ALL` from `anon`/`authenticated`; `service_role` only): internal PostGIS candidate retrieval and conservative heuristic duplicate matching.
- **Phase 7 Duplicate Detection Rules (Active):** Matching enforces sorted 3x3 cell category-scoped advisory locking and combines:
  1. **Reported GPS uncertainty (`compute_effective_uncertainty_meters`)** blocking auto-linking above `45 m`.
  2. **Hazard categories & pilot boundaries** keeping distinct categories independent at identical coordinates.
  3. **Nearby distinct defects (`> 35 m`, differing visuals)** creating separate private canonical candidates (`pending_review`).
  4. **Exact SHA-256 & 64-bit `dhash_v1` trust separation** strictly requiring `server_verified` on both sides before auto-linking (`client_unverified` stays `pending_matching_review` when candidates exist).
  5. **Evidence reuse & recurrence guards** flagging exact/near-identical local or distant (`> 100 m`) reuse without confirmation/reputation inflation and flagging proximity (`<= 60 m`) to previously repaired hazards as `possible_recurrence`.
  6. **Opposite-lane road-segment geometry refinement** remains deferred beyond Phase 7; experimental AI vision embeddings were permanently retired in Phase 8C (`20261204120001`).

## 6. Foreign Key Deletion Semantics & Retention Rationale

| Parent -> Child Relationship                                                                                                                              | `ON DELETE` Policy | Design Rationale                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `auth.users` -> `profiles`, `user_roles`, `user_reputation`                                                                                               | `CASCADE`          | Deletes user-specific personal identity/preferences/account state cleanly when an account is closed.                                 |
| `auth.users` -> `hazard_reports`, `report_images`, `hazard_confirmations`, `repair_claims`, `repair_verifications`, `hazard_events`, `moderation_actions` | `SET NULL`         | Preserves civic road-history evidence and immutable audit chronology while decoupling personal `uuid` attribution (`anonymization`). |
| `hazard_categories` -> `hazards`, `hazard_reports`                                                                                                        | `RESTRICT`         | Prevents accidental deletion of active reference categories referenced by civic records (`is_active = false` soft-retires instead).  |
| `pilot_areas` -> `hazards`                                                                                                                                | `RESTRICT`         | Prevents orphan geographic hazard rows if a pilot zone is configured.                                                                |
| `hazards` -> `hazards` (`canonical_hazard_id`)                                                                                                            | `SET NULL`         | Allows unlinking a canonical merge safely (`duplicate_split`) without deleting child hazards.                                        |
| `hazards` -> `hazard_reports`, `hazard_confirmations`, `repair_claims`, `hazard_events`                                                                   | `RESTRICT`         | Preserves immutable audit history and citizen reports rather than cascading silent history erasure.                                  |
| `hazard_reports` -> `report_images`                                                                                                                       | `RESTRICT`         | Prevents silent metadata deletion that would leave unreferenced orphaned files in private Supabase Storage.                          |
| `repair_claims` -> `repair_verifications`                                                                                                                 | `RESTRICT`         | Prevents erasing independent verifier disputes or confirmations on an audit claim.                                                   |
| `report_images` -> optional evidence links (`hazard_confirmations`, `repair_claims`, `repair_verifications`)                                              | `SET NULL`         | Allows redacted/expired attachment purge without destroying higher-level verification outcomes.                                      |
| `hazard_events` / `moderation_actions` -> `user_reputation`                                                                                               | `SET NULL`         | Clean nullable audit pointer cleanup.                                                                                                |

## 7. Free-Tier Operational Limits & Deferred Decisions

- **Supabase Free Tier Constraints:** Storage (`1 GB`), PostgreSQL database size (`500 MB`), monthly egress, and inactive project pausing require strict payload discipline. Photo binaries are stored only in private Storage (`10 MiB` cap per image in bucket/check constraints; client compression required in Phase 6).
- **Deferred Items Documented for Future Phases:**
  - `pilot_areas` Nellore municipal polygon remains `NULL` (`boundary_enforcement_active = false`, `reporting_enabled = false`) until an authoritative licensed boundary dataset is procured and verified.
  - Citizen write/submission policies, rate limiting, reputation calculation formulas, and automatic duplicate triage remain deferred to Phases 6, 7, 9, 10, and 11 (Phase 4 installed auth bootstrap trigger `auth.users -> profiles/user_roles/user_reputation` and narrow own-profile update grants).
