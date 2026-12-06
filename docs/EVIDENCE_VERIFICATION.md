# RoadSense Phase 9: Evidence Verification & Abuse Prevention Architecture

## 1. Epistemic Principles & Verification Boundaries

RoadSense separates evidence confidence strictly into distinct states rather than conflating an upload with ground-truth road conditions:

1. **Successfully submitted evidence:** Authenticated draft uploaded cleanly into private storage (`private-evidence-originals`) and finalized via `public.finalize_hazard_report`.
2. **Technically valid evidence:** Server-side binary inspection verified file length (`<= 1 MiB`), magic bytes (`JPEG`, `PNG`, `WebP`), safe header dimensions before pixel allocation (`<= 4096 px`, `<= 12,582,912` pixels), clean pixel decoding, and exact SHA-256 / quantized perceptual `dhash_v2` fingerprint agreement (`evidence_validated`). Unflagged `evidence_validated` hazard reports become automatically eligible as public `Unconfirmed` (`reported`) structured hazards without exposing photos.
3. **Held private / suspicious evidence:** Technical or contextual signals flagged residual EXIF/XMP metadata, manual map pin without GPS verification, GPS uncertainty exceeding threshold, hash/dimension mismatch, or reuse signals (`review_required` / `technically_invalid`), keeping the submission strictly private (`moderation_state = 'pending_review'`).
4. **Duplicate evidence:** Potential match or reuse detected via Phase 7 geospatial + perceptual comparison (`exact_photo_reuse`, `geographically_inconsistent_reuse`, `possible_duplicate`).
5. **Community-supported evidence:** Independent observation submitted by an eligible distinct verified citizen (`>= 48` hours account age, verified email, valid prior contribution history) with a fresh `server_verified` distinct `dhash_v2` photograph separated by `>= 30` minutes from prior observations (`app_internal.recalculate_hazard_consensus`).
6. **Strictly private photo storage:** All submitted citizen photographs (`hazard_report`, `hazard_confirmation`, `repair_before`, `repair_after`, `repair_verification`, `reopening_evidence`) stay private inside `private-evidence-originals`, with `public_display_approved = false` permanently enforced by database trigger `enforce_report_image_privacy_guard()`. Public photo delivery and manual redaction Edge Functions were permanently retired in Phase 11B.

RoadSense never presents SHA-256, `dhash_v1`, EXIF status, GPS accuracy, community feedback, or account reputation as mathematical proof of real-world authenticity, and never flags fraud solely from missing EXIF metadata, gallery uploads, coarse GPS, manual pins, or new contributor status.

---

## 2. Automated Hosted Evidence Processing Pipeline

Replaced manual development execution of `scripts/db/process_phase7_matching.py` with a zero-recurring-budget hosted pipeline (retaining the Python utility strictly as an optional maintenance/regression tool):

- **Durable Queue & Scheduler State:**
  - `app_internal.evidence_processing_jobs`: Versioned queue (`UNIQUE (image_id, image_version)`) created atomically by `public.finalize_hazard_report` and managed via lease tokens, bounded retry backoff (`retry_pending`), and terminal failure state (`failed`).
  - `app_internal.worker_scheduler_config`: Singleton configuration tracking batch size (`max_jobs_per_run = 2`), lease window (`90 s`), and empty-queue short-circuiting status (`skipped_empty_queue` / `dispatched`).
- **Database Scheduling & Immediate Dispatch (`20261206120001`):**
  - Finalization RPCs (`finalize_hazard_report`, `finalize_repair_claim`, `submit_hazard_verification`, `submit_repair_verification`, `submit_hazard_reopening_request`) invoke `app_internal.request_immediate_evidence_processing(p_trigger_source)` inside PostgreSQL (`REVOKE ALL` from `PUBLIC`/`anon`/`authenticated`), protected by advisory transaction lock, `immediate_cooldown_seconds = 3`, `max_immediate_dispatches_per_minute = 15`, and Vault secrets (`project_url`, `evidence_worker_secret`) so immediate invocation never blocks submission commits on transient network errors.
  - `pg_cron` job `roadsense-evidence-worker-5m` runs `SELECT app_internal.trigger_scheduled_evidence_processing();` every 5 minutes (`*/5 * * * *`) as a durable fallback, short-circuiting cleanly (`'skipped_empty_queue'`) with zero HTTP calls when no jobs remain pending.
  - When Edge wall-clock budget defers remaining batch items (`worker_budget_deferred`), `complete_evidence_processing_job` requeues cleanly without burning retry attempts.
- **Hosted Edge Function (`supabase/functions/process-evidence-queue/`):**
  - `index.ts` & `binaryInspector.ts` (Deno v2 + `npm:imagescript@4.2.1` + Web Crypto, Dockerless `--use-api` bundle):
  - Rejects non-`POST` (`405`) and invalid/missing worker secret via constant-time comparison (`401`).
  - Claims up to 2 jobs via `public.worker_claim_evidence_jobs` (`service_role` only, `FOR UPDATE OF epj SKIP LOCKED`, automatic expired-lease recovery to bounded retry backoff).
  - Enforces `1,200 ms` per-batch elapsed guard before starting subsequent jobs to stay safely under Supabase Free Tier `2,000 ms` Edge CPU limits.
  - Downloads private evidence via `service_role` Storage API, validates magic signature + headers (`SOF0`/`SOF1`/`SOF2`, PNG `IHDR`/`eXIf`/text chunks, WebP `VP8`/`VP8L`/`VP8X`/`EXIF`/`XMP`), blocks decompression bombs before pixel decoding, verifies decoded pixel dimensions match headers, normalizes EXIF orientations `1..8` before capturing `orientedDimensions` and resizing (`Image.resize`), computes SHA-256 and BT.601 9x8 `dhash_v1`, and finalizes atomically via `public.worker_complete_evidence_job`.
