-- Migration 05: Confirmations, repair tracking, independent repair verification,
-- immutable lifecycle audit events, and administrative moderation audit actions.

-- Guard trigger: a hazard's original reporter cannot count their own confirmation as independent evidence.
CREATE OR REPLACE FUNCTION app_internal.enforce_hazard_confirmation_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_is_original_reporter boolean;
BEGIN
  IF NEW.confirming_user_id IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.hazard_reports hr
      WHERE hr.hazard_id = NEW.hazard_id
        AND hr.reporter_id = NEW.confirming_user_id
    )
    INTO v_is_original_reporter;

    IF v_is_original_reporter THEN
      IF NEW.is_counted_independent IS TRUE THEN
        RAISE EXCEPTION 'Original hazard reporter confirmation cannot be counted as independent evidence.'
          USING ERRCODE = 'check_violation';
      END IF;
      NEW.is_counted_independent := false;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- Guard trigger: prevent repair claimants from performing independent verification of their own claims.
CREATE OR REPLACE FUNCTION app_internal.enforce_repair_verification_integrity()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_claimant_id uuid;
BEGIN
  SELECT rc.claimant_id
  INTO v_claimant_id
  FROM public.repair_claims rc
  WHERE rc.id = NEW.repair_claim_id;

  IF NEW.verifier_id IS NOT NULL AND v_claimant_id IS NOT NULL AND NEW.verifier_id = v_claimant_id THEN
    RAISE EXCEPTION 'Repair claimant cannot supply independent verification for their own repair claim.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Append-only audit protection permitting only FK nullification on user/report deletion anonymization.
CREATE OR REPLACE FUNCTION app_internal.prevent_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Audit records in %.% cannot be deleted.', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_TABLE_NAME = 'hazard_events' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.hazard_id IS DISTINCT FROM OLD.hazard_id
      OR NEW.event_type IS DISTINCT FROM OLD.event_type
      OR NEW.previous_lifecycle_status IS DISTINCT FROM OLD.previous_lifecycle_status
      OR NEW.new_lifecycle_status IS DISTINCT FROM OLD.new_lifecycle_status
      OR NEW.actor_role_snapshot IS DISTINCT FROM OLD.actor_role_snapshot
      OR NEW.summary_code IS DISTINCT FROM OLD.summary_code
      OR NEW.occurred_at IS DISTINCT FROM OLD.occurred_at
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (NEW.actor_user_id IS NOT NULL AND NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id)
      OR (NEW.related_report_id IS NOT NULL AND NEW.related_report_id IS DISTINCT FROM OLD.related_report_id)
      OR (NEW.related_repair_claim_id IS NOT NULL AND NEW.related_repair_claim_id IS DISTINCT FROM OLD.related_repair_claim_id)
    THEN
      RAISE EXCEPTION 'hazard_events rows are append-only; only FK anonymization to NULL is permitted.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'moderation_actions' THEN
    IF NEW.id IS DISTINCT FROM OLD.id
      OR NEW.actor_role IS DISTINCT FROM OLD.actor_role
      OR NEW.target_type IS DISTINCT FROM OLD.target_type
      OR NEW.target_id IS DISTINCT FROM OLD.target_id
      OR NEW.action_type IS DISTINCT FROM OLD.action_type
      OR NEW.reason IS DISTINCT FROM OLD.reason
      OR NEW.previous_state IS DISTINCT FROM OLD.previous_state
      OR NEW.resulting_state IS DISTINCT FROM OLD.resulting_state
      OR NEW.created_at IS DISTINCT FROM OLD.created_at
      OR (NEW.actor_user_id IS NOT NULL AND NEW.actor_user_id IS DISTINCT FROM OLD.actor_user_id)
    THEN
      RAISE EXCEPTION 'moderation_actions rows are append-only; only actor FK anonymization to NULL is permitted.'
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Audit records are immutable.'
    USING ERRCODE = 'check_violation';
END;
$$;

REVOKE ALL ON FUNCTION app_internal.enforce_hazard_confirmation_integrity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.enforce_repair_verification_integrity() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION app_internal.prevent_audit_mutation() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.hazard_confirmations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hazard_id uuid NOT NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  confirming_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  confirmation_type public.hazard_confirmation_type NOT NULL,
  supporting_image_id uuid NULL REFERENCES public.report_images(id) ON DELETE SET NULL,
  confirmation_epoch integer NOT NULL DEFAULT 1 CHECK (confirmation_epoch >= 1),
  is_counted_independent boolean NOT NULL DEFAULT false,
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_hazard_confirmations_user_cycle UNIQUE (
    hazard_id,
    confirming_user_id,
    confirmation_epoch
  )
);

CREATE INDEX idx_hazard_confirmations_hazard_id_created
  ON public.hazard_confirmations (hazard_id, created_at DESC);

CREATE INDEX idx_hazard_confirmations_user_id
  ON public.hazard_confirmations (confirming_user_id)
  WHERE confirming_user_id IS NOT NULL;

CREATE TRIGGER trg_hazard_confirmations_integrity
  BEFORE INSERT OR UPDATE ON public.hazard_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_hazard_confirmation_integrity();

CREATE TRIGGER trg_hazard_confirmations_immutable_created
  BEFORE UPDATE ON public.hazard_confirmations
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

