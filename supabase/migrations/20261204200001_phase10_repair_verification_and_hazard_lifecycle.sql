-- Migration 19 (Phase 10): Repair Verification and Complete Hazard Lifecycle
--
-- Implements:
--   1. Explicit hazard lifecycle state-transition matrix, BEFORE UPDATE guard
--      trigger, lifecycle episodes, resolution/reopening timestamps, and
--      sanitized append-only hazard_events audit logging.
--   2. Draft-upload-finalize workflow for repair claims (<user_id>/repair-claims/<claim_id>/<file>)
--      inside private Storage `private-evidence-originals` with strict 1 MiB
--      JPEG/PNG/WebP limits, idempotency, draft discard, and owner withdrawal.
--   3. Worker pipeline extension (`job_kind = 'hazard_report' | 'repair_evidence'`)
--      allowing deterministic SHA-256 / dHash / dimension / EXIF verification of
--      repair evidence without entering Phase 7 hazard creation or merge pipelines.
--   4. Deterministic before-vs-after evidence comparison signals (proximity,
--      reuse detection, before-photo reuse check, fingerprint verification)
--      without artificial repair percentages.
--   5. Independent citizen repair verification (separated from normal hazard
--      existence votes, anti-self-verification, reputation weighting, cooldowns,
--      conflicting-feedback moderation queue deduplication) with NO auto-resolution.
--   6. Dedicated reopening requests (`public.hazard_reopening_requests`),
--      restricted moderator/admin resolution & reopening decision RPCs, and
--      Phase 7 canonical merge/split repair-claim protection.
--
-- Security & Privacy Invariants:
--   - Citizens cannot approve, reject, resolve, or reopen hazards directly.
--   - Unverified or pending repair claims NEVER resolve hazards.
--   - Repair claim claimants cannot verify or approve their own claims.
--   - Unredacted repair photo paths & internal moderation/comparison internals are
--     never exposed to public/non-owner callers.

-- ---------------------------------------------------------------------------
-- 1. Schema extensions for lifecycle episodes, repair claims, verifications & jobs
-- ---------------------------------------------------------------------------
ALTER TABLE public.hazards
  ADD COLUMN IF NOT EXISTS current_lifecycle_episode integer NOT NULL DEFAULT 1
    CHECK (current_lifecycle_episode >= 1),
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS last_reopened_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0
    CHECK (reopen_count >= 0);

ALTER TABLE public.hazard_events
  ADD COLUMN IF NOT EXISTS lifecycle_episode integer NOT NULL DEFAULT 1
    CHECK (lifecycle_episode >= 1);

ALTER TABLE public.repair_claims
  ALTER COLUMN claimed_repaired_at SET DEFAULT timezone('utc', now()),
  ADD COLUMN IF NOT EXISTS submission_state text NOT NULL DEFAULT 'submitted'
    CHECK (submission_state IN ('draft_pending_evidence', 'submitted', 'withdrawn', 'superseded')),
  ADD COLUMN IF NOT EXISTS client_idempotency_key text NULL
    CHECK (
      client_idempotency_key IS NULL
      OR char_length(btrim(client_idempotency_key)) BETWEEN 8 AND 128
    ),
  ADD COLUMN IF NOT EXISTS lifecycle_episode integer NOT NULL DEFAULT 1
    CHECK (lifecycle_episode >= 1),
  ADD COLUMN IF NOT EXISTS pre_claim_hazard_lifecycle_status public.hazard_lifecycle_status NULL,
  ADD COLUMN IF NOT EXISTS observed_latitude double precision NULL
    CHECK (observed_latitude IS NULL OR (observed_latitude >= -90.0 AND observed_latitude <= 90.0)),
  ADD COLUMN IF NOT EXISTS observed_longitude double precision NULL
    CHECK (observed_longitude IS NULL OR (observed_longitude >= -180.0 AND observed_longitude <= 180.0)),
  ADD COLUMN IF NOT EXISTS observed_location extensions.geography(Point, 4326) NULL,
  ADD COLUMN IF NOT EXISTS gps_accuracy_meters double precision NULL
    CHECK (gps_accuracy_meters IS NULL OR (gps_accuracy_meters >= 0.0 AND gps_accuracy_meters <= 10000.0)),
  ADD COLUMN IF NOT EXISTS location_source text NOT NULL DEFAULT 'hazard_pin_verified'
    CHECK (location_source IN ('browser_gps', 'gps_adjusted', 'manual_pin', 'hazard_pin_verified')),
  ADD COLUMN IF NOT EXISTS pilot_area_id uuid NULL REFERENCES public.pilot_areas(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS evidence_processing_status public.evidence_processing_status NOT NULL DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS evidence_assessment_status text NOT NULL DEFAULT 'pending_processing'
    CHECK (
      evidence_assessment_status IN (
        'pending_processing',
        'evidence_validated',
        'review_required',
        'technically_invalid',
        'processing_failed'
      )
    ),
  ADD COLUMN IF NOT EXISTS evidence_assessment_reasons text[] NOT NULL DEFAULT ARRAY[]::text[],
  ADD COLUMN IF NOT EXISTS evidence_assessed_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS before_after_comparison jsonb NULL,
  ADD COLUMN IF NOT EXISTS canonical_hazard_snapshot_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS withdrawn_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS decided_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS decided_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS decision_reason text NULL
    CHECK (decision_reason IS NULL OR char_length(btrim(decision_reason)) BETWEEN 3 AND 1000);

CREATE UNIQUE INDEX IF NOT EXISTS uq_repair_claims_claimant_idempotency
  ON public.repair_claims (claimant_id, client_idempotency_key)
  WHERE client_idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_repair_claims_one_open_per_hazard
  ON public.repair_claims (hazard_id)
  WHERE submission_state = 'submitted'
    AND review_state IN ('pending_verification', 'under_review', 'disputed');

CREATE INDEX IF NOT EXISTS idx_repair_claims_claimant_drafts
  ON public.repair_claims (claimant_id, created_at DESC)
  WHERE submission_state = 'draft_pending_evidence';

ALTER TABLE public.repair_verifications
  ADD COLUMN IF NOT EXISTS lifecycle_episode integer NOT NULL DEFAULT 1
    CHECK (lifecycle_episode >= 1),
  ADD COLUMN IF NOT EXISTS verifier_reputation_snapshot text NOT NULL DEFAULT 'neutral'
    CHECK (verifier_reputation_snapshot IN ('restricted', 'neutral', 'active')),
  ADD COLUMN IF NOT EXISTS vote_weight numeric(4, 2) NOT NULL DEFAULT 0.50
    CHECK (vote_weight >= 0.00 AND vote_weight <= 2.00),
  ADD COLUMN IF NOT EXISTS is_original_hazard_reporter boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edit_count integer NOT NULL DEFAULT 0 CHECK (edit_count >= 0),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT timezone('utc', now());

DROP TRIGGER IF EXISTS trg_repair_verifications_touch_updated ON public.repair_verifications;
CREATE TRIGGER trg_repair_verifications_touch_updated
  BEFORE UPDATE ON public.repair_verifications
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- Dedicated citizen reopening requests (preserves prior repair claim history)
CREATE TABLE IF NOT EXISTS public.hazard_reopening_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hazard_id uuid NOT NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  requester_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  lifecycle_episode integer NOT NULL DEFAULT 1 CHECK (lifecycle_episode >= 1),
  reason_code text NOT NULL
    CHECK (reason_code IN ('recurring_damage', 'incomplete_repair_observed', 'incorrectly_marked_resolved')),
  request_notes text NULL
    CHECK (request_notes IS NULL OR (char_length(btrim(request_notes)) BETWEEN 5 AND 800)),
  evidence_report_id uuid NULL REFERENCES public.hazard_reports(id) ON DELETE SET NULL,
  review_state text NOT NULL DEFAULT 'pending_review'
    CHECK (review_state IN ('pending_review', 'approved', 'rejected', 'withdrawn')),
  decided_by uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  decided_at timestamptz NULL,
  decision_reason text NULL
    CHECK (decision_reason IS NULL OR char_length(btrim(decision_reason)) BETWEEN 3 AND 1000),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_reopening_open_user_hazard
  ON public.hazard_reopening_requests (hazard_id, requester_id)
  WHERE review_state = 'pending_review';

CREATE INDEX IF NOT EXISTS idx_reopening_hazard_state
  ON public.hazard_reopening_requests (hazard_id, review_state, created_at DESC);

DROP TRIGGER IF EXISTS trg_reopening_immutable_created ON public.hazard_reopening_requests;
CREATE TRIGGER trg_reopening_immutable_created
  BEFORE UPDATE ON public.hazard_reopening_requests
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

DROP TRIGGER IF EXISTS trg_reopening_touch_updated ON public.hazard_reopening_requests;
CREATE TRIGGER trg_reopening_touch_updated
  BEFORE UPDATE ON public.hazard_reopening_requests
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

ALTER TABLE public.hazard_reopening_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.hazard_reopening_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT (
  id, hazard_id, lifecycle_episode, reason_code, request_notes,
  evidence_report_id, review_state, decision_reason, decided_at, created_at, updated_at
) ON TABLE public.hazard_reopening_requests TO authenticated;
GRANT ALL ON TABLE public.hazard_reopening_requests TO service_role;

DROP POLICY IF EXISTS reopening_requests_select_own_or_staff ON public.hazard_reopening_requests;
CREATE POLICY reopening_requests_select_own_or_staff
  ON public.hazard_reopening_requests
  FOR SELECT
  TO authenticated
  USING (
    requester_id = (SELECT auth.uid())
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- Extend report_images to support standalone repair_claim and repair_verification images
ALTER TABLE public.report_images
  ALTER COLUMN report_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS repair_claim_id uuid NULL REFERENCES public.repair_claims(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS repair_verification_id uuid NULL REFERENCES public.repair_verifications(id) ON DELETE RESTRICT;

ALTER TABLE public.report_images
  DROP CONSTRAINT IF EXISTS chk_report_images_parent_link;
ALTER TABLE public.report_images
  ADD CONSTRAINT chk_report_images_parent_link CHECK (
    (report_id IS NOT NULL AND evidence_role = 'hazard_report' AND repair_claim_id IS NULL)
    OR (repair_claim_id IS NOT NULL AND evidence_role IN ('repair_before', 'repair_after') AND report_id IS NULL)
    OR (repair_verification_id IS NOT NULL AND evidence_role = 'repair_verification')
  );

CREATE UNIQUE INDEX IF NOT EXISTS uq_report_images_single_repair_after
  ON public.report_images (repair_claim_id)
  WHERE evidence_role = 'repair_after';

DROP POLICY IF EXISTS report_images_select_own_report_or_staff ON public.report_images;
CREATE POLICY report_images_select_own_report_or_staff
  ON public.report_images
  FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.id = report_images.report_id
        AND hr.reporter_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM public.repair_claims rc
      WHERE rc.id = report_images.repair_claim_id
        AND rc.claimant_id = (SELECT auth.uid())
    )
    OR EXISTS (
      SELECT 1
      FROM public.repair_verifications rv
      WHERE rv.id = report_images.repair_verification_id
        AND rv.verifier_id = (SELECT auth.uid())
    )
    OR (SELECT app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[]))
  );

