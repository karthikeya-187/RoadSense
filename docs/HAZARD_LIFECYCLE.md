# RoadSense Phase 10–11B: Citizen-Only Consensus, Repair Verification & Hazard Lifecycle

**Milestone Status:** Implemented and verified (Migrations `20261204200001`–`20261204200005` and Phase 11B `20261205120001`–`20261205120003`)  
**UI Routes:** `/repairs` (Public repair lifecycle directory), `/hazards/:hazardId` (`HazardVerificationPanel`, `HazardRepairPanel`, & lifecycle timeline), `/hazards/:hazardId/repair` (Protected after-photo repair claim submission), and `/my-reports` (`MyRepairActivitySection`)  
**Scope Boundary:** Citizen-only automated publication of technically valid unflagged reports (`Unconfirmed`), photo-backed independent community confirmations (`Community Confirmed`), conflict locking (`Disputed`), daily stale marking (`Stale`), post-repair claims (`Repair Reported`), independent time-separated photo verification (`Community Resolved`), and fresh post-resolution reopening (`Reopened`). Application admin/moderator roles and public photo delivery are permanently retired; restricted emergency abuse/safety containment exists strictly in DB-only `app_internal.emergency_*` functions.

---

## 1. Core Architectural Guarantees

1. **No Self-Declared Resolution & Automated Citizen Consensus:**
   - Submitting a repair claim keeps active hazards visible as `Repair Reported` (`repair_reported`), never `Community Resolved` (`repair_verified`).
   - Transitions to `Community Confirmed` (`verified_active`), `Community Resolved` (`repair_verified`), and `Reopened` (`reopened`) run exclusively inside transactional database consensus engines (`app_internal.recalculate_hazard_consensus`, `app_internal.recalculate_repair_claim_consensus`, and `app_internal.evaluate_reopening_consensus`), requiring conservative pilot thresholds: confirmed active account, `>= 48` hour account age, valid contribution history earned automatically by neutral accounts, `>= 2` independent contributors, fresh `server_verified` distinct `dhash_v2` photographs, `>= 30` minute separation, and zero unresolved disputes.
2. **Database-Enforced Transition Matrix:**
   - `app_internal.is_valid_hazard_lifecycle_transition(p_from, p_to)` and trigger `trg_hazards_enforce_lifecycle_transition` (`app_internal.enforce_hazard_lifecycle_transition()`) enforce valid transitions at the PostgreSQL layer across all write paths.
   - Authorized mutations execute via `app_internal.transition_hazard_lifecycle(...)`, incrementing lifecycle episodes / confirmation epochs cleanly where appropriate and appending immutable provenance entries to `public.hazard_events`.
3. **Zero AI, Zero Fake Metrics:**
   - Repair assessment is strictly deterministic (`app_internal.compare_and_assess_repair_claim`). It never computes pseudo-AI "repair percentages" or calls neural inference APIs. Instead, it evaluates exact binary SHA-256 checksums, 64-bit BT.601 `dhash_v1` Hamming distances, before-photo vs after-photo reuse detection, PostGIS spatial proximity, and weighted community inputs into explainable reason flags.

---

## 2. Lifecycle States & Multi-Episode Reopening

- **Active & Consensus Lifecycle (7 Citizen-Facing States):**
  - Clean validated report -> `reported` (`Unconfirmed`). Invalid/unsafe/EXIF/reuse reports remain private (`pending_review`).
  - `>= 2` independent matured contributors with fresh time-separated `server_verified` photos -> `verified_active` (`Community Confirmed`).
  - Credible dispute (`not_found_dispute`, `incomplete_repair`, `still_damaged`) or flagged repair evidence -> `awaiting_verification` (`Disputed`), blocking auto-resolution until reassessed.
  - Citizen repair claim (`finalize_repair_claim`) -> `repair_reported` (`Repair Reported`).
  - `>= 2` independent eligible verifiers with fresh distinct post-claim photos (`>= 30m` separation, zero conflicts) -> `repair_verified` (`Community Resolved`).
  - Unresolved records inactive beyond configurable retention (`60` days default) -> daily `pg_cron` job `roadsense-stale-hazards-daily` (`app_internal.mark_stale_hazards()`) transitions to `stale` (`Stale`), never auto-resolving to repaired.
