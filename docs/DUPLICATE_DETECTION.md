# RoadSense Phase 7 Duplicate Detection & Geospatial Matching Architecture

**Milestone Status:** Completed and verified  
**Migration:** `supabase/migrations/20261203180001_phase7_duplicate_detection_and_matching.sql` (Migration 12), extended for active repair-claim preservation in Phase 10 (`20261204200001`, `20261204200003`)  
**Scope Boundary:** Geospatial proximity matching, exact binary & 64-bit `dhash_v1` perceptual image fingerprinting, private canonical candidate grouping, evidence-reuse flagging, and reversible internal merge/split workflows. Automated face/plate redaction and moderator console triage remain scheduled for Phase 11 (citizen reputation, independent confirmations, and repair verification are now active per Phases 9–10).

---

## 1. Core Architectural Guarantees

1. **Privacy-Preserving Moderation Boundary:**
   - Automatic duplicate matching creates or links **only private canonical hazard candidates** (`public.hazards.moderation_status = 'pending_review'`).
   - Matching never auto-publishes reports onto `public.published_hazards`, `/map`, or public RPCs.
   - Citizen-facing RPCs (`get_my_hazard_reports`, `get_my_hazard_report_detail`) expose a privacy-preserving generic `matching_status` (`pending_evaluation`, `candidate_created`, `linked_existing`, `pending_matching_review`, `possible_recurrence`, `matching_failed`), while masking `hazard_id` and setting `linked_public_hazard_id` only when a canonical hazard is `published` and not `rejected`.
   - Internal candidate IDs, heuristic score breakdowns, reuse flags, and ambiguity details stay inside the locked `app_internal` schema (`app_internal.duplicate_match_evaluations`, `app_internal.hazard_report_links`).

2. **Immutable Evidence & Coordinate Integrity:**
   - Auto-linking an existing hazard increments `report_count`, updates `last_observed_at`, and appends `hazard_report_links`, without overwriting `canonical_coords` or modifying `independent_confirmation_count`.
   - Duplicate detections never fabricate independent user confirmations or award reputation credits.

3. **Strict Client vs. Server Fingerprint Trust Separation:**
   - Client upload computes SHA-256 and `64-bit` BT.601 9x8 `dhash_v1` directly over the compressed uploaded Blob (`src/features/reporting/utils/perceptualHash.ts`) and submits them under `fingerprint_trust_state = 'client_unverified'`.
   - **`client_unverified` hashes cannot authorize `strong_match` auto-links.** Any nearby candidate with unverified client fingerprints is retained cleanly as `pending_matching_review` (`ambiguous_candidate`).
   - Server verification (`app_internal.record_server_verified_fingerprints`) records `server_sha256_checksum`, `server_perceptual_hash`, and `fingerprint_verified_at` computed over stored bytes (`scripts/db/process_phase7_matching.py`), promoting to `'server_verified'` only when exact SHA-256 matches and dHash distance is `<= 2` bits, or flagging `'mismatch_flagged'` otherwise.

---

## 2. Candidate Retrieval, Uncertainty Model & Advisory Locking

- **Concurrency Control (`app_internal.acquire_spatial_matching_locks`):** Computes a `~111 m` grid cell (`floor(coord * 1000)`) and acquires deterministic lexicographically sorted `pg_advisory_xact_lock` locks across all `3 x 3` neighboring category cells so concurrent nearby submissions cannot create split-brain canonical candidates at cell boundaries or deadlock across lock orders.
- **Effective Positional Uncertainty (`app_internal.compute_effective_uncertainty_meters`):**
  - `browser_gps`: `gps_accuracy_meters` when present, else `75 m` fallback.
  - `gps_adjusted`: `greatest(coalesce(gps_accuracy_meters, 75), 10 m)`.
  - `manual_pin`: `greatest(coalesce(gps_accuracy_meters, 25 m), 25 m)`.
  - Submissions with effective uncertainty `> 45 m` are blocked from `strong_match` auto-linking (`Case G`).
- **Bounded PostGIS Search (`ST_DWithin` / `ST_Distance`):** Searches within `50 m` to `100 m` (`least(100, greatest(50, 50 + uncertainty * 0.5))`), filtered to:
  - Identical `category_id` (different categories such as `pothole` vs `road_crack` stay separate canonical hazards even at identical coordinates, `Case H`),
  - Compatible `pilot_area_id`,
  - Active lifecycle statuses (`reported`, `verified_active`, `reopened`, `stale`),
  - `moderation_status <> 'rejected'` and non-rejected evidence images,
  - Bounded candidate freshness (`<= 180 days`, `LIMIT 25`), resolving merged chains through `app_internal.resolve_canonical_hazard_id`.

---

## 3. Fingerprinting & Explainable Heuristic Scoring

