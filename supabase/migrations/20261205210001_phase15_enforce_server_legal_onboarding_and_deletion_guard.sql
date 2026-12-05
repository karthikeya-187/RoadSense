-- Phase 15: Server-side legal onboarding enforcement, deleted-session JWT lockout, and idempotent anonymization

CREATE OR REPLACE FUNCTION app_internal.has_accepted_legal_terms(
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    p_user_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.profiles pr
      WHERE pr.id = p_user_id
        AND pr.terms_accepted_at IS NOT NULL
    );
$$;

REVOKE ALL ON FUNCTION app_internal.has_accepted_legal_terms(uuid) FROM PUBLIC, anon, authenticated;

-- 1. Enforce legal onboarding and active profile checks across reporting eligibility
CREATE OR REPLACE FUNCTION app_internal.get_reporting_eligibility_state(
  p_user_id uuid
)
RETURNS TABLE (
  is_eligible boolean,
  eligibility_reason text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
  SELECT
    CASE
      WHEN p_user_id IS NULL THEN false
      WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles pr WHERE pr.id = p_user_id
      ) THEN false
      WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles pr WHERE pr.id = p_user_id AND pr.terms_accepted_at IS NOT NULL
      ) THEN false
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_policy rp
        JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
        WHERE rp.id = true
          AND rp.public_reporting_enabled = true
          AND pa.reporting_enabled = true
      ) THEN true
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_allowlist ra
        WHERE ra.user_id = p_user_id
          AND ra.is_active = true
      ) THEN true
      ELSE false
    END AS is_eligible,
    CASE
      WHEN p_user_id IS NULL THEN 'unauthenticated'
      WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles pr WHERE pr.id = p_user_id
      ) THEN 'account_deleted'
      WHEN NOT EXISTS (
        SELECT 1 FROM public.profiles pr WHERE pr.id = p_user_id AND pr.terms_accepted_at IS NOT NULL
      ) THEN 'legal_onboarding_required'
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_policy rp
        JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
        WHERE rp.id = true
          AND rp.public_reporting_enabled = true
          AND pa.reporting_enabled = true
      ) THEN 'public_pilot_enabled'
      WHEN EXISTS (
        SELECT 1
        FROM app_internal.reporting_allowlist ra
        WHERE ra.user_id = p_user_id
          AND ra.is_active = true
      ) THEN 'allowlisted'
      ELSE 'pilot_restricted'
    END AS eligibility_reason;
$$;