-- Repair claims submitted against a hazard; submitting a claim never automatically verifies repair.
CREATE TABLE public.repair_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hazard_id uuid NOT NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  claimant_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  before_image_id uuid NULL REFERENCES public.report_images(id) ON DELETE SET NULL,
  after_image_id uuid NULL REFERENCES public.report_images(id) ON DELETE SET NULL,
  claim_notes text NULL CHECK (
    claim_notes IS NULL OR char_length(btrim(claim_notes)) BETWEEN 1 AND 1000
  ),
  claimed_repaired_at timestamptz NOT NULL,
  server_submitted_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  review_state public.repair_claim_review_state NOT NULL DEFAULT 'pending_verification',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_repair_claims_distinct_before_after CHECK (
    before_image_id IS NULL OR after_image_id IS NULL OR before_image_id <> after_image_id
  )
);

CREATE INDEX idx_repair_claims_hazard_id_submitted
  ON public.repair_claims (hazard_id, server_submitted_at DESC);

CREATE INDEX idx_repair_claims_claimant_id
  ON public.repair_claims (claimant_id)
  WHERE claimant_id IS NOT NULL;

CREATE INDEX idx_repair_claims_review_state
  ON public.repair_claims (review_state, server_submitted_at DESC);

CREATE TRIGGER trg_repair_claims_immutable_created
  BEFORE UPDATE ON public.repair_claims
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_repair_claims_touch_updated
  BEFORE UPDATE ON public.repair_claims
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- Independent reviews of repair claims (supports conflicting verifier evidence).
CREATE TABLE public.repair_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repair_claim_id uuid NOT NULL REFERENCES public.repair_claims(id) ON DELETE RESTRICT,
  verifier_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  verification_outcome public.repair_verification_outcome NOT NULL,
  supporting_image_id uuid NULL REFERENCES public.report_images(id) ON DELETE SET NULL,
  verification_notes text NULL CHECK (
    verification_notes IS NULL OR char_length(btrim(verification_notes)) BETWEEN 1 AND 1000
  ),
  observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_repair_verifications_claim_verifier UNIQUE (repair_claim_id, verifier_id)
);

CREATE INDEX idx_repair_verifications_claim_id
  ON public.repair_verifications (repair_claim_id, created_at DESC);

CREATE INDEX idx_repair_verifications_verifier_id
  ON public.repair_verifications (verifier_id)
  WHERE verifier_id IS NOT NULL;

CREATE TRIGGER trg_repair_verifications_integrity
  BEFORE INSERT OR UPDATE ON public.repair_verifications
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.enforce_repair_verification_integrity();

CREATE TRIGGER trg_repair_verifications_immutable_created
  BEFORE UPDATE ON public.repair_verifications
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

-- Trusted hazard lifecycle audit history. Written exclusively by server logic.
CREATE TABLE public.hazard_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  hazard_id uuid NOT NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  event_type public.hazard_event_type NOT NULL,
  previous_lifecycle_status public.hazard_lifecycle_status NULL,
  new_lifecycle_status public.hazard_lifecycle_status NULL,
  actor_role_snapshot text NOT NULL CHECK (
    actor_role_snapshot IN ('system', 'citizen', 'moderator', 'administrator')
  ),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  related_report_id uuid NULL REFERENCES public.hazard_reports(id) ON DELETE SET NULL,
  related_repair_claim_id uuid NULL REFERENCES public.repair_claims(id) ON DELETE SET NULL,
  summary_code text NULL CHECK (summary_code IS NULL OR char_length(btrim(summary_code)) <= 100),
  occurred_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_hazard_events_hazard_id_occurred
  ON public.hazard_events (hazard_id, occurred_at DESC);

CREATE INDEX idx_hazard_events_event_type_occurred
  ON public.hazard_events (event_type, occurred_at DESC);

CREATE TRIGGER trg_hazard_events_append_only
  BEFORE UPDATE OR DELETE ON public.hazard_events
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_audit_mutation();

-- Private administrative moderation audit foundation.
CREATE TABLE public.moderation_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role public.app_role NOT NULL CHECK (actor_role IN ('moderator', 'administrator')),
  target_type public.moderation_target_type NOT NULL,
  target_id uuid NOT NULL,
  action_type text NOT NULL CHECK (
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
      'flag_privacy'
    )
  ),
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 3 AND 1000),
  previous_state text NULL CHECK (previous_state IS NULL OR char_length(previous_state) <= 100),
  resulting_state text NULL CHECK (resulting_state IS NULL OR char_length(resulting_state) <= 100),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX idx_moderation_actions_target_created
  ON public.moderation_actions (target_type, target_id, created_at DESC);

CREATE INDEX idx_moderation_actions_actor_created
  ON public.moderation_actions (actor_user_id, created_at DESC)
  WHERE actor_user_id IS NOT NULL;

CREATE TRIGGER trg_moderation_actions_append_only
  BEFORE UPDATE OR DELETE ON public.moderation_actions
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_audit_mutation();

-- Link user_reputation optional history pointers to event/action logs.
ALTER TABLE public.user_reputation
  ADD CONSTRAINT fk_user_reputation_last_verification_event
    FOREIGN KEY (last_verification_event_id)
    REFERENCES public.hazard_events(id)
    ON DELETE SET NULL,
  ADD CONSTRAINT fk_user_reputation_last_moderation_action
    FOREIGN KEY (last_moderation_action_id)
    REFERENCES public.moderation_actions(id)
    ON DELETE SET NULL;
