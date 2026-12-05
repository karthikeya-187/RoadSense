-- Migration 24 (Phase 11): Admin Moderation Console, Staff Authorization Guards,
-- Manual Photograph Redaction Derivatives, Fingerprint Version Isolation (dhash_v2),
-- Audit Continuity, and Concurrency Protections.
--
-- Security & Privacy Invariants:
--   - Zero automatic administrator promotion; staff roles rest exclusively in public.user_roles.
--   - Suspended/restricted staff (user_reputation.reputation_state = 'restricted' and unexpired)
--     lose effective staff authorization immediately across both RLS and RPCs.
--   - Final active administrator cannot be revoked, restricted, or deleted.
--   - Public photograph delivery is strictly impossible from private-evidence-originals and
--     blocked unless an active approved derivative exists in private-evidence-redacted with
--     verified checksum parity and exif_stripped = true.
--   - Forward-only additive migration; preserves all existing accounts, reports, images, and history.

-- ---------------------------------------------------------------------------
-- 1. Schema extensions for staff suspensions, report feedback, & redaction derivatives
-- ---------------------------------------------------------------------------
ALTER TABLE public.user_reputation
  ADD COLUMN IF NOT EXISTS restriction_expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS restriction_reason text NULL
    CHECK (restriction_reason IS NULL OR char_length(btrim(restriction_reason)) BETWEEN 3 AND 500),
  ADD COLUMN IF NOT EXISTS restricted_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL;

ALTER TABLE public.hazard_reports
  ADD COLUMN IF NOT EXISTS citizen_moderation_note text NULL
    CHECK (citizen_moderation_note IS NULL OR char_length(btrim(citizen_moderation_note)) BETWEEN 3 AND 500),
  ADD COLUMN IF NOT EXISTS needs_additional_info boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS moderation_decided_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS moderation_decided_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS info_requested_at timestamptz NULL;

ALTER TABLE public.moderation_actions
  DROP CONSTRAINT IF EXISTS moderation_actions_action_type_check;

ALTER TABLE public.moderation_actions
  ADD CONSTRAINT moderation_actions_action_type_check CHECK (
    action_type IN (
      'publish',
      'hold',
      'reject',
      'archive',
      'verify',
      'reopen',
      'merge',
      'split',
      'restrict_user',
      'restore_user',
      'flag_privacy',
      'request_info',
      'defer_review',
      'dismiss_flag',
      'confirm_abuse',
      'grant_role',
      'revoke_role',
      'reputation_adjust',
      'redact_generate',
      'redact_approve',
      'redact_reject',
      'redact_withdraw',
      'publish_photo',
      'withdraw_photo'
    )
  );

-- Relax report_images algorithm check cleanly for Phase 11 dhash_v2 parity while preserving dhash_v1
ALTER TABLE public.report_images
  DROP CONSTRAINT IF EXISTS report_images_perceptual_hash_algorithm_check;

ALTER TABLE public.report_images
  ADD CONSTRAINT report_images_perceptual_hash_algorithm_check CHECK (
    perceptual_hash_algorithm IS NULL
    OR perceptual_hash_algorithm IN ('dhash_v1', 'dhash_v2')
  );

CREATE TABLE IF NOT EXISTS app_internal.image_redaction_derivatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  image_id uuid NOT NULL REFERENCES public.report_images(id) ON DELETE RESTRICT,
  source_sha256_checksum text NOT NULL CHECK (source_sha256_checksum ~ '^[0-9a-f]{64}$'),
  derivative_version integer NOT NULL CHECK (derivative_version >= 1),
  storage_bucket text NOT NULL CHECK (storage_bucket = 'private-evidence-redacted'),
  storage_object_path text NOT NULL UNIQUE CHECK (
    char_length(btrim(storage_object_path)) BETWEEN 3 AND 512
    AND position('..' IN storage_object_path) = 0
  ),
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760),
  width_px integer NOT NULL CHECK (width_px BETWEEN 1 AND 16384),
  height_px integer NOT NULL CHECK (height_px BETWEEN 1 AND 16384),
  derivative_sha256_checksum text NOT NULL CHECK (derivative_sha256_checksum ~ '^[0-9a-f]{64}$'),
  redaction_regions jsonb NOT NULL DEFAULT '[]'::jsonb,
  region_count integer NOT NULL DEFAULT 0 CHECK (region_count BETWEEN 0 AND 25),
  exif_verified_stripped boolean NOT NULL DEFAULT false,
  approval_state text NOT NULL DEFAULT 'pending_approval' CHECK (
    approval_state IN ('pending_approval', 'approved', 'rejected', 'withdrawn', 'superseded')
  ),
  created_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz NULL,
  review_reason text NULL CHECK (review_reason IS NULL OR char_length(btrim(review_reason)) BETWEEN 3 AND 1000),
  withdrawn_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  withdrawn_at timestamptz NULL,
  withdrawal_reason text NULL CHECK (withdrawal_reason IS NULL OR char_length(btrim(withdrawal_reason)) BETWEEN 3 AND 1000),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_ird_image_version UNIQUE (image_id, derivative_version)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ird_one_approved_per_image
  ON app_internal.image_redaction_derivatives (image_id)
  WHERE approval_state = 'approved';

CREATE INDEX IF NOT EXISTS idx_ird_image_state
  ON app_internal.image_redaction_derivatives (image_id, approval_state, created_at DESC);

DROP TRIGGER IF EXISTS trg_ird_immutable_created ON app_internal.image_redaction_derivatives;
CREATE TRIGGER trg_ird_immutable_created
  BEFORE UPDATE ON app_internal.image_redaction_derivatives
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

DROP TRIGGER IF EXISTS trg_ird_touch_updated ON app_internal.image_redaction_derivatives;
CREATE TRIGGER trg_ird_touch_updated
  BEFORE UPDATE ON app_internal.image_redaction_derivatives
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

REVOKE ALL ON TABLE app_internal.image_redaction_derivatives FROM PUBLIC, anon, authenticated;

ALTER TABLE public.report_images
  ADD COLUMN IF NOT EXISTS active_redacted_derivative_id uuid NULL
    REFERENCES app_internal.image_redaction_derivatives(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS public_display_approved boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS privacy_reviewed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS privacy_reviewed_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS normalized_redaction_regions jsonb NULL;

-- ---------------------------------------------------------------------------
-- 2. Strengthen role predicates, final-admin protection, & privacy bypass guard
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.current_user_has_any_role(required_roles public.app_role[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN false
    ELSE (
      EXISTS (
        SELECT 1
        FROM public.user_roles ur
        WHERE ur.user_id = auth.uid()
          AND ur.revoked_at IS NULL
          AND ur.role = ANY(required_roles)
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public.user_reputation urep
        WHERE urep.user_id = auth.uid()
          AND urep.reputation_state = 'restricted'
          AND (urep.restriction_expires_at IS NULL OR urep.restriction_expires_at > timezone('utc', now()))
      )
    )
  END;
$$;

REVOKE ALL ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) TO authenticated;

CREATE OR REPLACE FUNCTION app_internal.assert_staff_authorized(
  p_required_roles public.app_role[] DEFAULT ARRAY['moderator'::public.app_role, 'administrator'::public.app_role],
  p_max_auth_age_seconds integer DEFAULT 43200
)
RETURNS TABLE (
  actor_user_id uuid,
  actor_role public.app_role,
  mfa_aal text,
  auth_age_seconds integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_now_epoch double precision := extract(epoch FROM v_now);
  v_jwt jsonb := NULL;
  v_iat double precision := NULL;
  v_auth_age integer := NULL;
  v_aal text := 'aal1';
  v_active_ok boolean := false;
  v_restricted boolean := false;
  v_role public.app_role := NULL;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required for staff operations.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT
    (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
  INTO v_active_ok
  FROM auth.users au
  WHERE au.id = v_user_id;

  IF NOT coalesce(v_active_ok, false) THEN
    RAISE EXCEPTION 'Staff account must have a confirmed email and active non-banned status.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.user_reputation urep
    WHERE urep.user_id = v_user_id
      AND urep.reputation_state = 'restricted'
      AND (urep.restriction_expires_at IS NULL OR urep.restriction_expires_at > v_now)
  ) INTO v_restricted;

  IF v_restricted THEN
    RAISE EXCEPTION 'Suspended or restricted accounts cannot execute staff moderation operations.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT ur.role INTO v_role
  FROM public.user_roles ur
  WHERE ur.user_id = v_user_id
    AND ur.revoked_at IS NULL
    AND ur.role = ANY(p_required_roles)
  ORDER BY (ur.role = 'administrator'::public.app_role) DESC, ur.assigned_at ASC
  LIMIT 1;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Required staff role privileges are missing or revoked.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN
    v_jwt := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION
    WHEN OTHERS THEN
      v_jwt := NULL;
  END;

  IF v_jwt IS NOT NULL THEN
    IF nullif(btrim(coalesce(v_jwt ->> 'aal', '')), '') IS NOT NULL THEN
      v_aal := lower(btrim(v_jwt ->> 'aal'));
    END IF;

    IF (v_jwt ? 'iat') AND (v_jwt ->> 'iat') ~ '^[0-9]+(\.[0-9]+)?$' THEN
      v_iat := (v_jwt ->> 'iat')::double precision;
      v_auth_age := greatest(0, floor(v_now_epoch - v_iat)::integer);
      IF p_max_auth_age_seconds IS NOT NULL AND p_max_auth_age_seconds > 0 AND v_auth_age > p_max_auth_age_seconds THEN
        RAISE EXCEPTION 'Recent authentication is required for this staff action. Please sign in again.'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT v_user_id, v_role, v_aal, v_auth_age;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.assert_staff_authorized(public.app_role[], integer) FROM PUBLIC, anon, authenticated;

-- Protect against removing, revoking, or demoting the final active administrator
CREATE OR REPLACE FUNCTION app_internal.protect_last_administrator()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_remaining integer;
BEGIN
  IF OLD.role = 'administrator'::public.app_role AND OLD.revoked_at IS NULL THEN
    IF TG_OP = 'DELETE' OR NEW.revoked_at IS NOT NULL OR NEW.role <> 'administrator'::public.app_role THEN
      PERFORM pg_advisory_xact_lock(hashtext('roadsense_admin_role_guard'));
      SELECT count(*)::integer INTO v_remaining
      FROM public.user_roles ur
      WHERE ur.role = 'administrator'::public.app_role
        AND ur.revoked_at IS NULL
        AND ur.id <> OLD.id;

      IF v_remaining < 1 THEN
        RAISE EXCEPTION 'Cannot revoke or remove the final active administrator account.'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
    END IF;
  END IF;

  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_user_roles_protect_last_admin ON public.user_roles;
CREATE TRIGGER trg_user_roles_protect_last_admin
  BEFORE UPDATE OR DELETE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.protect_last_administrator();

-- Enforce public photograph privacy & checksum binding directly inside PostgreSQL
CREATE OR REPLACE FUNCTION app_internal.enforce_report_image_privacy_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_deriv app_internal.image_redaction_derivatives%ROWTYPE;
  v_expected_source_sha text := coalesce(NEW.server_sha256_checksum, NEW.sha256_checksum);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.server_sha256_checksum IS DISTINCT FROM OLD.server_sha256_checksum
       OR NEW.sha256_checksum IS DISTINCT FROM OLD.sha256_checksum
       OR NEW.storage_object_path IS DISTINCT FROM OLD.storage_object_path THEN
      NEW.public_display_approved := false;
      NEW.active_redacted_derivative_id := NULL;
      NEW.privacy_reviewed_at := NULL;
      NEW.privacy_reviewed_by := NULL;

      UPDATE app_internal.image_redaction_derivatives
      SET approval_state = 'superseded', updated_at = timezone('utc', now())
      WHERE image_id = NEW.id
        AND approval_state IN ('pending_approval', 'approved');
    END IF;
  END IF;

  IF NEW.public_display_approved THEN
    IF NEW.validation_status <> 'validated'::public.image_validation_status THEN
      RAISE EXCEPTION 'Unvalidated images cannot be approved for public display.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NOT coalesce(NEW.exif_stripped, false) THEN
      RAISE EXCEPTION 'Images without verified metadata stripping cannot be published publicly.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.privacy_status NOT IN ('redacted'::public.image_privacy_status, 'clean_verified'::public.image_privacy_status) THEN
      RAISE EXCEPTION 'Image privacy_status (%) does not authorize public display.', NEW.privacy_status
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF NEW.active_redacted_derivative_id IS NULL THEN
      RAISE EXCEPTION 'Public photo display requires a verified server-generated derivative record.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    SELECT * INTO v_deriv
    FROM app_internal.image_redaction_derivatives ird
    WHERE ird.id = NEW.active_redacted_derivative_id;

    IF NOT FOUND
       OR v_deriv.image_id <> NEW.id
       OR v_deriv.approval_state <> 'approved'
       OR NOT v_deriv.exif_verified_stripped
       OR v_deriv.storage_bucket <> 'private-evidence-redacted'
       OR v_deriv.source_sha256_checksum <> v_expected_source_sha THEN
      RAISE EXCEPTION 'Referenced redacted derivative is missing, unapproved, expired, or mismatched against source evidence.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_report_images_privacy_guard ON public.report_images;
CREATE TRIGGER trg_report_images_privacy_guard
  BEFORE INSERT OR UPDATE ON public.report_images
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_report_image_privacy_guard();

-- ---------------------------------------------------------------------------
-- 3. Section 28 Fix: Perceptual hash v2 compatibility & version isolation
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.record_server_verified_fingerprints(
  p_report_id uuid,
  p_server_sha256 text,
  p_server_perceptual_hash text,
  p_re_evaluate boolean DEFAULT true
)
RETURNS TABLE(report_id uuid, fingerprint_trust_state text, matching_status text, decision text, assigned_hazard_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_img public.report_images%ROWTYPE;
  v_sha text := lower(btrim(coalesce(p_server_sha256, '')));
  v_dhash text := lower(btrim(coalesce(p_server_perceptual_hash, '')));
  v_trust text;
  v_eval record;
  v_target_algo text;
BEGIN
  IF v_sha !~ '^[0-9a-f]{64}$' OR v_dhash !~ '^[0-9a-f]{16}$' THEN
    RAISE EXCEPTION 'Server SHA-256 (64 hex) and dHash (16 hex) are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_img
  FROM public.report_images ri
  WHERE ri.report_id = p_report_id
    AND ri.evidence_role = 'hazard_report'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No hazard_report image found for report %.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_target_algo := coalesce(v_img.perceptual_hash_algorithm, 'dhash_v2');

  -- If client uploaded legacy dhash_v1, verify SHA-256 byte identity safely before trusting
  IF v_img.sha256_checksum <> v_sha THEN
    v_trust := 'mismatch_flagged';
  ELSIF v_img.perceptual_hash IS NOT NULL
        AND v_img.perceptual_hash_algorithm = v_target_algo
        AND app_internal.hex64_hamming_distance(v_img.perceptual_hash, v_dhash) > 2 THEN
    v_trust := 'mismatch_flagged';
  ELSE
    v_trust := 'server_verified';
  END IF;

  UPDATE public.report_images
  SET
    server_sha256_checksum = v_sha,
    server_perceptual_hash = v_dhash,
    perceptual_hash = coalesce(perceptual_hash, v_dhash),
    perceptual_hash_algorithm = coalesce(perceptual_hash_algorithm, 'dhash_v2'),
    fingerprint_trust_state = v_trust,
    fingerprint_verified_at = v_now,
    updated_at = v_now
  WHERE id = v_img.id;

  IF p_re_evaluate THEN
    SELECT * INTO v_eval
    FROM app_internal.evaluate_report_duplicate_matching(p_report_id);

    RETURN QUERY SELECT p_report_id, v_trust, v_eval.matching_status, v_eval.decision, v_eval.assigned_hazard_id;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p_report_id,
    v_trust,
    hr.matching_status,
    'not_evaluated'::text,
    hr.hazard_id
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id;
END;
$$;

CREATE OR REPLACE FUNCTION app_internal.complete_evidence_processing_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_actual_byte_size bigint DEFAULT NULL::bigint,
  p_decoded_width integer DEFAULT NULL::integer,
  p_decoded_height integer DEFAULT NULL::integer,
  p_server_sha256 text DEFAULT NULL::text,
  p_server_dhash text DEFAULT NULL::text,
  p_dhash_algorithm text DEFAULT 'dhash_v2'::text,
  p_exif_present boolean DEFAULT false,
  p_exif_gps_present boolean DEFAULT false,
  p_exif_orientation integer DEFAULT NULL::integer,
  p_error_code text DEFAULT NULL::text,
  p_error_summary text DEFAULT NULL::text,
  p_cpu_ms integer DEFAULT NULL::integer,
  p_wall_ms integer DEFAULT NULL::integer
)
RETURNS TABLE(job_id uuid, job_status text, report_id uuid, fingerprint_trust_state text, evidence_assessment_status text, matching_status text)
LANGUAGE plpgsql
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
  v_repair_assess record;
  v_delay_sec integer;
  v_clean_err_code text := left(btrim(coalesce(p_error_code, '')), 64);
  v_clean_err_msg text := left(btrim(coalesce(p_error_summary, '')), 300);
  v_sha text := lower(btrim(coalesce(p_server_sha256, '')));
  v_dhash text := lower(btrim(coalesce(p_server_dhash, '')));
  v_algo text := lower(btrim(coalesce(p_dhash_algorithm, 'dhash_v2')));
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
    IF v_sha !~ '^[0-9a-f]{64}$'
       OR v_dhash !~ '^[0-9a-f]{16}$'
       OR v_algo NOT IN ('dhash_v1', 'dhash_v2') THEN
      RAISE EXCEPTION 'Valid SHA-256 and dhash_v1/dhash_v2 fingerprints are required for completed evidence verification.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    UPDATE public.report_images
    SET
      validation_status = 'validated'::public.image_validation_status,
      exif_stripped = (NOT coalesce(p_exif_present, false)),
      privacy_status = (CASE WHEN coalesce(p_exif_present, false) THEN 'redaction_pending' ELSE 'unprocessed' END)::public.image_privacy_status,
      server_byte_size = p_actual_byte_size,
      server_decoded_width_px = p_decoded_width,
      server_decoded_height_px = p_decoded_height,
      exif_metadata_detected = coalesce(p_exif_present, false),
      exif_gps_detected = coalesce(p_exif_gps_present, false),
      exif_orientation = p_exif_orientation,
      server_validation_notes = nullif(v_clean_err_msg, ''),
      updated_at = v_now
    WHERE id = v_img.id;

    -- Refresh v_img after update
    SELECT * INTO v_img FROM public.report_images ri WHERE ri.id = v_img.id;

    IF v_img.sha256_checksum <> v_sha THEN
      v_trust := 'mismatch_flagged';
    ELSIF v_img.perceptual_hash IS NOT NULL
          AND coalesce(v_img.perceptual_hash_algorithm, v_algo) = v_algo
          AND app_internal.hex64_hamming_distance(v_img.perceptual_hash, v_dhash) > 2 THEN
      v_trust := 'mismatch_flagged';
    ELSIF p_decoded_width IS NOT NULL AND v_img.width_px IS NOT NULL
          AND (abs(p_decoded_width - v_img.width_px) > 2 OR abs(p_decoded_height - v_img.height_px) > 2) THEN
      v_trust := 'mismatch_flagged';
    ELSE
      v_trust := 'server_verified';
    END IF;

    UPDATE public.report_images
    SET
      server_sha256_checksum = v_sha,
      server_perceptual_hash = v_dhash,
      perceptual_hash = CASE
        WHEN v_img.perceptual_hash_algorithm IS NULL OR v_img.perceptual_hash_algorithm = v_algo THEN coalesce(perceptual_hash, v_dhash)
        ELSE v_dhash
      END,
      perceptual_hash_algorithm = v_algo,
      fingerprint_trust_state = v_trust,
      fingerprint_verified_at = v_now,
      updated_at = v_now
    WHERE id = v_img.id;

    IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
      UPDATE public.repair_claims
      SET evidence_processing_status = 'processed'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.repair_claim_id;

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

      SELECT * INTO v_repair_assess
      FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);

      RETURN QUERY SELECT
        v_job.id,
        'completed'::text,
        v_job.repair_claim_id,
        v_trust,
        v_repair_assess.evidence_assessment_status,
        'repair_claim'::text;
      RETURN;
    END IF;

    IF v_job.report_id IS NOT NULL THEN
      SELECT * INTO v_match_res
      FROM app_internal.evaluate_report_duplicate_matching(v_job.report_id);

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'processed'::public.evidence_processing_status, updated_at = v_now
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
    END IF;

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

    RETURN QUERY SELECT
      v_job.id, 'completed'::text, NULL::uuid, v_trust, 'evidence_validated'::text, 'not_applicable'::text;
    RETURN;
  ELSIF p_outcome = 'invalid_evidence' THEN
    UPDATE public.report_images
    SET
      validation_status = 'rejected_format'::public.image_validation_status,
      fingerprint_trust_state = 'mismatch_flagged',
      server_byte_size = p_actual_byte_size,
      server_decoded_width_px = p_decoded_width,
      server_decoded_height_px = p_decoded_height,
      exif_metadata_detected = coalesce(p_exif_present, false),
      exif_gps_detected = coalesce(p_exif_gps_present, false),
      server_validation_notes = nullif(v_clean_err_msg, ''),
      updated_at = v_now
    WHERE id = v_img.id;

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

    IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
      UPDATE public.repair_claims
      SET evidence_processing_status = 'rejected'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.repair_claim_id;

      SELECT * INTO v_repair_assess
      FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);

      RETURN QUERY SELECT
        v_job.id, 'completed'::text, v_job.repair_claim_id, 'mismatch_flagged'::text,
        v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
      RETURN;
    END IF;

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'rejected'::public.evidence_processing_status, updated_at = v_now
    WHERE id = v_job.report_id;

    BEGIN
      PERFORM app_internal.evaluate_report_duplicate_matching(v_job.report_id);
    EXCEPTION
      WHEN OTHERS THEN NULL;
    END;

    SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

    RETURN QUERY
    SELECT v_job.id, 'completed'::text, v_job.report_id, 'mismatch_flagged'::text,
           v_assess.evidence_assessment_status, hr.matching_status
    FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
    RETURN;
  ELSE
    -- transient_failure branch
    IF v_job.attempt_count >= v_job.max_attempts THEN
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'failed',
        lease_token = NULL,
        lease_expires_at = NULL,
        last_error_code = coalesce(nullif(v_clean_err_code, ''), 'transient_retry_exhausted'),
        last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Exceeded maximum processing retry attempts.'),
        cpu_duration_ms = p_cpu_ms,
        wall_duration_ms = p_wall_ms,
        updated_at = v_now
      WHERE id = v_job.id;

      IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
        UPDATE public.repair_claims
        SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_job.repair_claim_id;

        SELECT * INTO v_repair_assess
        FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);

        RETURN QUERY SELECT
          v_job.id, 'failed'::text, v_job.repair_claim_id, v_img.fingerprint_trust_state,
          v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
        RETURN;
      END IF;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.report_id;

      SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);

      RETURN QUERY
      SELECT v_job.id, 'failed'::text, v_job.report_id, v_img.fingerprint_trust_state,
             v_assess.evidence_assessment_status, hr.matching_status
      FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
      RETURN;
    ELSE
      v_delay_sec := CASE v_job.attempt_count
        WHEN 1 THEN 120
        WHEN 2 THEN 300
        WHEN 3 THEN 900
        ELSE 1800
      END;

      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'retry_pending',
        lease_token = NULL,
        lease_expires_at = NULL,
        next_attempt_at = v_now + make_interval(secs => v_delay_sec),
        last_error_code = coalesce(nullif(v_clean_err_code, ''), 'transient_worker_error'),
        last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Temporary error deferred to next scheduled retry.'),
        cpu_duration_ms = p_cpu_ms,
        wall_duration_ms = p_wall_ms,
        updated_at = v_now
      WHERE id = v_job.id;

      IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
        UPDATE public.repair_claims
        SET evidence_processing_status = 'pending'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_job.repair_claim_id;

        SELECT * INTO v_repair_assess
        FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);

        RETURN QUERY SELECT
          v_job.id, 'retry_pending'::text, v_job.repair_claim_id, v_img.fingerprint_trust_state,
          v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
        RETURN;
      END IF;

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'pending'::public.evidence_processing_status, updated_at = v_now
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

