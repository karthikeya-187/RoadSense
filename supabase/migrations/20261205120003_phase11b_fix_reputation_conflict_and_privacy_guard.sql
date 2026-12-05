-- ============================================================================
-- RoadSense Phase 11B Fix: Resolve user_id ON CONFLICT OUT-variable ambiguity
-- in app_internal.record_reputation_signal and enforce privacy_status <> 'redacted'
-- in app_internal.enforce_report_image_privacy_guard.
-- ============================================================================

CREATE OR REPLACE FUNCTION app_internal.enforce_report_image_privacy_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  IF NEW.public_display_approved IS TRUE THEN
    RAISE EXCEPTION 'Public photograph delivery is disabled; original and redacted photographs remain strictly private.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.privacy_status = 'redacted'::public.image_privacy_status
     OR NEW.active_redacted_derivative_id IS NOT NULL THEN
    RAISE EXCEPTION 'Public photograph redaction derivatives are disabled.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enforce_report_image_privacy_guard() FROM PUBLIC, anon, authenticated;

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
#variable_conflict use_column
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_rep public.user_reputation%ROWTYPE;
  v_new_score numeric(8, 2);
  v_new_state text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user_id is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;

  IF p_signal_type IN ('moderator_confirmed_abuse', 'repeated_misleading_submission', 'verification_manipulation', 'manual_restoration', 'emergency_restriction')
     AND p_related_moderation_action_id IS NULL AND p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Negative or restorative reputation adjustments require an authorized infrastructure audit record.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.user_reputation (user_id)
  VALUES (p_user_id)
  ON CONFLICT ON CONSTRAINT user_reputation_pkey DO NOTHING;

  SELECT * INTO v_rep
  FROM public.user_reputation ur
  WHERE ur.user_id = p_user_id
  FOR UPDATE;

  IF p_signal_type = 'validated_report_evidence' AND p_related_report_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM app_internal.reputation_events re
      WHERE re.user_id = p_user_id
        AND re.signal_type = 'validated_report_evidence'
        AND re.related_report_id = p_related_report_id
    ) THEN
      RETURN QUERY SELECT p_user_id, v_rep.reputation_score, v_rep.reputation_state;
      RETURN;
    END IF;
  END IF;

  IF p_signal_type IN ('useful_community_verification', 'verified_repair_claim', 'useful_repair_verification')
     AND p_related_hazard_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM app_internal.reputation_events re
      WHERE re.user_id = p_user_id
        AND re.signal_type = p_signal_type
        AND re.related_hazard_id = p_related_hazard_id
        AND (p_related_report_id IS NULL OR re.related_report_id IS NOT DISTINCT FROM p_related_report_id)
    ) THEN
      RETURN QUERY SELECT p_user_id, v_rep.reputation_score, v_rep.reputation_state;
      RETURN;
    END IF;
  END IF;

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
    WHEN p_signal_type = 'emergency_restriction' OR (p_signal_type IN ('moderator_confirmed_abuse', 'verification_manipulation') AND v_new_score <= -10.00) THEN 'restricted'
    WHEN p_signal_type = 'manual_restoration' THEN CASE WHEN v_new_score >= coalesce(v_cfg.active_reputation_min_score, 3.00) THEN 'active' ELSE 'neutral' END
    WHEN v_rep.reputation_state = 'restricted' THEN 'restricted'
    WHEN v_new_score >= coalesce(v_cfg.active_reputation_min_score, 3.00) THEN 'active'
    ELSE 'neutral'
  END;

  UPDATE public.user_reputation AS ur
  SET
    reputation_score = v_new_score,
    reputation_state = v_new_state,
    verified_reports_count = ur.verified_reports_count + CASE WHEN p_signal_type = 'validated_report_evidence' THEN 1 ELSE 0 END,
    verified_repairs_count = ur.verified_repairs_count + CASE WHEN p_signal_type = 'verified_repair_claim' THEN 1 ELSE 0 END,
    last_recalculated_at = v_now,
    last_moderation_action_id = coalesce(p_related_moderation_action_id, ur.last_moderation_action_id),
    updated_at = v_now
  WHERE ur.user_id = p_user_id;

  RETURN QUERY SELECT p_user_id, v_new_score, v_new_state;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) TO service_role;
