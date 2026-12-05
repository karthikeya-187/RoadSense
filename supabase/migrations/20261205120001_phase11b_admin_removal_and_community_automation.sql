-- Migration 29 (Phase 11B): Admin Removal and Community-Driven Automation
-- Forward-only migration retiring application administrators/moderators, manual redaction/public-photo
-- delivery, and staff approval RPCs while automating evidence-gated hazard publication,
-- community consensus verification, repair resolution, reopening, and stale-hazard detection.
-- Preserves all existing citizen accounts, reports, images, audit history, and security guarantees.

-- ===========================================================================
-- 1. Safely retire application moderator/administrator roles & legacy staff RPCs
-- ===========================================================================
DROP TRIGGER IF EXISTS trg_user_roles_protect_last_admin ON public.user_roles;
DROP FUNCTION IF EXISTS app_internal.protect_last_administrator();

-- Preserve historical role assignments for audit traceability while revoking active staff access.
UPDATE public.user_roles
SET
  revoked_at = timezone('utc', now()),
  assignment_reason = left(coalesce(nullif(btrim(assignment_reason), '') || ' | ', '') || 'Retired in Phase 11B citizen-only architecture', 500)
WHERE role IN ('moderator'::public.app_role, 'administrator'::public.app_role)
  AND revoked_at IS NULL;

CREATE OR REPLACE FUNCTION app_internal.enforce_citizen_only_user_roles()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF NEW.role IN ('moderator'::public.app_role, 'administrator'::public.app_role)
     AND NEW.revoked_at IS NULL THEN
    RAISE EXCEPTION 'Application moderator and administrator roles are permanently retired in citizen-only mode.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enforce_citizen_only_user_roles() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_user_roles_citizen_only ON public.user_roles;
CREATE TRIGGER trg_user_roles_citizen_only
  BEFORE INSERT OR UPDATE ON public.user_roles
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_citizen_only_user_roles();

-- Never treat legacy moderator/administrator roles as granting read/write privileges.
CREATE OR REPLACE FUNCTION app_internal.current_user_has_any_role(required_roles public.app_role[])
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles ur
    WHERE ur.user_id = auth.uid()
      AND ur.role = 'citizen'::public.app_role
      AND ur.role = ANY (required_roles)
      AND ur.revoked_at IS NULL
  );
$$;

REVOKE ALL ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_internal.current_user_has_any_role(public.app_role[]) TO authenticated;

-- Drop retired admin, redaction, public-photo, and manual-decision RPCs/helpers without CASCADE.
DO $$
DECLARE
  v_fn record;
BEGIN
  FOR v_fn IN
    SELECT n.nspname AS schema_name, p.proname AS fn_name, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE (
      n.nspname = 'public'
      AND (
        p.proname LIKE 'admin\_%' ESCAPE '\'
        OR p.proname IN (
          'get_my_staff_access_context',
          'get_my_report_moderation_feedback',
          'get_admin_dashboard_summary',
          'get_pending_moderation_queue',
          'get_published_hazard_public_photos',
          'review_repair_claim_decision',
          'review_hazard_reopening_decision',
          'worker_get_image_for_redaction',
          'worker_register_redaction_derivative',
          'worker_resolve_approved_public_derivative'
        )
      )
    ) OR (
      n.nspname = 'app_internal'
      AND p.proname IN (
        'assert_staff_authorized',
        'register_redaction_derivative',
        'resolve_approved_public_derivative'
      )
    )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %I.%I(%s)', v_fn.schema_name, v_fn.fn_name, v_fn.args);
  END LOOP;
END;
$$;

-- Permanently disable public photo delivery across existing metadata & redaction derivatives.
UPDATE public.report_images
SET
  public_display_approved = false,
  privacy_reviewed_by = NULL,
  updated_at = timezone('utc', now())
WHERE public_display_approved IS TRUE;

UPDATE app_internal.image_redaction_derivatives
SET
  approval_state = CASE WHEN approval_state = 'approved' THEN 'withdrawn' ELSE 'superseded' END,
  withdrawal_reason = coalesce(withdrawal_reason, 'Public photo delivery disabled in Phase 11B citizen-only mode.'),
  withdrawn_at = coalesce(withdrawn_at, timezone('utc', now())),
  updated_at = timezone('utc', now())
WHERE approval_state IN ('pending_approval', 'approved');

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

  IF NEW.active_redacted_derivative_id IS NOT NULL
     AND TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Active public redaction derivatives are disabled.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enforce_report_image_privacy_guard() FROM PUBLIC, anon, authenticated;

-- Remove staff/admin bypass clauses from public schema RLS policies cleanly.
DROP POLICY IF EXISTS hazard_categories_auth_select_active_or_staff ON public.hazard_categories;
DROP POLICY IF EXISTS hazard_categories_auth_select_active ON public.hazard_categories;
CREATE POLICY hazard_categories_auth_select_active
  ON public.hazard_categories
  FOR SELECT
  TO authenticated
  USING (is_active = true);

DROP POLICY IF EXISTS profiles_select_own_or_admin ON public.profiles;
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = id);

DROP POLICY IF EXISTS user_roles_select_own_or_admin ON public.user_roles;
DROP POLICY IF EXISTS user_roles_select_own ON public.user_roles;
CREATE POLICY user_roles_select_own
  ON public.user_roles
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS user_reputation_select_own_or_staff ON public.user_reputation;
DROP POLICY IF EXISTS user_reputation_select_own ON public.user_reputation;
CREATE POLICY user_reputation_select_own
  ON public.user_reputation
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS hazards_auth_select_published_or_staff ON public.hazards;
DROP POLICY IF EXISTS hazards_auth_select_published ON public.hazards;
CREATE POLICY hazards_auth_select_published
  ON public.hazards
  FOR SELECT
  TO authenticated
  USING (
    moderation_status = 'published'::public.moderation_publication_status
    AND lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
  );

DROP POLICY IF EXISTS hazard_reports_select_own_or_staff ON public.hazard_reports;
DROP POLICY IF EXISTS hazard_reports_select_own ON public.hazard_reports;
CREATE POLICY hazard_reports_select_own
  ON public.hazard_reports
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = reporter_id);

DROP POLICY IF EXISTS hazard_confirmations_select_own_or_staff ON public.hazard_confirmations;
DROP POLICY IF EXISTS hazard_confirmations_select_own ON public.hazard_confirmations;
CREATE POLICY hazard_confirmations_select_own
  ON public.hazard_confirmations
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = confirming_user_id);

DROP POLICY IF EXISTS repair_claims_select_own_or_staff ON public.repair_claims;
DROP POLICY IF EXISTS repair_claims_select_own ON public.repair_claims;
CREATE POLICY repair_claims_select_own
  ON public.repair_claims
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = claimant_id);

DROP POLICY IF EXISTS repair_verifications_select_own_or_staff ON public.repair_verifications;
DROP POLICY IF EXISTS repair_verifications_select_own ON public.repair_verifications;
CREATE POLICY repair_verifications_select_own
  ON public.repair_verifications
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = verifier_id);

DROP POLICY IF EXISTS hazard_events_select_published_hazard_or_staff ON public.hazard_events;
DROP POLICY IF EXISTS hazard_events_select_published_hazard ON public.hazard_events;
CREATE POLICY hazard_events_select_published_hazard
  ON public.hazard_events
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.hazards h
      WHERE h.id = hazard_events.hazard_id
        AND h.moderation_status = 'published'::public.moderation_publication_status
        AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
    )
  );

DROP POLICY IF EXISTS reopening_requests_select_own_or_staff ON public.hazard_reopening_requests;
DROP POLICY IF EXISTS reopening_requests_select_own ON public.hazard_reopening_requests;
CREATE POLICY reopening_requests_select_own
  ON public.hazard_reopening_requests
  FOR SELECT
  TO authenticated
  USING ((SELECT auth.uid()) = requester_id);

DROP POLICY IF EXISTS moderation_actions_select_staff_only ON public.moderation_actions;
REVOKE SELECT ON TABLE public.moderation_actions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.moderation_actions TO service_role;

-- Update audit table constraints so infrastructure-owner emergency actions record cleanly
-- without needing an application moderator/administrator row in public.user_roles.
ALTER TABLE public.moderation_actions
  ALTER COLUMN actor_role DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS actor_context text NOT NULL DEFAULT 'staff_legacy';

ALTER TABLE public.moderation_actions
  DROP CONSTRAINT IF EXISTS moderation_actions_actor_role_check,
  DROP CONSTRAINT IF EXISTS moderation_actions_actor_context_check,
  DROP CONSTRAINT IF EXISTS moderation_actions_action_type_check;

ALTER TABLE public.moderation_actions
  ADD CONSTRAINT moderation_actions_actor_role_check CHECK (
    actor_role IS NULL OR actor_role IN ('moderator', 'administrator')
  ),
  ADD CONSTRAINT moderation_actions_actor_context_check CHECK (
    actor_context IN ('staff_legacy', 'infrastructure_owner', 'system_automation')
  ),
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
      'defer',
      'redact_image',
      'approve_redacted_photo',
      'withdraw_public_photo',
      'dismiss_abuse_flag',
      'confirm_abuse',
      'escalate_review',
      'adjust_reputation',
      'grant_role',
      'revoke_role',
      'emergency_hold',
      'emergency_archive',
      'emergency_reject',
      'emergency_restrict_user',
      'emergency_restore_user'
    )
  );

ALTER TABLE app_internal.reputation_events
  DROP CONSTRAINT IF EXISTS reputation_events_signal_type_check;
ALTER TABLE app_internal.reputation_events
  ADD CONSTRAINT reputation_events_signal_type_check CHECK (
    signal_type = ANY (
      ARRAY[
        'validated_report_evidence'::text,
        'useful_community_verification'::text,
        'verified_repair_claim'::text,
        'useful_repair_verification'::text,
        'moderator_confirmed_abuse'::text,
        'repeated_misleading_submission'::text,
        'verification_manipulation'::text,
        'manual_restoration'::text,
        'emergency_restriction'::text
      ]
    )
  );

-- ===========================================================================
-- 2. Configurable community consensus thresholds & contributor eligibility
-- ===========================================================================
CREATE TABLE IF NOT EXISTS app_internal.community_consensus_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id = true),
  config_version text NOT NULL DEFAULT 'p11b_v1',
  min_account_age_hours integer NOT NULL DEFAULT 48 CHECK (min_account_age_hours BETWEEN 1 AND 720),
  min_hazard_confirmations integer NOT NULL DEFAULT 2 CHECK (min_hazard_confirmations BETWEEN 2 AND 20),
  min_repair_confirmations integer NOT NULL DEFAULT 2 CHECK (min_repair_confirmations BETWEEN 2 AND 20),
  min_reopen_confirmations integer NOT NULL DEFAULT 2 CHECK (min_reopen_confirmations BETWEEN 1 AND 20),
  min_observation_separation_minutes integer NOT NULL DEFAULT 30 CHECK (min_observation_separation_minutes BETWEEN 1 AND 10080),
  stale_hazard_after_days integer NOT NULL DEFAULT 30 CHECK (stale_hazard_after_days BETWEEN 7 AND 365),
  active_reputation_min_score numeric(8, 2) NOT NULL DEFAULT 3.00,
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

INSERT INTO app_internal.community_consensus_config (id)
VALUES (true)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE app_internal.community_consensus_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_internal.community_consensus_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE app_internal.community_consensus_config TO service_role;

