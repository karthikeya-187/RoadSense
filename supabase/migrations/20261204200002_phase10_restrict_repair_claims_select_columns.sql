-- Migration 20 (Phase 10): Column-level minimum privilege on public.repair_claims
-- Restricts authenticated table SELECT to safe citizen-relevant columns, withholding
-- moderator UUIDs (decided_by) and internal comparison JSON signals from direct table queries.

REVOKE SELECT ON TABLE public.repair_claims FROM PUBLIC, anon, authenticated;

GRANT SELECT (
  id,
  hazard_id,
  claimant_id,
  before_image_id,
  after_image_id,
  claim_notes,
  claimed_repaired_at,
  server_submitted_at,
  review_state,
  submission_state,
  lifecycle_episode,
  evidence_processing_status,
  evidence_assessment_status,
  decision_reason,
  submitted_at,
  decided_at,
  withdrawn_at,
  created_at,
  updated_at
) ON TABLE public.repair_claims TO authenticated;

GRANT ALL ON TABLE public.repair_claims TO service_role;