- **Reopening & Chronic Damage Continuity:**
  - Published hazards in `Community Resolved` (`repair_verified`) accept structured reopening requests (`public.submit_hazard_reopening_request`) only when backed by fresh post-resolution photographic recurrence evidence (`p_evidence` via `begin_verification_evidence_upload` or post-resolution `p_evidence_report_id`).
  - `app_internal.evaluate_reopening_consensus` automatically transitions to `reopened` (`Reopened`), incrementing `current_lifecycle_episode` and `current_confirmation_epoch` once `>= 2` time-separated eligible supporters supply fresh post-resolution photos.
  - Chronological history for published hazards is exposed cleanly via `public.get_hazard_lifecycle_history(p_hazard_id)`.

---

## 3. Private After-Photo Upload & Evidence Worker Integration

- **Draft, Upload, Finalize & Withdrawal RPCs:**
  - `public.create_repair_claim_draft`: Validates active session, published hazard target, and advisory lock (`roadsense_repair_claim:<user_id>`), creating a bounded private draft and scoped upload token under `private-evidence-originals`.
  - `public.finalize_repair_claim`: Validates uploaded object metadata, binds `report_images.repair_claim_id`, enqueues `app_internal.evidence_processing_jobs` with `job_kind = 'repair_evidence'`, transitions the hazard cleanly out of active wait into `repair_reported` (when eligible), and enforces per-user idempotency.
  - `public.discard_draft_repair_claim` / `public.withdraw_my_repair_claim`: Enables owners to clean up unfinished drafts or withdraw their own open pending repair claim cleanly while restoring hazard lifecycle continuity.
- **Cross-Runtime Hash Alignment & Worker Budgeting (`process-evidence-queue`):**
  - Client preprocessing (`src/features/reporting/utils/perceptualHash.ts` -> `downsampleAreaRgbaTo9x8`) and hosted Edge binary inspector (`supabase/functions/process-evidence-queue/binaryInspector.ts` -> `downsampleAreaRgba`) use matching single-pass deterministic 9x8 box/area averaging over auto-oriented RGBA pixels (`ImageScript Image.decode()` handles EXIF `1..8`), verified at `hamming = 0` across 19 reference fixtures in Chrome Headless vs ImageScript.
  - Worker batch configuration (`app_internal.worker_scheduler_config.max_jobs_per_run = 1`, Edge loop wall cap `650 ms`) protects free-tier Supabase Edge CPU limits on large near-1 MiB images while retaining queued jobs cleanly for subsequent 5-minute `pg_cron` cycles.

---

## 4. Independent Community Verification & Abuse Controls

- **Claim & Verification Integrity:**
  - `submit_repair_verification` blocks claim owners from verifying their own claims (`verifier_id = claimant_id` rejected at both trigger and RPC levels), enforces one vote per claim per verifier (`uq_repair_verifications_claim_verifier`), tracks abuse rate limits inside `app_internal.repair_verification_action_log`, and weights only active non-restricted `user_reputation` accounts cleanly.
  - Contradictory claims or rapid verification bursts automatically upsert deduplicated tickets into `app_internal.moderation_review_queue`.
- **Least-Privilege Schema & Lock Mutual Exclusion:**
  - `public.repair_claims` and `public.hazard_reopening_requests` enforce column-level `authenticated` `SELECT` grants via `app_internal.user_owns_report_image_parent(...)`, withholding `decided_by`, `requester_id`, `before_after_comparison`, and `client_idempotency_key` from direct table queries.
  - Citizen consensus, repair verification, reopening, and daily stale jobs synchronize cleanly via deterministic `pg_advisory_xact_lock` guards (`roadsense_verify:*`, `roadsense_repair_verify:*`, `roadsense_reopen:*`, `roadsense_stale_scan`) and zero staff-decision RPCs remain exposed.
- **Phase 7 Duplicate Merge/Split Safety:**
  - `app_internal.merge_canonical_hazards` and `app_internal.split_report_from_canonical_hazard` guard active repair claims and preserve immutable audit event types (`'split_restored'`, Migration `20261204200003`).
