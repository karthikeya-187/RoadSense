-- Migration 04: Canonical road hazards, citizen observations, and private image metadata.
-- Spatial geography uses WGS 84 (SRID 4326) with explicit longitude/latitude ordering checks.

-- Synchronizes geography(Point, 4326) ONLY when omitted while preserving strict equality checks
-- so mismatched lon/lat inputs fail loudly rather than being silently swapped.
CREATE OR REPLACE FUNCTION app_internal.populate_missing_point_geography()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, extensions
AS $$
BEGIN
  IF TG_TABLE_NAME = 'hazards' THEN
    IF NEW.location IS NULL AND NEW.longitude IS NOT NULL AND NEW.latitude IS NOT NULL THEN
      NEW.location := extensions.ST_SetSRID(
        extensions.ST_MakePoint(NEW.longitude, NEW.latitude),
        4326
      )::extensions.geography;
    END IF;
  ELSIF TG_TABLE_NAME = 'hazard_reports' THEN
    IF NEW.reported_location IS NULL AND NEW.reported_longitude IS NOT NULL AND NEW.reported_latitude IS NOT NULL THEN
      NEW.reported_location := extensions.ST_SetSRID(
        extensions.ST_MakePoint(NEW.reported_longitude, NEW.reported_latitude),
        4326
      )::extensions.geography;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_internal.populate_missing_point_geography() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.hazards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  category_id uuid NOT NULL REFERENCES public.hazard_categories(id) ON DELETE RESTRICT,
  pilot_area_id uuid NULL REFERENCES public.pilot_areas(id) ON DELETE RESTRICT,
  canonical_hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE SET NULL,
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90.0 AND 90.0),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180.0 AND 180.0),
  location extensions.geography(Point, 4326) NOT NULL,
  location_accuracy_meters double precision NULL CHECK (
    location_accuracy_meters IS NULL OR (location_accuracy_meters >= 0.0 AND location_accuracy_meters <= 50000.0)
  ),
  lifecycle_status public.hazard_lifecycle_status NOT NULL DEFAULT 'reported',
  moderation_status public.moderation_publication_status NOT NULL DEFAULT 'pending_review',
  estimated_severity smallint NULL CHECK (estimated_severity IS NULL OR estimated_severity BETWEEN 1 AND 5),
  severity_uncertainty text NOT NULL DEFAULT 'unassessed' CHECK (
    severity_uncertainty IN ('unassessed', 'low_confidence', 'preliminary', 'moderated')
  ),
  evidence_confidence numeric(5, 4) NULL CHECK (
    evidence_confidence IS NULL OR (evidence_confidence >= 0.0000 AND evidence_confidence <= 1.0000)
  ),
  confidence_status text NOT NULL DEFAULT 'unassessed' CHECK (
    confidence_status IN ('unassessed', 'preliminary', 'verified')
  ),
  independent_confirmation_count integer NOT NULL DEFAULT 0 CHECK (independent_confirmation_count >= 0),
  report_count integer NOT NULL DEFAULT 0 CHECK (report_count >= 0),
  first_observed_at timestamptz NOT NULL,
  last_observed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT chk_hazards_not_self_canonical CHECK (
    canonical_hazard_id IS NULL OR canonical_hazard_id <> id
  ),
  CONSTRAINT chk_hazards_observed_chronology CHECK (
    last_observed_at >= first_observed_at
  ),
  CONSTRAINT chk_hazards_valid_point_geography CHECK (
    extensions.ST_SRID(location::extensions.geometry) = 4326
    AND extensions.ST_IsValid(location::extensions.geometry)
    AND NOT extensions.ST_IsEmpty(location::extensions.geometry)
    AND extensions.GeometryType(location::extensions.geometry) = 'POINT'
    AND extensions.ST_X(location::extensions.geometry) BETWEEN -180.0 AND 180.0
    AND extensions.ST_Y(location::extensions.geometry) BETWEEN -90.0 AND 90.0
    AND abs(extensions.ST_X(location::extensions.geometry) - longitude) < 1e-7
    AND abs(extensions.ST_Y(location::extensions.geometry) - latitude) < 1e-7
  )
);

CREATE INDEX idx_hazards_location_gist
  ON public.hazards USING GIST (location);

CREATE INDEX idx_hazards_moderation_lifecycle
  ON public.hazards (moderation_status, lifecycle_status);

CREATE INDEX idx_hazards_category_id
  ON public.hazards (category_id);

CREATE INDEX idx_hazards_pilot_area_id
  ON public.hazards (pilot_area_id)
  WHERE pilot_area_id IS NOT NULL;

CREATE INDEX idx_hazards_canonical_hazard_id
  ON public.hazards (canonical_hazard_id)
  WHERE canonical_hazard_id IS NOT NULL;

CREATE INDEX idx_hazards_last_observed_desc
  ON public.hazards (last_observed_at DESC);

CREATE TRIGGER trg_hazards_populate_geography
  BEFORE INSERT OR UPDATE ON public.hazards
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.populate_missing_point_geography();

