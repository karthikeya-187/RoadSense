-- Migration 15 (Phase 9): Automated Evidence Verification Queue, Server Fingerprint
-- Processing, Deterministic Evidence Assessment, Community Hazard Verification,
-- Simple User Reputation Foundation, Abuse Prevention, and Moderation-Ready Queue.
--
-- Security and architectural guarantees:
--   - Forward-only additive migration; zero modifications to prior migrations, zero DROP CASCADE.
--   - Preserves all existing citizen accounts, report records, photographs, and canonical hazards.
--   - Queue, verification logs, reputation events, scheduler config, and moderation queue live
--     strictly in app_internal (zero anon or direct citizen access).
--   - Excludes AI/ML inference completely; uses strictly deterministic verification rules.

-- ---------------------------------------------------------------------------
-- 1. Enable hosted scheduler & async HTTP extensions cleanly
-- ---------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pg_cron;

DO $$
BEGIN
  REVOKE ALL ON SCHEMA cron FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON SCHEMA net FROM PUBLIC, anon, authenticated;
  REVOKE ALL ON SCHEMA vault FROM PUBLIC, anon, authenticated;
EXCEPTION
  WHEN insufficient_privilege THEN
    NULL;
END;
$$;

-- ---------------------------------------------------------------------------
-- 2. Additive columns on hazards, hazard_reports, report_images, hazard_confirmations
-- ---------------------------------------------------------------------------
ALTER TABLE public.hazards
  ADD COLUMN IF NOT EXISTS current_confirmation_epoch integer NOT NULL DEFAULT 1
    CHECK (current_confirmation_epoch >= 1);

ALTER TABLE public.hazard_reports
  ADD COLUMN IF NOT EXISTS evidence_assessment_status text NOT NULL DEFAULT 'pending_processing'
    CHECK (
      evidence_assessment_status IN (
        'pending_processing',
        'evidence_validated',
        'review_required',
        'technically_invalid',
        'processing_failed'
      )
    ),
  ADD COLUMN IF NOT EXISTS evidence_assessment_reasons text[] NOT NULL DEFAULT ARRAY['fingerprint_pending']::text[]
    CHECK (
      evidence_assessment_reasons <@ ARRAY[
        'evidence_file_invalid',
        'fingerprint_pending',
        'fingerprint_processing_failed',
        'client_server_hash_mismatch',
        'client_dimensions_mismatch',
        'exif_metadata_present',
        'exact_photo_reuse',
        'geographically_inconsistent_reuse',
        'possible_duplicate',
        'insufficient_location_accuracy',
        'manual_location_selection',
        'conflicting_community_feedback',
        'suspicious_submission_pattern'
      ]::text[]
    ),
  ADD COLUMN IF NOT EXISTS evidence_assessed_at timestamptz NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_reports_assessment_status
  ON public.hazard_reports (evidence_assessment_status, submitted_at DESC)
  WHERE submission_state = 'submitted';

ALTER TABLE public.report_images
  ADD COLUMN IF NOT EXISTS server_byte_size bigint NULL
    CHECK (server_byte_size IS NULL OR server_byte_size > 0),
  ADD COLUMN IF NOT EXISTS server_decoded_width_px integer NULL
    CHECK (server_decoded_width_px IS NULL OR (server_decoded_width_px BETWEEN 1 AND 16384)),
  ADD COLUMN IF NOT EXISTS server_decoded_height_px integer NULL
    CHECK (server_decoded_height_px IS NULL OR (server_decoded_height_px BETWEEN 1 AND 16384)),
  ADD COLUMN IF NOT EXISTS exif_metadata_detected boolean NULL,
  ADD COLUMN IF NOT EXISTS exif_gps_detected boolean NULL,
  ADD COLUMN IF NOT EXISTS exif_orientation integer NULL
    CHECK (exif_orientation IS NULL OR exif_orientation BETWEEN 1 AND 8),
  ADD COLUMN IF NOT EXISTS server_validation_notes text NULL
    CHECK (server_validation_notes IS NULL OR char_length(btrim(server_validation_notes)) <= 300);

ALTER TABLE public.hazard_confirmations
  ADD COLUMN IF NOT EXISTS note text NULL
    CHECK (note IS NULL OR char_length(btrim(note)) BETWEEN 1 AND 500),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT timezone('utc', now());

DROP TRIGGER IF EXISTS trg_hazard_confirmations_touch_updated ON public.hazard_confirmations;
CREATE TRIGGER trg_hazard_confirmations_touch_updated
  BEFORE UPDATE ON public.hazard_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- ---------------------------------------------------------------------------
