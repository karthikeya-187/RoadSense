-- Migration 07: Private storage bucket foundation for future photographic evidence (Phase 6).
-- Both buckets remain strictly private (public = false) with zero anon/authenticated storage.objects
-- upload or download policies until image privacy stripping and signed retrieval are implemented.

INSERT INTO storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
)
VALUES
  (
    'private-evidence-originals',
    'private-evidence-originals',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  ),
  (
    'private-evidence-redacted',
    'private-evidence-redacted',
    false,
    10485760,
    ARRAY['image/jpeg', 'image/png', 'image/webp']
  )
ON CONFLICT (id) DO NOTHING;
