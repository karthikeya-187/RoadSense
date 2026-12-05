-- Migration 16: Forward-only hotfix for privacy_status enum cast in
-- complete_evidence_processing_job and strict pilot/self-reporter/reputation
-- gating in community hazard verification RPCs.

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

    SELECT * INTO v_match_res
    FROM app_internal.record_server_verified_fingerprints(
      v_job.report_id,
      p_server_sha256,
      p_server_dhash,
      true
    );
    v_trust := v_match_res.fingerprint_trust_state;

    IF p_decoded_width IS NOT NULL AND v_img.width_px IS NOT NULL
       AND (abs(p_decoded_width - v_img.width_px) > 2 OR abs(p_decoded_height - v_img.height_px) > 2) THEN
      UPDATE public.report_images
      SET fingerprint_trust_state = 'mismatch_flagged', updated_at = v_now
      WHERE id = v_img.id;
      v_trust := 'mismatch_flagged';
    END IF;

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

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'rejected'::public.evidence_processing_status, updated_at = v_now
    WHERE id = v_job.report_id;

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
      SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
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
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_can boolean := false;
  v_reason text := 'sign_in_required';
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
      WHERE hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
        AND (
          hr.hazard_id = p_hazard_id
          OR EXISTS (
            SELECT 1
            FROM app_internal.hazard_report_links hrl
            WHERE hrl.report_id = hr.id
              AND hrl.hazard_id = p_hazard_id
          )
        )
    ) INTO v_is_reporter;

    SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
    FROM public.user_reputation ur
    WHERE ur.user_id = v_user_id;

    SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= timezone('utc', now()), true))
    INTO v_email_confirmed
    FROM auth.users au
    WHERE au.id = v_user_id;

    SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
    FROM public.pilot_areas pa
    WHERE pa.id = v_hazard.pilot_area_id;

    SELECT EXISTS (
      SELECT 1
      FROM app_internal.reporting_allowlist ra
      WHERE ra.user_id = v_user_id
        AND ra.is_active = true
    ) INTO v_allowlisted;

    IF NOT coalesce(v_email_confirmed, false) THEN
      v_can := false;
      v_reason := 'account_unconfirmed';
    ELSIF v_is_reporter THEN
      v_can := false;
      v_reason := 'self_reporter';
    ELSIF v_rep_state = 'restricted' THEN
      v_can := false;
      v_reason := 'account_restricted';
    ELSIF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
      v_can := false;
      v_reason := 'not_on_pilot_allowlist';
    ELSIF v_hazard.lifecycle_status IN ('repair_verified'::public.hazard_lifecycle_status, 'rejected'::public.hazard_lifecycle_status) THEN
      v_can := false;
      v_reason := 'hazard_not_open_for_verification';
    ELSE
      v_can := true;
      v_reason := 'eligible';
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
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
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
    RAISE EXCEPTION 'Community verification is temporarily restricted for this account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.lifecycle_status IN ('rejected'::public.hazard_lifecycle_status, 'repair_verified'::public.hazard_lifecycle_status) THEN
    RAISE EXCEPTION 'Published active hazard record not found or not open for verification.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
  FROM public.pilot_areas pa
  WHERE pa.id = v_hazard.pilot_area_id;

  SELECT EXISTS (
    SELECT 1
    FROM app_internal.reporting_allowlist ra
    WHERE ra.user_id = v_user_id
      AND ra.is_active = true
  ) INTO v_allowlisted;

  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Community verification is currently restricted to approved pilot test accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.hazard_reports hr
    WHERE hr.reporter_id = v_user_id
      AND hr.submission_state = 'submitted'
      AND (
        hr.hazard_id = p_hazard_id
        OR EXISTS (
          SELECT 1
          FROM app_internal.hazard_report_links hrl
          WHERE hrl.report_id = hr.id
            AND hrl.hazard_id = p_hazard_id
        )
      )
  ) INTO v_is_reporter;

  IF v_is_reporter THEN
    RAISE EXCEPTION 'You cannot verify a hazard associated with your own report submission.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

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

  SELECT count(*)::integer INTO v_hour_actions
  FROM app_internal.verification_action_log val
  WHERE val.user_id = v_user_id
    AND val.created_at >= (v_now - interval '1 hour');

  IF v_hour_actions >= 15 THEN
    RAISE EXCEPTION 'Hourly verification action limit reached (15 updates per hour). Please retry later.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_existing.id IS NOT NULL THEN
    SELECT count(*)::integer, max(val.created_at)
    INTO v_day_toggles, v_last_action_at
    FROM app_internal.verification_action_log val
    WHERE val.user_id = v_user_id
      AND val.hazard_id = p_hazard_id
      AND val.created_at >= (v_now - interval '24 hours');

    IF v_day_toggles >= 3 THEN
      RAISE EXCEPTION 'Maximum 3 verification edits per hazard reached for 24 hours.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF v_last_action_at IS NOT NULL AND v_last_action_at > (v_now - interval '30 seconds') THEN
      RAISE EXCEPTION 'Please wait before updating your verification stance on this hazard again.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  -- Only established active accounts increment public trusted confirmation counters;
  -- neutral accounts record stances cleanly for moderation visibility.
  v_counted := (NOT v_is_reporter) AND (v_conf_type <> 'not_found_dispute') AND (v_rep_state = 'active');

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

REVOKE ALL ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_hazard_community_verification_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hazard_community_verification_summary(uuid) TO anon, authenticated;

REVOKE ALL ON FUNCTION public.submit_hazard_verification(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_hazard_verification(uuid, text, text) TO authenticated;