-- Update finalize_hazard_report and finalize_repair_claim to allow BOTH 'dhash_v1' and 'dhash_v2'
CREATE OR REPLACE FUNCTION public.finalize_hazard_report(
  p_report_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file'::text,
  p_perceptual_hash text DEFAULT NULL::text,
  p_perceptual_hash_algorithm text DEFAULT NULL::text
)
RETURNS TABLE(report_id uuid, submission_state text, moderation_state public.moderation_publication_status, submitted_at timestamp with time zone, image_id uuid, file_size_bytes bigint, already_submitted boolean, matching_status text)
LANGUAGE plpgsql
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

  SELECT * INTO v_policy FROM app_internal.reporting_policy WHERE id = true;
  SELECT es.is_eligible, es.eligibility_reason INTO v_eligibility FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Hazard reporting is currently restricted to approved pilot test accounts while pilot verification checks are underway.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_report
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id AND hr.reporter_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report draft was not found or access is denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_report.submission_state = 'submitted' THEN
    SELECT * INTO v_existing_image
    FROM public.report_images ri
    WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report';

    IF FOUND AND v_existing_image.storage_object_path = p_storage_object_path THEN
      RETURN QUERY
      SELECT v_report.id, v_report.submission_state, v_report.moderation_state,
             coalesce(v_report.submitted_at, v_report.server_received_at),
             v_existing_image.id, v_existing_image.file_size_bytes, true, v_report.matching_status;
      RETURN;
    END IF;
    RAISE EXCEPTION 'This hazard report has already been finalized.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.submission_state <> 'draft_pending_evidence' THEN
    RAISE EXCEPTION 'Draft report is closed or withdrawn and cannot be finalized.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.expires_at IS NOT NULL AND v_report.expires_at <= v_now THEN
    UPDATE public.hazard_reports SET submission_state = 'withdrawn', updated_at = v_now WHERE id = v_report.id;
    RAISE EXCEPTION 'This reporting draft has expired before finalization. Please submit again.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT count(*)::integer INTO v_hour_count FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id AND hr.submission_state = 'submitted' AND hr.submitted_at >= (v_now - interval '1 hour');
  IF v_hour_count >= v_policy.max_reports_per_hour THEN
    RAISE EXCEPTION 'Hourly reporting limit reached (% reports per hour).', v_policy.max_reports_per_hour USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_day_count FROM public.hazard_reports hr
  WHERE hr.reporter_id = v_user_id AND hr.submission_state = 'submitted' AND hr.submitted_at >= (v_now - interval '24 hours');
  IF v_day_count >= v_policy.max_reports_per_day THEN
    RAISE EXCEPTION 'Daily reporting limit reached (% reports per 24 hours).', v_policy.max_reports_per_day USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF EXISTS (SELECT 1 FROM public.report_images ri WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report') THEN
    RAISE EXCEPTION 'Only one hazard photograph is permitted per report.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF position('..' IN p_storage_object_path) > 0
     OR array_length(storage.foldername(p_storage_object_path), 1) <> 2
     OR (storage.foldername(p_storage_object_path))[1] <> v_user_id::text
     OR (storage.foldername(p_storage_object_path))[2] <> v_report.id::text THEN
    RAISE EXCEPTION 'Uploaded photograph object path does not belong to this report draft.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported image MIME type.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 16384 OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 16384 THEN
    RAISE EXCEPTION 'Image dimensions must be between 1 and 16384 pixels.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_checksum := lower(btrim(coalesce(p_sha256_checksum, '')));
  IF v_checksum !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum format.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_perceptual_hash IS NOT NULL AND btrim(p_perceptual_hash) <> '' THEN
    v_dhash := lower(btrim(p_perceptual_hash));
    IF v_dhash !~ '^[0-9a-f]{16}$' THEN
      RAISE EXCEPTION 'Invalid perceptual hash format (expected 16 lowercase hex chars for 64-bit dHash).' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_dhash_alg := lower(btrim(coalesce(p_perceptual_hash_algorithm, 'dhash_v2')));
    IF v_dhash_alg NOT IN ('dhash_v1', 'dhash_v2') THEN
      RAISE EXCEPTION 'Unsupported perceptual hash algorithm identifier.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF p_capture_source IS NULL OR p_capture_source NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid image capture_source value.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata INTO v_storage_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals' AND o.name = p_storage_object_path AND coalesce(o.is_delete_marker, false) = false;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded photograph was not found in private storage.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (v_storage_obj.owner IS DISTINCT FROM v_user_id) AND (v_storage_obj.owner_id IS DISTINCT FROM v_user_id::text) THEN
    RAISE EXCEPTION 'Uploaded photograph ownership could not be verified.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN
    v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION WHEN invalid_text_representation THEN v_actual_bytes := NULL;
  END;

  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Uploaded photograph size (% bytes) violates the 1 MiB limit.', coalesce(v_actual_bytes, 0) USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN v_actual_mime := 'image/jpeg'; END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Uploaded photograph MIME type in storage does not match an allowed image format.' USING ERRCODE = 'invalid_parameter_value';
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
    submission_state = 'submitted', moderation_state = 'pending_review',
    evidence_processing_status = 'pending', matching_status = 'pending_evaluation',
    evidence_assessment_status = 'pending_processing', evidence_assessment_reasons = ARRAY['fingerprint_pending']::text[],
    evidence_assessed_at = v_now, expires_at = NULL, submitted_at = v_now, updated_at = v_now
  WHERE id = v_report.id;

  INSERT INTO app_internal.evidence_processing_jobs (
    report_id, image_id, storage_bucket, storage_object_path,
    expected_mime_type, expected_file_size_bytes, expected_sha256, image_version, status
  )
  VALUES (
    v_report.id, v_image_id, 'private-evidence-originals', p_storage_object_path,
    v_mime, v_actual_bytes, v_checksum, 1, 'queued'
  )
  ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

  BEGIN
    SELECT * INTO v_eval FROM app_internal.evaluate_report_duplicate_matching(v_report.id);
    v_match_status := v_eval.matching_status;
  EXCEPTION WHEN OTHERS THEN
    v_match_status := 'matching_failed';
    UPDATE public.hazard_reports SET matching_status = 'matching_failed', matching_evaluated_at = v_now, updated_at = v_now WHERE id = v_report.id;
  END;

  PERFORM app_internal.assess_report_evidence(v_report.id);

  RETURN QUERY SELECT v_report.id, 'submitted'::text, 'pending_review'::public.moderation_publication_status,
    v_now, v_image_id, v_actual_bytes, false, v_match_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_repair_claim(
  p_repair_claim_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file'::text,
  p_perceptual_hash text DEFAULT NULL::text,
  p_perceptual_hash_algorithm text DEFAULT NULL::text,
  p_claimed_repaired_at timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS TABLE(repair_claim_id uuid, hazard_id uuid, submission_state text, review_state public.repair_claim_review_state, submitted_at timestamp with time zone, image_id uuid, file_size_bytes bigint, already_submitted boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, storage, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_policy app_internal.reporting_policy%ROWTYPE;
  v_eligibility record;
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_existing_img public.report_images%ROWTYPE;
  v_before_img_id uuid := NULL;
  v_storage_obj record;
  v_actual_bytes bigint;
  v_actual_mime text;
  v_mime text;
  v_checksum text;
  v_dhash text := NULL;
  v_dhash_alg text := NULL;
  v_image_id uuid;
  v_claimed_at timestamptz := coalesce(p_claimed_repaired_at, v_now);
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to finalize a repair claim.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_repair_claim_id IS NULL OR p_storage_object_path IS NULL THEN
    RAISE EXCEPTION 'Repair claim ID and storage object path are required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_repair_claim:' || v_user_id::text));

  SELECT * INTO v_policy FROM app_internal.reporting_policy WHERE id = true;
  SELECT es.is_eligible INTO v_eligibility FROM app_internal.get_reporting_eligibility_state(v_user_id) es;
  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Repair claim submissions are currently restricted to approved pilot test accounts.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_claim FROM public.repair_claims rc WHERE rc.id = p_repair_claim_id AND rc.claimant_id = v_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim draft was not found or access is denied.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_claim.submission_state = 'submitted' THEN
    SELECT * INTO v_existing_img FROM public.report_images ri WHERE ri.repair_claim_id = v_claim.id AND ri.evidence_role = 'repair_after' LIMIT 1;
    RETURN QUERY SELECT v_claim.id, v_claim.hazard_id, v_claim.submission_state, v_claim.review_state,
      v_claim.submitted_at, v_existing_img.id, v_existing_img.file_size_bytes, true;
    RETURN;
  END IF;

  IF v_claim.submission_state <> 'draft_pending_evidence' THEN
    RAISE EXCEPTION 'This repair claim draft has already been withdrawn or superseded.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.expires_at IS NOT NULL AND v_claim.expires_at <= v_now THEN
    RAISE EXCEPTION 'Repair claim draft expired before photo upload was finalized.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id FOR UPDATE;
  IF NOT FOUND OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.canonical_hazard_id IS NOT NULL
     OR v_hazard.lifecycle_status NOT IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status) THEN
    RAISE EXCEPTION 'Target hazard is no longer open for a repair claim.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.repair_claims rc
    WHERE rc.hazard_id = v_hazard.id AND rc.id <> v_claim.id AND rc.submission_state = 'submitted'
      AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
  ) THEN
    RAISE EXCEPTION 'Another repair claim is already open for this hazard.' USING ERRCODE = 'unique_violation';
  END IF;

  IF position('..' IN p_storage_object_path) > 0
     OR array_length(storage.foldername(p_storage_object_path), 1) <> 3
     OR (storage.foldername(p_storage_object_path))[1] <> v_user_id::text
     OR (storage.foldername(p_storage_object_path))[2] <> 'repair-claims'
     OR (storage.foldername(p_storage_object_path))[3] <> v_claim.id::text THEN
    RAISE EXCEPTION 'Uploaded repair photograph path does not match this repair claim draft.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported image MIME type.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 16384 OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 16384 THEN
    RAISE EXCEPTION 'Image dimensions must be between 1 and 16384 pixels.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_checksum := lower(btrim(coalesce(p_sha256_checksum, '')));
  IF v_checksum !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum format.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_perceptual_hash IS NOT NULL AND btrim(p_perceptual_hash) <> '' THEN
    v_dhash := lower(btrim(p_perceptual_hash));
    IF v_dhash !~ '^[0-9a-f]{16}$' THEN
      RAISE EXCEPTION 'Invalid perceptual hash format.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_dhash_alg := lower(btrim(coalesce(p_perceptual_hash_algorithm, 'dhash_v2')));
    IF v_dhash_alg NOT IN ('dhash_v1', 'dhash_v2') THEN
      RAISE EXCEPTION 'Unsupported perceptual hash algorithm.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF p_capture_source IS NULL OR p_capture_source NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid capture_source value.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_claimed_at > (v_now + interval '5 minutes') THEN
    RAISE EXCEPTION 'claimed_repaired_at cannot be in the future.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata INTO v_storage_obj FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals' AND o.name = p_storage_object_path AND coalesce(o.is_delete_marker, false) = false;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded repair photograph was not found in private storage.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (v_storage_obj.owner IS DISTINCT FROM v_user_id) AND (v_storage_obj.owner_id IS DISTINCT FROM v_user_id::text) THEN
    RAISE EXCEPTION 'Uploaded repair photograph ownership could not be verified.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION WHEN invalid_text_representation THEN v_actual_bytes := NULL;
  END;
  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Uploaded photograph size (% bytes) violates the 1 MiB limit.', coalesce(v_actual_bytes, 0) USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN v_actual_mime := 'image/jpeg'; END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Uploaded photograph MIME type in storage does not match allowed format.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT ri.id INTO v_before_img_id FROM public.hazard_reports hr
  JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
  WHERE hr.hazard_id = v_hazard.id AND hr.submission_state = 'submitted'
  ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr.submitted_at DESC NULLS LAST LIMIT 1;

  INSERT INTO public.report_images (
    report_id, repair_claim_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
    mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
    perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
    privacy_status, validation_status, exif_stripped, capture_source
  )
  VALUES (
    NULL, v_claim.id, v_user_id, 'repair_after', 'private-evidence-originals', p_storage_object_path,
    v_mime, v_actual_bytes, p_width_px, p_height_px, v_checksum,
    v_dhash, v_dhash_alg, 'client_unverified',
    'unprocessed', 'pending', false, p_capture_source
  )
  RETURNING id INTO v_image_id;

  UPDATE public.repair_claims
  SET
    before_image_id = v_before_img_id, after_image_id = v_image_id,
    submission_state = 'submitted', review_state = 'pending_verification'::public.repair_claim_review_state,
    claimed_repaired_at = v_claimed_at, server_submitted_at = v_now, submitted_at = v_now, expires_at = NULL,
    evidence_processing_status = 'pending'::public.evidence_processing_status,
    evidence_assessment_status = 'pending_processing', evidence_assessment_reasons = ARRAY['fingerprint_pending']::text[],
    evidence_assessed_at = v_now, pre_claim_hazard_lifecycle_status = v_hazard.lifecycle_status, updated_at = v_now
  WHERE id = v_claim.id;

  PERFORM app_internal.transition_hazard_lifecycle(
    v_hazard.id, 'repair_reported'::public.hazard_lifecycle_status, 'repair_claimed'::public.hazard_event_type,
    'citizen', v_user_id, NULL, v_claim.id, 'citizen_repair_claim_submitted'
  );

  INSERT INTO app_internal.evidence_processing_jobs (
    report_id, repair_claim_id, job_kind, image_id, storage_bucket, storage_object_path,
    expected_mime_type, expected_file_size_bytes, expected_sha256, image_version, status
  )
  VALUES (
    NULL, v_claim.id, 'repair_evidence', v_image_id, 'private-evidence-originals', p_storage_object_path,
    v_mime, v_actual_bytes, v_checksum, 1, 'queued'
  )
  ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

  PERFORM app_internal.compare_and_assess_repair_claim(v_claim.id);

  RETURN QUERY SELECT v_claim.id, v_hazard.id, 'submitted'::text, 'pending_verification'::public.repair_claim_review_state,
    v_now, v_image_id, v_actual_bytes, false;
