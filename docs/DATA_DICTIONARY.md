# RoadSense Database Data Dictionary

This dictionary documents every `ENUM` type, application table (`public`), sanitized view, stored function, storage bucket, and constraint enforced in the Phase 3 PostgreSQL schema.

## 1. Domain `ENUM` Types (`public`)

| Enum Name                       | Allowed Values                                                                                                                                                                                                             | Purpose                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `app_role`                      | `citizen`, `moderator`, `administrator`                                                                                                                                                                                    | Enum type constrained cleanly to active `citizen` assignments via `trg_user_roles_citizen_only` in Phase 11B. |
| `hazard_lifecycle_status`       | `reported`, `verified_active`, `repair_reported`, `awaiting_verification`, `repair_verified`, `stale`, `reopened`, `rejected`                                                                                              | Operational lifecycle of a canonical hazard.                                                                  |
| `moderation_publication_status` | `pending_review`, `published`, `held`, `rejected`, `archived`                                                                                                                                                              | Public visibility / moderation gate independent of lifecycle.                                                 |
| `evidence_processing_status`    | `pending`, `processing`, `processed`, `failed`, `rejected`                                                                                                                                                                 | Ingestion/validation status of a `hazard_reports` submission.                                                 |
| `image_privacy_status`          | `unprocessed`, `redaction_pending`, `redacted`, `clean_verified`, `rejected_privacy`                                                                                                                                       | Privacy/redaction screening gate for `report_images`.                                                         |
| `image_validation_status`       | `pending`, `validated`, `rejected_format`, `rejected_policy`                                                                                                                                                               | Technical format & policy verification state for `report_images`.                                             |
| `hazard_confirmation_type`      | `still_present`, `severity_higher`, `severity_lower`, `not_found_dispute`                                                                                                                                                  | Citizen confirmation or dispute stance in `hazard_confirmations`.                                             |
| `repair_claim_review_state`     | `pending_verification`, `under_review`, `verified`, `disputed`, `rejected`                                                                                                                                                 | Review status of a submitted `repair_claims` record.                                                          |
| `repair_verification_outcome`   | `confirmed_repaired`, `incomplete_repair`, `still_damaged`, `inconclusive`                                                                                                                                                 | Outcome recorded by an independent verifier in `repair_verifications`.                                        |
| `hazard_event_type`             | `hazard_created`, `independent_confirmation`, `hazard_verified`, `status_changed`, `duplicate_merged`, `duplicate_split`, `repair_claimed`, `repair_verified`, `hazard_reopened`, `recurring_damage`, `moderation_decided` | Lifecycle audit taxonomy in `hazard_events`.                                                                  |
| `moderation_target_type`        | `hazard`, `hazard_report`, `report_image`, `repair_claim`, `repair_verification`, `user_account`                                                                                                                           | Target entity class referenced by `moderation_actions`.                                                       |

## 2. Tables (`public`)

### `public.hazard_categories`

| Column                         | Type          | Null     | Default                  | Constraints / Notes                                       |
| ------------------------------ | ------------- | -------- | ------------------------ | --------------------------------------------------------- |
| `id`                           | `uuid`        | NOT NULL | `gen_random_uuid()`      | Primary key.                                              |
| `code`                         | `text`        | NOT NULL | —                        | `UNIQUE`, regex `^[a-z0-9_]+$`.                           |
| `translation_key`              | `text`        | NOT NULL | —                        | `UNIQUE`, regex `^[a-z0-9_.]+$`.                          |
| `name_en`                      | `text`        | NOT NULL | —                        | Length `2..100`.                                          |
| `name_te`                      | `text`        | NOT NULL | —                        | Length `2..160`; native Telugu review tracked pre-launch. |
| `description_en`               | `text`        | NOT NULL | —                        | Length `5..500`.                                          |
| `requires_baseline_evidence`   | `boolean`     | NOT NULL | `false`                  | `true` for `suspected_missing_road_sign`.                 |
| `requires_manual_verification` | `boolean`     | NOT NULL | `false`                  | `true` for ambiguous/missing-sign classes.                |
| `display_order`                | `smallint`    | NOT NULL | `0`                      | `>= 0`.                                                   |
| `is_active`                    | `boolean`     | NOT NULL | `true`                   | Controls public category visibility.                      |
| `created_at`                   | `timestamptz` | NOT NULL | `timezone('utc', now())` | Immutable via trigger.                                    |
| `updated_at`                   | `timestamptz` | NOT NULL | `timezone('utc', now())` | Auto-maintained via trigger.                              |