-- Extend app_internal queue, scheduler cap, moderation queue, and reputation signals
ALTER TABLE app_internal.evidence_processing_jobs
  ALTER COLUMN report_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS job_kind text NOT NULL DEFAULT 'hazard_report'
    CHECK (job_kind IN ('hazard_report', 'repair_evidence')),
  ADD COLUMN IF NOT EXISTS repair_claim_id uuid NULL REFERENCES public.repair_claims(id) ON DELETE RESTRICT;

ALTER TABLE app_internal.evidence_processing_jobs
  DROP CONSTRAINT IF EXISTS chk_epj_parent_target;
ALTER TABLE app_internal.evidence_processing_jobs
  ADD CONSTRAINT chk_epj_parent_target CHECK (
    (job_kind = 'hazard_report' AND report_id IS NOT NULL AND repair_claim_id IS NULL)
    OR (job_kind = 'repair_evidence' AND repair_claim_id IS NOT NULL AND report_id IS NULL)
  );

CREATE INDEX IF NOT EXISTS idx_epj_repair_claim_id
  ON app_internal.evidence_processing_jobs (repair_claim_id)
  WHERE repair_claim_id IS NOT NULL;

-- Safe Supabase Edge Free-Tier CPU margin (`<= 2,000ms` per worker invocation on near-1MiB WebP)
UPDATE app_internal.worker_scheduler_config
SET max_jobs_per_run = 1, updated_at = timezone('utc', now())
WHERE id = true;

ALTER TABLE app_internal.moderation_review_queue
  DROP CONSTRAINT IF EXISTS moderation_review_queue_target_type_check;
ALTER TABLE app_internal.moderation_review_queue
  ADD CONSTRAINT moderation_review_queue_target_type_check CHECK (
    target_type = ANY (
      ARRAY[
        'hazard_report'::public.moderation_target_type,
        'hazard'::public.moderation_target_type,
        'report_image'::public.moderation_target_type,
        'repair_claim'::public.moderation_target_type,
        'repair_verification'::public.moderation_target_type
      ]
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
        'manual_restoration'::text
      ]
    )
  );