END;
$$;

-- Never silently compare dhash_v1 vs dhash_v2 in duplicate matching or repair assessment
CREATE OR REPLACE FUNCTION app_internal.evaluate_report_duplicate_matching(p_report_id uuid)
RETURNS TABLE(report_id uuid, matching_status text, decision text, assigned_hazard_id uuid, evaluation_run_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_run_id uuid := gen_random_uuid();
  v_cfg app_internal.duplicate_detection_config%ROWTYPE;
  v_report public.hazard_reports%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_has_img boolean := false;
  v_uncertainty_m double precision;
  v_search_radius_m double precision;
  v_active_sha text;
  v_active_dhash text;
  v_active_algo text := 'dhash_v1';
  v_trust_state text := 'client_unverified';
  v_distant_reuse boolean := false;
  v_local_reuse boolean := false;
  v_reuse_distance_m double precision := NULL;
  v_reuse_dhash_dist integer := NULL;
  v_reuse_same_sha boolean := false;
  v_reuse_other_hazard uuid := NULL;
  v_recurrence_hazard uuid := NULL;
  v_recurrence_dist_m double precision := NULL;
  v_cand_count integer := 0;
  v_top1_hazard uuid := NULL;
  v_top1_score numeric(5, 2) := NULL;
  v_top1_dist double precision := NULL;
  v_top1_lifecycle public.hazard_lifecycle_status := NULL;
  v_top1_dhash_dist integer := NULL;
  v_top1_exact_sha boolean := false;
  v_top1_cand_trust text := 'client_unverified';
  v_top2_score numeric(5, 2) := NULL;
  v_decision text;
  v_reason text;
  v_assigned_hazard uuid := NULL;
  v_final_status text;
  v_new_hazard_id uuid;
  v_score_dist numeric(5, 2);
  v_score_gps numeric(5, 2);
  v_score_visual numeric(5, 2);
  v_score_fresh numeric(5, 2);
  v_total_score numeric(5, 2);
  v_dhash_dist integer;
  v_sha_match boolean;
  v_img_cmp text;
  v_age_days double precision;
  v_cand_sha text;
  v_cand_dhash text;
  v_cand_algo text;
  v_cand_trust text;
  v_cand_row record;
BEGIN
  SELECT * INTO v_cfg FROM app_internal.duplicate_detection_config WHERE id = true;
  SELECT * INTO v_report FROM public.hazard_reports hr WHERE hr.id = p_report_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard report % was not found for duplicate matching.', p_report_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Only finalized submitted reports can be evaluated for duplicates.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_report.hazard_id IS NOT NULL AND v_report.matching_status IN ('candidate_created', 'linked_existing') THEN
    RETURN QUERY
    SELECT v_report.id, v_report.matching_status,
      CASE v_report.matching_status WHEN 'linked_existing' THEN 'strong_match' ELSE 'no_suitable_candidate' END::text,
      v_report.hazard_id,
      coalesce((SELECT e.evaluation_run_id FROM app_internal.duplicate_match_evaluations e WHERE e.report_id = v_report.id AND e.is_active = true ORDER BY e.evaluated_at DESC LIMIT 1), v_run_id);
    RETURN;
  END IF;

  SELECT * INTO v_img FROM public.report_images ri WHERE ri.report_id = v_report.id AND ri.evidence_role = 'hazard_report' LIMIT 1;
  v_has_img := FOUND;

  v_uncertainty_m := app_internal.compute_effective_uncertainty_meters(
    v_report.location_source, v_report.gps_accuracy_meters,
    v_cfg.default_manual_pin_uncertainty_meters, v_cfg.default_missing_gps_uncertainty_meters,
    v_cfg.min_adjusted_gps_uncertainty_meters
  );

  PERFORM app_internal.acquire_spatial_matching_locks(v_report.category_id, v_report.reported_latitude, v_report.reported_longitude);

  UPDATE app_internal.duplicate_match_evaluations SET is_active = false
  WHERE app_internal.duplicate_match_evaluations.report_id = v_report.id AND is_active = true;

  IF v_report.moderation_state = 'rejected' OR NOT v_has_img OR v_img.validation_status IN ('rejected_format', 'rejected_policy') OR v_img.privacy_status = 'rejected_privacy' THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, effective_uncertainty_meters, category_compatible,
      image_comparison_result, evidence_trust_state, heuristic_score, score_components,
      algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_uncertainty_m, false, 'not_compared',
      coalesce(v_img.fingerprint_trust_state, 'client_unverified'), 0.00, '{}'::jsonb,
      v_cfg.algorithm_version, v_cfg.threshold_config_version,
      'matching_failed', 'Report or evidence image is missing or rejected and excluded from canonical matching.'
    );
    UPDATE public.hazard_reports SET matching_status = 'matching_failed', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'matching_failed'::text, 'matching_failed'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  v_trust_state := v_img.fingerprint_trust_state;
  v_active_algo := coalesce(v_img.perceptual_hash_algorithm, 'dhash_v1');
  IF v_trust_state = 'server_verified' THEN
    v_active_sha := coalesce(v_img.server_sha256_checksum, v_img.sha256_checksum);
    v_active_dhash := coalesce(v_img.server_perceptual_hash, v_img.perceptual_hash);
  ELSE
    v_active_sha := v_img.sha256_checksum;
    v_active_dhash := v_img.perceptual_hash;
  END IF;

  FOR v_cand_row IN
    SELECT
      other_hr.id AS other_report_id,
      other_hr.reporter_id AS other_reporter_id,
      other_hr.hazard_id AS other_hazard_id,
      extensions.ST_Distance(v_report.reported_location, other_hr.reported_location) AS distance_meters,
      (coalesce(other_ri.server_sha256_checksum, other_ri.sha256_checksum) = v_active_sha) AS exact_sha_match,
      CASE
        WHEN coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v1') = v_active_algo
        THEN app_internal.hex64_hamming_distance(v_active_dhash, coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash))
        ELSE NULL::integer
      END AS dhash_dist
    FROM public.report_images other_ri
    JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
    WHERE other_ri.report_id <> v_report.id
      AND other_ri.evidence_role = 'hazard_report'
      AND other_hr.submission_state = 'submitted'
      AND other_hr.moderation_state <> 'rejected'
      AND other_ri.validation_status NOT IN ('rejected_format', 'rejected_policy')
      AND other_ri.privacy_status <> 'rejected_privacy'
      AND (
        other_ri.sha256_checksum = v_active_sha
        OR other_ri.server_sha256_checksum = v_active_sha
        OR (
          coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v1') = v_active_algo
          AND v_active_dhash ~ '^[0-9a-f]{16}$'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_active_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_active_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_active_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_active_dhash, 13, 4)
          )
        )
      )
    LIMIT 10
  LOOP
    IF v_cand_row.exact_sha_match OR (v_cand_row.dhash_dist IS NOT NULL AND v_cand_row.dhash_dist <= v_cfg.max_dhash_reuse_bits) THEN
      IF v_cand_row.distance_meters > v_cfg.distant_reuse_min_meters THEN
        v_distant_reuse := true; v_reuse_distance_m := v_cand_row.distance_meters;
        v_reuse_dhash_dist := v_cand_row.dhash_dist; v_reuse_same_sha := v_cand_row.exact_sha_match;
        v_reuse_other_hazard := app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id);
        EXIT;
      ELSIF v_cand_row.exact_sha_match OR (v_cand_row.other_reporter_id = v_report.reporter_id) THEN
        v_local_reuse := true;
        v_reuse_distance_m := coalesce(v_reuse_distance_m, v_cand_row.distance_meters);
        v_reuse_dhash_dist := coalesce(v_reuse_dhash_dist, v_cand_row.dhash_dist);
        v_reuse_same_sha := v_reuse_same_sha OR v_cand_row.exact_sha_match;
        v_reuse_other_hazard := coalesce(v_reuse_other_hazard, app_internal.resolve_canonical_hazard_id(v_cand_row.other_hazard_id));
      END IF;
    END IF;
  END LOOP;

  IF v_distant_reuse THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_reuse_other_hazard, v_reuse_other_hazard,
      v_reuse_distance_m, v_uncertainty_m, true,
      CASE WHEN v_reuse_same_sha THEN 'exact_sha256_match' ELSE 'perceptual_near_match' END,
      v_reuse_dhash_dist, v_trust_state, true, true, 0.00,
      jsonb_build_object('reuse_distance_m', round(v_reuse_distance_m::numeric, 2), 'exact_sha_match', v_reuse_same_sha),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'possible_evidence_reuse',
      'Identical or near-identical photograph matched a distant observation (> 100 m); retained for location consistency review.'
    );
    UPDATE public.hazard_reports SET matching_status = 'pending_matching_review', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'pending_matching_review'::text, 'possible_evidence_reuse'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  SELECT app_internal.resolve_canonical_hazard_id(h.id) AS resolved_id, extensions.ST_Distance(h.location, v_report.reported_location) AS dist_m
  INTO v_recurrence_hazard, v_recurrence_dist_m
  FROM public.hazards h
  WHERE h.category_id = v_report.category_id AND h.moderation_status <> 'rejected'
    AND h.lifecycle_status IN ('repair_verified', 'repair_reported', 'awaiting_verification')
    AND (h.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h.pilot_area_id = v_report.pilot_area_id)
    AND extensions.ST_DWithin(h.location, v_report.reported_location, v_cfg.recurrence_radius_meters)
  ORDER BY extensions.ST_Distance(h.location, v_report.reported_location) ASC LIMIT 1;

  IF v_recurrence_hazard IS NOT NULL THEN
    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_recurrence_hazard, v_recurrence_hazard, v_recurrence_dist_m, v_uncertainty_m, true,
      CASE WHEN v_trust_state = 'server_verified' THEN 'not_compared' ELSE 'client_unverified_only' END,
      NULL, v_trust_state, v_local_reuse, false, 0.00,
      jsonb_build_object('recurrence_distance_m', round(v_recurrence_dist_m::numeric, 2)),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'possible_recurrence',
      'Observation sits near a previously repaired hazard; flagged as possible recurrence without altering existing repair history.'
    );
    UPDATE public.hazard_reports SET matching_status = 'possible_recurrence', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
    RETURN QUERY SELECT v_report.id, 'possible_recurrence'::text, 'possible_recurrence'::text, NULL::uuid, v_run_id;
    RETURN;
  END IF;

  v_search_radius_m := least(v_cfg.max_search_radius_meters, greatest(v_cfg.base_search_radius_meters, v_cfg.base_search_radius_meters + v_uncertainty_m * 0.5));
  v_score_gps := CASE
    WHEN v_uncertainty_m <= 10.0 THEN 15.00
    WHEN v_uncertainty_m <= 25.0 THEN 10.00
    WHEN v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters THEN 5.00
    ELSE 0.00
  END;

  FOR v_cand_row IN
    WITH raw_nearby AS (
      SELECT h_raw.id, app_internal.resolve_canonical_hazard_id(h_raw.id) AS resolved_id
      FROM public.hazards h_raw
      WHERE h_raw.category_id = v_report.category_id AND h_raw.moderation_status <> 'rejected'
        AND h_raw.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
        AND (h_raw.pilot_area_id IS NULL OR v_report.pilot_area_id IS NULL OR h_raw.pilot_area_id = v_report.pilot_area_id)
        AND h_raw.last_observed_at >= (v_now - make_interval(days => v_cfg.max_candidate_age_days))
        AND extensions.ST_DWithin(h_raw.location, v_report.reported_location, v_search_radius_m)
      ORDER BY extensions.ST_Distance(h_raw.location, v_report.reported_location) ASC
      LIMIT v_cfg.max_candidates_evaluated
    )
    SELECT DISTINCT ON (rn.resolved_id)
      rn.resolved_id, h.lifecycle_status, h.last_observed_at,
      extensions.ST_Distance(h.location, v_report.reported_location) AS distance_m
    FROM raw_nearby rn
    JOIN public.hazards h ON h.id = rn.resolved_id
    WHERE h.moderation_status <> 'rejected'
      AND h.lifecycle_status IN ('reported', 'verified_active', 'reopened', 'stale')
    ORDER BY rn.resolved_id, extensions.ST_Distance(h.location, v_report.reported_location) ASC
  LOOP
    v_cand_count := v_cand_count + 1;
    v_cand_sha := NULL; v_cand_dhash := NULL; v_cand_algo := 'dhash_v1'; v_cand_trust := 'client_unverified';

    SELECT
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_sha256_checksum, ri.sha256_checksum) ELSE ri.sha256_checksum END,
      CASE WHEN ri.fingerprint_trust_state = 'server_verified' THEN coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ELSE ri.perceptual_hash END,
      coalesce(ri.perceptual_hash_algorithm, 'dhash_v1'),
      ri.fingerprint_trust_state
    INTO v_cand_sha, v_cand_dhash, v_cand_algo, v_cand_trust
    FROM public.hazard_reports hr_c
    JOIN public.report_images ri ON ri.report_id = hr_c.id AND ri.evidence_role = 'hazard_report'
    WHERE hr_c.hazard_id = v_cand_row.resolved_id AND hr_c.submission_state = 'submitted' AND hr_c.moderation_state <> 'rejected'
      AND ri.validation_status NOT IN ('rejected_format', 'rejected_policy') AND ri.privacy_status <> 'rejected_privacy'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr_c.submitted_at ASC LIMIT 1;

    v_score_dist := round((40.0 * greatest(0.0, 1.0 - (v_cand_row.distance_m / 40.0)))::numeric, 2);
    v_age_days := greatest(0.0, extract(epoch FROM (v_now - v_cand_row.last_observed_at)) / 86400.0);
    v_score_fresh := CASE WHEN v_age_days <= 7.0 THEN 15.00 WHEN v_age_days <= 30.0 THEN 11.00 WHEN v_age_days <= 90.0 THEN 6.00 ELSE 2.00 END;

    v_sha_match := (v_cand_sha IS NOT NULL AND v_active_sha IS NOT NULL AND v_cand_sha = v_active_sha);
    v_dhash_dist := CASE WHEN v_cand_algo = v_active_algo THEN app_internal.hex64_hamming_distance(v_active_dhash, v_cand_dhash) ELSE NULL::integer END;

    IF v_trust_state = 'server_verified' AND v_cand_trust = 'server_verified' THEN
      IF v_sha_match THEN
        v_img_cmp := 'exact_sha256_match'; v_score_visual := 0.00;
      ELSIF v_cand_algo <> v_active_algo THEN
        v_img_cmp := 'not_compared'; v_score_visual := 0.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 4 THEN
        v_img_cmp := 'perceptual_near_match'; v_score_visual := 30.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= v_cfg.max_dhash_near_match_bits THEN
        v_img_cmp := 'perceptual_near_match'; v_score_visual := 24.00;
      ELSIF v_dhash_dist IS NOT NULL AND v_dhash_dist <= 14 THEN
        v_img_cmp := 'perceptual_different'; v_score_visual := 10.00;
      ELSIF v_dhash_dist IS NOT NULL THEN
        v_img_cmp := 'perceptual_different'; v_score_visual := 0.00;
      ELSE
        v_img_cmp := 'not_compared'; v_score_visual := 0.00;
      END IF;
    ELSE
      v_img_cmp := 'client_unverified_only'; v_score_visual := 0.00;
    END IF;

    v_total_score := least(100.00, v_score_dist + v_score_gps + v_score_visual + v_score_fresh);

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, candidate_hazard_id, resolved_canonical_hazard_id,
      geographic_distance_meters, effective_uncertainty_meters, category_compatible,
      image_comparison_result, dhash_hamming_distance, evidence_trust_state,
      evidence_reuse_detected, location_inconsistency_detected, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_cand_row.resolved_id, v_cand_row.resolved_id,
      v_cand_row.distance_m, v_uncertainty_m, true,
      v_img_cmp, v_dhash_dist, v_trust_state, (v_sha_match OR v_local_reuse), false, v_total_score,
      jsonb_build_object(
        'distance_score', v_score_dist, 'gps_confidence_score', v_score_gps,
        'visual_score', v_score_visual, 'freshness_score', v_score_fresh,
        'source_algo', v_active_algo, 'candidate_algo', v_cand_algo,
        'heuristic_disclaimer', 'Explainable Phase 7/11 heuristic score; not a probability.'
      ),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, 'ambiguous_candidate',
      'Candidate scored; awaiting final leader evaluation.'
    );

    IF v_top1_score IS NULL OR v_total_score > v_top1_score THEN
      v_top2_score := v_top1_score;
      v_top1_score := v_total_score; v_top1_hazard := v_cand_row.resolved_id;
      v_top1_dist := v_cand_row.distance_m; v_top1_lifecycle := v_cand_row.lifecycle_status;
      v_top1_dhash_dist := v_dhash_dist; v_top1_exact_sha := v_sha_match; v_top1_cand_trust := v_cand_trust;
    ELSIF v_top2_score IS NULL OR v_total_score > v_top2_score THEN
      v_top2_score := v_total_score;
    END IF;
  END LOOP;

  IF v_cand_count = 0 THEN
    IF v_local_reuse AND v_reuse_same_sha THEN
      UPDATE public.hazard_reports SET matching_status = 'pending_matching_review', matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now WHERE id = v_report.id;
      RETURN QUERY SELECT v_report.id, 'pending_matching_review'::text, 'possible_evidence_reuse'::text, NULL::uuid, v_run_id;
      RETURN;
    END IF;

    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id,
      v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location, v_uncertainty_m,
      'reported'::public.hazard_lifecycle_status, 'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1, v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id; v_decision := 'no_suitable_candidate'; v_final_status := 'candidate_created';
    v_reason := 'No nearby compatible canonical hazard existed; created a private canonical hazard candidate.';

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_new_hazard_id, 'hazard_created'::public.hazard_event_type, 'reported'::public.hazard_lifecycle_status,
      'system', v_report.id, 'phase7_private_candidate_created', v_now
    );

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason, 'system', v_cfg.algorithm_version, v_run_id);

    INSERT INTO app_internal.duplicate_match_evaluations (
      evaluation_run_id, report_id, resolved_canonical_hazard_id, effective_uncertainty_meters,
      category_compatible, image_comparison_result, evidence_trust_state, heuristic_score,
      score_components, algorithm_version, threshold_config_version, decision, decision_reason
    )
    VALUES (
      v_run_id, v_report.id, v_new_hazard_id, v_uncertainty_m, true, 'not_compared', v_trust_state, 0.00,
      jsonb_build_object('gps_confidence_score', v_score_gps),
      v_cfg.algorithm_version, v_cfg.threshold_config_version, v_decision, v_reason
    );
  ELSIF NOT v_local_reuse
        AND NOT v_top1_exact_sha
        AND v_trust_state = 'server_verified'
        AND v_top1_cand_trust = 'server_verified'
        AND v_uncertainty_m <= v_cfg.max_auto_link_uncertainty_meters
        AND v_top1_dist <= v_cfg.auto_link_max_distance_meters
        AND v_top1_score >= v_cfg.strong_match_min_score
        AND (v_top1_dhash_dist IS NOT NULL AND v_top1_dhash_dist <= v_cfg.max_dhash_near_match_bits)
        AND (v_top2_score IS NULL OR (v_top1_score - v_top2_score) >= v_cfg.min_leader_margin) THEN
    v_assigned_hazard := v_top1_hazard; v_decision := 'strong_match'; v_final_status := 'linked_existing';
    v_reason := 'Conservative spatial, category, GPS uncertainty, single-leader margin, and server-verified perceptual match thresholds passed.';

    UPDATE public.hazards SET report_count = report_count + 1, last_observed_at = greatest(last_observed_at, v_now), updated_at = v_now WHERE id = v_top1_hazard;
    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_top1_hazard, 'auto_linked', v_reason, 'system', v_cfg.algorithm_version, v_run_id);
  ELSIF v_top1_dist > v_cfg.ambiguity_zone_distance_meters AND v_top1_score < v_cfg.ambiguous_min_score THEN
    INSERT INTO public.hazards (
      category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
      lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
      evidence_confidence, confidence_status, independent_confirmation_count, report_count,
      first_observed_at, last_observed_at
    )
    VALUES (
      v_report.category_id, v_report.pilot_area_id, v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
      v_uncertainty_m, 'reported'::public.hazard_lifecycle_status, 'pending_review'::public.moderation_publication_status,
      NULL, 'unassessed', NULL, 'unassessed', 0, 1, v_now, v_now
    )
    RETURNING id INTO v_new_hazard_id;

    v_assigned_hazard := v_new_hazard_id; v_decision := 'no_suitable_candidate'; v_final_status := 'candidate_created';
    v_reason := 'Nearby candidates fell below ambiguity score and distance bounds; created a separate private canonical candidate.';

    INSERT INTO public.hazard_events (
      hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, related_report_id, summary_code, occurred_at
    )
    VALUES (v_new_hazard_id, 'hazard_created'::public.hazard_event_type, 'reported'::public.hazard_lifecycle_status, 'system', v_report.id, 'phase7_separate_candidate_created', v_now);

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, algorithm_version, evaluation_run_id
    )
    VALUES (v_report.id, v_report.hazard_id, v_new_hazard_id, 'initial_candidate', v_reason, 'system', v_cfg.algorithm_version, v_run_id);
  ELSE
    v_decision := 'ambiguous_candidate'; v_final_status := 'pending_matching_review';
    v_reason := CASE
      WHEN v_trust_state <> 'server_verified' OR v_top1_cand_trust <> 'server_verified'
        THEN 'Nearby compatible candidate exists; withheld auto-link because image fingerprints remain client_unverified.'
      WHEN v_uncertainty_m > v_cfg.max_auto_link_uncertainty_meters
        THEN 'Nearby candidate exists but reported location uncertainty exceeds safe auto-link limit.'
      WHEN v_top2_score IS NOT NULL AND (v_top1_score - v_top2_score) < v_cfg.min_leader_margin
        THEN 'Multiple competing nearby candidates achieved similar heuristic scores; deferred for review.'
      ELSE 'Nearby candidate detected with differing or insufficient visual evidence; retained for review.'
    END;
  END IF;

  IF v_cand_count > 0 THEN
    UPDATE app_internal.duplicate_match_evaluations SET decision = v_decision, decision_reason = v_reason
    WHERE id = (SELECT e.id FROM app_internal.duplicate_match_evaluations e WHERE e.evaluation_run_id = v_run_id AND e.candidate_hazard_id = v_top1_hazard LIMIT 1);
  END IF;

  UPDATE public.hazard_reports
  SET hazard_id = coalesce(v_assigned_hazard, hazard_id), matching_status = v_final_status,
      matching_evaluated_at = v_now, matching_algorithm_version = v_cfg.algorithm_version, updated_at = v_now
  WHERE id = v_report.id;

  RETURN QUERY SELECT v_report.id, v_final_status, v_decision, v_assigned_hazard, v_run_id;
