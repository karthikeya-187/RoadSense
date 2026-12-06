"""HTTP-level Supabase API security verification for RoadSense Phase 4.

Loads only public VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY from .env.local
and executes real HTTP requests against GoTrue, PostgREST, and Storage endpoints.
Does NOT create external email accounts automatically and distinguishes anonymous
HTTP verification from authenticated two-user HTTP checks requiring developer-authorized
test sessions.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Dict, List, Tuple

REPO_ROOT = Path(__file__).resolve().parents[2]
ENV_LOCAL = REPO_ROOT / ".env.local"


@dataclass
class HttpCheckResult:
    name: str
    passed: bool
    http_status: int
    detail: str


def load_public_supabase_config() -> Tuple[str, str]:
    if not ENV_LOCAL.exists():
        raise FileNotFoundError("Missing .env.local at repository root.")
    url = ""
    key = ""
    for raw in ENV_LOCAL.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        v = v.strip().strip('"').strip("'")
        if k == "VITE_SUPABASE_URL":
            url = v.rstrip("/")
        elif k == "VITE_SUPABASE_PUBLISHABLE_KEY":
            key = v
    if not url or not key:
        raise ValueError("VITE_SUPABASE_URL or VITE_SUPABASE_PUBLISHABLE_KEY missing in .env.local.")
    return url, key


def http_request(
    full_url: str,
    method: str,
    publishable_key: str,
    bearer_token: str | None = None,
    json_body: Dict[str, Any] | None = None,
) -> Tuple[int, str]:
    headers = {
        "apikey": publishable_key,
        "Accept": "application/json",
    }
    if bearer_token:
        headers["Authorization"] = f"Bearer {bearer_token}"
    data = None
    if json_body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(json_body).encode("utf-8")

    req = urllib.request.Request(full_url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return int(resp.status), resp.read().decode("utf-8", errors="replace")
    except urllib.error.HTTPError as err:
        return int(err.code), err.read().decode("utf-8", errors="replace")


def main() -> int:
    base_url, pub_key = load_public_supabase_config()
    results: List[HttpCheckResult] = []

    # 1. Public GoTrue /auth/v1/settings check
    status, body = http_request(f"{base_url}/auth/v1/settings", "GET", pub_key)
    auth_settings = json.loads(body) if status == 200 else {}
    ext = auth_settings.get("external", {})
    results.append(
        HttpCheckResult(
            name="http_auth_settings",
            passed=(
                status == 200
                and ext.get("email") is True
                and ext.get("google") is True
                and auth_settings.get("mailer_autoconfirm") is False
            ),
            http_status=status,
            detail=f"email={ext.get('email')}, google={ext.get('google')}, mailer_autoconfirm={auth_settings.get('mailer_autoconfirm')}",
        )
    )

    # 2. Anonymous allowed public reference read
    status, body = http_request(
        f"{base_url}/rest/v1/hazard_categories?select=code&order=display_order.asc",
        "GET",
        pub_key,
    )
    cats = json.loads(body) if status == 200 else []
    results.append(
        HttpCheckResult(
            name="http_anon_public_categories_read",
            passed=(status == 200 and len(cats) == 6),
            http_status=status,
            detail=f"Returned {len(cats)} active hazard categories cleanly",
        )
    )

    # 3. Anonymous column restriction check on pilot_areas.boundary
    status, body = http_request(
        f"{base_url}/rest/v1/pilot_areas?select=boundary",
        "GET",
        pub_key,
    )
    results.append(
        HttpCheckResult(
            name="http_anon_pilot_boundary_column_denied",
            passed=(status in {401, 403}),
            http_status=status,
            detail="Restricted spatial column boundary denied to anon over HTTP PostgREST",
        )
    )

    # 4. Anonymous private tables read denial over HTTP PostgREST
    private_tables = [
        "profiles",
        "user_roles",
        "user_reputation",
        "hazard_reports",
        "report_images",
        "hazard_confirmations",
        "repair_claims",
        "repair_verifications",
        "hazard_events",
        "moderation_actions",
    ]
    all_denied = True
    statuses = []
    for tbl in private_tables:
        st, _ = http_request(f"{base_url}/rest/v1/{tbl}?select=*", "GET", pub_key)
        statuses.append((tbl, st))
        if st not in {401, 403}:
            all_denied = False
    results.append(
        HttpCheckResult(
            name="http_anon_private_tables_denied",
            passed=all_denied,
            http_status=statuses[0][1] if statuses else 0,
            detail=f"Verified HTTP 401/403 denial across {len(private_tables)} private tables",
        )
    )

    # 5. Anonymous canonical hazard FK column hidden
    status, _ = http_request(
        f"{base_url}/rest/v1/hazards?select=canonical_hazard_id",
        "GET",
        pub_key,
    )
    results.append(
        HttpCheckResult(
            name="http_anon_hazard_canonical_col_denied",
            passed=(status in {401, 403}),
            http_status=status,
            detail="Verified hazards.canonical_hazard_id withheld from anon over HTTP",
        )
    )

    # 6. Anonymous write denial across tables over HTTP PostgREST
    write_targets = [
        ("profiles", {"id": "00000000-0000-0000-0000-000000000001", "display_name": "Anon"}),
        ("user_roles", {"user_id": "00000000-0000-0000-0000-000000000001", "role": "administrator"}),
        ("hazards", {"latitude": 14.4426, "longitude": 79.9865}),
        ("moderation_actions", {"actor_role": "administrator", "target_type": "hazard", "action_type": "publish", "reason": "forged"}),
    ]
    writes_denied = True
    write_statuses = []
    for tbl, payload in write_targets:
        st, _ = http_request(f"{base_url}/rest/v1/{tbl}", "POST", pub_key, json_body=payload)
        write_statuses.append((tbl, st))
        if st not in {401, 403}:
            writes_denied = False
    results.append(
        HttpCheckResult(
            name="http_anon_writes_denied",
            passed=writes_denied,
            http_status=write_statuses[0][1] if write_statuses else 0,
            detail=f"Verified HTTP 401/403 write denial across {len(write_targets)} tables",
        )
    )

    # 7. Private storage bucket direct object access denial
    s1, _ = http_request(
        f"{base_url}/storage/v1/object/private-evidence-originals/nonexistent.jpg",
        "GET",
        pub_key,
    )
    s2, _ = http_request(
        f"{base_url}/storage/v1/object/private-evidence-redacted/nonexistent.jpg",
        "GET",
        pub_key,
    )
    results.append(
        HttpCheckResult(
            name="http_anon_private_storage_denied",
            passed=(s1 in {400, 401, 403, 404} and s2 in {400, 401, 403, 404}),
            http_status=s1,
            detail=f"Private storage GET statuses: originals={s1}, redacted={s2}",
        )
    )

    # 8. Retired AI tables and RPCs return HTTP 401/403/404 (not exposed in PostgREST)
    retired_endpoints = [
        ("GET", f"{base_url}/rest/v1/ai_damage_analyses?select=*", None),
        ("GET", f"{base_url}/rest/v1/report_image_embeddings?select=*", None),
        ("POST", f"{base_url}/rest/v1/rpc/record_my_report_ai_analysis", {}),
        ("POST", f"{base_url}/rest/v1/rpc/get_my_report_ai_analysis", {"p_report_id": "00000000-0000-0000-0000-000000000001"}),
    ]
    retired_statuses = []
    retired_ok = True
    for method, url, payload in retired_endpoints:
        st, _ = http_request(url, method, pub_key, json_body=payload)
        retired_statuses.append(st)
        if st not in {401, 403, 404}:
            retired_ok = False
    results.append(
        HttpCheckResult(
            name="http_retired_ai_endpoints_removed",
            passed=retired_ok,
            http_status=retired_statuses[0],
            detail=f"Verified retired AI PostgREST table/RPC endpoints inaccessible: {retired_statuses}",
        )
    )

    # 9. Phase 9 worker RPCs, internal tables, verification mutations, and retired mod queue RPC blocked for anon
    p9_denied = [
        ("GET", f"{base_url}/rest/v1/evidence_processing_jobs?select=*", None),
        ("GET", f"{base_url}/rest/v1/moderation_review_queue?select=*", None),
        ("GET", f"{base_url}/rest/v1/reputation_events?select=*", None),
        ("GET", f"{base_url}/rest/v1/community_consensus_config?select=*", None),
        ("POST", f"{base_url}/rest/v1/rpc/worker_claim_evidence_jobs", {"p_worker_id": "anon"}),
        ("POST", f"{base_url}/rest/v1/rpc/submit_hazard_verification", {"p_hazard_id": "00000000-0000-0000-0000-000000000001", "p_stance": "still_exists"}),
        ("POST", f"{base_url}/rest/v1/rpc/begin_verification_evidence_upload", {"p_target_kind": "hazard_confirmation", "p_target_id": "00000000-0000-0000-0000-000000000001"}),
        ("POST", f"{base_url}/rest/v1/rpc/get_pending_moderation_queue", {"p_limit": 5, "p_offset": 0}),
    ]
    p9_statuses = []
    p9_ok = True
    for method, url, payload in p9_denied:
        st, _ = http_request(url, method, pub_key, json_body=payload)
        p9_statuses.append(st)
        if st not in {401, 403, 404}:
            p9_ok = False
    results.append(
        HttpCheckResult(
            name="http_phase9_restricted_endpoints_denied",
            passed=p9_ok,
            http_status=p9_statuses[0],
            detail=f"Verified anon denied across Phase 9 worker/moderation/mutation endpoints: {p9_statuses}",
        )
    )

    # 10. Hosted evidence worker Edge Function rejects callers missing x-roadsense-worker-secret
    st_edge, _ = http_request(
        f"{base_url}/functions/v1/process-evidence-queue",
        "POST",
        pub_key,
        json_body={"max_jobs": 1},
    )
    results.append(
        HttpCheckResult(
            name="http_edge_worker_secret_enforced",
            passed=(st_edge == 401),
            http_status=st_edge,
            detail=f"Hosted process-evidence-queue returned HTTP {st_edge} without shared worker secret header",
        )
    )

    # 11. Phase 10 repair claim / verification / reopening / staff decision endpoints block anon cleanly
    p10_denied = [
        ("GET", f"{base_url}/rest/v1/hazard_reopening_requests?select=*", None),
        ("GET", f"{base_url}/rest/v1/repair_verification_action_log?select=*", None),
        ("POST", f"{base_url}/rest/v1/rpc/create_repair_claim_draft", {"p_idempotency_key": "anon-key-1234", "p_hazard_id": "00000000-0000-0000-0000-000000000001"}),
        ("POST", f"{base_url}/rest/v1/rpc/submit_repair_verification", {"p_repair_claim_id": "00000000-0000-0000-0000-000000000001", "p_outcome": "confirmed_repaired"}),
        ("POST", f"{base_url}/rest/v1/rpc/submit_hazard_reopening_request", {"p_hazard_id": "00000000-0000-0000-0000-000000000001", "p_reason_code": "recurring_damage", "p_notes": "Anon test"}),
        ("POST", f"{base_url}/rest/v1/rpc/review_repair_claim_decision", {"p_repair_claim_id": "00000000-0000-0000-0000-000000000001", "p_decision": "approve_repair", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/review_hazard_reopening_decision", {"p_request_id": "00000000-0000-0000-0000-000000000001", "p_decision": "approve_reopen", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/get_my_repair_claims", {"p_limit": 5, "p_offset": 0}),
        ("POST", f"{base_url}/rest/v1/rpc/get_my_reopening_requests", {"p_limit": 5, "p_offset": 0}),
    ]
    p10_statuses = []
    p10_ok = True
    for method, url, payload in p10_denied:
        st, _ = http_request(url, method, pub_key, json_body=payload)
        p10_statuses.append(st)
        if st not in {401, 403, 404}:
            p10_ok = False
    results.append(
        HttpCheckResult(
            name="http_phase10_restricted_endpoints_denied",
            passed=p10_ok,
            http_status=p10_statuses[0],
            detail=f"Verified anon denied across Phase 10 repair/reopen/decision endpoints: {p10_statuses}",
        )
    )

    # 12. Phase 11B retired admin/moderator/redaction/public-photo RPCs return 404 & restricted internal emergency RPCs inaccessible
    dummy_uuid = "00000000-0000-0000-0000-000000000001"
    p11_retired_rpcs = [
        ("POST", f"{base_url}/rest/v1/rpc/get_my_staff_access_context", {}),
        ("POST", f"{base_url}/rest/v1/rpc/get_my_report_moderation_feedback", {"p_report_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/get_published_hazard_public_photos", {"p_hazard_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/get_admin_dashboard_summary", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_moderation_reports", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_get_report_moderation_detail", {"p_report_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_decide_report_moderation", {"p_report_id": dummy_uuid, "p_decision": "defer", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_manage_hazard_publication", {"p_hazard_id": dummy_uuid, "p_action": "hide", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_review_redaction_derivative", {"p_derivative_id": dummy_uuid, "p_decision": "approve", "p_expected_checksum": "00" * 32, "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_withdraw_public_photo", {"p_image_id": dummy_uuid, "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_privacy_evidence_queue", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_duplicate_candidates", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_execute_duplicate_action", {"p_action": "split_report", "p_reason": "Anon bypass", "p_report_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_repair_claims", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_reopening_requests", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_moderation_review_queue", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_resolve_abuse_flag", {"p_queue_id": dummy_uuid, "p_decision": "dismiss_flag", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_managed_users", {}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_get_user_reputation_history", {"p_target_user_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_manage_user_restriction_and_reputation", {"p_target_user_id": dummy_uuid, "p_action": "apply_restriction", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_manage_staff_role", {"p_target_user_id": dummy_uuid, "p_role": "administrator", "p_operation": "grant", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/admin_list_moderation_audit_log", {}),
        ("POST", f"{base_url}/rest/v1/rpc/review_repair_claim_decision", {"p_repair_claim_id": dummy_uuid, "p_decision": "approve_repair", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/review_hazard_reopening_decision", {"p_request_id": dummy_uuid, "p_decision": "approve_reopen", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/worker_get_image_for_redaction", {"p_image_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/worker_resolve_approved_public_derivative", {"p_hazard_id": dummy_uuid, "p_image_id": dummy_uuid}),
        ("POST", f"{base_url}/rest/v1/rpc/emergency_hide_or_remove_hazard", {"p_hazard_id": dummy_uuid, "p_action": "hold", "p_reason": "Anon bypass"}),
        ("POST", f"{base_url}/rest/v1/rpc/emergency_restrict_user", {"p_user_id": dummy_uuid, "p_action": "restrict", "p_reason": "Anon bypass"}),
    ]
    p11_statuses = []
    p11_ok = True
    for method, url, payload in p11_retired_rpcs:
        st, _ = http_request(url, method, pub_key, json_body=payload)
        p11_statuses.append(st)
        if st != 404:
            p11_ok = False
    results.append(
        HttpCheckResult(
            name="http_phase11b_retired_and_internal_rpcs_unreachable",
            passed=p11_ok,
            http_status=p11_statuses[0],
            detail=f"Verified all {len(p11_retired_rpcs)} retired admin/redaction/public-photo and internal emergency RPCs return HTTP 404 on PostgREST: {sorted(set(p11_statuses))}",
        )
    )

    # 13. Phase 11B retired Edge Functions (redact-evidence-image, public-hazard-photo) return 404 on hosted Supabase
    st_redact, _ = http_request(
        f"{base_url}/functions/v1/redact-evidence-image",
        "POST",
        pub_key,
        json_body={"image_id": dummy_uuid, "regions": []},
    )
    st_photo, _ = http_request(
        f"{base_url}/functions/v1/public-hazard-photo?hazard_id={dummy_uuid}&image_id={dummy_uuid}",
        "GET",
        pub_key,
    )
    results.append(
        HttpCheckResult(
            name="http_phase11b_retired_edge_functions_removed",
            passed=(st_redact == 404 and st_photo == 404),
            http_status=st_redact,
            detail=f"redact-evidence-image={st_redact}, public-hazard-photo={st_photo} (both removed cleanly)",
        )
    )

    # 14. Phase 12 public analytics RPCs return sanitized baseline aggregates & enforce bounds over PostgREST
    st_ov, body_ov = http_request(
        f"{base_url}/rest/v1/rpc/get_public_analytics_overview",
        "POST",
        pub_key,
        json_body={},
    )
    st_cat, body_cat = http_request(
        f"{base_url}/rest/v1/rpc/get_public_analytics_category_breakdown",
        "POST",
        pub_key,
        json_body={},
    )
    st_tr, _ = http_request(
        f"{base_url}/rest/v1/rpc/get_public_analytics_trends",
        "POST",
        pub_key,
        json_body={},
    )
    st_hs, _ = http_request(
        f"{base_url}/rest/v1/rpc/get_public_analytics_hotspots",
        "POST",
        pub_key,
        json_body={"p_limit": 20},
    )
    st_rec, _ = http_request(
        f"{base_url}/rest/v1/rpc/get_public_recurring_hazards",
        "POST",
        pub_key,
        json_body={"p_limit": 10, "p_offset": 0},
    )
    st_bad_dates, _ = http_request(
        f"{base_url}/rest/v1/rpc/get_public_analytics_overview",
        "POST",
        pub_key,
        json_body={"p_date_from": "2026-12-05", "p_date_to": "2026-12-01"},
    )
    ov_rows = json.loads(body_ov) if st_ov == 200 else []
    cat_rows = json.loads(body_cat) if st_cat == 200 else []
    p12_ok = (
        st_ov == 200
        and st_cat == 200
        and st_tr == 200
        and st_hs == 200
        and st_rec == 200
        and st_bad_dates == 400
        and len(ov_rows) == 1
        and isinstance(ov_rows[0].get("total_published_hazards"), int)
        and ov_rows[0].get("total_published_hazards") >= 0
        and (
            ov_rows[0].get("resolved_sample_count", 0) > 0
            or ov_rows[0].get("median_hours_to_community_resolution") is None
        )
        and len(cat_rows) == 6
    )
    results.append(
        HttpCheckResult(
            name="http_phase12_public_analytics_rpcs",
            passed=p12_ok,
            http_status=st_ov,
            detail=(
                f"overview={st_ov} (hazards={ov_rows[0].get('total_published_hazards') if ov_rows else None}), "
                f"categories={st_cat} ({len(cat_rows)}), trends={st_tr}, "
                f"hotspots={st_hs}, recurring={st_rec}, inverted_dates={st_bad_dates}"
            ),
        )
    )

    # 15. Phase 14 privacy reports, onboarding RPCs, deletion wrappers, and delete-my-account Edge Function reject anonymous abuse
    st_cpr_anon, _ = http_request(
        f"{base_url}/rest/v1/content_privacy_reports?select=*",
        "GET",
        pub_key,
    )
    st_onb_anon, _ = http_request(
        f"{base_url}/rest/v1/rpc/record_my_legal_onboarding",
        "POST",
        pub_key,
        json_body={"p_terms_version": "2026-12-05-v1", "p_optional_privacy_consent": False},
    )
    st_priv_svc_1, _ = http_request(
        f"{base_url}/rest/v1/rpc/privacy_service_anonymize_user",
        "POST",
        pub_key,
        json_body={"p_user_id": dummy_uuid},
    )
    st_priv_svc_2, _ = http_request(
        f"{base_url}/rest/v1/rpc/privacy_service_list_user_storage",
        "POST",
        pub_key,
        json_body={"p_user_id": dummy_uuid},
    )
    st_del_edge, _ = http_request(
        f"{base_url}/functions/v1/delete-my-account",
        "POST",
        pub_key,
        json_body={"confirmationText": "DELETE", "acknowledged": True},
    )
    p14_ok = (
        st_cpr_anon in (401, 403)
        and st_onb_anon in (401, 403)
        and st_priv_svc_1 in (401, 403, 404)
        and st_priv_svc_2 in (401, 403, 404)
        and st_del_edge == 401
    )
    results.append(
        HttpCheckResult(
            name="http_phase14_privacy_and_deletion_boundaries",
            passed=p14_ok,
            http_status=st_del_edge,
            detail=(
                f"content_privacy_reports_anon={st_cpr_anon}, legal_onboarding_anon={st_onb_anon}, "
                f"privacy_service_anonymize={st_priv_svc_1}, privacy_service_storage={st_priv_svc_2}, "
                f"delete_my_account_anon={st_del_edge}"
            ),
        )
    )

    # 16. Phase 15 launch readiness HTTP checks: worker secret required, write RPCs block anon, pilot reporting disabled publicly
    st_worker_unauth, _ = http_request(
        f"{base_url}/functions/v1/process-evidence-queue",
        "POST",
        pub_key,
        json_body={"max_jobs": 1},
    )
    st_worker_get, _ = http_request(
        f"{base_url}/functions/v1/process-evidence-queue",
        "GET",
        pub_key,
    )
    st_pref_anon, _ = http_request(
        f"{base_url}/rest/v1/rpc/update_my_privacy_preferences",
        "POST",
        pub_key,
        json_body={"p_optional_privacy_consent": True},
    )
    st_upload_slot_anon, _ = http_request(
        f"{base_url}/rest/v1/rpc/begin_verification_evidence_upload",
        "POST",
        pub_key,
        json_body={"p_target_kind": "hazard_confirmation", "p_target_id": dummy_uuid},
    )
    st_pilot_pub, body_pilot_pub = http_request(
        f"{base_url}/rest/v1/pilot_areas?select=code,is_active,reporting_enabled,coverage_mode,boundary_enforcement_active&code=eq.india_in",
        "GET",
        pub_key,
    )
    st_legacy_pub, body_legacy_pub = http_request(
        f"{base_url}/rest/v1/pilot_areas?select=code,is_active,reporting_enabled&code=eq.nellore_ap_in",
        "GET",
        pub_key,
    )
    st_cov_in, body_cov_in = http_request(
        f"{base_url}/rest/v1/rpc/check_point_in_india_coverage",
        "POST",
        pub_key,
        json_body={"p_latitude": 13.0827, "p_longitude": 80.2707},
    )
    st_cov_out, body_cov_out = http_request(
        f"{base_url}/rest/v1/rpc/check_point_in_india_coverage",
        "POST",
        pub_key,
        json_body={"p_latitude": 31.5204, "p_longitude": 74.3587},
    )
    pilot_rows = json.loads(body_pilot_pub) if st_pilot_pub == 200 else []
    legacy_rows = json.loads(body_legacy_pub) if st_legacy_pub == 200 else []
    cov_in_val = json.loads(body_cov_in) if st_cov_in == 200 else None
    cov_out_val = json.loads(body_cov_out) if st_cov_out == 200 else None
    p15_ok = (
        st_worker_unauth == 401
        and st_worker_get == 405
        and st_pref_anon in (401, 403)
        and st_upload_slot_anon in (401, 403)
        and st_pilot_pub == 200
        and len(pilot_rows) == 1
        and pilot_rows[0].get("is_active") is True
        and pilot_rows[0].get("reporting_enabled") is False
        and pilot_rows[0].get("coverage_mode") == "verified_polygon"
        and pilot_rows[0].get("boundary_enforcement_active") is True
        and st_legacy_pub == 200
        and len(legacy_rows) == 1
        and legacy_rows[0].get("is_active") is False
        and st_cov_in == 200
        and cov_in_val is True
        and st_cov_out == 200
        and cov_out_val is False
    )
    results.append(
        HttpCheckResult(
            name="http_phase15_launch_readiness_boundaries",
            passed=p15_ok,
            http_status=st_worker_unauth,
            detail=(
                f"worker_post_unauth={st_worker_unauth}, worker_get={st_worker_get}, "
                f"privacy_pref_anon={st_pref_anon}, begin_upload_anon={st_upload_slot_anon}, "
                f"india_active={pilot_rows[0].get('is_active') if pilot_rows else None}, "
                f"india_reporting_enabled={pilot_rows[0].get('reporting_enabled') if pilot_rows else None}, "
                f"cov_chennai={cov_in_val}, cov_lahore={cov_out_val}"
            ),
        )
    )

    passed_count = sum(1 for r in results if r.passed)
    output = {
        "project_url": base_url,
        "anonymous_http_checks": {
            "passed": passed_count,
            "total": len(results),
            "all_passed": passed_count == len(results),
            "results": [asdict(r) for r in results],
        },
        "authenticated_two_user_http_checks": {
            "status": "pending_authorized_personal_test_sessions",
            "reason": (
                "No service_role key or authorized User A / User B login credentials were supplied for non-interactive "
                "API testing, and automated external email creation is strictly prohibited."
            ),
        },
    }
    print(json.dumps(output, indent=2))
    return 0 if passed_count == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