CREATE TABLE IF NOT EXISTS app_internal.repair_verification_action_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  repair_claim_id uuid NOT NULL REFERENCES public.repair_claims(id) ON DELETE CASCADE,
  verification_outcome public.repair_verification_outcome NOT NULL,
  action_kind text NOT NULL CHECK (action_kind IN ('created', 'updated')),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_rval_user_created
  ON app_internal.repair_verification_action_log (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rval_user_claim_created
  ON app_internal.repair_verification_action_log (user_id, repair_claim_id, created_at DESC);

ALTER TABLE app_internal.repair_verification_action_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE app_internal.repair_verification_action_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE app_internal.repair_verification_action_log TO service_role;

-- Keep verified_repairs_count in sync with Phase 10 repair signals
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
  v_rep public.user_reputation%ROWTYPE;
  v_new_score numeric(8, 2);
  v_new_state text;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'Target user_id is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_signal_type IN ('moderator_confirmed_abuse', 'repeated_misleading_submission', 'verification_manipulation', 'manual_restoration')
     AND p_related_moderation_action_id IS NULL AND p_actor_user_id IS NULL THEN
    RAISE EXCEPTION 'Negative or restorative reputation adjustments require an authorized moderation record.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  INSERT INTO public.user_reputation (user_id)
  VALUES (p_user_id)
  ON CONFLICT ON CONSTRAINT user_reputation_pkey DO NOTHING;

  SELECT * INTO v_rep
  FROM public.user_reputation ur
  WHERE ur.user_id = p_user_id
  FOR UPDATE;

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
    WHEN p_signal_type IN ('moderator_confirmed_abuse', 'verification_manipulation') AND v_new_score <= -10.00 THEN 'restricted'
    WHEN p_signal_type = 'manual_restoration' THEN 'active'
    WHEN v_rep.reputation_state = 'restricted' AND p_signal_type <> 'manual_restoration' THEN 'restricted'
    WHEN v_new_score >= 3.00 THEN 'active'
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

-- ---------------------------------------------------------------------------
-- 2. Strict Hazard Lifecycle State-Transition Matrix & Trigger Guard
-- ---------------------------------------------------------------------------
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
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'verified_active'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'verified_active'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'stale'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'stale'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'stale'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
      'repair_reported'::public.hazard_lifecycle_status,
      'rejected'::public.hazard_lifecycle_status
    ])
    WHEN 'reopened'::public.hazard_lifecycle_status THEN p_to = ANY (ARRAY[
      'reopened'::public.hazard_lifecycle_status,
      'verified_active'::public.hazard_lifecycle_status,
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

CREATE OR REPLACE FUNCTION app_internal.enforce_hazard_lifecycle_transition()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.lifecycle_status IS DISTINCT FROM NEW.lifecycle_status THEN
    IF NOT app_internal.is_valid_hazard_lifecycle_transition(OLD.lifecycle_status, NEW.lifecycle_status) THEN
      RAISE EXCEPTION 'Invalid hazard lifecycle transition from % to %.', OLD.lifecycle_status, NEW.lifecycle_status
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_hazards_enforce_lifecycle_transition ON public.hazards;
CREATE TRIGGER trg_hazards_enforce_lifecycle_transition
  BEFORE UPDATE OF lifecycle_status ON public.hazards
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_hazard_lifecycle_transition();

CREATE OR REPLACE FUNCTION app_internal.transition_hazard_lifecycle(
  p_hazard_id uuid,
  p_new_status public.hazard_lifecycle_status,
  p_event_type public.hazard_event_type,
  p_actor_role text,
  p_actor_user_id uuid DEFAULT NULL,
  p_related_report_id uuid DEFAULT NULL,
  p_related_repair_claim_id uuid DEFAULT NULL,
  p_summary_code text DEFAULT NULL
)
RETURNS public.hazards
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_now timestamptz := timezone('utc', now());
  v_hazard public.hazards%ROWTYPE;
  v_prev public.hazard_lifecycle_status;
  v_episode integer;
BEGIN
  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Hazard record % not found.', p_hazard_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_prev := v_hazard.lifecycle_status;
  IF NOT app_internal.is_valid_hazard_lifecycle_transition(v_prev, p_new_status) THEN
    RAISE EXCEPTION 'Disallowed hazard lifecycle transition from % to %.', v_prev, p_new_status
      USING ERRCODE = 'check_violation';
  END IF;

  v_episode := v_hazard.current_lifecycle_episode;

  IF v_prev = 'repair_verified'::public.hazard_lifecycle_status
     AND p_new_status = 'reopened'::public.hazard_lifecycle_status THEN
    v_episode := v_episode + 1;
    UPDATE public.hazards
    SET
      lifecycle_status = p_new_status,
      current_lifecycle_episode = v_episode,
      current_confirmation_epoch = current_confirmation_epoch + 1,
      reopen_count = reopen_count + 1,
      last_reopened_at = v_now,
      updated_at = v_now
    WHERE id = v_hazard.id
    RETURNING * INTO v_hazard;
  ELSIF p_new_status = 'repair_verified'::public.hazard_lifecycle_status THEN
    UPDATE public.hazards
    SET
      lifecycle_status = p_new_status,
      resolved_at = coalesce(resolved_at, v_now),
      updated_at = v_now
    WHERE id = v_hazard.id
    RETURNING * INTO v_hazard;
  ELSE
    UPDATE public.hazards
    SET
      lifecycle_status = p_new_status,
      updated_at = v_now
    WHERE id = v_hazard.id
    RETURNING * INTO v_hazard;
  END IF;

  INSERT INTO public.hazard_events (
    hazard_id,
    event_type,
    previous_lifecycle_status,
    new_lifecycle_status,
    lifecycle_episode,
    actor_role_snapshot,
    actor_user_id,
    related_report_id,
    related_repair_claim_id,
    summary_code,
    occurred_at
  )
  VALUES (
    v_hazard.id,
    p_event_type,
    v_prev,
    p_new_status,
    v_episode,
    left(coalesce(nullif(btrim(p_actor_role), ''), 'system'), 50),
    p_actor_user_id,
    p_related_report_id,
    p_related_repair_claim_id,
    nullif(left(btrim(coalesce(p_summary_code, '')), 100), ''),
    v_now
  );

  RETURN v_hazard;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.is_valid_hazard_lifecycle_transition(public.hazard_lifecycle_status, public.hazard_lifecycle_status) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_internal.is_valid_hazard_lifecycle_transition(public.hazard_lifecycle_status, public.hazard_lifecycle_status) TO authenticated, service_role;

REVOKE ALL ON FUNCTION app_internal.transition_hazard_lifecycle(uuid, public.hazard_lifecycle_status, public.hazard_event_type, text, uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.transition_hazard_lifecycle(uuid, public.hazard_lifecycle_status, public.hazard_event_type, text, uuid, uuid, uuid, text) TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Private Storage upload & delete rules for repair-claim draft evidence
-- ---------------------------------------------------------------------------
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
    )
  );

-- ---------------------------------------------------------------------------
-- 4. Deterministic Before-vs-After Evidence Comparison (NO fake repair % score)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.compare_and_assess_repair_claim(p_repair_claim_id uuid)
RETURNS TABLE (
  repair_claim_id uuid,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  moderation_queued boolean
)
LANGUAGE plpgsql
VOLATILE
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
  v_before_sha text := NULL;
  v_before_dhash text := NULL;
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
  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim % not found for assessment.', p_repair_claim_id
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT h.*, hc.code AS cat_code
  INTO v_hazard
  FROM public.hazards h
  JOIN public.hazard_categories hc ON hc.id = h.category_id
  WHERE h.id = v_claim.hazard_id;

  v_cat_code := v_hazard.cat_code;

  SELECT * INTO v_after
  FROM public.report_images ri
  WHERE ri.id = v_claim.after_image_id
     OR (ri.repair_claim_id = v_claim.id AND ri.evidence_role = 'repair_after')
  ORDER BY (ri.id = v_claim.after_image_id) DESC
  LIMIT 1;
  v_has_after := FOUND;

  IF v_claim.before_image_id IS NOT NULL THEN
    SELECT * INTO v_before FROM public.report_images ri WHERE ri.id = v_claim.before_image_id;
    v_has_before := FOUND;
  END IF;

  IF NOT v_has_before THEN
    SELECT ri.* INTO v_before
    FROM public.hazard_reports hr
    JOIN public.report_images ri
      ON ri.report_id = hr.id
     AND ri.evidence_role = 'hazard_report'
    WHERE hr.hazard_id = v_claim.hazard_id
      AND hr.submission_state = 'submitted'
    ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr.submitted_at DESC NULLS LAST
    LIMIT 1;
    v_has_before := FOUND;
  END IF;

  IF v_claim.observed_location IS NOT NULL AND v_hazard.location IS NOT NULL THEN
    v_distance_meters := round(extensions.ST_Distance(v_claim.observed_location, v_hazard.location)::numeric, 2)::double precision;
    v_within_prox := (v_distance_meters <= 60.0);
    IF NOT v_within_prox THEN
      v_reasons := array_append(v_reasons, 'location_far_from_hazard');
    END IF;
  END IF;

  IF v_has_after THEN
    v_after_sha := coalesce(v_after.server_sha256_checksum, v_after.sha256_checksum);
    v_after_dhash := coalesce(v_after.server_perceptual_hash, v_after.perceptual_hash);

    IF coalesce(v_after.exif_metadata_detected, false) THEN
      v_reasons := array_append(v_reasons, 'exif_metadata_present');
    END IF;
    IF coalesce(v_after.exif_gps_detected, false) THEN
      v_reasons := array_append(v_reasons, 'exif_gps_present');
    END IF;
    IF v_after.server_decoded_width_px IS NOT NULL AND v_after.width_px IS NOT NULL
       AND (abs(v_after.server_decoded_width_px - v_after.width_px) > 2
            OR abs(v_after.server_decoded_height_px - v_after.height_px) > 2) THEN
      v_reasons := array_append(v_reasons, 'client_dimensions_mismatch');
    END IF;

    IF v_has_before THEN
      v_before_sha := coalesce(v_before.server_sha256_checksum, v_before.sha256_checksum);
      v_before_dhash := coalesce(v_before.server_perceptual_hash, v_before.perceptual_hash);

      IF v_before_dhash ~ '^[0-9a-f]{16}$' AND v_after_dhash ~ '^[0-9a-f]{16}$' THEN
        v_before_after_dist := app_internal.hex64_hamming_distance(v_before_dhash, v_after_dhash);
      END IF;

      IF (v_before_sha IS NOT NULL AND v_after_sha = v_before_sha)
         OR (v_before_after_dist IS NOT NULL AND v_before_after_dist <= 2) THEN
        v_same_before_reuse := true;
        v_reasons := array_append(v_reasons, 'possible_before_photo_reuse');
      END IF;
    END IF;

    -- Reuse across unrelated reports or repair claims
    SELECT EXISTS (
      SELECT 1
      FROM public.report_images other_ri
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
        SELECT 1
        FROM public.report_images other_ri
        LEFT JOIN public.hazard_reports other_hr ON other_hr.id = other_ri.report_id
        LEFT JOIN public.repair_claims other_rc ON other_rc.id = other_ri.repair_claim_id
        WHERE other_ri.id <> v_after.id
          AND other_ri.repair_claim_id IS DISTINCT FROM v_claim.id
          AND coalesce(other_hr.submission_state, other_rc.submission_state) = 'submitted'
          AND coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash) ~ '^[0-9a-f]{16}$'
          AND (
            substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 1, 4) = substr(v_after_dhash, 1, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 5, 4) = substr(v_after_dhash, 5, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 9, 4) = substr(v_after_dhash, 9, 4)
            OR substr(coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash), 13, 4) = substr(v_after_dhash, 13, 4)
          )
          AND app_internal.hex64_hamming_distance(
            coalesce(other_ri.server_perceptual_hash, other_ri.perceptual_hash),
            v_after_dhash
          ) <= 4
          AND coalesce(other_hr.hazard_id, other_rc.hazard_id) IS DISTINCT FROM v_claim.hazard_id
      ) INTO v_external_dhash_near;

      IF v_external_dhash_near THEN
        v_reasons := array_append(v_reasons, 'cross_hazard_near_identical_image');
      END IF;
    END IF;
  END IF;

  IF NOT v_has_after OR v_after.validation_status IN ('rejected_format', 'rejected_policy')
     OR v_claim.evidence_processing_status = 'rejected' THEN
    v_reasons := array_append(v_reasons, 'invalid_image_binary');
    v_status := 'technically_invalid';
    v_needs_mod := true;
    v_mod_prio := 'high';
  ELSIF v_claim.evidence_processing_status = 'failed' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_processing_failed');
    v_status := 'processing_failed';
    v_needs_mod := true;
    v_mod_prio := 'normal';
  ELSIF v_after.validation_status = 'pending' OR v_after.fingerprint_trust_state = 'client_unverified' THEN
    v_reasons := array_append(v_reasons, 'fingerprint_pending');
    v_status := 'pending_processing';
  ELSE
    IF v_after.fingerprint_trust_state = 'mismatch_flagged' THEN
      v_reasons := array_append(v_reasons, 'fingerprint_mismatch');
    END IF;

    IF 'fingerprint_mismatch' = ANY(v_reasons)
       OR 'location_far_from_hazard' = ANY(v_reasons)
       OR 'possible_before_photo_reuse' = ANY(v_reasons)
       OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons)
       OR 'cross_hazard_near_identical_image' = ANY(v_reasons)
       OR 'exif_metadata_present' = ANY(v_reasons)
       OR 'client_dimensions_mismatch' = ANY(v_reasons) THEN
      v_status := 'review_required';
      v_needs_mod := true;
      v_mod_prio := CASE
        WHEN 'fingerprint_mismatch' = ANY(v_reasons)
          OR 'possible_before_photo_reuse' = ANY(v_reasons)
          OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons)
        THEN 'high'
        ELSE 'normal'
      END;
    ELSE
      v_reasons := array_append(v_reasons, 'evidence_validated');
      v_status := 'evidence_validated';
    END IF;
  END IF;

  v_comparison := jsonb_build_object(
    'comparison_version', 'deterministic_v1',
    'hazard_category_code', v_cat_code,
    'has_before_reference', v_has_before,
    'has_after_evidence', v_has_after,
    'distance_from_hazard_meters', v_distance_meters,
    'within_proximity_threshold', v_within_prox,
    'before_after_dhash_hamming', v_before_after_dist,
    'possible_before_photo_reuse', v_same_before_reuse,
    'external_sha_reuse_detected', v_external_sha_reuse,
    'external_near_image_match', v_external_dhash_near,
    'after_fingerprint_trust_state', CASE WHEN v_has_after THEN v_after.fingerprint_trust_state ELSE 'missing' END,
    'assessed_at', v_now
  );

  SELECT coalesce(array_agg(DISTINCT r ORDER BY r), ARRAY[]::text[]) INTO v_reasons FROM unnest(v_reasons) AS r;

  UPDATE public.repair_claims
  SET
    before_image_id = coalesce(before_image_id, CASE WHEN v_has_before THEN v_before.id ELSE NULL END),
    evidence_assessment_status = v_status,
    evidence_assessment_reasons = v_reasons,
    evidence_assessed_at = v_now,
    before_after_comparison = v_comparison,
    review_state = CASE
      WHEN v_status = 'technically_invalid' AND review_state = 'pending_verification'
        THEN 'disputed'::public.repair_claim_review_state
      WHEN v_status = 'review_required' AND review_state = 'pending_verification'
        AND ('possible_before_photo_reuse' = ANY(v_reasons) OR 'fingerprint_mismatch' = ANY(v_reasons) OR 'duplicate_evidence_reuse_detected' = ANY(v_reasons))
        THEN 'under_review'::public.repair_claim_review_state
      ELSE review_state
    END,
    updated_at = v_now
  WHERE id = v_claim.id;

  IF v_needs_mod AND v_claim.submission_state = 'submitted' THEN
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type,
      v_claim.id,
      NULL,
      v_claim.hazard_id,
      v_mod_prio,
      v_reasons,
      'Repair claim evidence assessment status: ' || v_status || '.',
      v_claim.evidence_processing_status::text
    );
  END IF;

  RETURN QUERY SELECT v_claim.id, v_status, v_reasons, v_needs_mod;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.compare_and_assess_repair_claim(uuid) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Extend worker queue claiming & completion for `hazard_report` and `repair_evidence`
-- ---------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.worker_claim_evidence_jobs(text, integer, integer);
DROP FUNCTION IF EXISTS app_internal.claim_evidence_processing_jobs(text, integer, integer);

