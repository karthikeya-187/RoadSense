-- Migration 23 (Phase 10 hotfix): Qualify app_internal.moderation_review_queue.review_state
-- inside review_repair_claim_decision() and review_hazard_reopening_decision() to avoid
-- OUT parameter PL/pgSQL name resolution ambiguity.

CREATE OR REPLACE FUNCTION public.review_repair_claim_decision(
  p_repair_claim_id uuid,
  p_decision text,
  p_reason text
)
RETURNS TABLE (
  repair_claim_id uuid,
  review_state public.repair_claim_review_state,
  hazard_id uuid,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  moderation_action_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_actor_role public.app_role;
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_restore public.hazard_lifecycle_status;
  v_mod_action_id uuid;
  v_verifier_row record;
BEGIN
  IF v_user_id IS NULL
     OR NOT app_internal.current_user_has_any_role(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role]) THEN
    RAISE EXCEPTION 'Moderator or administrator authorization is required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_decision NOT IN ('approve_repair', 'reject_claim', 'mark_under_review') THEN
    RAISE EXCEPTION 'Decision must be approve_repair, reject_claim, or mark_under_review.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation decision reason must be between 3 and 1000 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT ur.role INTO v_actor_role
  FROM public.user_roles ur
  WHERE ur.user_id = v_user_id AND ur.revoked_at IS NULL
    AND ur.role IN ('moderator'::public.app_role, 'administrator'::public.app_role)
  ORDER BY (ur.role = 'administrator'::public.app_role) DESC
  LIMIT 1;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_mod_claim:' || p_repair_claim_id::text));

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
  FOR UPDATE;

  IF NOT FOUND OR v_claim.submission_state <> 'submitted' THEN
    RAISE EXCEPTION 'Submitted repair claim % not found.', p_repair_claim_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.claimant_id = v_user_id AND p_decision = 'approve_repair' THEN
    RAISE EXCEPTION 'Moderators cannot approve their own repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_claim.review_state IN ('verified'::public.repair_claim_review_state, 'rejected'::public.repair_claim_review_state) THEN
    RAISE EXCEPTION 'Repair claim has already reached a final moderation decision (%).', v_claim.review_state
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_claim.hazard_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Linked hazard record not found.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_hazard.canonical_hazard_id IS NOT NULL AND p_decision = 'approve_repair' THEN
    RAISE EXCEPTION 'Target hazard was merged into canonical hazard %. Inspect canonical hazard before resolving.', v_hazard.canonical_hazard_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_decision = 'approve_repair' THEN
    IF v_claim.evidence_assessment_status = 'technically_invalid' THEN
      RAISE EXCEPTION 'Cannot approve repair claim whose evidence binary failed server validation.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    UPDATE public.repair_claims AS rc
    SET
      review_state = 'verified'::public.repair_claim_review_state,
      decided_by = v_user_id,
      decided_at = v_now,
      decision_reason = v_reason,
      updated_at = v_now
    WHERE rc.id = v_claim.id
    RETURNING * INTO v_claim;

    v_hazard := app_internal.transition_hazard_lifecycle(
      v_hazard.id,
      'repair_verified'::public.hazard_lifecycle_status,
      'repair_verified'::public.hazard_event_type,
      v_actor_role::text,
      v_user_id,
      NULL,
      v_claim.id,
      'repair_verified_by_moderation'
    );

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
      'verify', v_reason, 'pending_or_under_review', 'verified'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE mrq.target_type = 'repair_claim'::public.moderation_target_type
      AND mrq.target_id = v_claim.id
      AND mrq.review_state IN ('pending', 'in_review');

    IF v_claim.claimant_id IS NOT NULL THEN
      PERFORM app_internal.record_reputation_signal(
        v_claim.claimant_id,
        'verified_repair_claim',
        1.50,
        'Verified repair claim approved by moderation',
        NULL,
        v_hazard.id,
        v_mod_action_id,
        v_user_id
      );
    END IF;

    FOR v_verifier_row IN
      SELECT rv.verifier_id FROM public.repair_verifications rv
      WHERE rv.repair_claim_id = v_claim.id
        AND rv.verification_outcome = 'confirmed_repaired'::public.repair_verification_outcome
        AND rv.verifier_id IS NOT NULL
    LOOP
      PERFORM app_internal.record_reputation_signal(
        v_verifier_row.verifier_id,
        'useful_repair_verification',
        0.50,
        'Repair verification aligned with accepted repair decision',
        NULL,
        v_hazard.id,
        v_mod_action_id,
        v_user_id
      );
    END LOOP;
  ELSIF p_decision = 'reject_claim' THEN
    UPDATE public.repair_claims AS rc
    SET
      review_state = 'rejected'::public.repair_claim_review_state,
      decided_by = v_user_id,
      decided_at = v_now,
      decision_reason = v_reason,
      updated_at = v_now
    WHERE rc.id = v_claim.id
    RETURNING * INTO v_claim;

    IF v_hazard.lifecycle_status IN ('repair_reported'::public.hazard_lifecycle_status, 'awaiting_verification'::public.hazard_lifecycle_status) THEN
      v_restore := coalesce(v_claim.pre_claim_hazard_lifecycle_status, 'reported'::public.hazard_lifecycle_status);
      IF v_restore NOT IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status) THEN
        v_restore := 'reported'::public.hazard_lifecycle_status;
      END IF;
      v_hazard := app_internal.transition_hazard_lifecycle(
        v_hazard.id,
        v_restore,
        'moderation_decided'::public.hazard_event_type,
        v_actor_role::text,
        v_user_id,
        NULL,
        v_claim.id,
        'repair_claim_rejected_by_moderation'
      );
    END IF;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
      'reject', v_reason, 'pending_or_under_review', 'rejected'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE mrq.target_type = 'repair_claim'::public.moderation_target_type
      AND mrq.target_id = v_claim.id
      AND mrq.review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.repair_claims AS rc
    SET review_state = 'under_review'::public.repair_claim_review_state, updated_at = v_now
    WHERE rc.id = v_claim.id
    RETURNING * INTO v_claim;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'repair_claim'::public.moderation_target_type, v_claim.id,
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
RETURNS TABLE (
  request_id uuid,
  review_state text,
  hazard_id uuid,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  current_lifecycle_episode integer,
  moderation_action_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_actor_role public.app_role;
  v_req public.hazard_reopening_requests%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_mod_action_id uuid;
BEGIN
  IF v_user_id IS NULL
     OR NOT app_internal.current_user_has_any_role(ARRAY['moderator'::public.app_role, 'administrator'::public.app_role]) THEN
    RAISE EXCEPTION 'Moderator or administrator authorization is required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_decision NOT IN ('approve_reopen', 'reject_reopen') THEN
    RAISE EXCEPTION 'Decision must be approve_reopen or reject_reopen.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(v_reason) < 3 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Moderation reason must be between 3 and 1000 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT ur.role INTO v_actor_role
  FROM public.user_roles ur
  WHERE ur.user_id = v_user_id AND ur.revoked_at IS NULL
    AND ur.role IN ('moderator'::public.app_role, 'administrator'::public.app_role)
  ORDER BY (ur.role = 'administrator'::public.app_role) DESC
  LIMIT 1;

  SELECT * INTO v_req
  FROM public.hazard_reopening_requests rr
  WHERE rr.id = p_request_id
  FOR UPDATE;

  IF NOT FOUND OR v_req.review_state <> 'pending_review' THEN
    RAISE EXCEPTION 'Pending reopening request % not found.', p_request_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_req.hazard_id
  FOR UPDATE;

  IF p_decision = 'approve_reopen' THEN
    IF v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
      RAISE EXCEPTION 'Only repair_verified hazards can be reopened from a reopening request.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;

    v_hazard := app_internal.transition_hazard_lifecycle(
      v_hazard.id,
      'reopened'::public.hazard_lifecycle_status,
      CASE WHEN v_req.reason_code = 'recurring_damage' THEN 'recurring_damage'::public.hazard_event_type ELSE 'hazard_reopened'::public.hazard_event_type END,
      v_actor_role::text,
      v_user_id,
      v_req.evidence_report_id,
      NULL,
      'hazard_reopened_' || v_req.reason_code
    );

    UPDATE public.hazard_reopening_requests AS rr
    SET review_state = 'approved', decided_by = v_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rr.id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reopen', v_reason, 'repair_verified', 'reopened'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE mrq.target_type = 'hazard'::public.moderation_target_type
      AND mrq.target_id = v_hazard.id
      AND mrq.review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.hazard_reopening_requests AS rr
    SET review_state = 'rejected', decided_by = v_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE rr.id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reject', v_reason, 'reopening_pending_review', v_hazard.lifecycle_status::text
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue AS mrq
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE mrq.target_type = 'hazard'::public.moderation_target_type
      AND mrq.target_id = v_hazard.id
      AND mrq.review_state IN ('pending', 'in_review');
  END IF;

  RETURN QUERY SELECT
    v_req.id,
    CASE WHEN p_decision = 'approve_reopen' THEN 'approved' ELSE 'rejected' END::text,
    v_hazard.id,
    v_hazard.lifecycle_status,
    v_hazard.current_lifecycle_episode,
    v_mod_action_id;
END;
$$;