### `public.pilot_areas`

| Column                        | Type                           | Null     | Default                  | Constraints / Notes                                                                        |
| ----------------------------- | ------------------------------ | -------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| `id`                          | `uuid`                         | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                               |
| `code`                        | `text`                         | NOT NULL | —                        | `UNIQUE`, e.g. `nellore_ap_in`.                                                            |
| `name_en` / `name_te`         | `text`                         | NOT NULL | —                        | Localized pilot area names.                                                                |
| `state_name`                  | `text`                         | NOT NULL | —                        | Administrative state name.                                                                 |
| `country_code`                | `char(2)`                      | NOT NULL | —                        | ISO uppercase regex `^[A-Z]{2}$`.                                                          |
| `boundary`                    | `geography(MultiPolygon,4326)` | NULL     | `NULL`                   | `ST_IsValid`, `NOT ST_IsEmpty`, SRID `4326`; `NULL` until authoritative boundary verified. |
| `is_active`                   | `boolean`                      | NOT NULL | `false`                  | Inactive while awaiting verified pilot readiness.                                          |
| `reporting_enabled`           | `boolean`                      | NOT NULL | `false`                  | `CHECK (NOT reporting_enabled OR is_active)`.                                              |
| `boundary_enforcement_active` | `boolean`                      | NOT NULL | `false`                  | `CHECK` requires non-null `boundary`, `boundary_source`, and `boundary_verified_at`.       |
| `boundary_source`             | `text`                         | NULL     | `NULL`                   | Attribution/license source (`<= 255` chars).                                               |
| `boundary_verified_at`        | `timestamptz`                  | NULL     | `NULL`                   | UTC boundary verification timestamp.                                                       |
| `boundary_verification_notes` | `text`                         | NULL     | `NULL`                   | Blocker/audit notes (`<= 1000` chars).                                                     |
| `created_at` / `updated_at`   | `timestamptz`                  | NOT NULL | `timezone('utc', now())` | Immutable `created_at`; auto `updated_at`.                                                 |

### `public.profiles`

| Column                      | Type          | Null     | Default                  | Constraints / Notes                                                                                                          |
| --------------------------- | ------------- | -------- | ------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `id`                        | `uuid`        | NOT NULL | —                        | PK & FK -> `auth.users(id) ON DELETE CASCADE`.                                                                               |
| `display_name`              | `text`        | NULL     | `NULL`                   | Trimmed/whitespace-collapsed length `2..80` when present; citizen `UPDATE` allowed via column grant & `profiles_update_own`. |
| `preferred_language`        | `text`        | NOT NULL | `'en'`                   | `CHECK (preferred_language IN ('en', 'te'))`; citizen `UPDATE` allowed via column grant & `profiles_update_own`.             |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL | `timezone('utc', now())` | UTC timestamps.                                                                                                              |

### `public.user_roles`