CREATE TRIGGER trg_hazards_immutable_created
  BEFORE UPDATE ON public.hazards
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_hazards_touch_updated
  BEFORE UPDATE ON public.hazards
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- Individual citizen hazard observations.
-- Preserves original records even after future hazard canonical merging.
CREATE TABLE public.hazard_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  hazard_id uuid NULL REFERENCES public.hazards(id) ON DELETE RESTRICT,
  category_id uuid NOT NULL REFERENCES public.hazard_categories(id) ON DELETE RESTRICT,
  description text NULL CHECK (
    description IS NULL OR char_length(btrim(description)) BETWEEN 1 AND 1000
  ),
  reported_latitude double precision NOT NULL CHECK (reported_latitude BETWEEN -90.0 AND 90.0),
  reported_longitude double precision NOT NULL CHECK (reported_longitude BETWEEN -180.0 AND 180.0),
  reported_location extensions.geography(Point, 4326) NOT NULL,
  gps_accuracy_meters double precision NULL CHECK (
    gps_accuracy_meters IS NULL OR (gps_accuracy_meters >= 0.0 AND gps_accuracy_meters <= 50000.0)
  ),
  client_captured_at timestamptz NULL,
  server_received_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  submission_state text NOT NULL DEFAULT 'submitted' CHECK (
    submission_state IN ('draft_pending_evidence', 'submitted', 'superseded', 'withdrawn')
  ),
  moderation_state public.moderation_publication_status NOT NULL DEFAULT 'pending_review',
  client_idempotency_key uuid NOT NULL,
  evidence_processing_status public.evidence_processing_status NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_hazard_reports_reporter_idempotency UNIQUE (reporter_id, client_idempotency_key),
  CONSTRAINT chk_hazard_reports_valid_point_geography CHECK (
    extensions.ST_SRID(reported_location::extensions.geometry) = 4326
    AND extensions.ST_IsValid(reported_location::extensions.geometry)
    AND NOT extensions.ST_IsEmpty(reported_location::extensions.geometry)
    AND extensions.GeometryType(reported_location::extensions.geometry) = 'POINT'
    AND extensions.ST_X(reported_location::extensions.geometry) BETWEEN -180.0 AND 180.0
    AND extensions.ST_Y(reported_location::extensions.geometry) BETWEEN -90.0 AND 90.0
    AND abs(extensions.ST_X(reported_location::extensions.geometry) - reported_longitude) < 1e-7
    AND abs(extensions.ST_Y(reported_location::extensions.geometry) - reported_latitude) < 1e-7
  )
);

CREATE INDEX idx_hazard_reports_location_gist
  ON public.hazard_reports USING GIST (reported_location);

CREATE INDEX idx_hazard_reports_reporter_created_desc
  ON public.hazard_reports (reporter_id, created_at DESC)
  WHERE reporter_id IS NOT NULL;

CREATE INDEX idx_hazard_reports_hazard_id
  ON public.hazard_reports (hazard_id)
  WHERE hazard_id IS NOT NULL;

CREATE INDEX idx_hazard_reports_moderation_received_desc
  ON public.hazard_reports (moderation_state, server_received_at DESC);

CREATE TRIGGER trg_hazard_reports_populate_geography
  BEFORE INSERT OR UPDATE ON public.hazard_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.populate_missing_point_geography();

CREATE TRIGGER trg_hazard_reports_immutable_created
  BEFORE UPDATE ON public.hazard_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_hazard_reports_touch_updated
  BEFORE UPDATE ON public.hazard_reports
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();

-- Photographic evidence metadata (actual binaries live strictly in private Supabase Storage).
-- Vector embedding column stays dimensionless until AI embedding model selection in Phase 7+.
CREATE TABLE public.report_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id uuid NOT NULL REFERENCES public.hazard_reports(id) ON DELETE RESTRICT,
  uploader_id uuid NULL REFERENCES auth.users(id) ON DELETE SET NULL,
  evidence_role text NOT NULL DEFAULT 'hazard_report' CHECK (
    evidence_role IN ('hazard_report', 'repair_before', 'repair_after', 'repair_verification')
  ),
  storage_bucket text NOT NULL CHECK (
    storage_bucket IN ('private-evidence-originals', 'private-evidence-redacted')
  ),
  storage_object_path text NOT NULL CHECK (
    char_length(btrim(storage_object_path)) BETWEEN 3 AND 512
    AND position('..' in storage_object_path) = 0
  ),
  mime_type text NOT NULL CHECK (
    mime_type IN ('image/jpeg', 'image/png', 'image/webp')
  ),
  file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0 AND file_size_bytes <= 10485760),
  width_px integer NULL CHECK (width_px IS NULL OR (width_px > 0 AND width_px <= 16384)),
  height_px integer NULL CHECK (height_px IS NULL OR (height_px > 0 AND height_px <= 16384)),
  sha256_checksum text NOT NULL CHECK (sha256_checksum ~ '^[0-9a-f]{64}$'),
  perceptual_hash text NULL CHECK (
    perceptual_hash IS NULL OR perceptual_hash ~ '^[0-9a-f]{16,64}$'
  ),
  embedding extensions.vector NULL,
  privacy_status public.image_privacy_status NOT NULL DEFAULT 'unprocessed',
  validation_status public.image_validation_status NOT NULL DEFAULT 'pending',
  exif_stripped boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  updated_at timestamptz NOT NULL DEFAULT timezone('utc', now()),
  CONSTRAINT uq_report_images_bucket_object UNIQUE (storage_bucket, storage_object_path)
);

CREATE INDEX idx_report_images_report_id
  ON public.report_images (report_id);

CREATE INDEX idx_report_images_sha256
  ON public.report_images (sha256_checksum);

CREATE INDEX idx_report_images_privacy_validation
  ON public.report_images (privacy_status, validation_status);

CREATE TRIGGER trg_report_images_immutable_created
  BEFORE UPDATE ON public.report_images
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.prevent_created_at_mutation();

CREATE TRIGGER trg_report_images_touch_updated
  BEFORE UPDATE ON public.report_images
  FOR EACH ROW
  EXECUTE FUNCTION app_internal.touch_updated_at();