-- 3. Durable processing queue & scheduler configuration (app_internal only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_internal.worker_scheduler_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  is_enabled boolean NOT NULL DEFAULT true,
  function_name text NOT NULL DEFAULT 'process-evidence-queue'
    CHECK (function_name ~ '^[a-z0-9-]+$'),
  max_jobs_per_run integer NOT NULL DEFAULT 2
    CHECK (max_jobs_per_run BETWEEN 1 AND 5),
  lease_seconds integer NOT NULL DEFAULT 90
    CHECK (lease_seconds BETWEEN 30 AND 300),
  last_cron_checked_at timestamptz NULL,
  last_cron_dispatched_at timestamptz NULL,
  last_cron_status text NULL CHECK (last_cron_status IS NULL OR char_length(last_cron_status) <= 120),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

INSERT INTO app_internal.worker_scheduler_config (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS app_internal.evidence_processing_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  image_id uuid NOT NULL REFERENCES public.report_images(id) ON DELETE RESTRICT,
  storage_bucket text NOT NULL CHECK (storage_bucket = 'private-evidence-originals'),
  storage_object_path text NOT NULL CHECK (char_length(btrim(storage_object_path)) BETWEEN 3 AND 512),
  expected_mime_type text NOT NULL CHECK (expected_mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  expected_file_size_bytes bigint NOT NULL CHECK (expected_file_size_bytes BETWEEN 1 AND 1048576),
  expected_sha256 text NOT NULL CHECK (expected_sha256 ~ '^[0-9a-f]{64}$'),
  image_version integer NOT NULL DEFAULT 1 CHECK (image_version >= 1),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'retry_pending', 'completed', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0 AND attempt_count <= 10),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  worker_id text NULL CHECK (worker_id IS NULL OR char_length(btrim(worker_id)) BETWEEN 1 AND 120),
  lease_token uuid NULL,
  lease_expires_at timestamptz NULL,
  next_attempt_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  started_at timestamptz NULL,
  completed_at timestamptz NULL,
  last_error_code text NULL CHECK (last_error_code IS NULL OR char_length(btrim(last_error_code)) <= 64),
  last_error_summary text NULL CHECK (last_error_summary IS NULL OR char_length(btrim(last_error_summary)) <= 300),
  cpu_duration_ms integer NULL CHECK (cpu_duration_ms IS NULL OR cpu_duration_ms >= 0),
  wall_duration_ms integer NULL CHECK (wall_duration_ms IS NULL OR wall_duration_ms >= 0),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_epj_image_version UNIQUE (image_id, image_version)
);

CREATE INDEX IF NOT EXISTS idx_epj_eligible_schedule
  ON app_internal.evidence_processing_jobs (next_attempt_at ASC, created_at ASC)
  WHERE status IN ('queued', 'retry_pending');

CREATE INDEX IF NOT EXISTS idx_epj_active_leases
  ON app_internal.evidence_processing_jobs (lease_expires_at ASC)
  WHERE status = 'processing';

CREATE INDEX IF NOT EXISTS idx_epj_report_id
  ON app_internal.evidence_processing_jobs (report_id);

DROP TRIGGER IF EXISTS trg_epj_touch_updated ON app_internal.evidence_processing_jobs;
CREATE TRIGGER trg_epj_touch_updated
  BEFORE UPDATE ON app_internal.evidence_processing_jobs
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

ALTER TABLE app_internal.worker_scheduler_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.evidence_processing_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_internal.worker_scheduler_config FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.evidence_processing_jobs FROM PUBLIC, anon, authenticated;

GRANT SELECT, UPDATE ON TABLE app_internal.worker_scheduler_config TO service_role;
GRANT SELECT ON TABLE app_internal.evidence_processing_jobs TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Moderation-ready deduplicated review queue, verification log & reputation events
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_internal.moderation_review_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type public.moderation_target_type NOT NULL
    CHECK (target_type IN ('hazard_report', 'hazard', 'report_image')),
  target_id uuid NOT NULL,
  report_id uuid NULL REFERENCES public.hazard_reports(id) ON DELETE CASCADE,
  hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  review_state text NOT NULL DEFAULT 'pending'
    CHECK (review_state IN ('pending', 'in_review', 'resolved_approved', 'resolved_rejected', 'dismissed')),
  priority text NOT NULL DEFAULT 'normal'
    CHECK (priority IN ('low', 'normal', 'high')),
  reason_codes text[] NOT NULL DEFAULT ARRAY[]::text[],
  summary text NOT NULL CHECK (char_length(btrim(summary)) BETWEEN 3 AND 500),
  processing_status_snapshot text NULL CHECK (processing_status_snapshot IS NULL OR char_length(processing_status_snapshot) <= 64),
  assigned_moderator_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  last_moderation_action_id uuid NULL REFERENCES public.moderation_actions(id) ON DELETE SET NULL,
  occurrence_count integer NOT NULL DEFAULT 1 CHECK (occurrence_count >= 1),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

-- Prevent duplicate open queue records when issues are re-detected for the same target.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mrq_open_target
  ON app_internal.moderation_review_queue (target_type, target_id)
  WHERE review_state IN ('pending', 'in_review');

CREATE INDEX IF NOT EXISTS idx_mrq_state_priority_created
  ON app_internal.moderation_review_queue (review_state, priority, created_at ASC);

DROP TRIGGER IF EXISTS trg_mrq_touch_updated ON app_internal.moderation_review_queue;
CREATE TRIGGER trg_mrq_touch_updated
  BEFORE UPDATE ON app_internal.moderation_review_queue
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

CREATE TABLE IF NOT EXISTS app_internal.verification_action_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  hazard_id uuid NOT NULL REFERENCES public.hazards(id) ON DELETE CASCADE,
  stance text NOT NULL CHECK (stance IN ('still_exists', 'incorrect_info')),
  action_kind text NOT NULL CHECK (action_kind IN ('created', 'updated')),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_val_user_created
  ON app_internal.verification_action_log (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_val_user_hazard_created
  ON app_internal.verification_action_log (user_id, hazard_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_val_hazard_created
  ON app_internal.verification_action_log (hazard_id, created_at DESC);

CREATE TABLE IF NOT EXISTS app_internal.reputation_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  signal_type text NOT NULL CHECK (
    signal_type IN (
      'validated_report_evidence',
      'useful_community_verification',
      'moderator_confirmed_abuse',
      'repeated_misleading_submission',
      'verification_manipulation',
      'manual_restoration'
    )
  ),
  score_delta numeric(6, 2) NOT NULL CHECK (score_delta BETWEEN -50.00 AND 50.00),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 300),
  related_report_id uuid NULL REFERENCES public.hazard_reports(id) ON DELETE SET NULL,
  related_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  related_moderation_action_id uuid NULL REFERENCES public.moderation_actions(id) ON DELETE SET NULL,
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_rep_events_user_created
  ON app_internal.reputation_events (user_id, created_at DESC);

ALTER TABLE app_internal.moderation_review_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.verification_action_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.reputation_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_internal.moderation_review_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.verification_action_log FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.reputation_events FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE app_internal.moderation_review_queue TO service_role;
GRANT SELECT ON TABLE app_internal.verification_action_log TO service_role;
GRANT SELECT ON TABLE app_internal.reputation_events TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Helper functions: moderation queue upsert, deterministic evidence assessment, reputation foundation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.enqueue_moderation_review(
  p_target_type public.moderation_target_type,
  p_target_id uuid,
  p_report_id uuid,
  p_hazard_id uuid,
  p_priority text,
  p_reason_codes text[],
  p_summary text,
  p_processing_snapshot text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_id uuid;
  v_prio text := CASE WHEN p_priority IN ('low', 'normal', 'high') THEN p_priority ELSE 'normal' END;
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF p_target_id IS NULL THEN
    RETURN NULL;
  END IF;

  INSERT INTO app_internal.moderation_review_queue (
    target_type,
    target_id,
    report_id,
    hazard_id,
    review_state,
    priority,
    reason_codes,
    summary,
    processing_status_snapshot
  )
  VALUES (
    p_target_type,
    p_target_id,
    p_report_id,
    p_hazard_id,
    'pending',
    v_prio,
    coalesce(
      (SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(coalesce(p_reason_codes, ARRAY[]::text[])) AS r),
      ARRAY[]::text[]
    ),
    left(btrim(coalesce(nullif(p_summary, ''), 'Flagged for manual moderation verification.')), 500),
    left(p_processing_snapshot, 64)
  )
  ON CONFLICT (target_type, target_id) WHERE review_state IN ('pending', 'in_review')
  DO UPDATE SET
    report_id = coalesce(EXCLUDED.report_id, app_internal.moderation_review_queue.report_id),
    hazard_id = coalesce(EXCLUDED.hazard_id, app_internal.moderation_review_queue.hazard_id),
    priority = CASE
      WHEN app_internal.moderation_review_queue.priority = 'high' OR EXCLUDED.priority = 'high' THEN 'high'
      WHEN app_internal.moderation_review_queue.priority = 'normal' OR EXCLUDED.priority = 'normal' THEN 'normal'
      ELSE 'low'
    END,
    reason_codes = coalesce(
      (
        SELECT array_agg(DISTINCT code ORDER BY code)
        FROM unnest(app_internal.moderation_review_queue.reason_codes || EXCLUDED.reason_codes) AS code
      ),
      ARRAY[]::text[]
    ),
    summary = EXCLUDED.summary,
    processing_status_snapshot = coalesce(EXCLUDED.processing_status_snapshot, app_internal.moderation_review_queue.processing_status_snapshot),
    occurrence_count = app_internal.moderation_review_queue.occurrence_count + 1,
    updated_at = v_now
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.assess_report_evidence(p_report_id uuid)
RETURNS TABLE (
  report_id uuid,
  evidence_assessment_status text,
  evidence_assessment_reasons text[]
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_report public.hazard_reports%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_has_img boolean := false;
  v_reasons text[] := ARRAY[]::text[];
  v_status text := 'pending_processing';
  v_has_eval record;
  v_repeat_sha_count integer := 0;
  v_needs_mod boolean := false;
  v_mod_prio text := 'normal';
BEGIN
  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Report % not found for assessment.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.report_id = v_report.id
    AND ri.evidence_role = 'hazard_report'
  LIMIT 1;
  v_has_img := FOUND;

  -- Informational context cues (never treated as fraud by themselves)
  IF v_report.gps_accuracy_meters IS NOT NULL AND v_report.gps_accuracy_meters > 45.0 THEN
    v_reasons := array_append(v_reasons, 'insufficient_location_accuracy');
  END IF;
  IF v_report.location_source = 'manual_pin' THEN
    v_reasons := array_append(v_reasons, 'manual_location_selection');
  END IF;

  -- Duplicate & reuse flags from active Phase 7 evaluation row
  SELECT
    dme.decision,
    dme.evidence_reuse_detected,
    dme.location_inconsistency_detected
  INTO v_has_eval
  FROM app_internal.duplicate_match_evaluations dme
  WHERE dme.report_id = v_report.id
    AND dme.is_active = true
  ORDER BY dme.heuristic_score DESC NULLS LAST, dme.evaluated_at DESC
  LIMIT 1;

  IF FOUND THEN
    IF v_has_eval.location_inconsistency_detected THEN
      v_reasons := array_append(v_reasons, 'geographically_inconsistent_reuse');
    END IF;
    IF v_has_eval.evidence_reuse_detected THEN
      v_reasons := array_append(v_reasons, 'exact_photo_reuse');
    END IF;
    IF v_report.matching_status IN ('linked_existing', 'pending_matching_review', 'possible_recurrence') THEN
      v_reasons := array_append(v_reasons, 'possible_duplicate');
    END IF;
  END IF;

  -- Detect repeated identical file uploads from same user within 24h without banning
  IF v_report.reporter_id IS NOT NULL AND v_has_img THEN
    SELECT count(*)::integer INTO v_repeat_sha_count
    FROM public.hazard_reports other_hr
    JOIN public.report_images other_ri ON other_ri.report_id = other_hr.id AND other_ri.evidence_role = 'hazard_report'
    WHERE other_hr.reporter_id = v_report.reporter_id
      AND other_hr.submission_state = 'submitted'
      AND other_hr.submitted_at >= (v_now - interval '24 hours')
      AND other_ri.sha256_checksum = v_img.sha256_checksum;

    IF v_repeat_sha_count >= 3 THEN
      v_reasons := array_append(v_reasons, 'suspicious_submission_pattern');
    END IF;
  END IF;

  IF v_has_img AND coalesce(v_img.exif_metadata_detected, false) THEN
    v_reasons := array_append(v_reasons, 'exif_metadata_present');
  END IF;

  IF v_has_img
     AND v_img.server_decoded_width_px IS NOT NULL
     AND v_img.width_px IS NOT NULL
     AND (abs(v_img.server_decoded_width_px - v_img.width_px) > 2 OR abs(v_img.server_decoded_height_px - v_img.height_px) > 2) THEN
    v_reasons := array_append(v_reasons, 'client_dimensions_mismatch');
  END IF;

  -- Compute discrete status cleanly
  IF NOT v_has_img OR v_img.validation_status IN ('rejected_format', 'rejected_policy') OR v_report.evidence_processing_status = 'rejected' THEN
    v_reasons := array_append(v_reasons, 'evidence_file_invalid');
    v_status := 'technically_invalid';
    v_needs_mod := true;
    v_mod_prio := 'high';
  ELSIF v_report.evidence_processing_status = 'failed' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_processing_failed');
    v_status := 'processing_failed';
    v_needs_mod := true;
    v_mod_prio := 'normal';
  ELSIF v_img.validation_status = 'pending' OR v_img.fingerprint_trust_state = 'client_unverified' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_pending');
    v_status := 'pending_processing';
  ELSE
    IF v_img.fingerprint_trust_state = 'mismatch_flagged' THEN
      v_reasons := array_append(v_reasons, 'client_server_hash_mismatch');
    END IF;

    IF 'client_server_hash_mismatch' = ANY(v_reasons)
       OR 'geographically_inconsistent_reuse' = ANY(v_reasons)
       OR 'exact_photo_reuse' = ANY(v_reasons)
       OR 'suspicious_submission_pattern' = ANY(v_reasons)
       OR 'exif_metadata_present' = ANY(v_reasons)
       OR 'client_dimensions_mismatch' = ANY(v_reasons)
       OR v_report.matching_status IN ('pending_matching_review', 'possible_recurrence', 'matching_failed') THEN
      v_status := 'review_required';
      v_needs_mod := true;
      IF 'geographically_inconsistent_reuse' = ANY(v_reasons) OR 'suspicious_submission_pattern' = ANY(v_reasons) OR 'client_server_hash_mismatch' = ANY(v_reasons) THEN
        v_mod_prio := 'high';
      END IF;
    ELSE
      v_status := 'evidence_validated';
    END IF;
  END IF;

  -- Deduplicate sorted reason array
  v_reasons := coalesce(
    (SELECT array_agg(DISTINCT r ORDER BY r) FROM unnest(v_reasons) AS r),
    ARRAY[]::text[]
  );

  UPDATE public.hazard_reports
  SET
    evidence_assessment_status = v_status,
    evidence_assessment_reasons = v_reasons,
    evidence_assessed_at = v_now,
    updated_at = v_now
  WHERE id = v_report.id;

  IF v_needs_mod THEN
    PERFORM app_internal.enqueue_moderation_review(
      'hazard_report'::public.moderation_target_type,
      v_report.id,
      v_report.id,
      v_report.hazard_id,
      v_mod_prio,
      v_reasons,
      'Deterministic assessment flagged report evidence for human moderation review.',
      v_status
    );
  END IF;

  RETURN QUERY SELECT v_report.id, v_status, v_reasons;
END;
$$;

-- Server-only explainable reputation foundation helper (never penalizes for duplicates, processing errors, or disputes)
CREATE OR REPLACE FUNCTION app_internal.record_reputation_signal(
  p_user_id uuid,
  p_signal_type text,
  p_score_delta numeric,
  p_reason text,
  p_related_report_id uuid DEFAULT NULL,
  p_related_hazard_id uuid DEFAULT NULL,
  p_related_moderation_action_id uuid DEFAULT NULL,
  p_actor_user_id uuid DEFAULT NULL
)
RETURNS TABLE (
  user_id uuid,
  reputation_score numeric,
  reputation_state text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_rep public.user_reputation%ROWTYPE;
  v_new_score numeric(8, 2);
  v_new_state text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user_id is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_signal_type IN ('moderator_confirmed_abuse', 'repeated_misleading_submission', 'verification_manipulation', 'manual_restoration')
     AND p_related_moderation_action_id IS NULL AND p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Negative or restorative reputation adjustments require an authorized moderation record.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.user_reputation (user_id)
  VALUES (p_user_id)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rep
  FROM public.user_reputation ur
  WHERE ur.user_id = p_user_id
  FOR UPDATE;

  INSERT INTO app_internal.reputation_events (
    user_id, signal_type, score_delta, reason,
    related_report_id, related_hazard_id, related_moderation_action_id, actor_user_id
  )
  VALUES (
    p_user_id, p_signal_type, p_score_delta, left(btrim(p_reason), 300),
    p_related_report_id, p_related_hazard_id, p_related_moderation_action_id, p_actor_user_id
  );

  v_new_score := v_rep.reputation_score + p_score_delta;
  v_new_state := CASE
    WHEN p_signal_type IN ('moderator_confirmed_abuse', 'verification_manipulation') AND v_new_score <= -10.00 THEN 'restricted'
    WHEN p_signal_type = 'manual_restoration' THEN 'active'
    WHEN v_rep.reputation_state = 'restricted' AND p_signal_type <> 'manual_restoration' THEN 'restricted'
    WHEN v_new_score >= 3.00 THEN 'active'
    ELSE 'neutral'
  END;

  UPDATE public.user_reputation
  SET
    reputation_score = v_new_score,
    reputation_state = v_new_state,
    verified_reports_count = verified_reports_count + CASE WHEN p_signal_type = 'validated_report_evidence' THEN 1 ELSE 0 END,
    last_recalculated_at = v_now,
    last_moderation_action_id = coalesce(p_related_moderation_action_id, last_moderation_action_id),
    updated_at = v_now
  WHERE public.user_reputation.user_id = p_user_id;

  RETURN QUERY SELECT p_user_id, v_new_score, v_new_state;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enqueue_moderation_review(public.moderation_target_type, uuid, uuid, uuid, text, text[], text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.assess_report_evidence(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.enqueue_moderation_review(public.moderation_target_type, uuid, uuid, uuid, text, text[], text, text) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.assess_report_evidence(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Queue worker RPCs: transaction-safe claiming (SKIP LOCKED), lease recovery & completion
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.claim_evidence_processing_jobs(
  p_worker_id text,
  p_limit integer DEFAULT 2,
  p_lease_seconds integer DEFAULT 90
)
RETURNS TABLE (
  job_id uuid,
  lease_token uuid,
  attempt_count integer,
  max_attempts integer,
  report_id uuid,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  expected_mime_type text,
  expected_file_size_bytes bigint,
  expected_sha256 text,
  client_perceptual_hash text,
  client_width_px integer,
  client_height_px integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_lim integer := least(greatest(coalesce(p_limit, 2), 1), 5);
  v_lease integer := least(greatest(coalesce(p_lease_seconds, 90), 30), 300);
  v_worker text := left(btrim(coalesce(nullif(p_worker_id, ''), 'edge-worker')), 120);
  v_expired record;
  v_job record;
  v_new_lease uuid;
  v_delay_sec integer;
BEGIN
  -- 1. Recover expired processing leases safely (with bounded backoff or terminal failure)
  FOR v_expired IN
    SELECT epj.*
    FROM app_internal.evidence_processing_jobs epj
    WHERE epj.status = 'processing'
      AND epj.lease_expires_at < v_now
    FOR UPDATE OF epj SKIP LOCKED
  LOOP
    IF v_expired.attempt_count >= v_expired.max_attempts THEN
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'failed',
        lease_token = NULL,
        lease_expires_at = NULL,
        completed_at = v_now,
        last_error_code = 'lease_expired_max_attempts',
        last_error_summary = 'Worker lease expired after reaching maximum retry attempts.',
        updated_at = v_now
      WHERE id = v_expired.id;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'failed', updated_at = v_now
      WHERE id = v_expired.report_id;

      PERFORM app_internal.assess_report_evidence(v_expired.report_id);
    ELSE
      v_delay_sec := least(1800, 30 * (2 ^ least(6, v_expired.attempt_count)));
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'retry_pending',
        lease_token = NULL,
        lease_expires_at = NULL,
        next_attempt_at = v_now + make_interval(secs => v_delay_sec),
        last_error_code = 'worker_lease_expired',
        last_error_summary = 'Previous worker lease expired before completion; scheduled bounded retry.',
        updated_at = v_now
      WHERE id = v_expired.id;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'pending', updated_at = v_now
      WHERE id = v_expired.report_id;
    END IF;
  END LOOP;

  -- 2. Claim up to p_limit ready jobs concurrently without overlapping workers
  FOR v_job IN
    SELECT
      epj.id AS j_id,
      epj.attempt_count AS j_attempts,
      epj.max_attempts AS j_max,
      epj.report_id AS j_report_id,
      epj.image_id AS j_image_id,
      epj.storage_bucket AS j_bucket,
      epj.storage_object_path AS j_path,
      epj.expected_mime_type AS j_mime,
      epj.expected_file_size_bytes AS j_size,
      epj.expected_sha256 AS j_sha,
      ri.perceptual_hash AS r_dhash,
      ri.width_px AS r_width,
      ri.height_px AS r_height
    FROM app_internal.evidence_processing_jobs epj
    JOIN public.report_images ri ON ri.id = epj.image_id
    WHERE epj.status IN ('queued', 'retry_pending')
      AND epj.next_attempt_at <= v_now
      AND epj.attempt_count < epj.max_attempts
    ORDER BY epj.next_attempt_at ASC, epj.created_at ASC
    LIMIT v_lim
    FOR UPDATE OF epj SKIP LOCKED
  LOOP
    v_new_lease := gen_random_uuid();

    UPDATE app_internal.evidence_processing_jobs
    SET
      status = 'processing',
      attempt_count = v_job.j_attempts + 1,
      worker_id = v_worker,
      lease_token = v_new_lease,
      lease_expires_at = v_now + make_interval(secs => v_lease),
      started_at = coalesce(started_at, v_now),
      updated_at = v_now
    WHERE id = v_job.j_id;

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'processing', updated_at = v_now
    WHERE id = v_job.j_report_id;

    RETURN QUERY SELECT
      v_job.j_id,
      v_new_lease,
      v_job.j_attempts + 1,
      v_job.j_max,
      v_job.j_report_id,
      v_job.j_image_id,
      v_job.j_bucket,
      v_job.j_path,
      v_job.j_mime,
      v_job.j_size,
      v_job.j_sha,
      v_job.r_dhash,
      v_job.r_width,
      v_job.r_height;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.complete_evidence_processing_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_actual_byte_size bigint DEFAULT NULL,
  p_decoded_width integer DEFAULT NULL,
  p_decoded_height integer DEFAULT NULL,
  p_server_sha256 text DEFAULT NULL,
  p_server_dhash text DEFAULT NULL,
  p_dhash_algorithm text DEFAULT 'dhash_v1',
  p_exif_present boolean DEFAULT false,
  p_exif_gps_present boolean DEFAULT false,
  p_exif_orientation integer DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_error_summary text DEFAULT NULL,
  p_cpu_ms integer DEFAULT NULL,
  p_wall_ms integer DEFAULT NULL
)
RETURNS TABLE (
  job_id uuid,
  job_status text,
  report_id uuid,
  fingerprint_trust_state text,
  evidence_assessment_status text,
  matching_status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_job app_internal.evidence_processing_jobs%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_trust text := 'client_unverified';
  v_match_res record;
  v_assess record;
  v_delay_sec integer;
  v_clean_err_code text := left(btrim(coalesce(p_error_code, '')), 64);
  v_clean_err_msg text := left(btrim(coalesce(p_error_summary, '')), 300);
BEGIN
  IF p_outcome NOT IN ('completed', 'invalid_evidence', 'transient_failure') THEN
    RAISE EXCEPTION 'Invalid processing outcome: %', p_outcome
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_job
  FROM app_internal.evidence_processing_jobs epj
  WHERE epj.id = p_job_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Evidence processing job % not found.', p_job_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Stale worker & invalid lease protection
  IF v_job.status <> 'processing' OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'Stale or mismatched processing lease for job %.', p_job_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'Processing lease already expired for job %.', p_job_id
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.id = v_job.image_id
  FOR UPDATE;

  IF NOT FOUND OR v_img.storage_object_path IS DISTINCT FROM v_job.storage_object_path THEN
    RAISE EXCEPTION 'Image object version mismatch for job %.', p_job_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_outcome = 'completed' THEN
    IF p_server_sha256 IS NULL OR p_server_sha256 !~ '^[0-9a-f]{64}$'
       OR p_server_dhash IS NULL OR p_server_dhash !~ '^[0-9a-f]{16}$'
       OR p_dhash_algorithm <> 'dhash_v1' THEN
      RAISE EXCEPTION 'Valid SHA-256 and dhash_v1 fingerprints are required for completed evidence verification.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    UPDATE public.report_images
    SET
      validation_status = 'validated',
      exif_stripped = (NOT coalesce(p_exif_present, false)),
      privacy_status = CASE WHEN coalesce(p_exif_present, false) THEN 'redaction_pending' ELSE 'unprocessed' END,
      server_byte_size = p_actual_byte_size,
      server_decoded_width_px = p_decoded_width,
      server_decoded_height_px = p_decoded_height,
      exif_metadata_detected = coalesce(p_exif_present, false),
      exif_gps_detected = coalesce(p_exif_gps_present, false),
      exif_orientation = p_exif_orientation,
      server_validation_notes = nullif(v_clean_err_msg, ''),
      updated_at = v_now
    WHERE id = v_img.id;

    SELECT * INTO v_match_res
    FROM app_internal.record_server_verified_fingerprints(
      v_job.report_id,
      p_server_sha256,
      p_server_dhash,
      true
    );
    v_trust := v_match_res.fingerprint_trust_state;

    -- Also flag dimension tampering in trust state if client metadata lied substantially
    IF p_decoded_width IS NOT NULL AND v_img.width_px IS NOT NULL
       AND (abs(p_decoded_width - v_img.width_px) > 2 OR abs(p_decoded_height - v_img.height_px) > 2) THEN
      UPDATE public.report_images
      SET fingerprint_trust_state = 'mismatch_flagged', updated_at = v_now
      WHERE id = v_img.id;
      v_trust := 'mismatch_flagged';
    END IF;

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'processed', updated_at = v_now
    WHERE id = v_job.report_id;

    UPDATE app_internal.evidence_processing_jobs
    SET
      status = 'completed',
      lease_token = NULL,
      lease_expires_at = NULL,
      completed_at = v_now,
      last_error_code = NULL,
      last_error_summary = NULL,
      cpu_duration_ms = p_cpu_ms,
      wall_duration_ms = p_wall_ms,
      updated_at = v_now
    WHERE id = v_job.id;

    SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

    RETURN QUERY SELECT
      v_job.id,
      'completed'::text,
      v_job.report_id,
      v_trust,
      v_assess.evidence_assessment_status,
      coalesce(v_match_res.matching_status, 'pending_evaluation');
    RETURN;
  ELSIF p_outcome = 'invalid_evidence' THEN
    UPDATE public.report_images
    SET
      validation_status = 'rejected_format',
      fingerprint_trust_state = 'mismatch_flagged',
      server_byte_size = p_actual_byte_size,
      server_decoded_width_px = p_decoded_width,
      server_decoded_height_px = p_decoded_height,
      exif_metadata_detected = coalesce(p_exif_present, false),
      exif_gps_detected = coalesce(p_exif_gps_present, false),
      server_validation_notes = nullif(v_clean_err_msg, ''),
      updated_at = v_now
    WHERE id = v_img.id;

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'rejected', updated_at = v_now
    WHERE id = v_job.report_id;

    -- Re-evaluate matching so rejected image excludes invalid report from canonical auto-links
    BEGIN
      PERFORM app_internal.evaluate_report_duplicate_matching(v_job.report_id);
    EXCEPTION
      WHEN OTHERS THEN
        NULL;
    END;

    UPDATE app_internal.evidence_processing_jobs
    SET
      status = 'completed',
      lease_token = NULL,
      lease_expires_at = NULL,
      completed_at = v_now,
      last_error_code = coalesce(nullif(v_clean_err_code, ''), 'invalid_image_binary'),
      last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Uploaded file failed server image validation.'),
      cpu_duration_ms = p_cpu_ms,
      wall_duration_ms = p_wall_ms,
      updated_at = v_now
    WHERE id = v_job.id;

    SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

    RETURN QUERY
    SELECT v_job.id, 'completed'::text, v_job.report_id, 'mismatch_flagged'::text,
           v_assess.evidence_assessment_status, hr.matching_status
    FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
    RETURN;
  ELSE
    -- transient_failure -> retry with exponential backoff up to max_attempts
    IF v_job.attempt_count >= v_job.max_attempts THEN
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'failed',
        lease_token = NULL,
        lease_expires_at = NULL,
        completed_at = v_now,
        last_error_code = coalesce(nullif(v_clean_err_code, ''), 'max_retries_exhausted'),
        last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Transient processing error persisted across maximum retry attempts.'),
        cpu_duration_ms = p_cpu_ms,
        wall_duration_ms = p_wall_ms,
        updated_at = v_now
      WHERE id = v_job.id;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'failed', updated_at = v_now
      WHERE id = v_job.report_id;

      SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

      RETURN QUERY
      SELECT v_job.id, 'failed'::text, v_job.report_id, v_img.fingerprint_trust_state,
             v_assess.evidence_assessment_status, hr.matching_status
      FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
      RETURN;
    ELSE
      v_delay_sec := least(1800, 30 * (2 ^ least(6, v_job.attempt_count)));
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'retry_pending',
        lease_token = NULL,
        lease_expires_at = NULL,
        next_attempt_at = v_now + make_interval(secs => v_delay_sec),
        last_error_code = coalesce(nullif(v_clean_err_code, ''), 'transient_error'),
        last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Transient failure during worker execution; retry scheduled.'),
        cpu_duration_ms = p_cpu_ms,
        wall_duration_ms = p_wall_ms,
        updated_at = v_now
      WHERE id = v_job.id;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'pending', updated_at = v_now
      WHERE id = v_job.report_id;

      SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

      RETURN QUERY
      SELECT v_job.id, 'retry_pending'::text, v_job.report_id, v_img.fingerprint_trust_state,
             v_assess.evidence_assessment_status, hr.matching_status
      FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
      RETURN;
    END IF;
  END IF;
END;
$$;

-- Empty-queue optimized scheduler function invoked every 5 min via pg_cron
CREATE OR REPLACE FUNCTION app_internal.trigger_scheduled_evidence_processing()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, vault, net, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.worker_scheduler_config%ROWTYPE;
  v_has_eligible boolean := false;
  v_project_url text;
  v_worker_secret text;
  v_req_id bigint;
BEGIN
  SELECT * INTO v_cfg
  FROM app_internal.worker_scheduler_config
  WHERE id = true;

  IF NOT FOUND OR NOT v_cfg.is_enabled THEN
    UPDATE app_internal.worker_scheduler_config
    SET last_cron_checked_at = v_now, last_cron_status = 'disabled', updated_at = v_now
    WHERE id = true;
    RETURN 'disabled';
  END IF;

  -- Short-circuit zero-cost exit if no queued, ready-retry, or expired-lease job exists
  SELECT EXISTS (
    SELECT 1
    FROM app_internal.evidence_processing_jobs epj
    WHERE (
      epj.status IN ('queued', 'retry_pending')
      AND epj.next_attempt_at <= v_now
      AND epj.attempt_count < epj.max_attempts
    )
    OR (
      epj.status = 'processing'
      AND epj.lease_expires_at < v_now
    )
  ) INTO v_has_eligible;

  IF NOT v_has_eligible THEN
    UPDATE app_internal.worker_scheduler_config
    SET last_cron_checked_at = v_now, last_cron_status = 'skipped_empty_queue', updated_at = v_now
    WHERE id = true;
    RETURN 'skipped_empty_queue';
  END IF;

  SELECT decrypted_secret INTO v_project_url
  FROM vault.decrypted_secrets
  WHERE name = 'project_url'
  LIMIT 1;

  SELECT decrypted_secret INTO v_worker_secret
  FROM vault.decrypted_secrets
  WHERE name = 'evidence_worker_secret'
  LIMIT 1;

  IF coalesce(btrim(v_project_url), '') = '' OR coalesce(btrim(v_worker_secret), '') = '' THEN
    UPDATE app_internal.worker_scheduler_config
    SET last_cron_checked_at = v_now, last_cron_status = 'missing_vault_secrets', updated_at = v_now
    WHERE id = true;
    RETURN 'missing_vault_secrets';
  END IF;

  SELECT net.http_post(
    url := rtrim(v_project_url, '/') || '/functions/v1/' || v_cfg.function_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-roadsense-worker-secret', v_worker_secret
    ),
    body := jsonb_build_object(
      'source', 'pg_cron',
      'max_jobs', v_cfg.max_jobs_per_run,
      'lease_seconds', v_cfg.lease_seconds
    ),
    timeout_milliseconds := 10000
  ) INTO v_req_id;

  UPDATE app_internal.worker_scheduler_config
  SET
    last_cron_checked_at = v_now,
    last_cron_dispatched_at = v_now,
    last_cron_status = 'dispatched_req_' || coalesce(v_req_id::text, '0'),
    updated_at = v_now
  WHERE id = true;

  RETURN 'dispatched';
END;
$$;

CREATE OR REPLACE FUNCTION public.worker_claim_evidence_jobs(
  p_worker_id text,
  p_limit integer DEFAULT 2,
  p_lease_seconds integer DEFAULT 90
)
RETURNS TABLE (
  job_id uuid,
  lease_token uuid,
  attempt_count integer,
  max_attempts integer,
  report_id uuid,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  expected_mime_type text,
  expected_file_size_bytes bigint,
  expected_sha256 text,
  client_perceptual_hash text,
  client_width_px integer,
  client_height_px integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Worker RPC requires service_role authorization'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT *
  FROM app_internal.claim_evidence_processing_jobs(
    p_worker_id,
    p_limit,
    p_lease_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.worker_complete_evidence_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_actual_byte_size bigint DEFAULT NULL,
  p_decoded_width integer DEFAULT NULL,
  p_decoded_height integer DEFAULT NULL,
  p_server_sha256 text DEFAULT NULL,
  p_server_dhash text DEFAULT NULL,
  p_dhash_algorithm text DEFAULT 'dhash_v1',
  p_exif_present boolean DEFAULT false,
  p_exif_gps_present boolean DEFAULT false,
  p_exif_orientation integer DEFAULT NULL,
  p_error_code text DEFAULT NULL,
  p_error_summary text DEFAULT NULL,
  p_cpu_ms integer DEFAULT NULL,
  p_wall_ms integer DEFAULT NULL
)
RETURNS TABLE (
  job_id uuid,
  job_status text,
  report_id uuid,
  fingerprint_trust_state text,
  evidence_assessment_status text,
  matching_status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Worker RPC requires service_role authorization'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT *
  FROM app_internal.complete_evidence_processing_job(
    p_job_id,
    p_lease_token,
    p_outcome,
    p_actual_byte_size,
    p_decoded_width,
    p_decoded_height,
    p_server_sha256,
    p_server_dhash,
    p_dhash_algorithm,
    p_exif_present,
    p_exif_gps_present,
    p_exif_orientation,
    p_error_code,
    p_error_summary,
    p_cpu_ms,
    p_wall_ms
  );
END;
$$;

REVOKE ALL ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.trigger_scheduled_evidence_processing() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.worker_complete_evidence_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.trigger_scheduled_evidence_processing() TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_complete_evidence_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 7. Update report finalization & citizen-facing report RPCs with atomic enqueue + assessment
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.finalize_hazard_report(uuid, text, text, integer, integer, text, text, text, text);
CREATE FUNCTION public.finalize_hazard_report(
  p_report_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file',
  p_perceptual_hash text DEFAULT NULL,
  p_perceptual_hash_algorithm text DEFAULT NULL
)
RETURNS TABLE (
  report_id uuid,
  submission_state text,
  moderation_state public.moderation_publication_status,
  submitted_at timestamptz,
  image_id uuid,
  file_size_bytes bigint,
  already_submitted boolean,
  matching_status text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, app_internal
AS $$
DECLARE
  v_user_id uuid;
  v_now timestamptz := timezone('utc', now());
  v_policy app_internal.reporting_policy%ROWTYPE;
  v_eligibility record;
  v_report public.hazard_reports%ROWTYPE;
  v_existing_image public.report_images%ROWTYPE;
  v_storage_obj record;
  v_actual_bytes bigint;
  v_actual_mime text;
  v_checksum text;
  v_dhash text := NULL;
  v_dhash_alg text := NULL;
  v_mime text;
  v_hour_count integer;
  v_day_count integer;
  v_image_id uuid;
  v_match_status text := 'pending_evaluation';
  v_eval record;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to finalize a hazard report.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_report_id IS NULL OR p_storage_object_path IS NULL THEN
    RAISE EXCEPTION 'Report ID and storage object path are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_report:' || v_user_id::text));

  SELECT * INTO v_policy
  FROM app_internal.reporting_policy
  WHERE id = true;

  SELECT es.is_eligible, es.eligibility_reason
  INTO v_eligibility
  FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Hazard reporting is currently restricted to approved pilot test accounts while pilot verification checks are underway.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report draft was not found or access is denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Idempotent finalization
  IF v_report.submission_state = 'submitted' THEN
    SELECT * INTO v_existing_image
    FROM public.report_images ri
    WHERE ri.report_id = v_report.id
      AND ri.evidence_role = 'hazard_report';

    IF FOUND AND v_existing_image.storage_object_path = p_storage_object_path THEN
      RETURN QUERY
      SELECT
        v_report.id,
        v_report.submission_state,
        v_report.moderation_state,
        coalesce(v_report.submitted_at, v_report.server_received_at),
        v_existing_image.id,
        v_existing_image.file_size_bytes,
        true,
        v_report.matching_status;
      RETURN;
    END IF;

    RAISE EXCEPTION 'This hazard report has already been finalized.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.submission_state <> 'draft_pending_evidence' THEN
    RAISE EXCEPTION 'Draft report is closed or withdrawn and cannot be finalized.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.expires_at IS NOT NULL AND v_report.expires_at <= v_now THEN
    UPDATE public.hazard_reports
    SET submission_state = 'withdrawn', updated_at = v_now
    WHERE id = v_report.id;

    RAISE EXCEPTION 'This reporting draft has expired before finalization. Please submit again.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT count(*)::integer INTO v_hour_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '1 hour');

  IF v_hour_count >= v_policy.max_reports_per_hour THEN
    RAISE EXCEPTION 'Hourly reporting limit reached (% reports per hour).', v_policy.max_reports_per_hour
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_day_count
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
    AND hr.submitted_at >= (v_now - interval '24 hours');

  IF v_day_count >= v_policy.max_reports_per_day THEN
    RAISE EXCEPTION 'Daily reporting limit reached (% reports per 24 hours).', v_policy.max_reports_per_day
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.report_images ri
    WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report'
  ) THEN
    RAISE EXCEPTION 'Only one hazard photograph is permitted per report.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF position('..' in p_storage_object_path) > 0
     OR array_length(storage.foldername(p_storage_object_path), 1) <> 2
     OR (storage.foldername(p_storage_object_path))[1] <> v_user_id::text
     OR (storage.foldername(p_storage_object_path))[2] <> v_report.id::text THEN
    RAISE EXCEPTION 'Uploaded photograph object path does not belong to this report draft.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported image MIME type.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 16384
     OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 16384 THEN
    RAISE EXCEPTION 'Image dimensions must be between 1 and 16384 pixels.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_checksum := lower(btrim(coalesce(p_sha256_checksum, '')));
  IF v_checksum !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_perceptual_hash IS NOT NULL AND btrim(p_perceptual_hash) <> '' THEN
    v_dhash := lower(btrim(p_perceptual_hash));
    IF v_dhash !~ '^[0-9a-f]{16}$' THEN
      RAISE EXCEPTION 'Invalid perceptual hash format (expected 16 lowercase hex chars for 64-bit dHash).'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_dhash_alg := lower(btrim(coalesce(p_perceptual_hash_algorithm, 'dhash_v1')));
    IF v_dhash_alg <> 'dhash_v1' THEN
      RAISE EXCEPTION 'Unsupported perceptual hash algorithm identifier.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF p_capture_source IS NULL OR p_capture_source NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid image capture_source value.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata
  INTO v_storage_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals'
    AND o.name = p_storage_object_path
    AND coalesce(o.is_delete_marker, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded photograph was not found in private storage.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (v_storage_obj.owner IS DISTINCT FROM v_user_id)
     AND (v_storage_obj.owner_id IS DISTINCT FROM v_user_id::text) THEN
    RAISE EXCEPTION 'Uploaded photograph ownership could not be verified.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN
    v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION
    WHEN invalid_text_representation THEN
      v_actual_bytes := NULL;
  END;

  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Uploaded photograph size (% bytes) violates the 1 MiB limit.', coalesce(v_actual_bytes, 0)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN
    v_actual_mime := 'image/jpeg';
  END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Uploaded photograph MIME type in storage does not match an allowed image format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.report_images (
    report_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
    mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
    perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
    privacy_status, validation_status, exif_stripped, capture_source
  )
  VALUES (
    v_report.id, v_user_id, 'hazard_report', 'private-evidence-originals', p_storage_object_path,
    v_mime, v_actual_bytes, p_width_px, p_height_px, v_checksum,
    v_dhash, v_dhash_alg, 'client_unverified',
    'unprocessed', 'pending', false, p_capture_source
  )
  RETURNING id INTO v_image_id;

  UPDATE public.hazard_reports
  SET
    submission_state = 'submitted',
    moderation_state = 'pending_review',
    evidence_processing_status = 'pending',
    matching_status = 'pending_evaluation',
    evidence_assessment_status = 'pending_processing',
    evidence_assessment_reasons = ARRAY['fingerprint_pending']::text[],
    evidence_assessed_at = v_now,
    expires_at = NULL,
    submitted_at = v_now,
    updated_at = v_now
  WHERE id = v_report.id;

  -- Atomically enqueue durable evidence processing job (1 job per image version, idempotent)
  INSERT INTO app_internal.evidence_processing_jobs (
    report_id,
    image_id,
    storage_bucket,
    storage_object_path,
    expected_mime_type,
    expected_file_size_bytes,
    expected_sha256,
    image_version,
    status
  )
  VALUES (
    v_report.id,
    v_image_id,
    'private-evidence-originals',
    p_storage_object_path,
    v_mime,
    v_actual_bytes,
    v_checksum,
    1,
    'queued'
  )
  ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

  -- Trigger safe server-side matching; never lose finalized submission on transient error
  BEGIN
    SELECT * INTO v_eval
    FROM app_internal.evaluate_report_duplicate_matching(v_report.id);
    v_match_status := v_eval.matching_status;
  EXCEPTION
    WHEN OTHERS THEN
      v_match_status := 'matching_failed';
      UPDATE public.hazard_reports
      SET
        matching_status = 'matching_failed',
        matching_evaluated_at = v_now,
        updated_at = v_now
      WHERE id = v_report.id;
  END;

  PERFORM app_internal.assess_report_evidence(v_report.id);

  RETURN QUERY
  SELECT
    v_report.id,
    'submitted'::text,
    'pending_review'::public.moderation_publication_status,
    v_now,
    v_image_id,
    v_actual_bytes,
    false,
    v_match_status;
END;
$$;

REVOKE ALL ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finalize_hazard_report(uuid, text, text, integer, integer, text, text, text, text) TO authenticated;

-- Update citizen-safe owner projections with sanitized assessment status & citizen-safe reason codes
DROP FUNCTION IF EXISTS public.get_my_hazard_reports(integer, integer);
CREATE FUNCTION public.get_my_hazard_reports(
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  report_id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  pilot_area_id uuid,
  pilot_area_code text,
  reported_latitude double precision,
  reported_longitude double precision,
  location_source text,
  gps_accuracy_meters double precision,
  description text,
  landmark_note text,
  submission_state text,
  moderation_state public.moderation_publication_status,
  evidence_processing_status public.evidence_processing_status,
  hazard_id uuid,
  submitted_at timestamptz,
  created_at timestamptz,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  width_px integer,
  height_px integer,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  exif_stripped boolean,
  capture_source text,
  matching_status text,
  matching_evaluated_at timestamptz,
  linked_public_hazard_id uuid,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  evidence_assessed_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to list your hazard reports.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 50.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_offset IS NULL OR p_offset < 0 OR p_offset > 10000 THEN
    RAISE EXCEPTION 'p_offset must be between 0 and 10000.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    hr.id AS report_id,
    hr.category_id,
    hc.code AS category_code,
    hc.translation_key AS category_translation_key,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    hr.pilot_area_id,
    pa.code AS pilot_area_code,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.location_source,
    hr.gps_accuracy_meters,
    hr.description,
    hr.landmark_note,
    hr.submission_state,
    hr.moderation_state,
    hr.evidence_processing_status,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS hazard_id,
    hr.submitted_at,
    hr.created_at,
    ri.id AS image_id,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    ri.file_size_bytes,
    ri.width_px,
    ri.height_px,
    ri.privacy_status,
    ri.validation_status,
    ri.exif_stripped,
    ri.capture_source,
    hr.matching_status,
    hr.matching_evaluated_at,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS linked_public_hazard_id,
    hr.evidence_assessment_status,
    array_remove(hr.evidence_assessment_reasons, 'suspicious_submission_pattern') AS evidence_assessment_reasons,
    hr.evidence_assessed_at,
    count(*) OVER () AS total_count
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
  LEFT JOIN public.report_images ri
    ON ri.report_id = hr.id
   AND ri.evidence_role = 'hazard_report'
  WHERE hr.reporter_id = v_user_id
    AND hr.submission_state <> 'draft_pending_evidence'
    AND hr.submitted_at IS NOT NULL
  ORDER BY hr.submitted_at DESC, hr.id DESC
  LIMIT p_limit
  OFFSET p_offset;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_hazard_reports(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_hazard_reports(integer, integer) TO authenticated;

DROP FUNCTION IF EXISTS public.get_my_hazard_report_detail(uuid);
CREATE FUNCTION public.get_my_hazard_report_detail(p_report_id uuid)
RETURNS TABLE (
  report_id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  pilot_area_id uuid,
  pilot_area_code text,
  reported_latitude double precision,
  reported_longitude double precision,
  location_source text,
  gps_accuracy_meters double precision,
  description text,
  landmark_note text,
  submission_state text,
  moderation_state public.moderation_publication_status,
  evidence_processing_status public.evidence_processing_status,
  hazard_id uuid,
  submitted_at timestamptz,
  created_at timestamptz,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  width_px integer,
  height_px integer,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  exif_stripped boolean,
  capture_source text,
  matching_status text,
  matching_evaluated_at timestamptz,
  linked_public_hazard_id uuid,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  evidence_assessed_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid;
BEGIN
  v_user_id := auth.uid();
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to inspect a hazard report.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'Report identifier is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    hr.id AS report_id,
    hr.category_id,
    hc.code AS category_code,
    hc.translation_key AS category_translation_key,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    hr.pilot_area_id,
    pa.code AS pilot_area_code,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.location_source,
    hr.gps_accuracy_meters,
    hr.description,
    hr.landmark_note,
    hr.submission_state,
    hr.moderation_state,
    hr.evidence_processing_status,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS hazard_id,
    hr.submitted_at,
    hr.created_at,
    ri.id AS image_id,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    ri.file_size_bytes,
    ri.width_px,
    ri.height_px,
    ri.privacy_status,
    ri.validation_status,
    ri.exif_stripped,
    ri.capture_source,
    hr.matching_status,
    hr.matching_evaluated_at,
    CASE
      WHEN h.id IS NOT NULL AND h.moderation_status = 'published' AND h.lifecycle_status <> 'rejected'
      THEN h.id
      ELSE NULL
    END AS linked_public_hazard_id,
    hr.evidence_assessment_status,
    array_remove(hr.evidence_assessment_reasons, 'suspicious_submission_pattern') AS evidence_assessment_reasons,
    hr.evidence_assessed_at
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
  LEFT JOIN public.report_images ri
    ON ri.report_id = hr.id
   AND ri.evidence_role = 'hazard_report'
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
    AND hr.submission_state <> 'draft_pending_evidence'
    AND hr.submitted_at IS NOT NULL
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_hazard_report_detail(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_hazard_report_detail(uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Community Hazard Verification & Safe Public Detail RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_published_hazard_detail(p_hazard_id uuid)
RETURNS TABLE (
  id uuid,
  category_id uuid,
  category_code text,
  category_translation_key text,
  category_name_en text,
  category_name_te text,
  pilot_area_id uuid,
  latitude double precision,
  longitude double precision,
  location_accuracy_meters double precision,
  lifecycle_status public.hazard_lifecycle_status,
  estimated_severity smallint,
  severity_uncertainty text,
  evidence_confidence numeric,
  confidence_status text,
  independent_confirmation_count integer,
  report_count integer,
  first_observed_at timestamptz,
  last_observed_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard identifier is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    ph.id,
    ph.category_id,
    ph.category_code,
    ph.category_translation_key,
    hc.name_en,
    hc.name_te,
    ph.pilot_area_id,
    ph.latitude,
    ph.longitude,
    ph.location_accuracy_meters,
    ph.lifecycle_status,
    ph.estimated_severity,
    ph.severity_uncertainty,
    ph.evidence_confidence,
    ph.confidence_status,
    ph.independent_confirmation_count,
    ph.report_count,
    ph.first_observed_at,
    ph.last_observed_at,
    ph.updated_at
  FROM public.published_hazards ph
  JOIN public.hazard_categories hc ON hc.id = ph.category_id
  WHERE ph.id = p_hazard_id
    AND ph.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
  LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.get_published_hazard_detail(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_published_hazard_detail(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_hazard_community_verification_summary(p_hazard_id uuid)
RETURNS TABLE (
  hazard_id uuid,
  still_exists_count integer,
  incorrect_info_count integer,
  independent_confirmation_count integer,
  my_stance text,
  my_note text,
  my_updated_at timestamptz,
  is_original_reporter boolean,
  can_verify boolean,
  eligibility_reason text,
  has_open_conflict boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_hazard public.hazards%ROWTYPE;
  v_still integer := 0;
  v_dispute integer := 0;
  v_my_type public.hazard_confirmation_type := NULL;
  v_my_note text := NULL;
  v_my_updated timestamptz := NULL;
  v_is_reporter boolean := false;
  v_rep_state text := 'neutral';
  v_email_confirmed boolean := false;
  v_can boolean := false;
  v_reason text := 'unauthenticated';
  v_conflict boolean := false;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard identifier is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
    AND h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT
    count(*) FILTER (WHERE hc.confirmation_type <> 'not_found_dispute')::integer,
    count(*) FILTER (WHERE hc.confirmation_type = 'not_found_dispute')::integer
  INTO v_still, v_dispute
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id
    AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch;

  SELECT EXISTS (
    SELECT 1
    FROM app_internal.moderation_review_queue mrq
    WHERE mrq.target_type = 'hazard'
      AND mrq.target_id = p_hazard_id
      AND mrq.review_state IN ('pending', 'in_review')
  ) OR (v_dispute > 0 AND v_still > 0)
  INTO v_conflict;

  IF v_user_id IS NOT NULL THEN
    SELECT hc.confirmation_type, hc.note, hc.updated_at
    INTO v_my_type, v_my_note, v_my_updated
    FROM public.hazard_confirmations hc
    WHERE hc.hazard_id = p_hazard_id
      AND hc.confirming_user_id = v_user_id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
    LIMIT 1;

    SELECT EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.hazard_id = p_hazard_id
        AND hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
    ) INTO v_is_reporter;

    SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
    FROM public.user_reputation ur
    WHERE ur.user_id = v_user_id;

    SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= timezone('utc', now()), true))
    INTO v_email_confirmed
    FROM auth.users au
    WHERE au.id = v_user_id;

    IF NOT coalesce(v_email_confirmed, false) THEN
      v_can := false;
      v_reason := 'account_unconfirmed';
    ELSIF v_rep_state = 'restricted' THEN
      v_can := false;
      v_reason := 'account_restricted';
    ELSIF v_hazard.lifecycle_status IN ('repair_verified', 'rejected') THEN
      v_can := false;
      v_reason := 'hazard_closed';
    ELSE
      v_can := true;
      v_reason := CASE WHEN v_is_reporter THEN 'original_reporter_note_only' ELSE 'eligible' END;
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_hazard.id,
    coalesce(v_still, 0),
    coalesce(v_dispute, 0),
    v_hazard.independent_confirmation_count,
    CASE v_my_type
      WHEN 'not_found_dispute' THEN 'incorrect_info'
      WHEN 'still_present' THEN 'still_exists'
      WHEN 'severity_higher' THEN 'still_exists'
      WHEN 'severity_lower' THEN 'still_exists'
      ELSE NULL
    END::text,
    v_my_note,
    v_my_updated,
    v_is_reporter,
    v_can,
    v_reason,
    v_conflict;
END;
$$;

REVOKE ALL ON FUNCTION public.get_hazard_community_verification_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hazard_community_verification_summary(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_hazard_verification(
  p_hazard_id uuid,
  p_stance text,
  p_note text DEFAULT NULL
)
RETURNS TABLE (
  hazard_id uuid,
  my_stance text,
  my_note text,
  is_counted_independent boolean,
  still_exists_count integer,
  incorrect_info_count integer,
  independent_confirmation_count integer,
  updated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_hazard public.hazards%ROWTYPE;
  v_conf_type public.hazard_confirmation_type;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_rep_state text := 'neutral';
  v_account_ok boolean := false;
  v_is_reporter boolean := false;
  v_counted boolean := false;
  v_existing public.hazard_confirmations%ROWTYPE;
  v_hour_actions integer := 0;
  v_day_toggles integer := 0;
  v_last_action_at timestamptz := NULL;
  v_burst_15m integer := 0;
  v_indep_count integer := 0;
  v_still_count integer := 0;
  v_dispute_count integer := 0;
  v_open_issue boolean := false;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to verify a published hazard.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_hazard_id IS NULL OR p_stance NOT IN ('still_exists', 'incorrect_info') THEN
    RAISE EXCEPTION 'Valid hazard_id and stance (still_exists or incorrect_info) are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Optional verification note cannot exceed 500 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_conf_type := CASE p_stance
    WHEN 'still_exists' THEN 'still_present'::public.hazard_confirmation_type
    ELSE 'not_found_dispute'::public.hazard_confirmation_type
  END;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_verify:' || v_user_id::text || ':' || p_hazard_id::text));

  SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
  INTO v_account_ok
  FROM auth.users au
  WHERE au.id = v_user_id;

  IF NOT coalesce(v_account_ok, false) THEN
    RAISE EXCEPTION 'Confirmed active account is required for hazard verification.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
  FROM public.user_reputation ur
  WHERE ur.user_id = v_user_id;

  IF v_rep_state = 'restricted' THEN
    RAISE EXCEPTION 'Community verification is temporarily disabled for restricted accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.lifecycle_status IN ('rejected'::public.hazard_lifecycle_status, 'repair_verified'::public.hazard_lifecycle_status) THEN
    RAISE EXCEPTION 'Published active hazard record not found or closed for verification.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Check existing vote for idempotency / update rate limits
  SELECT * INTO v_existing
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id
    AND hc.confirming_user_id = v_user_id
    AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
  FOR UPDATE;

  IF FOUND AND v_existing.confirmation_type = v_conf_type AND v_existing.note IS NOT DISTINCT FROM v_note THEN
    SELECT
      count(*) FILTER (WHERE hc.confirmation_type <> 'not_found_dispute')::integer,
      count(*) FILTER (WHERE hc.confirmation_type = 'not_found_dispute')::integer
    INTO v_still_count, v_dispute_count
    FROM public.hazard_confirmations hc
    WHERE hc.hazard_id = p_hazard_id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch;

    RETURN QUERY SELECT
      p_hazard_id,
      p_stance,
      v_existing.note,
      v_existing.is_counted_independent,
      coalesce(v_still_count, 0),
      coalesce(v_dispute_count, 0),
      v_hazard.independent_confirmation_count,
      v_existing.updated_at;
    RETURN;
  END IF;

  -- Enforce hourly per-user verification rate limit (15 actions/hr)
  SELECT count(*)::integer INTO v_hour_actions
  FROM app_internal.verification_action_log val
  WHERE val.user_id = v_user_id
    AND val.created_at >= (v_now - interval '1 hour');

  IF v_hour_actions >= 15 THEN
    RAISE EXCEPTION 'Hourly verification rate limit reached (15 updates per hour). Please wait before verifying more hazards.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Protect against repeated toggling on the same hazard (max 3 changes/24h, min 30s between updates)
  IF v_existing.id IS NOT NULL THEN
    SELECT count(*)::integer, max(val.created_at)
    INTO v_day_toggles, v_last_action_at
    FROM app_internal.verification_action_log val
    WHERE val.user_id = v_user_id
      AND val.hazard_id = p_hazard_id
      AND val.created_at >= (v_now - interval '24 hours');

    IF v_day_toggles >= 3 THEN
      RAISE EXCEPTION 'Maximum verification edits per hazard reached for today (3 updates per 24 hours).'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF v_last_action_at IS NOT NULL AND v_last_action_at > (v_now - interval '30 seconds') THEN
      RAISE EXCEPTION 'Please wait at least 30 seconds before updating your verification on the same hazard.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.hazard_reports hr
    WHERE hr.hazard_id = p_hazard_id
      AND hr.reporter_id = v_user_id
      AND hr.submission_state = 'submitted'
  ) INTO v_is_reporter;

  v_counted := (NOT v_is_reporter) AND (v_conf_type <> 'not_found_dispute');

  IF v_existing.id IS NULL THEN
    INSERT INTO public.hazard_confirmations (
      hazard_id, confirming_user_id, confirmation_type,
      confirmation_epoch, is_counted_independent, note, observed_at
    )
    VALUES (
      p_hazard_id, v_user_id, v_conf_type,
      v_hazard.current_confirmation_epoch, v_counted, v_note, v_now
    );

    INSERT INTO app_internal.verification_action_log (user_id, hazard_id, stance, action_kind)
    VALUES (v_user_id, p_hazard_id, p_stance, 'created');
  ELSE
    UPDATE public.hazard_confirmations
    SET
      confirmation_type = v_conf_type,
      is_counted_independent = v_counted,
      note = v_note,
      observed_at = v_now,
      updated_at = v_now
    WHERE id = v_existing.id;

    INSERT INTO app_internal.verification_action_log (user_id, hazard_id, stance, action_kind)
    VALUES (v_user_id, p_hazard_id, p_stance, 'updated');
  END IF;

  -- Recompute accurate independent confirmations, total still/dispute counts, and check conflicts
  SELECT
    count(*) FILTER (WHERE hc.confirmation_type <> 'not_found_dispute')::integer,
    count(*) FILTER (WHERE hc.confirmation_type = 'not_found_dispute')::integer,
    count(*) FILTER (WHERE hc.is_counted_independent = true AND hc.confirmation_type <> 'not_found_dispute')::integer
  INTO v_still_count, v_dispute_count, v_indep_count
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id
    AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch;

  SELECT count(*)::integer INTO v_burst_15m
  FROM app_internal.verification_action_log val
  WHERE val.hazard_id = p_hazard_id
    AND val.created_at >= (v_now - interval '15 minutes');

  SELECT EXISTS (
    SELECT 1
    FROM public.hazard_reports hr
    WHERE hr.hazard_id = p_hazard_id
      AND hr.evidence_assessment_status IN ('review_required', 'technically_invalid', 'processing_failed')
  ) INTO v_open_issue;

  IF v_dispute_count > 0 AND (v_still_count > 0 OR v_dispute_count >= 2) THEN
    PERFORM app_internal.enqueue_moderation_review(
      'hazard'::public.moderation_target_type,
      p_hazard_id,
      NULL,
      p_hazard_id,
      CASE WHEN v_dispute_count >= 2 THEN 'high' ELSE 'normal' END,
      ARRAY['conflicting_community_feedback']::text[],
      'Community verification feedback includes conflicting or disputed accuracy reports.',
      v_hazard.lifecycle_status::text
    );
    v_open_issue := true;
  END IF;

  IF v_burst_15m >= 15 THEN
    PERFORM app_internal.enqueue_moderation_review(
      'hazard'::public.moderation_target_type,
      p_hazard_id,
      NULL,
      p_hazard_id,
      'high',
      ARRAY['suspicious_submission_pattern']::text[],
      'High burst volume of community verification updates detected within 15 minutes.',
      v_hazard.lifecycle_status::text
    );
    v_open_issue := true;
  END IF;

  -- Never overwrite moderator/verified lifecycle status or override serious conflicts via vote volume
  UPDATE public.hazards
  SET
    independent_confirmation_count = v_indep_count,
    confidence_status = CASE
      WHEN v_hazard.confidence_status = 'verified' THEN 'verified'
      WHEN v_indep_count > 0 AND v_dispute_count = 0 AND NOT v_open_issue THEN 'preliminary'
      ELSE 'unassessed'
    END,
    last_observed_at = CASE WHEN p_stance = 'still_exists' THEN greatest(last_observed_at, v_now) ELSE last_observed_at END,
    updated_at = v_now
  WHERE id = p_hazard_id;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, actor_role_snapshot, actor_user_id, summary_code, occurred_at
  )
  VALUES (
    p_hazard_id,
    'independent_confirmation'::public.hazard_event_type,
    'citizen',
    v_user_id,
    CASE WHEN v_counted THEN 'community_still_exists_counted' ELSE 'community_verification_' || p_stance END,
    v_now
  );

  RETURN QUERY SELECT
    p_hazard_id,
    p_stance,
    v_note,
    v_counted,
    coalesce(v_still_count, 0),
    coalesce(v_dispute_count, 0),
    v_indep_count,
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_hazard_verification(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_hazard_verification(uuid, text, text) TO authenticated;

-- Restricted staff-only moderation review queue read RPC (zero access for anon or ordinary citizens)
CREATE OR REPLACE FUNCTION public.get_pending_moderation_queue(
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id uuid,
  target_type public.moderation_target_type,
  target_id uuid,
  report_id uuid,
  hazard_id uuid,
  review_state text,
  priority text,
  reason_codes text[],
  summary text,
  processing_status_snapshot text,
  occurrence_count integer,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  IF v_user_id IS NULL
     OR NOT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]) THEN
    RAISE EXCEPTION 'Moderator or administrator privileges are required to view the review queue.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    mrq.id,
    mrq.target_type,
    mrq.target_id,
    mrq.report_id,
    mrq.hazard_id,
    mrq.review_state,
    mrq.priority,
    mrq.reason_codes,
    mrq.summary,
    mrq.processing_status_snapshot,
    mrq.occurrence_count,
    mrq.created_at,
    mrq.updated_at
  FROM app_internal.moderation_review_queue mrq
  WHERE mrq.review_state IN ('pending', 'in_review')
  ORDER BY
    CASE mrq.priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC,
    mrq.created_at ASC
  LIMIT v_lim
  OFFSET v_off;
END;
$$;

REVOKE ALL ON FUNCTION public.get_pending_moderation_queue(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_moderation_queue(integer, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- 9. Backfill existing finalized pending/unverified reports safely & schedule 5-minute cron
-- ---------------------------------------------------------------------------
INSERT INTO app_internal.evidence_processing_jobs (
  report_id,
  image_id,
  storage_bucket,
  storage_object_path,
  expected_mime_type,
  expected_file_size_bytes,
  expected_sha256,
  image_version,
  status
)
SELECT
  hr.id,
  ri.id,
  ri.storage_bucket,
  ri.storage_object_path,
  ri.mime_type,
  ri.file_size_bytes,
  ri.sha256_checksum,
  1,
  'queued'
FROM public.hazard_reports hr
JOIN public.report_images ri
  ON ri.report_id = hr.id
 AND ri.evidence_role = 'hazard_report'
WHERE hr.submission_state = 'submitted'
  AND ri.storage_bucket = 'private-evidence-originals'
  AND ri.fingerprint_trust_state = 'client_unverified'
  AND ri.validation_status = 'pending'
ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

DO $$
DECLARE
  v_rep_id uuid;
  v_existing_job_id bigint;
BEGIN
  FOR v_rep_id IN
    SELECT id FROM public.hazard_reports WHERE submission_state = 'submitted'
  LOOP
    PERFORM app_internal.assess_report_evidence(v_rep_id);
  END LOOP;

  SELECT jobid INTO v_existing_job_id
  FROM cron.job
  WHERE jobname = 'roadsense-evidence-worker-5m'
  LIMIT 1;

  IF v_existing_job_id IS NOT NULL THEN
    PERFORM cron.unschedule('roadsense-evidence-worker-5m');
  END IF;

  PERFORM cron.schedule(
    'roadsense-evidence-worker-5m',
    '*/5 * * * *',
    'SELECT app_internal.trigger_scheduled_evidence_processing();'
  );
END;
$$;
