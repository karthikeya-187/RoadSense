-- Migration 02: Domain enums and controlled configuration/reference tables.
-- Configuration tables (hazard_categories, pilot_areas) do not constitute citizen data.

CREATE TYPE public.app_role AS ENUM (
  'citizen',
  'moderator',
  'administrator'
);

CREATE TYPE public.hazard_lifecycle_status AS ENUM (
  'reported',
  'verified_active',
  'repair_reported',
  'awaiting_verification',
  'repair_verified',
  'stale',
  'reopened',
  'rejected'
);

CREATE TYPE public.moderation_publication_status AS ENUM (
  'pending_review',
  'published',
  'held',
  'rejected',
  'archived'
);

CREATE TYPE public.evidence_processing_status AS ENUM (
  'pending',
  'processing',
  'processed',
  'failed',
  'rejected'
);

CREATE TYPE public.image_privacy_status AS ENUM (
  'unprocessed',
  'redaction_pending',
  'redacted',
  'clean_verified',
  'rejected_privacy'
);

CREATE TYPE public.image_validation_status AS ENUM (
  'pending',
  'validated',
  'rejected_format',
  'rejected_policy'
);

CREATE TYPE public.hazard_confirmation_type AS ENUM (
  'still_present',
  'severity_higher',
  'severity_lower',
  'not_found_dispute'
);

CREATE TYPE public.repair_claim_review_state AS ENUM (
  'pending_verification',
  'under_review',
  'verified',
  'disputed',
  'rejected'
);

CREATE TYPE public.repair_verification_outcome AS ENUM (
  'confirmed_repaired',
  'incomplete_repair',
  'still_damaged',
  'inconclusive'
);

CREATE TYPE public.hazard_event_type AS ENUM (
  'hazard_created',
  'independent_confirmation',
  'hazard_verified',
  'status_changed',
  'duplicate_merged',
  'duplicate_split',
  'repair_claimed',
  'repair_verified',
  'hazard_reopened',
  'recurring_damage',
  'moderation_decided'
);

CREATE TYPE public.moderation_target_type AS ENUM (
  'hazard',
  'hazard_report',
  'report_image',
  'repair_claim',
  'repair_verification',
  'user_account'
);

-- Controlled road hazard categories.
-- Note: Telugu category labels (name_te) require native-speaker review before public launch.
CREATE TABLE public.hazard_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]+$'),
  translation_key text NOT NULL UNIQUE CHECK (translation_key ~ '^[a-z0-9_.]+$'),
  name_en text NOT NULL CHECK (char_length(btrim(name_en)) BETWEEN 2 AND 100),
  name_te text NOT NULL CHECK (char_length(btrim(name_te)) BETWEEN 2 AND 160),
  description_en text NOT NULL CHECK (char_length(btrim(description_en)) BETWEEN 5 AND 500),
  requires_baseline_evidence boolean NOT NULL DEFAULT false,
  requires_manual_verification boolean NOT NULL DEFAULT false,
  display_order smallint NOT NULL DEFAULT 0 CHECK (display_order >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now())
);

CREATE TRIGGER trg_hazard_categories_immutable_created
  BEFORE UPDATE ON public.hazard_categories
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_hazard_categories_touch_updated
  BEFORE UPDATE ON public.hazard_categories
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