CREATE OR REPLACE FUNCTION app_internal.evaluate_contributor_eligibility(p_user_id uuid)
RETURNS TABLE (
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
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_au record;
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

  v_active := (v_au.deleted_at IS NULL AND (v_au.banned_until IS NULL OR v_au.banned_until <= v_now));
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

  -- Neutral contributors build contribution history automatically via valid distinct reports/evidence
  -- (>= 1.00 valid score or active state) without needing administrator approval.
  v_history_ok := (
    NOT v_has_unrestored_abuse
    AND (
      v_rep_state = 'active'
      OR v_rep_score >= 1.00
      OR coalesce(v_rep.verified_reports_count, 0) >= 1
      OR coalesce(v_rep.verified_repairs_count, 0) >= 1
    )
  );

  IF NOT v_active OR NOT v_verified THEN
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

REVOKE ALL ON FUNCTION app_internal.evaluate_contributor_eligibility(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.evaluate_contributor_eligibility(uuid) TO service_role;

-- Update automated reputation progression so neutral contributors become active through valid
-- distinct contributions without admin intervention, while abuse stays blocked.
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
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_rep
  FROM public.user_reputation ur
  WHERE ur.user_id = p_user_id
  FOR UPDATE;

  -- Idempotency guard for positive contribution credits on the same report/hazard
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

  UPDATE public.user_reputation
  SET
    reputation_score = v_new_score,
    reputation_state = v_new_state,
    verified_reports_count = verified_reports_count + CASE WHEN p_signal_type = 'validated_report_evidence' THEN 1 ELSE 0 END,
    verified_repairs_count = verified_repairs_count + CASE WHEN p_signal_type = 'verified_repair_claim' THEN 1 ELSE 0 END,
    last_recalculated_at = v_now,
    last_moderation_action_id = coalesce(p_related_moderation_action_id, last_moderation_action_id),
    updated_at = v_now
  WHERE public.user_reputation.user_id = p_user_id;

  RETURN QUERY SELECT p_user_id, v_new_score, v_new_state;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.record_reputation_signal(uuid, text, numeric, text, uuid, uuid, uuid, uuid) TO service_role;

-- ===========================================================================
-- 3. Verification photo slots, report_images links & worker queue generalization
-- ===========================================================================
ALTER TABLE public.hazard_reopening_requests
  ADD COLUMN IF NOT EXISTS supporting_image_id uuid NULL REFERENCES public.report_images(id) ON DELETE SET NULL;

ALTER TABLE public.report_images
  ADD COLUMN IF NOT EXISTS hazard_confirmation_id uuid NULL REFERENCES public.hazard_confirmations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reopening_request_id uuid NULL REFERENCES public.hazard_reopening_requests(id) ON DELETE RESTRICT;

ALTER TABLE public.report_images
  DROP CONSTRAINT IF EXISTS report_images_evidence_role_check,
  DROP CONSTRAINT IF EXISTS chk_report_images_parent_link;

ALTER TABLE public.report_images
  ADD CONSTRAINT report_images_evidence_role_check CHECK (
    evidence_role IN (
      'hazard_report',
      'hazard_confirmation',
      'repair_before',
      'repair_after',
      'repair_verification',
      'reopening_evidence'
    )
  ),
  ADD CONSTRAINT chk_report_images_parent_link CHECK (
    (report_id IS NOT NULL AND evidence_role = 'hazard_report' AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (repair_claim_id IS NOT NULL AND evidence_role IN ('repair_before', 'repair_after') AND report_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (repair_verification_id IS NOT NULL AND evidence_role = 'repair_verification' AND report_id IS NULL AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND reopening_request_id IS NULL)
    OR (hazard_confirmation_id IS NOT NULL AND evidence_role = 'hazard_confirmation' AND report_id IS NULL AND repair_claim_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (reopening_request_id IS NOT NULL AND evidence_role = 'reopening_evidence' AND report_id IS NULL AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL)
  );

-- Refresh report_images RLS for owners of confirmations & reopening evidence as well
DROP POLICY IF EXISTS report_images_select_own_report_or_staff ON public.report_images;
DROP POLICY IF EXISTS report_images_select_own ON public.report_images;
CREATE POLICY report_images_select_own
  ON public.report_images
  FOR SELECT
  TO authenticated
  USING (
    uploader_id = (SELECT auth.uid())
    OR EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.id = report_images.report_id AND hr.reporter_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1 FROM public.repair_claims rc
      WHERE rc.id = report_images.repair_claim_id AND rc.claimant_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1 FROM public.hazard_confirmations hc
      WHERE hc.id = report_images.hazard_confirmation_id AND hc.confirming_user_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1 FROM public.repair_verifications rv
      WHERE rv.id = report_images.repair_verification_id AND rv.verifier_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1 FROM public.hazard_reopening_requests rr
      WHERE rr.id = report_images.reopening_request_id AND rr.requester_id = (SELECT auth.uid())
    )
  );

CREATE TABLE IF NOT EXISTS app_internal.pending_verification_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  target_kind text NOT NULL CHECK (target_kind IN ('hazard_confirmation', 'repair_verification', 'reopening_request')),
  target_id uuid NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (timezone('utc', now()) + interval '20 minutes'),
  used_at timestamptz NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

ALTER TABLE app_internal.pending_verification_uploads ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_internal.pending_verification_uploads FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE app_internal.pending_verification_uploads TO service_role;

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

DROP POLICY IF EXISTS roadsense_draft_evidence_delete ON storage.objects;
CREATE POLICY roadsense_draft_evidence_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'private-evidence-originals'
    AND (storage.foldername(name))[1] = (SELECT auth.uid()::text)
    AND (
      (
        array_length(storage.foldername(name), 1) = 2
        AND EXISTS (
          SELECT 1
          FROM public.hazard_reports hr
          WHERE hr.id::text = (storage.foldername(name))[2]
            AND hr.reporter_id = (SELECT auth.uid())
            AND hr.submission_state = 'draft_pending_evidence'
        )
      )
      OR (
        array_length(storage.foldername(name), 1) = 3
        AND (storage.foldername(name))[2] = 'repair-claims'
        AND EXISTS (
          SELECT 1
          FROM public.repair_claims rc
          WHERE rc.id::text = (storage.foldername(name))[3]
            AND rc.claimant_id = (SELECT auth.uid())
            AND rc.submission_state = 'draft_pending_evidence'
        )
      )
      OR (
        array_length(storage.foldername(name), 1) = 3
        AND (storage.foldername(name))[2] = 'verification-evidence'
        AND EXISTS (
          SELECT 1
          FROM app_internal.pending_verification_uploads pvu
          WHERE pvu.id::text = (storage.foldername(name))[3]
            AND pvu.user_id = (SELECT auth.uid())
            AND pvu.used_at IS NULL
        )
      )
    )
  );

-- Prepare a bounded private storage upload slot for confirmation, repair verification, or reopening evidence.
CREATE OR REPLACE FUNCTION public.begin_verification_evidence_upload(
  p_target_kind text,
  p_target_id uuid
)
RETURNS TABLE (
  upload_id uuid,
  storage_bucket text,
  storage_object_prefix text,
  expires_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_elig record;
  v_hazard public.hazards%ROWTYPE;
  v_claim public.repair_claims%ROWTYPE;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_open_slots integer := 0;
  v_slot_id uuid;
  v_exp timestamptz := v_now + interval '20 minutes';
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to attach supporting evidence.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_target_kind NOT IN ('hazard_confirmation', 'repair_verification', 'reopening_request') OR p_target_id IS NULL THEN
    RAISE EXCEPTION 'Valid target kind and identifier are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);
  IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
    RAISE EXCEPTION 'Confirmed active account is required to attach verification evidence.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_elig.is_not_restricted THEN
    RAISE EXCEPTION 'Account is temporarily restricted from uploading verification evidence.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_target_kind IN ('hazard_confirmation', 'reopening_request') THEN
    SELECT * INTO v_hazard
    FROM public.hazards h
    WHERE h.id = p_target_id
      AND h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Published hazard not found for verification upload.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
    FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;
  ELSE
    SELECT * INTO v_claim
    FROM public.repair_claims rc
    WHERE rc.id = p_target_id AND rc.submission_state = 'submitted';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Submitted repair claim not found for verification upload.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    IF v_claim.claimant_id = v_user_id THEN
      RAISE EXCEPTION 'Claimants cannot verify their own repair claim.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id;
    SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
    FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true
  ) INTO v_allowlisted;

  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Evidence uploads are currently restricted to approved pilot accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  DELETE FROM app_internal.pending_verification_uploads pvu
  WHERE pvu.user_id = v_user_id AND pvu.used_at IS NULL AND pvu.expires_at <= v_now;

  SELECT count(*)::integer INTO v_open_slots
  FROM app_internal.pending_verification_uploads pvu
  WHERE pvu.user_id = v_user_id AND pvu.used_at IS NULL AND pvu.expires_at > v_now;

  IF v_open_slots >= 5 THEN
    RAISE EXCEPTION 'Too many pending verification evidence uploads active. Complete or wait for expiry.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO app_internal.pending_verification_uploads (user_id, target_kind, target_id, expires_at)
  VALUES (v_user_id, p_target_kind, p_target_id, v_exp)
  RETURNING id INTO v_slot_id;

  RETURN QUERY SELECT
    v_slot_id,
    'private-evidence-originals'::text,
    v_user_id::text || '/verification-evidence/' || v_slot_id::text,
    v_exp;
END;
$$;

REVOKE ALL ON FUNCTION public.begin_verification_evidence_upload(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.begin_verification_evidence_upload(text, uuid) TO authenticated;

-- Extend worker queue for confirmation, repair verification, and reopening evidence jobs
ALTER TABLE app_internal.evidence_processing_jobs
  ADD COLUMN IF NOT EXISTS hazard_confirmation_id uuid NULL REFERENCES public.hazard_confirmations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS repair_verification_id uuid NULL REFERENCES public.repair_verifications(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS reopening_request_id uuid NULL REFERENCES public.hazard_reopening_requests(id) ON DELETE RESTRICT;

ALTER TABLE app_internal.evidence_processing_jobs
  DROP CONSTRAINT IF EXISTS evidence_processing_jobs_job_kind_check,
  DROP CONSTRAINT IF EXISTS chk_epj_parent_target;

ALTER TABLE app_internal.evidence_processing_jobs
  ADD CONSTRAINT evidence_processing_jobs_job_kind_check CHECK (
    job_kind IN (
      'hazard_report',
      'repair_evidence',
      'confirmation_evidence',
      'repair_verification_evidence',
      'reopening_evidence'
    )
  ),
  ADD CONSTRAINT chk_epj_parent_target CHECK (
    (job_kind = 'hazard_report' AND report_id IS NOT NULL AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (job_kind = 'repair_evidence' AND repair_claim_id IS NOT NULL AND report_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (job_kind = 'confirmation_evidence' AND hazard_confirmation_id IS NOT NULL AND report_id IS NULL AND repair_claim_id IS NULL AND repair_verification_id IS NULL AND reopening_request_id IS NULL)
    OR (job_kind = 'repair_verification_evidence' AND repair_verification_id IS NOT NULL AND report_id IS NULL AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND reopening_request_id IS NULL)
    OR (job_kind = 'reopening_evidence' AND reopening_request_id IS NOT NULL AND report_id IS NULL AND repair_claim_id IS NULL AND hazard_confirmation_id IS NULL AND repair_verification_id IS NULL)
  );

-- ===========================================================================
-- 4. Lifecycle matrix update + automated consensus & stale hazard engines
-- ===========================================================================
CREATE OR REPLACE FUNCTION app_internal.is_valid_hazard_lifecycle_transition(
  p_from public.hazard_lifecycle_status,
  p_to public.hazard_lifecycle_status
)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE p_from
    WHEN 'reported'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'reported'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'verified_active'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'verified_active'::public.hazard_lifecycle_status,
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'stale'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'stale'::public.hazard_lifecycle_status,
      'reported'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'reopened'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'reopened'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'repair_reported'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'repair_reported'::public.hazard_lifecycle_status,
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_verified'::public.hazard_lifecycle_status,
      'reported'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'reopened'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'awaiting_verification'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'awaiting_verification'::public.hazard_lifecycle_status,
      'repair_verified'::public.hazard_lifecycle_status,
      'reported'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'reopened'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'repair_verified'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'repair_verified'::public.hazard_lifecycle_status,
      'reopened'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'rejected'::public.hazard_lifecycle_status THEN p_to = 'rejected'::public.hazard_lifecycle_status
    ELSE false
  END;
$$;

-- Deterministic consensus recalculation for an active/disputed/reopened hazard.
-- Enforces: distinct contributors, >= 48h account age + contribution history, non-self confirmation,
-- fresh server_verified photo with unique SHA-256 & > 5 bit dhash_v2 separation,
-- >= 30 minute observation separation, and credible dispute blocking until reassessed.
CREATE OR REPLACE FUNCTION app_internal.recalculate_hazard_consensus(p_hazard_id uuid)
RETURNS public.hazards
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_dup app_internal.duplicate_detection_config%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_max_dispute_at timestamptz := NULL;
  v_dispute_count integer := 0;
  v_still_total integer := 0;
  v_counted_users uuid[] := ARRAY[]::uuid[];
  v_seen_shas text[] := ARRAY[]::text[];
  v_seen_hashes text[] := ARRAY[]::text[];
  v_prev_obs_at timestamptz;
  v_post_dispute_count integer := 0;
  v_cand record;
  v_elig record;
  v_is_dup_img boolean;
  v_sep_ok boolean;
  v_next_status public.hazard_lifecycle_status;
  v_next_conf text;
  v_uid uuid;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard identifier is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;
  SELECT * INTO v_dup FROM app_internal.duplicate_detection_config WHERE id = true;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard % not found for consensus recalculation.', p_hazard_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Exclude baseline hazard reporter cleanly without clock-window assumptions
  SELECT coalesce(array_agg(DISTINCT coalesce(ri.server_sha256_checksum, ri.sha256_checksum)), ARRAY[]::text[]),
         coalesce(array_agg(DISTINCT coalesce(ri.server_perceptual_hash, ri.perceptual_hash)) FILTER (WHERE coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ~ '^[0-9a-f]{16}$'), ARRAY[]::text[])
  INTO v_seen_shas, v_seen_hashes
  FROM (
    SELECT hr0.id
    FROM public.hazard_reports hr0
    WHERE hr0.hazard_id = p_hazard_id
      AND hr0.submission_state = 'submitted'
    ORDER BY hr0.submitted_at ASC NULLS LAST, hr0.created_at ASC
    LIMIT 1
  ) base_hr
  JOIN public.report_images ri ON ri.report_id = base_hr.id AND ri.evidence_role = 'hazard_report';

  -- Reset counted flags in current epoch before recomputing authoritatively
  UPDATE public.hazard_confirmations
  SET is_counted_independent = false
  WHERE hazard_id = p_hazard_id
    AND confirmation_epoch = v_hazard.current_confirmation_epoch
    AND is_counted_independent IS DISTINCT FROM false;

  -- Check eligible conflicting disputes in current epoch
  FOR v_cand IN
    SELECT hc.*
    FROM public.hazard_confirmations hc
    WHERE hc.hazard_id = p_hazard_id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
      AND hc.confirmation_type = 'not_found_dispute'::public.hazard_confirmation_type
    ORDER BY hc.observed_at ASC
  LOOP
    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.confirming_user_id);
    IF v_elig.is_eligible_for_consequential_vote THEN
      v_dispute_count := v_dispute_count + 1;
      IF v_max_dispute_at IS NULL OR v_cand.observed_at > v_max_dispute_at THEN
        v_max_dispute_at := v_cand.observed_at;
      END IF;
    END IF;
  END LOOP;

  SELECT count(*) FILTER (WHERE hc.confirmation_type <> 'not_found_dispute')::integer
  INTO v_still_total
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id
    AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch;

  v_prev_obs_at := v_hazard.first_observed_at;

  -- Evaluate supporting confirmations (ordered chronologically) for independent consensus eligibility
  FOR v_cand IN
    SELECT
      hc.id AS conf_id,
      hc.confirming_user_id AS uid,
      hc.observed_at AS obs_at,
      ri.id AS img_id,
      coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS img_sha,
      coalesce(ri.server_perceptual_hash, ri.perceptual_hash) AS img_dhash,
      ri.validation_status AS img_val,
      ri.fingerprint_trust_state AS img_trust
    FROM public.hazard_confirmations hc
    LEFT JOIN public.report_images ri ON ri.id = hc.supporting_image_id
    WHERE hc.hazard_id = p_hazard_id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
      AND hc.confirmation_type <> 'not_found_dispute'::public.hazard_confirmation_type
    ORDER BY hc.observed_at ASC
  LOOP
    IF v_cand.uid IS NULL OR v_cand.uid = ANY(v_counted_users) THEN
      CONTINUE;
    END IF;

    -- Exclude users with any submitted report linked to this hazard (matches trigger integrity check;
    -- independent linked reports are counted cleanly once in the linked-reports loop below)
    IF EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.hazard_id = p_hazard_id
        AND hr.reporter_id = v_cand.uid
        AND hr.submission_state = 'submitted'
    ) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.uid);
    IF NOT v_elig.is_eligible_for_consequential_vote THEN
      CONTINUE;
    END IF;

    -- Fresh supporting photographic evidence must be server-verified & distinct from prior hazard photos
    IF v_cand.img_id IS NULL
       OR v_cand.img_val <> 'validated'::public.image_validation_status
       OR v_cand.img_trust <> 'server_verified' THEN
      CONTINUE;
    END IF;

    v_is_dup_img := (v_cand.img_sha = ANY(v_seen_shas));
    IF NOT v_is_dup_img AND v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1 FROM unnest(v_seen_hashes) AS h
        WHERE app_internal.hex64_hamming_distance(h, v_cand.img_dhash) <= coalesce(v_dup.max_dhash_reuse_bits, 5)
      ) INTO v_is_dup_img;
    END IF;
    IF v_is_dup_img THEN
      CONTINUE;
    END IF;

    -- Time separation between initial hazard (or last counted observation) and this confirmation
    v_sep_ok := (v_cand.obs_at >= (v_prev_obs_at + make_interval(mins => v_cfg.min_observation_separation_minutes)));
    IF NOT v_sep_ok THEN
      CONTINUE;
    END IF;

    UPDATE public.hazard_confirmations
    SET is_counted_independent = true
    WHERE id = v_cand.conf_id;

    v_counted_users := array_append(v_counted_users, v_cand.uid);
    v_seen_shas := array_append(v_seen_shas, v_cand.img_sha);
    IF v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      v_seen_hashes := array_append(v_seen_hashes, v_cand.img_dhash);
    END IF;
    v_prev_obs_at := v_cand.obs_at;

    IF v_max_dispute_at IS NOT NULL AND v_cand.obs_at > v_max_dispute_at THEN
      v_post_dispute_count := v_post_dispute_count + 1;
    END IF;
  END LOOP;

  -- Also allow independent validated duplicate reports auto-linked to this hazard from distinct
  -- eligible contributors (>= 30m separated, distinct server_verified photo) without inflating same user twice.
  FOR v_cand IN
    SELECT
      hr.reporter_id AS uid,
      hr.submitted_at AS obs_at,
      coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS img_sha,
      coalesce(ri.server_perceptual_hash, ri.perceptual_hash) AS img_dhash
    FROM public.hazard_reports hr
    JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
    WHERE hr.hazard_id = p_hazard_id
      AND hr.submission_state = 'submitted'
      AND hr.moderation_state = 'published'::public.moderation_publication_status
      AND hr.evidence_assessment_status = 'evidence_validated'
      AND ri.validation_status = 'validated'::public.image_validation_status
      AND ri.fingerprint_trust_state = 'server_verified'
      AND hr.id <> (
        SELECT base_hr.id
        FROM public.hazard_reports base_hr
        WHERE base_hr.hazard_id = p_hazard_id
          AND base_hr.submission_state = 'submitted'
        ORDER BY base_hr.submitted_at ASC NULLS LAST, base_hr.created_at ASC
        LIMIT 1
      )
    ORDER BY hr.submitted_at ASC
  LOOP
    IF v_cand.uid IS NULL OR v_cand.uid = ANY(v_counted_users) THEN
      CONTINUE;
    END IF;

    IF EXISTS (
      SELECT 1 FROM (
        SELECT hr0.reporter_id
        FROM public.hazard_reports hr0
        WHERE hr0.hazard_id = p_hazard_id
          AND hr0.submission_state = 'submitted'
        ORDER BY hr0.submitted_at ASC NULLS LAST, hr0.created_at ASC
        LIMIT 1
      ) orig
      WHERE orig.reporter_id = v_cand.uid
    ) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.uid);
    IF NOT v_elig.is_eligible_for_consequential_vote THEN
      CONTINUE;
    END IF;

    v_is_dup_img := (v_cand.img_sha = ANY(v_seen_shas));
    IF NOT v_is_dup_img AND v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1 FROM unnest(v_seen_hashes) AS h
        WHERE app_internal.hex64_hamming_distance(h, v_cand.img_dhash) <= coalesce(v_dup.max_dhash_reuse_bits, 5)
      ) INTO v_is_dup_img;
    END IF;
    IF v_is_dup_img THEN
      CONTINUE;
    END IF;

    v_sep_ok := (v_cand.obs_at >= (v_prev_obs_at + make_interval(mins => v_cfg.min_observation_separation_minutes)));
    IF NOT v_sep_ok THEN
      CONTINUE;
    END IF;

    v_counted_users := array_append(v_counted_users, v_cand.uid);
    v_seen_shas := array_append(v_seen_shas, v_cand.img_sha);
    IF v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      v_seen_hashes := array_append(v_seen_hashes, v_cand.img_dhash);
    END IF;
    v_prev_obs_at := v_cand.obs_at;

    IF v_max_dispute_at IS NOT NULL AND v_cand.obs_at > v_max_dispute_at THEN
      v_post_dispute_count := v_post_dispute_count + 1;
    END IF;
  END LOOP;

  -- Determine resulting status without overwriting repair_verified/rejected or active repair_reported
  v_next_status := v_hazard.lifecycle_status;
  v_next_conf := CASE
    WHEN v_dispute_count > 0 AND v_post_dispute_count < v_cfg.min_hazard_confirmations THEN 'unassessed'
    WHEN coalesce(array_length(v_counted_users, 1), 0) >= v_cfg.min_hazard_confirmations THEN 'verified'
    WHEN coalesce(array_length(v_counted_users, 1), 0) > 0 THEN 'preliminary'
    ELSE 'unassessed'
  END;

  UPDATE public.hazards
  SET
    independent_confirmation_count = coalesce(array_length(v_counted_users, 1), 0),
    confidence_status = v_next_conf,
    updated_at = v_now
  WHERE id = p_hazard_id
  RETURNING * INTO v_hazard;

  IF v_hazard.moderation_status = 'published'::public.moderation_publication_status
     AND v_hazard.lifecycle_status IN (
       'reported'::public.hazard_lifecycle_status,
       'verified_active'::public.hazard_lifecycle_status,
       'reopened'::public.hazard_lifecycle_status,
       'awaiting_verification'::public.hazard_lifecycle_status,
       'stale'::public.hazard_lifecycle_status
     ) THEN
    IF v_dispute_count > 0 AND v_post_dispute_count < v_cfg.min_hazard_confirmations THEN
      IF v_hazard.lifecycle_status <> 'awaiting_verification'::public.hazard_lifecycle_status THEN
        v_hazard := app_internal.transition_hazard_lifecycle(
          p_hazard_id,
          'awaiting_verification'::public.hazard_lifecycle_status,
          'status_changed'::public.hazard_event_type,
          'system',
          NULL,
          NULL,
          NULL,
          'disputed_by_credible_community_feedback'
        );
      END IF;
    ELSIF coalesce(array_length(v_counted_users, 1), 0) >= v_cfg.min_hazard_confirmations
          AND (v_max_dispute_at IS NULL OR v_post_dispute_count >= v_cfg.min_hazard_confirmations) THEN
      IF v_hazard.lifecycle_status <> 'verified_active'::public.hazard_lifecycle_status THEN
        v_hazard := app_internal.transition_hazard_lifecycle(
          p_hazard_id,
          'verified_active'::public.hazard_lifecycle_status,
          'hazard_verified'::public.hazard_event_type,
          'system',
          NULL,
          NULL,
          NULL,
          'community_confirmed_with_fresh_evidence'
        );

        FOREACH v_uid IN ARRAY v_counted_users LOOP
          PERFORM app_internal.record_reputation_signal(
            v_uid,
            'useful_community_verification',
            0.50,
            'Contributed independent fresh evidence toward community hazard confirmation.',
            NULL,
            p_hazard_id,
            NULL,
            v_uid
          );
        END LOOP;
      END IF;
    ELSIF v_hazard.lifecycle_status = 'awaiting_verification'::public.hazard_lifecycle_status
          AND v_dispute_count = 0
          AND NOT EXISTS (
            SELECT 1 FROM public.repair_claims rc
            WHERE rc.hazard_id = p_hazard_id
              AND rc.submission_state = 'submitted'
              AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
          ) THEN
      v_hazard := app_internal.transition_hazard_lifecycle(
        p_hazard_id,
        'reported'::public.hazard_lifecycle_status,
        'status_changed'::public.hazard_event_type,
        'system',
        NULL,
        NULL,
        NULL,
        'dispute_cleared_reverted_unconfirmed'
      );
    END IF;
  END IF;

  RETURN v_hazard;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.recalculate_hazard_consensus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.recalculate_hazard_consensus(uuid) TO service_role;

-- Repair consensus recalculation:
-- Requires clean validated repair claim after-photo + 0 credible repair/hazard conflicts
-- + >= 2 distinct eligible independent verifiers (not claimant) with distinct server-verified
-- fresh supporting photos and >= 30 minute time separation before transitioning to repair_verified.
CREATE OR REPLACE FUNCTION app_internal.recalculate_repair_claim_consensus(p_repair_claim_id uuid)
RETURNS public.repair_claims
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_dup app_internal.duplicate_detection_config%ROWTYPE;
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_after public.report_images%ROWTYPE;
  v_seen_shas text[] := ARRAY[]::text[];
  v_seen_hashes text[] := ARRAY[]::text[];
  v_counted_verifiers uuid[] := ARRAY[]::uuid[];
  v_conflict_count integer := 0;
  v_open_hazard_dispute boolean := false;
  v_prev_obs_at timestamptz;
  v_cand record;
  v_elig record;
  v_is_dup_img boolean;
  v_next_state public.repair_claim_review_state;
  v_uid uuid;
BEGIN
  IF p_repair_claim_id IS NULL THEN
    RAISE EXCEPTION 'Repair claim ID is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;
  SELECT * INTO v_dup FROM app_internal.duplicate_detection_config WHERE id = true;

  SELECT * INTO v_claim FROM public.repair_claims rc WHERE rc.id = p_repair_claim_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim % not found.', p_repair_claim_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.submission_state <> 'submitted' OR v_claim.review_state IN ('verified', 'rejected') THEN
    RETURN v_claim;
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id FOR UPDATE;
  SELECT * INTO v_after FROM public.report_images ri WHERE ri.id = v_claim.after_image_id;

  IF v_after.id IS NOT NULL THEN
    v_seen_shas := array_append(v_seen_shas, coalesce(v_after.server_sha256_checksum, v_after.sha256_checksum));
    IF coalesce(v_after.server_perceptual_hash, v_after.perceptual_hash) ~ '^[0-9a-f]{16}$' THEN
      v_seen_hashes := array_append(v_seen_hashes, coalesce(v_after.server_perceptual_hash, v_after.perceptual_hash));
    END IF;
  END IF;

  -- Include hazard baseline images so old pre-repair photos cannot masquerade as repair verification
  SELECT coalesce(v_seen_shas || array_agg(DISTINCT coalesce(ri.server_sha256_checksum, ri.sha256_checksum)), v_seen_shas),
         coalesce(v_seen_hashes || array_agg(DISTINCT coalesce(ri.server_perceptual_hash, ri.perceptual_hash)) FILTER (WHERE coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ~ '^[0-9a-f]{16}$'), v_seen_hashes)
  INTO v_seen_shas, v_seen_hashes
  FROM public.hazard_reports hr
  JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
  WHERE hr.hazard_id = v_hazard.id AND hr.submission_state = 'submitted';

  SELECT EXISTS (
    SELECT 1
    FROM public.hazard_confirmations hc
    WHERE hc.hazard_id = v_hazard.id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
      AND hc.confirmation_type = 'not_found_dispute'::public.hazard_confirmation_type
  ) INTO v_open_hazard_dispute;

  -- Check eligible conflicting repair observations (still_damaged / incomplete_repair)
  FOR v_cand IN
    SELECT rv.*
    FROM public.repair_verifications rv
    WHERE rv.repair_claim_id = v_claim.id
      AND rv.verification_outcome IN ('incomplete_repair'::public.repair_verification_outcome, 'still_damaged'::public.repair_verification_outcome)
    ORDER BY rv.observed_at ASC
  LOOP
    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.verifier_id);
    IF v_elig.is_eligible_for_consequential_vote THEN
      v_conflict_count := v_conflict_count + 1;
    END IF;
  END LOOP;

  -- Evaluate supporting verifications with distinct fresh photos & time separation
  v_prev_obs_at := coalesce(v_claim.submitted_at, v_claim.created_at);

  FOR v_cand IN
    SELECT
      rv.verifier_id AS uid,
      rv.observed_at AS obs_at,
      ri.id AS img_id,
      coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS img_sha,
      coalesce(ri.server_perceptual_hash, ri.perceptual_hash) AS img_dhash,
      ri.validation_status AS img_val,
      ri.fingerprint_trust_state AS img_trust
    FROM public.repair_verifications rv
    LEFT JOIN public.report_images ri ON ri.id = rv.supporting_image_id
    WHERE rv.repair_claim_id = v_claim.id
      AND rv.verification_outcome = 'confirmed_repaired'::public.repair_verification_outcome
    ORDER BY rv.observed_at ASC
  LOOP
    IF v_cand.uid IS NULL OR v_cand.uid = v_claim.claimant_id OR v_cand.uid = ANY(v_counted_verifiers) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.uid);
    IF NOT v_elig.is_eligible_for_consequential_vote THEN
      CONTINUE;
    END IF;

    IF v_cand.img_id IS NULL
       OR v_cand.img_val <> 'validated'::public.image_validation_status
       OR v_cand.img_trust <> 'server_verified' THEN
      CONTINUE;
    END IF;

    v_is_dup_img := (v_cand.img_sha = ANY(v_seen_shas));
    IF NOT v_is_dup_img AND v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1 FROM unnest(v_seen_hashes) AS h
        WHERE app_internal.hex64_hamming_distance(h, v_cand.img_dhash) <= coalesce(v_dup.max_dhash_reuse_bits, 5)
      ) INTO v_is_dup_img;
    END IF;
    IF v_is_dup_img THEN
      CONTINUE;
    END IF;

    IF v_cand.obs_at < (v_prev_obs_at + make_interval(mins => v_cfg.min_observation_separation_minutes)) THEN
      CONTINUE;
    END IF;

    v_counted_verifiers := array_append(v_counted_verifiers, v_cand.uid);
    v_seen_shas := array_append(v_seen_shas, v_cand.img_sha);
    IF v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      v_seen_hashes := array_append(v_seen_hashes, v_cand.img_dhash);
    END IF;
    v_prev_obs_at := v_cand.obs_at;
  END LOOP;

  -- Enforce non-auto-resolving checks on conflicts, bad evidence, or reuse flags
  IF v_conflict_count > 0
     OR v_claim.evidence_assessment_status IN ('technically_invalid', 'processing_failed')
     OR 'possible_before_photo_reuse' = ANY(v_claim.evidence_assessment_reasons)
     OR 'fingerprint_mismatch' = ANY(v_claim.evidence_assessment_reasons)
     OR 'duplicate_evidence_reuse_detected' = ANY(v_claim.evidence_assessment_reasons)
     OR 'cross_hazard_near_identical_image' = ANY(v_claim.evidence_assessment_reasons)
     OR 'exif_metadata_present' = ANY(v_claim.evidence_assessment_reasons) THEN
    v_next_state := 'disputed'::public.repair_claim_review_state;

    UPDATE public.repair_claims
    SET review_state = v_next_state, updated_at = v_now
    WHERE id = v_claim.id
    RETURNING * INTO v_claim;

    IF v_hazard.lifecycle_status = 'repair_reported'::public.hazard_lifecycle_status THEN
      PERFORM app_internal.transition_hazard_lifecycle(
        v_hazard.id,
        'awaiting_verification'::public.hazard_lifecycle_status,
        'status_changed'::public.hazard_event_type,
        'system',
        NULL,
        NULL,
        v_claim.id,
        'repair_disputed_by_evidence_or_community'
      );
    END IF;
    RETURN v_claim;
  END IF;

  IF v_claim.evidence_assessment_status = 'evidence_validated'
     AND NOT v_open_hazard_dispute
     AND coalesce(array_length(v_counted_verifiers, 1), 0) >= v_cfg.min_repair_confirmations THEN
    UPDATE public.repair_claims
    SET
      review_state = 'verified'::public.repair_claim_review_state,
      decided_at = v_now,
      decision_reason = 'Community repair resolution threshold satisfied with distinct server-verified evidence.',
      updated_at = v_now
    WHERE id = v_claim.id
    RETURNING * INTO v_claim;

    PERFORM app_internal.transition_hazard_lifecycle(
      v_hazard.id,
      'repair_verified'::public.hazard_lifecycle_status,
      'repair_verified'::public.hazard_event_type,
      'system',
      NULL,
      NULL,
      v_claim.id,
      'community_resolved_repair_consensus'
    );

    IF v_claim.claimant_id IS NOT NULL THEN
      PERFORM app_internal.record_reputation_signal(
        v_claim.claimant_id,
        'verified_repair_claim',
        1.00,
        'Submitted repair claim confirmed by independent community evidence.',
        NULL,
        v_hazard.id,
        NULL,
        v_claim.claimant_id
      );
    END IF;

    FOREACH v_uid IN ARRAY v_counted_verifiers LOOP
      PERFORM app_internal.record_reputation_signal(
        v_uid,
        'useful_repair_verification',
        0.50,
        'Provided independent photo-backed repair verification toward community resolution.',
        NULL,
        v_hazard.id,
        NULL,
        v_uid
      );
    END LOOP;

    RETURN v_claim;
  END IF;

  -- Stay repair_reported (never hide hazard while pending)
  IF v_claim.review_state <> 'pending_verification'::public.repair_claim_review_state THEN
    UPDATE public.repair_claims
    SET review_state = 'pending_verification'::public.repair_claim_review_state, updated_at = v_now
    WHERE id = v_claim.id
    RETURNING * INTO v_claim;
  END IF;

  RETURN v_claim;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.recalculate_repair_claim_consensus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.recalculate_repair_claim_consensus(uuid) TO service_role;