CREATE FUNCTION app_internal.claim_evidence_processing_jobs(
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
  -- 1. Recover expired leases for both hazard reports and repair claims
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

  -- 2. Claim ready jobs via SKIP LOCKED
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
    ELSIF v_job.j_report_id IS NOT NULL THEN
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

CREATE FUNCTION public.worker_claim_evidence_jobs(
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
  SELECT *
  FROM app_internal.claim_evidence_processing_jobs(
    p_worker_id,
    p_limit,
    p_lease_seconds
  );
END;
$$;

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
  v_repair_assess record;
  v_delay_sec integer;
  v_clean_err_code text := left(btrim(coalesce(p_error_code, '')), 64);
  v_clean_err_msg text := left(btrim(coalesce(p_error_summary, '')), 300);
  v_sha text := lower(btrim(coalesce(p_server_sha256, '')));
  v_dhash text := lower(btrim(coalesce(p_server_dhash, '')));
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

    IF v_job.job_kind = 'repair_evidence' AND v_job.repair_claim_id IS NOT NULL THEN
      -- Repair evidence NEVER triggers Phase 7 duplicate-hazard merging
      IF v_img.sha256_checksum <> v_sha
         OR (v_img.perceptual_hash IS NOT NULL AND app_internal.hex64_hamming_distance(v_img.perceptual_hash, v_dhash) > 2)
         OR (p_decoded_width IS NOT NULL AND v_img.width_px IS NOT NULL
             AND (abs(p_decoded_width - v_img.width_px) > 2 OR abs(p_decoded_height - v_img.height_px) > 2)) THEN
        v_trust := 'mismatch_flagged';
      ELSE
        v_trust := 'server_verified';
      END IF;

      UPDATE public.report_images
      SET
        server_sha256_checksum = v_sha,
        server_perceptual_hash = v_dhash,
        perceptual_hash = coalesce(perceptual_hash, v_dhash),
        perceptual_hash_algorithm = 'dhash_v1',
        fingerprint_trust_state = v_trust,
        fingerprint_verified_at = v_now,
        updated_at = v_now
      WHERE id = v_img.id;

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

    -- Hazard report job branch (existing Phase 9 behavior)
    SELECT * INTO v_match_res
    FROM app_internal.record_server_verified_fingerprints(
      v_job.report_id,
      v_sha,
      v_dhash,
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

REVOKE ALL ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.claim_evidence_processing_jobs(text, integer, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.worker_claim_evidence_jobs(text, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Citizen Repair Claim Draft -> Upload -> Finalize -> Withdraw RPCs
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_repair_claim_draft(
  p_idempotency_key text,
  p_hazard_id uuid,
  p_latitude double precision DEFAULT NULL,
  p_longitude double precision DEFAULT NULL,
  p_location_source text DEFAULT 'hazard_pin_verified',
  p_gps_accuracy_meters double precision DEFAULT NULL,
  p_claim_notes text DEFAULT NULL,
  p_image_extension text DEFAULT 'webp'
)
RETURNS TABLE (
  repair_claim_id uuid,
  hazard_id uuid,
  submission_state text,
  storage_bucket text,
  suggested_object_path text,
  already_submitted boolean
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_idem text := btrim(coalesce(p_idempotency_key, ''));
  v_ext text := lower(btrim(coalesce(p_image_extension, 'webp')));
  v_notes text := nullif(btrim(coalesce(p_claim_notes, '')), '');
  v_loc_source text := coalesce(nullif(btrim(coalesce(p_location_source, '')), ''), 'hazard_pin_verified');
  v_policy app_internal.reporting_policy%ROWTYPE;
  v_eligibility record;
  v_rep_state text := 'neutral';
  v_hazard public.hazards%ROWTYPE;
  v_existing public.repair_claims%ROWTYPE;
  v_active_drafts integer := 0;
  v_hour_count integer := 0;
  v_day_count integer := 0;
  v_obs_lat double precision;
  v_obs_lon double precision;
  v_obs_pt extensions.geography(Point, 4326);
  v_dist_m double precision;
  v_claim_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to create a repair claim draft.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF char_length(v_idem) < 8 OR char_length(v_idem) > 128 THEN
    RAISE EXCEPTION 'Valid client_idempotency_key (8..128 chars) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Target hazard identifier is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_ext NOT IN ('jpg', 'jpeg', 'png', 'webp') THEN
    RAISE EXCEPTION 'Allowed photo extensions are jpg, png, or webp.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_loc_source NOT IN ('browser_gps', 'gps_adjusted', 'manual_pin', 'hazard_pin_verified') THEN
    RAISE EXCEPTION 'Invalid repair claim location source.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_notes IS NOT NULL AND char_length(v_notes) > 1000 THEN
    RAISE EXCEPTION 'Repair notes cannot exceed 1000 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM auth.users au
    WHERE au.id = v_user_id
      AND au.email_confirmed_at IS NOT NULL
      AND au.deleted_at IS NULL
      AND coalesce(au.banned_until <= v_now, true)
  ) THEN
    RAISE EXCEPTION 'Confirmed active account is required to submit a repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
  FROM public.user_reputation ur WHERE ur.user_id = v_user_id;
  IF v_rep_state = 'restricted' THEN
    RAISE EXCEPTION 'Repair claim submissions are temporarily restricted for this account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_repair_claim:' || v_user_id::text));

  SELECT * INTO v_policy FROM app_internal.reporting_policy WHERE id = true;
  SELECT es.is_eligible, es.eligibility_reason INTO v_eligibility
  FROM app_internal.get_reporting_eligibility_state(v_user_id) es;

  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Repair claim submissions are currently restricted to approved pilot test accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Idempotency retry recovery
  SELECT * INTO v_existing
  FROM public.repair_claims rc
  WHERE rc.claimant_id = v_user_id
    AND rc.client_idempotency_key = v_idem;

  IF FOUND THEN
    RETURN QUERY SELECT
      v_existing.id,
      v_existing.hazard_id,
      v_existing.submission_state,
      'private-evidence-originals'::text,
      v_user_id::text || '/repair-claims/' || v_existing.id::text || '/repair_after.' || v_ext,
      (v_existing.submission_state = 'submitted');
    RETURN;
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.canonical_hazard_id IS NOT NULL THEN
    RAISE EXCEPTION 'Published canonical hazard record not found.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_hazard.lifecycle_status NOT IN (
    'reported'::public.hazard_lifecycle_status,
    'verified_active'::public.hazard_lifecycle_status,
    'stale'::public.hazard_lifecycle_status,
    'reopened'::public.hazard_lifecycle_status
  ) THEN
    RAISE EXCEPTION 'Hazard is not open for a new repair claim in lifecycle status %.', v_hazard.lifecycle_status
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.repair_claims rc
    WHERE rc.hazard_id = v_hazard.id
      AND rc.submission_state = 'submitted'
      AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
  ) THEN
    RAISE EXCEPTION 'An active repair claim is already open for this hazard.'
      USING ERRCODE = 'unique_violation';
  END IF;

  -- Rate & active draft guards (shared pilot limits)
  SELECT count(*)::integer INTO v_active_drafts
  FROM public.repair_claims rc
  WHERE rc.claimant_id = v_user_id
    AND rc.submission_state = 'draft_pending_evidence'
    AND (rc.expires_at IS NULL OR rc.expires_at > v_now);

  IF v_active_drafts >= v_policy.max_active_drafts THEN
    RAISE EXCEPTION 'Too many unsubmitted repair claim drafts active (maximum %).', v_policy.max_active_drafts
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_hour_count
  FROM public.repair_claims rc
  WHERE rc.claimant_id = v_user_id
    AND rc.submission_state = 'submitted'
    AND rc.submitted_at >= (v_now - interval '1 hour');
  IF v_hour_count >= v_policy.max_reports_per_hour THEN
    RAISE EXCEPTION 'Hourly repair claim limit reached (% per hour).', v_policy.max_reports_per_hour
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT count(*)::integer INTO v_day_count
  FROM public.repair_claims rc
  WHERE rc.claimant_id = v_user_id
    AND rc.submission_state = 'submitted'
    AND rc.submitted_at >= (v_now - interval '24 hours');
  IF v_day_count >= v_policy.max_reports_per_day THEN
    RAISE EXCEPTION 'Daily repair claim limit reached (% per 24 hours).', v_policy.max_reports_per_day
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_latitude IS NOT NULL AND p_longitude IS NOT NULL THEN
    IF p_latitude < -90 OR p_latitude > 90 OR p_longitude < -180 OR p_longitude > 180 THEN
      RAISE EXCEPTION 'Repair observation coordinates are outside valid WGS84 bounds.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_obs_lat := p_latitude;
    v_obs_lon := p_longitude;
    v_obs_pt := extensions.ST_SetSRID(extensions.ST_MakePoint(v_obs_lon, v_obs_lat), 4326)::extensions.geography;
    v_dist_m := extensions.ST_Distance(v_obs_pt, v_hazard.location);
    IF v_dist_m > 250.0 THEN
      RAISE EXCEPTION 'Provided observation coordinates are more than 250 meters from the hazard record.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  ELSE
    v_obs_lat := v_hazard.latitude;
    v_obs_lon := v_hazard.longitude;
    v_obs_pt := v_hazard.location;
    v_loc_source := 'hazard_pin_verified';
  END IF;

  INSERT INTO public.repair_claims (
    hazard_id,
    claimant_id,
    claim_notes,
    submission_state,
    client_idempotency_key,
    lifecycle_episode,
    pre_claim_hazard_lifecycle_status,
    observed_latitude,
    observed_longitude,
    observed_location,
    gps_accuracy_meters,
    location_source,
    pilot_area_id,
    canonical_hazard_snapshot_id,
    expires_at
  )
  VALUES (
    v_hazard.id,
    v_user_id,
    v_notes,
    'draft_pending_evidence',
    v_idem,
    v_hazard.current_lifecycle_episode,
    v_hazard.lifecycle_status,
    v_obs_lat,
    v_obs_lon,
    v_obs_pt,
    p_gps_accuracy_meters,
    v_loc_source,
    v_hazard.pilot_area_id,
    v_hazard.id,
    v_now + make_interval(mins => v_policy.draft_ttl_minutes)
  )
  RETURNING id INTO v_claim_id;

  RETURN QUERY SELECT
    v_claim_id,
    v_hazard.id,
    'draft_pending_evidence'::text,
    'private-evidence-originals'::text,
    v_user_id::text || '/repair-claims/' || v_claim_id::text || '/repair_after.' || v_ext,
    false;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_repair_claim(
  p_repair_claim_id uuid,
  p_storage_object_path text,
  p_mime_type text,
  p_width_px integer,
  p_height_px integer,
  p_sha256_checksum text,
  p_capture_source text DEFAULT 'gallery_file',
  p_perceptual_hash text DEFAULT NULL,
  p_perceptual_hash_algorithm text DEFAULT NULL,
  p_claimed_repaired_at timestamptz DEFAULT NULL
)
RETURNS TABLE (
  repair_claim_id uuid,
  hazard_id uuid,
  submission_state text,
  review_state public.repair_claim_review_state,
  submitted_at timestamptz,
  image_id uuid,
  file_size_bytes bigint,
  already_submitted boolean
)
LANGUAGE plpgsql
VOLATILE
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
    RAISE EXCEPTION 'Authentication is required to finalize a repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_repair_claim_id IS NULL OR p_storage_object_path IS NULL THEN
    RAISE EXCEPTION 'Repair claim ID and storage object path are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_repair_claim:' || v_user_id::text));

  SELECT * INTO v_policy FROM app_internal.reporting_policy WHERE id = true;
  SELECT es.is_eligible INTO v_eligibility FROM app_internal.get_reporting_eligibility_state(v_user_id) es;
  IF NOT v_eligibility.is_eligible THEN
    RAISE EXCEPTION 'Repair claim submissions are currently restricted to approved pilot test accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
    AND rc.claimant_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim draft was not found or access is denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_claim.submission_state = 'submitted' THEN
    SELECT * INTO v_existing_img
    FROM public.report_images ri
    WHERE ri.repair_claim_id = v_claim.id
      AND ri.evidence_role = 'repair_after'
    LIMIT 1;

    RETURN QUERY SELECT
      v_claim.id,
      v_claim.hazard_id,
      v_claim.submission_state,
      v_claim.review_state,
      v_claim.submitted_at,
      v_existing_img.id,
      v_existing_img.file_size_bytes,
      true;
    RETURN;
  END IF;

  IF v_claim.submission_state <> 'draft_pending_evidence' THEN
    RAISE EXCEPTION 'This repair claim draft has already been withdrawn or superseded.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.expires_at IS NOT NULL AND v_claim.expires_at <= v_now THEN
    RAISE EXCEPTION 'Repair claim draft expired before photo upload was finalized.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_claim.hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.canonical_hazard_id IS NOT NULL
     OR v_hazard.lifecycle_status NOT IN (
       'reported'::public.hazard_lifecycle_status,
       'verified_active'::public.hazard_lifecycle_status,
       'stale'::public.hazard_lifecycle_status,
       'reopened'::public.hazard_lifecycle_status
     ) THEN
    RAISE EXCEPTION 'Target hazard is no longer open for a repair claim.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.repair_claims rc
    WHERE rc.hazard_id = v_hazard.id
      AND rc.id <> v_claim.id
      AND rc.submission_state = 'submitted'
      AND rc.review_state IN ('pending_verification', 'under_review', 'disputed')
  ) THEN
    RAISE EXCEPTION 'Another repair claim is already open for this hazard.'
      USING ERRCODE = 'unique_violation';
  END IF;

  IF position('..' in p_storage_object_path) > 0
     OR array_length(storage.foldername(p_storage_object_path), 1) <> 3
     OR (storage.foldername(p_storage_object_path))[1] <> v_user_id::text
     OR (storage.foldername(p_storage_object_path))[2] <> 'repair-claims'
     OR (storage.foldername(p_storage_object_path))[3] <> v_claim.id::text THEN
    RAISE EXCEPTION 'Uploaded repair photograph path does not match this repair claim draft.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_mime := lower(btrim(coalesce(p_mime_type, '')));
  IF v_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') THEN
    RAISE EXCEPTION 'Unsupported image MIME type.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_width_px IS NULL OR p_width_px < 1 OR p_width_px > 16384
     OR p_height_px IS NULL OR p_height_px < 1 OR p_height_px > 16384 THEN
    RAISE EXCEPTION 'Image dimensions must be between 1 and 16384 pixels.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_checksum := lower(btrim(coalesce(p_sha256_checksum, '')));
  IF v_checksum !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF p_perceptual_hash IS NOT NULL AND btrim(p_perceptual_hash) <> '' THEN
    v_dhash := lower(btrim(p_perceptual_hash));
    IF v_dhash !~ '^[0-9a-f]{16}$' THEN
      RAISE EXCEPTION 'Invalid perceptual hash format.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
    v_dhash_alg := lower(btrim(coalesce(p_perceptual_hash_algorithm, 'dhash_v1')));
    IF v_dhash_alg <> 'dhash_v1' THEN
      RAISE EXCEPTION 'Unsupported perceptual hash algorithm.'
        USING ERRCODE = 'invalid_parameter_value';
    END IF;
  END IF;

  IF p_capture_source IS NULL OR p_capture_source NOT IN ('camera_capture', 'gallery_file') THEN
    RAISE EXCEPTION 'Invalid capture_source value.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claimed_at > (v_now + interval '5 minutes') THEN
    RAISE EXCEPTION 'claimed_repaired_at cannot be in the future.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT o.id, o.owner, o.owner_id, o.metadata INTO v_storage_obj
  FROM storage.objects o
  WHERE o.bucket_id = 'private-evidence-originals'
    AND o.name = p_storage_object_path
    AND coalesce(o.is_delete_marker, false) = false;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Uploaded repair photograph was not found in private storage.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF (v_storage_obj.owner IS DISTINCT FROM v_user_id)
     AND (v_storage_obj.owner_id IS DISTINCT FROM v_user_id::text) THEN
    RAISE EXCEPTION 'Uploaded repair photograph ownership could not be verified.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  BEGIN
    v_actual_bytes := (v_storage_obj.metadata->>'size')::bigint;
  EXCEPTION
    WHEN invalid_text_representation THEN v_actual_bytes := NULL;
  END;

  IF v_actual_bytes IS NULL OR v_actual_bytes < 1 OR v_actual_bytes > v_policy.max_image_bytes THEN
    RAISE EXCEPTION 'Uploaded photograph size (% bytes) violates the 1 MiB limit.', coalesce(v_actual_bytes, 0)
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_actual_mime := lower(btrim(coalesce(v_storage_obj.metadata->>'mimetype', '')));
  IF v_actual_mime = 'image/jpg' THEN v_actual_mime := 'image/jpeg'; END IF;
  IF v_actual_mime NOT IN ('image/jpeg', 'image/png', 'image/webp') OR v_actual_mime <> v_mime THEN
    RAISE EXCEPTION 'Uploaded photograph MIME type in storage does not match allowed format.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  -- Locate best baseline hazard photo as before_image_id reference
  SELECT ri.id INTO v_before_img_id
  FROM public.hazard_reports hr
  JOIN public.report_images ri ON ri.report_id = hr.id AND ri.evidence_role = 'hazard_report'
  WHERE hr.hazard_id = v_hazard.id
    AND hr.submission_state = 'submitted'
  ORDER BY (ri.fingerprint_trust_state = 'server_verified') DESC, hr.submitted_at DESC NULLS LAST
  LIMIT 1;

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
    before_image_id = v_before_img_id,
    after_image_id = v_image_id,
    submission_state = 'submitted',
    review_state = 'pending_verification'::public.repair_claim_review_state,
    claimed_repaired_at = v_claimed_at,
    server_submitted_at = v_now,
    submitted_at = v_now,
    expires_at = NULL,
    evidence_processing_status = 'pending'::public.evidence_processing_status,
    evidence_assessment_status = 'pending_processing',
    evidence_assessment_reasons = ARRAY['fingerprint_pending']::text[],
    evidence_assessed_at = v_now,
    pre_claim_hazard_lifecycle_status = v_hazard.lifecycle_status,
    updated_at = v_now
  WHERE id = v_claim.id;

  -- Transition hazard to repair_reported (never auto-resolves!) and record event
  PERFORM app_internal.transition_hazard_lifecycle(
    v_hazard.id,
    'repair_reported'::public.hazard_lifecycle_status,
    'repair_claimed'::public.hazard_event_type,
    'citizen',
    v_user_id,
    NULL,
    v_claim.id,
    'citizen_repair_claim_submitted'
  );

  -- Atomically enqueue worker verification job (`job_kind = 'repair_evidence'`)
  INSERT INTO app_internal.evidence_processing_jobs (
    report_id,
    repair_claim_id,
    job_kind,
    image_id,
    storage_bucket,
    storage_object_path,
    expected_mime_type,
    expected_file_size_bytes,
    expected_sha256,
    image_version,
    status
  )
  VALUES (
    NULL,
    v_claim.id,
    'repair_evidence',
    v_image_id,
    'private-evidence-originals',
    p_storage_object_path,
    v_mime,
    v_actual_bytes,
    v_checksum,
    1,
    'queued'
  )
  ON CONFLICT ON CONSTRAINT uq_epj_image_version DO NOTHING;

  PERFORM app_internal.compare_and_assess_repair_claim(v_claim.id);

  RETURN QUERY SELECT
    v_claim.id,
    v_hazard.id,
    'submitted'::text,
    'pending_verification'::public.repair_claim_review_state,
    v_now,
    v_image_id,
    v_actual_bytes,
    false;