-- 2. Enforce legal onboarding and deleted-profile lockout in contributor eligibility
CREATE OR REPLACE FUNCTION app_internal.evaluate_contributor_eligibility(p_user_id uuid)
RETURNS TABLE(
  user_id uuid,
  is_account_active boolean,
  is_email_verified boolean,
  is_not_restricted boolean,
  meets_account_age boolean,
  has_valid_contribution_history boolean,
  is_eligible_for_consequential_vote boolean,
  block_reason text,
  reputation_score numeric,
  reputation_state text,
  account_age_hours double precision
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'auth', 'app_internal'
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_au record;
  v_profile public.profiles%ROWTYPE;
  v_has_profile boolean := false;
  v_rep public.user_reputation%ROWTYPE;
  v_has_rep boolean := false;
  v_active boolean := false;
  v_verified boolean := false;
  v_not_restricted boolean := false;
  v_age_ok boolean := false;
  v_history_ok boolean := false;
  v_age_hours double precision := 0.0;
  v_rep_score numeric(8, 2) := 0.00;
  v_rep_state text := 'neutral';
  v_reason text := 'unauthenticated';
  v_has_unrestored_abuse boolean := false;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN QUERY SELECT
      NULL::uuid, false, false, false, false, false, false, 'unauthenticated'::text, 0.00::numeric, 'neutral'::text, 0.0::double precision;
    RETURN;
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;

  SELECT au.id, au.created_at, au.email_confirmed_at, au.deleted_at, au.banned_until
  INTO v_au
  FROM auth.users au
  WHERE au.id = p_user_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT
      p_user_id, false, false, false, false, false, false, 'account_unconfirmed'::text, 0.00::numeric, 'neutral'::text, 0.0::double precision;
    RETURN;
  END IF;

  SELECT * INTO v_profile FROM public.profiles pr WHERE pr.id = p_user_id;
  v_has_profile := FOUND;

  IF NOT v_has_profile THEN
    RETURN QUERY SELECT
      p_user_id, false, false, false, false, false, false, 'account_deleted'::text, 0.00::numeric, 'neutral'::text, 0.0::double precision;
    RETURN;
  END IF;

  v_active := (
    v_au.deleted_at IS NULL
    AND (v_au.banned_until IS NULL OR v_au.banned_until <= v_now)
    AND v_profile.terms_accepted_at IS NOT NULL
  );
  v_verified := (v_au.email_confirmed_at IS NOT NULL);
  v_age_hours := greatest(0.0, extract(epoch FROM (v_now - v_au.created_at)) / 3600.0);
  v_age_ok := (v_age_hours >= v_cfg.min_account_age_hours::double precision);

  SELECT * INTO v_rep FROM public.user_reputation ur WHERE ur.user_id = p_user_id;
  v_has_rep := FOUND;
  IF v_has_rep THEN
    v_rep_score := v_rep.reputation_score;
    v_rep_state := v_rep.reputation_state;
    v_not_restricted := (
      v_rep.reputation_state <> 'restricted'
      AND (v_rep.restriction_expires_at IS NULL OR v_rep.restriction_expires_at <= v_now)
    );
  ELSE
    v_not_restricted := true;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM app_internal.reputation_events re
    WHERE re.user_id = p_user_id
      AND re.signal_type IN ('moderator_confirmed_abuse', 'verification_manipulation', 'repeated_misleading_submission', 'emergency_restriction')
      AND re.created_at > coalesce(
        (
          SELECT max(re2.created_at)
          FROM app_internal.reputation_events re2
          WHERE re2.user_id = p_user_id
            AND re2.signal_type = 'manual_restoration'
        ),
        to_timestamp(0)
      )
  ) INTO v_has_unrestored_abuse;

  v_history_ok := (
    NOT v_has_unrestored_abuse
    AND (
      v_rep_state = 'active'
      OR v_rep_score >= 1.00
      OR coalesce(v_rep.verified_reports_count, 0) >= 1
      OR coalesce(v_rep.verified_repairs_count, 0) >= 1
    )
  );

  IF v_profile.terms_accepted_at IS NULL THEN
    v_reason := 'legal_onboarding_required';
  ELSIF NOT v_active OR NOT v_verified THEN
    v_reason := 'account_unconfirmed';
  ELSIF NOT v_not_restricted THEN
    v_reason := 'account_restricted';
  ELSIF NOT v_age_ok THEN
    v_reason := 'account_too_new_48h';
  ELSIF NOT v_history_ok THEN
    v_reason := 'needs_valid_contribution_history';
  ELSE
    v_reason := 'eligible';
  END IF;

  RETURN QUERY SELECT
    p_user_id,
    v_active,
    v_verified,
    v_not_restricted,
    v_age_ok,
    v_history_ok,
    (v_reason = 'eligible'),
    v_reason,
    v_rep_score,
    v_rep_state,
    round(v_age_hours::numeric, 2)::double precision;
END;
$$;