-- Automated community reopening evaluation requiring fresh post-resolution recurrence photos + >= 2 supporters
CREATE OR REPLACE FUNCTION app_internal.evaluate_reopening_consensus(p_hazard_id uuid)
RETURNS public.hazards
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_dup app_internal.duplicate_detection_config%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_prior_shas text[] := ARRAY[]::text[];
  v_prior_hashes text[] := ARRAY[]::text[];
  v_counted_users uuid[] := ARRAY[]::uuid[];
  v_counted_req_ids uuid[] := ARRAY[]::uuid[];
  v_prev_obs_at timestamptz;
  v_cand record;
  v_elig record;
  v_is_dup boolean;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard ID is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;
  SELECT * INTO v_dup FROM app_internal.duplicate_detection_config WHERE id = true;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = p_hazard_id FOR UPDATE;
  IF NOT FOUND OR v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
    RETURN v_hazard;
  END IF;

  -- Seed ALL prior images created before resolution so pre-repair photos cannot reopen a resolved hazard
  SELECT coalesce(array_agg(DISTINCT coalesce(ri.server_sha256_checksum, ri.sha256_checksum)), ARRAY[]::text[]),
         coalesce(array_agg(DISTINCT coalesce(ri.server_perceptual_hash, ri.perceptual_hash)) FILTER (WHERE coalesce(ri.server_perceptual_hash, ri.perceptual_hash) ~ '^[0-9a-f]{16}$'), ARRAY[]::text[])
  INTO v_prior_shas, v_prior_hashes
  FROM public.report_images ri
  LEFT JOIN public.hazard_reports hr ON hr.id = ri.report_id
  LEFT JOIN public.repair_claims rc ON rc.id = ri.repair_claim_id
  WHERE coalesce(hr.hazard_id, rc.hazard_id) = p_hazard_id
    AND ri.created_at <= coalesce(v_hazard.resolved_at, v_now);

  v_prev_obs_at := coalesce(v_hazard.resolved_at, v_hazard.updated_at);

  FOR v_cand IN
    SELECT
      rr.id AS req_id,
      rr.requester_id AS uid,
      rr.created_at AS obs_at,
      ri.id AS img_id,
      coalesce(ri.server_sha256_checksum, ri.sha256_checksum) AS img_sha,
      coalesce(ri.server_perceptual_hash, ri.perceptual_hash) AS img_dhash,
      ri.validation_status AS img_val,
      ri.fingerprint_trust_state AS img_trust
    FROM public.hazard_reopening_requests rr
    LEFT JOIN public.hazard_reports ev_hr ON ev_hr.id = rr.evidence_report_id
    LEFT JOIN public.report_images ri ON (
      ri.id = rr.supporting_image_id
      OR (ev_hr.id IS NOT NULL AND ri.report_id = ev_hr.id AND ri.evidence_role = 'hazard_report')
    )
    WHERE rr.hazard_id = p_hazard_id
      AND rr.review_state = 'pending_review'
      AND rr.lifecycle_episode = v_hazard.current_lifecycle_episode
    ORDER BY rr.created_at ASC
  LOOP
    IF v_cand.uid IS NULL OR v_cand.uid = ANY(v_counted_users) THEN
      CONTINUE;
    END IF;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_cand.uid);
    IF NOT v_elig.is_eligible_for_consequential_vote THEN
      CONTINUE;
    END IF;

    IF v_cand.img_id IS NULL
       OR v_cand.img_val <> 'validated'::public.image_validation_status
       OR v_cand.img_trust <> 'server_verified' THEN
      CONTINUE;
    END IF;

    v_is_dup := (v_cand.img_sha = ANY(v_prior_shas));
    IF NOT v_is_dup AND v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      SELECT EXISTS (
        SELECT 1 FROM unnest(v_prior_hashes) AS h
        WHERE app_internal.hex64_hamming_distance(h, v_cand.img_dhash) <= coalesce(v_dup.max_dhash_reuse_bits, 5)
      ) INTO v_is_dup;
    END IF;
    IF v_is_dup THEN
      CONTINUE;
    END IF;

    IF v_cand.obs_at < (v_prev_obs_at + make_interval(mins => v_cfg.min_observation_separation_minutes)) THEN
      CONTINUE;
    END IF;

    v_counted_users := array_append(v_counted_users, v_cand.uid);
    v_counted_req_ids := array_append(v_counted_req_ids, v_cand.req_id);
    v_prior_shas := array_append(v_prior_shas, v_cand.img_sha);
    IF v_cand.img_dhash ~ '^[0-9a-f]{16}$' THEN
      v_prior_hashes := array_append(v_prior_hashes, v_cand.img_dhash);
    END IF;
    v_prev_obs_at := v_cand.obs_at;
  END LOOP;

  IF coalesce(array_length(v_counted_users, 1), 0) >= v_cfg.min_reopen_confirmations THEN
    UPDATE public.hazard_reopening_requests
    SET
      review_state = 'approved',
      decided_at = v_now,
      decision_reason = 'Reopening threshold met with fresh post-resolution evidence and independent community support.',
      updated_at = v_now
    WHERE id = ANY(v_counted_req_ids);

    v_hazard := app_internal.transition_hazard_lifecycle(
      p_hazard_id,
      'reopened'::public.hazard_lifecycle_status,
      'hazard_reopened'::public.hazard_event_type,
      'system',
      NULL,
      NULL,
      NULL,
      'community_reopened_with_fresh_evidence'
    );
  END IF;

  RETURN v_hazard;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.evaluate_reopening_consensus(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.evaluate_reopening_consensus(uuid) TO service_role;

-- Scheduled stale-hazard detector: transitions old inactive hazards to 'stale' without ever resolving them
CREATE OR REPLACE FUNCTION app_internal.mark_stale_hazards()
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_row record;
  v_count integer := 0;
BEGIN
  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;

  FOR v_row IN
    SELECT h.id
    FROM public.hazards h
    WHERE h.moderation_status = 'published'::public.moderation_publication_status
      AND h.lifecycle_status IN (
        'reported'::public.hazard_lifecycle_status,
        'verified_active'::public.hazard_lifecycle_status,
        'reopened'::public.hazard_lifecycle_status,
        'awaiting_verification'::public.hazard_lifecycle_status
      )
      AND h.last_observed_at < (v_now - make_interval(days => v_cfg.stale_hazard_after_days))
      AND NOT EXISTS (
        SELECT 1 FROM public.repair_claims rc
        WHERE rc.hazard_id = h.id
          AND rc.submission_state = 'submitted'
          AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
      )
    FOR UPDATE OF h SKIP LOCKED
  LOOP
    PERFORM app_internal.transition_hazard_lifecycle(
      v_row.id,
      'stale'::public.hazard_lifecycle_status,
      'status_changed'::public.hazard_event_type,
      'system',
      NULL,
      NULL,
      NULL,
      'auto_marked_stale_no_recent_observations'
    );
    v_count := v_count + 1;
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.mark_stale_hazards() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.mark_stale_hazards() TO service_role;

DO $$
DECLARE
  v_job_id bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    SELECT jobid INTO v_job_id FROM cron.job WHERE jobname = 'roadsense-stale-hazards-daily';
    IF v_job_id IS NOT NULL THEN
      PERFORM cron.unschedule(v_job_id);
    END IF;
    PERFORM cron.schedule(
      'roadsense-stale-hazards-daily',
      '17 2 * * *',
      'SELECT app_internal.mark_stale_hazards();'
    );
  END IF;
END;
$$;

-- ===========================================================================
-- 5. Worker completion, fingerprint trust, assessment & automated publication
-- ===========================================================================
DROP FUNCTION IF EXISTS app_internal.record_server_verified_fingerprints(uuid, text, text, boolean);
CREATE OR REPLACE FUNCTION app_internal.record_server_verified_fingerprints(
  p_report_id uuid,
  p_server_sha256 text,
  p_server_perceptual_hash text,
  p_re_evaluate boolean DEFAULT true,
  p_dhash_algorithm text DEFAULT 'dhash_v2'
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
  v_algo text := lower(btrim(coalesce(p_dhash_algorithm, 'dhash_v2')));
  v_trust text;
  v_eval record;
BEGIN
  IF v_sha !~ '^[0-9a-f]{64}$' OR v_dhash !~ '^[0-9a-f]{16}$' OR v_algo NOT IN ('dhash_v1', 'dhash_v2') THEN
    RAISE EXCEPTION 'Valid SHA-256 (64 hex), dHash (16 hex), and dhash algorithm are required.'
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

  IF v_img.sha256_checksum <> v_sha THEN
    v_trust := 'mismatch_flagged';
  ELSIF v_img.perceptual_hash IS NOT NULL
        AND coalesce(v_img.perceptual_hash_algorithm, v_algo) = v_algo
        AND app_internal.hex64_hamming_distance(v_img.perceptual_hash, v_dhash) > 2 THEN
    v_trust := 'mismatch_flagged';
  ELSE
    v_trust := 'server_verified';
  END IF;

  UPDATE public.report_images
  SET
    server_sha256_checksum = v_sha,
    server_perceptual_hash = v_dhash,
    perceptual_hash = CASE
      WHEN perceptual_hash_algorithm IS NULL OR perceptual_hash_algorithm = v_algo THEN coalesce(perceptual_hash, v_dhash)
      ELSE v_dhash
    END,
    perceptual_hash_algorithm = v_algo,
    fingerprint_trust_state = v_trust,
    fingerprint_verified_at = v_now,
    updated_at = v_now
  WHERE id = v_img.id;

  IF p_re_evaluate THEN
    SELECT * INTO v_eval FROM app_internal.evaluate_report_duplicate_matching(p_report_id);
    RETURN QUERY SELECT p_report_id, v_trust, v_eval.matching_status, v_eval.decision, v_eval.assigned_hazard_id;
    RETURN;
  END IF;

  RETURN QUERY
  SELECT p_report_id, v_trust, hr.matching_status, 'not_evaluated'::text, hr.hazard_id
  FROM public.hazard_reports hr
  WHERE hr.id = p_report_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.record_server_verified_fingerprints(uuid, text, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.record_server_verified_fingerprints(uuid, text, text, boolean, text) TO service_role;

-- Update repair comparison so before-photo reuse, mismatch, or invalid files stay disputed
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
  v_after_algo text := 'dhash_v2';
  v_before_sha text := NULL;
  v_before_dhash text := NULL;
  v_before_algo text := 'dhash_v2';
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
    v_after_algo := coalesce(v_after.perceptual_hash_algorithm, 'dhash_v2');

    IF coalesce(v_after.exif_metadata_detected, false) THEN v_reasons := array_append(v_reasons, 'exif_metadata_present'); END IF;
    IF coalesce(v_after.exif_gps_detected, false) THEN v_reasons := array_append(v_reasons, 'exif_gps_present'); END IF;
    IF v_after.server_decoded_width_px IS NOT NULL AND v_after.width_px IS NOT NULL
       AND (abs(v_after.server_decoded_width_px - v_after.width_px) > 2 OR abs(v_after.server_decoded_height_px - v_after.height_px) > 2) THEN
      v_reasons := array_append(v_reasons, 'client_dimensions_mismatch');
    END IF;

    IF v_has_before THEN
      v_before_sha := coalesce(v_before.server_sha256_checksum, v_before.sha256_checksum);
      v_before_dhash := coalesce(v_before.server_perceptual_hash, v_before.perceptual_hash);
      v_before_algo := coalesce(v_before.perceptual_hash_algorithm, 'dhash_v2');

      IF v_before_algo = v_after_algo AND v_before_dhash ~ '^[0-9a-f]{16}$' AND v_after_dhash ~ '^[0-9a-f]{16}$' THEN
        v_before_after_dist := app_internal.hex64_hamming_distance(v_before_dhash, v_after_dhash);
      END IF;

      IF (v_before_sha IS NOT NULL AND v_after_sha = v_before_sha)
         OR (v_before_after_dist IS NOT NULL AND v_before_after_dist <= 5) THEN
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
          AND coalesce(other_ri.perceptual_hash_algorithm, 'dhash_v2') = v_after_algo
          AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_after_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_after_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_after_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_after_dhash, 13, 4)
          )
          AND app_internal.hex64_hamming_distance(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), v_after_dhash) <= 5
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
    updated_at = v_now
  WHERE id = v_claim.id;

  IF v_needs_mod AND v_claim.submission_state = 'submitted' THEN
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type, v_claim.id, NULL, v_claim.hazard_id,
      v_mod_prio, v_reasons, 'Repair evidence flagged by automated verification checks.', v_claim.evidence_processing_status::text
    );
  END IF;

  PERFORM app_internal.recalculate_repair_claim_consensus(v_claim.id);

  RETURN QUERY SELECT v_claim.id, v_status, v_reasons, v_needs_mod;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) TO service_role;