| Column              | Type          | Null     | Default                  | Constraints / Notes                                                                                     |
| ------------------- | ------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------------------------- |
| `id`                | `uuid`        | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                                            |
| `user_id`           | `uuid`        | NOT NULL | —                        | FK -> `auth.users(id) ON DELETE CASCADE`. Active uniqueness `(user_id, role) WHERE revoked_at IS NULL`. |
| `role`              | `app_role`    | NOT NULL | —                        | `citizen`, `moderator`, or `administrator`.                                                             |
| `assigned_by`       | `uuid`        | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`.                                                              |
| `assignment_reason` | `text`        | NULL     | `NULL`                   | Length `3..500`.                                                                                        |
| `assigned_at`       | `timestamptz` | NOT NULL | `timezone('utc', now())` | Assignment timestamp.                                                                                   |
| `revoked_at`        | `timestamptz` | NULL     | `NULL`                   | `CHECK (revoked_at IS NULL OR revoked_at >= assigned_at)`.                                              |
| `created_at`        | `timestamptz` | NOT NULL | `timezone('utc', now())` | Immutable UTC creation time.                                                                            |

### `public.user_reputation`

| Column                                              | Type           | Null     | Default                  | Constraints / Notes                                |
| --------------------------------------------------- | -------------- | -------- | ------------------------ | -------------------------------------------------- |
| `user_id`                                           | `uuid`         | NOT NULL | —                        | PK & FK -> `auth.users(id) ON DELETE CASCADE`.     |
| `reputation_score`                                  | `numeric(8,2)` | NOT NULL | `0.00`                   | Server-controlled neutral starting value.          |
| `reputation_state`                                  | `text`         | NOT NULL | `'neutral'`              | `neutral`, `restricted`, or `active`.              |
| `verified_reports_count` / `verified_repairs_count` | `integer`      | NOT NULL | `0`                      | Both `>= 0`.                                       |
| `last_recalculated_at`                              | `timestamptz`  | NULL     | `NULL`                   | UTC timestamp of last Phase 9/10 recalculation.    |
| `last_verification_event_id`                        | `uuid`         | NULL     | `NULL`                   | FK -> `hazard_events(id) ON DELETE SET NULL`.      |
| `last_moderation_action_id`                         | `uuid`         | NULL     | `NULL`                   | FK -> `moderation_actions(id) ON DELETE SET NULL`. |
| `created_at` / `updated_at`                         | `timestamptz`  | NOT NULL | `timezone('utc', now())` | UTC timestamps.                                    |

### `public.hazards`

| Column                                            | Type                            | Null     | Default                  | Constraints / Notes                                                         |
| ------------------------------------------------- | ------------------------------- | -------- | ------------------------ | --------------------------------------------------------------------------- |
| `id`                                              | `uuid`                          | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                |
| `category_id`                                     | `uuid`                          | NOT NULL | —                        | FK -> `hazard_categories(id) ON DELETE RESTRICT`.                           |
| `pilot_area_id`                                   | `uuid`                          | NULL     | `NULL`                   | FK -> `pilot_areas(id) ON DELETE RESTRICT`.                                 |
| `canonical_hazard_id`                             | `uuid`                          | NULL     | `NULL`                   | Self-FK -> `hazards(id) ON DELETE SET NULL`; `<> id`. Withheld from `anon`. |
| `latitude`                                        | `double precision`              | NOT NULL | —                        | `BETWEEN -90.0 AND 90.0`.                                                   |
| `longitude`                                       | `double precision`              | NOT NULL | —                        | `BETWEEN -180.0 AND 180.0`.                                                 |
| `location`                                        | `geography(Point,4326)`         | NOT NULL | Auto-derived if omitted  | Checked for valid SRID 4326 point matching `(longitude, latitude)`.         |
| `location_accuracy_meters`                        | `double precision`              | NULL     | `NULL`                   | `>= 0.0 AND <= 50000.0`.                                                    |
| `lifecycle_status`                                | `hazard_lifecycle_status`       | NOT NULL | `'reported'`             | Operational hazard state.                                                   |
| `moderation_status`                               | `moderation_publication_status` | NOT NULL | `'pending_review'`       | Publication visibility state (`published` required for public read).        |
| `estimated_severity`                              | `smallint`                      | NULL     | `NULL`                   | `BETWEEN 1 AND 5` when assessed.                                            |
| `severity_uncertainty`                            | `text`                          | NOT NULL | `'unassessed'`           | `unassessed`, `low_confidence`, `preliminary`, `moderated`.                 |
| `evidence_confidence`                             | `numeric(5,4)`                  | NULL     | `NULL`                   | `BETWEEN 0.0000 AND 1.0000` when assessed.                                  |
| `confidence_status`                               | `text`                          | NOT NULL | `'unassessed'`           | `unassessed`, `preliminary`, `verified`.                                    |
| `independent_confirmation_count` / `report_count` | `integer`                       | NOT NULL | `0`                      | Both `>= 0`.                                                                |
| `current_confirmation_epoch`                      | `integer`                       | NOT NULL | `1`                      | Active community verification epoch (`>= 1`).                               |
| `current_lifecycle_episode`                       | `integer`                       | NOT NULL | `1`                      | Active repair/reopening lifecycle episode (`>= 1`).                         |
| `resolved_at` / `last_reopened_at`                | `timestamptz`                   | NULL     | `NULL`                   | Resolution and latest reopening UTC timestamps (`Phase 10`).                |
| `reopen_count`                                    | `integer`                       | NOT NULL | `0`                      | Verified post-repair reopen counter (`>= 0`).                               |
| `first_observed_at` / `last_observed_at`          | `timestamptz`                   | NOT NULL | —                        | `last_observed_at >= first_observed_at`.                                    |
| `created_at` / `updated_at`                       | `timestamptz`                   | NOT NULL | `timezone('utc', now())` | UTC timestamps.                                                             |

### `public.hazard_reports`

| Column                                     | Type                            | Null     | Default                  | Constraints / Notes                                                                                                                   |
| ------------------------------------------ | ------------------------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                       | `uuid`                          | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                                                                          |
| `reporter_id`                              | `uuid`                          | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`. `UNIQUE (reporter_id, client_idempotency_key)`.                                            |
| `hazard_id`                                | `uuid`                          | NULL     | `NULL`                   | FK -> `hazards(id) ON DELETE RESTRICT`. Nullable until duplicate/cluster assignment.                                                  |
| `category_id`                              | `uuid`                          | NOT NULL | —                        | FK -> `hazard_categories(id) ON DELETE RESTRICT`.                                                                                     |
| `description`                              | `text`                          | NULL     | `NULL`                   | Trimmed length `1..1000`.                                                                                                             |
| `reported_latitude` / `reported_longitude` | `double precision`              | NOT NULL | —                        | WGS 84 bounds.                                                                                                                        |
| `reported_location`                        | `geography(Point,4326)`         | NOT NULL | Auto-derived if omitted  | Checked against `(reported_longitude, reported_latitude)`.                                                                            |
| `gps_accuracy_meters`                      | `double precision`              | NULL     | `NULL`                   | `0.0..50000.0`.                                                                                                                       |
| `client_captured_at`                       | `timestamptz`                   | NULL     | `NULL`                   | Untrusted client-supplied capture time, kept separate from `server_received_at`.                                                      |
| `server_received_at`                       | `timestamptz`                   | NOT NULL | `timezone('utc', now())` | Trusted server receipt timestamp.                                                                                                     |
| `submission_state`                         | `text`                          | NOT NULL | `'submitted'`            | `draft_pending_evidence`, `submitted`, `superseded`, `withdrawn`.                                                                     |
| `moderation_state`                         | `moderation_publication_status` | NOT NULL | `'pending_review'`       | Report review state.                                                                                                                  |
| `client_idempotency_key`                   | `uuid`                          | NOT NULL | —                        | Retry deduplication UUID.                                                                                                             |
| `evidence_processing_status`               | `evidence_processing_status`    | NOT NULL | `'pending'`              | Ingestion processing status (`pending`, `processing`, `processed`, `failed`, `rejected`).                                             |
| `evidence_assessment_status`               | `text`                          | NOT NULL | `'pending_processing'`   | Phase 9 assessment state (`pending_processing`, `evidence_validated`, `review_required`, `technically_invalid`, `processing_failed`). |
| `evidence_assessment_reasons`              | `text[]`                        | NOT NULL | `ARRAY[]::text[]`        | Deterministic assessment reason codes (`suspicious_submission_pattern` withheld from citizen RPCs).                                   |
| `evidence_assessed_at`                     | `timestamptz`                   | NULL     | `NULL`                   | UTC timestamp of latest Phase 9 assessment update.                                                                                    |
| `created_at` / `updated_at`                | `timestamptz`                   | NOT NULL | `timezone('utc', now())` | UTC timestamps.                                                                                                                       |

