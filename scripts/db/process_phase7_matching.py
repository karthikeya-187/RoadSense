"""Idempotent Phase 7 duplicate-matching processor and optional storage hash verifier.

Supports:
  - status: summarize report matching states and private vs public hazard counts
  - backfill-pending: safely evaluate existing finalized reports in Postgres without
    fabricating server-verified trust on client-supplied fingerprints
  - verify-storage: download stored binaries using an explicit operator-supplied
    service_role environment variable, compute authoritative SHA-256 + 64-bit
    dHash (dhash_v2 via Pillow EXIF-oriented area averaging), record trust verification, and re-evaluate matching.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import sys
import urllib.parse
import urllib.request
from typing import Any

import psycopg2
from PIL import Image, ImageOps

from _env import load_database_url, sanitized_target_metadata

DHASH_WIDTH = 9
DHASH_HEIGHT = 8


def compute_dhash_v2_from_bytes(image_bytes: bytes) -> str:
    """Compute EXIF-normalized single-pass 9x8 area BT.601 dHash (dhash_v2, 16 hex chars).

    Matches browser `downsampleAreaRgbaTo9x8` and hosted Edge `downsampleAreaRgba` bit-for-bit.
    """
    with Image.open(io.BytesIO(image_bytes)) as img0:
        img = ImageOps.exif_transpose(img0).convert("RGBA")
        w, h = img.size
        raw = img.tobytes()

    luma: list[list[float]] = [[0.0] * DHASH_WIDTH for _ in range(DHASH_HEIGHT)]
    for oy in range(DHASH_HEIGHT):
        y0 = (oy * h) // DHASH_HEIGHT
        y1 = max(y0 + 1, ((oy + 1) * h) // DHASH_HEIGHT)
        for ox in range(DHASH_WIDTH):
            x0 = (ox * w) // DHASH_WIDTH
            x1 = max(x0 + 1, ((ox + 1) * w) // DHASH_WIDTH)
            sr = sg = sb = cnt = 0
            for y in range(y0, y1):
                row_base = y * w * 4
                for x in range(x0, x1):
                    idx = row_base + x * 4
                    sr += raw[idx]
                    sg += raw[idx + 1]
                    sb += raw[idx + 2]
                    cnt += 1
            rq = (2 * sr + cnt) // (2 * cnt)
            gq = (2 * sg + cnt) // (2 * cnt)
            bq = (2 * sb + cnt) // (2 * cnt)
            luma[oy][ox] = 0.299 * rq + 0.587 * gq + 0.114 * bq

    hex_bytes: list[str] = []
    for row in range(DHASH_HEIGHT):
        byte_val = 0
        for col in range(8):
            byte_val = (byte_val << 1) | (1 if luma[row][col] < luma[row][col + 1] else 0)
        hex_bytes.append(f"{byte_val:02x}")
    return "".join(hex_bytes)


def compute_dhash_v1_from_bytes(image_bytes: bytes) -> str:
    """Legacy Phase 7 bilinear dhash_v1 calculation retained only for backward diagnostics."""
    with Image.open(io.BytesIO(image_bytes)) as img:
        gray = img.convert("L").resize((DHASH_WIDTH, DHASH_HEIGHT), Image.Resampling.BILINEAR)
        pixels = list(gray.getdata())

    hex_bytes: list[str] = []
    for row in range(DHASH_HEIGHT):
        byte_val = 0
        row_offset = row * DHASH_WIDTH
        for col in range(8):
            left = pixels[row_offset + col]
            right = pixels[row_offset + col + 1]
            byte_val = (byte_val << 1) | (1 if left < right else 0)
        hex_bytes.append(f"{byte_val:02x}")
    return "".join(hex_bytes)


def download_private_storage_object(
    project_url: str,
    service_role_key: str,
    bucket: str,
    object_path: str,
) -> bytes:
    encoded_path = "/".join(urllib.parse.quote(seg, safe="") for seg in object_path.split("/"))
    url = f"{project_url.rstrip('/')}/storage/v1/object/{urllib.parse.quote(bucket, safe='')}/{encoded_path}"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {service_role_key}",
            "apikey": service_role_key,
        },
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return resp.read()


def main() -> int:
    parser = argparse.ArgumentParser(description="RoadSense Phase 7 matching backfill & storage verification")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Inspect Phase 7 matching & candidate status counts")

    backfill_p = sub.add_parser(
        "backfill-pending",
        help="Idempotently run evaluate_report_duplicate_matching on pending/failed finalized reports",
    )
    backfill_p.add_argument("--limit", type=int, default=50, help="Maximum reports to evaluate per run")
    backfill_p.add_argument("--report-id", help="Evaluate one specific report UUID")

    verify_p = sub.add_parser(
        "verify-storage",
        help="Download private storage bytes and record authoritative SHA-256 + dhash_v2",
    )
    verify_p.add_argument(
        "--service-role-env",
        default="SUPABASE_SERVICE_ROLE_KEY",
        help="Environment variable name holding service_role key for Storage retrieval",
    )
    verify_p.add_argument("--limit", type=int, default=20, help="Maximum pending images to verify")
    verify_p.add_argument("--report-id", help="Verify one specific report UUID")

    args = parser.parse_args()
    dsn = load_database_url()
    meta = sanitized_target_metadata(dsn)

    conn = psycopg2.connect(dsn, connect_timeout=15)
    conn.autocommit = False
    try:
        with conn.cursor() as cur:
            if args.command == "status":
                cur.execute(
                    """
                    SELECT matching_status, count(*)::int
                    FROM public.hazard_reports
                    WHERE submission_state = 'submitted'
                    GROUP BY matching_status
                    ORDER BY matching_status
                    """
                )
                report_counts = {r[0]: r[1] for r in cur.fetchall()}

                cur.execute(
                    """
                    SELECT fingerprint_trust_state, count(*)::int
                    FROM public.report_images
                    GROUP BY fingerprint_trust_state
                    ORDER BY fingerprint_trust_state
                    """
                )
                image_trust = {r[0]: r[1] for r in cur.fetchall()}

                cur.execute(
                    """
                    SELECT moderation_status::text, count(*)::int
                    FROM public.hazards
                    GROUP BY moderation_status
                    ORDER BY moderation_status::text
                    """
                )
                hazards_by_mod = {r[0]: r[1] for r in cur.fetchall()}

                conn.rollback()
                print(
                    json.dumps(
                        {
                            "target": meta,
                            "submitted_reports_by_matching_status": report_counts,
                            "images_by_fingerprint_trust": image_trust,
                            "hazards_by_moderation_status": hazards_by_mod,
                        },
                        indent=2,
                    )
                )
                return 0

            if args.command == "backfill-pending":
                if args.report_id:
                    cur.execute(
                        """
                        SELECT id::text
                        FROM public.hazard_reports
                        WHERE id = %s::uuid
                          AND submission_state = 'submitted'
                        """,
                        (args.report_id,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT id::text
                        FROM public.hazard_reports
                        WHERE submission_state = 'submitted'
                          AND matching_status IN ('pending_evaluation', 'matching_failed')
                        ORDER BY submitted_at ASC NULLS LAST, created_at ASC
                        LIMIT %s
                        """,
                        (max(1, min(args.limit, 500)),),
                    )
                targets = [r[0] for r in cur.fetchall()]
                outcomes: list[dict[str, Any]] = []

                for rid in targets:
                    cur.execute(
                        """
                        SELECT report_id::text, matching_status, decision, assigned_hazard_id::text, evaluation_run_id::text
                        FROM app_internal.evaluate_report_duplicate_matching(%s::uuid)
                        """,
                        (rid,),
                    )
                    res = cur.fetchone()
                    if res:
                        outcomes.append(
                            {
                                "report_id": res[0],
                                "matching_status": res[1],
                                "decision": res[2],
                                "assigned_hazard_id": res[3],
                                "evaluation_run_id": res[4],
                            }
                        )
                conn.commit()
                print(json.dumps({"target": meta, "processed_count": len(outcomes), "outcomes": outcomes}, indent=2))
                return 0

            if args.command == "verify-storage":
                service_key = os.environ.get(args.service_role_env, "").strip()
                if not service_key:
                    print(
                        f"Missing non-empty service role key in environment variable {args.service_role_env}. "
                        "Run backfill-pending instead if operating in DB-only mode.",
                        file=sys.stderr,
                    )
                    return 2

                if args.report_id:
                    cur.execute(
                        """
                        SELECT ri.report_id::text, ri.storage_bucket, ri.storage_object_path
                        FROM public.report_images ri
                        JOIN public.hazard_reports hr ON hr.id = ri.report_id
                        WHERE ri.report_id = %s::uuid
                          AND ri.evidence_role = 'hazard_report'
                          AND hr.submission_state = 'submitted'
                        """,
                        (args.report_id,),
                    )
                else:
                    cur.execute(
                        """
                        SELECT ri.report_id::text, ri.storage_bucket, ri.storage_object_path
                        FROM public.report_images ri
                        JOIN public.hazard_reports hr ON hr.id = ri.report_id
                        WHERE ri.evidence_role = 'hazard_report'
                          AND hr.submission_state = 'submitted'
                          AND ri.fingerprint_trust_state = 'client_unverified'
                        ORDER BY hr.submitted_at ASC NULLS LAST
                        LIMIT %s
                        """,
                        (max(1, min(args.limit, 100)),),
                    )
                pending_rows = cur.fetchall()
                verified: list[dict[str, Any]] = []
                for rid, bucket, obj_path in pending_rows:
                    raw = download_private_storage_object(
                        meta["project_url"], service_key, bucket, obj_path
                    )
                    srv_sha = hashlib.sha256(raw).hexdigest()
                    srv_dhash = compute_dhash_v2_from_bytes(raw)
                    cur.execute(
                        """
                        SELECT report_id::text, fingerprint_trust_state, matching_status, decision, assigned_hazard_id::text
                        FROM app_internal.record_server_verified_fingerprints(%s::uuid, %s, %s, true, 'dhash_v2')
                        """,
                        (rid, srv_sha, srv_dhash),
                    )
                    out = cur.fetchone()
                    if out:
                        verified.append(
                            {
                                "report_id": out[0],
                                "fingerprint_trust_state": out[1],
                                "matching_status": out[2],
                                "decision": out[3],
                                "assigned_hazard_id": out[4],
                            }
                        )
                conn.commit()
                print(json.dumps({"target": meta, "verified_count": len(verified), "results": verified}, indent=2))
                return 0
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

    return 1


if __name__ == "__main__":
    raise SystemExit(main())