END;
$$;

-- Never silently compare dhash_v1 vs dhash_v2 in repair evidence assessment
CREATE OR REPLACE FUNCTION app_internal.compare_and_assess_repair_claim(p_repair_claim_id uuid)
RETURNS TABLE(repair_claim_id uuid, evidence_assessment_status text, evidence_assessment_reasons text[], moderation_queued boolean)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_cat_code text := NULL;
  v_after public.report_images%ROWTYPE;
  v_before public.report_images%ROWTYPE;
  v_has_after boolean := false;
  v_has_before boolean := false;
  v_after_sha text := NULL;
  v_after_dhash text := NULL;
  v_after_algo text := 'dhash_v1';
  v_before_sha text := NULL;
  v_before_dhash text := NULL;
  v_before_algo text := 'dhash_v1';
  v_before_after_dist integer := NULL;
  v_distance_meters double precision := NULL;
  v_within_prox boolean := NULL;
  v_same_before_reuse boolean := false;
  v_external_sha_reuse boolean := false;
  v_external_dhash_near boolean := false;
  v_reasons text[] := ARRAY[]::text[];
  v_status text := 'pending_processing';
  v_needs_mod boolean := false;
  v_mod_prio text := 'normal';
  v_comparison jsonb;
BEGIN
  SELECT * INTO v_claim FROM public.repair_claims rc WHERE rc.id = p_repair_claim_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim % not found for assessment.', p_repair_claim_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id;
  SELECT hc.code INTO v_cat_code FROM public.hazard_categories hc WHERE hc.id = v_hazard.category_id;

  SELECT * INTO v_after FROM public.report_images ri
  WHERE ri.id = v_claim.after_image_id OR (ri.repair_claim_id = v_claim.id AND ri.evidence_role = 'repair_after')
  ORDER BY (ri.id = v_claim.after_image_id) DESC LIMIT 1;
  v_has_after := FOUND;

  IF v_claim.before_image_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.report_images ri WHERE ri.id = v_claim.before_image_id;
    v_has_before := FOUND;
  END IF;
  IF NOT v_has_before THEN
    SELECT ri.* INTO v_before FROM public.hazard_reports hr
    JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
    WHERE hr.hazard_id = v_claim.hazard_id AND hr.submission_state = 'submitted'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr.submitted_at DESC NULLS LAST LIMIT 1;
    v_has_before := FOUND;
  END IF;

  IF v_claim.observed_location IS NOT NULL AND v_hazard.location IS NOT NULL THEN
    v_distance_meters := round(extensions.ST_Distance(v_claim.observed_location, v_hazard.location)::numeric, 2)::double precision;
    v_within_prox := (v_distance_meters <= 60.0);
    IF NOT v_within_prox THEN v_reasons := array_append(v_reasons, 'location_far_from_hazard'); END IF;
  END IF;

  IF v_has_after THEN
    v_after_sha := coalesce(v_after.server_sha256_checksum, v_after.sha256_checksum);
    v_after_dhash := coalesce(v_after.server_perceptual_hash, v_after.perceptual_hash);
    v_after_algo := coalesce(v_after.perceptual_hash_algorithm, 'dhash_v1');

    IF coalesce(v_after.exif_metadata_detected, false) THEN v_reasons := array_append(v_reasons, 'exif_metadata_present'); END IF;
    IF coalesce(v_after.exif_gps_detected, false) THEN v_reasons := array_append(v_reasons, 'exif_gps_present'); END IF;
    IF v_after.server_decoded_width_px IS NOT NULL AND v_after.width_px IS NOT NULL
       AND (abs(v_after.server_decoded_width_px - v_after.width_px) > 2 OR abs(v_after.server_decoded_height_px - v_after.height_px) > 2) THEN
      v_reasons := array_append(v_reasons, 'client_dimensions_mismatch');
    END IF;

    IF v_has_before THEN
      v_before_sha := coalesce(v_before.server_sha256_checksum, v_before.sha256_checksum);
      v_before_dhash := coalesce(v_before.server_perceptual_hash, v_before.perceptual_hash);
      v_before_algo := coalesce(v_before.perceptual_hash_algorithm, 'dhash_v1');

      IF v_before_algo = v_after_algo AND v_before_dhash ~ '^[0-9a-f]{16}$' AND v_after_dhash ~ '^[0-9a-f]{16}$' THEN
        v_before_after_dist := app_internal.hex64_hamming_distance(v_before_dhash, v_after_dhash);
      END IF;

      IF (v_before_sha IS NOT NULL AND v_after_sha = v_before_sha)
         OR (v_before_after_dist IS NOT NULL AND v_before_after_dist <= 2) THEN
        v_same_before_reuse := true;
        v_reasons := array_append(v_reasons, 'possible_before_photo_reuse');
      END IF;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.report_images other_ri
      LEFT JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
      LEFT JOIN public.repair_claims other_rc ON other_rc.id = other_ri.repair_claim_id
      WHERE other_ri.id <> v_after.id
        AND coalesce(other_ri.server_sha256_checksum, other_ri.sha256_checksum) = v_after_sha
        AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
    ) INTO v_external_sha_reuse;
    IF v_external_sha_reuse AND NOT v_same_before_reuse THEN
      v_reasons := array_append(v_reasons, 'duplicate_evidence_reuse_detected');
    END IF;

    IF v_after_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1 FROM public.report_images other_ri
        LEFT JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
        LEFT JOIN public.repair_claims other_rc ON other_rc.id = other_ri.repair_claim_id
        WHERE other_ri.id <> v_after.id
          AND other_ri.repair_claim_id IS DISTINCT FROM v_claim.id
          AND coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v1') = v_after_algo
          AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_after_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_after_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_after_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_after_dhash, 13, 4)
          )
          AND app_internal.hex64_hamming_distance(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), v_after_dhash) <= 4
          AND coalesce(other_hr.hazard_id, other_rc.hazard_id) IS DISTINCT FROM v_claim.hazard_id
      ) INTO v_external_dhash_near;
      IF v_external_dhash_near THEN v_reasons := array_append(v_reasons, 'cross_hazard_near_identical_image'); END IF;
    END IF;
  END IF;

  IF NOT v_has_after OR v_after.validation_status IN ('rejected_format', 'rejected_policy') OR v_claim.evidence_processing_status = 'rejected' THEN
    v_reasons := array_append(v_reasons, 'invalid_image_binary'); v_status := 'technically_invalid'; v_needs_mod := true; v_mod_prio := 'high';
  ELSIF v_claim.evidence_processing_status = 'failed' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_processing_failed'); v_status := 'processing_failed'; v_needs_mod := true; v_mod_prio := 'normal';
  ELSIF v_after.validation_status = 'pending' OR v_after.fingerprint_trust_state = 'client_unverified' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_pending'); v_status := 'pending_processing';
  ELSE
    IF v_after.fingerprint_trust_state = 'mismatch_flagged' THEN v_reasons := array_append(v_reasons, 'fingerprint_mismatch'); END IF;
    IF 'fingerprint_mismatch' = ANY(v_reasons) OR 'location_far_from_hazard' = ANY(v_reasons)
       OR 'possible_before_photo_reuse' = ANY(v_reasons) OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons)
       OR 'cross_hazard_near_identical_image' = ANY(v_reasons) OR 'exif_metadata_present' = ANY(v_reasons)
       OR 'client_dimensions_mismatch' = ANY(v_reasons) THEN
      v_status := 'review_required'; v_needs_mod := true;
      v_mod_prio := CASE WHEN 'fingerprint_mismatch' = ANY(v_reasons) OR 'possible_before_photo_reuse' = ANY(v_reasons) OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons) THEN 'high' ELSE 'normal' END;
    ELSE
      v_reasons := array_append(v_reasons, 'evidence_validated'); v_status := 'evidence_validated';
    END IF;
  END IF;

  v_comparison := jsonb_build_object(
    'comparison_version', 'deterministic_v2', 'hazard_category_code', v_cat_code,
    'has_before_reference', v_has_before, 'has_after_evidence', v_has_after,
    'distance_from_hazard_meters', v_distance_meters, 'within_proximity_threshold', v_within_prox,
    'before_after_dhash_hamming', v_before_after_dist, 'before_algo', v_before_algo, 'after_algo', v_after_algo,
    'possible_before_photo_reuse', v_same_before_reuse, 'external_sha_reuse_detected', v_external_sha_reuse,
    'external_near_image_match', v_external_dhash_near,
    'after_fingerprint_trust_state', CASE WHEN v_has_after THEN v_after.fingerprint_trust_state ELSE 'missing' END,
    'assessed_at', v_now
  );

  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), ARRAY[]::text[]) INTO v_reasons FROM unnest(v_reasons) AS r;

  UPDATE public.repair_claims
  SET
    before_image_id = coalesce(before_image_id, CASE WHEN v_has_before THEN v_before.id ELSE NULL END),
    evidence_assessment_status = v_status, evidence_assessment_reasons = v_reasons,
    evidence_assessed_at = v_now, before_after_comparison = v_comparison,
    review_state = CASE
      WHEN v_status = 'technically_invalid' AND review_state = 'pending_verification' THEN 'disputed'::public.repair_claim_review_state
      WHEN v_status = 'review_required' AND review_state = 'pending_verification'
        AND ('possible_before_photo_reuse' = ANY(v_reasons) OR 'fingerprint_mismatch' = ANY(v_reasons) OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons))
        THEN 'under_review'::public.repair_claim_review_state
      ELSE review_state
    END,
    updated_at = v_now
  WHERE id = v_claim.id;

  IF v_needs_mod AND v_claim.submission_state = 'submitted' THEN
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type, v_claim.id, NULL, v_claim.hazard_id,
      v_mod_prio, v_reasons, 'Repair claim evidence assessment status: ' || v_status || '.', v_claim.evidence_processing_status::text
    );
  END IF;

  RETURN QUERY SELECT v_claim.id, v_status, v_reasons, v_needs_mod;
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Staff context, admin overview, & citizen feedback RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_my_staff_access_context()
RETURNS TABLE (
  user_id uuid,
  is_staff boolean,
  is_moderator boolean,
  is_administrator boolean,
  is_suspended boolean,
  is_email_verified boolean,
  active_roles text[],
  mfa_aal text,
  auth_age_seconds integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_now_epoch double precision := extract(epoch FROM v_now);
  v_roles text[] := ARRAY[]::text[];
  v_email_ok boolean := false;
  v_suspended boolean := false;
  v_jwt jsonb := NULL;
  v_aal text := 'aal1';
  v_auth_age integer := NULL;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, false, false, false, false, false, ARRAY[]::text[], 'aal1'::text, NULL::integer;
    RETURN;
  END IF;

  SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
  INTO v_email_ok
  FROM auth.users au WHERE au.id = v_user_id;

  SELECT coalesce(array_agg(ur.role::text ORDER BY ur.role::text), ARRAY[]::text[]) INTO v_roles
  FROM public.user_roles ur
  WHERE ur.user_id = v_user_id AND ur.revoked_at IS NULL;

  SELECT EXISTS (
    SELECT 1 FROM public.user_reputation urep
    WHERE urep.user_id = v_user_id
      AND urep.reputation_state = 'restricted'
      AND (urep.restriction_expires_at IS NULL OR urep.restriction_expires_at > v_now)
  ) INTO v_suspended;

  BEGIN
    v_jwt := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  EXCEPTION WHEN OTHERS THEN v_jwt := NULL;
  END;
  IF v_jwt IS NOT NULL THEN
    IF nullif(btrim(coalesce(v_jwt ->> 'aal', '')), '') IS NOT NULL THEN v_aal := lower(btrim(v_jwt ->> 'aal')); END IF;
    IF (v_jwt ? 'iat') AND (v_jwt ->> 'iat') ~ '^[0-9]+(\.[0-9]+)?$' THEN
      v_auth_age := greatest(0, floor(v_now_epoch - (v_jwt ->> 'iat')::double precision)::integer);
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_user_id,
    (coalesce(v_email_ok, false) AND NOT v_suspended AND ('moderator' = ANY(v_roles) OR 'administrator' = ANY(v_roles))),
    (coalesce(v_email_ok, false) AND NOT v_suspended AND 'moderator' = ANY(v_roles)),
    (coalesce(v_email_ok, false) AND NOT v_suspended AND 'administrator' = ANY(v_roles)),
    v_suspended,
    coalesce(v_email_ok, false),
    v_roles,
    v_aal,
    v_auth_age;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_report_moderation_feedback(p_report_id uuid)
RETURNS TABLE (
  report_id uuid,
  moderation_state public.moderation_publication_status,
  citizen_moderation_note text,
  needs_additional_info boolean,
  decided_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    hr.id,
    hr.moderation_state,
    hr.citizen_moderation_note,
    hr.needs_additional_info,
    hr.moderation_decided_at
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id
    AND hr.reporter_id = v_user_id
    AND hr.submission_state = 'submitted'
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_admin_dashboard_summary()
RETURNS TABLE (
  reports_awaiting_review bigint,
  evidence_processing_failures bigint,
  reports_requiring_privacy_review bigint,
  possible_duplicate_candidates bigint,
  pending_repair_claims bigint,
  disputed_repair_claims bigint,
  pending_reopening_requests bigint,
  unresolved_abuse_flags bigint,
  open_queue_total bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    (SELECT count(*)::bigint FROM public.hazard_reports hr WHERE hr.submission_state = 'submitted' AND hr.moderation_state IN ('pending_review', 'held')),
    (SELECT count(*)::bigint FROM public.hazard_reports hr WHERE hr.submission_state = 'submitted' AND (hr.evidence_processing_status IN ('failed', 'rejected') OR hr.evidence_assessment_status IN ('processing_failed', 'technically_invalid'))),
    (SELECT count(*)::bigint FROM public.report_images ri WHERE ri.validation_status = 'validated' AND (ri.privacy_status IN ('unprocessed', 'redaction_pending') OR (ri.privacy_status IN ('redacted', 'clean_verified') AND NOT ri.public_display_approved))),
    (SELECT count(*)::bigint FROM public.hazard_reports hr WHERE hr.submission_state = 'submitted' AND hr.matching_status IN ('pending_matching_review', 'possible_recurrence')),
    (SELECT count(*)::bigint FROM public.repair_claims rc WHERE rc.submission_state = 'submitted' AND rc.review_state IN ('pending_verification', 'under_review')),
    (SELECT count(*)::bigint FROM public.repair_claims rc WHERE rc.submission_state = 'submitted' AND rc.review_state = 'disputed'),
    (SELECT count(*)::bigint FROM public.hazard_reopening_requests rr WHERE rr.review_state = 'pending_review'),
    (SELECT count(*)::bigint FROM app_internal.moderation_review_queue mrq WHERE mrq.review_state IN ('pending', 'in_review')),
    (
      (SELECT count(*)::bigint FROM app_internal.moderation_review_queue mrq WHERE mrq.review_state IN ('pending', 'in_review'))
      + (SELECT count(*)::bigint FROM public.hazard_reports hr WHERE hr.submission_state = 'submitted' AND hr.moderation_state = 'pending_review')
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Report moderation queue, detail, and transaction-safe publication RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_moderation_reports(
  p_moderation_state text DEFAULT NULL,
  p_category_id uuid DEFAULT NULL,
  p_evidence_status text DEFAULT NULL,
  p_processing_status text DEFAULT NULL,
  p_privacy_status text DEFAULT NULL,
  p_has_duplicate_flag boolean DEFAULT NULL,
  p_priority text DEFAULT NULL,
  p_submitted_after timestamptz DEFAULT NULL,
  p_submitted_before timestamptz DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  report_id uuid,
  category_id uuid,
  category_code text,
  category_name_en text,
  category_name_te text,
  pilot_area_code text,
  reported_latitude double precision,
  reported_longitude double precision,
  location_source text,
  gps_accuracy_meters double precision,
  description_excerpt text,
  landmark_note text,
  moderation_state public.moderation_publication_status,
  evidence_processing_status public.evidence_processing_status,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  matching_status text,
  linked_hazard_id uuid,
  linked_hazard_moderation public.moderation_publication_status,
  linked_hazard_lifecycle public.hazard_lifecycle_status,
  image_id uuid,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  public_display_approved boolean,
  fingerprint_trust_state text,
  queue_priority text,
  needs_additional_info boolean,
  submitted_at timestamptz,
  updated_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    hr.id,
    hr.category_id,
    hc.code,
    hc.name_en,
    hc.name_te,
    pa.code,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.location_source,
    hr.gps_accuracy_meters,
    left(hr.description, 160),
    hr.landmark_note,
    hr.moderation_state,
    hr.evidence_processing_status,
    hr.evidence_assessment_status,
    hr.evidence_assessment_reasons,
    hr.matching_status,
    hr.hazard_id,
    h.moderation_status,
    h.lifecycle_status,
    ri.id,
    ri.privacy_status,
    ri.validation_status,
    coalesce(ri.public_display_approved, false),
    ri.fingerprint_trust_state,
    mrq.priority,
    hr.needs_additional_info,
    hr.submitted_at,
    hr.updated_at,
    COUNT(*) OVER () AS total_count
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
  LEFT JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
  LEFT JOIN app_internal.moderation_review_queue mrq
    ON mrq.report_id = hr.id AND mrq.review_state IN ('pending', 'in_review')
  WHERE hr.submission_state = 'submitted'
    AND (p_moderation_state IS NULL OR hr.moderation_state::text = p_moderation_state)
    AND (p_category_id IS NULL OR hr.category_id = p_category_id)
    AND (p_evidence_status IS NULL OR hr.evidence_assessment_status = p_evidence_status)
    AND (p_processing_status IS NULL OR hr.evidence_processing_status::text = p_processing_status)
    AND (p_privacy_status IS NULL OR ri.privacy_status::text = p_privacy_status)
    AND (
      p_has_duplicate_flag IS NULL
      OR (p_has_duplicate_flag AND hr.matching_status IN ('linked_existing', 'pending_matching_review', 'possible_recurrence'))
      OR (NOT p_has_duplicate_flag AND hr.matching_status NOT IN ('linked_existing', 'pending_matching_review', 'possible_recurrence'))
    )
    AND (p_priority IS NULL OR mrq.priority = p_priority)
    AND (p_submitted_after IS NULL OR hr.submitted_at >= p_submitted_after)
    AND (p_submitted_before IS NULL OR hr.submitted_at <= p_submitted_before)
  ORDER BY
    CASE mrq.priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 WHEN 'low' THEN 3 ELSE 4 END ASC,
    hr.submitted_at DESC NULLS LAST,
    hr.id ASC
  LIMIT v_lim OFFSET v_off;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_report_moderation_detail(p_report_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_rep record;
  v_img record;
  v_dups jsonb;
  v_derivs jsonb;
  v_actions jsonb;
  v_queue jsonb;
  v_reporter_rep record;
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  SELECT
    hr.*,
    hc.code AS category_code, hc.name_en AS category_name_en, hc.name_te AS category_name_te,
    pa.code AS pilot_area_code, pa.name_en AS pilot_area_name_en,
    h.moderation_status AS hazard_moderation_status,
    h.lifecycle_status AS hazard_lifecycle_status,
    h.canonical_hazard_id AS hazard_canonical_id,
    h.report_count AS hazard_report_count,
    h.independent_confirmation_count AS hazard_confirmations
  INTO v_rep
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.pilot_areas pa ON pa.id = hr.pilot_area_id
  LEFT JOIN public.hazards h ON h.id = hr.hazard_id
  WHERE hr.id = p_report_id AND hr.submission_state = 'submitted';

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT
    ri.id, ri.storage_bucket, ri.storage_object_path, ri.mime_type, ri.file_size_bytes,
    ri.width_px, ri.height_px, ri.server_decoded_width_px, ri.server_decoded_height_px,
    ri.sha256_checksum, ri.server_sha256_checksum,
    ri.perceptual_hash, ri.server_perceptual_hash, ri.perceptual_hash_algorithm,
    ri.fingerprint_trust_state, ri.fingerprint_verified_at,
    ri.privacy_status, ri.validation_status, ri.exif_stripped,
    ri.exif_metadata_detected, ri.exif_gps_detected, ri.exif_orientation,
    ri.capture_source, ri.active_redacted_derivative_id, ri.public_display_approved,
    ri.privacy_reviewed_at, ri.normalized_redaction_regions
  INTO v_img
  FROM public.report_images ri
  WHERE ri.report_id = v_rep.id AND ri.evidence_role = 'hazard_report'
  LIMIT 1;

  IF v_rep.reporter_id IS NOT NULL THEN
    SELECT urep.reputation_state, urep.reputation_score, urep.verified_reports_count, urep.verified_repairs_count
    INTO v_reporter_rep
    FROM public.user_reputation urep WHERE urep.user_id = v_rep.reporter_id;
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', ird.id,
    'derivative_version', ird.derivative_version,
    'storage_bucket', ird.storage_bucket,
    'storage_object_path', ird.storage_object_path,
    'mime_type', ird.mime_type,
    'file_size_bytes', ird.file_size_bytes,
    'width_px', ird.width_px,
    'height_px', ird.height_px,
    'derivative_sha256_checksum', ird.derivative_sha256_checksum,
    'source_sha256_checksum', ird.source_sha256_checksum,
    'redaction_regions', ird.redaction_regions,
    'region_count', ird.region_count,
    'exif_verified_stripped', ird.exif_verified_stripped,
    'approval_state', ird.approval_state,
    'review_reason', ird.review_reason,
    'reviewed_at', ird.reviewed_at,
    'withdrawn_at', ird.withdrawn_at,
    'created_at', ird.created_at
  ) ORDER BY ird.derivative_version DESC), '[]'::jsonb)
  INTO v_derivs
  FROM app_internal.image_redaction_derivatives ird
  WHERE ird.image_id = v_img.id;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', dme.id,
    'candidate_hazard_id', dme.candidate_hazard_id,
    'resolved_canonical_hazard_id', dme.resolved_canonical_hazard_id,
    'geographic_distance_meters', dme.geographic_distance_meters,
    'effective_uncertainty_meters', dme.effective_uncertainty_meters,
    'category_compatible', dme.category_compatible,
    'image_comparison_result', dme.image_comparison_result,
    'dhash_hamming_distance', dme.dhash_hamming_distance,
    'evidence_trust_state', dme.evidence_trust_state,
    'evidence_reuse_detected', dme.evidence_reuse_detected,
    'location_inconsistency_detected', dme.location_inconsistency_detected,
    'heuristic_score', dme.heuristic_score,
    'score_components', dme.score_components,
    'decision', dme.decision,
    'decision_reason', dme.decision_reason,
    'evaluated_at', dme.evaluated_at
  ) ORDER BY dme.heuristic_score DESC NULLS LAST, dme.evaluated_at DESC), '[]'::jsonb)
  INTO v_dups
  FROM app_internal.duplicate_match_evaluations dme
  WHERE dme.report_id = v_rep.id AND dme.is_active = true;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', mrq.id,
    'target_type', mrq.target_type,
    'review_state', mrq.review_state,
    'priority', mrq.priority,
    'reason_codes', mrq.reason_codes,
    'summary', mrq.summary,
    'occurrence_count', mrq.occurrence_count,
    'updated_at', mrq.updated_at
  ) ORDER BY mrq.updated_at DESC), '[]'::jsonb)
  INTO v_queue
  FROM app_internal.moderation_review_queue mrq
  WHERE mrq.report_id = v_rep.id OR (mrq.hazard_id IS NOT NULL AND mrq.hazard_id = v_rep.hazard_id);

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', ma.id,
    'actor_role', ma.actor_role,
    'target_type', ma.target_type,
    'action_type', ma.action_type,
    'reason', ma.reason,
    'previous_state', ma.previous_state,
    'resulting_state', ma.resulting_state,
    'created_at', ma.created_at
  ) ORDER BY ma.created_at DESC), '[]'::jsonb)
  INTO v_actions
  FROM public.moderation_actions ma
  WHERE (ma.target_type = 'hazard_report' AND ma.target_id = v_rep.id)
     OR (v_rep.hazard_id IS NOT NULL AND ma.target_type = 'hazard' AND ma.target_id = v_rep.hazard_id)
     OR (v_img.id IS NOT NULL AND ma.target_type = 'report_image' AND ma.target_id = v_img.id);

  RETURN jsonb_build_object(
    'report', jsonb_build_object(
      'report_id', v_rep.id,
      'reporter_id', v_rep.reporter_id,
      'reporter_reputation_state', coalesce(v_reporter_rep.reputation_state, 'neutral'),
      'reporter_reputation_score', coalesce(v_reporter_rep.reputation_score, 0.00),
      'category_id', v_rep.category_id,
      'category_code', v_rep.category_code,
      'category_name_en', v_rep.category_name_en,
      'category_name_te', v_rep.category_name_te,
      'pilot_area_id', v_rep.pilot_area_id,
      'pilot_area_code', v_rep.pilot_area_code,
      'reported_latitude', v_rep.reported_latitude,
      'reported_longitude', v_rep.reported_longitude,
      'location_source', v_rep.location_source,
      'gps_accuracy_meters', v_rep.gps_accuracy_meters,
      'description', v_rep.description,
      'landmark_note', v_rep.landmark_note,
      'moderation_state', v_rep.moderation_state,
      'citizen_moderation_note', v_rep.citizen_moderation_note,
      'needs_additional_info', v_rep.needs_additional_info,
      'evidence_processing_status', v_rep.evidence_processing_status,
      'evidence_assessment_status', v_rep.evidence_assessment_status,
      'evidence_assessment_reasons', v_rep.evidence_assessment_reasons,
      'matching_status', v_rep.matching_status,
      'hazard_id', v_rep.hazard_id,
      'hazard_moderation_status', v_rep.hazard_moderation_status,
      'hazard_lifecycle_status', v_rep.hazard_lifecycle_status,
      'hazard_canonical_id', v_rep.hazard_canonical_id,
      'hazard_report_count', v_rep.hazard_report_count,
      'hazard_confirmations', v_rep.hazard_confirmations,
      'submitted_at', v_rep.submitted_at,
      'updated_at', v_rep.updated_at
    ),
    'image', CASE WHEN v_img.id IS NULL THEN NULL ELSE to_jsonb(v_img) END,
    'derivatives', v_derivs,
    'duplicate_evaluations', v_dups,
    'queue_entries', v_queue,
    'moderation_history', v_actions
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_decide_report_moderation(
  p_report_id uuid,
  p_decision text,
  p_reason text,
  p_citizen_safe_note text DEFAULT NULL,
  p_expected_updated_at timestamptz DEFAULT NULL,
  p_target_canonical_hazard_id uuid DEFAULT NULL
)
RETURNS TABLE (
  report_id uuid,
  moderation_state public.moderation_publication_status,
  hazard_id uuid,
  hazard_moderation_status public.moderation_publication_status,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, extensions, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_safe_note text := nullif(btrim(coalesce(p_citizen_safe_note, '')), '');
  v_rep public.hazard_reports%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_target_hazard_id uuid;
  v_mod_action_id uuid;
  v_prev_state text;
  v_cat_active boolean := false;
  v_pilot_ok boolean := true;
  v_other_active_cnt integer := 0;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  IF p_report_id IS NULL THEN
    RAISE EXCEPTION 'Report identifier is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_decision NOT IN ('approve_and_publish', 'approve_hold', 'reject', 'request_info', 'defer', 'link_duplicate') THEN
    RAISE EXCEPTION 'Invalid moderation decision: %', p_decision USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_safe_note IS NOT NULL AND (char_length(v_safe_note) < 3 OR char_length(v_safe_note) > 500) THEN
    RAISE EXCEPTION 'Citizen-safe note must be between 3 and 500 characters when provided.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_mod_report:' || p_report_id::text));

  SELECT * INTO v_rep FROM public.hazard_reports hr WHERE hr.id = p_report_id FOR UPDATE;
  IF NOT FOUND OR v_rep.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted report % was not found.', p_report_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_expected_updated_at IS NOT NULL AND v_rep.updated_at <> p_expected_updated_at THEN
    RAISE EXCEPTION 'Stale report review state: report % was updated by another reviewer. Refresh and retry.', p_report_id
      USING ERRCODE = 'serialization_failure';
  END IF;

  IF v_rep.moderation_state IN ('published'::public.moderation_publication_status, 'rejected'::public.moderation_publication_status)
     AND p_decision IN ('approve_and_publish', 'reject')
     AND v_rep.moderation_decided_by IS DISTINCT FROM v_staff.actor_user_id THEN
    RAISE EXCEPTION 'Report % has already received a final decision (%). Cannot silently overwrite.', p_report_id, v_rep.moderation_state
      USING ERRCODE = 'serialization_failure';
  END IF;

  v_prev_state := v_rep.moderation_state::text;

  IF p_decision = 'approve_and_publish' THEN
    IF v_rep.evidence_processing_status <> 'processed'::public.evidence_processing_status THEN
      RAISE EXCEPTION 'Required server evidence processing must complete before hazard publication.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_rep.evidence_assessment_status = 'technically_invalid' THEN
      RAISE EXCEPTION 'Technically invalid evidence cannot be published to the public hazard map.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    SELECT hc.is_active INTO v_cat_active FROM public.hazard_categories hc WHERE hc.id = v_rep.category_id;
    IF NOT coalesce(v_cat_active, false) THEN
      RAISE EXCEPTION 'Report hazard category is inactive or ineligible for public publication.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    IF v_rep.pilot_area_id IS NOT NULL THEN
      SELECT EXISTS (SELECT 1 FROM public.pilot_areas pa WHERE pa.id = v_rep.pilot_area_id) INTO v_pilot_ok;
      IF NOT v_pilot_ok THEN
        RAISE EXCEPTION 'Report pilot area reference is invalid.' USING ERRCODE = 'invalid_parameter_value';
      END IF;
    END IF;

    v_target_hazard_id := coalesce(p_target_canonical_hazard_id, v_rep.hazard_id);
    IF v_target_hazard_id IS NOT NULL THEN
      v_target_hazard_id := app_internal.resolve_canonical_hazard_id(v_target_hazard_id);
      SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_target_hazard_id FOR UPDATE;
    END IF;

    IF v_hazard.id IS NULL THEN
      INSERT INTO public.hazards (
        category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
        lifecycle_status, moderation_status, severity_uncertainty, confidence_status,
        report_count, first_observed_at, last_observed_at
      )
      VALUES (
        v_rep.category_id, v_rep.pilot_area_id, v_rep.reported_latitude, v_rep.reported_longitude, v_rep.reported_location,
        v_rep.gps_accuracy_meters, 'reported'::public.hazard_lifecycle_status,
        'published'::public.moderation_publication_status, 'unassessed', 'preliminary',
        1, coalesce(v_rep.submitted_at, v_now), coalesce(v_rep.submitted_at, v_now)
      )
      RETURNING * INTO v_hazard;

      INSERT INTO app_internal.hazard_report_links (
        report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, actor_user_id
      )
      VALUES (v_rep.id, v_rep.hazard_id, v_hazard.id, 'manual_reassigned', 'Created canonical hazard during moderator publication.', v_staff.actor_role::text, v_staff.actor_user_id);
    ELSE
      IF v_hazard.lifecycle_status = 'rejected'::public.hazard_lifecycle_status THEN
        RAISE EXCEPTION 'Cannot publish a hazard already marked lifecycle_status = rejected.' USING ERRCODE = 'invalid_parameter_value';
      END IF;
      UPDATE public.hazards
      SET
        moderation_status = 'published'::public.moderation_publication_status,
        confidence_status = CASE WHEN confidence_status = 'unassessed' THEN 'preliminary' ELSE confidence_status END,
        updated_at = v_now
      WHERE id = v_hazard.id
      RETURNING * INTO v_hazard;
    END IF;

    UPDATE public.hazard_reports
    SET
      hazard_id = v_hazard.id,
      moderation_state = 'published'::public.moderation_publication_status,
      citizen_moderation_note = coalesce(v_safe_note, citizen_moderation_note),
      needs_additional_info = false,
      moderation_decided_by = v_staff.actor_user_id,
      moderation_decided_at = v_now,
      updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO public.hazard_events (
      hazard_id, event_type, previous_lifecycle_status, new_lifecycle_status,
      actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_hazard.id, 'moderation_decided'::public.hazard_event_type,
      v_hazard.lifecycle_status, v_hazard.lifecycle_status,
      v_staff.actor_role::text, v_staff.actor_user_id, v_rep.id, 'moderator_published_hazard', v_now
    );

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, v_rep.id,
      'publish', v_reason, v_prev_state, 'published'
    )
    RETURNING id INTO v_mod_action_id;

    IF v_rep.reporter_id IS NOT NULL THEN
      PERFORM app_internal.record_reputation_signal(
        v_rep.reporter_id, 'validated_report_evidence', 1.00,
        'Submitted road hazard report published after staff verification.',
        v_rep.id, v_hazard.id, v_mod_action_id, v_staff.actor_user_id
      );
    END IF;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_approved', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.review_state IN ('pending', 'in_review') AND (mrq.report_id = v_rep.id OR mrq.target_id = v_rep.id);

  ELSIF p_decision = 'link_duplicate' THEN
    IF p_target_canonical_hazard_id IS NULL THEN
      RAISE EXCEPTION 'Target canonical hazard ID is required to link a duplicate report.' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_target_hazard_id := app_internal.resolve_canonical_hazard_id(p_target_canonical_hazard_id);
    v_hazard.id := app_internal.reassign_report_hazard(v_rep.id, v_target_hazard_id, v_reason, v_staff.actor_user_id, v_staff.actor_role::text);
    SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_hazard.id;

    UPDATE public.hazard_reports
    SET
      moderation_state = CASE WHEN v_hazard.moderation_status = 'published'::public.moderation_publication_status THEN 'published'::public.moderation_publication_status ELSE 'held'::public.moderation_publication_status END,
      matching_status = 'linked_existing',
      citizen_moderation_note = coalesce(v_safe_note, citizen_moderation_note),
      needs_additional_info = false,
      moderation_decided_by = v_staff.actor_user_id,
      moderation_decided_at = v_now,
      updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, v_rep.id,
      'merge', v_reason, v_prev_state, 'linked_duplicate'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_approved', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.review_state IN ('pending', 'in_review') AND (mrq.report_id = v_rep.id OR mrq.target_id = v_rep.id);

  ELSIF p_decision = 'approve_hold' THEN
    UPDATE public.hazard_reports
    SET
      moderation_state = 'held'::public.moderation_publication_status,
      citizen_moderation_note = coalesce(v_safe_note, citizen_moderation_note),
      needs_additional_info = false,
      moderation_decided_by = v_staff.actor_user_id,
      moderation_decided_at = v_now,
      updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, v_rep.id,
      'hold', v_reason, v_prev_state, 'held'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_approved', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.review_state IN ('pending', 'in_review') AND (mrq.report_id = v_rep.id OR mrq.target_id = v_rep.id);

  ELSIF p_decision = 'reject' THEN
    UPDATE public.hazard_reports
    SET
      moderation_state = 'rejected'::public.moderation_publication_status,
      citizen_moderation_note = coalesce(v_safe_note, citizen_moderation_note),
      needs_additional_info = false,
      moderation_decided_by = v_staff.actor_user_id,
      moderation_decided_at = v_now,
      updated_at = v_now
    WHERE id = v_rep.id;

    IF v_rep.hazard_id IS NOT NULL THEN
      SELECT count(*)::integer INTO v_other_active_cnt
      FROM public.hazard_reports hr2
      WHERE hr2.hazard_id = v_rep.hazard_id AND hr2.id <> v_rep.id
        AND hr2.submission_state = 'submitted' AND hr2.moderation_state <> 'rejected'::public.moderation_publication_status;

      IF v_other_active_cnt = 0 THEN
        UPDATE public.hazards
        SET moderation_status = 'rejected'::public.moderation_publication_status, updated_at = v_now
        WHERE id = v_rep.hazard_id AND moderation_status <> 'published'::public.moderation_publication_status;
      END IF;
    END IF;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, v_rep.id,
      'reject', v_reason, v_prev_state, 'rejected'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_rejected', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.review_state IN ('pending', 'in_review') AND (mrq.report_id = v_rep.id OR mrq.target_id = v_rep.id);

  ELSE
    -- 'request_info' or 'defer'
    UPDATE public.hazard_reports
    SET
      moderation_state = 'held'::public.moderation_publication_status,
      citizen_moderation_note = coalesce(v_safe_note, citizen_moderation_note),
      needs_additional_info = (p_decision = 'request_info'),
      info_requested_at = CASE WHEN p_decision = 'request_info' THEN v_now ELSE info_requested_at END,
      updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, v_rep.id,
      CASE WHEN p_decision = 'request_info' THEN 'request_info' ELSE 'defer_review' END,
      v_reason, v_prev_state, CASE WHEN p_decision = 'request_info' THEN 'held_info_requested' ELSE 'held_deferred' END
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'in_review', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.review_state = 'pending' AND (mrq.report_id = v_rep.id OR mrq.target_id = v_rep.id);
  END IF;

  SELECT * INTO v_rep FROM public.hazard_reports hr WHERE hr.id = p_report_id;
  IF v_rep.hazard_id IS NOT NULL THEN
    SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_rep.hazard_id;
  END IF;

  RETURN QUERY SELECT v_rep.id, v_rep.moderation_state, v_rep.hazard_id, v_hazard.moderation_status, v_mod_action_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_hazard_publication(
  p_hazard_id uuid,
  p_action text,
  p_reason text
)
RETURNS TABLE (
  hazard_id uuid,
  moderation_status public.moderation_publication_status,
  lifecycle_status public.hazard_lifecycle_status,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_hazard public.hazards%ROWTYPE;
  v_prev text;
  v_next public.moderation_publication_status;
  v_mod_action_id uuid;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);
  IF p_action NOT IN ('publish', 'hold', 'archive', 'reject') THEN
    RAISE EXCEPTION 'Invalid hazard publication action: %', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = p_hazard_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard % not found.', p_hazard_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_prev := v_hazard.moderation_status::text;
  v_next := CASE p_action
    WHEN 'publish' THEN 'published'::public.moderation_publication_status
    WHEN 'hold' THEN 'held'::public.moderation_publication_status
    WHEN 'archive' THEN 'archived'::public.moderation_publication_status
    ELSE 'rejected'::public.moderation_publication_status
  END;

  IF p_action = 'publish' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.hazard_id = v_hazard.id
        AND hr.submission_state = 'submitted'
        AND hr.evidence_processing_status = 'processed'::public.evidence_processing_status
        AND hr.evidence_assessment_status <> 'technically_invalid'
    ) THEN
      RAISE EXCEPTION 'At least one technically processed, valid report is required before publishing hazard %.', v_hazard.id
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  UPDATE public.hazards SET moderation_status = v_next, updated_at = v_now WHERE id = v_hazard.id RETURNING * INTO v_hazard;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
  )
  VALUES (
    v_staff.actor_user_id, v_staff.actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
    p_action, v_reason, v_prev, v_next::text
  )
  RETURNING id INTO v_mod_action_id;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, previous_lifecycle_status, new_lifecycle_status,
    actor_role_snapshot, actor_user_id, summary_code, occurred_at
  )
  VALUES (
    v_hazard.id, 'moderation_decided'::public.hazard_event_type,
    v_hazard.lifecycle_status, v_hazard.lifecycle_status,
    v_staff.actor_role::text, v_staff.actor_user_id, 'hazard_publication_' || p_action, v_now
  );

  RETURN QUERY SELECT v_hazard.id, v_hazard.moderation_status, v_hazard.lifecycle_status, v_mod_action_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Redaction derivatives, approval/withdrawal, & public-photo safety RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.register_redaction_derivative(
  p_image_id uuid,
  p_actor_user_id uuid,
  p_actor_role public.app_role,
  p_storage_object_path text,
  p_mime_type text,
  p_file_size_bytes bigint,
  p_width_px integer,
  p_height_px integer,
  p_derivative_sha256 text,
  p_source_sha256 text,
  p_redaction_regions jsonb,
  p_exif_verified_stripped boolean
)
RETURNS TABLE (
  derivative_id uuid,
  image_id uuid,
  derivative_version integer,
  approval_state text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_img public.report_images%ROWTYPE;
  v_next_ver integer;
  v_deriv_id uuid;
  v_reg_count integer := coalesce(jsonb_array_length(coalesce(p_redaction_regions, '[]'::jsonb)), 0);
BEGIN
  IF p_image_id IS NULL OR p_actor_user_id IS NULL OR NOT p_exif_verified_stripped THEN
    RAISE EXCEPTION 'Verified EXIF stripping, image ID, and staff actor are required for redaction derivative registration.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_img FROM public.report_images ri WHERE ri.id = p_image_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Source image % not found.', p_image_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_img.validation_status <> 'validated'::public.image_validation_status THEN
    RAISE EXCEPTION 'Only validated evidence images can produce redaction derivatives.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF coalesce(v_img.server_sha256_checksum, v_img.sha256_checksum) <> lower(btrim(p_source_sha256)) THEN
    RAISE EXCEPTION 'Source evidence checksum changed during redaction generation.' USING ERRCODE = 'serialization_failure';
  END IF;

  UPDATE app_internal.image_redaction_derivatives ird
  SET approval_state = 'superseded', updated_at = v_now
  WHERE ird.image_id = v_img.id
    AND ird.approval_state IN ('pending_approval', 'approved');

  SELECT coalesce(max(ird.derivative_version), 0) + 1 INTO v_next_ver
  FROM app_internal.image_redaction_derivatives ird
  WHERE ird.image_id = v_img.id;

  INSERT INTO app_internal.image_redaction_derivatives (
    image_id, source_sha256_checksum, derivative_version, storage_bucket, storage_object_path,
    mime_type, file_size_bytes, width_px, height_px, derivative_sha256_checksum,
    redaction_regions, region_count, exif_verified_stripped, approval_state, created_by
  )
  VALUES (
    v_img.id, lower(btrim(p_source_sha256)), v_next_ver, 'private-evidence-redacted', p_storage_object_path,
    p_mime_type, p_file_size_bytes, p_width_px, p_height_px, lower(btrim(p_derivative_sha256)),
    coalesce(p_redaction_regions, '[]'::jsonb), v_reg_count, true, 'pending_approval', p_actor_user_id
  )
  RETURNING id INTO v_deriv_id;

  UPDATE public.report_images
  SET
    privacy_status = 'redaction_pending'::public.image_privacy_status,
    active_redacted_derivative_id = NULL,
    public_display_approved = false,
    normalized_redaction_regions = coalesce(p_redaction_regions, '[]'::jsonb),
    updated_at = v_now
  WHERE id = v_img.id;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
  )
  VALUES (
    p_actor_user_id, p_actor_role, 'report_image'::public.moderation_target_type, v_img.id,
    'redact_generate',
    'Generated stripped derivative v' || v_next_ver || ' (' || v_reg_count || ' manual region(s)).',
    v_img.privacy_status::text, 'pending_approval'
  );

  RETURN QUERY SELECT v_deriv_id, v_img.id, v_next_ver, 'pending_approval'::text;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.register_redaction_derivative(uuid, uuid, public.app_role, text, text, bigint, integer, integer, text, text, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.register_redaction_derivative(uuid, uuid, public.app_role, text, text, bigint, integer, integer, text, text, jsonb, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_review_redaction_derivative(
  p_derivative_id uuid,
  p_decision text,
  p_expected_checksum text,
  p_reason text
)
RETURNS TABLE (
  derivative_id uuid,
  image_id uuid,
  approval_state text,
  privacy_status public.image_privacy_status,
  public_display_approved boolean,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_expected_sha text := lower(btrim(coalesce(p_expected_checksum, '')));
  v_deriv app_internal.image_redaction_derivatives%ROWTYPE;
  v_img public.report_images%ROWTYPE;
  v_next_privacy public.image_privacy_status;
  v_mod_action_id uuid;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Decision must be approve or reject.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_deriv FROM app_internal.image_redaction_derivatives ird WHERE ird.id = p_derivative_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Redacted derivative % not found.', p_derivative_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_deriv.approval_state <> 'pending_approval' THEN
    RAISE EXCEPTION 'Derivative v% is already in state % and cannot be re-decided.', v_deriv.derivative_version, v_deriv.approval_state
      USING ERRCODE = 'serialization_failure';
  END IF;

  IF v_expected_sha <> '' AND v_deriv.derivative_sha256_checksum <> v_expected_sha THEN
    RAISE EXCEPTION 'Derivative checksum mismatch; refresh before approving.' USING ERRCODE = 'serialization_failure';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_redact_img:' || v_deriv.image_id::text));
  SELECT * INTO v_img FROM public.report_images ri WHERE ri.id = v_deriv.image_id FOR UPDATE;

  IF coalesce(v_img.server_sha256_checksum, v_img.sha256_checksum) <> v_deriv.source_sha256_checksum THEN
    UPDATE app_internal.image_redaction_derivatives SET approval_state = 'superseded', updated_at = v_now WHERE id = v_deriv.id;
    RAISE EXCEPTION 'Source evidence changed after derivative generation. Regenerate redaction.' USING ERRCODE = 'serialization_failure';
  END IF;

  IF p_decision = 'approve' THEN
    v_next_privacy := CASE WHEN v_deriv.region_count > 0 THEN 'redacted'::public.image_privacy_status ELSE 'clean_verified'::public.image_privacy_status END;

    UPDATE app_internal.image_redaction_derivatives
    SET approval_state = 'approved', reviewed_by = v_staff.actor_user_id, reviewed_at = v_now, review_reason = v_reason, updated_at = v_now
    WHERE id = v_deriv.id
    RETURNING * INTO v_deriv;

    UPDATE public.report_images
    SET
      privacy_status = v_next_privacy,
      exif_stripped = true,
      active_redacted_derivative_id = v_deriv.id,
      public_display_approved = true,
      privacy_reviewed_at = v_now,
      privacy_reviewed_by = v_staff.actor_user_id,
      updated_at = v_now
    WHERE id = v_img.id
    RETURNING * INTO v_img;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'report_image'::public.moderation_target_type, v_img.id,
      'redact_approve', v_reason, 'pending_approval', v_next_privacy::text
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_approved', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.target_type = 'report_image'::public.moderation_target_type AND mrq.target_id = v_img.id AND mrq.review_state IN ('pending', 'in_review');
  ELSE
    UPDATE app_internal.image_redaction_derivatives
    SET approval_state = 'rejected', reviewed_by = v_staff.actor_user_id, reviewed_at = v_now, review_reason = v_reason, updated_at = v_now
    WHERE id = v_deriv.id
    RETURNING * INTO v_deriv;

    UPDATE public.report_images
    SET
      privacy_status = 'redaction_pending'::public.image_privacy_status,
      active_redacted_derivative_id = NULL,
      public_display_approved = false,
      updated_at = v_now
    WHERE id = v_img.id
    RETURNING * INTO v_img;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'report_image'::public.moderation_target_type, v_img.id,
      'redact_reject', v_reason, 'pending_approval', 'redaction_pending'
    )
    RETURNING id INTO v_mod_action_id;
  END IF;

  RETURN QUERY SELECT v_deriv.id, v_img.id, v_deriv.approval_state, v_img.privacy_status, v_img.public_display_approved, v_mod_action_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_withdraw_public_photo(
  p_image_id uuid,
  p_reason text
)
RETURNS TABLE (
  image_id uuid,
  privacy_status public.image_privacy_status,
  public_display_approved boolean,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_img public.report_images%ROWTYPE;
  v_mod_action_id uuid;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Withdrawal reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_img FROM public.report_images ri WHERE ri.id = p_image_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Image % not found.', p_image_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE app_internal.image_redaction_derivatives
  SET
    approval_state = 'withdrawn',
    withdrawn_by = v_staff.actor_user_id,
    withdrawn_at = v_now,
    withdrawal_reason = v_reason,
    updated_at = v_now
  WHERE image_id = v_img.id AND approval_state IN ('approved', 'pending_approval');

  UPDATE public.report_images
  SET
    public_display_approved = false,
    active_redacted_derivative_id = NULL,
    privacy_status = 'redaction_pending'::public.image_privacy_status,
    updated_at = v_now
  WHERE id = v_img.id
  RETURNING * INTO v_img;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
  )
  VALUES (
    v_staff.actor_user_id, v_staff.actor_role, 'report_image'::public.moderation_target_type, v_img.id,
    'withdraw_photo', v_reason, 'public_display_approved', 'withdrawn'
  )
  RETURNING id INTO v_mod_action_id;

  RETURN QUERY SELECT v_img.id, v_img.privacy_status, v_img.public_display_approved, v_mod_action_id;
END;
$$;

-- Safe public read projection returning zero Storage paths/buckets
CREATE OR REPLACE FUNCTION public.get_published_hazard_public_photos(p_hazard_id uuid)
RETURNS TABLE (
  image_id uuid,
  evidence_role text,
  privacy_status public.image_privacy_status,
  width_px integer,
  height_px integer,
  region_count integer,
  privacy_reviewed_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT
    ri.id AS image_id,
    ri.evidence_role,
    ri.privacy_status,
    ird.width_px,
    ird.height_px,
    ird.region_count,
    ri.privacy_reviewed_at
  FROM public.report_images ri
  JOIN app_internal.image_redaction_derivatives ird
    ON ird.id = ri.active_redacted_derivative_id
  LEFT JOIN public.hazard_reports hr ON hr.id = ri.report_id
  LEFT JOIN public.repair_claims rc ON rc.id = ri.repair_claim_id
  JOIN public.hazards h ON h.id = coalesce(hr.hazard_id, rc.hazard_id)
  WHERE h.id = p_hazard_id
    AND h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND coalesce(hr.moderation_state, 'published'::public.moderation_publication_status) = 'published'::public.moderation_publication_status
    AND ri.validation_status = 'validated'::public.image_validation_status
    AND ri.exif_stripped = true
    AND ri.public_display_approved = true
    AND ri.privacy_status IN ('redacted'::public.image_privacy_status, 'clean_verified'::public.image_privacy_status)
    AND ird.approval_state = 'approved'
    AND ird.storage_bucket = 'private-evidence-redacted'
    AND ird.exif_verified_stripped = true
    AND ird.source_sha256_checksum = coalesce(ri.server_sha256_checksum, ri.sha256_checksum)
  ORDER BY (ri.evidence_role = 'repair_after') DESC, ri.privacy_reviewed_at DESC NULLS LAST
  LIMIT 6;
$$;

-- Service-role only resolution helper for public-hazard-photo Edge Function
CREATE OR REPLACE FUNCTION app_internal.resolve_approved_public_derivative(
  p_hazard_id uuid,
  p_image_id uuid
)
RETURNS TABLE (
  image_id uuid,
  derivative_id uuid,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  derivative_sha256_checksum text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT
    ri.id,
    ird.id,
    ird.storage_bucket,
    ird.storage_object_path,
    ird.mime_type,
    ird.derivative_sha256_checksum
  FROM public.report_images ri
  JOIN app_internal.image_redaction_derivatives ird ON ird.id = ri.active_redacted_derivative_id
  LEFT JOIN public.hazard_reports hr ON hr.id = ri.report_id
  LEFT JOIN public.repair_claims rc ON rc.id = ri.repair_claim_id
  JOIN public.hazards h ON h.id = coalesce(hr.hazard_id, rc.hazard_id)
  WHERE h.id = p_hazard_id
    AND ri.id = p_image_id
    AND h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    AND coalesce(hr.moderation_state, 'published'::public.moderation_publication_status) = 'published'::public.moderation_publication_status
    AND ri.validation_status = 'validated'::public.image_validation_status
    AND ri.exif_stripped = true
    AND ri.public_display_approved = true
    AND ri.privacy_status IN ('redacted'::public.image_privacy_status, 'clean_verified'::public.image_privacy_status)
    AND ird.approval_state = 'approved'
    AND ird.storage_bucket = 'private-evidence-redacted'
    AND ird.exif_verified_stripped = true
    AND ird.source_sha256_checksum = coalesce(ri.server_sha256_checksum, ri.sha256_checksum)
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION app_internal.resolve_approved_public_derivative(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.resolve_approved_public_derivative(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_list_privacy_evidence_queue(
  p_privacy_filter text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  image_id uuid,
  report_id uuid,
  repair_claim_id uuid,
  hazard_id uuid,
  evidence_role text,
  storage_bucket text,
  storage_object_path text,
  mime_type text,
  width_px integer,
  height_px integer,
  privacy_status public.image_privacy_status,
  validation_status public.image_validation_status,
  exif_metadata_detected boolean,
  exif_gps_detected boolean,
  public_display_approved boolean,
  latest_derivative_id uuid,
  latest_derivative_state text,
  latest_derivative_path text,
  latest_derivative_checksum text,
  latest_derivative_regions jsonb,
  created_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    ri.id,
    ri.report_id,
    ri.repair_claim_id,
    coalesce(hr.hazard_id, rc.hazard_id) AS hazard_id,
    ri.evidence_role,
    ri.storage_bucket,
    ri.storage_object_path,
    ri.mime_type,
    coalesce(ri.server_decoded_width_px, ri.width_px),
    coalesce(ri.server_decoded_height_px, ri.height_px),
    ri.privacy_status,
    ri.validation_status,
    coalesce(ri.exif_metadata_detected, false),
    coalesce(ri.exif_gps_detected, false),
    ri.public_display_approved,
    d.id,
    d.approval_state,
    d.storage_object_path,
    d.derivative_sha256_checksum,
    d.redaction_regions,
    ri.created_at,
    COUNT(*) OVER () AS total_count
  FROM public.report_images ri
  LEFT JOIN public.hazard_reports hr ON hr.id = ri.report_id
  LEFT JOIN public.repair_claims rc ON rc.id = ri.repair_claim_id
  LEFT JOIN LATERAL (
    SELECT ird.*
    FROM app_internal.image_redaction_derivatives ird
    WHERE ird.image_id = ri.id
    ORDER BY ird.derivative_version DESC
    LIMIT 1
  ) d ON true
  WHERE coalesce(hr.submission_state, rc.submission_state) = 'submitted'
    AND (p_privacy_filter IS NULL OR ri.privacy_status::text = p_privacy_filter)
  ORDER BY
    (d.approval_state = 'pending_approval') DESC,
    (ri.privacy_status IN ('unprocessed', 'redaction_pending')) DESC,
    ri.created_at DESC
  LIMIT v_lim OFFSET v_off;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Duplicate moderation, repair & reopening queues, abuse, users, roles, audit
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.admin_list_duplicate_candidates(
  p_status_filter text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  report_id uuid,
  hazard_id uuid,
  matching_status text,
  category_code text,
  category_name_en text,
  reported_latitude double precision,
  reported_longitude double precision,
  gps_accuracy_meters double precision,
  perceptual_hash_algorithm text,
  fingerprint_trust_state text,
  evaluations jsonb,
  submitted_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    hr.id,
    hr.hazard_id,
    hr.matching_status,
    hc.code,
    hc.name_en,
    hr.reported_latitude,
    hr.reported_longitude,
    hr.gps_accuracy_meters,
    ri.perceptual_hash_algorithm,
    ri.fingerprint_trust_state,
    coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'candidate_hazard_id', dme.candidate_hazard_id,
        'resolved_canonical_hazard_id', dme.resolved_canonical_hazard_id,
        'distance_meters', dme.geographic_distance_meters,
        'uncertainty_meters', dme.effective_uncertainty_meters,
        'image_comparison_result', dme.image_comparison_result,
        'dhash_hamming_distance', dme.dhash_hamming_distance,
        'heuristic_score', dme.heuristic_score,
        'decision', dme.decision,
        'decision_reason', dme.decision_reason,
        'evidence_reuse_detected', dme.evidence_reuse_detected
      ) ORDER BY dme.heuristic_score DESC NULLS LAST)
      FROM app_internal.duplicate_match_evaluations dme
      WHERE dme.report_id = hr.id AND dme.is_active = true
    ), '[]'::jsonb),
    hr.submitted_at,
    COUNT(*) OVER () AS total_count
  FROM public.hazard_reports hr
  JOIN public.hazard_categories hc ON hc.id = hr.category_id
  LEFT JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
  WHERE hr.submission_state = 'submitted'
    AND (
      (p_status_filter IS NULL AND hr.matching_status IN ('pending_matching_review', 'possible_recurrence', 'linked_existing'))
      OR hr.matching_status = p_status_filter
    )
  ORDER BY hr.submitted_at DESC NULLS LAST
  LIMIT v_lim OFFSET v_off;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_execute_duplicate_action(
  p_action text,
  p_reason text,
  p_report_id uuid DEFAULT NULL,
  p_source_hazard_id uuid DEFAULT NULL,
  p_target_hazard_id uuid DEFAULT NULL,
  p_confirm_repair_impact boolean DEFAULT false
)
RETURNS TABLE (
  action_executed text,
  affected_hazard_id uuid,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_result_hazard uuid;
  v_mod_action_id uuid;
  v_has_repair_conflict boolean := false;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);
  IF p_action NOT IN ('confirm_merge', 'split_report', 'link_report', 'reject_duplicate_suggestion') THEN
    RAISE EXCEPTION 'Invalid duplicate action: %', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Duplicate moderation reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_action = 'confirm_merge' THEN
    IF NOT p_confirm_repair_impact THEN
      SELECT EXISTS (
        SELECT 1 FROM public.repair_claims rc
        WHERE rc.hazard_id IN (p_source_hazard_id, p_target_hazard_id)
          AND rc.submission_state = 'submitted'
          AND rc.review_state IN ('verified'::public.repair_claim_review_state, 'pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state)
      ) OR EXISTS (
        SELECT 1 FROM public.hazard_reopening_requests rr
        WHERE rr.hazard_id IN (p_source_hazard_id, p_target_hazard_id) AND rr.review_state = 'pending_review'
      ) INTO v_has_repair_conflict;
      IF v_has_repair_conflict THEN
        RAISE EXCEPTION 'Source or target hazard carries repair claims or reopening requests. Confirm explicit repair impact review to merge.'
          USING ERRCODE = 'invalid_parameter_value';
      END IF;
    END IF;

    v_result_hazard := app_internal.merge_canonical_hazards(p_source_hazard_id, p_target_hazard_id, v_reason, v_staff.actor_user_id, v_staff.actor_role::text);
    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard'::public.moderation_target_type, p_source_hazard_id,
      'merge', v_reason, p_source_hazard_id::text, v_result_hazard::text
    )
    RETURNING id INTO v_mod_action_id;

  ELSIF p_action = 'split_report' THEN
    v_result_hazard := app_internal.split_report_from_canonical_hazard(p_report_id, v_reason, v_staff.actor_user_id, v_staff.actor_role::text);
    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, p_report_id,
      'split', v_reason, 'linked', v_result_hazard::text
    )
    RETURNING id INTO v_mod_action_id;

  ELSIF p_action = 'link_report' THEN
    v_result_hazard := app_internal.reassign_report_hazard(p_report_id, p_target_hazard_id, v_reason, v_staff.actor_user_id, v_staff.actor_role::text);
    UPDATE public.hazard_reports SET matching_status = 'linked_existing', updated_at = v_now WHERE id = p_report_id;
    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, p_report_id,
      'merge', v_reason, 'pending_matching_review', v_result_hazard::text
    )
    RETURNING id INTO v_mod_action_id;

  ELSE
    -- reject_duplicate_suggestion: assign independent private canonical candidate if missing, or preserve current separate state
    v_result_hazard := app_internal.split_report_from_canonical_hazard(p_report_id, v_reason, v_staff.actor_user_id, v_staff.actor_role::text);
    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard_report'::public.moderation_target_type, p_report_id,
      'split', v_reason, 'duplicate_suggestion', v_result_hazard::text
    )
    RETURNING id INTO v_mod_action_id;
  END IF;

  IF p_report_id IS NOT NULL THEN
    UPDATE app_internal.moderation_review_queue mrq
    SET review_state = 'resolved_approved', assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
    WHERE mrq.report_id = p_report_id AND mrq.review_state IN ('pending', 'in_review');
  END IF;

  RETURN QUERY SELECT p_action, v_result_hazard, v_mod_action_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_repair_claims(
  p_review_state text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  repair_claim_id uuid,
  hazard_id uuid,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  hazard_moderation_status public.moderation_publication_status,
  category_name_en text,
  claimant_id uuid,
  claimant_is_original_reporter boolean,
  review_state public.repair_claim_review_state,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  before_after_comparison jsonb,
  before_image_id uuid,
  after_image_id uuid,
  claim_notes text,
  confirmed_repaired_count integer,
  incomplete_repair_count integer,
  still_damaged_count integer,
  inconclusive_count integer,
  submitted_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    rc.id,
    rc.hazard_id,
    h.lifecycle_status,
    h.moderation_status,
    hc.name_en,
    rc.claimant_id,
    EXISTS (
      SELECT 1 FROM public.hazard_reports hr0
      WHERE hr0.hazard_id = rc.hazard_id AND hr0.reporter_id = rc.claimant_id AND hr0.submission_state = 'submitted'
    ),
    rc.review_state,
    rc.evidence_assessment_status,
    rc.evidence_assessment_reasons,
    rc.before_after_comparison,
    rc.before_image_id,
    rc.after_image_id,
    rc.claim_notes,
    (SELECT count(*)::integer FROM public.repair_verifications rv WHERE rv.repair_claim_id = rc.id AND rv.verification_outcome = 'confirmed_repaired'),
    (SELECT count(*)::integer FROM public.repair_verifications rv WHERE rv.repair_claim_id = rc.id AND rv.verification_outcome = 'incomplete_repair'),
    (SELECT count(*)::integer FROM public.repair_verifications rv WHERE rv.repair_claim_id = rc.id AND rv.verification_outcome = 'still_damaged'),
    (SELECT count(*)::integer FROM public.repair_verifications rv WHERE rv.repair_claim_id = rc.id AND rv.verification_outcome = 'inconclusive'),
    rc.submitted_at,
    COUNT(*) OVER () AS total_count
  FROM public.repair_claims rc
  JOIN public.hazards h ON h.id = rc.hazard_id
  JOIN public.hazard_categories hc ON hc.id = h.category_id
  WHERE rc.submission_state = 'submitted'
    AND (p_review_state IS NULL OR rc.review_state::text = p_review_state)
  ORDER BY
    (rc.review_state IN ('disputed', 'under_review', 'pending_verification')) DESC,
    rc.submitted_at DESC NULLS LAST
  LIMIT v_lim OFFSET v_off;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_reopening_requests(
  p_review_state text DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  request_id uuid,
  hazard_id uuid,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  category_name_en text,
  current_lifecycle_episode integer,
  reopen_count integer,
  resolved_at timestamptz,
  requester_id uuid,
  reason_code text,
  request_notes text,
  evidence_report_id uuid,
  review_state text,
  decision_reason text,
  created_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    rr.id,
    rr.hazard_id,
    h.lifecycle_status,
    hc.name_en,
    h.current_lifecycle_episode,
    h.reopen_count,
    h.resolved_at,
    rr.requester_id,
    rr.reason_code,
    rr.request_notes,
    rr.evidence_report_id,
    rr.review_state,
    rr.decision_reason,
    rr.created_at,
    COUNT(*) OVER () AS total_count
  FROM public.hazard_reopening_requests rr
  JOIN public.hazards h ON h.id = rr.hazard_id
  JOIN public.hazard_categories hc ON hc.id = h.category_id
  WHERE (p_review_state IS NULL OR rr.review_state = p_review_state)
  ORDER BY (rr.review_state = 'pending_review') DESC, rr.created_at DESC
  LIMIT v_lim OFFSET v_off;
END;
$$;

-- Tighten review_repair_claim_decision & review_hazard_reopening_decision to use assert_staff_authorized
CREATE OR REPLACE FUNCTION public.review_repair_claim_decision(
  p_repair_claim_id uuid,
  p_decision text,
  p_reason text
)
RETURNS TABLE(repair_claim_id uuid, review_state public.repair_claim_review_state, hazard_id uuid, hazard_lifecycle_status public.hazard_lifecycle_status, moderation_action_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_restore public.hazard_lifecycle_status;
  v_mod_action_id uuid;
  v_verifier_row record;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  IF p_decision NOT IN ('approve_repair', 'reject_claim', 'mark_under_review') THEN
    RAISE EXCEPTION 'Decision must be approve_repair, reject_claim, or mark_under_review.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation decision reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_mod_claim:' || p_repair_claim_id::text));

  SELECT * INTO v_claim FROM public.repair_claims rc WHERE rc.id = p_repair_claim_id FOR UPDATE;
  IF NOT FOUND OR v_claim.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted repair claim % not found.', p_repair_claim_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.claimant_id = v_staff.actor_user_id AND p_decision = 'approve_repair' THEN
    RAISE EXCEPTION 'Moderators cannot approve their own repair claim.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_claim.review_state IN ('verified'::public.repair_claim_review_state, 'rejected'::public.repair_claim_review_state) THEN
    RAISE EXCEPTION 'Repair claim has already reached a final moderation decision (%).', v_claim.review_state
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Linked hazard record not found.' USING ERRCODE = 'invalid_parameter_value'; END IF;
  IF v_hazard.canonical_hazard_id IS NOT NULL AND p_decision = 'approve_repair' THEN
    RAISE EXCEPTION 'Target hazard was merged into canonical hazard %. Inspect canonical hazard before resolving.', v_hazard.canonical_hazard_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_decision = 'approve_repair' THEN
    IF v_claim.evidence_assessment_status = 'technically_invalid' THEN
      RAISE EXCEPTION 'Cannot approve repair claim whose evidence binary failed server validation.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    UPDATE public.repair_claims AS rc
    SET review_state = 'verified'::public.repair_claim_review_state,
        decided_by = v_staff.actor_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rc.id = v_claim.id RETURNING * INTO v_claim;

    v_hazard := app_internal.transition_hazard_lifecycle(
      v_hazard.id, 'repair_verified'::public.hazard_lifecycle_status, 'repair_verified'::public.hazard_event_type,
      v_staff.actor_role::text, v_staff.actor_user_id, NULL, v_claim.id, 'repair_verified_by_moderation'
    );

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
      'verify', v_reason, 'pending_or_under_review', 'verified'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_staff.actor_user_id, updated_at = v_now
    WHERE mrq.target_type = 'repair_claim'::public.moderation_target_type AND mrq.target_id = v_claim.id AND mrq.review_state IN ('pending', 'in_review');

    IF v_claim.claimant_id IS NOT NULL THEN
      PERFORM app_internal.record_reputation_signal(
        v_claim.claimant_id, 'verified_repair_claim', 1.50,
        'Submitted repair claim verified after independent review and moderation.',
        NULL, v_hazard.id, v_mod_action_id, v_staff.actor_user_id
      );
    END IF;

    FOR v_verifier_row IN
      SELECT DISTINCT rv.verifier_id FROM public.repair_verifications rv
      WHERE rv.repair_claim_id = v_claim.id AND rv.verification_outcome = 'confirmed_repaired' AND rv.verifier_id IS NOT NULL
    LOOP
      PERFORM app_internal.record_reputation_signal(
        v_verifier_row.verifier_id, 'useful_repair_verification', 0.50,
        'Independent repair confirmation aligned with final verified repair decision.',
        NULL, v_hazard.id, v_mod_action_id, v_staff.actor_user_id
      );
    END LOOP;

  ELSIF p_decision = 'reject_claim' THEN
    UPDATE public.repair_claims AS rc
    SET review_state = 'rejected'::public.repair_claim_review_state,
        decided_by = v_staff.actor_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rc.id = v_claim.id RETURNING * INTO v_claim;

    IF v_hazard.lifecycle_status IN ('repair_reported'::public.hazard_lifecycle_status, 'awaiting_verification'::public.hazard_lifecycle_status) THEN
      v_restore := coalesce(v_claim.pre_claim_hazard_lifecycle_status, 'reported'::public.hazard_lifecycle_status);
      IF v_restore NOT IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status) THEN
        v_restore := 'reported'::public.hazard_lifecycle_status;
      END IF;
      v_hazard := app_internal.transition_hazard_lifecycle(
        v_hazard.id, v_restore, 'moderation_decided'::public.hazard_event_type,
        v_staff.actor_role::text, v_staff.actor_user_id, NULL, v_claim.id, 'repair_claim_rejected_by_moderation'
      );
    END IF;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
      'reject', v_reason, 'pending_or_under_review', 'rejected'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_staff.actor_user_id, updated_at = v_now
    WHERE mrq.target_type = 'repair_claim'::public.moderation_target_type AND mrq.target_id = v_claim.id AND mrq.review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.repair_claims AS rc SET review_state = 'under_review'::public.repair_claim_review_state, updated_at = v_now
    WHERE rc.id = v_claim.id RETURNING * INTO v_claim;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
      'hold', v_reason, 'pending_verification', 'under_review'
    )
    RETURNING id INTO v_mod_action_id;
  END IF;

  RETURN QUERY SELECT v_claim.id, v_claim.review_state, v_hazard.id, v_hazard.lifecycle_status, v_mod_action_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_hazard_reopening_decision(
  p_request_id uuid,
  p_decision text,
  p_reason text
)
RETURNS TABLE(request_id uuid, review_state text, hazard_id uuid, hazard_lifecycle_status public.hazard_lifecycle_status, current_lifecycle_episode integer, moderation_action_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_req public.hazard_reopening_requests%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_mod_action_id uuid;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);
  IF p_decision NOT IN ('approve_reopen', 'reject_reopen') THEN
    RAISE EXCEPTION 'Decision must be approve_reopen or reject_reopen.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_req FROM public.hazard_reopening_requests rr WHERE rr.id = p_request_id FOR UPDATE;
  IF NOT FOUND OR v_req.review_state <> 'pending_review' THEN
    RAISE EXCEPTION 'Pending reopening request % not found.', p_request_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_req.hazard_id FOR UPDATE;

  IF p_decision = 'approve_reopen' THEN
    IF v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
      RAISE EXCEPTION 'Only repair_verified hazards can be reopened from a reopening request.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_hazard := app_internal.transition_hazard_lifecycle(
      v_hazard.id, 'reopened'::public.hazard_lifecycle_status,
      CASE WHEN v_req.reason_code = 'recurring_damage' THEN 'recurring_damage'::public.hazard_event_type ELSE 'hazard_reopened'::public.hazard_event_type END,
      v_staff.actor_role::text, v_staff.actor_user_id, v_req.evidence_report_id, NULL, 'hazard_reopened_' || v_req.reason_code
    );

    UPDATE public.hazard_reopening_requests AS rr
    SET review_state = 'approved', decided_by = v_staff.actor_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rr.id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reopen', v_reason, 'repair_verified', 'reopened'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_staff.actor_user_id, updated_at = v_now
    WHERE mrq.target_type = 'hazard'::public.moderation_target_type AND mrq.target_id = v_hazard.id AND mrq.review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.hazard_reopening_requests AS rr
    SET review_state = 'rejected', decided_by = v_staff.actor_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rr.id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reject', v_reason, 'reopening_pending_review', v_hazard.lifecycle_status::text
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_staff.actor_user_id, updated_at = v_now
    WHERE mrq.target_type = 'hazard'::public.moderation_target_type AND mrq.target_id = v_hazard.id AND mrq.review_state IN ('pending', 'in_review');
  END IF;

  RETURN QUERY SELECT v_req.id, CASE WHEN p_decision = 'approve_reopen' THEN 'approved' ELSE 'rejected' END::text,
    v_hazard.id, v_hazard.lifecycle_status, v_hazard.current_lifecycle_episode, v_mod_action_id;