### `public.report_images`

| Column                                                 | Type                      | Null         | Default                  | Constraints / Notes                                                                                                                              |
| ------------------------------------------------------ | ------------------------- | ------------ | ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `id`                                                   | `uuid`                    | NOT NULL     | `gen_random_uuid()`      | Primary key.                                                                                                                                     |
| `report_id` / parent FKs                               | `uuid`                    | NULL / CHECK | `NULL`                   | Parent links (`report_id`, `repair_claim_id`, `hazard_confirmation_id`, `repair_verification_id`, `reopening_request_id`); `ON DELETE RESTRICT`. |
| `uploader_id`                                          | `uuid`                    | NULL         | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`.                                                                                                       |
| `evidence_role`                                        | `text`                    | NOT NULL     | `'hazard_report'`        | `hazard_report`, `hazard_confirmation`, `repair_before`, `repair_after`, `repair_verification`, `reopening_evidence`.                            |
| `storage_bucket`                                       | `text`                    | NOT NULL     | —                        | `private-evidence-originals` or `private-evidence-redacted`. Withheld from `authenticated` direct `SELECT`.                                      |
| `storage_object_path`                                  | `text`                    | NOT NULL     | —                        | Length `3..512`, forbids `..`. `UNIQUE (storage_bucket, storage_object_path)`. Withheld from client `SELECT`.                                    |
| `mime_type`                                            | `text`                    | NOT NULL     | —                        | `image/jpeg`, `image/png`, `image/webp`.                                                                                                         |
| `file_size_bytes`                                      | `bigint`                  | NOT NULL     | —                        | `1..10485760` (10 MiB max).                                                                                                                      |
| `width_px` / `height_px`                               | `integer`                 | NULL         | `NULL`                   | `1..16384`.                                                                                                                                      |
| `sha256_checksum`                                      | `text`                    | NOT NULL     | —                        | Lowercase 64-hex SHA-256 regex. Withheld from client `SELECT`.                                                                                   |
| `perceptual_hash`                                      | `text`                    | NULL         | `NULL`                   | Client 64-bit `dhash_v2` 16-hex perceptual hash (`16..64` chars); withheld from client `SELECT`.                                                 |
| `public_display_approved`                              | `boolean`                 | NOT NULL     | `false`                  | Permanently locked `false` by trigger `enforce_report_image_privacy_guard()`; zero public photo delivery.                                        |
| `privacy_status`                                       | `image_privacy_status`    | NOT NULL     | `'unprocessed'`          | Privacy check status (`redacted` transitions permanently blocked in Phase 11B; `embedding` retired in 8C).                                       |
| `validation_status`                                    | `image_validation_status` | NOT NULL     | `'pending'`              | Technical validation state.                                                                                                                      |
| `exif_stripped`                                        | `boolean`                 | NOT NULL     | `false`                  | True once server Edge worker confirms zero residual EXIF/XMP metadata.                                                                           |
| `server_byte_size`                                     | `bigint`                  | NULL         | `NULL`                   | Verified binary object size from hosted Storage download.                                                                                        |
| `server_decoded_width_px` / `server_decoded_height_px` | `integer`                 | NULL         | `NULL`                   | Oriented dimensions confirmed by server pixel decode.                                                                                            |
| `exif_metadata_detected` / `exif_gps_detected`         | `boolean`                 | NOT NULL     | `false`                  | Whether EXIF/XMP metadata or GPS IFD tags were present on uploaded bytes.                                                                        |
| `exif_orientation`                                     | `smallint`                | NULL         | `NULL`                   | Parsed TIFF IFD0 orientation tag (`1..8`) when EXIF present.                                                                                     |
| `server_validation_notes`                              | `text`                    | NULL         | `NULL`                   | Diagnostic notes from Edge binary inspector.                                                                                                     |
| `created_at` / `updated_at`                            | `timestamptz`             | NOT NULL     | `timezone('utc', now())` | UTC timestamps.                                                                                                                                  |

### `public.hazard_confirmations`

| Column                      | Type                       | Null     | Default                  | Constraints / Notes                                                                                                   |
| --------------------------- | -------------------------- | -------- | ------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `id`                        | `uuid`                     | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                                                          |
| `hazard_id`                 | `uuid`                     | NOT NULL | —                        | FK -> `hazards(id) ON DELETE RESTRICT`.                                                                               |
| `confirming_user_id`        | `uuid`                     | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`. `UNIQUE (hazard_id, confirming_user_id, confirmation_epoch)`.              |
| `confirmation_type`         | `hazard_confirmation_type` | NOT NULL | —                        | Observation stance.                                                                                                   |
| `supporting_image_id`       | `uuid`                     | NULL     | `NULL`                   | FK -> `report_images(id) ON DELETE SET NULL`.                                                                         |
| `confirmation_epoch`        | `integer`                  | NOT NULL | `1`                      | Cycle counter (`>= 1`) supporting future reopened observations.                                                       |
| `is_counted_independent`    | `boolean`                  | NOT NULL | `false`                  | Requires distinct account and `user_reputation.reputation_state = 'active'`; blocked for reporters via trigger & RPC. |
| `note`                      | `text`                     | NULL     | `NULL`                   | Optional contributor observation note (`<= 500` chars).                                                               |
| `observed_at`               | `timestamptz`              | NOT NULL | —                        | Observation timestamp.                                                                                                |
| `created_at` / `updated_at` | `timestamptz`              | NOT NULL | `timezone('utc', now())` | Server creation and latest edit timestamps.                                                                           |

