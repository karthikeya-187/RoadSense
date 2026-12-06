# RoadSense Phase 6 Hazard Reporting and Photo Uploads

This document describes the citizen reporting pipeline, client-side photograph preparation, private Storage access rules, nationwide India boundary enforcement, and anti-abuse controls.

## 1. End-to-End Reporting Flow

Authenticated contributors access `/report` (`ProtectedRoute`). Every mutation passes through audited `SECURITY DEFINER` PostgreSQL RPCs (`20261203160001` through `20261206120001`) and policy-scoped Supabase Storage rather than direct client table inserts:

1. **Eligibility & Quota Preflight (`public.get_my_reporting_eligibility`):** Checks whether `app_internal.reporting_policy.public_reporting_enabled` + `pilot_areas.reporting_enabled` are both true or the caller has an active entry in `app_internal.reporting_allowlist`, returning current hourly/daily/draft counts and active `india_in` metadata. Public reporting remains closed by default (`public_reporting_enabled = false`, `pilot_areas.reporting_enabled = false`) until intentional launch.
2. **Client Image Preparation ([imageProcessor.ts](file:///C:/RoadSense/src/features/reporting/utils/imageProcessor.ts)):** Accepts JPEG, PNG, and WebP photos (`<= 20 MiB` decode cap; rejects empty files, SVGs, and unsupported HEIC/HEIF containers), resizes proportionally (`max edge <= 1600 px`), re-encodes via Canvas (WebP primary, JPEG fallback) strictly `<= 1 MiB` (`1,048,576` bytes), computes the SHA-256 checksum and quantized 64-bit `dhash_v2` perceptual fingerprint via WebCrypto/Canvas. Because pixel re-encoding is client-controlled until server verification (`process-evidence-queue` Edge worker) inspects the binary, `report_images.exif_stripped` remains `false` in the database until verified server-side.
3. **Draft Allocation (`public.create_hazard_report_draft`):** Serializes per-reporter quota mutations with a transaction advisory lock, expires stale unfinished drafts cleanly, verifies idempotency (`(reporter_id, client_idempotency_key)`), validates category activity, enforces PostGIS nationwide India `MultiPolygon` coverage via `app_internal.is_point_in_india_coverage` (`680` GIST-indexed tiles, `1,000 m` coastal tolerance), checks hourly (`5`), daily (`20`), and active-draft (`3`) caps, and returns `report_id` plus a scoped object path (`<user_id>/<report_id>/<uuid>.<ext>`).
4. **Scoped Private Storage Upload:** Uploads the compressed binary to `private-evidence-originals` (`file_size_limit = 1 MiB`, `upsert: false`). Storage RLS (`TO authenticated` only) permits inserts strictly under an active, unexpired `draft_pending_evidence` folder owned by `auth.uid()` without an existing `report_images` record, blocks object updates (`immutable` once uploaded), and permits deletes only while unfinalized.
5. **Server Verification, Immediate Worker Dispatch & Finalization (`public.finalize_hazard_report`):** Re-checks eligibility and hourly/daily quotas, verifies the real `storage.objects` row owner, size (`metadata->>'size' <= 1048576`), and MIME type (`metadata->>'mimetype'`), inserts `public.report_images` (enforcing `uq_report_images_single_hazard_photo`, `max 1` hazard photo per report), transitions `hazard_reports.submission_state = 'submitted'`, sets `moderation_state = 'pending_review'`, enqueues server binary checks, and triggers `app_internal.request_immediate_evidence_processing(...)` (`pg_net` cooldown + per-minute rate limit, with the 5-minute `pg_cron` scheduler retained as fallback). Per Phase 11B, clean unflagged `evidence_validated` reports auto-publish as `Unconfirmed` (`reported`) structured hazards without exposing photos; flagged reports remain private. `/my-reports` and `/my-reports/:reportId` perform bounded polling while status is `pending` or `processing` and stop on completion, failure, cap, or unmount.

## 2. Retry Recovery & Stale Draft Withdrawal

- Transient network interruptions after `create_hazard_report_draft` or `storage.upload` retain `{ idempotencyKey, reportId, objectPath, uploadedToStorage }` in component state so **Retry Submission** resumes cleanly without duplicating drafts or re-uploading already-stored binaries.
- Modifying form inputs after a partial failure invokes `discard_draft_hazard_report` (plus best-effort Storage removal on active drafts) and allocates a fresh `client_idempotency_key`.
- `app_internal.cleanup_expired_report_drafts()` marks expired `draft_pending_evidence` rows as `'withdrawn'` and reports orphaned storage keys for official Storage API deletion (respecting Supabase's `storage.protect_delete()` trigger).

## 3. Nationwide Coverage Model (Survey of India / DataMeet Boundary)

Migration `20261206120001` activated nationwide India reporting coverage (`india_in`, `coverage_mode = 'verified_polygon'`, `boundary_enforcement_active = true`) using a simplified Survey of India / DataMeet (`CC-by-sa 2.5 / ODbL`) `MultiPolygon` across all Indian states, union territories, coastal zones, and islands (`1,000 m` PostGIS tolerance, `2.5 km` client UX tolerance) rather than a naive bounding rectangle. Legacy `nellore_ap_in` remains stored (`is_active = false`) so existing Nellore records remain intact.

## 4. Private Report Inspection (`/my-reports` & `/my-reports/:reportId`)

- Authenticated contributors view only their own finalized reports via `public.get_my_hazard_reports(...)` and `public.get_my_hazard_report_detail(...)` (excluding unfinished drafts).
- Direct column grants on `public.report_images` continue withholding raw `storage_bucket` and `storage_object_path`; owner previews load lazily per inspected card or detail page via short-lived `120 s` Supabase signed URLs (`createSignedUrl`) to protect privacy and Supabase Free Tier egress quotas.

## 5. Deferred Capabilities (Out of Phase 6 Scope)

- Geospatial duplicate grouping / SHA-256 + `dhash_v2` matching (implemented in Phase 7 & upgraded in Phase 11B)
- Permanent photo privacy lock (`public_display_approved = false` enforced by trigger; zero public citizen photos)
- Automated publication, repair verification, daily stale detection, and community consensus (Phases 9–11B)
- IndexedDB offline local drafts & manual reconnection sync (Phase 13, implemented per below)
- Public pilot opening and production email/OAuth validation (Phase 16)

## 6. Phase 13 Offline Draft Storage & Manual Reconnection Sync

- **Account-Scoped IndexedDB (`roadsense_offline_v1`):** `offlineDraftStore.ts` stores incomplete or ready drafts strictly partitioned by authenticated `ownerUserId` (including the Canvas-compressed EXIF-stripped `Blob` and `idempotencyKey`), enforcing 10 active drafts / 12 MiB per account, automatic 7-day expiry pruning, and `QuotaExceededError` recovery without ever storing auth tokens or secrets in IndexedDB.
- **Public Category Metadata Cache:** `categoryCache.ts` caches active `hazard_categories` taxonomy locally so `/report` remains functional offline without fabricating IDs.
- **Explicit Manual Sync (`offlineSyncService.ts`):** Drafts never auto-submit silently and do not depend on browser Background Sync; when reconnected, users trigger **Submit Saved Draft** / **Retry Submission** manually, which revalidates session ownership (`auth.getUser()`), server `get_my_reporting_eligibility()`, pilot bounds, quotas, and existing `DraftRecoveryState` before removing local photo blobs solely after confirmed backend finalization.
- **Shared-Device Privacy & Logout Guard:** Signing out with unsent local drafts on `/account` displays an explicit choice to delete local drafts immediately or keep them isolated strictly to that `ownerUserId`.
