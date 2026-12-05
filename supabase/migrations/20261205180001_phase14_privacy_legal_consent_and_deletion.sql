-- Migration 32 (Phase 14): Privacy & Legal Consent Tracking, Privacy/Content Violation Reporting,
-- Safe Personal Data Anonymization & Account Deletion Helpers, and Automated Retention Cleanup.
-- Forward-only migration preserving citizen-only architecture (zero admin/moderator roles).

-- ===========================================================================
-- 1. Legal acceptance & optional privacy consent columns on public.profiles
-- ===========================================================================
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS terms_accepted_version text NULL
    CHECK (
      terms_accepted_version IS NULL
      OR char_length(btrim(terms_accepted_version)) BETWEEN 3 AND 64
    ),
  ADD COLUMN IF NOT EXISTS terms_accepted_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS privacy_notice_acknowledged_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS optional_privacy_updates_consent boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS optional_privacy_consent_updated_at timestamptz NULL;

CREATE OR REPLACE FUNCTION app_internal.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
  v_raw_name text;
  v_clean_name text := NULL;
  v_lang text := 'en';
  v_terms_version text := NULL;
  v_optional_consent boolean := false;
  v_now timestamptz := timezone('utc', now());
BEGIN
  v_raw_name := COALESCE(
    NEW.raw_user_meta_data ->> 'display_name',
    NEW.raw_user_meta_data ->> 'full_name',
    NEW.raw_user_meta_data ->> 'name'
  );

  IF v_raw_name IS NOT NULL THEN
    v_clean_name := pg_catalog.btrim(
      pg_catalog.regexp_replace(
        pg_catalog.regexp_replace(v_raw_name, E'\\s+', ' ', 'g'),
        E'[\\x00-\\x1F\\x7F]',
        '',
        'g'
      )
    );
    IF pg_catalog.char_length(v_clean_name) > 80 THEN
      v_clean_name := pg_catalog.btrim(pg_catalog.left(v_clean_name, 80));
    END IF;
    IF pg_catalog.char_length(v_clean_name) < 2 THEN
      v_clean_name := NULL;
    END IF;
  END IF;

  IF (NEW.raw_user_meta_data ->> 'preferred_language') IN ('en', 'te') THEN
    v_lang := NEW.raw_user_meta_data ->> 'preferred_language';
  END IF;

  IF (NEW.raw_user_meta_data ->> 'terms_accepted_version') IS NOT NULL THEN
    v_terms_version := pg_catalog.btrim(NEW.raw_user_meta_data ->> 'terms_accepted_version');
    IF pg_catalog.char_length(v_terms_version) < 3 OR pg_catalog.char_length(v_terms_version) > 64 THEN
      v_terms_version := NULL;
    END IF;
  END IF;

  IF lower(coalesce(NEW.raw_user_meta_data ->> 'optional_privacy_updates_consent', 'false')) IN ('true', 't', '1') THEN
    v_optional_consent := true;
  END IF;

  INSERT INTO public.profiles (
    id,
    display_name,
    preferred_language,
    terms_accepted_version,
    terms_accepted_at,
    privacy_notice_acknowledged_at,
    optional_privacy_updates_consent,
    optional_privacy_consent_updated_at
  )
  VALUES (
    NEW.id,
    v_clean_name,
    v_lang,
    v_terms_version,
    CASE WHEN v_terms_version IS NOT NULL THEN v_now ELSE NULL END,
    CASE WHEN v_terms_version IS NOT NULL THEN v_now ELSE NULL END,
    v_optional_consent,
    CASE WHEN v_terms_version IS NOT NULL OR v_optional_consent THEN v_now ELSE NULL END
  )
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_roles (user_id, role, assignment_reason)
  VALUES (
    NEW.id,
    'citizen'::public.app_role,
    'Automatic initial citizen role on account creation'
  )
  ON CONFLICT (user_id, role) WHERE revoked_at IS NULL DO NOTHING;

  INSERT INTO public.user_reputation (user_id, reputation_score, reputation_state)
  VALUES (NEW.id, 0.00, 'neutral')
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.handle_new_auth_user() FROM PUBLIC, anon, authenticated;