### `public.repair_claims`

| Column                                                           | Type                                         | Null            | Default                          | Constraints / Notes                                                                        |
| ---------------------------------------------------------------- | -------------------------------------------- | --------------- | -------------------------------- | ------------------------------------------------------------------------------------------ |
| `id`                                                             | `uuid`                                       | NOT NULL        | `gen_random_uuid()`              | Primary key.                                                                               |
| `hazard_id`                                                      | `uuid`                                       | NOT NULL        | —                                | FK -> `hazards(id) ON DELETE RESTRICT`.                                                    |
| `claimant_id`                                                    | `uuid`                                       | NULL            | `NULL`                           | FK -> `auth.users(id) ON DELETE SET NULL`.                                                 |
| `before_image_id` / `after_image_id`                             | `uuid`                                       | NULL            | `NULL`                           | FK -> `report_images(id) ON DELETE SET NULL`; `CHECK` forces distinct IDs when both set.   |
| `claim_notes`                                                    | `text`                                       | NULL            | `NULL`                           | Trimmed length `1..1000`.                                                                  |
| `claimed_repaired_at`                                            | `timestamptz`                                | NOT NULL        | —                                | Claimant-reported repair time.                                                             |
| `server_submitted_at`                                            | `timestamptz`                                | NOT NULL        | `timezone('utc', now())`         | Trusted server submission timestamp.                                                       |
| `review_state`                                                   | `repair_claim_review_state`                  | NOT NULL        | `'pending_verification'`         | Does not auto-mark hazard repaired.                                                        |
| `submission_state`                                               | `text`                                       | NOT NULL        | `'submitted'`                    | `draft_pending_evidence`, `submitted`, `withdrawn`, `superseded`.                          |
| `lifecycle_episode`                                              | `integer`                                    | NOT NULL        | `1`                              | Lifecycle episode counter (`>= 1`).                                                        |
| `pre_claim_hazard_lifecycle_status`                              | `hazard_lifecycle_status`                    | NULL            | `NULL`                           | Snapshot before claim submission for rollback/withdrawal continuity.                       |
| `observed_latitude` / `observed_longitude` / `observed_location` | `double precision` / `geography(Point,4326)` | NULL            | `NULL`                           | Claim-site coordinates verified cleanly inside pilot radius.                               |
| `gps_accuracy_meters` / `location_source`                        | `double precision` / `text`                  | NULL / NOT NULL | `NULL` / `'hazard_pin_verified'` | Positional metadata for deterministic proximity comparison.                                |
| `evidence_processing_status`                                     | `evidence_processing_status`                 | NOT NULL        | `'pending'`                      | Edge worker processing status (`repair_evidence`).                                         |
| `evidence_assessment_status`                                     | `text`                                       | NOT NULL        | `'pending_processing'`           | Deterministic comparison outcome (`pending_processing`..`technically_invalid`).            |
| `evidence_assessment_reasons`                                    | `text[]`                                     | NOT NULL        | `'{}'::text[]`                   | Deterministic reason flags without artificial percentages.                                 |
| `evidence_assessed_at` / `before_after_comparison`               | `timestamptz` / `jsonb`                      | NULL            | `NULL`                           | Internal deterministic before/after signal payload (withheld from citizen table `SELECT`). |
| `client_idempotency_key`                                         | `text`                                       | NULL            | `NULL`                           | Per-claimant deduplication key (withheld from direct cross-user/citizen `SELECT`).         |
| `decided_by` / `decided_at` / `decision_reason`                  | `uuid` / `timestamptz` / `text`              | NULL            | `NULL`                           | Consensus / system resolution timestamp & note (`decided_by` remains null and withheld).   |
| `expires_at` / `submitted_at` / `withdrawn_at`                   | `timestamptz`                                | NULL            | `NULL`                           | Draft TTL, finalize timestamp, and owner withdrawal timestamps.                            |
| `created_at` / `updated_at`                                      | `timestamptz`                                | NOT NULL        | `timezone('utc', now())`         | UTC timestamps.                                                                            |