END;
$$;

-- Abuse flags, user management, roles, & audit history RPCs
CREATE OR REPLACE FUNCTION public.admin_list_moderation_review_queue(
  p_target_type text DEFAULT NULL,
  p_review_state text DEFAULT NULL,
  p_priority text DEFAULT NULL,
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
  updated_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    mrq.id, mrq.target_type, mrq.target_id, mrq.report_id, mrq.hazard_id,
    mrq.review_state, mrq.priority, mrq.reason_codes, mrq.summary,
    mrq.processing_status_snapshot, mrq.occurrence_count, mrq.created_at, mrq.updated_at,
    COUNT(*) OVER () AS total_count
  FROM app_internal.moderation_review_queue mrq
  WHERE (p_target_type IS NULL OR mrq.target_type::text = p_target_type)
    AND (
      (p_review_state IS NULL AND mrq.review_state IN ('pending', 'in_review'))
      OR mrq.review_state = p_review_state
    )
    AND (p_priority IS NULL OR mrq.priority = p_priority)
  ORDER BY
    CASE mrq.priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END ASC,
    mrq.updated_at DESC
  LIMIT v_lim OFFSET v_off;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_resolve_abuse_flag(
  p_queue_id uuid,
  p_decision text,
  p_reason text
)
RETURNS TABLE (
  queue_id uuid,
  review_state text,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_mrq app_internal.moderation_review_queue%ROWTYPE;
  v_next_state text;
  v_action_type text;
  v_mod_action_id uuid;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);
  IF p_decision NOT IN ('dismiss_flag', 'confirm_abuse', 'escalate_review') THEN
    RAISE EXCEPTION 'Decision must be dismiss_flag, confirm_abuse, or escalate_review.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_mrq FROM app_internal.moderation_review_queue mrq WHERE mrq.id = p_queue_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Moderation review entry % not found.', p_queue_id USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_mrq.review_state NOT IN ('pending', 'in_review') THEN
    RAISE EXCEPTION 'Queue entry % already resolved (%).', p_queue_id, v_mrq.review_state USING ERRCODE = 'serialization_failure';
  END IF;

  v_next_state := CASE p_decision
    WHEN 'dismiss_flag' THEN 'dismissed'
    WHEN 'confirm_abuse' THEN 'resolved_rejected'
    ELSE 'in_review'
  END;
  v_action_type := CASE p_decision
    WHEN 'dismiss_flag' THEN 'dismiss_flag'
    WHEN 'confirm_abuse' THEN 'confirm_abuse'
    ELSE 'defer_review'
  END;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
  )
  VALUES (
    v_staff.actor_user_id, v_staff.actor_role, v_mrq.target_type, v_mrq.target_id,
    v_action_type, v_reason, v_mrq.review_state, v_next_state
  )
  RETURNING id INTO v_mod_action_id;

  UPDATE app_internal.moderation_review_queue
  SET review_state = v_next_state, assigned_moderator_id = v_staff.actor_user_id, last_moderation_action_id = v_mod_action_id, updated_at = v_now
  WHERE id = v_mrq.id;

  RETURN QUERY SELECT v_mrq.id, v_next_state, v_mod_action_id;