-- First-time Google OAuth or pre-Phase-14 onboarding legal acceptance RPC
CREATE OR REPLACE FUNCTION public.record_my_legal_onboarding(
  p_terms_version text,
  p_optional_privacy_consent boolean DEFAULT false
)
RETURNS TABLE (
  profile_id uuid,
  terms_accepted_version text,
  terms_accepted_at timestamptz,
  privacy_notice_acknowledged_at timestamptz,
  optional_privacy_updates_consent boolean,
  optional_privacy_consent_updated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_ver text := btrim(coalesce(p_terms_version, ''));
  v_now timestamptz := timezone('utc', now());
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF char_length(v_clean_ver) < 3 OR char_length(v_clean_ver) > 64 THEN
    RAISE EXCEPTION 'Valid terms version string is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.profiles AS pr
  SET
    terms_accepted_version = v_clean_ver,
    terms_accepted_at = coalesce(pr.terms_accepted_at, v_now),
    privacy_notice_acknowledged_at = coalesce(pr.privacy_notice_acknowledged_at, v_now),
    optional_privacy_updates_consent = coalesce(p_optional_privacy_consent, false),
    optional_privacy_consent_updated_at = v_now,
    updated_at = v_now
  WHERE pr.id = v_uid
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile does not exist.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY SELECT
    v_profile.id,
    v_profile.terms_accepted_version,
    v_profile.terms_accepted_at,
    v_profile.privacy_notice_acknowledged_at,
    v_profile.optional_privacy_updates_consent,
    v_profile.optional_privacy_consent_updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.record_my_legal_onboarding(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_my_legal_onboarding(text, boolean) TO authenticated;

-- Dedicated optional consent withdrawal/update RPC
CREATE OR REPLACE FUNCTION public.update_my_privacy_preferences(
  p_optional_privacy_consent boolean
)
RETURNS TABLE (
  profile_id uuid,
  optional_privacy_updates_consent boolean,
  optional_privacy_consent_updated_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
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

  UPDATE public.profiles AS pr
  SET
    optional_privacy_updates_consent = coalesce(p_optional_privacy_consent, false),
    optional_privacy_consent_updated_at = v_now,
    updated_at = v_now
  WHERE pr.id = v_uid
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'User profile does not exist.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY SELECT
    v_profile.id,
    v_profile.optional_privacy_updates_consent,
    v_profile.optional_privacy_consent_updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.update_my_privacy_preferences(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_my_privacy_preferences(boolean) TO authenticated;

-- ===========================================================================
-- 2. Privacy Violation & Harmful Content Reporting (No Admin UI; DB-only Owner Handling)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS public.content_privacy_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  reporter_contact_email text NULL CHECK (
    reporter_contact_email IS NULL
    OR (
      char_length(btrim(reporter_contact_email)) BETWEEN 5 AND 254
      AND position('@' in reporter_contact_email) > 1
    )
  ),
  target_type text NOT NULL CHECK (
    target_type IN ('hazard', 'hazard_description', 'privacy_request', 'harassment_abuse', 'other')
  ),
  target_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  report_category text NOT NULL CHECK (
    report_category IN (
      'personal_data_exposure',
      'face_or_plate_concern',
      'harassment_or_defamation',
      'false_or_spam_content',
      'dpdp_correction_or_grievance',
      'account_deletion_followup',
      'other'
    )
  ),
  details text NOT NULL CHECK (char_length(btrim(details)) BETWEEN 10 AND 1500),
  status text NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('submitted', 'under_review', 'resolved_action_taken', 'dismissed')
  ),
  resolution_summary text NULL CHECK (
    resolution_summary IS NULL
    OR char_length(btrim(resolution_summary)) BETWEEN 3 AND 500
  ),
  reviewed_by_context text NULL CHECK (
    reviewed_by_context IS NULL OR reviewed_by_context IN ('infrastructure_owner', 'system')
  ),
  reviewed_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_cpr_reporter_created_desc
  ON public.content_privacy_reports (reporter_user_id, created_at DESC)
  WHERE reporter_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_cpr_status_created_desc
  ON public.content_privacy_reports (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cpr_anon_burst
  ON public.content_privacy_reports (created_at DESC)
  WHERE reporter_user_id IS NULL;

DROP TRIGGER IF EXISTS trg_cpr_immutable_created ON public.content_privacy_reports;
CREATE TRIGGER trg_cpr_immutable_created
  BEFORE UPDATE ON public.content_privacy_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

DROP TRIGGER IF EXISTS trg_cpr_touch_updated ON public.content_privacy_reports;
CREATE TRIGGER trg_cpr_touch_updated
  BEFORE UPDATE ON public.content_privacy_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

ALTER TABLE public.content_privacy_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.content_privacy_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id,
  target_type,
  target_hazard_id,
  report_category,
  details,
  status,
  resolution_summary,
  reviewed_at,
  created_at,
  updated_at
) ON TABLE public.content_privacy_reports TO authenticated;
GRANT ALL ON TABLE public.content_privacy_reports TO service_role;

DROP POLICY IF EXISTS cpr_select_own ON public.content_privacy_reports;
CREATE POLICY cpr_select_own
  ON public.content_privacy_reports
  FOR SELECT
  TO authenticated
  USING (reporter_user_id = (SELECT auth.uid()));

CREATE OR REPLACE FUNCTION public.submit_privacy_or_content_report(
  p_target_type text,
  p_report_category text,
  p_details text,
  p_target_hazard_id uuid DEFAULT NULL,
  p_contact_email text DEFAULT NULL
)
RETURNS TABLE (
  report_id uuid,
  status text,
  created_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_target text := btrim(coalesce(p_target_type, ''));
  v_cat text := btrim(coalesce(p_report_category, ''));
  v_details text := btrim(coalesce(p_details, ''));
  v_email text := NULLIF(btrim(coalesce(p_contact_email, '')), '');
  v_recent_count integer := 0;
  v_row public.content_privacy_reports%ROWTYPE;
BEGIN
  IF v_target NOT IN ('hazard', 'hazard_description', 'privacy_request', 'harassment_abuse', 'other') THEN
    RAISE EXCEPTION 'Invalid report target type.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_cat NOT IN (
    'personal_data_exposure',
    'face_or_plate_concern',
    'harassment_or_defamation',
    'false_or_spam_content',
    'dpdp_correction_or_grievance',
    'account_deletion_followup',
    'other'
  ) THEN
    RAISE EXCEPTION 'Invalid privacy or content report category.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(v_details) < 10 OR char_length(v_details) > 1500 THEN
    RAISE EXCEPTION 'Complaint details must be between 10 and 1500 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_email IS NOT NULL THEN
    IF char_length(v_email) < 5 OR char_length(v_email) > 254 OR position('@' in v_email) <= 1 THEN
      RAISE EXCEPTION 'Provided contact email address format is invalid.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF p_target_hazard_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.hazards h WHERE h.id = p_target_hazard_id) THEN
      RAISE EXCEPTION 'Referenced hazard record does not exist.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT count(*)::integer INTO v_recent_count
    FROM public.content_privacy_reports cpr
    WHERE cpr.reporter_user_id = v_uid
      AND cpr.created_at >= v_now - interval '1 hour';

    IF v_recent_count >= 5 THEN
      RAISE EXCEPTION 'Hourly complaint submission limit reached. Try again later.'
        USING ERRCODE = 'check_violation';
    END IF;
  ELSE
    SELECT count(*)::integer INTO v_recent_count
    FROM public.content_privacy_reports cpr
    WHERE cpr.reporter_user_id IS NULL
      AND cpr.created_at >= v_now - interval '15 minutes';

    IF v_recent_count >= 12 THEN
      RAISE EXCEPTION 'Public complaint queue rate limit reached. Try again shortly.'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  INSERT INTO public.content_privacy_reports (
    reporter_user_id,
    reporter_contact_email,
    target_type,
    target_hazard_id,
    report_category,
    details,
    status
  )
  VALUES (
    v_uid,
    v_email,
    v_target,
    p_target_hazard_id,
    v_cat,
    v_details,
    'submitted'
  )
  RETURNING * INTO v_row;

  RETURN QUERY SELECT v_row.id, v_row.status, v_row.created_at;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_privacy_or_content_report(text, text, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_privacy_or_content_report(text, text, text, uuid, text) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_my_privacy_and_content_reports()
RETURNS TABLE (
  report_id uuid,
  target_type text,
  target_hazard_id uuid,
  report_category text,
  details text,
  status text,
  resolution_summary text,
  reviewed_at timestamptz,
  created_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication is required.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT
    cpr.id,
    cpr.target_type,
    cpr.target_hazard_id,
    cpr.report_category,
    cpr.details,
    cpr.status,
    cpr.resolution_summary,
    cpr.reviewed_at,
    cpr.created_at
  FROM public.content_privacy_reports cpr
  WHERE cpr.reporter_user_id = v_uid
  ORDER BY cpr.created_at DESC
  LIMIT 25;
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_privacy_and_content_reports() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_privacy_and_content_reports() TO authenticated;

-- Restricted infrastructure-owner privacy complaint resolution (DB-only)
CREATE OR REPLACE FUNCTION app_internal.emergency_resolve_privacy_report(
  p_report_id uuid,
  p_status text,
  p_resolution_summary text,
  p_hide_hazard boolean DEFAULT false
)
RETURNS TABLE (
  report_id uuid,
  status text,
  target_hazard_id uuid,
  reviewed_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_summary text := btrim(coalesce(p_resolution_summary, ''));
  v_row public.content_privacy_reports%ROWTYPE;
BEGIN
  IF p_report_id IS NULL OR p_status NOT IN ('under_review', 'resolved_action_taken', 'dismissed') THEN
    RAISE EXCEPTION 'Valid report_id and resolution status are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(v_summary) < 3 OR char_length(v_summary) > 500 THEN
    RAISE EXCEPTION 'Resolution summary must be 3 to 500 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_row
  FROM public.content_privacy_reports cpr
  WHERE cpr.id = p_report_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Privacy/content report % not found.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.content_privacy_reports
  SET
    status = p_status,
    resolution_summary = v_summary,
    reviewed_by_context = 'infrastructure_owner',
    reviewed_at = v_now,
    updated_at = v_now
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  IF p_hide_hazard AND v_row.target_hazard_id IS NOT NULL THEN
    PERFORM app_internal.emergency_hide_or_remove_hazard(
      v_row.target_hazard_id,
      'hold',
      left('Privacy/content report ' || v_row.id::text || ': ' || v_summary, 950)
    );
  END IF;

  RETURN QUERY SELECT v_row.id, v_row.status, v_row.target_hazard_id, v_row.reviewed_at;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.emergency_resolve_privacy_report(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.emergency_resolve_privacy_report(uuid, text, text, boolean) TO service_role;

-- ===========================================================================
-- 3. Self-Service Account Deletion Anonymization & Non-PII Compliance Telemetry
-- ===========================================================================
CREATE TABLE IF NOT EXISTS app_internal.account_deletion_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deletion_mode text NOT NULL CHECK (deletion_mode IN ('self_service_edge', 'infrastructure_owner', 'db_test')),
  deleted_draft_reports_count integer NOT NULL DEFAULT 0 CHECK (deleted_draft_reports_count >= 0),
  anonymized_records_count integer NOT NULL DEFAULT 0 CHECK (anonymized_records_count >= 0),
  purged_storage_objects_count integer NOT NULL DEFAULT 0 CHECK (purged_storage_objects_count >= 0),
  completed_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE app_internal.account_deletion_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_internal.account_deletion_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE app_internal.account_deletion_audit_log TO service_role;

CREATE OR REPLACE FUNCTION app_internal.list_user_storage_paths_for_deletion(
  p_user_id uuid
)
RETURNS TABLE (
  bucket_id text,
  object_path text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage
AS $$
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user_id is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT DISTINCT
    q.bucket_id,
    q.object_path
  FROM (
    SELECT
      o.bucket_id::text AS bucket_id,
      o.name::text AS object_path
    FROM storage.objects o
    WHERE o.bucket_id IN ('private-evidence-originals', 'private-evidence-redacted')
      AND (o.owner = p_user_id OR o.name LIKE p_user_id::text || '/%')
    UNION ALL
    SELECT
      ri.storage_bucket::text AS bucket_id,
      ri.storage_object_path::text AS object_path
    FROM public.report_images ri
    WHERE ri.uploader_id = p_user_id
      AND ri.storage_object_path NOT LIKE 'purged/%'
  ) q;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.list_user_storage_paths_for_deletion(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.list_user_storage_paths_for_deletion(uuid) TO service_role;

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

  -- Lock profile row if present to serialize concurrent account deletion attempts
  PERFORM 1 FROM public.profiles pr WHERE pr.id = p_user_id FOR UPDATE;

  -- 1. Remove unfinished/withdrawn drafts that have not linked canonical hazards or images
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

    DELETE FROM public.duplicate_match_evaluations
    WHERE source_report_id = ANY (v_draft_ids) OR matched_report_id = ANY (v_draft_ids);

    DELETE FROM public.hazard_report_links
    WHERE report_id = ANY (v_draft_ids);

    DELETE FROM public.hazard_reports
    WHERE id = ANY (v_draft_ids);
    GET DIAGNOSTICS v_deleted_drafts = ROW_COUNT;
  END IF;

  -- 2. Anonymize author FKs and scrub personal/free-text fields while retaining canonical telemetry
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
      WHEN p_purged_storage_objects_count > 0 AND storage_object_path NOT LIKE 'purged/%'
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

  UPDATE public.duplicate_match_evaluations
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

  -- 3. Remove identity, allowlist, role, reputation, and verification log rows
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

-- Thin service_role-only public RPC wrappers so Edge Functions invoke over PostgREST cleanly
CREATE OR REPLACE FUNCTION public.privacy_service_list_user_storage(
  p_user_id uuid
)
RETURNS TABLE (
  bucket_id text,
  object_path text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, app_internal
AS $$
  SELECT * FROM app_internal.list_user_storage_paths_for_deletion(p_user_id);
$$;

REVOKE ALL ON FUNCTION public.privacy_service_list_user_storage(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.privacy_service_list_user_storage(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.privacy_service_anonymize_user(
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
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app_internal
AS $$
  SELECT * FROM app_internal.anonymize_and_purge_user_data(
    p_user_id,
    p_purged_storage_objects_count,
    p_deletion_mode
  );
$$;

REVOKE ALL ON FUNCTION public.privacy_service_anonymize_user(uuid, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.privacy_service_anonymize_user(uuid, integer, text) TO service_role;

-- ===========================================================================
-- 4. Automated Free-Tier Safe Data Retention Cleanup (pg_cron Daily)
-- ===========================================================================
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

  RETURN QUERY SELECT
    v_expired_drafts,
    v_scrubbed_notes,
    v_pruned_jobs,
    v_scrubbed_emails;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.run_data_retention_cleanup() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.run_data_retention_cleanup() TO service_role;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'roadsense-retention-cleanup-daily';
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.unschedule(v_job_id);
    END IF;
    PERFORM cron.schedule(
      'roadsense-retention-cleanup-daily',
      '37 2 * * *',
      'SELECT app_internal.run_data_retention_cleanup();'
    );
  END IF;
END;
$$;