### `public.repair_verifications`

| Column                         | Type                          | Null     | Default                  | Constraints / Notes                                                                               |
| ------------------------------ | ----------------------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------------------- |
| `id`                           | `uuid`                        | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                                      |
| `repair_claim_id`              | `uuid`                        | NOT NULL | —                        | FK -> `repair_claims(id) ON DELETE RESTRICT`. `UNIQUE (repair_claim_id, verifier_id)`.            |
| `verifier_id`                  | `uuid`                        | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`. Trigger blocks `verifier_id = claimant_id`.            |
| `verification_outcome`         | `repair_verification_outcome` | NOT NULL | —                        | Independent outcome (`confirmed_repaired`, `incomplete_repair`, `still_damaged`, `inconclusive`). |
| `supporting_image_id`          | `uuid`                        | NULL     | `NULL`                   | FK -> `report_images(id) ON DELETE SET NULL`.                                                     |
| `verification_notes`           | `text`                        | NULL     | `NULL`                   | Trimmed length `1..1000`.                                                                         |
| `observed_at`                  | `timestamptz`                 | NOT NULL | —                        | Observation timestamp.                                                                            |
| `lifecycle_episode`            | `integer`                     | NOT NULL | `1`                      | Lifecycle episode counter (`>= 1`).                                                               |
| `verifier_reputation_snapshot` | `text`                        | NOT NULL | `'neutral'`              | Reputation snapshot at vote time (`restricted`, `neutral`, `active`).                             |
| `vote_weight`                  | `numeric(4,2)`                | NOT NULL | `0.50`                   | Deterministic reputation weight (`0.00..2.00`).                                                   |
| `is_original_hazard_reporter`  | `boolean`                     | NOT NULL | `false`                  | Flags whether verifier originally reported the underlying hazard.                                 |
| `edit_count`                   | `integer`                     | NOT NULL | `0`                      | Bounded verification update counter (`>= 0`).                                                     |
| `created_at` / `updated_at`    | `timestamptz`                 | NOT NULL | `timezone('utc', now())` | Server creation and update timestamps.                                                            |

### `public.hazard_reopening_requests`

| Column                                          | Type                            | Null     | Default                  | Constraints / Notes                                                                                 |
| ----------------------------------------------- | ------------------------------- | -------- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| `id`                                            | `uuid`                          | NOT NULL | `gen_random_uuid()`      | Primary key.                                                                                        |
| `hazard_id`                                     | `uuid`                          | NOT NULL | —                        | FK -> `hazards(id) ON DELETE RESTRICT`.                                                             |
| `requester_id`                                  | `uuid`                          | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`. `UNIQUE (hazard_id, requester_id) WHERE pending_review`. |
| `lifecycle_episode`                             | `integer`                       | NOT NULL | `1`                      | Target episode being challenged/reopened (`>= 1`).                                                  |
| `reason_code`                                   | `text`                          | NOT NULL | —                        | `recurring_damage`, `incomplete_repair_observed`, `incorrectly_marked_resolved`.                    |
| `request_notes`                                 | `text`                          | NULL     | `NULL`                   | Trimmed length `5..800`.                                                                            |
| `evidence_report_id`                            | `uuid`                          | NULL     | `NULL`                   | Optional FK -> `hazard_reports(id) ON DELETE SET NULL`.                                             |
| `supporting_image_id`                           | `uuid`                          | NULL     | `NULL`                   | FK -> `report_images(id) ON DELETE SET NULL`; fresh recurrence photograph attachment.               |
| `review_state`                                  | `text`                          | NOT NULL | `'pending_review'`       | `pending_review`, `approved`, `rejected`, `withdrawn`.                                              |
| `decided_by` / `decided_at` / `decision_reason` | `uuid` / `timestamptz` / `text` | NULL     | `NULL`                   | Automated reopening consensus timestamp and rationale (`3..1000` chars).                            |
| `created_at` / `updated_at`                     | `timestamptz`                   | NOT NULL | `timezone('utc', now())` | UTC timestamps.                                                                                     |

