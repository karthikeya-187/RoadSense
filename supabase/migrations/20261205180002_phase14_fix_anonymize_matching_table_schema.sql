-- Migration 33 (Phase 14 Hotfix): Qualify Phase 7 app_internal matching tables inside
-- app_internal.anonymize_and_purge_user_data and add partial anonymization indexes.

CREATE INDEX IF NOT EXISTS idx_report_images_uploader_id
  ON public.report_images (uploader_id)
  WHERE uploader_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_events_actor_user_id
  ON public.hazard_events (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_moderation_actions_actor_user_id
  ON public.moderation_actions (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_hazard_report_links_actor_user_id
  ON app_internal.hazard_report_links (actor_user_id)
  WHERE actor_user_id IS NOT NULL;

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

  UPDATE app_internal.hazard_report_links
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