- **Exact & Perceptual Fingerprints (`dhash_v1`):**
  - Browser (`src/features/reporting/utils/perceptualHash.ts`) and server-side Python (`scripts/db/process_phase7_matching.py` using Pillow + `0.299R + 0.587G + 0.114B` luminance + 9x8 grid) compute aligned 16-char lowercase hex `dhash_v1` fingerprints and bitwise Hamming distances (`app_internal.hex64_hamming_distance`).
  - Four 16-bit prefix/band B-tree indexes (`substr(..., 1/5/9/13, 4)`) + SHA-256 indexes support bounded near-duplicate retrieval before full PostGIS scoring.
- **Unnormalized Heuristic Score (`0..100`, NOT a calibrated probability):** Stored transparently in `app_internal.duplicate_match_evaluations.score_components`:
  - Spatial distance component (`0..40` points, linear decay across `0..40 m`)
  - Positional confidence component (`0..15` points based on effective GPS uncertainty)
  - Server-verified visual similarity (`0..30` points for `dhash` distance `<= 10` bits when both images are `server_verified`)
  - Temporal freshness component (`2..15` points)
- **Conservative Decision Cases (A–J):**
  - **No nearby candidate (`v_cand_count = 0`) & no reuse:** Creates private `pending_review` canonical hazard (`candidate_created`).
  - **Distant reuse (`> 100 m` exact SHA-256 or near-identical dHash `<= 6` bits, Case D):** Flags `possible_evidence_reuse` + `location_inconsistency_detected = true`, retains `pending_matching_review`, never merges.
  - **Local reuse (exact binary match or same-reporter repeated `<= 6`-bit photo locally, Case E):** Flags `possible_evidence_reuse`, retains `pending_matching_review`, never increments `independent_confirmation_count`.
  - **Previously repaired hazard within `60 m` (`repair_verified`, `repair_reported`, `awaiting_verification`, Case I):** Records `possible_recurrence` without altering prior repair verification history.
  - **Distinct distant defect (`> 35 m` with differing visuals & low score, Case B):** Creates a separate private canonical hazard candidate.
  - **Same spot, different category (Case H):** Keeps independent canonical hazards per category.
  - **Competing nearby candidates (`top1 - top2 < 15`, Case F) / differing photos (Case C) / high uncertainty `> 45 m` (Case G) / `client_unverified` (Case J fallback):** Preserves `pending_matching_review` cleanly.
  - **Failure / Retry Flow:** `public.retry_my_report_matching(p_report_id)` enables report owners to re-run duplicate evaluation cleanly if `matching_status = 'matching_failed'`.

---

## 4. Reversible Internal Merge, Split & Reassignment Operations

Implemented strictly in `app_internal` (`service_role` / `postgres` only; explicitly revoked from `PUBLIC`, `anon`, and `authenticated`):

- `app_internal.merge_canonical_hazards(p_source_hazard_id, p_target_hazard_id, p_reason, p_actor_user_id, p_actor_role)`: Resolves active targets, blocks circular merge graphs (`SQLSTATE 22023`), reassigns linked non-rejected reports, updates counts and timestamps, and appends `duplicate_merged` audit records in `public.hazard_events` plus `app_internal.hazard_report_links`.
- `app_internal.split_report_from_canonical_hazard(p_report_id, p_reason, p_actor_user_id, p_actor_role)`: Restores an independent canonical hazard candidate from the report cleanly, decrements prior `report_count` without dropping the report or photo, and records `duplicate_split` in `public.hazard_events`.
- `app_internal.reassign_report_hazard(...)`: Low-level audited report reassignment helper preserving append-only provenance.

---

## 5. Automated Hosted Evidence Worker & Optional Maintenance Utility

In Phase 9 (`docs/EVIDENCE_VERIFICATION.md`), automated production fingerprint verification runs inside Supabase without any local developer workstation online:

- **Primary Production Flow:** `finalize_hazard_report` atomically queues jobs in `app_internal.evidence_processing_jobs`, scheduled every 5 minutes by `pg_cron` -> `pg_net` -> hosted Edge Function `process-evidence-queue` (using `imagescript@4.2.1` pure-TS pixel decoding, pre-decode safety bounds, SHA-256 + BT.601 9x8 `dhash_v1`, and `app_internal.record_server_verified_fingerprints`).
- **Optional Local Maintenance & Regression Utility (`scripts/db/process_phase7_matching.py`):** Preserved strictly as an optional operator CLI tool for local parity checks, manual backfills, or status diagnostics:
  - `status`: Reports counts of matching states and private canonical hazards (`pending_review` vs `published`).
  - `backfill-pending`: Runs idempotent duplicate evaluation for finalized reports still at `matching_status = 'pending_evaluation'` or `'matching_failed'`.
  - `verify-storage`: Downloads private Storage binaries locally for cross-runtime Pillow parity checks against `server_sha256_checksum` and `server_perceptual_hash`.
