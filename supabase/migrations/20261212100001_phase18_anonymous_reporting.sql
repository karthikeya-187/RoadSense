-- Migration 38 (Phase 18): Anonymous public hazard reporting without guest accounts,
-- server-side IP-hash rate limiting, free-tier global quotas, and privacy retention.
--
-- Security and privacy guarantees:
--   - Forward-only additive migration; zero modifications to prior migrations.
--   - Anonymous submissions never create auth.users, profiles, or user_roles rows.
--   - Direct anon table/storage writes remain denied; all writes flow strictly through
--     service_role RPCs invoked by the submit-anonymous-report Edge Function.
--   - Anonymous submissions stay disabled (is_enabled = false) fail-closed until
--     Cloudflare Turnstile and server secrets are configured and explicitly enabled.
--   - Stored public IP hashes use backend-only keyed HMAC-SHA256 digests and are pruned
--     on a bounded retention schedule.

-- ---------------------------------------------------------------------------
-- 1. Extend public.hazard_reports safely for anonymous citizen submissions
-- ---------------------------------------------------------------------------
ALTER TABLE public.hazard_reports
  ADD COLUMN IF NOT EXISTS is_anonymous boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS anonymous_reference_code text NULL,
  ADD COLUMN IF NOT EXISTS anonymous_ip_hash text NULL,
  ADD COLUMN IF NOT EXISTS anonymous_ip_hash_purged_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS privacy_acknowledged_at timestamptz NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_hazard_reports_anonymous_identity'
      AND conrelid = 'public.hazard_reports'::regclass
  ) THEN
    ALTER TABLE public.hazard_reports
      ADD CONSTRAINT chk_hazard_reports_anonymous_identity CHECK (
        (
          is_anonymous = false
          AND anonymous_reference_code IS NULL
          AND anonymous_ip_hash IS NULL
          AND anonymous_ip_hash_purged_at IS NULL
        )
        OR (
          is_anonymous = true
          AND reporter_id IS NULL
          AND anonymous_reference_code IS NOT NULL
          AND privacy_acknowledged_at IS NOT NULL
          AND (anonymous_ip_hash IS NOT NULL OR anonymous_ip_hash_purged_at IS NOT NULL)
        )
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_hazard_reports_anon_ref_format'
      AND conrelid = 'public.hazard_reports'::regclass
  ) THEN
    ALTER TABLE public.hazard_reports
      ADD CONSTRAINT chk_hazard_reports_anon_ref_format CHECK (
        anonymous_reference_code IS NULL
        OR anonymous_reference_code ~ '^RS-ANON-[A-Z0-9]{8,16}$'
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'chk_hazard_reports_anon_ip_hash_format'
      AND conrelid = 'public.hazard_reports'::regclass
  ) THEN
    ALTER TABLE public.hazard_reports
      ADD CONSTRAINT chk_hazard_reports_anon_ip_hash_format CHECK (
        anonymous_ip_hash IS NULL
        OR anonymous_ip_hash ~ '^[0-9a-f]{64}$'
      );
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hazard_reports_anon_ref
  ON public.hazard_reports (anonymous_reference_code)
  WHERE anonymous_reference_code IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_hazard_reports_anon_idempotency
  ON public.hazard_reports (anonymous_ip_hash, client_idempotency_key)
  WHERE is_anonymous = true AND anonymous_ip_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_reports_anon_ip_submitted
  ON public.hazard_reports (anonymous_ip_hash, submitted_at DESC)
  WHERE is_anonymous = true AND anonymous_ip_hash IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Internal policy, rate-limiting, global cap, and attempt tracking tables
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_internal.anonymous_reporting_policy (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  is_enabled boolean NOT NULL DEFAULT false,
  max_reports_per_ip_per_day integer NOT NULL DEFAULT 3
    CHECK (max_reports_per_ip_per_day BETWEEN 1 AND 20),
  max_attempts_per_ip_window integer NOT NULL DEFAULT 12
    CHECK (max_attempts_per_ip_window BETWEEN 1 AND 200),
  attempt_window_minutes integer NOT NULL DEFAULT 15
    CHECK (attempt_window_minutes BETWEEN 1 AND 1440),
  global_daily_max_reports integer NOT NULL DEFAULT 150
    CHECK (global_daily_max_reports BETWEEN 1 AND 10000),
  global_daily_max_bytes bigint NOT NULL DEFAULT 157286400
    CHECK (global_daily_max_bytes BETWEEN 1048576 AND 1073741824),
  max_image_bytes integer NOT NULL DEFAULT 1048576
    CHECK (max_image_bytes BETWEEN 65536 AND 1048576),
  retention_days integer NOT NULL DEFAULT 30
    CHECK (retention_days BETWEEN 7 AND 90),
  reset_timezone text NOT NULL DEFAULT 'UTC'
    CHECK (reset_timezone = 'UTC'),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

INSERT INTO app_internal.anonymous_reporting_policy (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

DROP TRIGGER IF EXISTS trg_anonymous_reporting_policy_touch_updated ON app_internal.anonymous_reporting_policy;
CREATE TRIGGER trg_anonymous_reporting_policy_touch_updated
  BEFORE UPDATE ON app_internal.anonymous_reporting_policy
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

CREATE TABLE IF NOT EXISTS app_internal.anonymous_rate_limit_counters (
  utc_day date NOT NULL,
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  success_count integer NOT NULL DEFAULT 0 CHECK (success_count >= 0),
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  first_submitted_at timestamptz NOT NULL,
  last_submitted_at timestamptz NOT NULL,
  PRIMARY KEY (utc_day, ip_hash)
);

CREATE TABLE IF NOT EXISTS app_internal.anonymous_global_daily_counters (
  utc_day date PRIMARY KEY,
  success_count integer NOT NULL DEFAULT 0 CHECK (success_count >= 0),
  total_bytes bigint NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

DROP TRIGGER IF EXISTS trg_anonymous_global_daily_counters_touch_updated ON app_internal.anonymous_global_daily_counters;
CREATE TRIGGER trg_anonymous_global_daily_counters_touch_updated
  BEFORE UPDATE ON app_internal.anonymous_global_daily_counters
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

CREATE TABLE IF NOT EXISTS app_internal.anonymous_request_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_hash text NOT NULL CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  attempt_outcome text NOT NULL CHECK (
    attempt_outcome IN (
      'accepted',
      'rate_limited_daily',
      'rate_limited_burst',
      'rejected_turnstile',
      'rejected_validation',
      'rejected_global_cap',
      'rejected_disabled',
      'error'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_anon_req_attempts_ip_time
  ON app_internal.anonymous_request_attempts (ip_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_anon_req_attempts_created
  ON app_internal.anonymous_request_attempts (created_at);

ALTER TABLE app_internal.anonymous_reporting_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.anonymous_rate_limit_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.anonymous_global_daily_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE app_internal.anonymous_request_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE app_internal.anonymous_reporting_policy FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.anonymous_rate_limit_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.anonymous_global_daily_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_internal.anonymous_request_attempts FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE app_internal.anonymous_reporting_policy TO service_role;
GRANT SELECT ON TABLE app_internal.anonymous_rate_limit_counters TO service_role;
GRANT SELECT ON TABLE app_internal.anonymous_global_daily_counters TO service_role;
GRANT SELECT ON TABLE app_internal.anonymous_request_attempts TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Reference code generator & updated evidence assessment (supports anon IP burst)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.generate_anonymous_reference_code()
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, extensions, app_internal
AS $$
DECLARE
  v_alphabet constant text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes bytea := extensions.gen_random_bytes(10);
  v_out text := 'RS-ANON-';
  v_idx integer;
  v_pos integer;
BEGIN
  FOR v_idx IN 0..9 LOOP
    v_pos := (get_byte(v_bytes, v_idx) % length(v_alphabet)) + 1;
    v_out := v_out || substr(v_alphabet, v_pos, 1);
  END LOOP;
  RETURN v_out;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.generate_anonymous_reference_code() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.generate_anonymous_reference_code() TO service_role;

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

  IF v_report.gps_accuracy_meters IS NOT NULL AND v_report.gps_accuracy_meters > 45.0 THEN
    v_reasons := array_append(v_reasons, 'insufficient_location_accuracy');
  END IF;
  IF v_report.location_source = 'manual_pin' THEN
    v_reasons := array_append(v_reasons, 'manual_location_selection');
  END IF;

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
  ELSIF v_report.is_anonymous = true AND v_report.anonymous_ip_hash IS NOT NULL AND v_has_img THEN
    SELECT count(*)::integer INTO v_repeat_sha_count
    FROM public.hazard_reports other_hr
    JOIN public.report_images other_ri ON other_ri.report_id = other_hr.id AND other_ri.evidence_role = 'hazard_report'
    WHERE other_hr.is_anonymous = true
      AND other_hr.anonymous_ip_hash = v_report.anonymous_ip_hash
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
      'Deterministic assessment flagged report evidence for automated review.',
      v_status
    );
  END IF;

  RETURN QUERY SELECT v_report.id, v_status, v_reasons;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.assess_report_evidence(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.assess_report_evidence(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Public read status RPC (non-PII configuration & UTC daily reset window)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_anonymous_reporting_public_status()
RETURNS TABLE (
  is_enabled boolean,
  max_reports_per_ip_per_day integer,
  max_image_bytes integer,
  reset_timezone text,
  next_reset_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT
    p.is_enabled,
    p.max_reports_per_ip_per_day,
    p.max_image_bytes,
    p.reset_timezone,
    (((timezone('UTC', now())::date + 1)::timestamp) AT TIME ZONE 'UTC') AS next_reset_at
  FROM app_internal.anonymous_reporting_policy p
  WHERE p.id = true
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.get_anonymous_reporting_public_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_anonymous_reporting_public_status() TO anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 5. Service-role-only preflight, attempt logging, and ACID submission RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_anonymous_attempt(
  p_ip_hash text,
  p_outcome text
)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_policy app_internal.anonymous_reporting_policy%ROWTYPE;
  v_recent_count integer := 0;
BEGIN
  IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN;
  END IF;

  IF p_outcome NOT IN (
    'accepted',
    'rate_limited_daily',
    'rate_limited_burst',
    'rejected_turnstile',
    'rejected_validation',
    'rejected_global_cap',
    'rejected_disabled',
    'error'
  ) THEN
    RETURN;
  END IF;

  SELECT * INTO v_policy FROM app_internal.anonymous_reporting_policy WHERE id = true;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT count(*)::integer INTO v_recent_count
  FROM app_internal.anonymous_request_attempts ara
  WHERE ara.ip_hash = p_ip_hash
    AND ara.created_at >= (v_now - make_interval(mins => v_policy.attempt_window_minutes));

  -- Bound rows written per IP per window to prevent table bloat under floods
  IF v_recent_count < (v_policy.max_attempts_per_ip_window + 10) THEN
    INSERT INTO app_internal.anonymous_request_attempts (ip_hash, attempt_outcome, created_at)
    VALUES (p_ip_hash, p_outcome, v_now);
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.record_anonymous_attempt(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_anonymous_attempt(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.anonymous_preflight_submission_check(
  p_ip_hash text,
  p_idempotency_key uuid,
  p_declared_byte_size bigint DEFAULT 0
)
RETURNS TABLE (
  allowed boolean,
  status_code text,
  remaining_quota integer,
  max_reports_per_day integer,
  max_image_bytes integer,
  next_reset_at timestamptz,
  existing_report_id uuid,
  existing_reference_code text,
  existing_evidence_status text,
  existing_moderation_state text,
  existing_hazard_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_utc_day date := (v_now AT TIME ZONE 'UTC')::date;
  v_next_reset timestamptz := (((v_utc_day + 1)::timestamp) AT TIME ZONE 'UTC');
  v_policy app_internal.anonymous_reporting_policy%ROWTYPE;
  v_existing public.hazard_reports%ROWTYPE;
  v_ip_count integer := 0;
  v_global app_internal.anonymous_global_daily_counters%ROWTYPE;
  v_attempt_count integer := 0;
  v_bytes bigint := greatest(0, coalesce(p_declared_byte_size, 0));
BEGIN
  IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT false, 'invalid_ip_hash'::text, 0, 3, 1048576, v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_policy FROM app_internal.anonymous_reporting_policy WHERE id = true;
  IF NOT FOUND OR NOT v_policy.is_enabled THEN
    RETURN QUERY SELECT false, 'disabled'::text, 0, coalesce(v_policy.max_reports_per_ip_per_day, 3), coalesce(v_policy.max_image_bytes, 1048576), v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  -- Check idempotency key first so safe retries of an accepted submission succeed without double-counting
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.hazard_reports hr
    WHERE hr.is_anonymous = true
      AND hr.anonymous_ip_hash = p_ip_hash
      AND hr.client_idempotency_key = p_idempotency_key
      AND hr.submission_state = 'submitted'
    LIMIT 1;

    IF FOUND THEN
      SELECT coalesce(c.success_count, 0) INTO v_ip_count
      FROM app_internal.anonymous_rate_limit_counters c
      WHERE c.utc_day = v_utc_day AND c.ip_hash = p_ip_hash;

      RETURN QUERY SELECT
        true,
        'already_submitted'::text,
        greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)),
        v_policy.max_reports_per_ip_per_day,
        v_policy.max_image_bytes,
        v_next_reset,
        v_existing.id,
        v_existing.anonymous_reference_code,
        v_existing.evidence_processing_status::text,
        v_existing.moderation_state::text,
        v_existing.hazard_id;
      RETURN;
    END IF;
  END IF;

  SELECT count(*)::integer INTO v_attempt_count
  FROM app_internal.anonymous_request_attempts ara
  WHERE ara.ip_hash = p_ip_hash
    AND ara.created_at >= (v_now - make_interval(mins => v_policy.attempt_window_minutes));

  IF v_attempt_count >= v_policy.max_attempts_per_ip_window THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rate_limited_burst');
    RETURN QUERY SELECT false, 'rate_limited_burst'::text, 0, v_policy.max_reports_per_ip_per_day, v_policy.max_image_bytes, v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT coalesce(c.success_count, 0) INTO v_ip_count
  FROM app_internal.anonymous_rate_limit_counters c
  WHERE c.utc_day = v_utc_day AND c.ip_hash = p_ip_hash;

  IF coalesce(v_ip_count, 0) >= v_policy.max_reports_per_ip_per_day THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rate_limited_daily');
    RETURN QUERY SELECT false, 'rate_limited_daily'::text, 0, v_policy.max_reports_per_ip_per_day, v_policy.max_image_bytes, v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  SELECT * INTO v_global
  FROM app_internal.anonymous_global_daily_counters g
  WHERE g.utc_day = v_utc_day;

  IF FOUND AND (
    v_global.success_count >= v_policy.global_daily_max_reports
    OR (v_global.total_bytes + v_bytes) > v_policy.global_daily_max_bytes
  ) THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_global_cap');
    RETURN QUERY SELECT false, 'global_cap_reached'::text, 0, v_policy.max_reports_per_ip_per_day, v_policy.max_image_bytes, v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  IF v_bytes > v_policy.max_image_bytes THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_validation');
    RETURN QUERY SELECT false, 'image_too_large'::text, greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)), v_policy.max_reports_per_ip_per_day, v_policy.max_image_bytes, v_next_reset, NULL::uuid, NULL::text, NULL::text, NULL::text, NULL::uuid;
    RETURN;
  END IF;

  RETURN QUERY SELECT
    true,
    'allowed'::text,
    greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)),
    v_policy.max_reports_per_ip_per_day,
    v_policy.max_image_bytes,
    v_next_reset,
    NULL::uuid,
    NULL::text,
    NULL::text,
    NULL::text,
    NULL::uuid;
END;
$$;

REVOKE ALL ON FUNCTION public.anonymous_preflight_submission_check(text, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.anonymous_preflight_submission_check(text, uuid, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.submit_anonymous_hazard_report(
  p_ip_hash text,
  p_idempotency_key uuid,
  p_category_id uuid,
  p_latitude double precision,
  p_longitude double precision,
  p_location_source text,
  p_gps_accuracy_meters double precision DEFAULT NULL,
  p_description text DEFAULT NULL,
  p_client_captured_at timestamptz DEFAULT NULL,
  p_privacy_acknowledged boolean DEFAULT false,
  p_storage_object_path text DEFAULT NULL,
  p_mime_type text DEFAULT NULL,
  p_file_size_bytes bigint DEFAULT NULL,
  p_width_px integer DEFAULT NULL,
  p_height_px integer DEFAULT NULL,
  p_sha256_checksum text DEFAULT NULL,
  p_perceptual_hash text DEFAULT NULL,
  p_perceptual_hash_algorithm text DEFAULT 'dhash_v2',
  p_capture_source text DEFAULT 'gallery_file',
  p_exif_present boolean DEFAULT false
)
RETURNS TABLE (
  accepted boolean,
  outcome_code text,
  is_duplicate_idempotency boolean,
  report_id uuid,
  reference_code text,
  remaining_quota integer,
  next_reset_at timestamptz,
  evidence_processing_status text,
  moderation_state text,
  hazard_id uuid,
  worker_dispatch_result text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_utc_day date := (v_now AT TIME ZONE 'UTC')::date;
  v_next_reset timestamptz := (((v_utc_day + 1)::timestamp) AT TIME ZONE 'UTC');
  v_policy app_internal.anonymous_reporting_policy%ROWTYPE;
  v_existing public.hazard_reports%ROWTYPE;
  v_ip_count integer := 0;
  v_global app_internal.anonymous_global_daily_counters%ROWTYPE;
  v_category_active boolean;
  v_pilot_id uuid;
  v_point extensions.geography;
  v_desc text := nullif(btrim(coalesce(p_description, '')), '');
  v_path text := btrim(coalesce(p_storage_object_path, ''));
  v_algo text := coalesce(nullif(btrim(coalesce(p_perceptual_hash_algorithm, '')), ''), 'dhash_v2');
  v_ref_code text;
  v_ref_attempt integer := 0;
  v_report_id uuid;
  v_image_id uuid;
  v_worker_dispatch text := 'queued_for_cron';
  v_final_report public.hazard_reports%ROWTYPE;
BEGIN
  IF p_ip_hash IS NULL OR p_ip_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT false, 'invalid_ip_hash'::text, false, NULL::uuid, NULL::text, 0, v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rejected'::text;
    RETURN;
  END IF;

  -- Total-ordered advisory locks prevent concurrent rate-limit bypasses without deadlocks
  PERFORM pg_advisory_xact_lock(hashtext('anon_global:' || v_utc_day::text));
  PERFORM pg_advisory_xact_lock(hashtext('anon_ip:' || p_ip_hash || ':' || v_utc_day::text));

  SELECT * INTO v_policy FROM app_internal.anonymous_reporting_policy WHERE id = true;
  IF NOT FOUND OR NOT v_policy.is_enabled THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_disabled');
    RETURN QUERY SELECT false, 'disabled'::text, false, NULL::uuid, NULL::text, 0, v_next_reset, NULL::text, NULL::text, NULL::uuid, 'disabled'::text;
    RETURN;
  END IF;

  SELECT coalesce(c.success_count, 0) INTO v_ip_count
  FROM app_internal.anonymous_rate_limit_counters c
  WHERE c.utc_day = v_utc_day AND c.ip_hash = p_ip_hash;

  -- Re-check idempotency inside lock so concurrent or retried identical keys never double-count
  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing
    FROM public.hazard_reports hr
    WHERE hr.is_anonymous = true
      AND hr.anonymous_ip_hash = p_ip_hash
      AND hr.client_idempotency_key = p_idempotency_key
      AND hr.submission_state = 'submitted'
    LIMIT 1;

    IF FOUND THEN
      RETURN QUERY SELECT
        true,
        'already_submitted'::text,
        true,
        v_existing.id,
        v_existing.anonymous_reference_code,
        greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)),
        v_next_reset,
        v_existing.evidence_processing_status::text,
        v_existing.moderation_state::text,
        v_existing.hazard_id,
        'idempotent_existing'::text;
      RETURN;
    END IF;
  END IF;

  IF coalesce(v_ip_count, 0) >= v_policy.max_reports_per_ip_per_day THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rate_limited_daily');
    RETURN QUERY SELECT false, 'rate_limited_daily'::text, false, NULL::uuid, NULL::text, 0, v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rate_limited'::text;
    RETURN;
  END IF;

  SELECT * INTO v_global
  FROM app_internal.anonymous_global_daily_counters g
  WHERE g.utc_day = v_utc_day;

  IF FOUND AND (
    v_global.success_count >= v_policy.global_daily_max_reports
    OR (v_global.total_bytes + greatest(0, coalesce(p_file_size_bytes, 0))) > v_policy.global_daily_max_bytes
  ) THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_global_cap');
    RETURN QUERY SELECT false, 'global_cap_reached'::text, false, NULL::uuid, NULL::text, 0, v_next_reset, NULL::text, NULL::text, NULL::uuid, 'global_cap_reached'::text;
    RETURN;
  END IF;

  -- Server-side input validation
  IF p_idempotency_key IS NULL OR p_privacy_acknowledged IS DISTINCT FROM true THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_validation');
    RETURN QUERY SELECT false, 'privacy_or_key_required'::text, false, NULL::uuid, NULL::text, greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)), v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rejected'::text;
    RETURN;
  END IF;

  SELECT hc.is_active INTO v_category_active
  FROM public.hazard_categories hc
  WHERE hc.id = p_category_id;
  IF NOT coalesce(v_category_active, false) THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_validation');
    RETURN QUERY SELECT false, 'invalid_category'::text, false, NULL::uuid, NULL::text, greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)), v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rejected'::text;
    RETURN;
  END IF;

  IF NOT app_internal.is_point_in_india_coverage(p_latitude, p_longitude) THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_validation');
    RETURN QUERY SELECT false, 'out_of_coverage'::text, false, NULL::uuid, NULL::text, greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)), v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rejected'::text;
    RETURN;
  END IF;

  IF p_location_source NOT IN ('browser_gps', 'manual_pin', 'gps_adjusted')
     OR p_capture_source NOT IN ('camera_capture', 'gallery_file')
     OR p_mime_type NOT IN ('image/jpeg', 'image/png', 'image/webp')
     OR p_file_size_bytes IS NULL OR p_file_size_bytes <= 0 OR p_file_size_bytes > v_policy.max_image_bytes
     OR p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 4096
     OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 4096
     OR p_sha256_checksum IS NULL OR p_sha256_checksum !~ '^[0-9a-f]{64}$'
     OR (p_perceptual_hash IS NOT NULL AND p_perceptual_hash !~ '^[0-9a-f]{16}$')
     OR v_algo NOT IN ('dhash_v1', 'dhash_v2')
     OR (v_desc IS NOT NULL AND char_length(v_desc) > 1000)
     OR v_path !~ '^anonymous/[0-9]{4}-[0-9]{2}-[0-9]{2}/[a-zA-Z0-9._-]+$'
     OR position('..' in v_path) > 0 THEN
    PERFORM public.record_anonymous_attempt(p_ip_hash, 'rejected_validation');
    RETURN QUERY SELECT false, 'invalid_submission_payload'::text, false, NULL::uuid, NULL::text, greatest(0, v_policy.max_reports_per_ip_per_day - coalesce(v_ip_count, 0)), v_next_reset, NULL::text, NULL::text, NULL::uuid, 'rejected'::text;
    RETURN;
  END IF;

  SELECT pa.id INTO v_pilot_id
  FROM public.pilot_areas pa
  WHERE pa.is_active = true
  ORDER BY (pa.code = 'india_in') DESC
  LIMIT 1;

  v_point := extensions.ST_SetSRID(extensions.ST_MakePoint(p_longitude, p_latitude), 4326)::extensions.geography;

  LOOP
    v_ref_attempt := v_ref_attempt + 1;
    v_ref_code := app_internal.generate_anonymous_reference_code();
    EXIT WHEN NOT EXISTS (
      SELECT 1 FROM public.hazard_reports hr WHERE hr.anonymous_reference_code = v_ref_code
    ) OR v_ref_attempt >= 5;
  END LOOP;

  INSERT INTO public.hazard_reports (
    reporter_id,
    hazard_id,
    pilot_area_id,
    category_id,
    description,
    landmark_note,
    reported_latitude,
    reported_longitude,
    reported_location,
    location_source,
    gps_accuracy_meters,
    client_captured_at,
    server_received_at,
    submitted_at,
    submission_state,
    moderation_state,
    client_idempotency_key,
    evidence_processing_status,
    matching_status,
    evidence_assessment_status,
    evidence_assessment_reasons,
    expires_at,
    is_anonymous,
    anonymous_reference_code,
    anonymous_ip_hash,
    privacy_acknowledged_at
  )
  VALUES (
    NULL,
    NULL,
    v_pilot_id,
    p_category_id,
    v_desc,
    NULL,
    p_latitude,
    p_longitude,
    v_point,
    p_location_source,
    p_gps_accuracy_meters,
    p_client_captured_at,
    v_now,
    v_now,
    'submitted',
    'pending_review',
    p_idempotency_key,
    'pending',
    'pending_evaluation',
    'pending_processing',
    ARRAY['fingerprint_pending']::text[],
    NULL,
    true,
    v_ref_code,
    p_ip_hash,
    v_now
  )
  RETURNING id INTO v_report_id;

  INSERT INTO public.report_images (
    report_id,
    uploader_id,
    evidence_role,
    storage_bucket,
    storage_object_path,
    mime_type,
    file_size_bytes,
    width_px,
    height_px,
    sha256_checksum,
    perceptual_hash,
    perceptual_hash_algorithm,
    fingerprint_trust_state,
    privacy_status,
    validation_status,
    exif_stripped,
    capture_source
  )
  VALUES (
    v_report_id,
    NULL,
    'hazard_report',
    'private-evidence-originals',
    v_path,
    p_mime_type,
    p_file_size_bytes,
    p_width_px,
    p_height_px,
    p_sha256_checksum,
    p_perceptual_hash,
    v_algo,
    'client_unverified',
    'unprocessed',
    'pending',
    NOT coalesce(p_exif_present, false),
    p_capture_source
  )
  RETURNING id INTO v_image_id;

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
    v_report_id,
    v_image_id,
    'private-evidence-originals',
    v_path,
    p_mime_type,
    p_file_size_bytes,
    p_sha256_checksum,
    1,
    'queued'
  )
  ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

  INSERT INTO app_internal.anonymous_rate_limit_counters (
    utc_day,
    ip_hash,
    success_count,
    total_bytes,
    first_submitted_at,
    last_submitted_at
  )
  VALUES (
    v_utc_day,
    p_ip_hash,
    1,
    p_file_size_bytes,
    v_now,
    v_now
  )
  ON CONFLICT (utc_day, ip_hash) DO UPDATE SET
    success_count = app_internal.anonymous_rate_limit_counters.success_count + 1,
    total_bytes = app_internal.anonymous_rate_limit_counters.total_bytes + EXCLUDED.total_bytes,
    last_submitted_at = v_now;

  INSERT INTO app_internal.anonymous_global_daily_counters (
    utc_day,
    success_count,
    total_bytes,
    updated_at
  )
  VALUES (
    v_utc_day,
    1,
    p_file_size_bytes,
    v_now
  )
  ON CONFLICT (utc_day) DO UPDATE SET
    success_count = app_internal.anonymous_global_daily_counters.success_count + 1,
    total_bytes = app_internal.anonymous_global_daily_counters.total_bytes + EXCLUDED.total_bytes,
    updated_at = v_now;

  PERFORM public.record_anonymous_attempt(p_ip_hash, 'accepted');

  BEGIN
    PERFORM app_internal.evaluate_report_duplicate_matching(v_report_id);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;

  PERFORM app_internal.assess_report_evidence(v_report_id);

  BEGIN
    v_worker_dispatch := app_internal.request_immediate_evidence_processing('anonymous_edge_submit');
  EXCEPTION WHEN OTHERS THEN
    v_worker_dispatch := 'dispatch_deferred_to_cron';
  END;

  SELECT * INTO v_final_report
  FROM public.hazard_reports hr
  WHERE hr.id = v_report_id;

  RETURN QUERY SELECT
    true,
    'accepted'::text,
    false,
    v_report_id,
    v_ref_code,
    greatest(0, v_policy.max_reports_per_ip_per_day - (coalesce(v_ip_count, 0) + 1)),
    v_next_reset,
    v_final_report.evidence_processing_status::text,
    v_final_report.moderation_state::text,
    v_final_report.hazard_id,
    v_worker_dispatch;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_anonymous_hazard_report(text, uuid, uuid, double precision, double precision, text, double precision, text, timestamptz, boolean, text, text, bigint, integer, integer, text, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_anonymous_hazard_report(text, uuid, uuid, double precision, double precision, text, double precision, text, timestamptz, boolean, text, text, bigint, integer, integer, text, text, text, text, boolean) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Bounded retention cleanup for anonymous rate-limit hashes and attempt logs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.cleanup_expired_anonymous_rate_data()
RETURNS TABLE (
  pruned_request_attempts integer,
  pruned_ip_daily_counters integer,
  pruned_global_daily_counters integer,
  scrubbed_report_ip_hashes integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_utc_day date := (v_now AT TIME ZONE 'UTC')::date;
  v_retention_days integer := 30;
  v_attempts integer := 0;
  v_ip_counters integer := 0;
  v_global_counters integer := 0;
  v_scrubbed_reports integer := 0;
BEGIN
  SELECT coalesce(p.retention_days, 30) INTO v_retention_days
  FROM app_internal.anonymous_reporting_policy p
  WHERE p.id = true;

  DELETE FROM app_internal.anonymous_request_attempts
  WHERE created_at < v_now - interval '7 days';
  GET DIAGNOSTICS v_attempts = ROW_COUNT;

  DELETE FROM app_internal.anonymous_rate_limit_counters
  WHERE utc_day < (v_utc_day - v_retention_days);
  GET DIAGNOSTICS v_ip_counters = ROW_COUNT;

  DELETE FROM app_internal.anonymous_global_daily_counters
  WHERE utc_day < (v_utc_day - v_retention_days);
  GET DIAGNOSTICS v_global_counters = ROW_COUNT;

  UPDATE public.hazard_reports
  SET
    anonymous_ip_hash = NULL,
    anonymous_ip_hash_purged_at = v_now,
    updated_at = v_now
  WHERE is_anonymous = true
    AND anonymous_ip_hash IS NOT NULL
    AND submitted_at < v_now - make_interval(days => v_retention_days);
  GET DIAGNOSTICS v_scrubbed_reports = ROW_COUNT;

  RETURN QUERY SELECT v_attempts, v_ip_counters, v_global_counters, v_scrubbed_reports;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.cleanup_expired_anonymous_rate_data() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.cleanup_expired_anonymous_rate_data() TO service_role;

CREATE OR REPLACE FUNCTION app_internal.run_data_retention_cleanup()
RETURNS TABLE (
  expired_drafts_marked integer,
  scrubbed_old_withdrawn_notes integer,
  pruned_terminal_worker_jobs integer,
  scrubbed_closed_complaint_emails integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_expired_drafts integer := 0;
  v_scrubbed_notes integer := 0;
  v_pruned_jobs integer := 0;
  v_scrubbed_emails integer := 0;
BEGIN
  SELECT count(*)::integer
  INTO v_expired_drafts
  FROM app_internal.cleanup_expired_report_drafts(100);

  UPDATE public.hazard_reports
  SET
    description = NULL,
    landmark_note = NULL,
    updated_at = v_now
  WHERE submission_state = 'withdrawn'
    AND (description IS NOT NULL OR landmark_note IS NOT NULL)
    AND updated_at < v_now - interval '30 days';
  GET DIAGNOSTICS v_scrubbed_notes = ROW_COUNT;

  DELETE FROM app_internal.evidence_processing_jobs
  WHERE status IN ('completed', 'failed')
    AND updated_at < v_now - interval '90 days';
  GET DIAGNOSTICS v_pruned_jobs = ROW_COUNT;

  UPDATE public.content_privacy_reports
  SET
    reporter_contact_email = NULL,
    updated_at = v_now
  WHERE status IN ('resolved_action_taken', 'dismissed')
    AND reporter_contact_email IS NOT NULL
    AND coalesce(reviewed_at, updated_at) < v_now - interval '180 days';
  GET DIAGNOSTICS v_scrubbed_emails = ROW_COUNT;

  PERFORM app_internal.cleanup_expired_anonymous_rate_data();

  RETURN QUERY SELECT
    v_expired_drafts,
    v_scrubbed_notes,
    v_pruned_jobs,
    v_scrubbed_emails;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.run_data_retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.run_data_retention_cleanup() TO service_role;