END;
$$;

CREATE OR REPLACE FUNCTION public.discard_draft_repair_claim(p_repair_claim_id uuid)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF v_user_id IS NULL OR p_repair_claim_id IS NULL THEN
    RETURN false;
  END IF;

  UPDATE public.repair_claims
  SET
    submission_state = 'withdrawn',
    withdrawn_at = v_now,
    expires_at = NULL,
    updated_at = v_now
  WHERE id = p_repair_claim_id
    AND claimant_id = v_user_id
    AND submission_state = 'draft_pending_evidence';

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.withdraw_my_repair_claim(
  p_repair_claim_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS TABLE (
  repair_claim_id uuid,
  hazard_id uuid,
  submission_state text,
  hazard_lifecycle_status public.hazard_lifecycle_status
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
  v_claim public.repair_claims%ROWTYPE;
  v_hazard public.hazards%ROWTYPE;
  v_restore public.hazard_lifecycle_status;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to withdraw your repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
    AND rc.claimant_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Repair claim not found or access denied.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF v_claim.submission_state <> 'submitted'
     OR v_claim.review_state NOT IN ('pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state) THEN
    RAISE EXCEPTION 'Only open unverified repair claims can be withdrawn by the claimant.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  UPDATE public.repair_claims
  SET
    submission_state = 'withdrawn',
    withdrawn_at = v_now,
    decision_reason = coalesce(nullif(left(btrim(coalesce(p_reason, '')), 500), ''), 'Withdrawn by claimant'),
    updated_at = v_now
  WHERE id = v_claim.id;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_claim.hazard_id
  FOR UPDATE;

  IF v_hazard.lifecycle_status IN ('repair_reported'::public.hazard_lifecycle_status, 'awaiting_verification'::public.hazard_lifecycle_status) THEN
    v_restore := coalesce(v_claim.pre_claim_hazard_lifecycle_status, 'reported'::public.hazard_lifecycle_status);
    IF v_restore NOT IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status) THEN
      v_restore := 'reported'::public.hazard_lifecycle_status;
    END IF;
    v_hazard := app_internal.transition_hazard_lifecycle(
      v_hazard.id,
      v_restore,
      'status_changed'::public.hazard_event_type,
      'citizen',
      v_user_id,
      NULL,
      v_claim.id,
      'repair_claim_withdrawn_by_claimant'
    );
  END IF;

  UPDATE app_internal.moderation_review_queue
  SET review_state = 'dismissed', updated_at = v_now
  WHERE target_type = 'repair_claim'::public.moderation_target_type
    AND target_id = v_claim.id
    AND review_state IN ('pending', 'in_review');

  RETURN QUERY SELECT v_claim.id, v_hazard.id, 'withdrawn'::text, v_hazard.lifecycle_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_my_repair_claims(
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  repair_claim_id uuid,
  hazard_id uuid,
  category_code text,
  category_name_en text,
  category_name_te text,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  submission_state text,
  review_state public.repair_claim_review_state,
  evidence_processing_status public.evidence_processing_status,
  evidence_assessment_status text,
  evidence_assessment_reasons text[],
  claim_notes text,
  claimed_repaired_at timestamptz,
  submitted_at timestamptz,
  decided_at timestamptz,
  decision_reason text,
  storage_bucket text,
  storage_object_path text,
  total_count bigint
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
    RAISE EXCEPTION 'Authentication is required to list your repair claims.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 50.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    rc.id AS repair_claim_id,
    rc.hazard_id,
    hc.code AS category_code,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    h.lifecycle_status AS hazard_lifecycle_status,
    rc.submission_state,
    rc.review_state,
    rc.evidence_processing_status,
    rc.evidence_assessment_status,
    rc.evidence_assessment_reasons,
    rc.claim_notes,
    rc.claimed_repaired_at,
    rc.submitted_at,
    rc.decided_at,
    rc.decision_reason,
    ri.storage_bucket,
    ri.storage_object_path,
    count(*) OVER () AS total_count
  FROM public.repair_claims rc
  JOIN public.hazards h ON h.id = rc.hazard_id
  JOIN public.hazard_categories hc ON hc.id = h.category_id
  LEFT JOIN public.report_images ri
    ON ri.repair_claim_id = rc.id
   AND ri.evidence_role = 'repair_after'
  WHERE rc.claimant_id = v_user_id
    AND rc.submission_state <> 'draft_pending_evidence'
  ORDER BY rc.submitted_at DESC NULLS LAST, rc.created_at DESC
  LIMIT p_limit
  OFFSET greatest(coalesce(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.create_repair_claim_draft(text, uuid, double precision, double precision, text, double precision, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finalize_repair_claim(uuid, text, text, integer, integer, text, text, text, text, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.discard_draft_repair_claim(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.withdraw_my_repair_claim(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_my_repair_claims(integer, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_repair_claim_draft(text, uuid, double precision, double precision, text, double precision, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_repair_claim(uuid, text, text, integer, integer, text, text, text, text, timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.discard_draft_repair_claim(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.withdraw_my_repair_claim(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_my_repair_claims(integer, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- 7. Independent Repair Verification, Status Inspection & Reopening Requests
-- ---------------------------------------------------------------------------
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
  has_pending_reopening_request boolean
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, auth, app_internal
AS $$
DECLARE
  v_user_id uuid := auth.uid();
  v_now timestamptz := timezone('utc', now());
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
  v_account_ok boolean := false;
  v_rep_state text := 'neutral';
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_can_submit boolean := false;
  v_submit_reason text := 'unauthenticated';
  v_can_verify boolean := false;
  v_verify_reason text := 'unauthenticated';
  v_can_reopen boolean := false;
  v_reopen_reason text := 'unauthenticated';
  v_has_reopen_req boolean := false;
BEGIN
  IF p_hazard_id IS NULL THEN
    RAISE EXCEPTION 'Hazard ID is required.'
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

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.hazard_id = v_hazard.id
    AND rc.submission_state = 'submitted'
    AND rc.review_state IN ('pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state)
  ORDER BY rc.submitted_at DESC NULLS LAST
  LIMIT 1;
  v_has_claim := FOUND;

  IF NOT v_has_claim AND v_hazard.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status THEN
    SELECT * INTO v_claim
    FROM public.repair_claims rc
    WHERE rc.hazard_id = v_hazard.id
      AND rc.submission_state = 'submitted'
      AND rc.review_state = 'verified'::public.repair_claim_review_state
    ORDER BY rc.decided_at DESC NULLS LAST, rc.submitted_at DESC NULLS LAST
    LIMIT 1;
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

  SELECT EXISTS (
    SELECT 1 FROM public.hazard_reopening_requests rr
    WHERE rr.hazard_id = v_hazard.id AND rr.review_state = 'pending_review'
  ) INTO v_has_reopen_req;

  IF v_user_id IS NOT NULL THEN
    v_is_my_claim := (v_has_claim AND v_claim.claimant_id = v_user_id);

    IF v_has_claim THEN
      SELECT rv.verification_outcome, rv.verification_notes
      INTO v_my_out, v_my_note
      FROM public.repair_verifications rv
      WHERE rv.repair_claim_id = v_claim.id
        AND rv.verifier_id = v_user_id;
    END IF;

    SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
    INTO v_account_ok
    FROM auth.users au WHERE au.id = v_user_id;

    SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
    FROM public.user_reputation ur WHERE ur.user_id = v_user_id;

    SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
    FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;

    SELECT EXISTS (
      SELECT 1 FROM app_internal.reporting_allowlist ra
      WHERE ra.user_id = v_user_id AND ra.is_active = true
    ) INTO v_allowlisted;

    IF NOT coalesce(v_account_ok, false) THEN
      v_submit_reason := 'account_unconfirmed';
      v_verify_reason := 'account_unconfirmed';
      v_reopen_reason := 'account_unconfirmed';
    ELSIF v_rep_state = 'restricted' THEN
      v_submit_reason := 'account_restricted';
      v_verify_reason := 'account_restricted';
      v_reopen_reason := 'account_restricted';
    ELSIF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
      v_submit_reason := 'not_on_pilot_allowlist';
      v_verify_reason := 'not_on_pilot_allowlist';
      v_reopen_reason := 'not_on_pilot_allowlist';
    ELSE
      -- Can submit new repair claim?
      IF v_hazard.lifecycle_status IN ('reported'::public.hazard_lifecycle_status, 'verified_active'::public.hazard_lifecycle_status, 'stale'::public.hazard_lifecycle_status, 'reopened'::public.hazard_lifecycle_status)
         AND NOT (v_has_claim AND v_claim.review_state IN ('pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state)) THEN
        v_can_submit := true;
        v_submit_reason := 'eligible';
      ELSIF v_hazard.lifecycle_status = 'repair_verified'::public.hazard_lifecycle_status THEN
        v_submit_reason := 'already_repair_verified';
      ELSE
        v_submit_reason := 'open_repair_claim_exists';
      END IF;

      -- Can verify active claim?
      IF NOT v_has_claim OR v_claim.review_state = 'verified'::public.repair_claim_review_state THEN
        v_verify_reason := 'no_open_repair_claim';
      ELSIF v_is_my_claim THEN
        v_verify_reason := 'self_claimant';
      ELSE
        v_can_verify := true;
        v_verify_reason := 'eligible';
      END IF;

      -- Can request reopening?
      IF v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
        v_reopen_reason := 'not_repair_verified';
      ELSIF EXISTS (
        SELECT 1 FROM public.hazard_reopening_requests rr
        WHERE rr.hazard_id = v_hazard.id AND rr.requester_id = v_user_id AND rr.review_state = 'pending_review'
      ) THEN
        v_reopen_reason := 'reopening_already_pending';
      ELSE
        v_can_reopen := true;
        v_reopen_reason := 'eligible';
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
      WHEN v_has_claim AND (
        (v_user_id IS NOT NULL AND v_claim.claimant_id = v_user_id)
        OR app_internal.current_user_has_any_role(ARRAY['moderator', 'administrator']::public.app_role[])
      ) THEN v_claim.claim_notes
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
    v_has_reopen_req;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_repair_verification(
  p_repair_claim_id uuid,
  p_outcome public.repair_verification_outcome,
  p_note text DEFAULT NULL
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
  v_rep_state text := 'neutral';
  v_weight numeric(4, 2) := 0.50;
  v_account_ok boolean := false;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_is_orig_reporter boolean := false;
  v_existing public.repair_verifications%ROWTYPE;
  v_has_existing boolean := false;
  v_hour_actions integer := 0;
  v_c_repaired integer := 0;
  v_c_incomplete integer := 0;
  v_c_still integer := 0;
  v_c_inconclusive integer := 0;
  v_weighted_repaired numeric(8, 2) := 0.00;
  v_new_claim_state public.repair_claim_review_state;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to verify a repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_repair_claim_id IS NULL OR p_outcome IS NULL THEN
    RAISE EXCEPTION 'Repair claim ID and verification outcome are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_note IS NOT NULL AND char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'Verification notes cannot exceed 1000 characters.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_repair_verify:' || v_user_id::text || ':' || p_repair_claim_id::text));

  SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
  INTO v_account_ok
  FROM auth.users au WHERE au.id = v_user_id;

  IF NOT coalesce(v_account_ok, false) THEN
    RAISE EXCEPTION 'Confirmed active account is required for repair verification.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
  FROM public.user_reputation ur WHERE ur.user_id = v_user_id;

  IF v_rep_state = 'restricted' THEN
    RAISE EXCEPTION 'Repair verification is temporarily restricted for this account.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_claim
  FROM public.repair_claims rc
  WHERE rc.id = p_repair_claim_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_claim.submission_state <> 'submitted'
     OR v_claim.review_state NOT IN ('pending_verification'::public.repair_claim_review_state, 'under_review'::public.repair_claim_review_state, 'disputed'::public.repair_claim_review_state) THEN
    RAISE EXCEPTION 'Open repair claim not found for community verification.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_claim.claimant_id = v_user_id THEN
    RAISE EXCEPTION 'You cannot verify your own repair claim.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = v_claim.hazard_id
  FOR UPDATE;

  IF NOT FOUND OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status THEN
    RAISE EXCEPTION 'Published hazard for this repair claim was not found.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
  FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;

  SELECT EXISTS (
    SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true
  ) INTO v_allowlisted;

  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Repair verification is currently restricted to approved pilot test accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- Throttling & edit guard
  SELECT count(*)::integer INTO v_hour_actions
  FROM app_internal.repair_verification_action_log l
  WHERE l.user_id = v_user_id AND l.created_at >= (v_now - interval '1 hour');

  IF v_hour_actions >= 15 THEN
    RAISE EXCEPTION 'Hourly repair verification limit reached (15 actions per hour).'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_existing
  FROM public.repair_verifications rv
  WHERE rv.repair_claim_id = v_claim.id
    AND rv.verifier_id = v_user_id
  FOR UPDATE;
  v_has_existing := FOUND;

  IF v_has_existing THEN
    IF v_existing.updated_at > (v_now - interval '20 seconds') THEN
      RAISE EXCEPTION 'Please wait at least 20 seconds before updating your repair verification.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF v_existing.edit_count >= 3 THEN
      RAISE EXCEPTION 'Maximum verification update count reached for this repair claim.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.hazard_reports hr
    WHERE hr.hazard_id = v_hazard.id
      AND hr.reporter_id = v_user_id
      AND hr.submission_state = 'submitted'
  ) INTO v_is_orig_reporter;

  v_weight := CASE
    WHEN v_rep_state = 'active' THEN 1.00
    ELSE 0.50
  END;

  IF v_has_existing THEN
    UPDATE public.repair_verifications
    SET
      verification_outcome = p_outcome,
      verification_notes = v_note,
      verifier_reputation_snapshot = v_rep_state,
      vote_weight = v_weight,
      is_original_hazard_reporter = v_is_orig_reporter,
      edit_count = edit_count + 1,
      observed_at = v_now,
      updated_at = v_now
    WHERE id = v_existing.id;
  ELSE
    INSERT INTO public.repair_verifications (
      repair_claim_id,
      verifier_id,
      verification_outcome,
      verification_notes,
      observed_at,
      lifecycle_episode,
      verifier_reputation_snapshot,
      vote_weight,
      is_original_hazard_reporter,
      edit_count
    )
    VALUES (
      v_claim.id,
      v_user_id,
      p_outcome,
      v_note,
      v_now,
      v_claim.lifecycle_episode,
      v_rep_state,
      v_weight,
      v_is_orig_reporter,
      0
    );
  END IF;

  INSERT INTO app_internal.repair_verification_action_log (user_id, repair_claim_id, verification_outcome, action_kind)
  VALUES (v_user_id, v_claim.id, p_outcome, CASE WHEN v_has_existing THEN 'updated' ELSE 'created' END);

  -- Compute deterministic tally (NO auto-resolution!)
  SELECT
    count(*) FILTER (WHERE rv.verification_outcome = 'confirmed_repaired')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'incomplete_repair')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'still_damaged')::integer,
    count(*) FILTER (WHERE rv.verification_outcome = 'inconclusive')::integer,
    coalesce(sum(rv.vote_weight) FILTER (WHERE rv.verification_outcome = 'confirmed_repaired'), 0.00)
  INTO v_c_repaired, v_c_incomplete, v_c_still, v_c_inconclusive, v_weighted_repaired
  FROM public.repair_verifications rv
  WHERE rv.repair_claim_id = v_claim.id;

  IF (v_c_still + v_c_incomplete) > 0 AND v_c_repaired > 0 THEN
    v_new_claim_state := 'disputed'::public.repair_claim_review_state;
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type,
      v_claim.id,
      NULL,
      v_hazard.id,
      'high',
      ARRAY['conflicting_repair_verifications']::text[],
      'Conflicting citizen verification feedback on repair claim.',
      v_claim.evidence_processing_status::text
    );
  ELSIF v_c_still > 0 OR v_c_incomplete > 0 THEN
    v_new_claim_state := 'disputed'::public.repair_claim_review_state;
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type,
      v_claim.id,
      NULL,
      v_hazard.id,
      'normal',
      ARRAY['incomplete_or_still_damaged_reported']::text[],
      'Independent verifiers reported hazard remains damaged or repair incomplete.',
      v_claim.evidence_processing_status::text
    );
  ELSIF v_weighted_repaired >= 2.00 AND v_claim.evidence_assessment_status <> 'technically_invalid' THEN
    v_new_claim_state := 'under_review'::public.repair_claim_review_state;
    IF v_hazard.lifecycle_status = 'repair_reported'::public.hazard_lifecycle_status THEN
      v_hazard := app_internal.transition_hazard_lifecycle(
        v_hazard.id,
        'awaiting_verification'::public.hazard_lifecycle_status,
        'status_changed'::public.hazard_event_type,
        'system',
        NULL,
        NULL,
        v_claim.id,
        'awaiting_moderator_repair_confirmation'
      );
    END IF;
    PERFORM app_internal.enqueue_moderation_review(
      'repair_claim'::public.moderation_target_type,
      v_claim.id,
      NULL,
      v_hazard.id,
      'normal',
      ARRAY['repair_consensus_ready_for_review']::text[],
      'Repair claim met community confirmation threshold and awaits moderator decision.',
      v_claim.evidence_processing_status::text
    );
  ELSE
    v_new_claim_state := v_claim.review_state;
  END IF;

  IF v_new_claim_state IS DISTINCT FROM v_claim.review_state THEN
    UPDATE public.repair_claims
    SET review_state = v_new_claim_state, updated_at = v_now
    WHERE id = v_claim.id;
  END IF;

  RETURN QUERY SELECT
    v_claim.id,
    v_new_claim_state,
    v_hazard.lifecycle_status,
    p_outcome,
    v_c_repaired,
    v_c_incomplete,
    v_c_still,
    v_c_inconclusive,
    v_now;
END;
$$;

CREATE OR REPLACE FUNCTION public.submit_hazard_reopening_request(
  p_hazard_id uuid,
  p_reason_code text DEFAULT 'recurring_damage',
  p_notes text DEFAULT NULL,
  p_evidence_report_id uuid DEFAULT NULL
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
  v_rep_state text := 'neutral';
  v_account_ok boolean := false;
  v_pub_reporting boolean := false;
  v_allowlisted boolean := false;
  v_req_id uuid;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentication is required to submit a reopening request.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_hazard_id IS NULL OR p_reason_code NOT IN ('recurring_damage', 'incomplete_repair_observed', 'incorrectly_marked_resolved') THEN
    RAISE EXCEPTION 'Valid hazard ID and reopening reason code are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF v_notes IS NULL OR char_length(v_notes) < 5 OR char_length(v_notes) > 800 THEN
    RAISE EXCEPTION 'Please provide a brief reopening explanation (5..800 characters).'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('roadsense_reopen:' || v_user_id::text || ':' || p_hazard_id::text));

  SELECT (au.email_confirmed_at IS NOT NULL AND au.deleted_at IS NULL AND coalesce(au.banned_until <= v_now, true))
  INTO v_account_ok
  FROM auth.users au WHERE au.id = v_user_id;
  IF NOT coalesce(v_account_ok, false) THEN
    RAISE EXCEPTION 'Confirmed active account is required.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT coalesce(ur.reputation_state, 'neutral') INTO v_rep_state
  FROM public.user_reputation ur WHERE ur.user_id = v_user_id;
  IF v_rep_state = 'restricted' THEN
    RAISE EXCEPTION 'Account is restricted from submitting reopening requests.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_hazard
  FROM public.hazards h
  WHERE h.id = p_hazard_id
  FOR UPDATE;

  IF NOT FOUND
     OR v_hazard.moderation_status <> 'published'::public.moderation_publication_status
     OR v_hazard.lifecycle_status <> 'repair_verified'::public.hazard_lifecycle_status THEN
    RAISE EXCEPTION 'Only published repair-verified hazards can receive reopening requests.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT coalesce(pa.reporting_enabled, false) INTO v_pub_reporting
  FROM public.pilot_areas pa WHERE pa.id = v_hazard.pilot_area_id;

  SELECT EXISTS (
    SELECT 1 FROM app_internal.reporting_allowlist ra WHERE ra.user_id = v_user_id AND ra.is_active = true
  ) INTO v_allowlisted;
  IF NOT coalesce(v_pub_reporting, false) AND NOT coalesce(v_allowlisted, false) THEN
    RAISE EXCEPTION 'Reopening requests are currently restricted to approved pilot test accounts.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_evidence_report_id IS NOT NULL THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.hazard_reports hr
      WHERE hr.id = p_evidence_report_id
        AND hr.reporter_id = v_user_id
        AND hr.submission_state = 'submitted'
    ) THEN
      RAISE EXCEPTION 'Linked evidence report does not exist or belongs to another account.'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.hazard_reopening_requests rr
    WHERE rr.hazard_id = v_hazard.id AND rr.requester_id = v_user_id AND rr.review_state = 'pending_review'
  ) THEN
    RAISE EXCEPTION 'You already have a pending reopening request for this hazard.'
      USING ERRCODE = 'unique_violation';
  END IF;

  INSERT INTO public.hazard_reopening_requests (
    hazard_id, requester_id, lifecycle_episode, reason_code, request_notes, evidence_report_id
  )
  VALUES (
    v_hazard.id, v_user_id, v_hazard.current_lifecycle_episode, p_reason_code, v_notes, p_evidence_report_id
  )
  RETURNING id INTO v_req_id;

  PERFORM app_internal.enqueue_moderation_review(
    'hazard'::public.moderation_target_type,
    v_hazard.id,
    p_evidence_report_id,
    v_hazard.id,
    'high',
    ARRAY['hazard_reopening_requested', p_reason_code]::text[],
    'Citizen requested hazard reopening: ' || p_reason_code || '.',
    v_hazard.lifecycle_status::text
  );

  RETURN QUERY SELECT v_req_id, v_hazard.id, 'pending_review'::text, v_now;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_hazard_lifecycle_history(p_hazard_id uuid)
RETURNS TABLE (
  event_id uuid,
  event_type public.hazard_event_type,
  previous_lifecycle_status public.hazard_lifecycle_status,
  new_lifecycle_status public.hazard_lifecycle_status,
  lifecycle_episode integer,
  actor_role_snapshot text,
  summary_code text,
  occurred_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    he.id AS event_id,
    he.event_type,
    he.previous_lifecycle_status,
    he.new_lifecycle_status,
    he.lifecycle_episode,
    he.actor_role_snapshot,
    he.summary_code,
    he.occurred_at
  FROM public.hazard_events he
  JOIN public.hazards h ON h.id = he.hazard_id
  WHERE he.hazard_id = p_hazard_id
    AND h.moderation_status = 'published'::public.moderation_publication_status
    AND h.lifecycle_status <> 'rejected'::public.hazard_lifecycle_status
  ORDER BY he.occurred_at DESC, he.id DESC
  LIMIT 50;
$$;

REVOKE ALL ON FUNCTION public.get_hazard_repair_status_and_verifications(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_repair_verification(uuid, public.repair_verification_outcome, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_hazard_reopening_request(uuid, text, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_hazard_lifecycle_history(uuid) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.get_hazard_repair_status_and_verifications(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_repair_verification(uuid, public.repair_verification_outcome, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_hazard_reopening_request(uuid, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_hazard_lifecycle_history(uuid) TO anon, authenticated;

CREATE OR REPLACE FUNCTION public.get_my_reopening_requests(
  p_limit integer DEFAULT 20,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  request_id uuid,
  hazard_id uuid,
  category_code text,
  category_name_en text,
  category_name_te text,
  hazard_lifecycle_status public.hazard_lifecycle_status,
  reason_code text,
  request_notes text,
  review_state text,
  decision_reason text,
  decided_at timestamptz,
  created_at timestamptz,
  total_count bigint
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
    RAISE EXCEPTION 'Authentication is required to list your reopening requests.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 50 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 50.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  RETURN QUERY
  SELECT
    rr.id AS request_id,
    rr.hazard_id,
    hc.code AS category_code,
    hc.name_en AS category_name_en,
    hc.name_te AS category_name_te,
    h.lifecycle_status AS hazard_lifecycle_status,
    rr.reason_code,
    rr.request_notes,
    rr.review_state,
    rr.decision_reason,
    rr.decided_at,
    rr.created_at,
    count(*) OVER () AS total_count
  FROM public.hazard_reopening_requests rr
  JOIN public.hazards h ON h.id = rr.hazard_id
  JOIN public.hazard_categories hc ON hc.id = h.category_id
  WHERE rr.requester_id = v_user_id
  ORDER BY rr.created_at DESC
  LIMIT p_limit
  OFFSET greatest(coalesce(p_offset, 0), 0);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_reopening_requests(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_reopening_requests(integer, integer) TO authenticated;

-- ---------------------------------------------------------------------------
-- 8. Staff-Only Repair Acceptance, Rejection & Reopening Moderation RPCs
-- ---------------------------------------------------------------------------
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

    UPDATE public.repair_claims
    SET
      review_state = 'verified'::public.repair_claim_review_state,
      decided_by = v_user_id,
      decided_at = v_now,
      decision_reason = v_reason,
      updated_at = v_now
    WHERE id = v_claim.id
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

    UPDATE app_internal.moderation_review_queue
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE target_type = 'repair_claim'::public.moderation_target_type
      AND target_id = v_claim.id
      AND review_state IN ('pending', 'in_review');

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
    UPDATE public.repair_claims
    SET
      review_state = 'rejected'::public.repair_claim_review_state,
      decided_by = v_user_id,
      decided_at = v_now,
      decision_reason = v_reason,
      updated_at = v_now
    WHERE id = v_claim.id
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

    UPDATE app_internal.moderation_review_queue
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE target_type = 'repair_claim'::public.moderation_target_type
      AND target_id = v_claim.id
      AND review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.repair_claims
    SET review_state = 'under_review'::public.repair_claim_review_state, updated_at = v_now
    WHERE id = v_claim.id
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

    UPDATE public.hazard_reopening_requests
    SET review_state = 'approved', decided_by = v_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reopen', v_reason, 'repair_verified', 'reopened'
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue
    SET review_state = 'resolved_approved', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE target_type = 'hazard'::public.moderation_target_type
      AND target_id = v_hazard.id
      AND review_state IN ('pending', 'in_review');
  ELSE
    UPDATE public.hazard_reopening_requests
    SET review_state = 'rejected', decided_by = v_user_id, decided_at = v_now, decision_reason = v_reason, updated_at = v_now
    WHERE id = v_req.id;

    INSERT INTO public.moderation_actions (
      actor_user_id, actor_role, target_type, target_id, action_type, reason, previous_state, resulting_state
    )
    VALUES (
      v_user_id, v_actor_role, 'hazard'::public.moderation_target_type, v_hazard.id,
      'reject', v_reason, 'reopening_pending_review', v_hazard.lifecycle_status::text
    )
    RETURNING id INTO v_mod_action_id;

    UPDATE app_internal.moderation_review_queue
    SET review_state = 'resolved_rejected', last_moderation_action_id = v_mod_action_id, assigned_moderator_id = v_user_id, updated_at = v_now
    WHERE target_type = 'hazard'::public.moderation_target_type
      AND target_id = v_hazard.id
      AND review_state IN ('pending', 'in_review');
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

REVOKE ALL ON FUNCTION public.review_repair_claim_decision(uuid, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.review_hazard_reopening_decision(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_repair_claim_decision(uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.review_hazard_reopening_decision(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 9. Phase 7 Canonical Merge / Split Protection for Active Repair Claims
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_internal.merge_canonical_hazards(
  p_source_hazard_id uuid,
  p_target_hazard_id uuid,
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
  v_source public.hazards%ROWTYPE;
  v_target public.hazards%ROWTYPE;
  v_resolved_target uuid;
  v_rep record;
  v_claim record;
BEGIN
  IF p_source_hazard_id IS NULL OR p_target_hazard_id IS NULL OR p_source_hazard_id = p_target_hazard_id THEN
    RAISE EXCEPTION 'Distinct source and target hazard IDs are required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  IF char_length(btrim(coalesce(p_reason, ''))) < 3 THEN
    RAISE EXCEPTION 'Merge reason (at least 3 characters) is required.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  v_resolved_target := app_internal.resolve_canonical_hazard_id(p_target_hazard_id);
  IF v_resolved_target IS NULL OR v_resolved_target = p_source_hazard_id THEN
    RAISE EXCEPTION 'Invalid canonical target hazard ID.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  SELECT * INTO v_source FROM public.hazards WHERE id = p_source_hazard_id FOR UPDATE;
  SELECT * INTO v_target FROM public.hazards WHERE id = v_resolved_target FOR UPDATE;

  IF v_source.id IS NULL OR v_target.id IS NULL THEN
    RAISE EXCEPTION 'Source or target hazard does not exist.'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;

  FOR v_rep IN
    SELECT hr.id FROM public.hazard_reports hr WHERE hr.hazard_id = p_source_hazard_id FOR UPDATE
  LOOP
    UPDATE public.hazard_reports
    SET hazard_id = v_resolved_target, matching_status = 'linked_existing', updated_at = v_now
    WHERE id = v_rep.id;

    INSERT INTO app_internal.hazard_report_links (
      report_id, previous_hazard_id, new_hazard_id, action_type, reason, actor_role, actor_user_id
    )
    VALUES (
      v_rep.id, p_source_hazard_id, v_resolved_target, 'merged', btrim(p_reason), p_actor_role, p_actor_user_id
    );
  END LOOP;

  -- Flag any open repair claims pointing to the merged source hazard for explicit review
  FOR v_claim IN
    SELECT rc.id
    FROM public.repair_claims rc
    WHERE rc.hazard_id = p_source_hazard_id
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
      NULL,
      v_resolved_target,
      'high',
      ARRAY['canonical_hazard_merged']::text[],
      'Source hazard was merged into a canonical hazard while repair claim was open.',
      v_target.lifecycle_status::text
    );
  END LOOP;

  UPDATE public.hazards
  SET canonical_hazard_id = v_resolved_target, report_count = 0, updated_at = v_now
  WHERE id = p_source_hazard_id;

  UPDATE public.hazards
  SET
    report_count = (
      SELECT count(*)::integer FROM public.hazard_reports hr
      WHERE hr.hazard_id = v_resolved_target AND hr.submission_state = 'submitted'
    ),
    first_observed_at = least(first_observed_at, v_source.first_observed_at),
    last_observed_at = greatest(last_observed_at, v_source.last_observed_at),
    updated_at = v_now
  WHERE id = v_resolved_target;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, lifecycle_episode, actor_role_snapshot, actor_user_id, summary_code, occurred_at
  )
  VALUES
    (p_source_hazard_id, 'duplicate_merged'::public.hazard_event_type, v_source.current_lifecycle_episode, p_actor_role, p_actor_user_id, 'merged_into_canonical', v_now),
    (v_resolved_target, 'duplicate_merged'::public.hazard_event_type, v_target.current_lifecycle_episode, p_actor_role, p_actor_user_id, 'absorbed_duplicate_hazard', v_now);

  RETURN v_resolved_target;
END;
$$;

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
    v_report.id, v_old_hazard_id, v_new_hazard_id, 'split', btrim(p_reason), p_actor_role, p_actor_user_id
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
      v_old_hazard_id, 'duplicate_split'::public.hazard_event_type, p_actor_role, p_actor_user_id, v_report.id, 'report_split_out', v_now
    );
  END IF;

  INSERT INTO public.hazard_events (
    hazard_id, event_type, actor_role_snapshot, actor_user_id, related_report_id, summary_code, occurred_at
  )
  VALUES (
    v_new_hazard_id, 'duplicate_split'::public.hazard_event_type, p_actor_role, p_actor_user_id, v_report.id, 'split_candidate_created', v_now
  );

  RETURN v_new_hazard_id;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.merge_canonical_hazards(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_internal.merge_canonical_hazards(uuid, uuid, text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION app_internal.split_report_from_canonical_hazard(uuid, text, uuid, text) TO service_role;