- **Hosted Execution Verified (`faquosrouhllgxumhxlz`):**
  - Live `pg_net` dispatch executed `process-evidence-queue` (`HTTP 200`, `wall_ms = 573` for worker item `d999de53-85d7-4599-9f5f-f03ba2c6e948` / report `f19865e3-7d4b-46d9-a1e8-5939c3beeb14`), validating `11,628 B` (`207x148` WebP), matching client/server `SHA-256` and `dhash_v1` (`fe9c73cfb630f0c0`, `0`-bit Hamming distance), setting `fingerprint_trust_state = 'server_verified'`, `exif_stripped = true`, `evidence_assessment_status = 'evidence_validated'`, retaining `moderation_state = 'pending_review'`, and short-circuiting immediately to `'skipped_empty_queue'` on the following empty check.

---

## 3. Evidence Assessment States & Reason Codes

`app_internal.assess_report_evidence(p_report_id)` computes discrete status values on `public.hazard_reports`:

- `pending_processing` (initial default on finalization)
- `evidence_validated`
- `review_required`
- `technically_invalid`
- `processing_failed`

Reason codes (`evidence_assessment_reasons[]`): `evidence_file_invalid`, `fingerprint_pending`, `fingerprint_processing_failed`, `client_server_hash_mismatch`, `client_dimensions_mismatch`, `exif_metadata_present`, `exact_photo_reuse`, `geographically_inconsistent_reuse`, `possible_duplicate`, `insufficient_location_accuracy`, `manual_location_selection`, `conflicting_community_feedback`, and `suspicious_submission_pattern` (strictly filtered out of owner-facing `get_my_hazard_reports` / `get_my_hazard_report_detail` while preserved inside `app_internal.moderation_review_queue`).

---

## 4. Community Hazard Verification, Anti-Abuse & Reputation Weighting

- **Public Hazard Detail & Summary RPCs:**
  - `public.get_published_hazard_detail(p_hazard_id)` returns sanitized published hazard telemetry (`moderation_status = 'published'`).
  - `public.get_hazard_community_verification_summary(p_hazard_id)` computes per-epoch `still_exists_count`, `incorrect_info_count`, `independent_confirmation_count`, caller's current stance/note, `has_open_conflict`, and honest `eligibility_reason` (`sign_in_required`, `account_unconfirmed`, `self_reporter`, `account_restricted`, `not_on_pilot_allowlist`, `hazard_not_open_for_verification`, `eligible`).
- **Verification & Consensus Controls (`public.submit_hazard_verification`, `public.begin_verification_evidence_upload`):**
  - Requires confirmed active `auth.uid()`, excludes `restricted` accounts, blocks self-confirmations by original reporters from counting (`self_reporter` / `recalculate_hazard_consensus`), attaches optional fresh compressed photographs (`confirmation_evidence` queue jobs), enforces `30`-second per-hazard update cooldown, `3` actions per `24` hours per hazard, and `15` actions/hour per user (`app_internal.verification_action_log`), and automatically switches hazards to `Disputed` (`awaiting_verification`) on credible conflicts.
  - Consequential votes count only when `app_internal.evaluate_contributor_eligibility` passes (`48+` hour account age, valid contribution history earned automatically without admins via `record_reputation_signal`), accompanied by a distinct `server_verified` photograph separated by `>= 30` minutes.
  - Public hazard telemetry and `HazardVerificationPanel` show confirmation progress (`X of 2 confirmations`) and keep all 3 community actions (`Hazard still exists`, `Report incorrect information`, `Report a Repair`) visible when disabled alongside plain-language eligibility or repair-claim explanations.

## 6. Phase 10–11B Repair Evidence & `dhash_v2` Cross-Runtime Alignment

- **Cross-Runtime Quantized 9x8 Area Downsampling (`dhash_v2`, Exact Bit Parity):** Browser preprocessing ([perceptualHash.ts](file:///C:/RoadSense/src/features/reporting/utils/perceptualHash.ts)), Edge inspection ([binaryInspector.ts](file:///C:/RoadSense/supabase/functions/process-evidence-queue/binaryInspector.ts)), and Python maintenance ([process_phase7_matching.py](file:///C:/RoadSense/scripts/db/process_phase7_matching.py)) execute identical quantized integer-rounded channel sums and float BT.601 luminance downsampling over EXIF-oriented pixels with zero-bit discrepancy (`dhash_v2`).
- **Generalized Evidence Queue (`job_kind`):** `app_internal.evidence_processing_jobs` processes `hazard_report`, `repair_evidence`, `confirmation_evidence`, `repair_verification_evidence`, and `reopening_evidence`, triggering automated hazard consensus, repair consensus, and reopening evaluation upon `server_verified` completion.
- **CPU / Budget Guardrails:** `app_internal.worker_scheduler_config.max_jobs_per_run` is tuned to `1` paired with a `650 ms` Edge batch wall guard so large near-1 MiB images decode safely within Supabase Free Tier Edge CPU budgets while pending items carry over cleanly to subsequent 5-minute `pg_cron` ticks.