-- Claim worker jobs cleanly across all 5 evidence job kinds
DROP FUNCTION IF EXISTS public.worker_claim_evidence_jobs(text, integer, integer);
DROP FUNCTION IF EXISTS app_internal.claim_evidence_processing_jobs(text, integer, integer);

CREATE OR REPLACE FUNCTION app_internal.claim_evidence_processing_jobs(
  p_worker_id text,
  p_limit integer DEFAULT 1,
  p_lease_seconds integer DEFAULT 90
)
RETURNS TABLE (
  job_id uuid,
  lease_token uuid,
  attempt_count integer,
  max_attempts integer,
  report_id uuid,
  repair_claim_id uuid,
  job_kind text,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  expected_mime_type text,
  expected_file_size_bytes bigint,
  expected_sha256 text,
  client_perceptual_hash text,
  client_width_px integer,
  client_height_px integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_lim integer := least(greatest(coalesce(p_limit, 1), 1), 3);
  v_lease integer := least(greatest(coalesce(p_lease_seconds, 90), 30), 300);
  v_worker text := left(btrim(coalesce(nullif(p_worker_id, ''), 'edge-worker')), 120);
  v_expired record;
  v_job record;
  v_new_lease uuid;
  v_delay_sec integer;
BEGIN
  FOR v_expired IN
    SELECT epj.*
    FROM app_internal.evidence_processing_jobs epj
    WHERE epj.status = 'processing'
      AND epj.lease_expires_at < v_now
    FOR UPDATE OF epj SKIP LOCKED
  LOOP
    IF v_expired.attempt_count >= v_expired.max_attempts THEN
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'failed',
        lease_token = NULL,
        lease_expires_at = NULL,
        completed_at = v_now,
        last_error_code = 'lease_expired_max_attempts',
        last_error_summary = 'Worker lease expired after reaching maximum retry attempts.',
        updated_at = v_now
      WHERE id = v_expired.id;

      IF v_expired.job_kind = 'repair_evidence' AND v_expired.repair_claim_id IS NOT NULL THEN
        UPDATE public.repair_claims
        SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_expired.repair_claim_id;
        PERFORM app_internal.compare_and_assess_repair_claim(v_expired.repair_claim_id);
      ELSIF v_expired.report_id IS NOT NULL THEN
        UPDATE public.hazard_reports
        SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_expired.report_id;
        PERFORM app_internal.assess_report_evidence(v_expired.report_id);
      END IF;
    ELSE
      v_delay_sec := least(1800, 30 * (2 ^ least(6, v_expired.attempt_count)));
      UPDATE app_internal.evidence_processing_jobs
      SET
        status = 'retry_pending',
        lease_token = NULL,
        lease_expires_at = NULL,
        next_attempt_at = v_now + make_interval(secs => v_delay_sec),
        last_error_code = 'worker_lease_expired',
        last_error_summary = 'Previous worker lease expired before completion; scheduled bounded retry.',
        updated_at = v_now
      WHERE id = v_expired.id;

      IF v_expired.job_kind = 'repair_evidence' AND v_expired.repair_claim_id IS NOT NULL THEN
        UPDATE public.repair_claims
        SET evidence_processing_status = 'pending'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_expired.repair_claim_id;
      ELSIF v_expired.report_id IS NOT NULL THEN
        UPDATE public.hazard_reports
        SET evidence_processing_status = 'pending'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_expired.report_id;
      END IF;
    END IF;
  END LOOP;

  FOR v_job IN
    SELECT
      epj.id AS j_id,
      epj.attempt_count AS j_attempts,
      epj.max_attempts AS j_max,
      epj.report_id AS j_report_id,
      epj.repair_claim_id AS j_claim_id,
      epj.job_kind AS j_kind,
      epj.image_id AS j_image_id,
      epj.storage_bucket AS j_bucket,
      epj.storage_object_path AS j_path,
      epj.expected_mime_type AS j_mime,
      epj.expected_file_size_bytes AS j_size,
      epj.expected_sha256 AS j_sha,
      ri.perceptual_hash AS r_dhash,
      ri.width_px AS r_width,
      ri.height_px AS r_height
    FROM app_internal.evidence_processing_jobs epj
    JOIN public.report_images ri ON ri.id = epj.image_id
    WHERE epj.status IN ('queued', 'retry_pending')
      AND epj.next_attempt_at <= v_now
      AND epj.attempt_count < epj.max_attempts
    ORDER BY epj.next_attempt_at ASC, epj.created_at ASC
    LIMIT v_lim
    FOR UPDATE OF epj SKIP LOCKED
  LOOP
    v_new_lease := gen_random_uuid();

    UPDATE app_internal.evidence_processing_jobs
    SET
      status = 'processing',
      attempt_count = v_job.j_attempts + 1,
      worker_id = v_worker,
      lease_token = v_new_lease,
      lease_expires_at = v_now + make_interval(secs => v_lease),
      started_at = coalesce(started_at, v_now),
      updated_at = v_now
    WHERE id = v_job.j_id;

    IF v_job.j_kind = 'repair_evidence' AND v_job.j_claim_id IS NOT NULL THEN
      UPDATE public.repair_claims
      SET evidence_processing_status = 'processing'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.j_claim_id;
    ELSIF v_job.j_kind = 'hazard_report' AND v_job.j_report_id IS NOT NULL THEN
      UPDATE public.hazard_reports
      SET evidence_processing_status = 'processing'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.j_report_id;
    END IF;

    RETURN QUERY SELECT
      v_job.j_id,
      v_new_lease,
      v_job.j_attempts + 1,
      v_job.j_max,
      v_job.j_report_id,
      v_job.j_claim_id,
      v_job.j_kind,
      v_job.j_image_id,
      v_job.j_bucket,
      v_job.j_path,
      v_job.j_mime,
      v_job.j_size,
      v_job.j_sha,
      v_job.r_dhash,
      v_job.r_width,
      v_job.r_height;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.worker_claim_evidence_jobs(
  p_worker_id text,
  p_limit integer DEFAULT 1,
  p_lease_seconds integer DEFAULT 90
)
RETURNS TABLE (
  job_id uuid,
  lease_token uuid,
  attempt_count integer,
  max_attempts integer,
  report_id uuid,
  repair_claim_id uuid,
  job_kind text,
  image_id uuid,
  storage_bucket text,
  storage_object_path text,
  expected_mime_type text,
  expected_file_size_bytes bigint,
  expected_sha256 text,
  client_perceptual_hash text,
  client_width_px integer,
  client_height_px integer
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
BEGIN
  IF current_user NOT IN ('postgres', 'service_role')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Worker RPC requires service_role authorization'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT * FROM app_internal.claim_evidence_processing_jobs(p_worker_id, p_limit, p_lease_seconds);
END;
$$;

REVOKE ALL ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) TO service_role;

-- Automated evidence job completion: enforces dhash_v2 everywhere, auto-publishes clean valid
-- hazard reports as 'reported' (Unconfirmed), holds suspicious/invalid reports private, and
-- recalculates hazard, repair claim, and reopening consensus cleanly.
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
  v_report public.hazard_reports%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_conf public.hazard_confirmations%ROWTYPE;
  v_rv public.repair_verifications%ROWTYPE;
  v_rr public.hazard_reopening_requests%ROWTYPE;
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
  v_rep_state text := 'neutral';
  v_can_auto_publish boolean := false;
BEGIN
  IF p_outcome NOT IN ('completed', 'invalid_evidence', 'transient_failure') THEN
    RAISE EXCEPTION 'Invalid processing outcome: %', p_outcome USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_job FROM app_internal.evidence_processing_jobs epj WHERE epj.id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Evidence processing job % not found.', p_job_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_job.status <> 'processing' OR v_job.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'Stale or mismatched processing lease for job %.', p_job_id USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF v_job.lease_expires_at IS NULL OR v_job.lease_expires_at < v_now THEN
    RAISE EXCEPTION 'Processing lease already expired for job %.', p_job_id USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_img FROM public.report_images ri WHERE ri.id = v_job.image_id FOR UPDATE;
  IF NOT FOUND OR v_img.storage_object_path IS DISTINCT FROM v_job.storage_object_path THEN
    RAISE EXCEPTION 'Image object version mismatch for job %.', p_job_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_outcome = 'completed' THEN
    IF v_sha !~ '^[0-9a-f]{64}$' OR v_dhash !~ '^[0-9a-f]{16}$' OR v_algo NOT IN ('dhash_v1', 'dhash_v2') THEN
      RAISE EXCEPTION 'Valid SHA-256 and dhash_v1/dhash_v2 fingerprints are required.' USING ERRCODE = 'invalid_parameter_value';
    END IF;

    UPDATE public.report_images
    SET
      validation_status = 'validated'::public.image_validation_status,
      exif_stripped = (NOT coalesce(p_exif_present, false)),
      privacy_status = (CASE WHEN coalesce(p_exif_present, false) THEN 'rejected_privacy' ELSE 'unprocessed' END)::public.image_privacy_status,
      server_byte_size = p_actual_byte_size,
      server_decoded_width_px = p_decoded_width,
      server_decoded_height_px = p_decoded_height,
      exif_metadata_detected = coalesce(p_exif_present, false),
      exif_gps_detected = coalesce(p_exif_gps_present, false),
      exif_orientation = p_exif_orientation,
      server_validation_notes = nullif(v_clean_err_msg, ''),
      updated_at = v_now
    WHERE id = v_img.id;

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

    IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
      UPDATE public.repair_claims
      SET evidence_processing_status = 'processed'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.repair_claim_id;

      SELECT * INTO v_repair_assess FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);

      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.repair_claim_id, v_trust, v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
      RETURN;
    END IF;

    IF v_job.job_kind = 'confirmation_evidence' AND v_job.hazard_confirmation_id IS NOT NULL THEN
      SELECT * INTO v_conf FROM public.hazard_confirmations hc WHERE hc.id = v_job.hazard_confirmation_id;
      IF FOUND AND v_conf.hazard_id IS NOT NULL THEN
        PERFORM app_internal.recalculate_hazard_consensus(v_conf.hazard_id);
      END IF;
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.hazard_confirmation_id, v_trust,
        CASE WHEN v_trust = 'server_verified' THEN 'evidence_validated' ELSE 'review_required' END::text,
        'confirmation_evidence'::text;
      RETURN;
    END IF;

    IF v_job.job_kind = 'repair_verification_evidence' AND v_job.repair_verification_id IS NOT NULL THEN
      SELECT * INTO v_rv FROM public.repair_verifications rv WHERE rv.id = v_job.repair_verification_id;
      IF FOUND AND v_rv.repair_claim_id IS NOT NULL THEN
        PERFORM app_internal.recalculate_repair_claim_consensus(v_rv.repair_claim_id);
      END IF;
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.repair_verification_id, v_trust,
        CASE WHEN v_trust = 'server_verified' THEN 'evidence_validated' ELSE 'review_required' END::text,
        'repair_verification_evidence'::text;
      RETURN;
    END IF;

    IF v_job.job_kind = 'reopening_evidence' AND v_job.reopening_request_id IS NOT NULL THEN
      SELECT * INTO v_rr FROM public.hazard_reopening_requests rr WHERE rr.id = v_job.reopening_request_id;
      IF FOUND AND v_rr.hazard_id IS NOT NULL THEN
        PERFORM app_internal.evaluate_reopening_consensus(v_rr.hazard_id);
      END IF;
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.reopening_request_id, v_trust,
        CASE WHEN v_trust = 'server_verified' THEN 'evidence_validated' ELSE 'review_required' END::text,
        'reopening_evidence'::text;
      RETURN;
    END IF;

    -- Hazard report job branch: match, assess, auto-publish clean valid reports as Unconfirmed ('reported')
    IF v_job.report_id IS NOT NULL THEN
      SELECT * INTO v_match_res FROM app_internal.evaluate_report_duplicate_matching(v_job.report_id);

      UPDATE public.hazard_reports
      SET evidence_processing_status = 'processed'::public.evidence_processing_status, updated_at = v_now
      WHERE id = v_job.report_id;

      SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);
      SELECT * INTO v_report FROM public.hazard_reports hr WHERE hr.id = v_job.report_id FOR UPDATE;

      IF v_report.reporter_id IS NOT NULL THEN
        SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
        FROM public.user_reputation ur WHERE ur.user_id = v_report.reporter_id;
      END IF;

      -- Automated hazard publication rule:
      -- Technically valid + server_verified + no serious abuse/mismatch/reuse/exif flags + unambiguous hazard candidate
      v_can_auto_publish := (
        v_report.submission_state = 'submitted'
        AND v_report.moderation_state = 'pending_review'::public.moderation_publication_status
        AND v_trust = 'server_verified'
        AND v_assess.evidence_assessment_status = 'evidence_validated'
        AND v_report.matching_status IN ('candidate_created', 'linked_existing')
        AND v_report.hazard_id IS NOT NULL
        AND v_rep_state <> 'restricted'
        AND NOT ('client_server_hash_mismatch' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('geographically_inconsistent_reuse' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('exact_photo_reuse' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('suspicious_submission_pattern' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('exif_metadata_present' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('client_dimensions_mismatch' = ANY(v_assess.evidence_assessment_reasons))
        AND NOT ('evidence_file_invalid' = ANY(v_assess.evidence_assessment_reasons))
      );

      IF v_can_auto_publish THEN
        UPDATE public.hazard_reports
        SET
          moderation_state = 'published'::public.moderation_publication_status,
          moderation_decided_at = v_now,
          updated_at = v_now
        WHERE id = v_report.id;

        SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_report.hazard_id FOR UPDATE;
        IF FOUND AND v_hazard.moderation_status = 'pending_review'::public.moderation_publication_status THEN
          UPDATE public.hazards
          SET moderation_status = 'published'::public.moderation_publication_status, updated_at = v_now
          WHERE id = v_hazard.id;

          INSERT INTO public.hazard_events (
            hazard_id, event_type, previous_lifecycle_status, new_lifecycle_status,
            actor_role_snapshot, related_report_id, summary_code, occurred_at
          )
          VALUES (
            v_hazard.id,
            'status_changed'::public.hazard_event_type,
            v_hazard.lifecycle_status,
            v_hazard.lifecycle_status,
            'system',
            v_report.id,
            'auto_published_unconfirmed_evidence_validated',
            v_now
          );
        END IF;

        IF v_report.reporter_id IS NOT NULL THEN
          PERFORM app_internal.record_reputation_signal(
            v_report.reporter_id,
            'validated_report_evidence',
            1.00,
            'Submitted technically valid hazard report with server-verified image evidence.',
            v_report.id,
            v_report.hazard_id,
            NULL,
            v_report.reporter_id
          );
        END IF;

        IF v_report.hazard_id IS NOT NULL THEN
          PERFORM app_internal.recalculate_hazard_consensus(v_report.hazard_id);
        END IF;

        -- Also check if this report backs any pending reopening request on a resolved hazard
        IF EXISTS (
          SELECT 1 FROM public.hazard_reopening_requests rr WHERE rr.evidence_report_id = v_report.id
        ) THEN
          PERFORM app_internal.evaluate_reopening_consensus(rr.hazard_id)
          FROM public.hazard_reopening_requests rr
          WHERE rr.evidence_report_id = v_report.id;
        END IF;
      END IF;

      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.report_id, v_trust, v_assess.evidence_assessment_status, coalesce(v_match_res.matching_status, 'pending_evaluation');
      RETURN;
    END IF;

    RETURN QUERY SELECT v_job.id, 'completed'::text, NULL::uuid, v_trust, 'evidence_validated'::text, 'not_applicable'::text;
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
      SELECT * INTO v_repair_assess FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.repair_claim_id, 'mismatch_flagged'::text, v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
      RETURN;
    ELSIF v_job.job_kind = 'confirmation_evidence' AND v_job.hazard_confirmation_id IS NOT NULL THEN
      SELECT * INTO v_conf FROM public.hazard_confirmations hc WHERE hc.id = v_job.hazard_confirmation_id;
      IF FOUND THEN PERFORM app_internal.recalculate_hazard_consensus(v_conf.hazard_id); END IF;
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.hazard_confirmation_id, 'mismatch_flagged'::text, 'technically_invalid'::text, 'confirmation_evidence'::text;
      RETURN;
    ELSIF v_job.job_kind = 'repair_verification_evidence' AND v_job.repair_verification_id IS NOT NULL THEN
      SELECT * INTO v_rv FROM public.repair_verifications rv WHERE rv.id = v_job.repair_verification_id;
      IF FOUND THEN PERFORM app_internal.recalculate_repair_claim_consensus(v_rv.repair_claim_id); END IF;
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.repair_verification_id, 'mismatch_flagged'::text, 'technically_invalid'::text, 'repair_verification_evidence'::text;
      RETURN;
    ELSIF v_job.job_kind = 'reopening_evidence' AND v_job.reopening_request_id IS NOT NULL THEN
      RETURN QUERY SELECT v_job.id, 'completed'::text, v_job.reopening_request_id, 'mismatch_flagged'::text, 'technically_invalid'::text, 'reopening_evidence'::text;
      RETURN;
    END IF;

    UPDATE public.hazard_reports
    SET evidence_processing_status = 'rejected'::public.evidence_processing_status, updated_at = v_now
    WHERE id = v_job.report_id;

    BEGIN
      PERFORM app_internal.evaluate_report_duplicate_matching(v_job.report_id);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;

    SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);
    RETURN QUERY
    SELECT v_job.id, 'completed'::text, v_job.report_id, 'mismatch_flagged'::text, v_assess.evidence_assessment_status, hr.matching_status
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
        completed_at = v_now,
        last_error_code = coalesce(nullif(v_clean_err_code, ''), 'max_retries_exhausted'),
        last_error_summary = coalesce(nullif(v_clean_err_msg, ''), 'Transient processing error persisted across maximum retry attempts.'),
        cpu_duration_ms = p_cpu_ms,
        wall_duration_ms = p_wall_ms,
        updated_at = v_now
      WHERE id = v_job.id;

      IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
        UPDATE public.repair_claims
        SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_job.repair_claim_id;
        SELECT * INTO v_repair_assess FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);
        RETURN QUERY SELECT v_job.id, 'failed'::text, v_job.repair_claim_id, v_img.fingerprint_trust_state, v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
        RETURN;
      ELSIF v_job.report_id IS NOT NULL THEN
        UPDATE public.hazard_reports
        SET evidence_processing_status = 'failed'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_job.report_id;
        SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);
        RETURN QUERY SELECT v_job.id, 'failed'::text, v_job.report_id, v_img.fingerprint_trust_state, v_assess.evidence_assessment_status, hr.matching_status FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
        RETURN;
      END IF;
      RETURN QUERY SELECT v_job.id, 'failed'::text, v_job.image_id, v_img.fingerprint_trust_state, 'processing_failed'::text, v_job.job_kind;
      RETURN;
    ELSE
      v_delay_sec := least(1800, 30 * (2 ^ least(6, v_job.attempt_count)));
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
        SELECT * INTO v_repair_assess FROM app_internal.compare_and_assess_repair_claim(v_job.repair_claim_id);
        RETURN QUERY SELECT v_job.id, 'retry_pending'::text, v_job.repair_claim_id, v_img.fingerprint_trust_state, v_repair_assess.evidence_assessment_status, 'repair_claim'::text;
        RETURN;
      ELSIF v_job.report_id IS NOT NULL THEN
        UPDATE public.hazard_reports
        SET evidence_processing_status = 'pending'::public.evidence_processing_status, updated_at = v_now
        WHERE id = v_job.report_id;
        SELECT * INTO v_assess FROM app_internal.assess_report_evidence(v_job.report_id);
        RETURN QUERY SELECT v_job.id, 'retry_pending'::text, v_job.report_id, v_img.fingerprint_trust_state, v_assess.evidence_assessment_status, hr.matching_status FROM public.hazard_reports hr WHERE hr.id = v_job.report_id;
        RETURN;
      END IF;
      RETURN QUERY SELECT v_job.id, 'retry_pending'::text, v_job.image_id, v_img.fingerprint_trust_state, 'pending_processing'::text, v_job.job_kind;
      RETURN;
    END IF;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.complete_evidence_processing_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) TO service_role;

-- Update public worker completion wrapper default algorithm cleanly to dhash_v2
CREATE OR REPLACE FUNCTION public.worker_complete_evidence_job(
  p_job_id uuid,
  p_lease_token uuid,
  p_outcome text,
  p_actual_byte_size bigint DEFAULT NULL,
  p_decoded_width integer DEFAULT NULL,
  p_decoded_height integer DEFAULT NULL,
  p_server_sha256 text DEFAULT NULL,
  p_server_dhash text DEFAULT NULL,
  p_dhash_algorithm text DEFAULT 'dhash_v2',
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
BEGIN
  IF current_user NOT IN ('postgres', 'service_role')
     AND coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'Worker RPC requires service_role authorization'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN QUERY
  SELECT *
  FROM app_internal.complete_evidence_processing_job(
    p_job_id,
    p_lease_token,
    p_outcome,
    p_actual_byte_size,
    p_decoded_width,
    p_decoded_height,
    p_server_sha256,
    p_server_dhash,
    p_dhash_algorithm,
    p_exif_present,
    p_exif_gps_present,
    p_exif_orientation,
    p_error_code,
    p_error_summary,
    p_cpu_ms,
    p_wall_ms
  );
END;
$$;

REVOKE ALL ON FUNCTION public.worker_complete_evidence_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_complete_evidence_job(uuid, uuid, text, bigint, integer, integer, text, text, text, boolean, boolean, integer, text, text, integer, integer) TO service_role;

-- ===========================================================================
-- 6. Citizen-only verification, repair consensus, and reopening RPCs
-- ===========================================================================
DROP FUNCTION IF EXISTS public.get_hazard_community_verification_summary(uuid);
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
  has_open_conflict boolean,
  required_confirmations integer,
  consequential_eligible boolean,
  consequential_block_reason text,
  has_my_supporting_photo boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_still integer := 0;
  v_dispute integer := 0;
  v_my_type public.hazard_confirmation_type := NULL;
  v_my_note text := NULL;
  v_my_updated timestamptz := NULL;
  v_my_photo boolean := false;
  v_is_reporter boolean := false;
  v_elig record;
  v_can boolean := false;
  v_reason text := 'unauthenticated';
  v_conseq boolean := false;
  v_conseq_reason text := 'unauthenticated';
  v_conflict boolean := false;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard identifier is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;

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

  v_conflict := (
    v_hazard.lifecycle_status = 'awaiting_verification'::public.hazard_lifecycle_status
    OR (v_dispute > 0 AND v_still > 0)
    OR v_dispute >= 2
  );

  IF v_user_id IS NOT NULL THEN
    SELECT hc.confirmation_type, hc.note, hc.updated_at, (hc.supporting_image_id IS NOT NULL)
    INTO v_my_type, v_my_note, v_my_updated, v_my_photo
    FROM public.hazard_confirmations hc
    WHERE hc.hazard_id = p_hazard_id
      AND hc.confirming_user_id = v_user_id
      AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
    LIMIT 1;

    SELECT EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.hazard_id = p_hazard_id
        AND hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
    ) INTO v_is_reporter;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);

    IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
      v_can := false; v_reason := 'account_unconfirmed';
      v_conseq := false; v_conseq_reason := 'account_unconfirmed';
    ELSIF NOT v_elig.is_not_restricted THEN
      v_can := false; v_reason := 'account_restricted';
      v_conseq := false; v_conseq_reason := 'account_restricted';
    ELSIF v_hazard.lifecycle_status IN ('repair_verified'::public.hazard_lifecycle_status, 'rejected'::public.hazard_lifecycle_status) THEN
      v_can := false; v_reason := 'hazard_closed';
      v_conseq := false; v_conseq_reason := 'hazard_closed';
    ELSE
      v_can := true;
      v_reason := CASE WHEN v_is_reporter THEN 'original_reporter_note_only' ELSE 'eligible' END;
      v_conseq := (NOT v_is_reporter) AND v_elig.is_eligible_for_consequential_vote;
      v_conseq_reason := CASE WHEN v_is_reporter THEN 'self_reporter' ELSE v_elig.block_reason END;
    END IF;
  END IF;

  RETURN QUERY SELECT
    p_hazard_id,
    coalesce(v_still, 0),
    coalesce(v_dispute, 0),
    v_hazard.independent_confirmation_count,
    CASE v_my_type
      WHEN 'not_found_dispute'::public.hazard_confirmation_type THEN 'incorrect_info'
      WHEN 'still_present'::public.hazard_confirmation_type THEN 'still_exists'
      WHEN 'severity_higher'::public.hazard_confirmation_type THEN 'still_exists'
      WHEN 'severity_lower'::public.hazard_confirmation_type THEN 'still_exists'
      ELSE NULL
    END,
    v_my_note,
    v_my_updated,
    v_is_reporter,
    v_can,
    v_reason,
    v_conflict,
    v_cfg.min_hazard_confirmations,
    v_conseq,
    v_conseq_reason,
    coalesce(v_my_photo, false);
