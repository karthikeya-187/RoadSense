-- ============================================================================
-- RoadSense Phase 11B Follow-up Fix: Clean RLS owner check for report_images
-- Keeps public.hazard_reopening_requests.requester_id column-withheld from
-- direct authenticated SELECT while allowing report_images_select_own to verify
-- ownership safely via a narrow SECURITY DEFINER app_internal helper.
-- ============================================================================

CREATE OR REPLACE FUNCTION app_internal.user_owns_report_image_parent(
  p_report_id uuid,
  p_repair_claim_id uuid,
  p_hazard_confirmation_id uuid,
  p_repair_verification_id uuid,
  p_reopening_request_id uuid,
  p_uploader_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, app_internal
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;

  IF p_uploader_id = v_uid THEN
    RETURN true;
  END IF;

  IF p_report_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.hazard_reports hr
    WHERE hr.id = p_report_id AND hr.reporter_id = v_uid
  ) THEN
    RETURN true;
  END IF;

  IF p_repair_claim_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.repair_claims rc
    WHERE rc.id = p_repair_claim_id AND rc.claimant_id = v_uid
  ) THEN
    RETURN true;
  END IF;

  IF p_hazard_confirmation_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.hazard_confirmations hc
    WHERE hc.id = p_hazard_confirmation_id AND hc.confirming_user_id = v_uid
  ) THEN
    RETURN true;
  END IF;

  IF p_repair_verification_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.repair_verifications rv
    WHERE rv.id = p_repair_verification_id AND rv.verifier_id = v_uid
  ) THEN
    RETURN true;
  END IF;

  IF p_reopening_request_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.hazard_reopening_requests rr
    WHERE rr.id = p_reopening_request_id AND rr.requester_id = v_uid
  ) THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.user_owns_report_image_parent(uuid, uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION app_internal.user_owns_report_image_parent(uuid, uuid, uuid, uuid, uuid, uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS report_images_select_own ON public.report_images;
CREATE POLICY report_images_select_own
  ON public.report_images
  FOR SELECT
  TO authenticated
  USING (
    (SELECT app_internal.user_owns_report_image_parent(
      report_id,
      repair_claim_id,
      hazard_confirmation_id,
      repair_verification_id,
      reopening_request_id,
      uploader_id
    ))
  );