END;
$$;

-- User management without leaking emails/tokens
CREATE OR REPLACE FUNCTION public.admin_list_managed_users(
  p_role_filter text DEFAULT NULL,
  p_reputation_filter text DEFAULT NULL,
  p_user_id_filter uuid DEFAULT NULL,
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  user_id uuid,
  display_name text,
  created_at timestamptz,
  is_email_confirmed boolean,
  is_account_active boolean,
  active_roles text[],
  reputation_state text,
  reputation_score numeric,
  verified_reports_count integer,
  verified_repairs_count integer,
  submitted_reports_count bigint,
  restriction_expires_at timestamptz,
  restriction_reason text,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    au.id AS user_id,
    p.display_name,
    au.created_at,
    (au.email_confirmed_at IS NOT NULL) AS is_email_confirmed,
    (au.deleted_at IS NULL AND coalesce(au.banned_until <= timezone('utc', now()), true)) AS is_account_active,
    coalesce((SELECT array_agg(ur.role::text ORDER BY ur.role::text) FROM public.user_roles ur WHERE ur.user_id = au.id AND ur.revoked_at IS NULL), ARRAY[]::text[]) AS active_roles,
    coalesce(urep.reputation_state, 'neutral') AS reputation_state,
    coalesce(urep.reputation_score, 0.00) AS reputation_score,
    coalesce(urep.verified_reports_count, 0) AS verified_reports_count,
    coalesce(urep.verified_repairs_count, 0) AS verified_repairs_count,
    (SELECT count(*)::bigint FROM public.hazard_reports hr WHERE hr.reporter_id = au.id AND hr.submission_state = 'submitted') AS submitted_reports_count,
    urep.restriction_expires_at,
    urep.restriction_reason,
    COUNT(*) OVER () AS total_count
  FROM auth.users au
  LEFT JOIN public.profiles p ON p.id = au.id
  LEFT JOIN public.user_reputation urep ON urep.user_id = au.id
  WHERE (p_user_id_filter IS NULL OR au.id = p_user_id_filter)
    AND (
      p_role_filter IS NULL
      OR EXISTS (SELECT 1 FROM public.user_roles ur2 WHERE ur2.user_id = au.id AND ur2.revoked_at IS NULL AND ur2.role::text = p_role_filter)
    )
    AND (p_reputation_filter IS NULL OR coalesce(urep.reputation_state, 'neutral') = p_reputation_filter)
  ORDER BY au.created_at DESC
  LIMIT v_lim OFFSET v_off;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_get_user_reputation_history(
  p_target_user_id uuid,
  p_limit integer DEFAULT 20
)
RETURNS TABLE (
  event_id uuid,
  signal_type text,
  score_delta numeric,
  reason text,
  related_report_id uuid,
  related_hazard_id uuid,
  related_moderation_action_id uuid,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 20), 1), 50);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    re.id, re.signal_type, re.score_delta, re.reason,
    re.related_report_id, re.related_hazard_id, re.related_moderation_action_id, re.created_at
  FROM app_internal.reputation_events re
  WHERE re.user_id = p_target_user_id
  ORDER BY re.created_at DESC
  LIMIT v_lim;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_user_restriction_and_reputation(
  p_target_user_id uuid,
  p_action text,
  p_reason text,
  p_score_delta numeric DEFAULT 0.00,
  p_restriction_hours integer DEFAULT NULL
)
RETURNS TABLE (
  target_user_id uuid,
  reputation_state text,
  reputation_score numeric,
  restriction_expires_at timestamptz,
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_target_is_admin boolean := false;
  v_mod_action_id uuid;
  v_rep_res record;
  v_expires timestamptz := NULL;
BEGIN
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  IF p_target_user_id IS NULL OR p_target_user_id = v_staff.actor_user_id THEN
    RAISE EXCEPTION 'Staff cannot modify restrictions or reputation on their own account.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_action NOT IN ('apply_restriction', 'remove_restriction', 'adjust_reputation') THEN
    RAISE EXCEPTION 'Invalid user moderation action: %', p_action USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Reason must be between 3 and 500 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles ur
    WHERE ur.user_id = p_target_user_id AND ur.role = 'administrator'::public.app_role AND ur.revoked_at IS NULL
  ) INTO v_target_is_admin;

  IF v_target_is_admin AND p_action = 'apply_restriction' AND v_staff.actor_role <> 'administrator'::public.app_role THEN
    RAISE EXCEPTION 'Only administrators may restrict an administrator account.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_target_is_admin AND p_action = 'apply_restriction' THEN
    IF (SELECT count(*) FROM public.user_roles ur WHERE ur.role = 'administrator'::public.app_role AND ur.revoked_at IS NULL AND ur.user_id <> p_target_user_id) < 1 THEN
      RAISE EXCEPTION 'Cannot restrict the final active administrator account.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  INSERT INTO public.user_reputation (user_id) VALUES (p_target_user_id) ON CONFLICT ON CONSTRAINT user_reputation_pkey DO NOTHING;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
  )
  VALUES (
    v_staff.actor_user_id, v_staff.actor_role, 'user_account'::public.moderation_target_type, p_target_user_id,
    CASE p_action
      WHEN 'apply_restriction' THEN 'restrict_user'
      WHEN 'remove_restriction' THEN 'restore_user'
      ELSE 'reputation_adjust'
    END,
    v_reason,
    (SELECT urep.reputation_state FROM public.user_reputation urep WHERE urep.user_id = p_target_user_id),
    p_action
  )
  RETURNING id INTO v_mod_action_id;

  IF p_action = 'apply_restriction' THEN
    IF p_restriction_hours IS NOT NULL AND p_restriction_hours BETWEEN 1 AND 8760 THEN
      v_expires := v_now + make_interval(hours => p_restriction_hours);
    END IF;

    SELECT * INTO v_rep_res FROM app_internal.record_reputation_signal(
      p_target_user_id, 'moderator_confirmed_abuse', least(-10.00, coalesce(p_score_delta, -10.00)),
      v_reason, NULL, NULL, v_mod_action_id, v_staff.actor_user_id
    );

    UPDATE public.user_reputation
    SET
      reputation_state = 'restricted',
      restriction_expires_at = v_expires,
      restriction_reason = v_reason,
      restricted_by = v_staff.actor_user_id,
      updated_at = v_now
    WHERE user_id = p_target_user_id;
  ELSIF p_action = 'remove_restriction' THEN
    SELECT * INTO v_rep_res FROM app_internal.record_reputation_signal(
      p_target_user_id, 'manual_restoration', greatest(0.00, coalesce(p_score_delta, 10.00)),
      v_reason, NULL, NULL, v_mod_action_id, v_staff.actor_user_id
    );

    UPDATE public.user_reputation
    SET
      reputation_state = CASE WHEN v_rep_res.reputation_score >= 3.00 THEN 'active' ELSE 'neutral' END,
      restriction_expires_at = NULL,
      restriction_reason = NULL,
      restricted_by = NULL,
      updated_at = v_now
    WHERE user_id = p_target_user_id;
  ELSE
    IF p_score_delta IS NULL OR p_score_delta = 0 OR abs(p_score_delta) > 25.00 THEN
      RAISE EXCEPTION 'Reputation adjustment delta must be non-zero and within [-25, +25].' USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT * INTO v_rep_res FROM app_internal.record_reputation_signal(
      p_target_user_id,
      CASE WHEN p_score_delta > 0 THEN 'manual_restoration' ELSE 'repeated_misleading_submission' END,
      p_score_delta, v_reason, NULL, NULL, v_mod_action_id, v_staff.actor_user_id
    );
  END IF;

  RETURN QUERY
  SELECT urep.user_id, urep.reputation_state, urep.reputation_score, urep.restriction_expires_at, v_mod_action_id
  FROM public.user_reputation urep WHERE urep.user_id = p_target_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_staff_role(
  p_target_user_id uuid,
  p_role public.app_role,
  p_operation text,
  p_reason text
)
RETURNS TABLE (
  target_user_id uuid,
  role public.app_role,
  operation text,
  active_roles text[],
  moderation_action_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_staff record;
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_user_exists boolean := false;
  v_mod_action_id uuid;
  v_roles text[];
BEGIN
  -- Strictly administrator-only with 30-minute recent authentication gate
  SELECT * INTO v_staff FROM app_internal.assert_staff_authorized(ARRAY['administrator'::public.app_role], 1800);

  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user ID is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_role NOT IN ('citizen'::public.app_role, 'moderator'::public.app_role, 'administrator'::public.app_role) THEN
    RAISE EXCEPTION 'Invalid application role.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_operation NOT IN ('grant', 'revoke') THEN
    RAISE EXCEPTION 'Operation must be grant or revoke.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 3 OR char_length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Role assignment reason must be between 3 and 500 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_target_user_id = v_staff.actor_user_id AND p_operation = 'revoke' AND p_role = 'administrator'::public.app_role THEN
    RAISE EXCEPTION 'Administrators cannot revoke their own administrator role.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM auth.users au
    WHERE au.id = p_target_user_id AND au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL
  ) INTO v_user_exists;
  IF NOT v_user_exists THEN
    RAISE EXCEPTION 'Target user must exist with a confirmed, active account.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_admin_role_guard'));

  IF p_operation = 'grant' THEN
    INSERT INTO public.user_roles (user_id, role, assigned_by, assignment_reason, assigned_at)
    VALUES (p_target_user_id, p_role, v_staff.actor_user_id, v_reason, v_now)
    ON CONFLICT (user_id, role) WHERE revoked_at IS NULL DO NOTHING;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'user_account'::public.moderation_target_type, p_target_user_id,
      'grant_role', v_reason, 'role_update', p_role::text
    )
    RETURNING id INTO v_mod_action_id;
  ELSE
    UPDATE public.user_roles
    SET revoked_at = v_now
    WHERE user_id = p_target_user_id AND role = p_role AND revoked_at IS NULL;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_staff.actor_user_id, v_staff.actor_role, 'user_account'::public.moderation_target_type, p_target_user_id,
      'revoke_role', v_reason, p_role::text, 'revoked'
    )
    RETURNING id INTO v_mod_action_id;
  END IF;

  SELECT coalesce(array_agg(ur.role::text ORDER BY ur.role::text), ARRAY[]::text[]) INTO v_roles
  FROM public.user_roles ur WHERE ur.user_id = p_target_user_id AND ur.revoked_at IS NULL;

  RETURN QUERY SELECT p_target_user_id, p_role, p_operation, v_roles, v_mod_action_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_list_moderation_audit_log(
  p_target_type text DEFAULT NULL,
  p_action_type text DEFAULT NULL,
  p_limit integer DEFAULT 30,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  action_id uuid,
  actor_user_id uuid,
  actor_role public.app_role,
  target_type public.moderation_target_type,
  target_id uuid,
  action_type text,
  reason text,
  previous_state text,
  resulting_state text,
  created_at timestamptz,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_lim integer := least(greatest(coalesce(p_limit, 30), 1), 50);
  v_off integer := least(greatest(coalesce(p_offset, 0), 0), 10000);
BEGIN
  PERFORM app_internal.assert_staff_authorized(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role], 43200);

  RETURN QUERY
  SELECT
    ma.id, ma.actor_user_id, ma.actor_role, ma.target_type, ma.target_id,
    ma.action_type, ma.reason, ma.previous_state, ma.resulting_state, ma.created_at,
    COUNT(*) OVER () AS total_count
  FROM public.moderation_actions ma
  WHERE (p_target_type IS NULL OR ma.target_type::text = p_target_type)
    AND (p_action_type IS NULL OR ma.action_type = p_action_type)
  ORDER BY ma.created_at DESC
  LIMIT v_lim OFFSET v_off;
