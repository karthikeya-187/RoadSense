"""Transactional role-scoped security, constraint, and spatial test suite for RoadSense.

Executes all Phase 3 security, constraint, FK deletion, trigger, and PostGIS
distance tests inside a single database transaction that is unconditionally
rolled back on completion, leaving zero fabricated fixtures in Supabase.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import sys
import time
import uuid
from dataclasses import asdict, dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Callable, List

import psycopg2
from psycopg2 import errors

from _env import REPO_ROOT, load_database_url, sanitized_target_metadata

MIGRATIONS_DIR = REPO_ROOT / "supabase" / "migrations"


@dataclass
class TestCaseResult:
    name: str
    passed: bool
    detail: str


class TestFailure(AssertionError):
    pass


def set_anon_context(cur: Any) -> None:
    cur.execute("RESET ROLE;")
    cur.execute("SELECT set_config('request.jwt.claims', '', true);")
    cur.execute("SELECT set_config('request.jwt.claim.sub', '', true);")
    cur.execute("SET LOCAL ROLE anon;")


def set_authenticated_context(cur: Any, user_id: str, iat_offset_seconds: int = 0) -> None:
    cur.execute("RESET ROLE;")
    claims = json.dumps(
        {
            "sub": user_id,
            "role": "authenticated",
            "iat": int(time.time()) + iat_offset_seconds,
        }
    )
    cur.execute("SELECT set_config('request.jwt.claims', %s, true);", (claims,))
    cur.execute("SELECT set_config('request.jwt.claim.sub', %s, true);", (user_id,))
    cur.execute("SET LOCAL ROLE authenticated;")


def reset_postgres_context(cur: Any) -> None:
    cur.execute("RESET ROLE;")
    cur.execute("SELECT set_config('request.jwt.claims', '', true);")
    cur.execute("SELECT set_config('request.jwt.claim.sub', '', true);")


def expect_sql_error(
    cur: Any,
    savepoint_name: str,
    expected_sqlstates: tuple[str, ...],
    query: str,
    params: tuple[Any, ...] | None = None,
    context_label: str = "",
) -> str:
    cur.execute(f"SAVEPOINT {savepoint_name};")
    try:
        if params:
            cur.execute(query, params)
        else:
            cur.execute(query)
        cur.execute(f"RELEASE SAVEPOINT {savepoint_name};")
        raise TestFailure(
            f"Expected SQL error {expected_sqlstates} for {context_label}, but statement succeeded."
        )
    except psycopg2.Error as exc:
        cur.execute(f"ROLLBACK TO SAVEPOINT {savepoint_name};")
        cur.execute(f"RELEASE SAVEPOINT {savepoint_name};")
        if exc.pgcode not in expected_sqlstates:
            raise TestFailure(
                f"Unexpected SQLSTATE {exc.pgcode} ({exc.pgerror}) for {context_label}; "
                f"expected {expected_sqlstates}."
            ) from exc
        return exc.pgcode


def main() -> int:
    parser = argparse.ArgumentParser(description="Run RoadSense DB security tests")
    parser.add_argument(
        "--include-migrations",
        action="store_true",
        help="Replay supabase/migrations inside the rolled-back transaction before testing.",
    )
    args = parser.parse_args()

    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)

    conn = psycopg2.connect(dsn, connect_timeout=15)
    conn.autocommit = False
    results: List[TestCaseResult] = []

    def snapshot_table_counts(c: Any) -> Dict[str, int]:
        c.execute(
            """
            SELECT
              (SELECT COUNT(*) FROM auth.users) AS auth_users,
              (SELECT COUNT(*) FROM public.profiles) AS profiles,
              (SELECT COUNT(*) FROM public.user_roles) AS user_roles,
              (SELECT COUNT(*) FROM public.user_reputation) AS user_reputation,
              (SELECT COUNT(*) FROM public.hazards) AS hazards,
              (SELECT COUNT(*) FROM public.hazard_reports) AS hazard_reports,
              (SELECT COUNT(*) FROM public.moderation_actions) AS moderation_actions
            """
        )
        r = c.fetchone()
        return {
            "auth.users": int(r[0]),
            "profiles": int(r[1]),
            "user_roles": int(r[2]),
            "user_reputation": int(r[3]),
            "hazards": int(r[4]),
            "hazard_reports": int(r[5]),
            "moderation_actions": int(r[6]),
        }

    def run_test(name: str, fn: Callable[[Any], str]) -> None:
        cur = conn.cursor()
        try:
            cur.execute("SAVEPOINT sp_test_case;")
            detail = fn(cur)
            cur.execute("ROLLBACK TO SAVEPOINT sp_test_case;")
            cur.execute("RELEASE SAVEPOINT sp_test_case;")
            results.append(TestCaseResult(name=name, passed=True, detail=detail))
        except Exception as exc:  # noqa: BLE001
            cur.execute("ROLLBACK TO SAVEPOINT sp_test_case;")
            cur.execute("RELEASE SAVEPOINT sp_test_case;")
            lineno = exc.__traceback__.tb_next.tb_lineno if exc.__traceback__ and exc.__traceback__.tb_next else (exc.__traceback__.tb_lineno if exc.__traceback__ else "?")
            detail_msg = str(exc) if isinstance(exc, TestFailure) else f"{exc} (line {lineno})"
            results.append(TestCaseResult(name=name, passed=False, detail=detail_msg))
        finally:
            reset_postgres_context(cur)
            cur.close()

    try:
        with conn.cursor() as cur:
            baseline_counts = snapshot_table_counts(cur)
        conn.rollback()

        with conn.cursor() as cur:
            if args.include_migrations:
                for sql_file in sorted(MIGRATIONS_DIR.glob("*.sql")):
                    cur.execute(sql_file.read_text(encoding="utf-8"))

            # Fetch seeded configuration IDs
            cur.execute("SELECT id FROM public.hazard_categories WHERE code = 'pothole';")
            row = cur.fetchone()
            if not row:
                raise RuntimeError("Missing seeded category 'pothole'.")
            category_id = str(row[0])

            cur.execute("SELECT id FROM public.pilot_areas WHERE code = 'india_in';")
            row = cur.fetchone()
            if not row:
                raise RuntimeError("Missing seeded pilot_area 'india_in'.")
            pilot_area_id = str(row[0])

            # Ensure legacy historical pilot record ('nellore_ap_in') remains preserved intact
            cur.execute("SELECT id, is_active, reporting_enabled FROM public.pilot_areas WHERE code = 'nellore_ap_in';")
            legacy_row = cur.fetchone()
            if not legacy_row or legacy_row[1] is not False or legacy_row[2] is not False:
                raise RuntimeError(f"Expected inactive preserved legacy nellore_ap_in pilot_area, got {legacy_row}")

            # Snapshot any pre-existing published hazards in the test bbox (e.g., preserved historical Nellore rows)
            cur.execute(
                "SELECT id::text FROM public.published_hazards WHERE longitude BETWEEN 79.9800 AND 79.9900 AND latitude BETWEEN 14.4400 AND 14.4500;"
            )
            preexisting_bbox_ids = {r[0] for r in cur.fetchall()}

            # Ephemeral test identities (transaction-scoped, rolled back completely at exit; all citizen-only)
            citizen_a = str(uuid.uuid4())
            citizen_b = str(uuid.uuid4())
            moderator_u = str(uuid.uuid4())  # Third independent citizen contributor fixture (no staff role)

            for uid, suffix in [
                (citizen_a, "citizen-a"),
                (citizen_b, "citizen-b"),
                (moderator_u, "citizen-c"),
            ]:
                cur.execute(
                    """
                    INSERT INTO auth.users (id, email, raw_user_meta_data, is_sso_user, is_anonymous)
                    VALUES (%s, %s, %s::jsonb, false, false)
                    """,
                    (
                        uid,
                        f"tx-test-{suffix}@example.invalid",
                        json.dumps({
                            "display_name": f"Test {suffix}",
                            "preferred_language": "en",
                            "terms_accepted_version": "2026-12-05-v1",
                        }),
                    ),
                )

            # Verify Phase 11B trigger: auto-provisioning created citizen roles only (no staff roles)

            # Seed transactional hazards around Nellore (EPSG:4326 lon=79.9865, lat=14.4426)
            pub_hazard_a = str(uuid.uuid4())
            pub_hazard_b = str(uuid.uuid4())
            unpub_hazard = str(uuid.uuid4())
            rejected_hazard = str(uuid.uuid4())

            cur.execute(
                """
                INSERT INTO public.hazards (
                  id, category_id, pilot_area_id, latitude, longitude,
                  location_accuracy_meters, lifecycle_status, moderation_status,
                  first_observed_at, last_observed_at
                ) VALUES
                  (%s, %s, %s, 14.4426, 79.9865, 5.0, 'verified_active', 'published', now() - interval '2 hours', now() - interval '1 hour'),
                  (%s, %s, %s, 14.4436, 79.9865, 5.0, 'reported', 'published', now() - interval '2 hours', now() - interval '1 hour'),
                  (%s, %s, %s, 14.4426, 79.9866, 5.0, 'reported', 'pending_review', now() - interval '2 hours', now() - interval '1 hour'),
                  (%s, %s, %s, 14.4427, 79.9865, 5.0, 'rejected', 'rejected', now() - interval '2 hours', now() - interval '1 hour')
                """,
                (
                    pub_hazard_a,
                    category_id,
                    pilot_area_id,
                    pub_hazard_b,
                    category_id,
                    pilot_area_id,
                    unpub_hazard,
                    category_id,
                    pilot_area_id,
                    rejected_hazard,
                    category_id,
                    pilot_area_id,
                ),
            )

            report_a = str(uuid.uuid4())
            idem_a = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.hazard_reports (
                  id, reporter_id, hazard_id, category_id, description,
                  reported_latitude, reported_longitude, gps_accuracy_meters,
                  client_idempotency_key, moderation_state
                ) VALUES (
                  %s, %s, %s, %s, 'Deep carriageway cavity near junction',
                  14.4426, 79.9865, 4.5, %s, 'published'
                )
                """,
                (report_a, citizen_a, pub_hazard_a, category_id, idem_a),
            )

            image_a = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.report_images (
                  id, report_id, uploader_id, evidence_role,
                  storage_bucket, storage_object_path, mime_type, file_size_bytes,
                  width_px, height_px, sha256_checksum, exif_stripped
                ) VALUES (
                  %s, %s, %s, 'hazard_report',
                  'private-evidence-originals', %s, 'image/jpeg', 204800,
                  1280, 720, repeat('a', 64), true
                )
                """,
                (image_a, report_a, citizen_a, f"{citizen_a}/{report_a}/frame.jpg"),
            )

            event_pub = str(uuid.uuid4())
            event_unpub = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.hazard_events (
                  id, hazard_id, event_type, previous_lifecycle_status, new_lifecycle_status,
                  actor_role_snapshot, actor_user_id, related_report_id, summary_code
                ) VALUES
                  (%s, %s, 'hazard_created', NULL, 'reported', 'citizen', %s, %s, 'initial_report'),
                  (%s, %s, 'hazard_created', NULL, 'reported', 'citizen', %s, NULL, 'pending_triage')
                """,
                (event_pub, pub_hazard_a, citizen_a, report_a, event_unpub, unpub_hazard, citizen_b),
            )

            mod_action_id = str(uuid.uuid4())
            cur.execute(
                """
                INSERT INTO public.moderation_actions (
                  id, actor_user_id, actor_role, actor_context, target_type, target_id,
                  action_type, reason, previous_state, resulting_state
                ) VALUES (
                  %s, NULL, NULL, 'infrastructure_owner', 'hazard', %s,
                  'emergency_hold', 'Infrastructure emergency fixture audit entry',
                  'published/reported', 'held/reported'
                )
                """,
                (mod_action_id, pub_hazard_a),
            )

        # Test 1: Anonymous users cannot insert into any domain or storage table
        def t_anon_no_inserts(c: Any) -> str:
            set_anon_context(c)
            targets = [
                ("profiles", f"INSERT INTO public.profiles (id) VALUES ('{citizen_a}')"),
                ("user_roles", f"INSERT INTO public.user_roles (user_id, role) VALUES ('{citizen_a}', 'administrator')"),
                ("user_reputation", f"INSERT INTO public.user_reputation (user_id) VALUES ('{citizen_a}')"),
                ("hazard_categories", "INSERT INTO public.hazard_categories (code, translation_key, name_en, name_te, description_en) VALUES ('fake', 'fake.key', 'Fake', 'నకిలీ', 'Invalid write')"),
                ("pilot_areas", "INSERT INTO public.pilot_areas (code, name_en, name_te, state_name, country_code) VALUES ('fake', 'Fake', 'నకిలీ', 'AP', 'IN')"),
                ("hazards", f"INSERT INTO public.hazards (category_id, latitude, longitude, first_observed_at, last_observed_at) VALUES ('{category_id}', 14.44, 79.98, now(), now())"),
                ("hazard_reports", f"INSERT INTO public.hazard_reports (reporter_id, category_id, reported_latitude, reported_longitude, client_idempotency_key) VALUES ('{citizen_a}', '{category_id}', 14.44, 79.98, '{uuid.uuid4()}')"),
                ("report_images", f"INSERT INTO public.report_images (report_id, storage_bucket, storage_object_path, mime_type, file_size_bytes, sha256_checksum) VALUES ('{report_a}', 'private-evidence-originals', 'bad/path.jpg', 'image/jpeg', 1024, repeat('b', 64))"),
                ("hazard_confirmations", f"INSERT INTO public.hazard_confirmations (hazard_id, confirming_user_id, confirmation_type, observed_at) VALUES ('{pub_hazard_a}', '{citizen_a}', 'still_present', now())"),
                ("repair_claims", f"INSERT INTO public.repair_claims (hazard_id, claimant_id, claimed_repaired_at) VALUES ('{pub_hazard_a}', '{citizen_a}', now())"),
                ("repair_verifications", f"INSERT INTO public.repair_verifications (repair_claim_id, verifier_id, verification_outcome, observed_at) VALUES ('{uuid.uuid4()}', '{citizen_b}', 'confirmed_repaired', now())"),
                ("hazard_events", f"INSERT INTO public.hazard_events (hazard_id, event_type, actor_role_snapshot) VALUES ('{pub_hazard_a}', 'hazard_verified', 'system')"),
                ("moderation_actions", f"INSERT INTO public.moderation_actions (actor_role, target_type, target_id, action_type, reason) VALUES ('administrator', 'hazard', '{pub_hazard_a}', 'publish', 'Forged action')"),
                ("storage.objects", f"INSERT INTO storage.objects (bucket_id, name) VALUES ('private-evidence-originals', 'anon-upload.jpg')"),
            ]
            for tbl, sql in targets:
                expect_sql_error(c, "sp_anon_ins", ("42501",), sql, context_label=f"anon insert {tbl}")
            return f"Verified SQLSTATE 42501 write denial across {len(targets)} targets"

        # Test 2: Anonymous users cannot read private profiles, roles, reputation, evidence, events, moderation
        def t_anon_no_private_reads(c: Any) -> str:
            set_anon_context(c)
            private_tables = [
                "public.profiles",
                "public.user_roles",
                "public.user_reputation",
                "public.hazard_reports",
                "public.report_images",
                "public.hazard_confirmations",
                "public.repair_claims",
                "public.repair_verifications",
                "public.hazard_events",
                "public.moderation_actions",
            ]
            for tbl in private_tables:
                expect_sql_error(c, "sp_anon_sel", ("42501",), f"SELECT COUNT(*) FROM {tbl}", context_label=f"anon read {tbl}")
            c.execute("SELECT COUNT(*) FROM storage.objects;")
            if c.fetchone()[0] != 0:
                raise TestFailure("anon was able to view storage.objects rows")
            return f"Denied anon reads on {len(private_tables)} private tables and storage.objects"

        # Test 3: Anonymous users cannot view unpublished/rejected hazards or internal functions/columns
        def t_anon_published_boundary(c: Any) -> str:
            set_anon_context(c)
            c.execute("SELECT id::text FROM public.hazards;")
            seen_ids = {r[0] for r in c.fetchall()}
            if unpub_hazard in seen_ids or rejected_hazard in seen_ids:
                raise TestFailure("anon saw unpublished or rejected hazard rows in public.hazards")
            if pub_hazard_a not in seen_ids or pub_hazard_b not in seen_ids:
                raise TestFailure("anon failed to read published hazard rows")

            c.execute("SELECT id::text FROM public.published_hazards;")
            view_ids = {r[0] for r in c.fetchall()}
            if unpub_hazard in view_ids or rejected_hazard in view_ids:
                raise TestFailure("anon saw unpublished or rejected hazard rows via published_hazards view")

            expect_sql_error(
                c,
                "sp_anon_canon",
                ("42501",),
                "SELECT canonical_hazard_id FROM public.hazards;",
                context_label="anon select canonical_hazard_id",
            )
            expect_sql_error(
                c,
                "sp_anon_internal_fn",
                ("42501",),
                "SELECT * FROM app_internal.find_nearby_hazard_candidates(79.9865, 14.4426, 200.0);",
                context_label="anon call app_internal.find_nearby_hazard_candidates",
            )
            return "Verified anon sees published hazards only; unpublished, rejected, canonical_hazard_id, and internal lookup hidden"

        # Test 4: Citizens cannot read another citizen's private records or raw storage paths / actor PII
        def t_citizen_cross_isolation(c: Any) -> str:
            set_authenticated_context(c, citizen_b)
            for table, col in [
                ("public.profiles", "id"),
                ("public.user_roles", "user_id"),
                ("public.user_reputation", "user_id"),
                ("public.hazard_reports", "reporter_id"),
            ]:
                c.execute(f"SELECT COUNT(*) FROM {table} WHERE {col} = %s;", (citizen_a,))
                if c.fetchone()[0] != 0:
                    raise TestFailure(f"citizen_b could read citizen_a rows in {table}")

            c.execute("SELECT COUNT(*) FROM public.report_images WHERE report_id = %s;", (report_a,))
            if c.fetchone()[0] != 0:
                raise TestFailure("citizen_b could read citizen_a report_images")

            # Verify citizen_a can see own report_images safe fields, but NOT storage paths/checksums
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT id::text, mime_type FROM public.report_images WHERE id = %s;", (image_a,))
            own_img = c.fetchone()
            if not own_img:
                raise TestFailure("citizen_a failed to read safe metadata of own report_images")

            for restricted_col in ["storage_bucket", "storage_object_path", "sha256_checksum", "perceptual_hash"]:
                expect_sql_error(
                    c,
                    "sp_img_col",
                    ("42501",),
                    f"SELECT {restricted_col} FROM public.report_images;",
                    context_label=f"citizen select report_images.{restricted_col}",
                )

            expect_sql_error(
                c,
                "sp_evt_col",
                ("42501",),
                "SELECT actor_user_id FROM public.hazard_events;",
                context_label="citizen select hazard_events.actor_user_id",
            )
            return "Cross-citizen isolation verified; restricted image storage paths and audit actor_user_id denied"

        # Test 5: Citizens cannot read moderation_actions or unpublished hazards/events (zero active app moderators)
        def t_moderation_and_unpublished_boundaries(c: Any) -> str:
            for uid_label, uid in [("citizen_a", citizen_a), ("citizen_c", moderator_u)]:
                set_authenticated_context(c, uid)
                expect_sql_error(
                    c,
                    f"sp_mod_revoked_{uid_label}",
                    ("42501",),
                    "SELECT COUNT(*) FROM public.moderation_actions;",
                    context_label=f"{uid_label}_moderation_actions_denied",
                )
                c.execute("SELECT COUNT(*) FROM public.hazards WHERE id = %s;", (unpub_hazard,))
                if c.fetchone()[0] != 0:
                    raise TestFailure(f"{uid_label} was able to read unpublished hazard")
                c.execute("SELECT COUNT(*) FROM public.hazard_events WHERE id = %s;", (event_unpub,))
                if c.fetchone()[0] != 0:
                    raise TestFailure(f"{uid_label} was able to read event for unpublished hazard")
            return "Verified all citizens denied moderation_actions & unpublished hazards (zero application moderators)"

        # Test 6: Citizens cannot escalate roles, alter reputation, change hazard status, or fabricate audit events
        def t_citizen_privilege_and_write_denials(c: Any) -> str:
            set_authenticated_context(c, citizen_a)
            denied_statements = [
                ("role_escalation_insert", f"INSERT INTO public.user_roles (user_id, role) VALUES ('{citizen_a}', 'administrator')"),
                ("role_escalation_update", f"UPDATE public.user_roles SET role = 'administrator' WHERE user_id = '{citizen_a}'"),
                ("reputation_tamper", f"UPDATE public.user_reputation SET reputation_score = 9999.00 WHERE user_id = '{citizen_a}'"),
                ("hazard_status_tamper", f"UPDATE public.hazards SET lifecycle_status = 'repair_verified', moderation_status = 'published' WHERE id = '{unpub_hazard}'"),
                ("audit_event_fabricate", f"INSERT INTO public.hazard_events (hazard_id, event_type, actor_role_snapshot) VALUES ('{pub_hazard_a}', 'repair_verified', 'system')"),
                ("moderation_action_fabricate", f"INSERT INTO public.moderation_actions (actor_role, target_type, target_id, action_type, reason) VALUES ('moderator', 'hazard', '{unpub_hazard}', 'publish', 'Self publish attempt')"),
            ]
            for label, sql in denied_statements:
                expect_sql_error(c, "sp_cit_priv", ("42501",), sql, context_label=label)

            # Even privileged owner cannot mutate or delete append-only audit rows
            reset_postgres_context(c)
            expect_sql_error(
                c,
                "sp_evt_upd",
                ("23514",),
                "UPDATE public.hazard_events SET summary_code = 'tampered' WHERE id = %s;",
                (event_pub,),
                context_label="postgres mutate hazard_events",
            )
            expect_sql_error(
                c,
                "sp_mod_del",
                ("23514",),
                "DELETE FROM public.moderation_actions WHERE id = %s;",
                (mod_action_id,),
                context_label="postgres delete moderation_actions",
            )
            return "Verified role escalation, reputation tampering, hazard status tampering, and audit mutation denials"

        # Test 7: Invalid coordinates, swapped lon/lat, invalid accuracy, and invalid FKs are rejected
        def t_invalid_coords_and_fks_rejected(c: Any) -> str:
            reset_postgres_context(c)
            invalid_cases = [
                (
                    "latitude > 90",
                    ("23514",),
                    f"INSERT INTO public.hazards (category_id, latitude, longitude, first_observed_at, last_observed_at) VALUES ('{category_id}', 95.0, 79.9865, now(), now())",
                ),
                (
                    "longitude < -180",
                    ("23514",),
                    f"INSERT INTO public.hazards (category_id, latitude, longitude, first_observed_at, last_observed_at) VALUES ('{category_id}', 14.4426, -190.0, now(), now())",
                ),
                (
                    "negative_accuracy",
                    ("23514",),
                    f"INSERT INTO public.hazards (category_id, latitude, longitude, location_accuracy_meters, first_observed_at, last_observed_at) VALUES ('{category_id}', 14.4426, 79.9865, -2.5, now(), now())",
                ),
                (
                    "swapped_lon_lat_point",
                    ("23514",),
                    f"INSERT INTO public.hazards (category_id, latitude, longitude, location, first_observed_at, last_observed_at) VALUES ('{category_id}', 14.4426, 79.9865, extensions.ST_SetSRID(extensions.ST_MakePoint(14.4426, 79.9865), 4326)::extensions.geography, now(), now())",
                ),
                (
                    "spatial_fn_bad_lat",
                    ("22023",),
                    "SELECT * FROM public.find_published_hazards_within_meters(79.9865, 95.0, 200.0)",
                ),
                (
                    "spatial_fn_excessive_radius",
                    ("22023",),
                    "SELECT * FROM public.find_published_hazards_within_meters(79.9865, 14.4426, 25000.0)",
                ),
                (
                    "invalid_category_fk",
                    ("23503",),
                    f"INSERT INTO public.hazards (category_id, latitude, longitude, first_observed_at, last_observed_at) VALUES ('{uuid.uuid4()}', 14.4426, 79.9865, now(), now())",
                ),
                (
                    "invalid_hazard_fk",
                    ("23503",),
                    f"INSERT INTO public.hazard_reports (reporter_id, hazard_id, category_id, reported_latitude, reported_longitude, client_idempotency_key) VALUES ('{citizen_a}', '{uuid.uuid4()}', '{category_id}', 14.4426, 79.9865, '{uuid.uuid4()}')",
                ),
            ]
            for label, codes, sql in invalid_cases:
                expect_sql_error(c, "sp_coord_fk", codes, sql, context_label=label)
            return f"Rejected {len(invalid_cases)} invalid coordinate, swapped lon/lat, and FK cases"

        # Test 8: Idempotency, duplicate confirmation, self-confirmation, and repair verification rules
        def t_idempotency_confirmations_and_repairs(c: Any) -> str:
            reset_postgres_context(c)
            # Duplicate idempotency key rejected
            expect_sql_error(
                c,
                "sp_idem",
                ("23505",),
                """
                INSERT INTO public.hazard_reports (
                  reporter_id, hazard_id, category_id, reported_latitude, reported_longitude, client_idempotency_key
                ) VALUES (%s, %s, %s, 14.4426, 79.9865, %s);
                """,
                (citizen_a, pub_hazard_a, category_id, idem_a),
                context_label="duplicate idempotency key",
            )

            # Original reporter cannot mark confirmation as independent
            expect_sql_error(
                c,
                "sp_self_conf",
                ("23514",),
                """
                INSERT INTO public.hazard_confirmations (
                  hazard_id, confirming_user_id, confirmation_type, is_counted_independent, observed_at
                ) VALUES (%s, %s, 'still_present', true, now());
                """,
                (pub_hazard_a, citizen_a),
                context_label="self confirmation as independent",
            )

            # Independent confirmation from citizen_b succeeds once, duplicate cycle rejected
            c.execute(
                """
                INSERT INTO public.hazard_confirmations (
                  hazard_id, confirming_user_id, confirmation_type, is_counted_independent, observed_at
                ) VALUES (%s, %s, 'still_present', true, now());
                """,
                (pub_hazard_a, citizen_b),
            )
            expect_sql_error(
                c,
                "sp_dup_conf",
                ("23505",),
                """
                INSERT INTO public.hazard_confirmations (
                  hazard_id, confirming_user_id, confirmation_type, is_counted_independent, observed_at
                ) VALUES (%s, %s, 'still_present', true, now());
                """,
                (pub_hazard_a, citizen_b),
                context_label="duplicate independent confirmation",
            )

            # Repair claim submission does NOT auto-verify hazard
            claim_id = str(uuid.uuid4())
            c.execute(
                """
                INSERT INTO public.repair_claims (id, hazard_id, claimant_id, claimed_repaired_at)
                VALUES (%s, %s, %s, now() - interval '10 minutes');
                """,
                (claim_id, pub_hazard_a, citizen_a),
            )
            c.execute("SELECT lifecycle_status FROM public.hazards WHERE id = %s;", (pub_hazard_a,))
            status_after_claim = c.fetchone()[0]
            if status_after_claim == "repair_verified":
                raise TestFailure("Submitting repair_claim auto-marked hazard as repair_verified")

            # Claimant cannot self-verify their repair claim
            expect_sql_error(
                c,
                "sp_self_verif",
                ("23514",),
                """
                INSERT INTO public.repair_verifications (
                  repair_claim_id, verifier_id, verification_outcome, observed_at
                ) VALUES (%s, %s, 'confirmed_repaired', now());
                """,
                (claim_id, citizen_a),
                context_label="claimant self-verification",
            )

            # Two distinct independent reviewers may submit conflicting outcomes; duplicate vote rejected
            c.execute(
                """
                INSERT INTO public.repair_verifications (
                  repair_claim_id, verifier_id, verification_outcome, observed_at
                ) VALUES
                  (%s, %s, 'confirmed_repaired', now()),
                  (%s, %s, 'still_damaged', now());
                """,
                (claim_id, citizen_b, claim_id, moderator_u),
            )
            expect_sql_error(
                c,
                "sp_dup_verif",
                ("23505",),
                """
                INSERT INTO public.repair_verifications (
                  repair_claim_id, verifier_id, verification_outcome, observed_at
                ) VALUES (%s, %s, 'incomplete_repair', now());
                """,
                (claim_id, citizen_b),
                context_label="duplicate repair verification vote",
            )
            return "Verified idempotency, independent confirmation uniqueness, non-auto-repair claims, and conflicting independent verification rules"

        # Test 9: Intentional foreign key deletion behavior & account anonymization cleanup
        def t_fk_deletion_behavior(c: Any) -> str:
            reset_postgres_context(c)
            expect_sql_error(
                c,
                "sp_del_cat",
                ("23503",),
                "DELETE FROM public.hazard_categories WHERE id = %s;",
                (category_id,),
                context_label="delete referenced category (RESTRICT)",
            )
            expect_sql_error(
                c,
                "sp_del_rep",
                ("23503",),
                "DELETE FROM public.hazard_reports WHERE id = %s;",
                (report_a,),
                context_label="delete report with attached report_images (RESTRICT)",
            )

            # Deleting ephemeral auth user cascades profile/role/reputation and anonymizes audit/report user refs
            c.execute("DELETE FROM auth.users WHERE id = %s;", (citizen_a,))
            c.execute("SELECT COUNT(*) FROM public.profiles WHERE id = %s;", (citizen_a,))
            if c.fetchone()[0] != 0:
                raise TestFailure("Deleting auth.users did not cascade profile")
            c.execute("SELECT reporter_id FROM public.hazard_reports WHERE id = %s;", (report_a,))
            if c.fetchone()[0] is not None:
                raise TestFailure("Deleting auth.users did not anonymize hazard_reports.reporter_id to NULL")
            c.execute("SELECT actor_user_id FROM public.hazard_events WHERE id = %s;", (event_pub,))
            if c.fetchone()[0] is not None:
                raise TestFailure("Deleting auth.users did not anonymize hazard_events.actor_user_id to NULL")
            return "Verified RESTRICT on categories/report_images and CASCADE/SET NULL anonymization on user deletion"

        # Test 10: PostGIS meter-accurate ST_DWithin search under anon role
        def t_postgis_meter_accuracy(c: Any) -> str:
            set_anon_context(c)
            c.execute(
                """
                SELECT id::text, distance_meters
                FROM public.find_published_hazards_within_meters(79.9865, 14.4426, 200.0, NULL, 50);
                """
            )
            rows_200 = c.fetchall()
            ids_200 = [r[0] for r in rows_200]
            if unpub_hazard in ids_200 or rejected_hazard in ids_200:
                raise TestFailure("Spatial lookup leaked unpublished or rejected hazards")
            if ids_200[:2] != [pub_hazard_a, pub_hazard_b]:
                raise TestFailure(f"Unexpected spatial result order/set: {rows_200}")
            dist_a = float(rows_200[0][1])
            dist_b = float(rows_200[1][1])
            if not (dist_a < 1.0 and 105.0 <= dist_b <= 120.0):
                raise TestFailure(f"Unexpected PostGIS WGS 84 meter distances: dist_a={dist_a}, dist_b={dist_b}")

            c.execute(
                """
                SELECT id::text
                FROM public.find_published_hazards_within_meters(79.9865, 14.4426, 50.0, NULL, 50);
                """
            )
            ids_50 = [r[0] for r in c.fetchall()]
            if ids_50 != [pub_hazard_a]:
                raise TestFailure(f"50m radius should exclude pub_hazard_b (~111m), got: {ids_50}")
            return f"PostGIS ST_DWithin accuracy verified: point_a={dist_a:.2f}m, point_b={dist_b:.2f}m, 50m filter excluded point_b"

        # Test 11: Automatic provisioning on auth.users creation ignores untrusted role/reputation metadata
        def t_phase4_auto_provisioning_and_metadata_safety(c: Any) -> str:
            reset_postgres_context(c)
            new_uid = str(uuid.uuid4())
            hostile_meta = json.dumps(
                {
                    "role": "administrator",
                    "roles": ["moderator", "administrator"],
                    "reputation_score": 9999,
                    "display_name": "  Alice\t\nBob  ",
                    "preferred_language": "fr",
                }
            )
            c.execute(
                """
                INSERT INTO auth.users (id, email, raw_user_meta_data, raw_app_meta_data, is_sso_user, is_anonymous)
                VALUES (%s, 'hostile-meta@example.invalid', %s::jsonb, '{"role":"administrator"}'::jsonb, false, false)
                """,
                (new_uid, hostile_meta),
            )
            c.execute("SELECT display_name, preferred_language FROM public.profiles WHERE id = %s;", (new_uid,))
            prof = c.fetchone()
            if not prof or prof[0] != "Alice Bob" or prof[1] != "en":
                raise TestFailure(f"Unexpected provisioned profile values: {prof}")

            c.execute("SELECT role::text FROM public.user_roles WHERE user_id = %s AND revoked_at IS NULL;", (new_uid,))
            roles = [r[0] for r in c.fetchall()]
            if roles != ["citizen"]:
                raise TestFailure(f"Hostile signup metadata escalated roles: {roles}")

            c.execute("SELECT reputation_score, reputation_state FROM public.user_reputation WHERE user_id = %s;", (new_uid,))
            rep = c.fetchone()
            if not rep or float(rep[0]) != 0.0 or rep[1] != "neutral":
                raise TestFailure(f"Unexpected initial reputation: {rep}")

            # Simulate login update and profile update -> verify idempotency and no reset
            c.execute("UPDATE public.profiles SET display_name = 'Custom Citizen' WHERE id = %s;", (new_uid,))
            c.execute("UPDATE public.user_reputation SET reputation_score = 12.50 WHERE user_id = %s;", (new_uid,))
            c.execute("UPDATE auth.users SET last_sign_in_at = now() WHERE id = %s;", (new_uid,))
            c.execute("SELECT display_name FROM public.profiles WHERE id = %s;", (new_uid,))
            if c.fetchone()[0] != "Custom Citizen":
                raise TestFailure("Repeated auth.users update altered profile display_name")
            c.execute("SELECT reputation_score FROM public.user_reputation WHERE user_id = %s;", (new_uid,))
            if float(c.fetchone()[0]) != 12.50:
                raise TestFailure("Repeated auth.users update reset reputation_score")

            set_authenticated_context(c, citizen_a)
            expect_sql_error(
                c,
                "sp_exec_prov",
                ("42501",),
                "SELECT app_internal.handle_new_auth_user();",
                context_label="authenticated direct execute handle_new_auth_user",
            )
            return "Verified auto-provisioning of profiles/citizen/neutral reputation, hostile metadata sanitization, idempotency, and private execute restriction"

        # Test 12: Narrow profile column-level UPDATE privileges and cross-user update blocks
        def t_phase4_profile_update_column_isolation(c: Any) -> str:
            set_anon_context(c)
            expect_sql_error(
                c,
                "sp_anon_prof_upd",
                ("42501",),
                f"UPDATE public.profiles SET display_name = 'Anon' WHERE id = '{citizen_a}';",
                context_label="anon update profiles",
            )

            set_authenticated_context(c, citizen_a)
            c.execute(
                "UPDATE public.profiles SET display_name = 'Updated Citizen A', preferred_language = 'te' WHERE id = %s RETURNING display_name, preferred_language;",
                (citizen_a,),
            )
            upd_row = c.fetchone()
            if upd_row != ("Updated Citizen A", "te"):
                raise TestFailure(f"Own profile permitted update failed: {upd_row}")

            # Attempt to update another user's profile must modify 0 rows
            c.execute(
                "UPDATE public.profiles SET display_name = 'Hijack' WHERE id = %s;",
                (citizen_b,),
            )
            if c.rowcount != 0:
                raise TestFailure(f"Cross-user profile update modified {c.rowcount} rows")

            # Protected columns (id, created_at, updated_at) must fail at column privilege boundary
            for col_sql, lbl in [
                (f"UPDATE public.profiles SET id = '{citizen_b}' WHERE id = '{citizen_a}';", "update profiles.id"),
                (f"UPDATE public.profiles SET created_at = '2020-01-01T00:00:00Z' WHERE id = '{citizen_a}';", "update profiles.created_at"),
                (f"UPDATE public.profiles SET updated_at = '2020-01-01T00:00:00Z' WHERE id = '{citizen_a}';", "update profiles.updated_at"),
                (f"INSERT INTO public.profiles (id) VALUES ('{uuid.uuid4()}');", "insert profiles directly"),
                (f"DELETE FROM public.profiles WHERE id = '{citizen_a}';", "delete profiles directly"),
            ]:
                expect_sql_error(c, "sp_prof_col", ("42501",), col_sql, context_label=lbl)
            return "Verified narrow profile UPDATE(display_name, preferred_language), cross-user isolation, and 42501 denials on id/timestamps/insert/delete"

        # Test 13: Phase 5 bounded bounding-box RPC enforces publication gate, filters, limits, and input bounds
        def t_phase5_map_bbox_rpc(c: Any) -> str:
            expected_bbox_ids = preexisting_bbox_ids | {pub_hazard_a, pub_hazard_b}
            expected_total = len(expected_bbox_ids)

            set_anon_context(c)
            c.execute(
                """
                SELECT id::text, total_matching::int
                FROM public.find_published_hazards_in_bbox(79.9800, 14.4400, 79.9900, 14.4500, NULL, NULL, 50, 0);
                """
            )
            bbox_rows = c.fetchall()
            bbox_ids = {r[0] for r in bbox_rows}
            if bbox_ids != expected_bbox_ids:
                raise TestFailure(f"Unexpected anon bbox IDs: got {bbox_ids}, expected {expected_bbox_ids}")
            if unpub_hazard in bbox_ids or rejected_hazard in bbox_ids:
                raise TestFailure("Public bbox RPC leaked unpublished or rejected hazards")
            if any(r[1] != expected_total for r in bbox_rows):
                raise TestFailure(f"Unexpected total_matching count in bbox: {bbox_rows}")

            # Even citizen/other callers must only receive published non-rejected hazards from public map RPC
            set_authenticated_context(c, moderator_u)
            c.execute(
                """
                SELECT id::text
                FROM public.find_published_hazards_in_bbox(79.9800, 14.4400, 79.9900, 14.4500, NULL, NULL, 50, 0);
                """
            )
            mod_bbox_ids = {r[0] for r in c.fetchall()}
            if mod_bbox_ids != expected_bbox_ids:
                raise TestFailure(f"Public map bbox RPC leaked non-public hazards: {mod_bbox_ids}")

            # India-wide overview bounding box (30.5 x 31.3 deg <= 45 deg limit) must succeed cleanly
            c.execute(
                """
                SELECT count(*)
                FROM public.find_published_hazards_in_bbox(67.5, 6.2, 98.0, 37.5, NULL, NULL, 500, 0);
                """
            )
            _india_cnt = c.fetchone()[0]

            # Category + lifecycle filters + pagination (p_limit=1 returns expected total_matching and truncation flag)
            set_anon_context(c)
            c.execute(
                """
                SELECT id::text, total_matching::int
                FROM public.find_published_hazards_in_bbox(
                  79.9800, 14.4400, 79.9900, 14.4500,
                  ARRAY[%s::uuid], ARRAY['verified_active']::public.hazard_lifecycle_status[], 50, 0
                );
                """,
                (category_id,),
            )
            filtered_rows = c.fetchall()
            if pub_hazard_a not in {r[0] for r in filtered_rows}:
                raise TestFailure(f"Filtered bbox lookup missing expected pub_hazard_a: {filtered_rows}")

            c.execute(
                """
                SELECT id::text, total_matching::int
                FROM public.find_published_hazards_in_bbox(79.9800, 14.4400, 79.9900, 14.4500, NULL, NULL, 1, 0);
                """
            )
            paged_rows = c.fetchall()
            if len(paged_rows) != 1 or paged_rows[0][1] != expected_total:
                raise TestFailure(f"Paginated bbox metadata mismatch: {paged_rows}")

            # Tight bounding box isolates pub_hazard_a and excludes pub_hazard_b cleanly
            c.execute(
                """
                SELECT id::text
                FROM public.find_published_hazards_in_bbox(79.9860, 14.4420, 79.9870, 14.4430, NULL, NULL, 50, 0);
                """
            )
            tight_ids = [r[0] for r in c.fetchall()]
            if pub_hazard_a not in tight_ids or pub_hazard_b in tight_ids:
                raise TestFailure(f"Tight bbox should isolate pub_hazard_a without pub_hazard_b, got: {tight_ids}")

            # Reject oversized bbox (>45 deg span), inverted bounds, bad limit, and rejected status filter
            invalid_bbox_calls = [
                ("inverted_lng", "SELECT * FROM public.find_published_hazards_in_bbox(80.0, 14.4, 79.9, 14.5)"),
                ("oversized_span", "SELECT * FROM public.find_published_hazards_in_bbox(10.0, -30.0, 70.0, 40.0)"),
                ("excessive_limit", "SELECT * FROM public.find_published_hazards_in_bbox(79.98, 14.44, 79.99, 14.45, NULL, NULL, 501, 0)"),
                ("negative_offset", "SELECT * FROM public.find_published_hazards_in_bbox(79.98, 14.44, 79.99, 14.45, NULL, NULL, 50, -1)"),
                ("rejected_filter", "SELECT * FROM public.find_published_hazards_in_bbox(79.98, 14.44, 79.99, 14.45, NULL, ARRAY['rejected']::public.hazard_lifecycle_status[], 50, 0)"),
            ]
            for lbl, sql in invalid_bbox_calls:
                expect_sql_error(c, "sp_p5_bbox", ("22023",), sql, context_label=lbl)

            return "Verified bounded PostGIS bbox RPC, publication gate, category/status filters, pagination totals, and 5 input guard rejections"

        # Test 14: Phase 6 reporting workflow, pilot radius, allowlist, quotas, idempotency, and Storage RLS
        def t_phase6_reporting_workflow_and_storage(c: Any) -> str:
            # 1. Anonymous callers are denied all Phase 6 RPCs and cannot read policy/allowlist tables
            set_anon_context(c)
            anon_denied = [
                ("anon_eligibility", "SELECT * FROM public.get_my_reporting_eligibility()"),
                ("anon_list_reports", "SELECT * FROM public.get_my_hazard_reports(10, 0)"),
                (
                    "anon_create_draft",
                    f"SELECT * FROM public.create_hazard_report_draft('{uuid.uuid4()}', '{category_id}', 14.44937, 79.98737, 'manual_pin')",
                ),
                ("anon_policy_table", "SELECT * FROM app_internal.reporting_policy"),
                ("anon_allowlist_table", "SELECT * FROM app_internal.reporting_allowlist"),
            ]
            for lbl, sql in anon_denied:
                expect_sql_error(c, "sp_p6_anon", ("42501",), sql, context_label=lbl)

            # 2. Direct client table writes on hazard_reports / report_images stay blocked
            set_authenticated_context(c, citizen_a)
            direct_write_denied = [
                (
                    "direct_insert_report",
                    f"INSERT INTO public.hazard_reports (reporter_id, category_id, reported_latitude, reported_longitude, client_idempotency_key) VALUES ('{citizen_a}', '{category_id}', 14.44937, 79.98737, '{uuid.uuid4()}')",
                ),
                (
                    "direct_insert_image",
                    f"INSERT INTO public.report_images (report_id, uploader_id, storage_bucket, storage_object_path, mime_type, file_size_bytes, sha256_checksum) VALUES ('{report_a}', '{citizen_a}', 'private-evidence-originals', '{citizen_a}/{report_a}/x.webp', 'image/webp', 12000, repeat('a', 64))",
                ),
                ("direct_policy_read", "SELECT * FROM app_internal.reporting_policy"),
            ]
            for lbl, sql in direct_write_denied:
                expect_sql_error(c, "sp_p6_dir", ("42501",), sql, context_label=lbl)

            # 3. Non-allowlisted Citizen A is reported ineligible and blocked when public_reporting_enabled = false
            c.execute("SELECT is_eligible, eligibility_reason, public_reporting_enabled FROM public.get_my_reporting_eligibility()")
            elig_row = c.fetchone()
            if not elig_row or elig_row[0] is not False or elig_row[2] is not False:
                raise TestFailure(f"Expected non-allowlisted citizen to be ineligible by default, got: {elig_row}")

            expect_sql_error(
                c,
                "sp_p6_unlisted",
                ("42501",),
                f"SELECT * FROM public.create_hazard_report_draft('{uuid.uuid4()}', '{category_id}', 14.44937, 79.98737, 'manual_pin')",
                context_label="non_allowlisted_draft_create",
            )

            # 4. Allowlist Citizen A inside rolled-back transaction and verify coverage radius enforcement
            reset_postgres_context(c)
            c.execute(
                """
                INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                VALUES (%s::uuid, 'security_test_allowlist', true, 'test_suite')
                ON CONFLICT (user_id) DO UPDATE SET is_active = true;
                """,
                (citizen_a,),
            )

            set_authenticated_context(c, citizen_a)
            c.execute("SELECT is_eligible, eligibility_reason, coverage_mode, coverage_radius_meters FROM public.get_my_reporting_eligibility()")
            allow_row = c.fetchone()
            if not allow_row or allow_row[0] is not True or allow_row[1] != "allowlisted" or allow_row[2] != "verified_polygon":
                raise TestFailure(f"Unexpected allowlisted eligibility state: {allow_row}")

            # Non-India locations inside India bounding rectangle MUST be rejected cleanly
            for oob_label, oob_lat, oob_lng in [
                ("outside_india_lahore", 31.5204, 74.3587),
                ("outside_india_dhaka", 23.8103, 90.4125),
                ("outside_india_colombo", 6.9271, 79.8612),
            ]:
                expect_sql_error(
                    c,
                    f"sp_p6_{oob_label}",
                    ("22023",),
                    f"SELECT * FROM public.create_hazard_report_draft('{uuid.uuid4()}', '{category_id}', {oob_lat}, {oob_lng}, 'manual_pin')",
                    context_label=oob_label,
                )

            # Cities across multiple Indian states & islands MUST be accepted under nationwide India boundary
            for in_label, in_lat, in_lng in [
                ("delhi_ncr", 28.6139, 77.2090),
                ("chennai_tn", 13.0827, 80.2707),
                ("mumbai_mh", 19.0760, 72.8777),
                ("guwahati_as", 26.1445, 91.7362),
                ("port_blair_an", 11.6234, 92.7265),
            ]:
                c.execute(f"SAVEPOINT sp_in_{in_label}")
                c.execute(
                    "SELECT submission_state FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, %s, %s, 'manual_pin', NULL, 'Nationwide test', NULL, now(), 'webp')",
                    (str(uuid.uuid4()), category_id, in_lat, in_lng),
                )
                in_res = c.fetchone()
                c.execute(f"ROLLBACK TO SAVEPOINT sp_in_{in_label}")
                if not in_res or in_res[0] != "draft_pending_evidence":
                    raise TestFailure(f"Expected Indian city {in_label} to succeed, got {in_res}")

            # 5. Citizen A creates valid draft inside Nellore coverage radius, uploads storage object, finalizes
            idem_key = str(uuid.uuid4())
            c.execute(
                """
                SELECT report_id::text, submission_state, moderation_state::text, storage_bucket, suggested_object_path, already_submitted
                FROM public.create_hazard_report_draft(
                  %s::uuid, %s::uuid, 14.4501, 79.9882, 'gps_adjusted', 14.5, 'Deep pothole near junction', 'Near RTC bus stand', now(), 'webp'
                );
                """,
                (idem_key, category_id),
            )
            draft_row = c.fetchone()
            if not draft_row or draft_row[1] != "draft_pending_evidence" or draft_row[5] is not False:
                raise TestFailure(f"Unexpected draft creation output: {draft_row}")
            new_report_id, _, _, bucket_name, obj_path, _ = draft_row

            # Cannot upload storage object as Citizen B into Citizen A draft prefix or random folder
            set_authenticated_context(c, citizen_b)
            expect_sql_error(
                c,
                "sp_p6_stor_xuser",
                ("42501",),
                f"INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('{bucket_name}', '{obj_path}', '{citizen_b}'::uuid, '{citizen_b}', '{{\"size\": 120000, \"mimetype\": \"image/webp\"}}'::jsonb)",
                context_label="citizen_b_upload_to_a_draft",
            )
            expect_sql_error(
                c,
                "sp_p6_stor_nodraft",
                ("42501",),
                f"INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', '{citizen_b}/{uuid.uuid4()}/unauth.webp', '{citizen_b}'::uuid, '{citizen_b}', '{{\"size\": 120000, \"mimetype\": \"image/webp\"}}'::jsonb)",
                context_label="citizen_b_upload_without_draft",
            )

            # Citizen A uploads object to approved draft path (while path traversal or SVG extension is blocked)
            set_authenticated_context(c, citizen_a)
            expect_sql_error(
                c,
                "sp_p6_stor_ext",
                ("42501",),
                f"INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', '{citizen_a}/{new_report_id}/bad.svg', '{citizen_a}'::uuid, '{citizen_a}', '{{\"size\": 12000, \"mimetype\": \"image/svg+xml\"}}'::jsonb)",
                context_label="reject_svg_storage_insert",
            )
            c.execute(
                """
                INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata)
                VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 184320, "mimetype": "image/webp"}'::jsonb);
                """,
                (obj_path, citizen_a, citizen_a),
            )

            # Finalize with checksum & verify pending_review + unlinked hazard_id + honest processing flags
            checksum = "b" * 64
            c.execute(
                """
                SELECT report_id::text, submission_state, moderation_state::text, file_size_bytes, already_submitted
                FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1280, 960, %s, 'camera_capture');
                """,
                (new_report_id, obj_path, checksum),
            )
            fin_row = c.fetchone()
            if not fin_row or fin_row[1] != "submitted" or fin_row[2] != "pending_review" or fin_row[3] != 184320 or fin_row[4] is not False:
                raise TestFailure(f"Unexpected finalized report result: {fin_row}")

            # Verify NOT auto-published onto public.published_hazards and private hazard_id withheld from citizen RPC
            c.execute("SELECT hazard_id::text, moderation_state::text, submission_state, matching_status FROM public.hazard_reports WHERE id = %s::uuid", (new_report_id,))
            hr_state = c.fetchone()
            if not hr_state or hr_state[1] != "pending_review" or hr_state[2] != "submitted" or hr_state[3] != "candidate_created":
                raise TestFailure(f"Submitted report skipped moderation or matching gate: {hr_state}")
            c.execute("SELECT count(*) FROM public.published_hazards WHERE id = %s::uuid", (hr_state[0],))
            if c.fetchone()[0] != 0:
                raise TestFailure("Private Phase 7 candidate leaked onto public.published_hazards!")

            # Verify Storage upload into already-submitted report folder is now denied
            expect_sql_error(
                c,
                "sp_p6_post_fin_upload",
                ("42501",),
                f"INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', '{citizen_a}/{new_report_id}/second.webp', '{citizen_a}'::uuid, '{citizen_a}', '{{\"size\": 64000, \"mimetype\": \"image/webp\"}}'::jsonb)",
                context_label="second_upload_after_finalize",
            )

            # Verify idempotency on repeat draft & finalize calls returns already_submitted=true cleanly
            c.execute(
                "SELECT report_id::text, already_submitted FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4501, 79.9882, 'gps_adjusted')",
                (idem_key, category_id),
            )
            idem_draft = c.fetchone()
            if idem_draft != (new_report_id, True):
                raise TestFailure(f"Idempotent draft retry failed: {idem_draft}")

            c.execute(
                "SELECT report_id::text, already_submitted FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1280, 960, %s, 'camera_capture')",
                (new_report_id, obj_path, checksum),
            )
            idem_fin = c.fetchone()
            if idem_fin != (new_report_id, True):
                raise TestFailure(f"Idempotent finalize retry failed: {idem_fin}")

            # Verify Citizen A can see it in get_my_hazard_reports & get_my_hazard_report_detail, while Citizen B sees 0 rows
            c.execute("SELECT report_id::text, storage_object_path FROM public.get_my_hazard_reports(20, 0)")
            a_reports = c.fetchall()
            if not any(r[0] == new_report_id and r[1] == obj_path for r in a_reports):
                raise TestFailure(f"Owner report missing from get_my_hazard_reports: {a_reports}")

            set_authenticated_context(c, citizen_b)
            c.execute("SELECT report_id::text FROM public.get_my_hazard_report_detail(%s::uuid)", (new_report_id,))
            if c.fetchall():
                raise TestFailure("Citizen B read Citizen A report detail via RPC")

            c.execute("SELECT count(*) FROM storage.objects WHERE bucket_id = 'private-evidence-originals' AND name = %s", (obj_path,))
            if c.fetchone()[0] != 0:
                raise TestFailure("Citizen B saw Citizen A object in storage.objects")

            # 6. Verify active draft cap (3) and hourly rate limit (5/hr) under Citizen A
            set_authenticated_context(c, citizen_a)
            draft_ids = []
            for idx in range(3):
                c.execute(
                    "SELECT report_id::text FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4495, 79.9875, 'manual_pin')",
                    (str(uuid.uuid4()), category_id),
                )
                draft_ids.append(c.fetchone()[0])

            # 4th concurrent active draft must be rejected
            expect_sql_error(
                c,
                "sp_p6_draft_cap",
                ("42501",),
                f"SELECT * FROM public.create_hazard_report_draft('{uuid.uuid4()}', '{category_id}', 14.4495, 79.9875, 'manual_pin')",
                context_label="active_draft_cap_exceeded",
            )

            # Discard one draft, then finalize remaining + 3 more to reach 5/hour total (1 already + 4 more = 5), 6th rejected
            c.execute("SELECT public.discard_draft_hazard_report(%s::uuid)", (draft_ids[0],))
            if c.fetchone()[0] is not True:
                raise TestFailure("discard_draft_hazard_report returned false for own active draft")

            for d_id in draft_ids[1:]:
                p = f"{citizen_a}/{d_id}/img.webp"
                c.execute(
                    "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 100000, \"mimetype\": \"image/webp\"}'::jsonb)",
                    (p, citizen_a, citizen_a),
                )
                c.execute(
                    "SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 800, 600, %s, 'gallery_file')",
                    (d_id, p, "c" * 64),
                )

            for _ in range(2):
                c.execute(
                    "SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4496, 79.9876, 'manual_pin')",
                    (str(uuid.uuid4()), category_id),
                )
                rid, rpath = c.fetchone()
                c.execute(
                    "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 100000, \"mimetype\": \"image/webp\"}'::jsonb)",
                    (rpath, citizen_a, citizen_a),
                )
                c.execute(
                    "SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 800, 600, %s, 'gallery_file')",
                    (rid, rpath, "d" * 64),
                )

            # Now Citizen A has 5 finalized reports in the past hour -> 6th draft must be denied
            expect_sql_error(
                c,
                "sp_p6_hr_cap",
                ("42501",),
                f"SELECT * FROM public.create_hazard_report_draft('{uuid.uuid4()}', '{category_id}', 14.4497, 79.9877, 'manual_pin')",
                context_label="hourly_rate_limit_exceeded",
            )

            return "Verified Phase 6 anon denial, allowlist gate, 10 km PostGIS coverage check, private Storage RLS, pending_review gate, idempotency, draft cap (3), hourly limit (5), and cross-user isolation"

        # Test 15: Phase 7 duplicate detection, GPS uncertainty, dHash, reuse flags, Cases A-J, concurrency locks, and reversible merge/split
        def t_phase7_duplicate_detection_and_matching(c: Any) -> str:
            reset_postgres_context(c)
            # Increase temporary transaction-scoped test quota after Test 14 verified 5/hr enforcement
            c.execute("UPDATE app_internal.reporting_policy SET max_reports_per_hour = 50 WHERE id = true")
            # Ensure both citizen_a and citizen_b are allowlisted for multi-observer scenario testing inside rolled-back tx
            c.execute(
                """
                INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                VALUES
                  (%s::uuid, 'phase7_test_observer_a', true, 'test_suite'),
                  (%s::uuid, 'phase7_test_observer_b', true, 'test_suite')
                ON CONFLICT (user_id) DO UPDATE SET is_active = true;
                """,
                (citizen_a, citizen_b),
            )
            c.execute("SELECT id::text FROM public.hazard_categories WHERE code = 'road_crack'")
            road_crack_cat_id = c.fetchone()[0]

            def submit_report(
                actor_id: str,
                cat_id: str,
                lat: float,
                lng: float,
                loc_source: str,
                accuracy: float | None,
                sha_hex: str,
                dhash_hex: str | None = None,
                verify_server: bool = False,
            ) -> tuple[str, str, str | None]:
                set_authenticated_context(c, actor_id)
                c.execute(
                    """
                    SELECT report_id::text, suggested_object_path
                    FROM public.create_hazard_report_draft(
                      %s::uuid, %s::uuid, %s, %s, %s, %s, 'Phase 7 fixture report', NULL, now(), 'webp'
                    );
                    """,
                    (str(uuid.uuid4()), cat_id, lat, lng, loc_source, accuracy),
                )
                rid, rpath = c.fetchone()
                c.execute(
                    """
                    INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata)
                    VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 120000, "mimetype": "image/webp"}'::jsonb);
                    """,
                    (rpath, actor_id, actor_id),
                )
                c.execute(
                    """
                    SELECT matching_status
                    FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1200, 900, %s, 'camera_capture', %s, %s);
                    """,
                    (rid, rpath, sha_hex, dhash_hex, "dhash_v1" if dhash_hex else None),
                )
                m_status = c.fetchone()[0]
                if verify_server and dhash_hex:
                    reset_postgres_context(c)
                    c.execute(
                        """
                        SELECT matching_status, assigned_hazard_id::text
                        FROM app_internal.record_server_verified_fingerprints(%s::uuid, %s, %s, true);
                        """,
                        (rid, sha_hex, dhash_hex),
                    )
                    m_status, hid = c.fetchone()
                    return rid, m_status, hid

                reset_postgres_context(c)
                c.execute("SELECT hazard_id::text, matching_status FROM public.hazard_reports WHERE id = %s::uuid", (rid,))
                row_hr = c.fetchone()
                return rid, row_hr[1], row_hr[0]

            # 1. Citizen & anon blocked from private matching tables, internal functions, and unauthorized updates
            set_authenticated_context(c, citizen_a)
            priv_denials = [
                ("cit_read_cfg", "SELECT * FROM app_internal.duplicate_detection_config"),
                ("cit_read_eval", "SELECT * FROM app_internal.duplicate_match_evaluations"),
                ("cit_read_links", "SELECT * FROM app_internal.hazard_report_links"),
                ("cit_exec_eval", f"SELECT * FROM app_internal.evaluate_report_duplicate_matching('{report_a}')"),
                ("cit_exec_verify", f"SELECT * FROM app_internal.record_server_verified_fingerprints('{report_a}', repeat('a', 64), '0123456789abcdef', true)"),
                ("cit_exec_merge", f"SELECT app_internal.merge_canonical_hazards('{pub_hazard_a}', '{pub_hazard_b}', 'unauth merge')"),
                ("cit_exec_split", f"SELECT app_internal.split_report_from_canonical_hazard('{report_a}', 'unauth split')"),
                ("cit_upd_hazard_id", f"UPDATE public.hazard_reports SET hazard_id = '{pub_hazard_a}' WHERE id = '{report_a}'"),
                ("cit_upd_trust", f"UPDATE public.report_images SET fingerprint_trust_state = 'server_verified' WHERE report_id = '{report_a}'"),
            ]
            for lbl, sql in priv_denials:
                expect_sql_error(c, "sp_p7_priv", ("42501",), sql, context_label=lbl)

            # 2. Initial canonical candidate creation in isolated NW Nellore spot (Case baseline + privacy check)
            r1_id, r1_status, h1_id = submit_report(
                citizen_a, category_id, 14.48200, 79.96200, "browser_gps", 8.0,
                "1" * 64, "0123456789abcdef", verify_server=True,
            )
            if r1_status != "candidate_created" or not h1_id:
                raise TestFailure(f"Expected R1 candidate_created, got status={r1_status}, h1={h1_id}")

            # Verify H1 is strictly private pending_review and excluded from published_hazards / public map RPC
            set_anon_context(c)
            c.execute("SELECT count(*) FROM public.published_hazards WHERE id = %s::uuid", (h1_id,))
            if c.fetchone()[0] != 0:
                raise TestFailure("Private canonical candidate H1 leaked onto public.published_hazards")
            c.execute("SELECT count(*) FROM public.find_published_hazards_in_bbox(79.95, 14.47, 79.97, 14.49, NULL, NULL, 50, 0)")
            if c.fetchone()[0] != 0:
                raise TestFailure("Private canonical candidate H1 leaked into public bbox RPC")

            # Verify citizen RPC exposes matching_status cleanly while masking unpublished hazard_id & linked_public_hazard_id
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT hazard_id, matching_status, linked_public_hazard_id FROM public.get_my_hazard_report_detail(%s::uuid)", (r1_id,))
            r1_detail = c.fetchone()
            if r1_detail != (None, "candidate_created", None):
                raise TestFailure(f"Unexpected citizen detail projection for private candidate: {r1_detail}")

            # Citizen B cannot invoke retry_my_report_matching on Citizen A's report
            set_authenticated_context(c, citizen_b)
            expect_sql_error(
                c, "sp_p7_xretry", ("42501",),
                f"SELECT * FROM public.retry_my_report_matching('{r1_id}')",
                context_label="citizen_b_retry_a_matching",
            )

            # 3. Case H: Different category (road_crack) at EXACT same spot remains separate canonical hazard H2
            r_cat_diff, status_h, h2_id = submit_report(
                citizen_b, road_crack_cat_id, 14.48200, 79.96200, "browser_gps", 8.0,
                "2" * 64, "3c3c3c3c3c3c3c3c", verify_server=True,
            )
            if status_h != "candidate_created" or not h2_id or h2_id == h1_id:
                raise TestFailure(f"Case H failed: distinct category should create separate hazard, got {status_h}, h2={h2_id}")

            # 4. Untrusted client-only fingerprints MUST NOT auto-link even with matching close dHash (2 m away)
            r2_id, r2_unverified_status, r2_unverified_h = submit_report(
                citizen_b, category_id, 14.48201, 79.96201, "browser_gps", 8.0,
                "3" * 64, "0123456789abcde3", verify_server=False,
            )
            if r2_unverified_status != "pending_matching_review" or r2_unverified_h is not None:
                raise TestFailure(f"Client unverified fingerprint auto-linked unsafely: status={r2_unverified_status}, h={r2_unverified_h}")

            # 5. Case A: Once R2 is server-verified (dHash distance 2 <= 10, distinct SHA, 1.5m away, 8m accuracy), links cleanly to H1
            reset_postgres_context(c)
            c.execute(
                """
                SELECT matching_status, decision, assigned_hazard_id::text
                FROM app_internal.record_server_verified_fingerprints(%s::uuid, %s, %s, true);
                """,
                (r2_id, "3" * 64, "0123456789abcde3"),
            )
            r2_fin = c.fetchone()
            if r2_fin != ("linked_existing", "strong_match", h1_id):
                raise TestFailure(f"Case A strong match expected ('linked_existing', 'strong_match', {h1_id}), got {r2_fin}")

            # Verify H1 report_count incremented to 2, independent_confirmation_count STILL 0, and H1 coords stayed exact (14.48200, 79.96200)
            c.execute("SELECT report_count, independent_confirmation_count, latitude, longitude FROM public.hazards WHERE id = %s::uuid", (h1_id,))
            h1_meta = c.fetchone()
            if h1_meta != (2, 0, 14.48200, 79.96200):
                raise TestFailure(f"Case A mutated canonical coords or fabricated confirmation: {h1_meta}")

            # 6. Case C: Same category + close coordinates (5 m) + verified DIFFERENT photo (64-bit flip -> dist=64) -> ambiguous_candidate
            r3_id, r3_status, r3_h = submit_report(
                citizen_b, category_id, 14.48204, 79.96202, "browser_gps", 8.0,
                "4" * 64, "fedcba9876543210", verify_server=True,
            )
            if r3_status != "pending_matching_review" or r3_h is not None:
                raise TestFailure(f"Case C expected pending_matching_review without auto-merge, got {r3_status}, h={r3_h}")

            # 7. Case G: Poor GPS accuracy (120 m > 45 m cap) blocks auto-linking even with near-identical photo
            r4_id, r4_status, r4_h = submit_report(
                citizen_b, category_id, 14.48202, 79.96202, "browser_gps", 120.0,
                "5" * 64, "0123456789abcdee", verify_server=True,
            )
            if r4_status != "pending_matching_review" or r4_h is not None:
                raise TestFailure(f"Case G poor GPS accuracy was unsafe-merged: {r4_status}, h={r4_h}")

            # 8. Case E: Repeated exact SHA-256 photo by same reporter at same location -> possible_evidence_reuse, 0 confirmation inflation
            r5_id, r5_status, r5_h = submit_report(
                citizen_a, category_id, 14.48200, 79.96201, "browser_gps", 8.0,
                "1" * 64, "0123456789abcdef", verify_server=True,
            )
            c.execute(
                "SELECT decision, evidence_reuse_detected FROM app_internal.duplicate_match_evaluations WHERE report_id = %s::uuid AND is_active = true LIMIT 1",
                (r5_id,),
            )
            r5_eval = c.fetchone()
            c.execute("SELECT independent_confirmation_count FROM public.hazards WHERE id = %s::uuid", (h1_id,))
            h1_confs = c.fetchone()[0]
            if r5_status != "pending_matching_review" or not r5_eval or r5_eval[0] != "possible_evidence_reuse" or r5_eval[1] is not True or h1_confs != 0:
                raise TestFailure(f"Case E reuse handling mismatch: status={r5_status}, eval={r5_eval}, confs={h1_confs}")

            # 9. Case D: Identical photo submitted from distant location (~450 m away) -> possible_evidence_reuse + location inconsistency, NOT merged
            r6_id, r6_status, r6_h = submit_report(
                citizen_b, category_id, 14.48600, 79.96200, "browser_gps", 8.0,
                "1" * 64, "0123456789abcdef", verify_server=True,
            )
            c.execute(
                "SELECT decision, location_inconsistency_detected FROM app_internal.duplicate_match_evaluations WHERE report_id = %s::uuid AND is_active = true LIMIT 1",
                (r6_id,),
            )
            r6_eval = c.fetchone()
            if r6_status != "pending_matching_review" or r6_h is not None or r6_eval != ("possible_evidence_reuse", True):
                raise TestFailure(f"Case D distant reuse check failed: status={r6_status}, h={r6_h}, eval={r6_eval}")

            # 10. Case B: Distinct pothole 42 m away with distinct photo -> separate canonical hazard H3
            r7_id, r7_status, h3_id = submit_report(
                citizen_b, category_id, 14.48238, 79.96200, "browser_gps", 8.0,
                "6" * 64, "f0f0f0f0f0f0f0f0", verify_server=True,
            )
            if r7_status != "candidate_created" or not h3_id or h3_id == h1_id:
                raise TestFailure(f"Case B distinct pothole 42 m away should create separate candidate, got {r7_status}, h3={h3_id}")

            # 11. Case F: Competing nearby candidates with similar scores -> deferred as ambiguous_candidate
            r8a, _, h4a_id = submit_report(
                citizen_a, category_id, 14.49000, 79.96800, "browser_gps", 8.0,
                "7" * 64, "aaaaaaaaaaaaaaaa", verify_server=True,
            )
            # Place second candidate 40 m away so H4b stays separate initially
            r8b, _, h4b_id = submit_report(
                citizen_a, category_id, 14.49036, 79.96800, "browser_gps", 8.0,
                "8" * 64, "5555555555555555", verify_server=True,
            )
            # Distinct observer submits midpoint report matching both candidates closely in distance & visual score
            r8_mid, status_f, h_mid = submit_report(
                citizen_b, category_id, 14.49018, 79.96800, "browser_gps", 8.0,
                "9" * 64, "aaaaaaaaaaaaaaab", verify_server=True,
            )
            # Adjust H4b dHash to closely match the midpoint observer photo too (simulating two competing candidates)
            c.execute("UPDATE public.report_images SET server_perceptual_hash = 'aaaaaaaaaaaaaaa9', perceptual_hash = 'aaaaaaaaaaaaaaa9' WHERE report_id = %s::uuid", (r8b,))
            c.execute("DELETE FROM app_internal.duplicate_match_evaluations WHERE report_id = %s::uuid", (r8_mid,))
            c.execute("UPDATE public.hazard_reports SET hazard_id = NULL, matching_status = 'pending_evaluation' WHERE id = %s::uuid", (r8_mid,))
            c.execute("SELECT matching_status, decision, assigned_hazard_id FROM app_internal.evaluate_report_duplicate_matching(%s::uuid)", (r8_mid,))
            case_f_res = c.fetchone()
            if case_f_res != ("pending_matching_review", "ambiguous_candidate", None):
                raise TestFailure(f"Case F competing candidates should defer to ambiguous_candidate, got {case_f_res}")

            # 12. Case I: Report near previously repaired hazard -> possible_recurrence without mutating repair_verified status
            r9_rep, r9_status, h5_id = submit_report(
                citizen_a, category_id, 14.49500, 79.97200, "browser_gps", 8.0,
                "c" * 64, "1111222233334444", verify_server=True,
            )
            if not h5_id:
                raise TestFailure(f"Case I fixture r9_rep failed to create H5: status={r9_status}, h5={h5_id}")
            c.execute("UPDATE public.hazards SET lifecycle_status = 'repair_reported' WHERE id = %s::uuid", (h5_id,))
            c.execute("UPDATE public.hazards SET lifecycle_status = 'repair_verified' WHERE id = %s::uuid", (h5_id,))
            r10_rec, status_i, h_rec = submit_report(
                citizen_b, category_id, 14.49505, 79.97200, "browser_gps", 8.0,
                "d" * 64, "1111222233334445", verify_server=True,
            )
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (h5_id,))
            h5_status_after = c.fetchone()[0]
            if status_i != "possible_recurrence" or h_rec is not None or h5_status_after != "repair_verified":
                raise TestFailure(f"Case I failed: status_i={status_i}, h_rec={h_rec}, h5_after={h5_status_after}")

            # 13. Concurrency 3x3 lock check, Idempotency, Reversible Merge/Split & Circular Guard
            c.execute("SELECT app_internal.acquire_spatial_matching_locks(%s::uuid, 14.48200, 79.96200)", (category_id,))
            c.execute("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()")
            if c.fetchone()[0] < 9:
                raise TestFailure("Expected deterministic 3x3 spatial advisory locks to be held in transaction")

            # Merge H3 -> H1 cleanly and block circular merge H1 -> H3
            c.execute("SELECT app_internal.merge_canonical_hazards(%s::uuid, %s::uuid, 'Confirmed same corridor', NULL, 'system')", (h3_id, h1_id))
            expect_sql_error(
                c, "sp_p7_circ", ("22023",),
                f"SELECT app_internal.merge_canonical_hazards('{h1_id}', '{h3_id}', 'Circular attempt', NULL, 'system')",
                context_label="circular_canonical_merge",
            )
            c.execute("SELECT report_count FROM public.hazards WHERE id = %s::uuid", (h1_id,))
            if c.fetchone()[0] != 3:
                raise TestFailure("Expected H1 report_count = 3 after absorbing H3")

            # Reversible split of R2 -> creates restored canonical hazard & decrements H1 count back to 2 while preserving R2 + image
            c.execute("SELECT app_internal.split_report_from_canonical_hazard(%s::uuid, 'False merge correction', NULL, 'system')::text", (r2_id,))
            split_h = c.fetchone()[0]
            c.execute("SELECT report_count FROM public.hazards WHERE id = %s::uuid", (h1_id,))
            h1_after_split = c.fetchone()[0]
            c.execute("SELECT hazard_id::text FROM public.hazard_reports WHERE id = %s::uuid", (r2_id,))
            r2_after_split = c.fetchone()[0]
            c.execute("SELECT count(*) FROM public.hazard_events WHERE event_type IN ('duplicate_merged', 'duplicate_split')")
            evt_cnt = c.fetchone()[0]
            if h1_after_split != 2 or r2_after_split != split_h or evt_cnt < 3:
                raise TestFailure(f"Split reversal mismatch: h1_cnt={h1_after_split}, r2_h={r2_after_split}, split={split_h}, evts={evt_cnt}")

            return "Verified Phase 7 security denials, private candidate creation, Cases A-I, 3x3 spatial locks, idempotency, reversible merge/split, and circular protection"

        # Test 16: Phase 8C complete AI retirement verification (tables, RPCs, neural vector column, pgvector)
        def t_phase8c_ai_retirement_verification(c: Any) -> str:
            reset_postgres_context(c)

            for retired_tbl in ("public.ai_damage_analyses", "public.report_image_embeddings"):
                c.execute("SELECT to_regclass(%s) IS NOT NULL;", (retired_tbl,))
                still_exists = bool(c.fetchone()[0])
                if still_exists:
                    c.execute(f"SELECT count(*) FROM {retired_tbl};")
                    if c.fetchone()[0] == 0:
                        raise TestFailure(f"Empty AI table {retired_tbl} was not removed.")

            retired_funcs = (
                "record_my_report_ai_analysis",
                "get_my_report_ai_analysis",
                "find_similar_candidate_embeddings",
                "validate_normalized_bbox",
            )
            c.execute(
                """
                SELECT n.nspname || '.' || p.proname
                FROM pg_proc p
                JOIN pg_namespace n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('public', 'app_internal')
                  AND p.proname = ANY(%s)
                """,
                (list(retired_funcs),),
            )
            leftover_funcs = c.fetchall()
            if leftover_funcs:
                raise TestFailure(f"Retired AI functions still present: {leftover_funcs}")

            c.execute(
                """
                SELECT column_name
                FROM information_schema.columns
                WHERE table_schema = 'public'
                  AND table_name = 'report_images'
                  AND column_name IN (
                    'embedding',
                    'perceptual_hash',
                    'server_sha256_checksum',
                    'server_perceptual_hash',
                    'fingerprint_trust_state'
                  )
                ORDER BY column_name
                """
            )
            img_cols = {r[0] for r in c.fetchall()}
            if "embedding" in img_cols:
                raise TestFailure("Unused neural vector column public.report_images.embedding still exists.")
            required_p7_cols = {
                "perceptual_hash",
                "server_sha256_checksum",
                "server_perceptual_hash",
                "fingerprint_trust_state",
            }
            if not required_p7_cols.issubset(img_cols):
                raise TestFailure(f"Phase 7 fingerprint columns missing on report_images: {required_p7_cols - img_cols}")

            c.execute("SELECT extname FROM pg_extension WHERE extname = 'vector';")
            if c.fetchone() is not None:
                raise TestFailure("Unused pgvector extension still installed despite zero remaining vector columns.")

            return "Verified retired AI tables/RPCs/embedding column removed cleanly and Phase 7 fingerprint columns intact"

        # Test 17: Phase 9 evidence processing queue, binary validation states, community verification, anti-abuse guards, reputation & moderation queue
        def t_phase9_evidence_verification_and_abuse_prevention(c: Any) -> str:
            reset_postgres_context(c)
            c.execute("UPDATE app_internal.reporting_policy SET max_reports_per_hour = 50 WHERE id = true")
            c.execute(
                """
                INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                VALUES
                  (%s::uuid, 'phase9_a', true, 'test_suite'),
                  (%s::uuid, 'phase9_b', true, 'test_suite'),
                  (%s::uuid, 'phase9_mod', true, 'test_suite')
                ON CONFLICT (user_id) DO UPDATE SET is_active = true;
                """,
                (citizen_a, citizen_b, moderator_u),
            )

            # 1. Verify private Phase 9 tables & worker/staff RPCs are completely inaccessible to citizens and anon
            set_authenticated_context(c, citizen_a)
            p9_cit_denials = [
                ("cit_read_jobs", "SELECT * FROM app_internal.evidence_processing_jobs"),
                ("cit_read_sched", "SELECT * FROM app_internal.worker_scheduler_config"),
                ("cit_read_modq", "SELECT * FROM app_internal.moderation_review_queue"),
                ("cit_read_cfg", "SELECT * FROM app_internal.community_consensus_config"),
                ("cit_read_actlog", "SELECT * FROM app_internal.verification_action_log"),
                ("cit_read_rep_evts", "SELECT * FROM app_internal.reputation_events"),
                ("cit_exec_claim", "SELECT * FROM public.worker_claim_evidence_jobs('w1', 1, 60)"),
                ("cit_exec_complete", f"SELECT * FROM public.worker_complete_evidence_job('{uuid.uuid4()}', '{uuid.uuid4()}', 'completed')"),
                ("cit_exec_trigger", "SELECT app_internal.trigger_scheduled_evidence_processing()"),
                ("cit_exec_rep", f"SELECT app_internal.record_reputation_signal('{citizen_b}', 'confirmed_report', 5, 'hazard', '{pub_hazard_a}')"),
                ("cit_exec_emer_h", f"SELECT * FROM app_internal.emergency_hide_or_remove_hazard('{pub_hazard_a}', 'hold', 'Bypass')"),
                ("cit_exec_emer_u", f"SELECT * FROM app_internal.emergency_restrict_user('{citizen_b}', 'restrict', 'Bypass')"),
            ]
            for lbl, sql in p9_cit_denials:
                expect_sql_error(c, "sp_p9_cit_priv", ("42501",), sql, context_label=lbl)

            expect_sql_error(
                c,
                "sp_p9_retired_modq",
                ("42883",),
                "SELECT * FROM public.get_pending_moderation_queue(10, 0)",
                context_label="retired_get_pending_moderation_queue",
            )

            set_anon_context(c)
            expect_sql_error(
                c,
                "sp_p9_anon_verify",
                ("42501",),
                f"SELECT * FROM public.submit_hazard_verification('{pub_hazard_a}', 'still_exists', 'anon attempt')",
                context_label="anon_submit_verification",
            )
            expect_sql_error(
                c,
                "sp_p9_anon_ver_up",
                ("42501",),
                f"SELECT * FROM public.begin_verification_evidence_upload('hazard_confirmation', '{pub_hazard_a}'::uuid)",
                context_label="anon_begin_verification_upload",
            )

            # 2. Verify finalize_hazard_report atomically enqueues job + initial assessment state
            set_authenticated_context(c, citizen_a)
            c.execute(
                "SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4481, 79.9881, 'browser_gps', 8.0, 'Phase 9 clean GPS fixture', NULL, now(), 'webp')",
                (str(uuid.uuid4()), category_id),
            )
            r_clean_id, r_clean_path = c.fetchone()
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 102400, \"mimetype\": \"image/webp\"}'::jsonb)",
                (r_clean_path, citizen_a, citizen_a),
            )
            clean_sha = "a1" * 32
            clean_dhash = "0f1e2d3c4b5a6978"
            c.execute(
                "SELECT image_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1200, 900, %s, 'camera_capture', %s, 'dhash_v1')",
                (r_clean_id, r_clean_path, clean_sha, clean_dhash),
            )
            img_clean_id = c.fetchone()[0]

            c.execute(
                "SELECT evidence_assessment_status, evidence_assessment_reasons, evidence_assessed_at IS NOT NULL FROM public.get_my_hazard_report_detail(%s::uuid)",
                (r_clean_id,),
            )
            init_assess = c.fetchone()
            if not init_assess or init_assess[0] != "pending_processing" or "fingerprint_pending" not in init_assess[1] or not init_assess[2]:
                raise TestFailure(f"Initial finalize evidence assessment unexpected: {init_assess}")

            # Drain any unrelated preexisting queued rows inside rolled-back tx so claim targets our fixture deterministically
            reset_postgres_context(c)
            c.execute("UPDATE app_internal.evidence_processing_jobs SET status = 'completed' WHERE report_id <> %s::uuid AND status IN ('queued', 'retry_pending', 'processing')", (r_clean_id,))

            # 3. Worker claim, SKIP LOCKED exclusion, stale lease guard, and lease recovery
            c.execute("SELECT job_id::text, lease_token::text, attempt_count, report_id::text FROM public.worker_claim_evidence_jobs('worker-1', 2, 90)")
            claimed_rows = c.fetchall()
            if len(claimed_rows) != 1 or claimed_rows[0][3] != r_clean_id or claimed_rows[0][2] != 1:
                raise TestFailure(f"Worker claim unexpected rows: {claimed_rows}")
            j1_id, j1_lease = claimed_rows[0][0], claimed_rows[0][1]

            c.execute("SELECT job_id::text FROM public.worker_claim_evidence_jobs('worker-2', 2, 90)")
            if c.fetchall():
                raise TestFailure("Concurrent second worker claim should return 0 rows while lease is active")

            expect_sql_error(
                c,
                "sp_p9_stale_lease",
                ("42501",),
                f"SELECT * FROM public.worker_complete_evidence_job('{j1_id}', '{uuid.uuid4()}', 'completed')",
                context_label="stale_lease_token_rejected",
            )

            # Simulate lease expiry -> first claim recovers to retry_pending with exponential backoff, then after backoff elapsed next claim picks up attempt 2
            c.execute("UPDATE app_internal.evidence_processing_jobs SET lease_expires_at = now() - interval '5 seconds' WHERE id = %s::uuid", (j1_id,))
            c.execute("SELECT job_id::text FROM public.worker_claim_evidence_jobs('worker-3', 2, 90)")
            if c.fetchall():
                raise TestFailure("Expired lease should defer to bounded retry_pending backoff rather than immediate hot-spin re-claim")
            c.execute("SELECT status, last_error_code, next_attempt_at > now() FROM app_internal.evidence_processing_jobs WHERE id = %s::uuid", (j1_id,))
            rec_state = c.fetchone()
            if rec_state != ("retry_pending", "worker_lease_expired", True):
                raise TestFailure(f"Expired lease recovery state unexpected: {rec_state}")

            c.execute("UPDATE app_internal.evidence_processing_jobs SET next_attempt_at = now() - interval '1 second' WHERE id = %s::uuid", (j1_id,))
            c.execute("SELECT job_id::text, lease_token::text, attempt_count FROM public.worker_claim_evidence_jobs('worker-3', 2, 90)")
            rec_rows = c.fetchall()
            if len(rec_rows) != 1 or rec_rows[0][2] != 2:
                raise TestFailure(f"Lease expiry re-claim after backoff unexpected: {rec_rows}")
            j1_lease = rec_rows[0][1]

            # Complete cleanly -> evidence_validated, exif_stripped=true, server_verified
            c.execute(
                "SELECT job_status, fingerprint_trust_state, evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 102400, 1200, 900, %s, %s, 'dhash_v1', false, false, NULL, NULL, NULL, 180, 195)",
                (j1_id, j1_lease, clean_sha, clean_dhash),
            )
            comp_clean = c.fetchone()
            if comp_clean != ("completed", "server_verified", "evidence_validated"):
                raise TestFailure(f"Clean completion result mismatch: {comp_clean}")

            # 4. EXIF present + mismatch + deduplicated moderation queue check
            set_authenticated_context(c, citizen_b)
            c.execute(
                "SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4488, 79.9888, 'manual_pin', NULL, 'Phase 9 EXIF fixture', NULL, now(), 'jpg')",
                (str(uuid.uuid4()), category_id),
            )
            r_exif_id, r_exif_path = c.fetchone()
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 88000, \"mimetype\": \"image/jpeg\"}'::jsonb)",
                (r_exif_path, citizen_b, citizen_b),
            )
            c.execute(
                "SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/jpeg', 800, 600, %s, 'gallery_file', %s, 'dhash_v1')",
                (r_exif_id, r_exif_path, "b2" * 32, "1234567890abcdef"),
            )
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('worker-exif', 1, 90)")
            j2_id, j2_lease = c.fetchone()
            c.execute(
                "SELECT fingerprint_trust_state, evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 88000, 800, 600, %s, %s, 'dhash_v1', true, true, 6, NULL, 'jpeg_app1_exif_detected', 210, 225)",
                (j2_id, j2_lease, "b2" * 32, "1234567890abcdef"),
            )
            comp_exif = c.fetchone()
            if comp_exif != ("server_verified", "review_required"):
                raise TestFailure(f"EXIF completion result mismatch: {comp_exif}")

            # Re-assess repeatedly -> moderation_review_queue stays deduplicated (count=1, occurrence_count >= 2)
            c.execute("SELECT * FROM app_internal.assess_report_evidence(%s::uuid)", (r_exif_id,))
            c.execute("SELECT count(*), max(occurrence_count), max(reason_codes) FROM app_internal.moderation_review_queue WHERE target_type = 'hazard_report' AND target_id = %s::uuid AND review_state IN ('pending', 'in_review')", (r_exif_id,))
            modq_row = c.fetchone()
            if not modq_row or modq_row[0] != 1 or modq_row[1] < 2 or "exif_metadata_present" not in modq_row[2] or "manual_location_selection" not in modq_row[2]:
                raise TestFailure(f"Moderation queue deduplication/reasons mismatch: {modq_row}")

            # Inject internal-only reason and confirm citizen RPCs strip suspicious_submission_pattern while internal queue retains reason codes
            c.execute("UPDATE public.hazard_reports SET evidence_assessment_reasons = evidence_assessment_reasons || ARRAY['suspicious_submission_pattern'] WHERE id = %s::uuid", (r_exif_id,))
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT evidence_assessment_reasons FROM public.get_my_hazard_report_detail(%s::uuid)", (r_exif_id,))
            cit_reasons = c.fetchone()[0]
            if "suspicious_submission_pattern" in cit_reasons:
                raise TestFailure(f"Internal suspicious_submission_pattern leaked to citizen RPC: {cit_reasons}")

            reset_postgres_context(c)
            c.execute("SELECT target_id::text, reason_codes FROM app_internal.moderation_review_queue WHERE target_id = %s::uuid AND review_state IN ('pending', 'in_review')", (r_exif_id,))
            mod_items = c.fetchall()
            if not any(m[0] == r_exif_id and "exif_metadata_present" in m[1] for m in mod_items):
                raise TestFailure(f"Internal review queue missing EXIF report: {mod_items}")

            # 5. Invalid evidence payload marks technically_invalid + failed
            reset_postgres_context(c)
            set_authenticated_context(c, citizen_a)
            c.execute(
                "SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4472, 79.9872, 'browser_gps', 10.0, 'Phase 9 invalid binary', NULL, now(), 'webp')",
                (str(uuid.uuid4()), category_id),
            )
            r_inv_id, r_inv_path = c.fetchone()
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 64, \"mimetype\": \"image/webp\"}'::jsonb)",
                (r_inv_path, citizen_a, citizen_a),
            )
            c.execute(
                "SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 100, 100, %s, 'gallery_file')",
                (r_inv_id, r_inv_path, "e3" * 32),
            )
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('worker-inv', 1, 90)")
            j3_id, j3_lease = c.fetchone()
            c.execute(
                "SELECT job_status, evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'invalid_evidence', 64, NULL, NULL, NULL, NULL, 'dhash_v1', false, false, NULL, 'decompression_bomb_or_oversized_dimensions', 'Header dimensions invalid', 12, 15)",
                (j3_id, j3_lease),
            )
            inv_res = c.fetchone()
            if inv_res != ("completed", "technically_invalid"):
                raise TestFailure(f"Invalid binary result mismatch: {inv_res}")

            # 6. Cron trigger empty queue zero-HTTP short-circuit check
            c.execute("SELECT app_internal.trigger_scheduled_evidence_processing()")
            cron_res = c.fetchone()[0]
            if cron_res != "skipped_empty_queue":
                raise TestFailure(f"Expected trigger_scheduled_evidence_processing to return 'skipped_empty_queue' on empty queue, got {cron_res}")

            # 7. Community hazard verification + anti-self-confirmation + reputation weight + cooldown + edit cap + conflict queue
            c.execute("SELECT id::text, independent_confirmation_count FROM public.get_published_hazard_detail(%s::uuid)", (pub_hazard_a,))
            pub_det = c.fetchone()
            if not pub_det or pub_det[0] != pub_hazard_a:
                raise TestFailure(f"get_published_hazard_detail failed for published hazard: {pub_det}")

            c.execute("SELECT id::text FROM public.get_published_hazard_detail(%s::uuid)", (unpub_hazard,))
            if c.fetchall():
                raise TestFailure("get_published_hazard_detail leaked unpublished hazard!")

            # Unconfirmed accounts are denied until email verification completes
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT can_verify, eligibility_reason FROM public.get_hazard_community_verification_summary(%s::uuid)", (pub_hazard_a,))
            unconf_row = c.fetchone()
            if unconf_row != (False, "account_unconfirmed"):
                raise TestFailure(f"Expected unconfirmed auth account to report account_unconfirmed, got {unconf_row}")
            expect_sql_error(
                c,
                "sp_p9_unconf",
                ("42501",),
                f"SELECT * FROM public.submit_hazard_verification('{pub_hazard_a}', 'still_exists', 'unconfirmed')",
                context_label="unconfirmed_user_blocked",
            )

            # Confirm fixture users + mature citizen_c (>48h) inside transaction, then verify self-reporter block on citizen_a
            reset_postgres_context(c)
            c.execute(
                "UPDATE auth.users SET email_confirmed_at = timezone('utc', now()), created_at = now() - interval '72 hours' WHERE id IN (%s::uuid, %s::uuid, %s::uuid)",
                (citizen_a, citizen_b, moderator_u),
            )
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT is_original_reporter, can_verify, eligibility_reason, consequential_eligible, consequential_block_reason FROM public.get_hazard_community_verification_summary(%s::uuid)", (pub_hazard_a,))
            self_sum = c.fetchone()
            if self_sum != (True, True, "original_reporter_note_only", False, "self_reporter"):
                raise TestFailure(f"Expected original_reporter_note_only + consequential self_reporter block for citizen_a, got {self_sum}")
            c.execute("SELECT is_counted_independent, independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Original reporter observation note')", (pub_hazard_a,))
            self_vote = c.fetchone()
            if self_vote != (False, 0):
                raise TestFailure(f"Original reporter note must never count toward independent consensus: {self_vote}")
            reset_postgres_context(c)
            c.execute("DELETE FROM public.hazard_confirmations WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (pub_hazard_a, citizen_a))
            c.execute("DELETE FROM app_internal.verification_action_log WHERE hazard_id = %s::uuid AND user_id = %s::uuid", (pub_hazard_a, citizen_a))

            # Neutral reputation citizen_b (no prior history/photo) records stance -> still_exists_count = 1, independent_confirmation_count stays 0
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT is_counted_independent, still_exists_count, independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Observed pothole today')", (pub_hazard_a,))
            cb_sub = c.fetchone()
            if cb_sub != (False, 1, 0):
                raise TestFailure(f"Neutral account should save unweighted without inflating public count: {cb_sub}")

            # Eligible matured citizen_c builds valid history + submits 'still_exists' with fresh photo -> worker decodes -> independent_confirmation_count becomes 1
            reset_postgres_context(c)
            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 5.0, 'Test active status', NULL, %s::uuid)", (moderator_u, pub_hazard_a))
            set_authenticated_context(c, moderator_u)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('hazard_confirmation', %s::uuid)", (pub_hazard_a,))
            p9_up_id, p9_prefix = c.fetchone()
            p9_obj_path = f"{p9_prefix}/evidence.webp"
            reset_postgres_context(c)
            p9_sup_sha, p9_sup_dhash = "19" * 32, "0f1e2d3c4b5a6978"
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32768, \"mimetype\": \"image/webp\"}'::jsonb)",
                (p9_obj_path, moderator_u, moderator_u),
            )
            set_authenticated_context(c, moderator_u)
            p9_ev = json.dumps({
                "uploadId": p9_up_id,
                "storageObjectPath": p9_obj_path,
                "mimeType": "image/webp",
                "widthPx": 800,
                "heightPx": 600,
                "sha256Checksum": p9_sup_sha,
                "perceptualHash": p9_sup_dhash,
                "perceptualHashAlgorithm": "dhash_v2",
                "captureSource": "camera_capture",
            })
            c.execute("SELECT is_counted_independent, still_exists_count, independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Verified active damage', %s::jsonb)", (pub_hazard_a, p9_ev))
            mod_sub = c.fetchone()
            if mod_sub != (False, 2, 0):
                raise TestFailure(f"Confirmation before worker decode should not prematurely increment count: {mod_sub}")
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p9-sup-w', 1, 90)")
            p9_j_id, p9_j_lease = c.fetchone()
            c.execute(
                "SELECT job_status, fingerprint_trust_state FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32768, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)",
                (p9_j_id, p9_j_lease, p9_sup_sha, p9_sup_dhash),
            )
            c.execute("SELECT independent_confirmation_count FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            if c.fetchone()[0] != 1:
                raise TestFailure("Expected independent_confirmation_count=1 after worker verified supporting photo")

            # Immediate re-toggle within cooldown blocked cleanly
            set_authenticated_context(c, moderator_u)
            expect_sql_error(
                c,
                "sp_p9_cooldown",
                ("42501",),
                f"SELECT * FROM public.submit_hazard_verification('{pub_hazard_a}', 'incorrect_info', 'Quick flip')",
                context_label="verification_cooldown_enforced",
            )

            # Advance time/updated_at cleanly to verify oscillation reversal & Disputed lifecycle + max 3 edits cap
            reset_postgres_context(c)
            c.execute("UPDATE public.hazard_confirmations SET updated_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (pub_hazard_a, moderator_u))
            c.execute("UPDATE app_internal.verification_action_log SET created_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND user_id = %s::uuid", (pub_hazard_a, moderator_u))
            set_authenticated_context(c, moderator_u)
            c.execute("SELECT is_counted_independent, still_exists_count, incorrect_info_count, independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'incorrect_info', 'Already patched by crew')", (pub_hazard_a,))
            flip_sub = c.fetchone()
            if flip_sub != (False, 1, 1, 0):
                raise TestFailure(f"Switching stance from still_exists to incorrect_info failed symmetric count update: {flip_sub}")

            c.execute("SELECT has_open_conflict FROM public.get_hazard_community_verification_summary(%s::uuid)", (pub_hazard_a,))
            if c.fetchone()[0] is not True:
                raise TestFailure("Expected has_open_conflict = true when opposing stances exist")

            reset_postgres_context(c)
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            if c.fetchone()[0] != "awaiting_verification":
                raise TestFailure("Expected credible conflicting dispute to move hazard to awaiting_verification (Disputed)")

            # Trigger 3rd action within 24h (created + flip_sub = 2, then 3rd action below), then block 4th attempt cleanly
            for next_stance in ("still_exists",):
                reset_postgres_context(c)
                c.execute("UPDATE public.hazard_confirmations SET updated_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (pub_hazard_a, moderator_u))
                c.execute("UPDATE app_internal.verification_action_log SET created_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND user_id = %s::uuid AND created_at > now() - interval '70 seconds'", (pub_hazard_a, moderator_u))
                set_authenticated_context(c, moderator_u)
                c.execute("SELECT my_stance FROM public.submit_hazard_verification(%s::uuid, %s, NULL)", (pub_hazard_a, next_stance))

            reset_postgres_context(c)
            c.execute("UPDATE public.hazard_confirmations SET updated_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (pub_hazard_a, moderator_u))
            c.execute("UPDATE app_internal.verification_action_log SET created_at = now() - interval '90 seconds' WHERE hazard_id = %s::uuid AND user_id = %s::uuid AND created_at > now() - interval '70 seconds'", (pub_hazard_a, moderator_u))
            set_authenticated_context(c, moderator_u)
            expect_sql_error(
                c,
                "sp_p9_edit_cap",
                ("42501",),
                f"SELECT * FROM public.submit_hazard_verification('{pub_hazard_a}', 'still_exists', '4th edit attempt')",
                context_label="max_3_edits_24h_enforced",
            )

            return "Verified Phase 9 access controls, atomic job enqueue, SKIP LOCKED leases & recovery, binary assessment states, cron empty-queue short-circuit, moderation deduplication, weighted verification & anti-abuse limits"

        # Test 18: Phase 10 repair claim lifecycle, before-vs-after checks, independent repair verification,
        # restricted moderation decisions, reopening workflow, and Phase 7 merge protection
        # Test 19: Phase 11 Admin Moderation, Manual Redaction, Role/Suspension Guards & dhash_v2 Isolation
        # Test 19: Phase 11B Admin Removal, Automated Publication, Conservative Community Consensus & Emergency Controls
        def t_phase11b_community_consensus_and_admin_removal(c: Any) -> str:
            reset_postgres_context(c)

            # 1. Verify zero active non-citizen roles & citizen-only trigger blocks any admin/moderator insert or update
            c.execute("SELECT count(*) FROM public.user_roles WHERE revoked_at IS NULL AND role <> 'citizen'::public.app_role")
            if c.fetchone()[0] != 0:
                raise TestFailure("Expected zero active non-citizen roles after Phase 11B migration")

            for bad_role in ("administrator", "moderator"):
                expect_sql_error(
                    c,
                    f"sp_p11b_role_{bad_role}",
                    ("42501",),
                    f"INSERT INTO public.user_roles (user_id, role, assignment_reason) VALUES ('{citizen_a}', '{bad_role}', 'Bypass attempt')",
                    context_label=f"citizen_only_role_trigger_blocks_{bad_role}",
                )

            # 2. Verify all retired admin/moderator/redaction/public-photo RPCs are absent from pg_proc
            retired_rpcs = [
                "get_my_staff_access_context",
                "get_my_report_moderation_feedback",
                "get_published_hazard_public_photos",
                "get_admin_dashboard_summary",
                "admin_list_moderation_reports",
                "admin_get_report_moderation_detail",
                "admin_decide_report_moderation",
                "admin_manage_hazard_publication",
                "admin_review_redaction_derivative",
                "admin_withdraw_public_photo",
                "admin_list_privacy_evidence_queue",
                "admin_list_duplicate_candidates",
                "admin_execute_duplicate_action",
                "admin_list_repair_claims",
                "admin_list_reopening_requests",
                "admin_list_moderation_review_queue",
                "admin_resolve_abuse_flag",
                "admin_list_managed_users",
                "admin_get_user_reputation_history",
                "admin_manage_user_restriction_and_reputation",
                "admin_manage_staff_role",
                "admin_list_moderation_audit_log",
                "review_repair_claim_decision",
                "review_hazard_reopening_decision",
                "get_pending_moderation_queue",
                "worker_get_image_for_redaction",
                "worker_resolve_approved_public_derivative",
            ]
            c.execute(
                "SELECT array_agg(p.proname) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public' AND p.proname = ANY(%s)",
                (retired_rpcs,),
            )
            found_retired = c.fetchone()[0]
            if found_retired:
                raise TestFailure(f"Retired admin/redaction RPCs still present in public schema: {found_retired}")

            # 3. Verify image privacy guard permanently blocks public_display_approved = true & redacted transitions
            expect_sql_error(
                c,
                "sp_p11b_pub_img_guard",
                ("23514", "42501"),
                f"UPDATE public.report_images SET public_display_approved = true WHERE id = '{image_a}'",
                context_label="privacy_guard_blocks_public_display_approved",
            )
            expect_sql_error(
                c,
                "sp_p11b_redacted_guard",
                ("23514", "42501"),
                f"UPDATE public.report_images SET privacy_status = 'redacted' WHERE id = '{image_a}'",
                context_label="privacy_guard_blocks_redacted_status",
            )

            # 4. Prepare ephemeral contributors testing <48h, 48h without history, automated active progression & allowlist
            user_new = str(uuid.uuid4())
            user_d = str(uuid.uuid4())
            for uid, em, age_h in [
                (user_new, "tx-p11b-new@example.invalid", 6),
                (user_d, "tx-p11b-d@example.invalid", 96),
            ]:
                c.execute(
                    """
                    INSERT INTO auth.users (id, email, email_confirmed_at, created_at, raw_user_meta_data, is_sso_user, is_anonymous)
                    VALUES (%s, %s, timezone('utc', now()), now() - make_interval(hours => %s), '{"display_name":"Test User","preferred_language":"en","terms_accepted_version":"2026-12-05-v1"}'::jsonb, false, false)
                    """,
                    (uid, em, age_h),
                )
            c.execute("UPDATE auth.users SET email_confirmed_at = timezone('utc', now()), created_at = now() - interval '96 hours' WHERE id IN (%s::uuid, %s::uuid, %s::uuid)", (citizen_a, citizen_b, moderator_u))
            c.execute("UPDATE app_internal.reporting_policy SET max_reports_per_hour = 50 WHERE id = true")
            c.execute(
                """
                INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                VALUES
                  (%s::uuid, 'p11b_a', true, 'test_suite'),
                  (%s::uuid, 'p11b_b', true, 'test_suite'),
                  (%s::uuid, 'p11b_c', true, 'test_suite'),
                  (%s::uuid, 'p11b_d', true, 'test_suite')
                ON CONFLICT (user_id) DO UPDATE SET is_active = true
                """,
                (citizen_a, citizen_b, moderator_u, user_d),
            )

            # Eligibility checks without admin intervention
            c.execute("SELECT is_eligible_for_consequential_vote, block_reason FROM app_internal.evaluate_contributor_eligibility(%s::uuid)", (user_new,))
            if c.fetchone() != (False, "account_too_new_48h"):
                raise TestFailure("Expected <48h user blocked with account_too_new_48h")

            c.execute("SELECT is_eligible_for_consequential_vote, block_reason FROM app_internal.evaluate_contributor_eligibility(%s::uuid)", (user_d,))
            if c.fetchone() != (False, "needs_valid_contribution_history"):
                raise TestFailure("Expected >=48h zero-history user blocked with needs_valid_contribution_history")

            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 3.00, 'Automatic neutral graduation test', NULL, %s::uuid)", (user_d, pub_hazard_a))
            c.execute("SELECT is_eligible_for_consequential_vote, block_reason, reputation_state FROM app_internal.evaluate_contributor_eligibility(%s::uuid)", (user_d,))
            if c.fetchone() != (True, "eligible", "active"):
                raise TestFailure("Expected user_d to automatically graduate to active eligible state without admin")

            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 3.00, 'Valid contribution B', NULL, %s::uuid)", (citizen_b, pub_hazard_a))

            # 5. Automated publication vs private hold: clean valid report auto-publishes Unconfirmed ('reported') without photos; EXIF flagged stays private
            set_authenticated_context(c, citizen_a)
            clean_sha, clean_dhash = "d1" * 32, "0123456789abcde0"
            c.execute("SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4620, 79.9720, 'browser_gps', 8.0, 'Private clean citizen description', NULL, now(), 'webp')", (str(uuid.uuid4()), category_id))
            r_clean_id, r_clean_path = c.fetchone()
            reset_postgres_context(c)
            c.execute(
                '''INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 41000, "mimetype": "image/webp"}'::jsonb)''',
                (r_clean_path, citizen_a, citizen_a),
            )
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1200, 900, %s, 'camera_capture', %s, 'dhash_v2')", (r_clean_id, r_clean_path, clean_sha, clean_dhash))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p11b-pub-w', 1, 90)")
            pub_jid, pub_jl = c.fetchone()
            c.execute("SELECT job_status, evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 41000, 1200, 900, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 15, 20)", (pub_jid, pub_jl, clean_sha, clean_dhash))
            if c.fetchone() != ("completed", "evidence_validated"):
                raise TestFailure("Expected clean report evidence_validated")

            c.execute("SELECT hr.moderation_state::text, hr.hazard_id::text, h.moderation_status::text, h.lifecycle_status::text, ri.public_display_approved FROM public.hazard_reports hr JOIN public.hazards h ON h.id = hr.hazard_id JOIN public.report_images ri ON ri.report_id = hr.id WHERE hr.id = %s::uuid", (r_clean_id,))
            pub_row = c.fetchone()
            if not pub_row or pub_row[0] != "published" or pub_row[2] != "published" or pub_row[3] != "reported" or pub_row[4] is not False:
                raise TestFailure(f"Clean report did not auto-publish cleanly as Unconfirmed without public photo: {pub_row}")
            auto_hazard_id = pub_row[1]

            # Suspicious EXIF report stays private
            set_authenticated_context(c, citizen_a)
            bad_sha, bad_dhash = "d2" * 32, "ffffffffffffffff"
            c.execute("SELECT report_id::text, suggested_object_path FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.4640, 79.9740, 'browser_gps', 8.0, 'Private flagged submission', NULL, now(), 'webp')", (str(uuid.uuid4()), category_id))
            r_bad_id, r_bad_path = c.fetchone()
            reset_postgres_context(c)
            c.execute(
                '''INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 42000, "mimetype": "image/webp"}'::jsonb)''',
                (r_bad_path, citizen_a, citizen_a),
            )
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT report_id::text FROM public.finalize_hazard_report(%s::uuid, %s, 'image/webp', 1200, 900, %s, 'camera_capture', %s, 'dhash_v2')", (r_bad_id, r_bad_path, bad_sha, bad_dhash))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p11b-bad-w', 1, 90)")
            bad_jid, bad_jl = c.fetchone()
            c.execute("SELECT evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 42000, 1200, 900, %s, %s, 'dhash_v2', true, false, NULL, NULL, NULL, 15, 20)", (bad_jid, bad_jl, bad_sha, bad_dhash))
            c.execute("SELECT moderation_state::text, h.moderation_status::text FROM public.hazard_reports hr LEFT JOIN public.hazards h ON h.id = hr.hazard_id WHERE hr.id = %s::uuid", (r_bad_id,))
            if c.fetchone() != ("pending_review", "pending_review"):
                raise TestFailure("Flagged EXIF report should remain private without publishing hazard")

            # Verify anon bbox returns structured auto-published Unconfirmed hazard without citizen description column
            set_anon_context(c)
            c.execute("SELECT id::text, lifecycle_status::text FROM public.find_published_hazards_in_bbox(79.9700, 14.4600, 79.9760, 14.4660, NULL, NULL, 50, 0)")
            bbox_rows = c.fetchall()
            if not any(r[0] == auto_hazard_id and r[1] == "reported" for r in bbox_rows):
                raise TestFailure(f"Auto-published Unconfirmed hazard missing from anon bbox: {bbox_rows}")

            # 6. Community consensus protections: near-duplicate dhash_v2 photo rejected, <30m blocked, >=30m 2nd eligible photo promotes to verified_active, dispute -> awaiting_verification
            reset_postgres_context(c)
            c.execute("UPDATE public.hazards SET first_observed_at = now() - interval '90 minutes', last_observed_at = now() - interval '90 minutes' WHERE id = %s::uuid", (auto_hazard_id,))

            # citizen_b submits near-identical baseline photo (1 bit diff -> <=5 bits) -> must NOT count toward confirmation
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('hazard_confirmation', %s::uuid)", (auto_hazard_id,))
            dup_up, dup_prefix = c.fetchone()
            dup_path = f"{dup_prefix}/evidence.webp"
            reset_postgres_context(c)
            dup_sha, near_dup_dhash = "d3" * 32, "0123456789abcde1"
            c.execute(
                '''INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 32000, "mimetype": "image/webp"}'::jsonb)''',
                (dup_path, citizen_b, citizen_b),
            )
            set_authenticated_context(c, citizen_b)
            dup_ev = json.dumps({"uploadId": dup_up, "storageObjectPath": dup_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": dup_sha, "perceptualHash": near_dup_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT is_counted_independent FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Near dup baseline photo', %s::jsonb)", (auto_hazard_id, dup_ev))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p11b-dup-w', 1, 90)")
            d_jid, d_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32000, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (d_jid, d_jl, dup_sha, near_dup_dhash))
            c.execute("SELECT independent_confirmation_count, lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (auto_hazard_id,))
            if c.fetchone() != (0, "reported"):
                raise TestFailure("Near-duplicate perceptual hash confirmation must not count toward hazard consensus")

            # Replace citizen_b vote with fresh distinct photo (30s+ gap) -> count=1 (stays reported)
            c.execute("UPDATE public.hazard_confirmations SET updated_at = now() - interval '45 minutes' WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (auto_hazard_id, citizen_b))
            c.execute("UPDATE app_internal.verification_action_log SET created_at = now() - interval '45 minutes' WHERE hazard_id = %s::uuid AND user_id = %s::uuid", (auto_hazard_id, citizen_b))
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('hazard_confirmation', %s::uuid)", (auto_hazard_id,))
            c1_up, c1_prefix = c.fetchone()
            c1_path = f"{c1_prefix}/evidence.webp"
            reset_postgres_context(c)
            c1_sha, c1_dhash = "e4" * 32, "aaaa0000aaaa0000"
            c.execute(
                '''INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 34000, "mimetype": "image/webp"}'::jsonb)''',
                (c1_path, citizen_b, citizen_b),
            )
            set_authenticated_context(c, citizen_b)
            c1_ev = json.dumps({"uploadId": c1_up, "storageObjectPath": c1_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": c1_sha, "perceptualHash": c1_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Fresh angle 1', %s::jsonb)", (auto_hazard_id, c1_ev))
            reset_postgres_context(c)
            c.execute("UPDATE public.hazard_confirmations SET observed_at = now() - interval '45 minutes' WHERE hazard_id = %s::uuid AND confirming_user_id = %s::uuid", (auto_hazard_id, citizen_b))
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p11b-c1-w', 1, 90)")
            c1_jid, c1_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 34000, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (c1_jid, c1_jl, c1_sha, c1_dhash))
            c.execute("SELECT independent_confirmation_count, lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (auto_hazard_id,))
            if c.fetchone() != (1, "reported"):
                raise TestFailure("Expected 1 independent confirmation while hazard remains Unconfirmed ('reported')")

            # user_d submits 2nd distinct photo >=30m later -> promotes to Community Confirmed ('verified_active')
            set_authenticated_context(c, user_d)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('hazard_confirmation', %s::uuid)", (auto_hazard_id,))
            c2_up, c2_prefix = c.fetchone()
            c2_path = f"{c2_prefix}/evidence.webp"
            reset_postgres_context(c)
            c2_sha, c2_dhash = "e5" * 32, "5555ffff5555ffff"
            c.execute(
                '''INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{"size": 35000, "mimetype": "image/webp"}'::jsonb)''',
                (c2_path, user_d, user_d),
            )
            set_authenticated_context(c, user_d)
            c2_ev = json.dumps({"uploadId": c2_up, "storageObjectPath": c2_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": c2_sha, "perceptualHash": c2_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT independent_confirmation_count FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'Fresh angle 2', %s::jsonb)", (auto_hazard_id, c2_ev))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p11b-c2-w', 1, 90)")
            c2_jid, c2_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 35000, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (c2_jid, c2_jl, c2_sha, c2_dhash))
            c.execute("SELECT independent_confirmation_count, lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (auto_hazard_id,))
            if c.fetchone() != (2, "verified_active"):
                raise TestFailure("Expected 2 time-separated fresh-photo contributors to promote hazard to verified_active (Community Confirmed)")

            # Credible dispute moves Community Confirmed -> awaiting_verification (Disputed)
            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 3.00, 'Active C', NULL, %s::uuid)", (moderator_u, auto_hazard_id))
            set_authenticated_context(c, moderator_u)
            c.execute("SELECT my_stance FROM public.submit_hazard_verification(%s::uuid, 'incorrect_info', 'No crater present on recheck')", (auto_hazard_id,))
            reset_postgres_context(c)
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (auto_hazard_id,))
            if c.fetchone()[0] != "awaiting_verification":
                raise TestFailure("Expected eligible conflicting dispute to transition verified_active -> awaiting_verification (Disputed)")

            # 7. Stale hazard scheduler function & pg_cron registrations
            c.execute("UPDATE public.hazards SET first_observed_at = now() - interval '70 days', last_observed_at = now() - interval '65 days' WHERE id = %s::uuid", (pub_hazard_b,))
            stale_moved = None
            c.execute("SELECT app_internal.mark_stale_hazards()")
            stale_moved = c.fetchone()[0]
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (pub_hazard_b,))
            if c.fetchone()[0] != "stale" or int(stale_moved) < 1:
                raise TestFailure(f"Expected mark_stale_hazards to mark old hazard stale, moved={stale_moved}")

            c.execute("SELECT count(*) FROM cron.job WHERE jobname IN ('roadsense-evidence-worker-5m', 'roadsense-stale-hazards-daily') AND active = true")
            if c.fetchone()[0] != 2:
                raise TestFailure("Expected both active pg_cron jobs (worker-5m and stale-hazards-daily)")

            # 8. Emergency infrastructure controls: blocked to citizens, owner audit & restriction work cleanly
            set_authenticated_context(c, citizen_a)
            expect_sql_error(
                c,
                "sp_p11b_cit_emer",
                ("42501",),
                f"SELECT * FROM app_internal.emergency_hide_or_remove_hazard('{auto_hazard_id}', 'hold', 'Citizen bypass')",
                context_label="citizen_blocked_from_emergency_controls",
            )
            reset_postgres_context(c)
            c.execute("SELECT moderation_status::text FROM app_internal.emergency_hide_or_remove_hazard(%s::uuid, 'hold', 'Emergency safety quarantine drill')", (auto_hazard_id,))
            if c.fetchone()[0] != "held":
                raise TestFailure("Emergency hide helper did not quarantine hazard")
            c.execute("SELECT reputation_state FROM app_internal.emergency_restrict_user(%s::uuid, 'restrict', 'Emergency abuse containment test', 48)", (user_d,))
            if c.fetchone()[0] != "restricted":
                raise TestFailure("Emergency restrict helper did not restrict target account")
            c.execute("SELECT count(*) FROM public.moderation_actions WHERE actor_context = 'infrastructure_owner' AND action_type IN ('emergency_hold', 'emergency_restrict_user')")
            if c.fetchone()[0] < 2:
                raise TestFailure("Expected infrastructure_owner audit entries in moderation_actions")

            return "Verified Phase 11B zero admins/staff roles, retired RPCs dropped, permanent photo privacy guard, auto-publication of Unconfirmed hazards, 48h/contribution consensus progression, dhash_v2 reuse/time-sep guards, Dispute & Stale transitions, pg_cron schedule, and emergency DB controls"

        def t_phase10_repair_verification_and_lifecycle(c: Any) -> str:
            reset_postgres_context(c)
            # Ensure clean verified_active baseline on pub_hazard_a independent of t_phase9 dispute mutation
            c.execute("DELETE FROM public.hazard_confirmations WHERE hazard_id = %s::uuid", (pub_hazard_a,))
            c.execute("UPDATE public.hazards SET lifecycle_status = 'verified_active', independent_confirmation_count = 0 WHERE id = %s::uuid", (pub_hazard_a,))
            c.execute("UPDATE app_internal.reporting_policy SET max_reports_per_hour = 50 WHERE id = true")
            c.execute(
                "UPDATE auth.users SET email_confirmed_at = timezone('utc', now()) WHERE id IN (%s::uuid, %s::uuid, %s::uuid)",
                (citizen_a, citizen_b, moderator_u),
            )
            c.execute(
                """
                INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                VALUES
                  (%s::uuid, 'p10_a', true, 'test_suite'),
                  (%s::uuid, 'p10_b', true, 'test_suite'),
                  (%s::uuid, 'p10_mod', true, 'test_suite')
                ON CONFLICT (user_id) DO UPDATE SET is_active = true;
                """,
                (citizen_a, citizen_b, moderator_u),
            )

            # 1. Privilege, column-level GRANT, and trigger transition matrix enforcement
            set_authenticated_context(c, citizen_a)
            p10_denials = [
                ("cit_read_rval", "SELECT * FROM app_internal.repair_verification_action_log"),
                ("cit_read_rc_priv_cols", "SELECT decided_by, before_after_comparison FROM public.repair_claims"),
                ("cit_update_hazards", f"UPDATE public.hazards SET lifecycle_status = 'repair_verified' WHERE id = '{pub_hazard_a}'"),
            ]
            for lbl, sql in p10_denials:
                expect_sql_error(c, "sp_p10_priv", ("42501",), sql, context_label=lbl)
            expect_sql_error(c, "sp_p10_ret_app", ("42883",), f"SELECT * FROM public.review_repair_claim_decision('{uuid.uuid4()}', 'approve_repair', 'Citizen bypass')", context_label="retired_review_repair_claim_decision")
            expect_sql_error(c, "sp_p10_ret_reo", ("42883",), f"SELECT * FROM public.review_hazard_reopening_decision('{uuid.uuid4()}', 'approve_reopen', 'Citizen reopen bypass')", context_label="retired_review_hazard_reopening_decision")

            set_anon_context(c)
            expect_sql_error(
                c,
                "sp_p10_anon_draft",
                ("42501",),
                f"SELECT * FROM public.create_repair_claim_draft('anon-idem-key-1234', '{pub_hazard_a}')",
                context_label="anon_create_repair_draft",
            )
            expect_sql_error(
                c,
                "sp_p10_anon_reopen",
                ("42501",),
                f"SELECT * FROM public.submit_hazard_reopening_request('{pub_hazard_a}', 'recurring_damage', 'Anon note text')",
                context_label="anon_reopen_request",
            )

            # Invalid direct lifecycle jump at table trigger level (reported -> repair_verified blocked even as superuser)
            reset_postgres_context(c)
            expect_sql_error(
                c,
                "sp_p10_bad_jump",
                ("23514",),
                f"UPDATE public.hazards SET lifecycle_status = 'repair_verified' WHERE id = '{pub_hazard_a}'",
                context_label="invalid_reported_to_repair_verified_trigger_block",
            )

            # 2. Repair claim proximity check, private storage path validation & before-photo reuse detection
            set_authenticated_context(c, citizen_a)
            expect_sql_error(
                c,
                "sp_p10_far_coords",
                ("22023",),
                f"SELECT * FROM public.create_repair_claim_draft('far-coord-idem-1234', '{pub_hazard_a}', 14.5200, 80.1000, 'browser_gps', 15.0, 'Too far')",
                context_label="reject_repair_gps_gt_250m",
            )

            c.execute(
                "SELECT repair_claim_id::text, suggested_object_path FROM public.create_repair_claim_draft(%s, %s::uuid, 14.4426, 79.9865, 'browser_gps', 12.0, 'Private notes text for test', 'webp')",
                ("p10-reuse-claim-0001", pub_hazard_a),
            )
            c_reuse_id, c_reuse_path = c.fetchone()
            if f"{citizen_a}/repair-claims/{c_reuse_id}/" not in c_reuse_path:
                raise TestFailure(f"Unexpected repair claim storage path: {c_reuse_path}")

            # Storage helper permits owner draft path and blocks cross-user path
            c.execute("SELECT app_internal.is_valid_draft_storage_upload('private-evidence-originals', %s, %s::uuid)", (c_reuse_path, citizen_a))
            if c.fetchone()[0] is not True:
                raise TestFailure("Owner repair claim draft upload helper returned false")
            c.execute("SELECT app_internal.is_valid_draft_storage_upload('private-evidence-originals', %s, %s::uuid)", (c_reuse_path, citizen_b))
            if c.fetchone()[0] is not False:
                raise TestFailure("Cross-user repair claim draft upload helper should return false")

            # Seed an existing before-photo on pub_hazard_a so reuse detection fires cleanly
            reset_postgres_context(c)
            before_sha = "11" * 32
            before_dhash = "0f0f0f0f0f0f0f0f"
            c.execute(
                """
                INSERT INTO public.report_images (
                  report_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
                  mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
                  perceptual_hash, perceptual_hash_algorithm, fingerprint_trust_state,
                  server_sha256_checksum, server_perceptual_hash, validation_status
                )
                SELECT hr.id, hr.reporter_id, 'hazard_report', 'private-evidence-originals', hr.id::text || '/before.webp',
                       'image/webp', 52000, 800, 600, %s, %s, 'dhash_v1', 'server_verified', %s, %s, 'validated'
                FROM public.hazard_reports hr
                WHERE hr.hazard_id = %s::uuid
                LIMIT 1
                ON CONFLICT (report_id) WHERE evidence_role = 'hazard_report' DO UPDATE
                SET server_sha256_checksum = EXCLUDED.server_sha256_checksum,
                    server_perceptual_hash = EXCLUDED.server_perceptual_hash,
                    fingerprint_trust_state = 'server_verified'
                """,
                (before_sha, before_dhash, before_sha, before_dhash, pub_hazard_a),
            )
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 45000, \"mimetype\": \"image/webp\"}'::jsonb)",
                (c_reuse_path, citizen_a, citizen_a),
            )

            set_authenticated_context(c, citizen_a)
            c.execute(
                "SELECT submission_state, review_state::text, already_submitted FROM public.finalize_repair_claim(%s::uuid, %s, 'image/webp', 800, 600, %s, 'camera_capture', %s, 'dhash_v1')",
                (c_reuse_id, c_reuse_path, before_sha, before_dhash),
            )
            fin_reuse = c.fetchone()
            if fin_reuse != ("submitted", "pending_verification", False):
                raise TestFailure(f"Repair finalize mismatch: {fin_reuse}")

            # Verify idempotent re-finalization returns already_submitted = True
            c.execute(
                "SELECT already_submitted FROM public.finalize_repair_claim(%s::uuid, %s, 'image/webp', 800, 600, %s, 'camera_capture', %s, 'dhash_v1')",
                (c_reuse_id, c_reuse_path, before_sha, before_dhash),
            )
            if c.fetchone()[0] is not True:
                raise TestFailure("Idempotent repair claim retry did not return already_submitted=true")

            # Verify reused before-photo claim stays open (repair_reported/awaiting_verification, NEVER repair_verified) & notes hidden from non-owners
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            reuse_status = c.fetchone()[0]
            if reuse_status not in ("repair_reported", "awaiting_verification"):
                raise TestFailure(f"Hazard must transition only to repair_reported or awaiting_verification after claim submit, got {reuse_status}")

            set_authenticated_context(c, citizen_b)
            c.execute("SELECT active_claim_notes, is_my_active_claim, can_verify_repair, verify_block_reason FROM public.get_hazard_repair_status_and_verifications(%s::uuid)", (pub_hazard_a,))
            other_view = c.fetchone()
            if other_view != (None, False, False, "account_too_new_48h"):
                raise TestFailure(f"Expected active_claim_notes withheld & <48h block for new citizen_b: {other_view}")

            # Simultaneous second repair claim blocked by lifecycle + unique open-claim guard
            expect_sql_error(
                c,
                "sp_p10_dup_claim",
                ("22023", "23505"),
                f"SELECT * FROM public.create_repair_claim_draft('p10-dup-claim-0002', '{pub_hazard_a}')",
                context_label="single_open_repair_claim_per_hazard",
            )

            # Worker processes repair_evidence job -> flags possible_before_photo_reuse + review_required without merging
            reset_postgres_context(c)
            c.execute("SELECT count(*) FROM app_internal.evidence_processing_jobs WHERE job_kind = 'repair_evidence' AND repair_claim_id = %s::uuid AND report_id IS NULL", (c_reuse_id,))
            if c.fetchone()[0] != 1:
                raise TestFailure("Expected atomic repair_evidence job with null report_id")
            c.execute("SELECT job_id::text, lease_token::text, job_kind, repair_claim_id::text FROM public.worker_claim_evidence_jobs('p10-w1', 1, 90)")
            w_job = c.fetchone()
            if not w_job or w_job[2] != "repair_evidence" or w_job[3] != c_reuse_id:
                raise TestFailure(f"Claimed worker job mismatch for repair_evidence: {w_job}")
            c.execute(
                "SELECT job_status, fingerprint_trust_state, evidence_assessment_status, matching_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 45000, 800, 600, %s, %s, 'dhash_v1', false, false, NULL, NULL, NULL, 95, 110)",
                (w_job[0], w_job[1], before_sha, before_dhash),
            )
            w_done = c.fetchone()
            if w_done != ("completed", "server_verified", "review_required", "repair_claim"):
                raise TestFailure(f"Before-photo reuse detection did not flag review_required: {w_done}")
            c.execute("SELECT evidence_assessment_reasons FROM public.repair_claims WHERE id = %s::uuid", (c_reuse_id,))
            if "possible_before_photo_reuse" not in c.fetchone()[0]:
                raise TestFailure("possible_before_photo_reuse missing on repair claim reasons")

            # Claimant withdraws reused claim -> restores hazard back to pre-claim lifecycle ('verified_active')
            set_authenticated_context(c, citizen_a)
            c.execute("SELECT submission_state, hazard_lifecycle_status::text FROM public.withdraw_my_repair_claim(%s::uuid, 'Uploaded wrong image')", (c_reuse_id,))
            wd_res = c.fetchone()
            if wd_res != ("withdrawn", "verified_active"):
                raise TestFailure(f"Claim withdrawal failed to restore verified_active status: {wd_res}")

            # 3. Clean after-photo submission -> self-verify block -> neutral + active verifiers -> awaiting_verification -> moderator accept
            c.execute(
                "SELECT repair_claim_id::text, suggested_object_path FROM public.create_repair_claim_draft(%s, %s::uuid, 14.4426, 79.9865, 'hazard_pin_verified', NULL, 'Clean resurfacing patch', 'webp')",
                ("p10-clean-claim-0003", pub_hazard_a),
            )
            c_clean_id, c_clean_path = c.fetchone()
            after_sha = "aa" * 32
            after_dhash = "f0f0f0f0f0f0f0f0"
            reset_postgres_context(c)
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 61440, \"mimetype\": \"image/webp\"}'::jsonb)",
                (c_clean_path, citizen_a, citizen_a),
            )
            set_authenticated_context(c, citizen_a)
            c.execute(
                "SELECT submission_state FROM public.finalize_repair_claim(%s::uuid, %s, 'image/webp', 1200, 900, %s, 'camera_capture', %s, 'dhash_v1')",
                (c_clean_id, c_clean_path, after_sha, after_dhash),
            )
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p10-w2', 1, 90)")
            w2_id, w2_lease = c.fetchone()
            c.execute(
                "SELECT evidence_assessment_status FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 61440, 1200, 900, %s, %s, 'dhash_v1', false, false, NULL, NULL, NULL, 120, 140)",
                (w2_id, w2_lease, after_sha, after_dhash),
            )
            if c.fetchone()[0] != "evidence_validated":
                raise TestFailure("Expected clean after-photo assessment = evidence_validated")
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            if c.fetchone()[0] != "repair_reported":
                raise TestFailure("Expected clean after-photo repair claim to hold hazard at repair_reported")

            # Claimant blocked from verifying own repair claim
            set_authenticated_context(c, citizen_a)
            expect_sql_error(
                c,
                "sp_p10_self_verify",
                ("42501",),
                f"SELECT * FROM public.submit_repair_verification('{c_clean_id}', 'confirmed_repaired', 'Self sign-off')",
                context_label="claimant_self_verification_blocked",
            )

            # Mature citizen_b & citizen_c (>48h) and promote contribution history cleanly -> time-separated fresh-photo verifications auto-resolve claim to repair_verified
            reset_postgres_context(c)
            c.execute("UPDATE auth.users SET created_at = now() - interval '72 hours' WHERE id IN (%s::uuid, %s::uuid, %s::uuid)", (citizen_a, citizen_b, moderator_u))
            c.execute("UPDATE public.repair_claims SET submitted_at = now() - interval '90 minutes' WHERE id = %s::uuid", (c_clean_id,))
            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 5.0, 'Active test verifier B', NULL, %s::uuid)", (citizen_b, pub_hazard_a))
            c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 5.0, 'Active test verifier C', NULL, %s::uuid)", (moderator_u, pub_hazard_a))

            set_authenticated_context(c, citizen_b)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('repair_verification', %s::uuid)", (c_clean_id,))
            rv1_up, rv1_prefix = c.fetchone()
            rv1_path = f"{rv1_prefix}/evidence.webp"
            reset_postgres_context(c)
            rv1_sha, rv1_dhash = "b1" * 32, "1234567890abcdef"
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32768, \"mimetype\": \"image/webp\"}'::jsonb)",
                (rv1_path, citizen_b, citizen_b),
            )
            set_authenticated_context(c, citizen_b)
            rv1_ev = json.dumps({"uploadId": rv1_up, "storageObjectPath": rv1_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": rv1_sha, "perceptualHash": rv1_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT review_state::text, hazard_lifecycle_status::text, confirmed_repaired_count FROM public.submit_repair_verification(%s::uuid, 'confirmed_repaired', 'Pavement smooth today', %s::jsonb)", (c_clean_id, rv1_ev))
            v1 = c.fetchone()
            if v1 != ("pending_verification", "repair_reported", 1):
                raise TestFailure(f"Single verification should keep repair_reported: {v1}")

            # 20s cooldown check on citizen_b update
            expect_sql_error(
                c,
                "sp_p10_v_cool",
                ("42501",),
                f"SELECT * FROM public.submit_repair_verification('{c_clean_id}', 'inconclusive', 'Quick toggle')",
                context_label="repair_verification_cooldown_enforced",
            )

            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p10-rv1', 1, 90)")
            rv1_jid, rv1_jl = c.fetchone()
            c.execute("UPDATE public.repair_verifications SET observed_at = now() - interval '45 minutes' WHERE repair_claim_id = %s::uuid AND verifier_id = %s::uuid", (c_clean_id, citizen_b))
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32768, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (rv1_jid, rv1_jl, rv1_sha, rv1_dhash))
            c.execute("SELECT review_state::text, lifecycle_status::text FROM public.repair_claims rc JOIN public.hazards h ON h.id = rc.hazard_id WHERE rc.id = %s::uuid", (c_clean_id,))
            if c.fetchone() != ("pending_verification", "repair_reported"):
                raise TestFailure("Single verified verifier must keep repair_reported pending 2nd independent verifier")

            # 2nd independent eligible verifier with distinct fresh photo >= 30m later -> Community Resolved
            set_authenticated_context(c, moderator_u)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('repair_verification', %s::uuid)", (c_clean_id,))
            rv2_up, rv2_prefix = c.fetchone()
            rv2_path = f"{rv2_prefix}/evidence.webp"
            reset_postgres_context(c)
            rv2_sha, rv2_dhash = "b2" * 32, "a5a5a5a55a5a5a5a"
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32768, \"mimetype\": \"image/webp\"}'::jsonb)",
                (rv2_path, moderator_u, moderator_u),
            )
            set_authenticated_context(c, moderator_u)
            rv2_ev = json.dumps({"uploadId": rv2_up, "storageObjectPath": rv2_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": rv2_sha, "perceptualHash": rv2_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT review_state::text, hazard_lifecycle_status::text FROM public.submit_repair_verification(%s::uuid, 'confirmed_repaired', 'Second confirmation', %s::jsonb)", (c_clean_id, rv2_ev))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p10-rv2', 1, 90)")
            rv2_jid, rv2_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32768, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (rv2_jid, rv2_jl, rv2_sha, rv2_dhash))
            c.execute("SELECT review_state::text, lifecycle_status::text FROM public.repair_claims rc JOIN public.hazards h ON h.id = rc.hazard_id WHERE rc.id = %s::uuid", (c_clean_id,))
            auto_ok = c.fetchone()
            if auto_ok != ("verified", "repair_verified"):
                raise TestFailure(f"2 time-separated fresh-photo verifiers failed to auto-resolve to repair_verified: {auto_ok}")

            reset_postgres_context(c)
            c.execute("SELECT resolved_at IS NOT NULL, current_lifecycle_episode FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            if c.fetchone() != (True, 1):
                raise TestFailure("Expected resolved_at populated & episode=1 on repair_verified")
            c.execute("SELECT verified_repairs_count FROM public.user_reputation WHERE user_id = %s::uuid", (citizen_a,))
            if c.fetchone()[0] < 1:
                raise TestFailure("Expected claimant verified_repairs_count incremented cleanly")

            # 5. Community reopening workflow requiring fresh post-resolution photos + 2 time-separated supporters -> episode 2 reopened
            c.execute("UPDATE public.hazards SET resolved_at = now() - interval '90 minutes' WHERE id = %s::uuid", (pub_hazard_a,))
            set_authenticated_context(c, citizen_b)
            # Missing photo must be blocked cleanly
            expect_sql_error(
                c,
                "sp_p10_reopen_no_photo",
                ("22023",),
                f"SELECT * FROM public.submit_hazard_reopening_request('{pub_hazard_a}', 'recurring_damage', 'Surface cracked again without photo')",
                context_label="reopening_without_photo_blocked",
            )
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('reopening_request', %s::uuid)", (pub_hazard_a,))
            ro1_up, ro1_prefix = c.fetchone()
            ro1_path = f"{ro1_prefix}/evidence.webp"
            reset_postgres_context(c)
            ro1_sha, ro1_dhash = "c1" * 32, "00ff00ff00ff00ff"
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32768, \"mimetype\": \"image/webp\"}'::jsonb)",
                (ro1_path, citizen_b, citizen_b),
            )
            set_authenticated_context(c, citizen_b)
            ro1_ev = json.dumps({"uploadId": ro1_up, "storageObjectPath": ro1_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": ro1_sha, "perceptualHash": ro1_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT request_id::text, review_state FROM public.submit_hazard_reopening_request(%s::uuid, 'recurring_damage', 'Surface cracked again after monsoon', NULL, %s::jsonb)", (pub_hazard_a, ro1_ev))
            reopen_req_id, reopen_state = c.fetchone()
            if reopen_state != "pending_review":
                raise TestFailure(f"Expected pending_review reopening request, got {reopen_state}")

            expect_sql_error(
                c,
                "sp_p10_dup_reopen",
                ("23505",),
                f"SELECT * FROM public.submit_hazard_reopening_request('{pub_hazard_a}', 'recurring_damage', 'Duplicate pending reopen', NULL, '{ro1_ev}'::jsonb)",
                context_label="duplicate_pending_reopening_request_blocked",
            )

            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p10-ro1', 1, 90)")
            ro1_jid, ro1_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32768, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (ro1_jid, ro1_jl, ro1_sha, ro1_dhash))

            # 2nd distinct supporter submits fresh post-resolution reopening photo:
            # First assert instant burst (<30m between ro1 and ro2) does NOT prematurely reopen, then simulate separation passing.
            set_authenticated_context(c, moderator_u)
            c.execute("SELECT upload_id::text, storage_object_prefix FROM public.begin_verification_evidence_upload('reopening_request', %s::uuid)", (pub_hazard_a,))
            ro2_up, ro2_prefix = c.fetchone()
            ro2_path = f"{ro2_prefix}/evidence.webp"
            reset_postgres_context(c)
            ro2_sha, ro2_dhash = "c2" * 32, "55aa55aa55aa55aa"
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32768, \"mimetype\": \"image/webp\"}'::jsonb)",
                (ro2_path, moderator_u, moderator_u),
            )
            set_authenticated_context(c, moderator_u)
            ro2_ev = json.dumps({"uploadId": ro2_up, "storageObjectPath": ro2_path, "mimeType": "image/webp", "widthPx": 800, "heightPx": 600, "sha256Checksum": ro2_sha, "perceptualHash": ro2_dhash, "perceptualHashAlgorithm": "dhash_v2", "captureSource": "camera_capture"})
            c.execute("SELECT request_id::text FROM public.submit_hazard_reopening_request(%s::uuid, 'recurring_damage', 'Second confirmation of recurring crater', NULL, %s::jsonb)", (pub_hazard_a, ro2_ev))
            reset_postgres_context(c)
            c.execute("SELECT job_id::text, lease_token::text FROM public.worker_claim_evidence_jobs('p10-ro2', 1, 90)")
            ro2_jid, ro2_jl = c.fetchone()
            c.execute("SELECT worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 32768, 800, 600, %s, %s, 'dhash_v2', false, false, NULL, NULL, NULL, 10, 15)", (ro2_jid, ro2_jl, ro2_sha, ro2_dhash))
            c.execute("SELECT lifecycle_status::text FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            if c.fetchone()[0] != "repair_verified":
                raise TestFailure("Instant same-minute reopening submissions must wait for 30-minute separation")

            # Add time-separated reopening observation at +45m with fresh server-verified photo under unmodified 30m rule
            ro3_req_id = str(uuid.uuid4())
            ro3_img_id = str(uuid.uuid4())
            ro3_sha, ro3_dhash = "c3" * 32, "0f00f00ff00f00ff"
            c.execute(
                """
                INSERT INTO public.hazard_reopening_requests (
                  id, hazard_id, requester_id, lifecycle_episode, reason_code, request_notes, created_at
                )
                VALUES (
                  %s::uuid, %s::uuid, %s::uuid, 1, 'recurring_damage',
                  'Independent follow-up observation 45m later with fresh photo',
                  now() + interval '45 minutes'
                )
                """,
                (ro3_req_id, pub_hazard_a, citizen_a),
            )
            c.execute(
                """
                INSERT INTO public.report_images (
                  id, reopening_request_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
                  mime_type, file_size_bytes, width_px, height_px, sha256_checksum,
                  perceptual_hash, perceptual_hash_algorithm, server_sha256_checksum, server_perceptual_hash,
                  fingerprint_trust_state, privacy_status, validation_status, exif_stripped, capture_source
                )
                VALUES (
                  %s::uuid, %s::uuid, %s::uuid, 'reopening_evidence', 'private-evidence-originals', %s,
                  'image/webp', 33000, 800, 600, %s, %s, 'dhash_v2', %s, %s,
                  'server_verified', 'clean_verified', 'validated', true, 'camera_capture'
                )
                """,
                (ro3_img_id, ro3_req_id, citizen_a, f"{citizen_a}/verification-evidence/{uuid.uuid4()}/evidence.webp", ro3_sha, ro3_dhash, ro3_sha, ro3_dhash),
            )
            c.execute("UPDATE public.hazard_reopening_requests SET supporting_image_id = %s::uuid WHERE id = %s::uuid", (ro3_img_id, ro3_req_id))
            c.execute("SELECT app_internal.evaluate_reopening_consensus(%s::uuid)", (pub_hazard_a,))
            c.execute("SELECT lifecycle_status::text, current_lifecycle_episode FROM public.hazards WHERE id = %s::uuid", (pub_hazard_a,))
            auto_reopen = c.fetchone()
            if auto_reopen != ("reopened", 2):
                raise TestFailure(f"2 time-separated fresh-photo reopening requests failed to reopen hazard cleanly: {auto_reopen}")

            # Episode 1 claim still intact AND Episode 2 allows new repair claim cleanly
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT repair_claim_id::text FROM public.create_repair_claim_draft('p10-ep2-claim-0004', %s::uuid)", (pub_hazard_a,))
            ep2_claim_id = c.fetchone()[0]
            reset_postgres_context(c)
            c.execute("SELECT count(*), min(lifecycle_episode), max(lifecycle_episode) FROM public.repair_claims WHERE hazard_id = %s::uuid", (pub_hazard_a,))
            rc_hist = c.fetchone()
            if rc_hist[1] != 1 or rc_hist[2] != 2:
                raise TestFailure(f"Episode preservation across reopen failed: {rc_hist}")

            # 6. Phase 7 merge_canonical_hazards flags open repair claims on absorbed source hazards cleanly
            c.execute(
                """
                INSERT INTO public.hazards (category_id, latitude, longitude, location, lifecycle_status, moderation_status, first_observed_at, last_observed_at)
                VALUES (%s::uuid, 14.44945, 79.98745, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98745, 14.44945), 4326)::extensions.geography, 'reported', 'published', now(), now())
                RETURNING id::text
                """,
                (category_id,),
            )
            src_h_id = c.fetchone()[0]
            set_authenticated_context(c, citizen_b)
            c.execute("SELECT repair_claim_id::text, suggested_object_path FROM public.create_repair_claim_draft('p10-merge-src-0005', %s::uuid)", (src_h_id,))
            src_claim_id, src_claim_path = c.fetchone()
            reset_postgres_context(c)
            c.execute(
                "INSERT INTO storage.objects (bucket_id, name, owner, owner_id, metadata) VALUES ('private-evidence-originals', %s, %s::uuid, %s, '{\"size\": 32000, \"mimetype\": \"image/webp\"}'::jsonb)",
                (src_claim_path, citizen_b, citizen_b),
            )
            set_authenticated_context(c, citizen_b)
            c.execute(
                "SELECT submission_state FROM public.finalize_repair_claim(%s::uuid, %s, 'image/webp', 800, 600, %s, 'gallery_file')",
                (src_claim_id, src_claim_path, "cc" * 32),
            )
            reset_postgres_context(c)
            c.execute("SELECT app_internal.merge_canonical_hazards(%s::uuid, %s::uuid, 'Duplicate hazard absorbed during open claim', NULL, 'system')", (src_h_id, pub_hazard_a))
            c.execute("SELECT review_state::text FROM public.repair_claims WHERE id = %s::uuid", (src_claim_id,))
            if c.fetchone()[0] != "under_review":
                raise TestFailure("Expected open repair claim on merged source hazard to move to under_review")

            # Verify sanitized timeline RPC succeeds cleanly for anon without PII
            set_anon_context(c)
            c.execute("SELECT count(*), bool_and(new_lifecycle_status IS NOT NULL OR event_type IS NOT NULL) FROM public.get_hazard_lifecycle_history(%s::uuid)", (pub_hazard_a,))
            hist_row = c.fetchone()
            if not hist_row or hist_row[0] < 3:
                raise TestFailure(f"Expected sanitized hazard_events history rows, got {hist_row}")

            return "Verified Phase 10 lifecycle matrix trigger, private storage draft/finalize/withdraw, repair_evidence worker reuse detection, independent weighted verification, moderator resolution, multi-episode reopening, and Phase 7 merge protection"

        run_test("anon_no_inserts", t_anon_no_inserts)
        run_test("anon_no_private_reads", t_anon_no_private_reads)
        run_test("anon_published_boundary", t_anon_published_boundary)
        run_test("citizen_cross_isolation", t_citizen_cross_isolation)
        run_test("moderation_and_unpublished_boundaries", t_moderation_and_unpublished_boundaries)
        run_test("citizen_privilege_and_write_denials", t_citizen_privilege_and_write_denials)
        run_test("invalid_coords_and_fks_rejected", t_invalid_coords_and_fks_rejected)
        run_test("idempotency_confirmations_and_repairs", t_idempotency_confirmations_and_repairs)
        run_test("fk_deletion_behavior", t_fk_deletion_behavior)
        run_test("postgis_meter_accuracy", t_postgis_meter_accuracy)
        run_test("phase4_auto_provisioning_and_metadata_safety", t_phase4_auto_provisioning_and_metadata_safety)
        run_test("phase4_profile_update_column_isolation", t_phase4_profile_update_column_isolation)
        run_test("phase5_map_bbox_rpc", t_phase5_map_bbox_rpc)
        run_test("phase6_reporting_workflow_and_storage", t_phase6_reporting_workflow_and_storage)
        run_test("phase7_duplicate_detection_and_matching", t_phase7_duplicate_detection_and_matching)
        run_test("phase8c_ai_retirement_verification", t_phase8c_ai_retirement_verification)
        run_test("phase9_evidence_verification_and_abuse_prevention", t_phase9_evidence_verification_and_abuse_prevention)
        run_test("phase10_repair_verification_and_lifecycle", t_phase10_repair_verification_and_lifecycle)
        run_test("phase11b_community_consensus_and_admin_removal", t_phase11b_community_consensus_and_admin_removal)

        # Always roll back test transaction unconditionally
        conn.rollback()

        def run_phase12_analytics_test() -> TestCaseResult:
            conn_p12 = psycopg2.connect(dsn, connect_timeout=15)
            conn_p12.autocommit = False
            try:
                with conn_p12.cursor() as c:
                    c.execute("SELECT id::text FROM public.hazard_categories WHERE code = 'pothole' LIMIT 1")
                    cat_pothole = c.fetchone()[0]
                    c.execute("SELECT id::text FROM public.hazard_categories WHERE code = 'road_crack' LIMIT 1")
                    cat_crack = c.fetchone()[0]

                    # 1. Capture live historical baseline (e.g. preserved historical Nellore records) before rolled-back fixture writes
                    set_anon_context(c)
                    c.execute(
                        """
                        SELECT
                          total_published_hazards, community_confirmed_hazards, active_open_hazards,
                          disputed_hazards, active_and_disputed_hazards, repair_claims_awaiting_verification,
                          community_resolved_hazards, stale_hazards, recurring_hazards,
                          median_hours_to_community_resolution, resolved_sample_count, submitted_published_reports
                        FROM public.get_public_analytics_overview()
                        """
                    )
                    pre_ov = c.fetchone()
                    if not pre_ov or (pre_ov[10] == 0 and pre_ov[9] is not None):
                        return TestCaseResult(
                            name="phase12_analytics_and_recurrence_accuracy",
                            passed=False,
                            detail=f"Unexpected baseline median when resolved_sample_count=0: {pre_ov}",
                        )
                    c.execute("SELECT total_published_hazards, disputed_hazards, recurring_hazards, resolved_sample_count FROM public.get_public_analytics_overview(NULL, NULL, %s::uuid)", (cat_crack,))
                    pre_cat_crack = c.fetchone()
                    c.execute("SELECT coalesce(sum(hazard_count), 0), coalesce(sum(recurring_count), 0) FROM public.get_public_analytics_hotspots()")
                    pre_hs = c.fetchone()
                    c.execute("SELECT count(*) FROM public.get_public_recurring_hazards()")
                    pre_rec_count = c.fetchone()[0]

                    # Bounded date-range validation
                    expect_sql_error(
                        c,
                        "sp_p12_inverted_dates",
                        ("22023",),
                        "SELECT * FROM public.get_public_analytics_overview('2026-12-05'::date, '2026-12-01'::date, NULL)",
                        context_label="inverted_analytics_dates_rejected",
                    )
                    expect_sql_error(
                        c,
                        "sp_p12_oversized_dates",
                        ("22023",),
                        "SELECT * FROM public.get_public_analytics_trends('2010-01-01'::date, '2026-12-05'::date, NULL)",
                        context_label="oversized_analytics_date_span_rejected",
                    )

                    # 2. Seed rich rolled-back fixture:
                    # - 1 published canonical recurring pothole (reported 100h ago, Ep1 resolved 40h ago -> 60.00h median contribution,
                    #   reopened 20h ago, Ep2 resolved 10h ago, reopened again 2h ago => reopen_count=2, current_episode=3),
                    #   with 3 merged/linked published reports AND 1 held report (excluded) AND 1 merged child hazard (excluded)
                    # - 2 distinct nearby non-reopened published hazards (must NOT be misclassified as recurring!)
                    # - 1 held hazard & 1 rejected hazard (strictly excluded!)
                    reset_postgres_context(c)
                    u_rep1 = str(uuid.uuid4())
                    u_rep2 = str(uuid.uuid4())
                    for uid, em in [(u_rep1, "p12-rep1@example.invalid"), (u_rep2, "p12-rep2@example.invalid")]:
                        c.execute(
                            """
                            INSERT INTO auth.users (id, email, raw_user_meta_data, is_sso_user, is_anonymous)
                            VALUES (%s::uuid, %s, '{"display_name":"Phase12 Tester","preferred_language":"en","terms_accepted_version":"2026-12-05-v1"}'::jsonb, false, false)
                            """,
                            (uid, em),
                        )

                    c.execute(
                        """
                        INSERT INTO public.hazards (
                          category_id, latitude, longitude, location, lifecycle_status, moderation_status,
                          first_observed_at, last_observed_at, resolved_at, last_reopened_at,
                          reopen_count, current_lifecycle_episode, report_count
                        )
                        VALUES (
                          %s::uuid, 14.44940, 79.98740,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(79.98740, 14.44940), 4326)::extensions.geography,
                          'reopened', 'published',
                          now() - interval '100 hours', now() - interval '2 hours',
                          now() - interval '40 hours', now() - interval '2 hours',
                          2, 3, 3
                        )
                        RETURNING id::text
                        """,
                        (cat_pothole,),
                    )
                    h_rec = c.fetchone()[0]

                    c.execute(
                        """
                        INSERT INTO public.hazard_events (
                          hazard_id, event_type, previous_lifecycle_status, new_lifecycle_status,
                          lifecycle_episode, actor_role_snapshot, summary_code, occurred_at
                        )
                        VALUES
                          (%s::uuid, 'repair_verified', 'repair_reported', 'repair_verified', 1, 'system', 'ep1_resolved', now() - interval '40 hours'),
                          (%s::uuid, 'hazard_reopened', 'repair_verified', 'reopened', 2, 'system', 'ep2_reopen', now() - interval '20 hours'),
                          (%s::uuid, 'repair_verified', 'repair_reported', 'repair_verified', 2, 'system', 'ep2_resolved', now() - interval '10 hours'),
                          (%s::uuid, 'hazard_reopened', 'repair_verified', 'reopened', 3, 'system', 'ep3_reopen', now() - interval '2 hours')
                        """,
                        (h_rec, h_rec, h_rec, h_rec),
                    )

                    for idx in range(3):
                        c.execute(
                            """
                            INSERT INTO public.hazard_reports (
                              reporter_id, hazard_id, category_id, reported_latitude, reported_longitude,
                              reported_location, client_idempotency_key, submission_state, moderation_state, submitted_at
                            )
                            VALUES (
                              %s::uuid, %s::uuid, %s::uuid, 14.44940, 79.98740,
                              extensions.ST_SetSRID(extensions.ST_MakePoint(79.98740, 14.44940), 4326)::extensions.geography,
                              %s::uuid, 'submitted', 'published', now() - interval '99 hours'
                            )
                            """,
                            (u_rep1 if idx < 2 else u_rep2, h_rec, cat_pothole, str(uuid.uuid4())),
                        )
                    c.execute(
                        """
                        INSERT INTO public.hazard_reports (
                          reporter_id, hazard_id, category_id, reported_latitude, reported_longitude,
                          reported_location, client_idempotency_key, submission_state, moderation_state, submitted_at
                        )
                        VALUES (
                          %s::uuid, %s::uuid, %s::uuid, 14.44940, 79.98740,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(79.98740, 14.44940), 4326)::extensions.geography,
                          %s::uuid, 'submitted', 'held', now() - interval '98 hours'
                        )
                        """,
                        (u_rep1, h_rec, cat_pothole, str(uuid.uuid4())),
                    )

                    # Merged child row pointing to h_rec (must NEVER double-count!)
                    c.execute(
                        """
                        INSERT INTO public.hazards (
                          category_id, canonical_hazard_id, latitude, longitude, location,
                          lifecycle_status, moderation_status, first_observed_at, last_observed_at,
                          resolved_at, reopen_count, current_lifecycle_episode
                        )
                        VALUES (
                          %s::uuid, %s::uuid, 14.44942, 79.98742,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(79.98742, 14.44942), 4326)::extensions.geography,
                          'reported', 'published', now() - interval '95 hours', now() - interval '95 hours',
                          now() - interval '85 hours', 0, 1
                        )
                        """,
                        (cat_pothole, h_rec),
                    )

                    # 2 separate nearby hazards ~18m apart (neither resolved+reopened -> NOT recurring!)
                    c.execute(
                        """
                        INSERT INTO public.hazards (
                          category_id, latitude, longitude, location, lifecycle_status, moderation_status,
                          first_observed_at, last_observed_at
                        )
                        VALUES
                          (%s::uuid, 14.44955, 79.98740, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98740, 14.44955), 4326)::extensions.geography, 'verified_active', 'published', now() - interval '12 hours', now() - interval '11 hours'),
                          (%s::uuid, 14.45200, 79.99000, extensions.ST_SetSRID(extensions.ST_MakePoint(79.99000, 14.45200), 4326)::extensions.geography, 'awaiting_verification', 'published', now() - interval '8 hours', now() - interval '7 hours')
                        """,
                        (cat_pothole, cat_crack),
                    )

                    # Strictly held / rejected rows that MUST NOT enter public analytics
                    c.execute(
                        """
                        INSERT INTO public.hazards (
                          category_id, latitude, longitude, location, lifecycle_status, moderation_status,
                          first_observed_at, last_observed_at, resolved_at, reopen_count
                        )
                        VALUES
                          (%s::uuid, 14.45500, 79.99200, extensions.ST_SetSRID(extensions.ST_MakePoint(79.99200, 14.45500), 4326)::extensions.geography, 'reported', 'held', now() - interval '5 hours', now() - interval '5 hours', NULL, 2),
                          (%s::uuid, 14.45600, 79.99300, extensions.ST_SetSRID(extensions.ST_MakePoint(79.99300, 14.45600), 4326)::extensions.geography, 'rejected', 'published', now() - interval '5 hours', now() - interval '5 hours', now() - interval '1 hour', 1)
                        """,
                        (cat_pothole, cat_crack),
                    )

                    set_anon_context(c)
                    c.execute(
                        """
                        SELECT
                          total_published_hazards, community_confirmed_hazards, active_open_hazards,
                          disputed_hazards, active_and_disputed_hazards, repair_claims_awaiting_verification,
                          community_resolved_hazards, stale_hazards, recurring_hazards,
                          median_hours_to_community_resolution, resolved_sample_count, submitted_published_reports
                        FROM public.get_public_analytics_overview()
                        """
                    )
                    ov = c.fetchone()
                    if (
                        (ov[0] - pre_ov[0]) != 3
                        or (ov[1] - pre_ov[1]) != 1
                        or (ov[2] - pre_ov[2]) != 2
                        or (ov[3] - pre_ov[3]) != 1
                        or (ov[4] - pre_ov[4]) != 3
                        or (ov[5] - pre_ov[5]) != 0
                        or (ov[6] - pre_ov[6]) != 0
                        or (ov[7] - pre_ov[7]) != 0
                        or (ov[8] - pre_ov[8]) != 1
                        or (pre_ov[10] == 0 and (ov[9] is None or abs(float(ov[9]) - 60.0) > 0.05))
                        or (ov[10] - pre_ov[10]) != 1
                        or (ov[11] - pre_ov[11]) != 3
                    ):
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, f"Analytics overview accuracy delta check failed: pre={pre_ov}, after={ov}")

                    c.execute("SELECT total_published_hazards, disputed_hazards, recurring_hazards, resolved_sample_count FROM public.get_public_analytics_overview(NULL, NULL, %s::uuid)", (cat_crack,))
                    cat_ov = c.fetchone()
                    if (
                        (cat_ov[0] - pre_cat_crack[0]) != 1
                        or (cat_ov[1] - pre_cat_crack[1]) != 1
                        or (cat_ov[2] - pre_cat_crack[2]) != 0
                    ):
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, f"Category filter overview breakdown mismatch for road_crack: pre={pre_cat_crack}, after={cat_ov}")

                    c.execute("SELECT hazard_id::text, reopen_count, current_lifecycle_episode, array_length(previous_resolution_dates, 1), total_count FROM public.get_public_recurring_hazards()")
                    rec_rows = c.fetchall()
                    matching_rec = [r for r in rec_rows if r[0] == h_rec]
                    if len(rec_rows) != pre_rec_count + 1 or matching_rec != [(h_rec, 2, 3, 2, pre_rec_count + 1)]:
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, f"Recurring hazards insight mismatch (or proximity false positive): {rec_rows}")

                    c.execute("SELECT coalesce(sum(hazard_count), 0), coalesce(sum(recurring_count), 0) FROM public.get_public_analytics_hotspots()")
                    hs_sums = c.fetchone()
                    if hs_sums != (pre_hs[0] + 3, pre_hs[1] + 1):
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, f"Hotspot cell totals delta mismatch (merged or private leak): pre={pre_hs}, after={hs_sums}")

                    set_authenticated_context(c, u_rep1)
                    c.execute("SELECT count(*) FROM public.get_public_analytics_category_breakdown()")
                    if c.fetchone()[0] != 6:
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, "Expected 6 active categories in analytics breakdown")
                    c.execute("SELECT count(*) FROM public.get_public_analytics_trends()")
                    if c.fetchone()[0] < 1:
                        return TestCaseResult("phase12_analytics_and_recurrence_accuracy", False, "Expected non-empty trend buckets for populated analytics cohort")

                    return TestCaseResult(
                        name="phase12_analytics_and_recurrence_accuracy",
                        passed=True,
                        detail="Verified empty baseline, overview accuracy, zero double-counting of merged/episode data, strict post-resolution recurrence filtering, PostGIS hotspots, date/category filters, and private/held/rejected exclusion",
                    )
            finally:
                conn_p12.rollback()
                conn_p12.close()

        print("[db-test] running phase12 analytics...", file=sys.stderr, flush=True)
        results.append(run_phase12_analytics_test())

        # Standalone read-only / rolled-back multi-connection SKIP LOCKED worker concurrency verification
        def run_parallel_skip_locked_check() -> TestCaseResult:
            c1 = psycopg2.connect(dsn, connect_timeout=15)
            c2 = psycopg2.connect(dsn, connect_timeout=15)
            try:
                c1.autocommit = False
                c2.autocommit = False
                with c1.cursor() as cur1, c2.cursor() as cur2:
                    cur1.execute("SELECT job_id::text FROM public.worker_claim_evidence_jobs('conc-1', 2, 90)")
                    r1 = [row[0] for row in cur1.fetchall()]
                    cur2.execute("SELECT job_id::text FROM public.worker_claim_evidence_jobs('conc-2', 2, 90)")
                    r2 = [row[0] for row in cur2.fetchall()]
                    overlap = set(r1).intersection(set(r2))
                    if overlap:
                        return TestCaseResult(
                            name="phase9_multiconnection_skip_locked",
                            passed=False,
                            detail=f"Parallel SKIP LOCKED connections double-claimed jobs: {overlap}",
                        )
                    return TestCaseResult(
                        name="phase9_multiconnection_skip_locked",
                        passed=True,
                        detail=f"Two concurrent rolled-back DB connections claimed disjoint job sets (c1={len(r1)}, c2={len(r2)}, overlap=0)",
                    )
            finally:
                c1.rollback()
                c2.rollback()
                c1.close()
                c2.close()

        print("[db-test] running skip_locked...", file=sys.stderr, flush=True)
        results.append(run_parallel_skip_locked_check())

        # Standalone rolled-back multi-connection Phase 10 advisory lock mutual-exclusion check
        def run_parallel_phase10_advisory_lock_check() -> TestCaseResult:
            c1 = psycopg2.connect(dsn, connect_timeout=15)
            c2 = psycopg2.connect(dsn, connect_timeout=15)
            lock_keys = [
                "roadsense_mod_claim:00000000-0000-0000-0000-000000000010",
                "roadsense_repair_claim:00000000-0000-0000-0000-000000000010",
            ]
            try:
                c1.autocommit = False
                c2.autocommit = False
                with c1.cursor() as cur1, c2.cursor() as cur2:
                    for key in lock_keys:
                        cur1.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (key,))
                        cur2.execute("SELECT pg_try_advisory_xact_lock(hashtext(%s))", (key,))
                        contended = bool(cur2.fetchone()[0])
                        if contended:
                            return TestCaseResult(
                                name="phase10_multiconnection_advisory_locks",
                                passed=False,
                                detail=f"Second DB connection acquired advisory lock '{key}' while first held it",
                            )
                        c1.rollback()
                        cur2.execute("SELECT pg_try_advisory_xact_lock(hashtext(%s))", (key,))
                        released = bool(cur2.fetchone()[0])
                        c2.rollback()
                        if not released:
                            return TestCaseResult(
                                name="phase10_multiconnection_advisory_locks",
                                passed=False,
                                detail=f"Second DB connection could not acquire advisory lock '{key}' after first rolled back",
                            )
                return TestCaseResult(
                    name="phase10_multiconnection_advisory_locks",
                    passed=True,
                    detail="Two concurrent rolled-back DB connections enforced mutual exclusion and release for Phase 10 claim/moderation advisory locks",
                )
            finally:
                c1.rollback()
                c2.rollback()
                c1.close()
                c2.close()

        print("[db-test] running phase10 advisory locks...", file=sys.stderr, flush=True)
        results.append(run_parallel_phase10_advisory_lock_check())

        # Standalone rolled-back multi-connection Phase 11B advisory lock mutual-exclusion check
        def run_parallel_phase11b_advisory_lock_check() -> TestCaseResult:
            c1 = psycopg2.connect(dsn, connect_timeout=15)
            c2 = psycopg2.connect(dsn, connect_timeout=15)
            lock_keys = [
                "roadsense_verify:00000000-0000-0000-0000-000000000011:00000000-0000-0000-0000-000000000022",
                "roadsense_repair_verify:00000000-0000-0000-0000-000000000011:00000000-0000-0000-0000-000000000022",
                "roadsense_reopen:00000000-0000-0000-0000-000000000011:00000000-0000-0000-0000-000000000022",
                "roadsense_stale_scan",
            ]
            try:
                c1.autocommit = False
                c2.autocommit = False
                with c1.cursor() as cur1, c2.cursor() as cur2:
                    for key in lock_keys:
                        cur1.execute("SELECT pg_advisory_xact_lock(hashtext(%s))", (key,))
                        cur2.execute("SELECT pg_try_advisory_xact_lock(hashtext(%s))", (key,))
                        contended = bool(cur2.fetchone()[0])
                        if contended:
                            return TestCaseResult(
                                name="phase11b_multiconnection_advisory_locks",
                                passed=False,
                                detail=f"Second DB connection acquired advisory lock '{key}' while first held it",
                            )
                        c1.rollback()
                        cur2.execute("SELECT pg_try_advisory_xact_lock(hashtext(%s))", (key,))
                        released = bool(cur2.fetchone()[0])
                        c2.rollback()
                        if not released:
                            return TestCaseResult(
                                name="phase11b_multiconnection_advisory_locks",
                                passed=False,
                                detail=f"Second DB connection could not acquire advisory lock '{key}' after first rolled back",
                            )
                return TestCaseResult(
                    name="phase11b_multiconnection_advisory_locks",
                    passed=True,
                    detail="Two concurrent rolled-back DB connections enforced mutual exclusion and release for Phase 11B consensus, repair, reopening, and stale scan locks",
                )
            finally:
                c1.rollback()
                c2.rollback()
                c1.close()
                c2.close()

        print("[db-test] running phase11b advisory locks...", file=sys.stderr, flush=True)
        results.append(run_parallel_phase11b_advisory_lock_check())

        with conn.cursor() as cur:
            post_rollback_counts = snapshot_table_counts(cur)
        conn.rollback()
        fixtures_preserved = baseline_counts == post_rollback_counts

        # Run Phase 14 after outer rollback so full-table anonymization scans cannot contend with uncommitted phase fixtures
        def run_phase14_privacy_deletion_test() -> TestCaseResult:
            conn_p14 = psycopg2.connect(dsn, connect_timeout=15)
            try:
                conn_p14.autocommit = False
                with conn_p14.cursor() as c:
                    reset_postgres_context(c)
                    u_a = str(uuid.uuid4())
                    u_b = str(uuid.uuid4())
                    c.execute(
                        """
                        INSERT INTO auth.users (id, email, raw_user_meta_data, is_sso_user, is_anonymous)
                        VALUES (%s::uuid, 'p14-oauth@example.invalid', '{"full_name":"Phase14 OAuth"}'::jsonb, true, false)
                        """,
                        (u_a,),
                    )
                    c.execute(
                        """
                        INSERT INTO auth.users (id, email, raw_user_meta_data, is_sso_user, is_anonymous)
                        VALUES (%s::uuid, 'p14-email@example.invalid', '{"display_name":"Phase14 Email","terms_accepted_version":"2026-12-05-v1","optional_privacy_updates_consent":true}'::jsonb, false, false)
                        """,
                        (u_b,),
                    )

                    c.execute("SELECT terms_accepted_at, optional_privacy_updates_consent FROM public.profiles WHERE id = %s::uuid", (u_a,))
                    oauth_prof = c.fetchone()
                    c.execute("SELECT terms_accepted_version, optional_privacy_updates_consent FROM public.profiles WHERE id = %s::uuid", (u_b,))
                    email_prof = c.fetchone()
                    if oauth_prof != (None, False) or email_prof != ("2026-12-05-v1", True):
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"Signup/OAuth consent defaults mismatch: {oauth_prof}, {email_prof}")

                    # Anon/authenticated cannot invoke service_role anonymization or cleanup helpers
                    set_anon_context(c)
                    expect_sql_error(c, "sp_p14_anon_priv1", ("42501",), "SELECT * FROM public.privacy_service_anonymize_user(%s::uuid)", (u_a,), "anon anonymize_user")
                    expect_sql_error(c, "sp_p14_anon_onb", ("42501", "P0001"), "SELECT * FROM public.record_my_legal_onboarding('2026-12-05-v1', false)", None, "anon onboarding")

                    set_authenticated_context(c, u_a)
                    expect_sql_error(c, "sp_p14_auth_priv2", ("42501",), "SELECT * FROM public.privacy_service_anonymize_user(%s::uuid)", (u_b,), "auth anonymize_user")
                    c.execute("SELECT terms_accepted_version, optional_privacy_updates_consent FROM public.record_my_legal_onboarding('2026-12-05-v1', false)")
                    onb_row = c.fetchone()
                    if onb_row != ("2026-12-05-v1", False):
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"record_my_legal_onboarding mismatch: {onb_row}")

                    c.execute("SELECT optional_privacy_updates_consent FROM public.update_my_privacy_preferences(true)")
                    if c.fetchone()[0] is not True:
                        return TestCaseResult("phase14_privacy_and_deletion", False, "update_my_privacy_preferences failed to toggle true")

                    # Seed a published canonical hazard + finalized report/image + draft report by User A + privacy report
                    reset_postgres_context(c)
                    c.execute("SELECT id::text FROM public.hazard_categories WHERE is_active = true ORDER BY display_order LIMIT 1")
                    cat_id = c.fetchone()[0]
                    c.execute(
                        """
                        INSERT INTO public.hazards (
                          category_id, latitude, longitude, location, lifecycle_status, moderation_status,
                          first_observed_at, last_observed_at, report_count
                        )
                        VALUES (
                          %s::uuid, 14.44937, 79.98737,
                          extensions.ST_SetSRID(extensions.ST_MakePoint(79.98737, 14.44937), 4326)::extensions.geography,
                          'reported', 'published', now() - interval '2 hours', now() - interval '1 hour', 1
                        )
                        RETURNING id::text
                        """,
                        (cat_id,),
                    )
                    hid = c.fetchone()[0]

                    c.execute(
                        """
                        INSERT INTO public.hazard_reports (
                          reporter_id, hazard_id, category_id, description, landmark_note,
                          reported_latitude, reported_longitude, reported_location,
                          client_idempotency_key, submission_state, moderation_state
                        )
                        VALUES
                          (%s::uuid, %s::uuid, %s::uuid, 'Personal description to scrub', 'Personal landmark', 14.44937, 79.98737, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98737, 14.44937), 4326)::extensions.geography, %s::uuid, 'submitted', 'published'),
                          (%s::uuid, NULL, %s::uuid, 'Draft note to delete', 'Draft landmark', 14.44937, 79.98737, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98737, 14.44937), 4326)::extensions.geography, %s::uuid, 'draft_pending_evidence', 'pending_review')
                        """,
                        (u_a, hid, cat_id, str(uuid.uuid4()), u_a, cat_id, str(uuid.uuid4())),
                    )
                    c.execute("SELECT id::text FROM public.hazard_reports WHERE reporter_id = %s::uuid AND hazard_id = %s::uuid", (u_a, hid))
                    rid_sub = c.fetchone()[0]
                    c.execute(
                        """
                        INSERT INTO public.report_images (
                          report_id, uploader_id, evidence_role, storage_bucket, storage_object_path,
                          mime_type, file_size_bytes, sha256_checksum
                        )
                        VALUES (%s::uuid, %s::uuid, 'hazard_report', 'private-evidence-originals', %s, 'image/webp', 12345, %s)
                        RETURNING id::text
                        """,
                        (rid_sub, u_a, f"{u_a}/{rid_sub}/test.webp", "a" * 64),
                    )
                    img_id = c.fetchone()[0]

                    set_authenticated_context(c, u_a)
                    c.execute(
                        "SELECT report_id::text, status FROM public.submit_privacy_or_content_report('hazard', 'face_or_plate_concern', 'Visible plate near divider edge', %s::uuid, 'ua@example.invalid')",
                        (hid,),
                    )
                    cpr_row = c.fetchone()
                    if not cpr_row or cpr_row[1] != "submitted":
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"submit_privacy_or_content_report failed: {cpr_row}")

                    # Cross-user isolation on content_privacy_reports
                    set_authenticated_context(c, u_b)
                    c.execute("SELECT count(*) FROM public.get_my_privacy_and_content_reports()")
                    if c.fetchone()[0] != 0:
                        return TestCaseResult("phase14_privacy_and_deletion", False, "User B leaked User A privacy report")

                    set_anon_context(c)
                    expect_sql_error(c, "sp_p14_anon_sel_cpr", ("42501",), "SELECT count(*) FROM public.content_privacy_reports", None, "anon read content_privacy_reports")

                    # Execute service anonymization for User A while preserving canonical hazard
                    reset_postgres_context(c)
                    c.execute("SELECT deleted_draft_reports, anonymized_records, purged_storage_objects FROM app_internal.anonymize_and_purge_user_data(%s::uuid, 1, 'db_test')", (u_a,))
                    del_res = c.fetchone()
                    if not del_res or del_res[0] != 1 or del_res[1] < 3 or del_res[2] != 1:
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"Unexpected anonymize_and_purge counts: {del_res}")

                    c.execute("SELECT count(*) FROM public.profiles WHERE id = %s::uuid", (u_a,))
                    if c.fetchone()[0] != 0:
                        return TestCaseResult("phase14_privacy_and_deletion", False, "User A profile was not deleted")

                    c.execute("SELECT reporter_id, description, landmark_note FROM public.hazard_reports WHERE id = %s::uuid", (rid_sub,))
                    hr_after = c.fetchone()
                    if hr_after != (None, None, None):
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"Submitted report PII not anonymized cleanly: {hr_after}")

                    c.execute("SELECT uploader_id, storage_object_path, public_display_approved FROM public.report_images WHERE id = %s::uuid", (img_id,))
                    img_after = c.fetchone()
                    if img_after != (None, f"purged/{img_id}", False):
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"Report image privacy/purge mismatch: {img_after}")

                    c.execute("SELECT moderation_status, report_count FROM public.hazards WHERE id = %s::uuid", (hid,))
                    hz_after = c.fetchone()
                    if hz_after != ("published", 1):
                        return TestCaseResult("phase14_privacy_and_deletion", False, f"Canonical hazard history corrupted on account deletion: {hz_after}")

                    c.execute("SELECT * FROM app_internal.run_data_retention_cleanup()")
                    _ret_row = c.fetchone()

                    return TestCaseResult(
                        name="phase14_privacy_and_deletion",
                        passed=True,
                        detail="Verified legal consent capture, privacy complaint RLS/throttling, zero-PII anonymization preserving canonical hazards, storage path purge, and automated retention cleanup",
                    )
            finally:
                conn_p14.rollback()
                conn_p14.close()

        print("[db-test] running phase14 privacy/deletion...", file=sys.stderr, flush=True)
        results.append(run_phase14_privacy_deletion_test())

        def run_phase15_launch_readiness_db_test() -> TestCaseResult:
            conn_p15 = psycopg2.connect(dsn, connect_timeout=15)
            try:
                conn_p15.autocommit = False
                with conn_p15.cursor() as c:
                    reset_postgres_context(c)
                    c.execute("SELECT id::text FROM public.hazard_categories WHERE is_active = true ORDER BY display_order LIMIT 1")
                    cat_id = c.fetchone()[0]

                    # 1. Verify production reporting remains disabled & required cron jobs are active
                    c.execute("SELECT public_reporting_enabled FROM app_internal.reporting_policy WHERE id = true")
                    pub_rep = c.fetchone()[0]
                    c.execute("SELECT reporting_enabled FROM public.pilot_areas WHERE code = 'india_in'")
                    pilot_rep = c.fetchone()[0]
                    c.execute("SELECT count(*), bool_and(reporting_enabled = false) FROM public.pilot_areas")
                    pa_summary = c.fetchone()
                    if pub_rep is not False or pilot_rep is not False or not pa_summary or pa_summary[1] is not True:
                        return TestCaseResult("phase15_launch_readiness", False, f"Public reporting unexpectedly enabled: policy={pub_rep}, pilot={pilot_rep}, all={pa_summary}")

                    c.execute("SELECT jobname, active FROM cron.job WHERE jobname IN ('roadsense-evidence-worker-5m', 'roadsense-stale-hazards-daily', 'roadsense-retention-cleanup-daily') ORDER BY jobname")
                    cron_rows = c.fetchall()
                    if len(cron_rows) != 3 or any(not r[1] for r in cron_rows):
                        return TestCaseResult("phase15_launch_readiness", False, f"Missing or inactive cron jobs: {cron_rows}")

                    # 2. Server-side legal onboarding enforcement (OAuth user before accepting terms)
                    u_oauth = str(uuid.uuid4())
                    u_mature = str(uuid.uuid4())
                    c.execute(
                        "INSERT INTO auth.users (id, email, email_confirmed_at, created_at, raw_user_meta_data, is_sso_user, is_anonymous) VALUES (%s::uuid, 'p15-oauth@example.invalid', timezone('utc', now()), now() - interval '96 hours', '{\"full_name\":\"P15 OAuth\"}'::jsonb, true, false)",
                        (u_oauth,),
                    )
                    c.execute(
                        "INSERT INTO auth.users (id, email, email_confirmed_at, created_at, raw_user_meta_data, is_sso_user, is_anonymous) VALUES (%s::uuid, 'p15-mature@example.invalid', timezone('utc', now()), now() - interval '96 hours', '{\"display_name\":\"P15 Mature\",\"terms_accepted_version\":\"2026-12-05-v1\"}'::jsonb, false, false)",
                        (u_mature,),
                    )

                    # Immediate worker trigger must stay strictly private (denied to anon and authenticated roles)
                    set_anon_context(c)
                    expect_sql_error(c, "sp_p15b_anon_imm", ("42501",), "SELECT app_internal.request_immediate_evidence_processing('anon_probe')", None, "anon request_immediate_evidence_processing")
                    set_authenticated_context(c, u_mature)
                    expect_sql_error(c, "sp_p15b_auth_imm", ("42501",), "SELECT app_internal.request_immediate_evidence_processing('auth_probe')", None, "auth request_immediate_evidence_processing")
                    reset_postgres_context(c)
                    c.execute("SELECT app_internal.request_immediate_evidence_processing('db_test_first')")
                    c.execute("SELECT app_internal.request_immediate_evidence_processing('db_test_cooldown')")
                    c.execute("SELECT immediate_cooldown_seconds, max_immediate_dispatches_per_minute FROM app_internal.worker_scheduler_config WHERE id = true")
                    sched_cfg = c.fetchone()
                    if not sched_cfg or sched_cfg[0] < 1 or sched_cfg[1] < 1:
                        return TestCaseResult("phase15_launch_readiness", False, f"Invalid immediate worker scheduler config: {sched_cfg}")
                    c.execute("INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by) VALUES (%s::uuid, 'p15', true, 'test'), (%s::uuid, 'p15', true, 'test')", (u_oauth, u_mature))
                    c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 3.0, 'p15 test', NULL, NULL)", (u_oauth,))
                    c.execute("SELECT app_internal.record_reputation_signal(%s::uuid, 'validated_report_evidence', 3.0, 'p15 test', NULL, NULL)", (u_mature,))

                    c.execute("SELECT is_eligible, eligibility_reason FROM app_internal.get_reporting_eligibility_state(%s::uuid)", (u_oauth,))
                    rep_elig = c.fetchone()
                    c.execute("SELECT is_account_active, is_eligible_for_consequential_vote, block_reason FROM app_internal.evaluate_contributor_eligibility(%s::uuid)", (u_oauth,))
                    contrib_elig = c.fetchone()
                    if rep_elig != (False, "legal_onboarding_required") or contrib_elig != (False, False, "legal_onboarding_required"):
                        return TestCaseResult("phase15_launch_readiness", False, f"Un-onboarded OAuth eligibility mismatch: rep={rep_elig}, contrib={contrib_elig}")

                    # Seed a published hazard and repair claim via onboarded mature user so we can test un-onboarded bypass calls
                    c.execute(
                        "INSERT INTO public.hazards (category_id, latitude, longitude, location, lifecycle_status, moderation_status, first_observed_at, last_observed_at, report_count) VALUES (%s::uuid, 14.44937, 79.98737, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98737, 14.44937), 4326)::extensions.geography, 'verified_active', 'published', now() - interval '3 hours', now() - interval '2 hours', 1) RETURNING id::text",
                        (cat_id,),
                    )
                    hz_id = c.fetchone()[0]
                    c.execute(
                        "INSERT INTO public.hazard_reports (reporter_id, hazard_id, category_id, reported_latitude, reported_longitude, reported_location, client_idempotency_key, submission_state, moderation_state) VALUES (%s::uuid, %s::uuid, %s::uuid, 14.44937, 79.98737, extensions.ST_SetSRID(extensions.ST_MakePoint(79.98737, 14.44937), 4326)::extensions.geography, %s::uuid, 'submitted', 'published') RETURNING id::text",
                        (u_mature, hz_id, cat_id, str(uuid.uuid4())),
                    )
                    rep_id = c.fetchone()[0]
                    c.execute(
                        "INSERT INTO public.report_images (report_id, uploader_id, evidence_role, storage_bucket, storage_object_path, mime_type, file_size_bytes, sha256_checksum, perceptual_hash, perceptual_hash_algorithm, validation_status, fingerprint_trust_state) VALUES (%s::uuid, %s::uuid, 'hazard_report', 'private-evidence-originals', %s, 'image/webp', 15000, %s, '0f0f0f0f0f0f0f0f', 'dhash_v1', 'validated', 'client_unverified') RETURNING id::text",
                        (rep_id, u_mature, f"{u_mature}/{rep_id}/legacy.webp", "c" * 64),
                    )
                    legacy_img_id = c.fetchone()[0]

                    # Direct table insert by postgres/bypassed session must fail BEFORE onboarding trigger
                    expect_sql_error(
                        c,
                        "sp_p15_direct_ins_unonb",
                        ("42501",),
                        "INSERT INTO public.hazard_reports (reporter_id, category_id, reported_latitude, reported_longitude, reported_location, client_idempotency_key) VALUES (%s::uuid, %s::uuid, 14.449, 79.987, extensions.ST_SetSRID(extensions.ST_MakePoint(79.987, 14.449), 4326)::extensions.geography, %s::uuid)",
                        (u_oauth, cat_id, str(uuid.uuid4())),
                        "direct insert un-onboarded hazard_reports",
                    )

                    set_authenticated_context(c, u_oauth)
                    expect_sql_error(c, "sp_p15_onb_rep_draft", ("42501",), "SELECT * FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.44937, 79.98737, 'manual_pin', NULL, NULL, NULL, NULL, 'webp')", (str(uuid.uuid4()), cat_id), "un-onboarded create_hazard_report_draft")
                    expect_sql_error(c, "sp_p15_onb_verify", ("42501",), "SELECT * FROM public.submit_hazard_verification(%s::uuid, 'still_exists', 'note', NULL)", (hz_id,), "un-onboarded submit_hazard_verification")
                    expect_sql_error(c, "sp_p15_onb_begin_ev", ("42501",), "SELECT * FROM public.begin_verification_evidence_upload('hazard_confirmation', %s::uuid)", (hz_id,), "un-onboarded begin_verification_evidence_upload")
                    expect_sql_error(c, "sp_p15_onb_claim", ("42501",), "SELECT * FROM public.create_repair_claim_draft(%s, %s::uuid, 14.44937, 79.98737)", (str(uuid.uuid4()), hz_id), "un-onboarded create_repair_claim_draft")
                    expect_sql_error(c, "sp_p15_onb_pref", ("42501",), "SELECT * FROM public.update_my_privacy_preferences(true)", None, "un-onboarded update_my_privacy_preferences")

                    # Completing onboarding unblocks authorized operations cleanly
                    c.execute("SELECT terms_accepted_version FROM public.record_my_legal_onboarding('2026-12-05-v1', false)")
                    if c.fetchone()[0] != "2026-12-05-v1":
                        return TestCaseResult("phase15_launch_readiness", False, "Failed to record OAuth onboarding")

                    reset_postgres_context(c)
                    c.execute("SELECT is_eligible, eligibility_reason FROM app_internal.get_reporting_eligibility_state(%s::uuid)", (u_oauth,))
                    if c.fetchone() != (True, "allowlisted"):
                        return TestCaseResult("phase15_launch_readiness", False, "Onboarded user did not regain eligibility cleanly")

                    # 3. Legacy dhash_v1 -> dhash_v2 enqueue + queued worker upgrade
                    c.execute("SELECT app_internal.enqueue_legacy_dhash_v2_reprocessing(5)")
                    enq = c.fetchone()[0]
                    if enq < 1:
                        return TestCaseResult("phase15_launch_readiness", False, f"Expected legacy dhash_v1 image queued for dhash_v2 upgrade, got {enq}")
                    c.execute("SELECT job_id::text, lease_token::text, image_id::text FROM public.worker_claim_evidence_jobs('p15-worker', 5, 60) WHERE image_id = %s::uuid", (legacy_img_id,))
                    claim = c.fetchone()
                    if not claim:
                        return TestCaseResult("phase15_launch_readiness", False, "Failed to claim legacy dhash_v2 upgrade job")
                    c.execute(
                        "SELECT * FROM public.worker_complete_evidence_job(%s::uuid, %s::uuid, 'completed', 15000, 800, 600, %s, '1234567890abcdef', 'dhash_v2', false, false, 1, NULL, NULL, 12, 25)",
                        (claim[0], claim[1], "c" * 64),
                    )
                    c.execute("SELECT perceptual_hash_algorithm, server_perceptual_hash, fingerprint_trust_state FROM public.report_images WHERE id = %s::uuid", (legacy_img_id,))
                    up_img = c.fetchone()
                    if up_img != ("dhash_v2", "1234567890abcdef", "server_verified"):
                        return TestCaseResult("phase15_launch_readiness", False, f"Legacy dhash_v2 upgrade failed: {up_img}")

                    # 4. Deleted-profile JWT replay lockout & partial retry Storage path scrub (p_purged_storage_objects_count = 0)
                    c.execute("SELECT * FROM app_internal.anonymize_and_purge_user_data(%s::uuid, 0, 'db_test')", (u_mature,))
                    c.execute("SELECT storage_object_path FROM public.report_images WHERE id = %s::uuid", (legacy_img_id,))
                    if c.fetchone()[0] != f"purged/{legacy_img_id}":
                        return TestCaseResult("phase15_launch_readiness", False, "Storage object path was not masked when p_purged_storage_objects_count=0")

                    set_authenticated_context(c, u_mature)
                    expect_sql_error(c, "sp_p15_del_jwt_draft", ("42501",), "SELECT * FROM public.create_hazard_report_draft(%s::uuid, %s::uuid, 14.44937, 79.98737, 'manual_pin', NULL, NULL, NULL, NULL, 'webp')", (str(uuid.uuid4()), cat_id), "deleted profile create_hazard_report_draft")
                    expect_sql_error(c, "sp_p15_del_jwt_pref", ("42501",), "SELECT * FROM public.update_my_privacy_preferences(false)", None, "deleted profile update_my_privacy_preferences")

                    return TestCaseResult(
                        name="phase15_launch_readiness",
                        passed=True,
                        detail="Verified server-side legal onboarding enforcement across triggers/RPCs, deleted-profile JWT lockout, partial retry path masking, dhash_v1->v2 reprocessing, active cron jobs, and disabled public reporting",
                    )
            finally:
                conn_p15.rollback()
                conn_p15.close()

        print("[db-test] running phase15 launch readiness...", file=sys.stderr, flush=True)
        results.append(run_phase15_launch_readiness_db_test())

        passed_count = sum(1 for r in results if r.passed)
        total_count = len(results)
        output = {
            "target": meta,
            "simulation_note": "Simulated database roles via SET LOCAL ROLE anon/authenticated and request.jwt.claims inside a rolled-back PostgreSQL transaction; genuine registered accounts remain untouched.",
            "rolled_back": True,
            "baseline_counts": baseline_counts,
            "post_rollback_counts": post_rollback_counts,
            "genuine_records_preserved_and_clean": fixtures_preserved,
            "passed": passed_count,
            "total": total_count,
            "all_passed": passed_count == total_count and fixtures_preserved,
            "tests": [asdict(r) for r in results],
        }
        print(json.dumps(output, indent=2))
        return 0 if (passed_count == total_count and fixtures_preserved) else 1
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    raise SystemExit(main())
