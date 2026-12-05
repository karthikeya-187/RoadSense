"""Operator CLI for managing Phase 6 reporting allowlist and stale drafts.

Requires ignored .env.database.local credentials and operates strictly on the
configured RoadSense Supabase Postgres database. Never stores credentials or
tester emails in source control.
"""

from __future__ import annotations

import argparse
import json
import sys

import psycopg2

from _env import load_database_url, sanitized_target_metadata


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Manage RoadSense pilot reporting allowlist and expired draft records"
    )
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Show reporting policy and count of active allowlisted testers")

    grant_p = sub.add_parser("grant", help="Allowlist an existing Supabase auth user by UUID or email")
    grant_group = grant_p.add_mutually_exclusive_group(required=True)
    grant_group.add_argument("--user-id", help="Auth user UUID")
    grant_group.add_argument("--email", help="Auth user email address")
    grant_p.add_argument("--note", default="pilot_tester", help="Short operator note")

    revoke_p = sub.add_parser("revoke", help="Disable reporting allowlist entry by UUID or email")
    revoke_group = revoke_p.add_mutually_exclusive_group(required=True)
    revoke_group.add_argument("--user-id", help="Auth user UUID")
    revoke_group.add_argument("--email", help="Auth user email address")

    cleanup_p = sub.add_parser(
        "cleanup-expired-drafts",
        help="Withdraw expired unfinalized draft_pending_evidence rows and report orphaned storage keys",
    )
    cleanup_p.add_argument("--limit", type=int, default=100, help="Maximum drafts to process (1-1000)")

    args = parser.parse_args()
    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)

    conn = psycopg2.connect(dsn, connect_timeout=15)
    try:
        with conn.cursor() as cur:
            if args.command == "status":
                cur.execute(
                    """
                    SELECT
                      rp.pilot_area_code,
                      pa.reporting_enabled AS pilot_area_reporting_enabled,
                      rp.public_reporting_enabled,
                      rp.max_reports_per_hour,
                      rp.max_reports_per_day,
                      rp.max_active_drafts,
                      rp.max_image_bytes,
                      (SELECT count(*) FROM app_internal.reporting_allowlist WHERE is_active = true) AS active_allowlist_count
                    FROM app_internal.reporting_policy rp
                    JOIN public.pilot_areas pa ON pa.code = rp.pilot_area_code
                    WHERE rp.id = true
                    """
                )
                row = cur.fetchone()
                cols = [d[0] for d in cur.description]
                print(json.dumps({"target": meta, "policy": dict(zip(cols, row)) if row else None}, indent=2))
                return 0

            if args.command == "grant":
                if args.email:
                    cur.execute("SELECT id::text FROM auth.users WHERE lower(email) = lower(%s)", (args.email.strip(),))
                    found = cur.fetchone()
                    if not found:
                        print(f"No auth.users account found for {args.email}", file=sys.stderr)
                        return 1
                    user_id = found[0]
                else:
                    user_id = args.user_id

                cur.execute(
                    """
                    INSERT INTO app_internal.reporting_allowlist (user_id, note, is_active, created_by)
                    VALUES (%s::uuid, %s, true, 'operator_cli')
                    ON CONFLICT (user_id) DO UPDATE
                    SET
                      note = EXCLUDED.note,
                      is_active = true
                    """,
                    (user_id, args.note.strip() or "pilot_tester"),
                )
                conn.commit()
                print(json.dumps({"target": meta, "granted_user_id": user_id, "active": True}, indent=2))
                return 0

            if args.command == "revoke":
                if args.email:
                    cur.execute("SELECT id::text FROM auth.users WHERE lower(email) = lower(%s)", (args.email.strip(),))
                    found = cur.fetchone()
                    if not found:
                        print(f"No auth.users account found for {args.email}", file=sys.stderr)
                        return 1
                    user_id = found[0]
                else:
                    user_id = args.user_id

                cur.execute(
                    """
                    UPDATE app_internal.reporting_allowlist
                    SET is_active = false
                    WHERE user_id = %s::uuid
                    """,
                    (user_id,),
                )
                conn.commit()
                print(json.dumps({"target": meta, "revoked_user_id": user_id, "active": False}, indent=2))
                return 0

            if args.command == "cleanup-expired-drafts":
                cur.execute(
                    "SELECT report_id::text, storage_bucket, storage_object_path FROM app_internal.cleanup_expired_report_drafts(%s)",
                    (args.limit,),
                )
                rows = [
                    {"report_id": r[0], "storage_bucket": r[1], "storage_object_path": r[2]}
                    for r in cur.fetchall()
                ]
                conn.commit()
                print(json.dumps({"target": meta, "withdrawn_drafts": rows}, indent=2))
                return 0
    finally:
        conn.close()

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