INSERT INTO public.hazard_categories (
  code,
  translation_key,
  name_en,
  name_te,
  description_en,
  requires_baseline_evidence,
  requires_manual_verification,
  display_order,
  is_active
)
VALUES
  (
    'pothole',
    'hazards.categories.pothole',
    'Pothole',
    'రహదారి గుంత',
    'Surface depression or cavity in carriageway pavement creating vehicle or pedestrian risk.',
    false,
    false,
    1,
    true
  ),
  (
    'road_crack',
    'hazards.categories.road_crack',
    'Road crack',
    'రహదారి పగులు',
    'Linear or alligator cracking across road pavement compromising surface integrity.',
    false,
    false,
    2,
    true
  ),
  (
    'damaged_divider',
    'hazards.categories.damaged_divider',
    'Damaged divider',
    'దెబ్బతిన్న డివైడర్',
    'Broken, displaced, or collapsed median barrier or lane divider structure.',
    false,
    false,
    3,
    true
  ),
  (
    'damaged_road_sign',
    'hazards.categories.damaged_road_sign',
    'Damaged road sign',
    'దెబ్బతిన్న రహదారి సూచిక బోర్డు',
    'Bent, obscured, broken, or illegible traffic control or warning signboard.',
    false,
    false,
    4,
    true
  ),
  (
    'suspected_missing_road_sign',
    'hazards.categories.suspected_missing_road_sign',
    'Suspected missing road sign',
    'తప్పిపోయినట్లు అనుమానిస్తున్న రహదారి సూచిక',
    'Location suspected of missing an expected traffic sign; requires baseline evidence or manual verification.',
    true,
    true,
    5,
    true
  ),
  (
    'other_road_infrastructure_hazard',
    'hazards.categories.other_road_infrastructure_hazard',
    'Other road infrastructure hazard',
    'ఇతర రహదారి మౌలిక సదుపాయాల ప్రమాదం',
    'Other visible physical road infrastructure defect not covered by primary categories; requires manual review.',
    false,
    true,
    6,
    true
  )
ON CONFLICT (code) DO NOTHING;

-- Configurable pilot coverage boundaries.
-- No fabricated polygon is stored: Nellore geographic boundary remains NULL and
-- enforcement remains inactive until an authoritative licensed boundary is verified.
CREATE TABLE public.pilot_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9_]+$'),
  name_en text NOT NULL CHECK (char_length(btrim(name_en)) BETWEEN 2 AND 100),
  name_te text NOT NULL CHECK (char_length(btrim(name_te)) BETWEEN 2 AND 160),
  state_name text NOT NULL CHECK (char_length(btrim(state_name)) BETWEEN 2 AND 100),
  country_code char(2) NOT NULL CHECK (country_code ~ '^[A-Z]{2}$'),
  boundary extensions.geography(MultiPolygon, 4326) NULL,
  is_active boolean NOT NULL DEFAULT false,
  reporting_enabled boolean NOT NULL DEFAULT false,
  boundary_enforcement_active boolean NOT NULL DEFAULT false,
  boundary_source text NULL CHECK (boundary_source IS NULL OR char_length(btrim(boundary_source)) <= 255),
  boundary_verified_at timestamptz NULL,
  boundary_verification_notes text NULL CHECK (boundary_verification_notes IS NULL OR char_length(boundary_verification_notes) <= 1000),
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_pilot_areas_valid_boundary CHECK (
    boundary IS NULL OR (
      extensions.ST_IsValid(boundary::extensions.geometry)
      AND NOT extensions.ST_IsEmpty(boundary::extensions.geometry)
      AND extensions.ST_SRID(boundary::extensions.geometry) = 4326
    )
  ),
  CONSTRAINT chk_pilot_areas_enforcement_requires_verified_boundary CHECK (
    NOT boundary_enforcement_active OR (
      boundary IS NOT NULL
      AND boundary_source IS NOT NULL
      AND boundary_verified_at IS NOT NULL
    )
  ),
  CONSTRAINT chk_pilot_areas_reporting_requires_active CHECK (
    NOT reporting_enabled OR is_active
  )
);

CREATE INDEX idx_pilot_areas_boundary_gist
  ON public.pilot_areas USING GIST (boundary)
  WHERE boundary IS NOT NULL;

CREATE TRIGGER trg_pilot_areas_immutable_created
  BEFORE UPDATE ON public.pilot_areas
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_pilot_areas_touch_updated
  BEFORE UPDATE ON public.pilot_areas
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

INSERT INTO public.pilot_areas (
  code,
  name_en,
  name_te,
  state_name,
  country_code,
  boundary,
  is_active,
  reporting_enabled,
  boundary_enforcement_active,
  boundary_source,
  boundary_verified_at,
  boundary_verification_notes
)
VALUES (
  'nellore_ap_in',
  'Nellore',
  'నెల్లూరు',
  'Andhra Pradesh',
  'IN',
  NULL,
  false,
  false,
  false,
  NULL,
  NULL,
  'Pending authoritative, appropriately licensed municipal boundary dataset before public reporting enforcement.'
)
ON CONFLICT (code) DO NOTHING;