END;
$$;

REVOKE ALL ON FUNCTION public.get_hazard_community_verification_summary(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hazard_community_verification_summary(uuid) TO anon, authenticated;

-- Helper: register a validated uploaded verification image slot for confirmation, repair_verification, or reopening
CREATE OR REPLACE FUNCTION app_internal.consume_verification_evidence_slot(
  p_user_id uuid,
  p_target_kind text,
  p_target_id uuid,
  p_evidence jsonb
)
RETURNS TABLE (
  upload_id uuid,
  storage_object_path text,
  mime_type text,
  file_size_bytes bigint,
  width_px integer,
  height_px integer,
  sha256_checksum text,
  perceptual_hash text,
  perceptual_hash_algorithm text,
  capture_source text
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, storage, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_slot app_internal.pending_verification_uploads%ROWTYPE;
  v_upload_id uuid;
  v_path text;
  v_mime text;
  v_width integer;
  v_height integer;
  v_sha text;
  v_dhash text;
  v_alg text;
  v_cap text;
  v_storage_obj record;
  v_actual_bytes bigint;
  v_actual_mime text;
BEGIN
  BEGIN
    v_upload_id := (p_evidence->>'uploadId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    v_upload_id := NULL;
  END;

  v_path := btrim(coalesce(p_evidence->>'storageObjectPath', ''));
  v_mime := lower(btrim(coalesce(p_evidence->>'mimeType', '')));
  IF v_mime = 'image/jpg' THEN v_mime := 'image/jpeg'; END IF;
  v_width := coalesce((p_evidence->>'widthPx')::integer, 0);
  v_height := coalesce((p_evidence->>'heightPx')::integer, 0);
  v_sha := lower(btrim(coalesce(p_evidence->>'sha256Checksum', '')));
  v_dhash := lower(btrim(coalesce(p_evidence->>'perceptualHash', '')));
  v_alg := lower(btrim(coalesce(nullif(p_evidence->>'perceptualHashAlgorithm', ''), 'dhash_v2')));
  v_cap := lower(btrim(coalesce(nullif(p_evidence->>'captureSource', ''), 'camera_capture')));

  IF v_upload_id IS NULL OR v_path = '' THEN
    RAISE EXCEPTION 'Supporting evidence payload must include uploadId and storageObjectPath.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_sha !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid evidence SHA-256 checksum.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_dhash <> '' AND v_dhash !~ '^[0-9a-f]{16}$' THEN
    RAISE EXCEPTION 'Invalid evidence perceptual hash.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_alg NOT IN ('dhash_v1', 'dhash_v2') OR v_cap NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid perceptual hash algorithm or capture source.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_width < 64 OR v_height < 64 OR v_width > 6000 OR v_height > 6000 THEN
    RAISE EXCEPTION 'Evidence image dimensions or MIME type outside permitted bounds.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_slot
  FROM app_internal.pending_verification_uploads pvu
  WHERE pvu.id = v_upload_id
    AND pvu.user_id = p_user_id
    AND pvu.target_kind = p_target_kind
    AND pvu.target_id = p_target_id
    AND pvu.used_at IS NULL
    AND pvu.expires_at > v_now
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Verification upload slot is missing, expired, or already used.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_path NOT LIKE (p_user_id::text || '/verification-evidence/' || v_upload_id::text || '/%') THEN
    RAISE EXCEPTION 'Evidence object path does not match reserved upload prefix.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata INTO v_storage_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals'
    AND o.name = v_path
    AND coalesce(o.is_delete_marker, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded verification photograph was not found in private storage.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF (v_storage_obj.owner IS DISTINCT FROM p_user_id) AND (v_storage_obj.owner_id IS DISTINCT FROM p_user_id::text) THEN
    RAISE EXCEPTION 'Verification photograph ownership check failed.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION WHEN invalid_text_representation THEN v_actual_bytes := NULL;
  END;
  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > 1048576 THEN
    RAISE EXCEPTION 'Uploaded verification photograph violates the 1 MiB limit.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN v_actual_mime := 'image/jpeg'; END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Verification photograph MIME type mismatch in storage.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE app_internal.pending_verification_uploads
  SET used_at = v_now
  WHERE id = v_slot.id;

  RETURN QUERY SELECT
    v_slot.id,
    v_path,
    v_mime,
    v_actual_bytes,
    v_width,
    v_height,
    v_sha,
    nullif(v_dhash, ''),
    v_alg,
    v_cap;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.consume_verification_evidence_slot(uuid, text, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.consume_verification_evidence_slot(uuid, text, uuid, jsonb) TO service_role;

-- Community hazard verification RPC supporting optional fresh photo attachment + consensus recalculation
DROP FUNCTION IF EXISTS public.submit_hazard_verification(uuid, text, text);
CREATE OR REPLACE FUNCTION public.submit_hazard_verification(
  p_hazard_id uuid,
  p_stance text,
  p_note text DEFAULT NULL,
  p_evidence jsonb DEFAULT NULL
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
  v_elig record;
  v_existing public.hazard_confirmations%ROWTYPE;
  v_conf_id uuid;
  v_hour_actions integer := 0;
  v_day_toggles integer := 0;
  v_last_action_at timestamptz := NULL;
  v_burst_15m integer := 0;
  v_still_count integer := 0;
  v_dispute_count integer := 0;
  v_ev record;
  v_img_id uuid := NULL;
  v_counted boolean := false;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to verify a published hazard.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_hazard_id IS NULL OR p_stance NOT IN ('still_exists', 'incorrect_info') THEN
    RAISE EXCEPTION 'Valid hazard_id and stance (still_exists or incorrect_info) are required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'Optional verification note cannot exceed 500 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_conf_type := CASE p_stance
    WHEN 'still_exists' THEN 'still_present'::public.hazard_confirmation_type
    ELSE 'not_found_dispute'::public.hazard_confirmation_type
  END;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_verify:' || v_user_id::text || ':' || p_hazard_id::text));

  SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);
  IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
    RAISE EXCEPTION 'Confirmed active account is required for hazard verification.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_elig.is_not_restricted THEN
    RAISE EXCEPTION 'Community verification is temporarily disabled for restricted accounts.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.lifecycle_status IN ('rejected'::public.hazard_lifecycle_status, 'repair_verified'::public.hazard_lifecycle_status) THEN
    RAISE EXCEPTION 'Published active hazard record not found or closed for verification.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_existing
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id
    AND hc.confirming_user_id = v_user_id
    AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch
  FOR UPDATE;

  IF FOUND
     AND p_evidence IS NULL
     AND v_existing.confirmation_type = v_conf_type
     AND v_existing.note IS NOT DISTINCT FROM v_note THEN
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
  WHERE val.user_id = v_user_id AND val.created_at >= (v_now - interval '1 hour');
  IF v_hour_actions >= 15 THEN
    RAISE EXCEPTION 'Hourly verification rate limit reached (15 updates per hour).' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_existing.id IS NOT NULL THEN
    SELECT count(*)::integer, max(val.created_at)
    INTO v_day_toggles, v_last_action_at
    FROM app_internal.verification_action_log val
    WHERE val.user_id = v_user_id AND val.hazard_id = p_hazard_id AND val.created_at >= (v_now - interval '24 hours');

    IF v_day_toggles >= 3 THEN
      RAISE EXCEPTION 'Maximum verification edits per hazard reached for today (3 updates per 24 hours).' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_last_action_at IS NOT NULL AND v_last_action_at > (v_now - interval '30 seconds') THEN
      RAISE EXCEPTION 'Please wait at least 30 seconds before updating your verification on the same hazard.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF v_existing.id IS NULL THEN
    INSERT INTO public.hazard_confirmations (
      hazard_id, confirming_user_id, confirmation_type,
      confirmation_epoch, is_counted_independent, note, observed_at
    )
    VALUES (
      p_hazard_id, v_user_id, v_conf_type,
      v_hazard.current_confirmation_epoch, false, v_note, v_now
    )
    RETURNING id INTO v_conf_id;

    INSERT INTO app_internal.verification_action_log (user_id, hazard_id, stance, action_kind)
    VALUES (v_user_id, p_hazard_id, p_stance, 'created');
  ELSE
    v_conf_id := v_existing.id;
    UPDATE public.hazard_confirmations
    SET
      confirmation_type = v_conf_type,
      note = v_note,
      observed_at = v_now,
      updated_at = v_now
    WHERE id = v_conf_id;

    INSERT INTO app_internal.verification_action_log (user_id, hazard_id, stance, action_kind)
    VALUES (v_user_id, p_hazard_id, p_stance, 'updated');
  END IF;

  -- Attach fresh supporting photographic evidence & queue server binary validation when provided
  IF p_evidence IS NOT NULL THEN
    SELECT * INTO v_ev
    FROM app_internal.consume_verification_evidence_slot(v_user_id, 'hazard_confirmation', p_hazard_id, p_evidence);

    INSERT INTO public.report_images (
      hazard_confirmation_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
      mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
      perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
      privacy_status, validation_status, exif_stripped, capture_source
    )
    VALUES (
      v_conf_id, v_user_id, 'hazard_confirmation', 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.width_px, v_ev.height_px, v_ev.sha256_checksum,
      v_ev.perceptual_hash, v_ev.perceptual_hash_algorithm, 'client_unverified',
      'unprocessed', 'pending', false, v_ev.capture_source
    )
    RETURNING id INTO v_img_id;

    UPDATE public.hazard_confirmations
    SET supporting_image_id = v_img_id, updated_at = v_now
    WHERE id = v_conf_id;

    INSERT INTO app_internal.evidence_processing_jobs (
      hazard_confirmation_id, job_kind, image_id, storage_bucket, storage_object_path,
      expected_mime_type, expected_file_size_bytes, expected_sha256, image_version, status
    )
    VALUES (
      v_conf_id, 'confirmation_evidence', v_img_id, 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.sha256_checksum, 1, 'queued'
    )
    ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;
  END IF;

  v_hazard := app_internal.recalculate_hazard_consensus(p_hazard_id);

  SELECT count(*)::integer INTO v_burst_15m
  FROM app_internal.verification_action_log val
  WHERE val.hazard_id = p_hazard_id AND val.created_at >= (v_now - interval '15 minutes');

  IF v_burst_15m >= 15 THEN
    PERFORM app_internal.enqueue_moderation_review(
      'hazard'::public.moderation_target_type, p_hazard_id, NULL, p_hazard_id, 'high',
      ARRAY['suspicious_submission_pattern']::text[],
      'High burst volume of community verification updates detected within 15 minutes.',
      v_hazard.lifecycle_status::text
    );
  END IF;

  SELECT
    count(*) FILTER (WHERE hc.confirmation_type <> 'not_found_dispute')::integer,
    count(*) FILTER (WHERE hc.confirmation_type = 'not_found_dispute')::integer
  INTO v_still_count, v_dispute_count
  FROM public.hazard_confirmations hc
  WHERE hc.hazard_id = p_hazard_id AND hc.confirmation_epoch = v_hazard.current_confirmation_epoch;

  SELECT hc.is_counted_independent INTO v_counted
  FROM public.hazard_confirmations hc WHERE hc.id = v_conf_id;

  UPDATE public.hazards
  SET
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
    coalesce(v_counted, false),
    coalesce(v_still_count, 0),
    coalesce(v_dispute_count, 0),
    v_hazard.independent_confirmation_count,
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_hazard_verification(uuid, text, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_hazard_verification(uuid, text, text, jsonb) TO authenticated;

-- Repair status summary (strictly hides claim_notes from non-owners; zero staff exception)
DROP FUNCTION IF EXISTS public.get_hazard_repair_status_and_verifications(uuid);
CREATE OR REPLACE FUNCTION public.get_hazard_repair_status_and_verifications(p_hazard_id uuid)
RETURNS TABLE (
  hazard_id uuid,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  current_lifecycle_episode integer,
  resolved_at timestamptz,
  last_reopened_at timestamptz,
  reopen_count integer,
  active_claim_id uuid,
  active_claim_review_state public.repair_claim_review_state,
  active_claim_evidence_status text,
  active_claim_submitted_at timestamptz,
  active_claim_notes text,
  is_my_active_claim boolean,
  confirmed_repaired_count integer,
  incomplete_repair_count integer,
  still_damaged_count integer,
  inconclusive_count integer,
  my_verification_outcome public.repair_verification_outcome,
  my_verification_notes text,
  can_submit_repair_claim boolean,
  submit_claim_block_reason text,
  can_verify_repair boolean,
  verify_block_reason text,
  can_request_reopening boolean,
  reopen_block_reason text,
  has_pending_reopening_request boolean,
  required_repair_confirmations integer,
  required_reopen_confirmations integer,
  pending_reopening_count integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_cfg app_internal.community_consensus_config%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_claim public.repair_claims%ROWTYPE;
  v_has_claim boolean := false;
  v_c_repaired integer := 0;
  v_c_incomplete integer := 0;
  v_c_still integer := 0;
  v_c_inconclusive integer := 0;
  v_my_out public.repair_verification_outcome := NULL;
  v_my_note text := NULL;
  v_is_my_claim boolean := false;
  v_elig record;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_can_submit boolean := false;
  v_submit_reason text := 'unauthenticated';
  v_can_verify boolean := false;
  v_verify_reason text := 'unauthenticated';
  v_can_reopen boolean := false;
  v_reopen_reason text := 'unauthenticated';
  v_has_reopen_req boolean := false;
  v_pending_reopen_count integer := 0;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard ID is required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_cfg FROM app_internal.community_consensus_config WHERE id = true;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
    AND h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.hazard_id = v_hazard.id
    AND rc.submission_state = 'submitted'
    AND rc.review_state IN ('pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state)
  ORDER BY rc.submitted_at DESC NULLS LAST LIMIT 1;
  v_has_claim := FOUND;

  IF NOT v_has_claim AND v_hazard.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status THEN
    SELECT * INTO v_claim
    FROM public.repair_claims rc
    WHERE rc.hazard_id = v_hazard.id
      AND rc.submission_state = 'submitted'
      AND rc.review_state = 'verified'::public.repair_claim_review_state
    ORDER BY rc.decided_at DESC NULLS LAST, rc.submitted_at DESC NULLS LAST LIMIT 1;
    v_has_claim := FOUND;
  END IF;

  IF v_has_claim THEN
    SELECT
      count(*) FILTER (WHERE rv.verification_outcome = 'confirmed_repaired')::integer,
      count(*) FILTER (WHERE rv.verification_outcome = 'incomplete_repair')::integer,
      count(*) FILTER (WHERE rv.verification_outcome = 'still_damaged')::integer,
      count(*) FILTER (WHERE rv.verification_outcome = 'inconclusive')::integer
    INTO v_c_repaired, v_c_incomplete, v_c_still, v_c_inconclusive
    FROM public.repair_verifications rv
    WHERE rv.repair_claim_id = v_claim.id;
  END IF;

  SELECT count(*)::integer INTO v_pending_reopen_count
  FROM public.hazard_reopening_requests rr
  WHERE rr.hazard_id = v_hazard.id
    AND rr.review_state = 'pending_review'
    AND rr.lifecycle_episode = v_hazard.current_lifecycle_episode;
  v_has_reopen_req := (v_pending_reopen_count > 0);

  IF v_user_id IS NOT NULL THEN
    v_is_my_claim := (v_has_claim AND v_claim.claimant_id = v_user_id);

    IF v_has_claim THEN
      SELECT rv.verification_outcome, rv.verification_notes
      INTO v_my_out, v_my_note
      FROM public.repair_verifications rv
      WHERE rv.repair_claim_id = v_claim.id AND rv.verifier_id = v_user_id;
    END IF;

    SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);

    SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
    FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;

    SELECT EXISTS (
      SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true
    ) INTO v_allowlisted;

    IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
      v_submit_reason := 'account_unconfirmed'; v_verify_reason := 'account_unconfirmed'; v_reopen_reason := 'account_unconfirmed';
    ELSIF NOT v_elig.is_not_restricted THEN
      v_submit_reason := 'account_restricted'; v_verify_reason := 'account_restricted'; v_reopen_reason := 'account_restricted';
    ELSIF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
      v_submit_reason := 'not_on_pilot_allowlist'; v_verify_reason := 'not_on_pilot_allowlist'; v_reopen_reason := 'not_on_pilot_allowlist';
    ELSE
      IF v_hazard.lifecycle_status IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status)
         AND NOT (v_has_claim AND v_claim.review_state IN ('pending_verification', 'under_review', 'disputed')) THEN
        v_can_submit := true; v_submit_reason := 'eligible';
      ELSIF v_hazard.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status THEN
        v_submit_reason := 'already_repair_verified';
      ELSE
        v_submit_reason := 'open_repair_claim_exists';
      END IF;

      IF NOT v_has_claim OR v_claim.review_state = 'verified'::public.repair_claim_review_state THEN
        v_verify_reason := 'no_open_repair_claim';
      ELSIF v_is_my_claim THEN
        v_verify_reason := 'self_claimant';
      ELSIF NOT v_elig.is_eligible_for_consequential_vote THEN
        v_verify_reason := v_elig.block_reason;
      ELSE
        v_can_verify := true; v_verify_reason := 'eligible';
      END IF;

      IF v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
        v_reopen_reason := 'not_repair_verified';
      ELSIF EXISTS (
        SELECT 1 FROM public.hazard_reopening_requests rr
        WHERE rr.hazard_id = v_hazard.id AND rr.requester_id = v_user_id AND rr.review_state = 'pending_review'
      ) THEN
        v_reopen_reason := 'reopening_already_pending';
      ELSIF NOT v_elig.is_eligible_for_consequential_vote THEN
        v_reopen_reason := v_elig.block_reason;
      ELSE
        v_can_reopen := true; v_reopen_reason := 'eligible';
      END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT
    v_hazard.id,
    v_hazard.lifecycle_status,
    v_hazard.current_lifecycle_episode,
    v_hazard.resolved_at,
    v_hazard.last_reopened_at,
    v_hazard.reopen_count,
    CASE WHEN v_has_claim THEN v_claim.id ELSE NULL END,
    CASE WHEN v_has_claim THEN v_claim.review_state ELSE NULL END,
    CASE WHEN v_has_claim THEN v_claim.evidence_assessment_status ELSE NULL END,
    CASE WHEN v_has_claim THEN v_claim.submitted_at ELSE NULL END,
    CASE
      WHEN v_has_claim AND v_user_id IS NOT NULL AND v_claim.claimant_id = v_user_id THEN v_claim.claim_notes
      ELSE NULL
    END,
    v_is_my_claim,
    coalesce(v_c_repaired, 0),
    coalesce(v_c_incomplete, 0),
    coalesce(v_c_still, 0),
    coalesce(v_c_inconclusive, 0),
    v_my_out,
    v_my_note,
    v_can_submit,
    v_submit_reason,
    v_can_verify,
    v_verify_reason,
    v_can_reopen,
    v_reopen_reason,
    v_has_reopen_req,
    v_cfg.min_repair_confirmations,
    v_cfg.min_reopen_confirmations,
    coalesce(v_pending_reopen_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.get_hazard_repair_status_and_verifications(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_hazard_repair_status_and_verifications(uuid) TO anon, authenticated;

-- Repair verification submission RPC with optional fresh photo slot + automated consensus evaluation
DROP FUNCTION IF EXISTS public.submit_repair_verification(uuid, public.repair_verification_outcome, text);
CREATE OR REPLACE FUNCTION public.submit_repair_verification(
  p_repair_claim_id uuid,
  p_outcome public.repair_verification_outcome,
  p_note text DEFAULT NULL,
  p_evidence jsonb DEFAULT NULL
)
RETURNS TABLE (
  repair_claim_id uuid,
  review_state public.repair_claim_review_state,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  my_outcome public.repair_verification_outcome,
  confirmed_repaired_count integer,
  incomplete_repair_count integer,
  still_damaged_count integer,
  inconclusive_count integer,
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
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_elig record;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_is_orig_reporter boolean := false;
  v_existing public.repair_verifications%ROWTYPE;
  v_has_existing boolean := false;
  v_rv_id uuid;
  v_hour_actions integer := 0;
  v_ev record;
  v_img_id uuid := NULL;
  v_weight numeric(4, 2) := 0.50;
  v_c_repaired integer := 0;
  v_c_incomplete integer := 0;
  v_c_still integer := 0;
  v_c_inconclusive integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to verify a repair claim.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_repair_claim_id IS NULL OR p_outcome IS NULL THEN
    RAISE EXCEPTION 'Repair claim ID and verification outcome are required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF v_note IS NOT NULL AND char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'Verification notes cannot exceed 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_repair_verify:' || v_user_id::text || ':' || p_repair_claim_id::text));

  SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);
  IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
    RAISE EXCEPTION 'Confirmed active account is required for repair verification.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_elig.is_not_restricted THEN
    RAISE EXCEPTION 'Repair verification is temporarily restricted for this account.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_claim FROM public.repair_claims rc WHERE rc.id = p_repair_claim_id FOR UPDATE;
  IF NOT FOUND
     OR v_claim.submission_state <> 'submitted'
     OR v_claim.review_state NOT IN ('pending_verification', 'under_review', 'disputed') THEN
    RAISE EXCEPTION 'Open repair claim not found for community verification.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.claimant_id = v_user_id THEN
    RAISE EXCEPTION 'You cannot verify your own repair claim.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id FOR UPDATE;
  IF NOT FOUND OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status THEN
    RAISE EXCEPTION 'Published hazard for this repair claim was not found.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;
  SELECT EXISTS (SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true) INTO v_allowlisted;
  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Repair verification is currently restricted to approved pilot test accounts.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_hour_actions
  FROM app_internal.repair_verification_action_log l
  WHERE l.user_id = v_user_id AND l.created_at >= (v_now - interval '1 hour');
  IF v_hour_actions >= 15 THEN
    RAISE EXCEPTION 'Hourly repair verification limit reached (15 actions per hour).' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_existing
  FROM public.repair_verifications rv
  WHERE rv.repair_claim_id = v_claim.id AND rv.verifier_id = v_user_id
  FOR UPDATE;
  v_has_existing := FOUND;

  IF v_has_existing THEN
    IF v_existing.updated_at > (v_now - interval '20 seconds') THEN
      RAISE EXCEPTION 'Please wait at least 20 seconds before updating your repair verification.' USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_existing.edit_count >= 3 THEN
      RAISE EXCEPTION 'Maximum verification update count reached for this repair claim.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.hazard_reports hr
    WHERE hr.hazard_id = v_hazard.id AND hr.reporter_id = v_user_id AND hr.submission_state = 'submitted'
  ) INTO v_is_orig_reporter;

  v_weight := CASE WHEN v_elig.reputation_state = 'active' THEN 1.00 ELSE 0.50 END;

  IF v_has_existing THEN
    v_rv_id := v_existing.id;
    UPDATE public.repair_verifications
    SET
      verification_outcome = p_outcome,
      verification_notes = v_note,
      verifier_reputation_snapshot = v_elig.reputation_state,
      vote_weight = v_weight,
      is_original_hazard_reporter = v_is_orig_reporter,
      edit_count = edit_count + 1,
      observed_at = v_now,
      updated_at = v_now
    WHERE id = v_rv_id;
  ELSE
    INSERT INTO public.repair_verifications (
      repair_claim_id, verifier_id, verification_outcome, verification_notes, observed_at,
      lifecycle_episode, verifier_reputation_snapshot, vote_weight, is_original_hazard_reporter, edit_count
    )
    VALUES (
      v_claim.id, v_user_id, p_outcome, v_note, v_now,
      v_claim.lifecycle_episode, v_elig.reputation_state, v_weight, v_is_orig_reporter, 0
    )
    RETURNING id INTO v_rv_id;
  END IF;

  INSERT INTO app_internal.repair_verification_action_log (user_id, repair_claim_id, verification_outcome, action_kind)
  VALUES (v_user_id, v_claim.id, p_outcome, CASE WHEN v_has_existing THEN 'updated' ELSE 'created' END);

  IF p_evidence IS NOT NULL THEN
    SELECT * INTO v_ev
    FROM app_internal.consume_verification_evidence_slot(v_user_id, 'repair_verification', v_claim.id, p_evidence);

    INSERT INTO public.report_images (
      repair_verification_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
      mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
      perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
      privacy_status, validation_status, exif_stripped, capture_source
    )
    VALUES (
      v_rv_id, v_user_id, 'repair_verification', 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.width_px, v_ev.height_px, v_ev.sha256_checksum,
      v_ev.perceptual_hash, v_ev.perceptual_hash_algorithm, 'client_unverified',
      'unprocessed', 'pending', false, v_ev.capture_source
    )
    RETURNING id INTO v_img_id;

    UPDATE public.repair_verifications
    SET supporting_image_id = v_img_id, updated_at = v_now
    WHERE id = v_rv_id;

    INSERT INTO app_internal.evidence_processing_jobs (
      repair_verification_id, job_kind, image_id, storage_bucket, storage_object_path,
      expected_mime_type, expected_file_size_bytes, expected_sha256, image_version, status
    )
    VALUES (
      v_rv_id, 'repair_verification_evidence', v_img_id, 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.sha256_checksum, 1, 'queued'
    )
    ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;
  END IF;

  v_claim := app_internal.recalculate_repair_claim_consensus(v_claim.id);
  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = v_claim.hazard_id;

  SELECT
    count(*) FILTER (WHERE rv.verification_outcome = 'confirmed_repaired')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'incomplete_repair')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'still_damaged')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'inconclusive')::integer
  INTO v_c_repaired, v_c_incomplete, v_c_still, v_c_inconclusive
  FROM public.repair_verifications rv WHERE rv.repair_claim_id = v_claim.id;

  RETURN QUERY SELECT
    v_claim.id,
    v_claim.review_state,
    v_hazard.lifecycle_status,
    p_outcome,
    coalesce(v_c_repaired, 0),
    coalesce(v_c_incomplete, 0),
    coalesce(v_c_still, 0),
    coalesce(v_c_inconclusive, 0),
    v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_repair_verification(uuid, public.repair_verification_outcome, text, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_repair_verification(uuid, public.repair_verification_outcome, text, jsonb) TO authenticated;

-- Community reopening request requiring fresh recurrence photo (p_evidence OR post-resolution p_evidence_report_id)
DROP FUNCTION IF EXISTS public.submit_hazard_reopening_request(uuid, text, text, uuid);
CREATE OR REPLACE FUNCTION public.submit_hazard_reopening_request(
  p_hazard_id uuid,
  p_reason_code text DEFAULT 'recurring_damage',
  p_notes text DEFAULT NULL,
  p_evidence_report_id uuid DEFAULT NULL,
  p_evidence jsonb DEFAULT NULL
)
RETURNS TABLE (
  request_id uuid,
  hazard_id uuid,
  review_state text,
  created_at timestamptz
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_notes text := nullif(btrim(coalesce(p_notes, '')), '');
  v_hazard public.hazards%ROWTYPE;
  v_elig record;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_ev record;
  v_img_id uuid := NULL;
  v_req_id uuid;
  v_final_state text := 'pending_review';
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to submit a reopening request.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_hazard_id IS NULL OR p_reason_code NOT IN ('recurring_damage', 'incomplete_repair_observed', 'incorrectly_marked_resolved') THEN
    RAISE EXCEPTION 'Valid hazard ID and reopening reason code are required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_notes IS NULL OR char_length(v_notes) < 5 OR char_length(v_notes) > 800 THEN
    RAISE EXCEPTION 'Please provide a brief reopening explanation (5..800 characters).' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_evidence_report_id IS NULL AND p_evidence IS NULL THEN
    RAISE EXCEPTION 'Fresh photographic recurrence evidence is required to request reopening.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_reopen:' || v_user_id::text || ':' || p_hazard_id::text));

  SELECT * INTO v_elig FROM app_internal.evaluate_contributor_eligibility(v_user_id);
  IF NOT v_elig.is_account_active OR NOT v_elig.is_email_verified THEN
    RAISE EXCEPTION 'Confirmed active account is required.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_elig.is_not_restricted THEN
    RAISE EXCEPTION 'Account is restricted from submitting reopening requests.' USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF NOT v_elig.is_eligible_for_consequential_vote THEN
    RAISE EXCEPTION 'Reopening requests require established account age and contribution eligibility (%).', v_elig.block_reason
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = p_hazard_id FOR UPDATE;
  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
    RAISE EXCEPTION 'Only published resolved hazards can receive reopening requests.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;
  SELECT EXISTS (SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true) INTO v_allowlisted;
  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Reopening requests are currently restricted to approved pilot test accounts.' USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_evidence_report_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.id = p_evidence_report_id
        AND hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
        AND hr.submitted_at > coalesce(v_hazard.resolved_at, to_timestamp(0))
    ) THEN
      RAISE EXCEPTION 'Linked recurrence report must belong to you and be submitted after hazard resolution.' USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.hazard_reopening_requests rr
    WHERE rr.hazard_id = v_hazard.id AND rr.requester_id = v_user_id AND rr.review_state = 'pending_review'
  ) THEN
    RAISE EXCEPTION 'You already have a pending reopening request for this hazard.' USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.hazard_reopening_requests (
    hazard_id, requester_id, lifecycle_episode, reason_code, request_notes, evidence_report_id
  )
  VALUES (
    v_hazard.id, v_user_id, v_hazard.current_lifecycle_episode, p_reason_code, v_notes, p_evidence_report_id
  )
  RETURNING id INTO v_req_id;

  IF p_evidence IS NOT NULL THEN
    SELECT * INTO v_ev
    FROM app_internal.consume_verification_evidence_slot(v_user_id, 'reopening_request', p_hazard_id, p_evidence);

    INSERT INTO public.report_images (
      reopening_request_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
      mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
      perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
      privacy_status, validation_status, exif_stripped, capture_source
    )
    VALUES (
      v_req_id, v_user_id, 'reopening_evidence', 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.width_px, v_ev.height_px, v_ev.sha256_checksum,
      v_ev.perceptual_hash, v_ev.perceptual_hash_algorithm, 'client_unverified',
      'unprocessed', 'pending', false, v_ev.capture_source
    )
    RETURNING id INTO v_img_id;

    UPDATE public.hazard_reopening_requests
    SET supporting_image_id = v_img_id, updated_at = v_now
    WHERE id = v_req_id;

    INSERT INTO app_internal.evidence_processing_jobs (
      reopening_request_id, job_kind, image_id, storage_bucket, storage_object_path,
      expected_mime_type, expected_file_size_bytes, expected_sha256, image_version, status
    )
    VALUES (
      v_req_id, 'reopening_evidence', v_img_id, 'private-evidence-originals', v_ev.storage_object_path,
      v_ev.mime_type, v_ev.file_size_bytes, v_ev.sha256_checksum, 1, 'queued'
    )
    ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;
  END IF;

  PERFORM app_internal.evaluate_reopening_consensus(v_hazard.id);

  SELECT rr.review_state INTO v_final_state FROM public.hazard_reopening_requests rr WHERE rr.id = v_req_id;
  RETURN QUERY SELECT v_req_id, v_hazard.id, coalesce(v_final_state, 'pending_review'::text), v_now;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_hazard_reopening_request(uuid, text, text, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_hazard_reopening_request(uuid, text, text, uuid, jsonb) TO authenticated;

-- ===========================================================================
-- 7. Restricted Infrastructure-Owner Emergency Containment Functions (DB-only)
-- ===========================================================================
CREATE OR REPLACE FUNCTION app_internal.emergency_hide_or_remove_hazard(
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
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_hazard public.hazards%ROWTYPE;
  v_next_mod public.moderation_publication_status;
  v_next_life public.hazard_lifecycle_status;
  v_act_id uuid;
BEGIN
  IF p_hazard_id IS NULL OR p_action NOT IN ('hold', 'archive', 'reject') THEN
    RAISE EXCEPTION 'Hazard ID and valid emergency action (hold, archive, reject) are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 5 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Emergency audit reason must be 5 to 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard FROM public.hazards h WHERE h.id = p_hazard_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard % not found.', p_hazard_id USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_next_mod := CASE p_action
    WHEN 'hold' THEN 'held'::public.moderation_publication_status
    WHEN 'archive' THEN 'archived'::public.moderation_publication_status
    ELSE 'rejected'::public.moderation_publication_status
  END;
  v_next_life := CASE
    WHEN p_action = 'reject' THEN 'rejected'::public.hazard_lifecycle_status
    ELSE v_hazard.lifecycle_status
  END;

  UPDATE public.hazards
  SET moderation_status = v_next_mod, lifecycle_status = v_next_life, updated_at = v_now
  WHERE id = v_hazard.id;

  IF p_action IN ('hold', 'reject') THEN
    UPDATE public.hazard_reports
    SET moderation_state = v_next_mod, moderation_decided_at = v_now, updated_at = v_now
    WHERE public.hazard_reports.hazard_id = v_hazard.id;
  END IF;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, actor_context, target_type, target_id,
    action_type, reason, previous_state, resulting_state
  )
  VALUES (
    NULL, NULL, 'infrastructure_owner', 'hazard'::public.moderation_target_type, v_hazard.id,
    'emergency_' || p_action, v_reason,
    v_hazard.moderation_status::text || '/' || v_hazard.lifecycle_status::text,
    v_next_mod::text || '/' || v_next_life::text
  )
  RETURNING id INTO v_act_id;

  RETURN QUERY SELECT v_hazard.id, v_next_mod, v_next_life, v_act_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.emergency_hide_or_remove_hazard(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.emergency_hide_or_remove_hazard(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION app_internal.emergency_restrict_user(
  p_user_id uuid,
  p_action text,
  p_reason text,
  p_hours integer DEFAULT 72
)
RETURNS TABLE (
  target_user_id uuid,
  reputation_state text,
  reputation_score numeric,
  restriction_expires_at timestamptz,
  moderation_action_id uuid
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_reason text := btrim(coalesce(p_reason, ''));
  v_hours integer := least(greatest(coalesce(p_hours, 72), 1), 8760);
  v_rep public.user_reputation%ROWTYPE;
  v_act_id uuid;
  v_h uuid;
BEGIN
  IF p_user_id IS NULL OR p_action NOT IN ('restrict', 'restore') THEN
    RAISE EXCEPTION 'Target user_id and valid action (restrict or restore) are required.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF char_length(v_reason) < 5 OR char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'Emergency audit reason must be 5 to 1000 characters.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO public.user_reputation (user_id) VALUES (p_user_id) ON CONFLICT (user_id) DO NOTHING;
  SELECT * INTO v_rep FROM public.user_reputation ur WHERE ur.user_id = p_user_id FOR UPDATE;

  INSERT INTO public.moderation_actions (
    actor_user_id, actor_role, actor_context, target_type, target_id,
    action_type, reason, previous_state, resulting_state
  )
  VALUES (
    NULL, NULL, 'infrastructure_owner', 'user_account'::public.moderation_target_type, p_user_id,
    CASE p_action WHEN 'restrict' THEN 'emergency_restrict_user' ELSE 'emergency_restore_user' END,
    v_reason, v_rep.reputation_state, CASE p_action WHEN 'restrict' THEN 'restricted' ELSE 'neutral' END
  )
  RETURNING id INTO v_act_id;

  IF p_action = 'restrict' THEN
    UPDATE public.user_reputation
    SET
      reputation_state = 'restricted',
      restriction_expires_at = v_now + make_interval(hours => v_hours),
      restriction_reason = v_reason,
      last_moderation_action_id = v_act_id,
      updated_at = v_now
    WHERE user_id = p_user_id
    RETURNING * INTO v_rep;

    INSERT INTO app_internal.reputation_events (
      user_id, signal_type, score_delta, reason, related_moderation_action_id
    )
    VALUES (
      p_user_id, 'emergency_restriction', -10.00, left(v_reason, 300), v_act_id
    );
  ELSE
    UPDATE public.user_reputation
    SET
      reputation_state = CASE WHEN reputation_score >= 3.00 THEN 'active' ELSE 'neutral' END,
      restriction_expires_at = NULL,
      restriction_reason = NULL,
      last_moderation_action_id = v_act_id,
      updated_at = v_now
    WHERE user_id = p_user_id
    RETURNING * INTO v_rep;

    INSERT INTO app_internal.reputation_events (
      user_id, signal_type, score_delta, reason, related_moderation_action_id
    )
    VALUES (
      p_user_id, 'manual_restoration', 0.00, left(v_reason, 300), v_act_id
    );
  END IF;

  -- Recalculate consensus on active hazards where this user voted
  FOR v_h IN
    SELECT DISTINCT hc.hazard_id
    FROM public.hazard_confirmations hc
    WHERE hc.confirming_user_id = p_user_id
  LOOP
    PERFORM app_internal.recalculate_hazard_consensus(v_h);
  END LOOP;

  RETURN QUERY SELECT v_rep.user_id, v_rep.reputation_state, v_rep.reputation_score, v_rep.restriction_expires_at, v_act_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.emergency_restrict_user(uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.emergency_restrict_user(uuid, text, text, integer) TO service_role;
