-- Migration 21 (Phase 10 hotfix): Preserve Phase 7 action_type 'split_restored'
-- in app_internal.split_report_from_canonical_hazard() to satisfy
-- hazard_report_links_action_type_check constraint.

CREATE OR REPLACE FUNCTION app_internal.split_report_from_canonical_hazard(
  p_report_id uuid,
  p_reason text,
  p_actor_user_id uuid DEFAULT NULL,
  p_actor_role text DEFAULT 'moderator'
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_report public.hazard_reports%ROWTYPE;
  v_old_hazard_id uuid;
  v_new_hazard_id uuid;
  v_uncertainty double precision;
  v_cfg app_internal.duplicate_detection_config%ROWTYPE;
  v_claim record;
BEGIN
  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Split reason (at least 3 characters) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.duplicate_detection_config WHERE id = true;
  SELECT * INTO v_report FROM public.hazard_reports WHERE id = p_report_id FOR UPDATE;
  IF NOT FOUND OR v_report.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted report % not found for split.', p_report_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_old_hazard_id := v_report.hazard_id;
  v_uncertainty := app_internal.compute_effective_uncertainty_meters(
    v_report.location_source, v_report.gps_accuracy_meters,
    v_cfg.default_manual_pin_uncertainty_meters,
    v_cfg.default_missing_gps_uncertainty_meters,
    v_cfg.min_adjusted_gps_uncertainty_meters
  );

  INSERT INTO public.hazards (
    category_id, pilot_area_id, latitude, longitude, location, location_accuracy_meters,
    lifecycle_status, moderation_status, estimated_severity, severity_uncertainty,
    evidence_confidence, confidence_status, independent_confirmation_count, report_count,
    first_observed_at, last_observed_at
  )
  VALUES (
    v_report.category_id, v_report.pilot_area_id,
    v_report.reported_latitude, v_report.reported_longitude, v_report.reported_location,
    v_uncertainty,
    'reported'::public.hazard_lifecycle_status,
    'pending_review'::public.moderation_publication_status,
    NULL, 'unassessed', NULL, 'unassessed', 0, 1,
    coalesce(v_report.submitted_at, v_now), coalesce(v_report.submitted_at, v_now)
  )
  RETURNING id INTO v_new_hazard_id;

  UPDATE public.hazard_reports
  SET hazard_id = v_new_hazard_id, matching_status = 'candidate_created', updated_at = v_now
  WHERE id = v_report.id;

  INSERT INTO app_internal.hazard_report_links (
    report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, actor_user_id
  )
  VALUES (
    v_report.id, v_old_hazard_id, v_new_hazard_id, 'split_restored', btrim(p_reason), p_actor_role, p_actor_user_id
  );

  IF v_old_hazard_id IS NOT NULL THEN
    UPDATE public.hazards
    SET
      report_count = (
        SELECT count(*)::integer FROM public.hazard_reports hr
        WHERE hr.hazard_id = v_old_hazard_id AND hr.submission_state = 'submitted'
      ),
      updated_at = v_now
    WHERE id = v_old_hazard_id;

    -- Flag open repair claims on the source hazard for manual verification after report split
    FOR v_claim IN
      SELECT rc.id
      FROM public.repair_claims rc
      WHERE rc.hazard_id = v_old_hazard_id
        AND rc.submission_state = 'submitted'
        AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
      FOR UPDATE
    LOOP
      UPDATE public.repair_claims
      SET review_state = 'under_review'::public.repair_claim_review_state, updated_at = v_now
      WHERE id = v_claim.id;

      PERFORM app_internal.enqueue_moderation_review(
        'repair_claim'::public.moderation_target_type,
        v_claim.id,
        v_report.id,
        v_old_hazard_id,
        'normal',
        ARRAY['source_reports_split']::text[],
        'A report was split out of the parent hazard while this repair claim was open.',
        NULL
      );
    END LOOP;

    INSERT INTO public.hazard_events (
      hazard_id, event_type, actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
    )
    VALUES (
      v_old_hazard_id, 'duplicate_split'::public.hazard_event_type, p_actor_role, p_actor_user_id, v_report.id, 'report_split_to_new_hazard', v_now
    );
  END IF;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, new_lifecycle_status, actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
  )
  VALUES (
    v_new_hazard_id, 'duplicate_split'::public.hazard_event_type, 'reported'::public.hazard_lifecycle_status, p_actor_role, p_actor_user_id, v_report.id, 'split_restored_candidate', v_now
  );

  RETURN v_new_hazard_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) TO service_role;
