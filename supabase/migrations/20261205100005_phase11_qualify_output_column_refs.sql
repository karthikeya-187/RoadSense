-- Migration 28 (Phase 11 hotfix): qualify image_redaction_derivatives alias in admin_withdraw_public_photo
-- to avoid PL/pgSQL output-parameter ambiguity on image_id.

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
#variable_conflict use_column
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

  UPDATE app_internal.image_redaction_derivatives ird
  SET
    approval_state = 'withdrawn',
    withdrawn_by = v_staff.actor_user_id,
    withdrawn_at = v_now,
    withdrawal_reason = v_reason,
    updated_at = v_now
  WHERE ird.image_id = v_img.id
    AND ird.approval_state IN ('approved', 'pending_approval');

  UPDATE public.report_images ri
  SET
    public_display_approved = false,
    active_redacted_derivative_id = NULL,
    privacy_status = 'redaction_pending'::public.image_privacy_status,
    updated_at = v_now
  WHERE ri.id = v_img.id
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