END;
$$;

-- ---------------------------------------------------------------------------
-- 8. Explicit least-privilege RPC grants
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_my_staff_access_context() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_staff_access_context() TO authenticated;

REVOKE ALL ON FUNCTION public.get_my_report_moderation_feedback(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_report_moderation_feedback(uuid) TO authenticated;

REVOKE ALL ON FUNCTION public.get_published_hazard_public_photos(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_published_hazard_public_photos(uuid) TO anon, authenticated;

DO $$
DECLARE
  fn_sig text;
  admin_sigs text[] := ARRAY[
    'public.get_admin_dashboard_summary()',
    'public.admin_list_moderation_reports(text, uuid, text, text, text, boolean, text, timestamp with time zone, timestamp with time zone, integer, integer)',
    'public.admin_get_report_moderation_detail(uuid)',
    'public.admin_decide_report_moderation(uuid, text, text, text, timestamp with time zone, uuid)',
    'public.admin_manage_hazard_publication(uuid, text, text)',
    'public.admin_review_redaction_derivative(uuid, text, text, text)',
    'public.admin_withdraw_public_photo(uuid, text)',
    'public.admin_list_privacy_evidence_queue(text, integer, integer)',
    'public.admin_list_duplicate_candidates(text, integer, integer)',
    'public.admin_execute_duplicate_action(text, text, uuid, uuid, uuid, boolean)',
    'public.admin_list_repair_claims(text, integer, integer)',
    'public.admin_list_reopening_requests(text, integer, integer)',
    'public.admin_list_moderation_review_queue(text, text, text, integer, integer)',
    'public.admin_resolve_abuse_flag(uuid, text, text)',
    'public.admin_list_managed_users(text, text, uuid, integer, integer)',
    'public.admin_get_user_reputation_history(uuid, integer)',
    'public.admin_manage_user_restriction_and_reputation(uuid, text, text, numeric, integer)',
    'public.admin_manage_staff_role(uuid, public.app_role, text, text)',
    'public.admin_list_moderation_audit_log(text, text, integer, integer)'
  ];
BEGIN
  FOREACH fn_sig IN ARRAY admin_sigs
  LOOP
    EXECUTE 'REVOKE ALL ON FUNCTION ' || fn_sig || ' FROM PUBLIC, anon';
    EXECUTE 'GRANT EXECUTE ON FUNCTION ' || fn_sig || ' TO authenticated';
  END LOOP;
END;
$$;
