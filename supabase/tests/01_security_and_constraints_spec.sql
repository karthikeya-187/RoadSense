-- Reference SQL Security, Integrity, and Spatial Verification Suite (Phase 3)
-- Every test runs inside an explicit transaction and ends with ROLLBACK so zero
-- fabricated test rows are ever persisted in the hosted Supabase database.
-- Automated execution with role switching, SAVEPOINT isolation, and assertions is
-- driven via `python scripts/db/run_security_tests.py`.

BEGIN;

-- Example role-switching pattern used by RoadSense transactional database tests:
-- 1. Seed ephemeral users/hazards strictly inside the uncommitted transaction.
-- 2. Switch execution context using SET LOCAL ROLE and request.jwt.claims / sub:
--    SET LOCAL ROLE anon;
--    SELECT set_config('request.jwt.claims', '{}', true);
--    SELECT set_config('request.jwt.claim.sub', '', true);
--
--    SET LOCAL ROLE authenticated;
--    SELECT set_config('request.jwt.claim.sub', '<user-uuid>', true);
--    SELECT set_config(
--      'request.jwt.claims',
--      json_build_object('sub', '<user-uuid>', 'role', 'authenticated')::text,
--      true
--    );
-- 3. Execute role-scoped reads/writes wrapped in SAVEPOINTs to verify 42501 / 23505 / 23503 / 23514 denials.
-- 4. End strictly with ROLLBACK.

ROLLBACK;