-- 3. Require accepted legal terms before Storage uploads
CREATE OR REPLACE FUNCTION app_internal.is_valid_draft_storage_upload(
  p_bucket_id text,
  p_object_name text,
  p_user_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, app_internal
AS $$
  SELECT
    p_user_id IS NOT NULL
    AND app_internal.has_accepted_legal_terms(p_user_id)
    AND p_bucket_id = 'private-evidence-originals'
    AND position('..' in coalesce(p_object_name, '')) = 0
    AND lower(storage.extension(p_object_name)) IN ('jpg', 'jpeg', 'png', 'webp')
    AND (
      (
        array_length(storage.foldername(p_object_name), 1) = 2
        AND (storage.foldername(p_object_name))[1] = p_user_id::text
        AND EXISTS (
          SELECT 1
          FROM public.hazard_reports hr
          WHERE hr.id::text = (storage.foldername(p_object_name))[2]
            AND hr.reporter_id = p_user_id
            AND hr.submission_state = 'draft_pending_evidence'
            AND (hr.expires_at IS NULL OR hr.expires_at > timezone('utc', now()))
            AND NOT EXISTS (
              SELECT 1 FROM public.report_images ri WHERE ri.report_id = hr.id
            )
        )
      )
      OR (
        array_length(storage.foldername(p_object_name), 1) = 3
        AND (storage.foldername(p_object_name))[1] = p_user_id::text
        AND (storage.foldername(p_object_name))[2] = 'repair-claims'
        AND EXISTS (
          SELECT 1
          FROM public.repair_claims rc
          WHERE rc.id::text = (storage.foldername(p_object_name))[3]
            AND rc.claimant_id = p_user_id
            AND rc.submission_state = 'draft_pending_evidence'
            AND (rc.expires_at IS NULL OR rc.expires_at > timezone('utc', now()))
            AND NOT EXISTS (
              SELECT 1
              FROM public.report_images ri
              WHERE ri.repair_claim_id = rc.id
                AND ri.evidence_role = 'repair_after'
            )
        )
      )
      OR (
        array_length(storage.foldername(p_object_name), 1) = 3
        AND (storage.foldername(p_object_name))[1] = p_user_id::text
        AND (storage.foldername(p_object_name))[2] = 'verification-evidence'
        AND EXISTS (
          SELECT 1
          FROM app_internal.pending_verification_uploads pvu
          WHERE pvu.id::text = (storage.foldername(p_object_name))[3]
            AND pvu.user_id = p_user_id
            AND pvu.used_at IS NULL
            AND pvu.expires_at > timezone('utc', now())
        )
      )
    );
$$;

-- 4. Unbypassable BEFORE INSERT trigger guarding contribution & evidence tables
CREATE OR REPLACE FUNCTION app_internal.enforce_legal_onboarding_on_contribution()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_actor_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'hazard_reports' THEN
    v_actor_id := NEW.reporter_id;
  ELSIF TG_TABLE_NAME = 'hazard_confirmations' THEN
    v_actor_id := NEW.confirming_user_id;
  ELSIF TG_TABLE_NAME = 'repair_claims' THEN
    v_actor_id := NEW.claimant_id;
  ELSIF TG_TABLE_NAME = 'repair_verifications' THEN
    v_actor_id := NEW.verifier_id;
  ELSIF TG_TABLE_NAME = 'hazard_reopening_requests' THEN
    v_actor_id := NEW.requester_id;
  ELSIF TG_TABLE_NAME = 'report_images' THEN
    v_actor_id := NEW.uploader_id;
  ELSE
    v_actor_id := NULL;
  END IF;

  IF v_actor_id IS NOT NULL AND NOT app_internal.has_accepted_legal_terms(v_actor_id) THEN
    RAISE EXCEPTION 'Accept RoadSense Terms, Privacy Policy, and Community Guidelines before contributing (LEGAL_ONBOARDING_REQUIRED).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enforce_legal_onboarding_on_contribution() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_legal_onboarding_hazard_reports ON public.hazard_reports;
CREATE TRIGGER trg_legal_onboarding_hazard_reports
  BEFORE INSERT ON public.hazard_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

DROP TRIGGER IF EXISTS trg_legal_onboarding_hazard_confirmations ON public.hazard_confirmations;
CREATE TRIGGER trg_legal_onboarding_hazard_confirmations
  BEFORE INSERT ON public.hazard_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

DROP TRIGGER IF EXISTS trg_legal_onboarding_repair_claims ON public.repair_claims;
CREATE TRIGGER trg_legal_onboarding_repair_claims
  BEFORE INSERT ON public.repair_claims
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

DROP TRIGGER IF EXISTS trg_legal_onboarding_repair_verifications ON public.repair_verifications;
CREATE TRIGGER trg_legal_onboarding_repair_verifications
  BEFORE INSERT ON public.repair_verifications
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

DROP TRIGGER IF EXISTS trg_legal_onboarding_reopening_requests ON public.hazard_reopening_requests;
CREATE TRIGGER trg_legal_onboarding_reopening_requests
  BEFORE INSERT ON public.hazard_reopening_requests
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

DROP TRIGGER IF EXISTS trg_legal_onboarding_report_images ON public.report_images;
CREATE TRIGGER trg_legal_onboarding_report_images
  BEFORE INSERT ON public.report_images
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_legal_onboarding_on_contribution();

-- 5. Require accepted legal terms on privacy preference mutations and reject deleted-profile replayed JWTs
CREATE OR REPLACE FUNCTION public.update_my_privacy_preferences(
  p_optional_privacy_consent boolean
)
RETURNS TABLE (
  profile_id uuid,
  optional_privacy_updates_consent boolean,
  optional_privacy_consent_updated_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_profile FROM public.profiles pr WHERE pr.id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account profile no longer exists.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_profile.terms_accepted_at IS NULL THEN
    RAISE EXCEPTION 'Accept RoadSense Terms, Privacy Policy, and Community Guidelines before updating privacy preferences (LEGAL_ONBOARDING_REQUIRED).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.profiles AS pr
  SET
    optional_privacy_updates_consent = coalesce(p_optional_privacy_consent, false),
    optional_privacy_consent_updated_at = v_now,
    updated_at = v_now
  WHERE pr.id = v_uid
  RETURNING * INTO v_profile;

  RETURN QUERY SELECT
    v_profile.id,
    v_profile.optional_privacy_updates_consent,
    v_profile.optional_privacy_consent_updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_privacy_preferences(boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_my_privacy_preferences(boolean) TO authenticated;

-- 6. Make anonymize_and_purge_user_data unconditionally scrub raw storage paths even on partial retry
CREATE OR REPLACE FUNCTION app_internal.anonymize_and_purge_user_data(
  p_user_id uuid,
  p_purged_storage_objects_count integer DEFAULT 0,
  p_deletion_mode text DEFAULT 'self_service_edge'
)
RETURNS TABLE (
  deleted_draft_reports integer,
  anonymized_records integer,
  purged_storage_objects integer,
  audit_log_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_draft_ids uuid[];
  v_deleted_drafts integer := 0;
  v_anonymized integer := 0;
  v_cnt integer := 0;
  v_audit_id uuid;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user_id is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_deletion_mode NOT IN ('self_service_edge', 'infrastructure_owner', 'db_test') THEN
    RAISE EXCEPTION 'Invalid deletion_mode.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM 1 FROM public.profiles pr WHERE pr.id = p_user_id FOR UPDATE;

  SELECT COALESCE(array_agg(hr.id), ARRAY[]::uuid[])
  INTO v_draft_ids
  FROM public.hazard_reports hr
  WHERE hr.reporter_id = p_user_id
    AND hr.submission_state IN ('draft_pending_evidence', 'withdrawn')
    AND hr.hazard_id IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.report_images ri WHERE ri.report_id = hr.id
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.hazard_reopening_requests rr WHERE rr.evidence_report_id = hr.id
    );

  IF coalesce(array_length(v_draft_ids, 1), 0) > 0 THEN
    DELETE FROM app_internal.evidence_processing_jobs
    WHERE report_id = ANY (v_draft_ids);

    DELETE FROM app_internal.moderation_review_queue
    WHERE target_type = 'hazard_report' AND target_id = ANY (v_draft_ids);

    DELETE FROM app_internal.duplicate_match_evaluations
    WHERE report_id = ANY (v_draft_ids);

    DELETE FROM app_internal.hazard_report_links
    WHERE report_id = ANY (v_draft_ids);

    DELETE FROM public.hazard_reports
    WHERE id = ANY (v_draft_ids);
    GET DIAGNOSTICS v_deleted_drafts = ROW_COUNT;
  END IF;

  UPDATE public.hazard_reports
  SET
    reporter_id = NULL,
    description = NULL,
    landmark_note = NULL,
    client_idempotency_key = gen_random_uuid(),
    updated_at = v_now
  WHERE reporter_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.report_images
  SET
    uploader_id = NULL,
    storage_object_path = CASE
      WHEN storage_object_path NOT LIKE 'purged/%'
        THEN 'purged/' || id::text
      ELSE storage_object_path
    END,
    updated_at = v_now
  WHERE uploader_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.hazard_confirmations
  SET confirming_user_id = NULL
  WHERE confirming_user_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.repair_claims
  SET
    claimant_id = NULL,
    claim_notes = NULL,
    updated_at = v_now
  WHERE claimant_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.repair_claims
  SET decided_by = NULL, updated_at = v_now
  WHERE decided_by = p_user_id;

  UPDATE public.repair_verifications
  SET
    verifier_id = NULL,
    verification_notes = NULL,
    updated_at = v_now
  WHERE verifier_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.hazard_reopening_requests
  SET
    requester_id = NULL,
    request_notes = NULL,
    updated_at = v_now
  WHERE requester_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  UPDATE public.hazard_reopening_requests
  SET decided_by = NULL, updated_at = v_now
  WHERE decided_by = p_user_id;

  UPDATE public.hazard_events
  SET actor_user_id = NULL
  WHERE actor_user_id = p_user_id;

  UPDATE public.moderation_actions
  SET actor_user_id = NULL
  WHERE actor_user_id = p_user_id;

  UPDATE app_internal.duplicate_match_evaluations
  SET actor_user_id = NULL
  WHERE actor_user_id = p_user_id;

  UPDATE public.content_privacy_reports
  SET
    reporter_user_id = NULL,
    reporter_contact_email = NULL,
    updated_at = v_now
  WHERE reporter_user_id = p_user_id;
  GET DIAGNOSTICS v_cnt = ROW_COUNT;
  v_anonymized := v_anonymized + v_cnt;

  DELETE FROM app_internal.reporting_allowlist WHERE user_id = p_user_id;
  DELETE FROM app_internal.verification_action_log WHERE user_id = p_user_id;
  DELETE FROM app_internal.reputation_events WHERE user_id = p_user_id;
  UPDATE app_internal.reputation_events SET actor_user_id = NULL WHERE actor_user_id = p_user_id;
  UPDATE app_internal.moderation_review_queue SET assigned_moderator_id = NULL WHERE assigned_moderator_id = p_user_id;

  UPDATE public.user_roles SET assigned_by = NULL WHERE assigned_by = p_user_id;
  DELETE FROM public.user_reputation WHERE user_id = p_user_id;
  DELETE FROM public.user_roles WHERE user_id = p_user_id;
  DELETE FROM public.profiles WHERE id = p_user_id;

  INSERT INTO app_internal.account_deletion_audit_log (
    deletion_mode,
    deleted_draft_reports_count,
    anonymized_records_count,
    purged_storage_objects_count,
    completed_at
  )
  VALUES (
    p_deletion_mode,
    v_deleted_drafts,
    v_anonymized,
    greatest(coalesce(p_purged_storage_objects_count, 0), 0),
    v_now
  )
  RETURNING id INTO v_audit_id;

  RETURN QUERY SELECT
    v_deleted_drafts,
    v_anonymized,
    greatest(coalesce(p_purged_storage_objects_count, 0), 0),
    v_audit_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.anonymize_and_purge_user_data(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.anonymize_and_purge_user_data(uuid, integer, text) TO service_role;