### `public.hazard_events`

| Column                                               | Type                      | Null     | Default                  | Constraints / Notes                                                                   |
| ---------------------------------------------------- | ------------------------- | -------- | ------------------------ | ------------------------------------------------------------------------------------- |
| `id`                                                 | `uuid`                    | NOT NULL | `gen_random_uuid()`      | Primary key. Append-only via trigger.                                                 |
| `hazard_id`                                          | `uuid`                    | NOT NULL | —                        | FK -> `hazards(id) ON DELETE RESTRICT`.                                               |
| `lifecycle_episode`                                  | `integer`                 | NOT NULL | `1`                      | Lifecycle episode counter (`>= 1`).                                                   |
| `event_type`                                         | `hazard_event_type`       | NOT NULL | —                        | Lifecycle event category.                                                             |
| `previous_lifecycle_status` / `new_lifecycle_status` | `hazard_lifecycle_status` | NULL     | `NULL`                   | Transition endpoints.                                                                 |
| `actor_role_snapshot`                                | `text`                    | NOT NULL | —                        | `system`, `citizen`, `moderator`, `administrator`.                                    |
| `actor_user_id`                                      | `uuid`                    | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL`. Withheld from citizen direct `SELECT`.     |
| `related_report_id`                                  | `uuid`                    | NULL     | `NULL`                   | FK -> `hazard_reports(id) ON DELETE SET NULL`. Withheld from citizen direct `SELECT`. |
| `related_repair_claim_id`                            | `uuid`                    | NULL     | `NULL`                   | FK -> `repair_claims(id) ON DELETE SET NULL`. Withheld from citizen direct `SELECT`.  |
| `summary_code`                                       | `text`                    | NULL     | `NULL`                   | Machine-readable audit code (`<= 100` chars).                                         |
| `occurred_at` / `created_at`                         | `timestamptz`             | NOT NULL | `timezone('utc', now())` | Immutable UTC timestamps.                                                             |

### `public.moderation_actions`

| Column                               | Type                     | Null     | Default                  | Constraints / Notes                                                                                                              |
| ------------------------------------ | ------------------------ | -------- | ------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                 | `uuid`                   | NOT NULL | `gen_random_uuid()`      | Primary key. Append-only via trigger.                                                                                            |
| `actor_user_id`                      | `uuid`                   | NULL     | `NULL`                   | FK -> `auth.users(id) ON DELETE SET NULL` (NULL for infrastructure emergency actions).                                           |
| `actor_role`                         | `app_role`               | NULL     | `NULL`                   | Nullable role snapshot (`actor_context = 'infrastructure_owner'` for Phase 11B DB emergency controls).                           |
| `actor_context`                      | `text`                   | NOT NULL | `'infrastructure_owner'` | Context source (`infrastructure_owner` or legacy audit entries).                                                                 |
| `target_type`                        | `moderation_target_type` | NOT NULL | —                        | Target entity category.                                                                                                          |
| `target_id`                          | `uuid`                   | NOT NULL | —                        | Target entity UUID.                                                                                                              |
| `action_type`                        | `text`                   | NOT NULL | —                        | Legacy actions + `emergency_hold`, `emergency_archive`, `emergency_reject`, `emergency_restrict_user`, `emergency_restore_user`. |
| `reason`                             | `text`                   | NOT NULL | —                        | Mandatory non-empty rationale (`3..1000` chars).                                                                                 |
| `previous_state` / `resulting_state` | `text`                   | NULL     | `NULL`                   | State snapshots (`<= 100` chars).                                                                                                |
| `created_at`                         | `timestamptz`            | NOT NULL | `timezone('utc', now())` | Immutable UTC timestamp.                                                                                                         |
