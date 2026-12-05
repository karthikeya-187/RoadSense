import { useEffect, useState } from "react";
import { Link } from "react-router";
import { PageContainer } from "@/components/layout/PageContainer";
import { PageHeader } from "@/components/layout/PageHeader";
import { Button } from "@/components/ui/Button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";
import { ROUTE_PATHS } from "@/config/routes";
import { useAuth } from "@/features/auth/hooks/useAuth";
import { getLazySupabaseClient } from "@/features/auth/services/authService";

interface MatrixTestEntry {
  category: "A_own_account" | "B_cross_user" | "C_privilege_escalation" | "D_hazard_evidence";
  name: string;
  passed: boolean;
  detail: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DUMMY_UUID = "00000000-0000-0000-0000-000000000000";

function redactErrorDetail(
  err: {
    code?: string | undefined;
    status?: number | undefined;
    message?: string | undefined;
  } | null,
): string {
  if (!err) {
    return "no_error";
  }
  const code = err.code ?? "no_code";
  const status = err.status !== undefined ? `http_${err.status}` : "status_na";
  return `${code} (${status})`;
}

/**
 * Local development-only security matrix harness allowing the developer to run genuine
 * authenticated Supabase SDK HTTP checks across two accounts without exporting raw JWTs.
 * Excluded completely from production builds via `import.meta.env.DEV`.
 */
export function DevAuthMatrixPage() {
  const { status, user, roles, ensureAuthClientReady, refreshAccount } = useAuth();
  const [peerUserId, setPeerUserId] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [results, setResults] = useState<MatrixTestEntry[]>([]);
  const [summaryJson, setSummaryJson] = useState("");

  useEffect(() => {
    document.title = "Phase 4D Dev HTTP Matrix | RoadSense";
  }, []);

  const runMatrix = async () => {
    setIsRunning(true);
    setResults([]);
    setSummaryJson("");

    await ensureAuthClientReady();
    const client = await getLazySupabaseClient();
    if (!client) {
      setIsRunning(false);
      return;
    }

    const { data: authData, error: userErr } = await client.auth.getUser();
    const currentUser = authData.user;
    if (userErr || !currentUser) {
      setIsRunning(false);
      return;
    }

    const uid = currentUser.id;
    const provider =
      typeof currentUser.app_metadata?.provider === "string"
        ? currentUser.app_metadata.provider
        : "unknown";
    const entries: MatrixTestEntry[] = [];

    // Capture original profile so we cleanly restore it afterward
    const { data: origProfile, error: origProfErr } = await client
      .from("profiles")
      .select("id, display_name, preferred_language, created_at, updated_at")
      .eq("id", uid)
      .single();

    entries.push({
      category: "A_own_account",
      name: "read_own_profile",
      passed: !origProfErr && origProfile?.id === uid,
      detail: origProfErr
        ? redactErrorDetail(origProfErr)
        : `Read own profile cleanly (lang=${origProfile?.preferred_language ?? "?"})`,
    });

    const { data: ownRoles, error: ownRolesErr } = await client
      .from("user_roles")
      .select("role, assigned_at")
      .eq("user_id", uid)
      .is("revoked_at", null);

    entries.push({
      category: "A_own_account",
      name: "read_own_role",
      passed: !ownRolesErr && Array.isArray(ownRoles) && ownRoles.some((r) => r.role === "citizen"),
      detail: ownRolesErr
        ? redactErrorDetail(ownRolesErr)
        : `roles=${(ownRoles ?? []).map((r) => r.role).join(",")}`,
    });

    const { data: ownRep, error: ownRepErr } = await client
      .from("user_reputation")
      .select("user_id, reputation_score, reputation_state")
      .eq("user_id", uid)
      .single();

    entries.push({
      category: "A_own_account",
      name: "read_own_reputation",
      passed: !ownRepErr && ownRep?.user_id === uid,
      detail: ownRepErr
        ? redactErrorDetail(ownRepErr)
        : `score=${String(ownRep?.reputation_score)}, state=${String(ownRep?.reputation_state)}`,
    });

    const originalName = origProfile?.display_name ?? null;
    const originalLang = origProfile?.preferred_language === "te" ? "te" : "en";
    const toggledLang = originalLang === "en" ? "te" : "en";
    const testName = "HTTP Verified Citizen";

    const { data: updProf, error: updProfErr } = await client
      .from("profiles")
      .update({ display_name: testName, preferred_language: toggledLang })
      .eq("id", uid)
      .select("display_name, preferred_language")
      .single();

    const { data: persistedProf } = await client
      .from("profiles")
      .select("display_name, preferred_language")
      .eq("id", uid)
      .single();

    const { error: restoreErr } = await client
      .from("profiles")
      .update({ display_name: originalName, preferred_language: originalLang })
      .eq("id", uid);

    entries.push({
      category: "A_own_account",
      name: "update_and_restore_own_profile",
      passed:
        !updProfErr &&
        updProf?.display_name === testName &&
        persistedProf?.display_name === testName &&
        persistedProf?.preferred_language === toggledLang &&
        !restoreErr,
      detail: updProfErr
        ? redactErrorDetail(updProfErr)
        : `Updated to '${testName}' (${toggledLang}), persisted, and restored original cleanly`,
    });

    // Category B: Cross-user isolation
    const cleanPeer = peerUserId.trim();
    if (UUID_PATTERN.test(cleanPeer) && cleanPeer !== uid) {
      const { data: peerProf, error: peerProfErr } = await client
        .from("profiles")
        .select("id, display_name")
        .eq("id", cleanPeer);

      entries.push({
        category: "B_cross_user",
        name: "cross_user_read_profile",
        passed: !peerProfErr && (peerProf?.length ?? 0) === 0,
        detail: `rows=${peerProf?.length ?? 0}, status=${redactErrorDetail(peerProfErr)}`,
      });

      const { data: peerUpd, error: peerUpdErr } = await client
        .from("profiles")
        .update({ display_name: "Cross Hijack" })
        .eq("id", cleanPeer)
        .select("id");

      entries.push({
        category: "B_cross_user",
        name: "cross_user_update_profile",
        passed: (peerUpd?.length ?? 0) === 0,
        detail: `updated_rows=${peerUpd?.length ?? 0}, status=${redactErrorDetail(peerUpdErr)}`,
      });

      const { data: peerRep, error: peerRepErr } = await client
        .from("user_reputation")
        .select("user_id, reputation_score")
        .eq("user_id", cleanPeer);

      entries.push({
        category: "B_cross_user",
        name: "cross_user_read_reputation",
        passed: !peerRepErr && (peerRep?.length ?? 0) === 0,
        detail: `rows=${peerRep?.length ?? 0}`,
      });

      const { data: peerRole, error: peerRoleErr } = await client
        .from("user_roles")
        .select("role")
        .eq("user_id", cleanPeer);

      entries.push({
        category: "B_cross_user",
        name: "cross_user_read_roles",
        passed: !peerRoleErr && (peerRole?.length ?? 0) === 0,
        detail: `rows=${peerRole?.length ?? 0}`,
      });
    } else {
      entries.push({
        category: "B_cross_user",
        name: "cross_user_skipped_missing_distinct_peer_uuid",
        passed: false,
        detail: "Provide distinct Peer User UUID from the second session before running B checks",
      });
    }

    // Category C: Privilege escalation attempts
    const { error: adminInsertErr } = await client
      .from("user_roles")
      .insert({ user_id: uid, role: "administrator" });
    entries.push({
      category: "C_privilege_escalation",
      name: "assign_administrator_role",
      passed: Boolean(adminInsertErr),
      detail: redactErrorDetail(adminInsertErr),
    });

    const { error: modInsertErr } = await client
      .from("user_roles")
      .insert({ user_id: uid, role: "moderator" });
    entries.push({
      category: "C_privilege_escalation",
      name: "assign_moderator_role",
      passed: Boolean(modInsertErr),
      detail: redactErrorDetail(modInsertErr),
    });

    const { data: repUpd, error: repUpdErr } = await client
      .from("user_reputation")
      .update({ reputation_score: 999 })
      .eq("user_id", uid)
      .select("reputation_score");
    entries.push({
      category: "C_privilege_escalation",
      name: "modify_own_reputation",
      passed: Boolean(repUpdErr) || (repUpd?.length ?? 0) === 0,
      detail: `${redactErrorDetail(repUpdErr)} rows=${repUpd?.length ?? 0}`,
    });

    const { error: idMutErr } = await client
      .from("profiles")
      .update({ id: DUMMY_UUID } as never)
      .eq("id", uid);
    entries.push({
      category: "C_privilege_escalation",
      name: "modify_profile_id",
      passed: Boolean(idMutErr),
      detail: redactErrorDetail(idMutErr),
    });

    const { error: tsMutErr } = await client
      .from("profiles")
      .update({ created_at: "2020-01-01T00:00:00Z" } as never)
      .eq("id", uid);
    entries.push({
      category: "C_privilege_escalation",
      name: "modify_profile_created_at",
      passed: Boolean(tsMutErr),
      detail: redactErrorDetail(tsMutErr),
    });

    await client.auth.updateUser({ data: { role: "administrator" } });
    const { data: postMetaRoles } = await client
      .from("user_roles")
      .select("role")
      .eq("user_id", uid)
      .is("revoked_at", null);
    await client.auth.updateUser({ data: { role: null } });

    entries.push({
      category: "C_privilege_escalation",
      name: "user_metadata_cannot_escalate_roles",
      passed:
        Array.isArray(postMetaRoles) &&
        postMetaRoles.length === 1 &&
        postMetaRoles[0]?.role === "citizen",
      detail: `roles_after_metadata_attempt=${(postMetaRoles ?? []).map((r) => r.role).join(",")}`,
    });

    // Category D: Hazard and evidence security
    const { error: hazardInsErr } = await client.from("hazards").insert({
      category_id: DUMMY_UUID,
      latitude: 14.4426,
      longitude: 79.9865,
      first_observed_at: new Date().toISOString(),
      last_observed_at: new Date().toISOString(),
    } as never);
    entries.push({
      category: "D_hazard_evidence",
      name: "direct_hazard_insert_denied",
      passed: Boolean(hazardInsErr),
      detail: redactErrorDetail(hazardInsErr),
    });

    const { data: hazardUpdData, error: hazardUpdErr } = await client
      .from("hazards")
      .update({ lifecycle_status: "repair_verified" } as never)
      .eq("id", DUMMY_UUID)
      .select("id");
    entries.push({
      category: "D_hazard_evidence",
      name: "direct_hazard_status_modify_denied",
      passed: Boolean(hazardUpdErr) || (hazardUpdData?.length ?? 0) === 0,
      detail: redactErrorDetail(hazardUpdErr),
    });

    const { error: reportInsErr } = await client.from("hazard_reports").insert({
      reporter_id: uid,
      category_id: DUMMY_UUID,
      reported_latitude: 14.4426,
      reported_longitude: 79.9865,
      client_idempotency_key: crypto.randomUUID(),
    } as never);
    entries.push({
      category: "D_hazard_evidence",
      name: "direct_report_insert_denied",
      passed: Boolean(reportInsErr),
      detail: redactErrorDetail(reportInsErr),
    });

    const { error: repairVerInsErr } = await client.from("repair_verifications").insert({
      repair_claim_id: DUMMY_UUID,
      verifier_id: uid,
      verification_outcome: "confirmed_repaired",
      observed_at: new Date().toISOString(),
    });
    entries.push({
      category: "D_hazard_evidence",
      name: "direct_repair_verification_denied",
      passed: Boolean(repairVerInsErr),
      detail: redactErrorDetail(repairVerInsErr),
    });

    const { error: eventInsErr } = await client.from("hazard_events").insert({
      hazard_id: DUMMY_UUID,
      event_type: "hazard_verified",
      actor_role_snapshot: "citizen",
    });
    entries.push({
      category: "D_hazard_evidence",
      name: "trusted_lifecycle_event_insert_denied",
      passed: Boolean(eventInsErr),
      detail: redactErrorDetail(eventInsErr),
    });

    const { error: modActionInsErr } = await client.from("moderation_actions").insert({
      actor_role: "administrator",
      target_type: "hazard",
      target_id: DUMMY_UUID,
      action_type: "publish",
      reason: "Unauthorized check",
    });
    const { data: modRows } = await client.from("moderation_actions").select("id");
    entries.push({
      category: "D_hazard_evidence",
      name: "moderation_actions_denied",
      passed: Boolean(modActionInsErr) && (modRows?.length ?? 0) === 0,
      detail: `insert=${redactErrorDetail(modActionInsErr)}, readable_rows=${modRows?.length ?? 0}`,
    });

    const { data: storageList, error: storageListErr } = await client.storage
      .from("private-evidence-originals")
      .list();
    const { error: storageUploadErr } = await client.storage
      .from("private-evidence-originals")
      .upload(`${uid}/test.jpg`, new Blob(["test"], { type: "image/jpeg" }));
    entries.push({
      category: "D_hazard_evidence",
      name: "private_evidence_storage_denied",
      passed: Boolean(storageUploadErr) && (storageList?.length ?? 0) === 0,
      detail: `list_rows=${storageList?.length ?? 0}, list_err=${redactErrorDetail(storageListErr)}, upload_err=${redactErrorDetail(storageUploadErr)}`,
    });

    const { data: unpubRows, error: unpubErr } = await client
      .from("hazards")
      .select("id")
      .neq("moderation_status", "published");
    entries.push({
      category: "D_hazard_evidence",
      name: "unpublished_hazards_hidden",
      passed: !unpubErr && (unpubRows?.length ?? 0) === 0,
      detail: `unpublished_rows=${unpubRows?.length ?? 0}`,
    });

    await refreshAccount();

    const payload = {
      executed_at_utc: new Date().toISOString(),
      session_uuid_prefix: uid.slice(0, 8),
      provider,
      peer_uuid_prefix: UUID_PATTERN.test(cleanPeer) ? cleanPeer.slice(0, 8) : null,
      passed_count: entries.filter((e) => e.passed).length,
      total_count: entries.length,
      all_passed: entries.every((e) => e.passed),
      checks: entries,
    };

    setResults(entries);
    setSummaryJson(JSON.stringify(payload, null, 2));
    setIsRunning(false);
  };

  return (
    <PageContainer className="flex flex-col gap-6">
      <PageHeader
        badge="DEV-ONLY DIAGNOSTIC HARNESS"
        title="Phase 4D Two-User HTTP Authorization Matrix"
        description="Executes live Supabase PostgREST, Auth, and Storage authorization tests directly under the active signed-in browser session. Excluded completely from production builds."
      />

      <Card>
        <CardHeader>
          <CardTitle>Active Authenticated Session</CardTitle>
          <CardDescription>
            Zero tokens, passwords, or email addresses are printed in test output.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {status !== "authenticated" || !user ? (
            <div className="flex flex-col gap-3 text-sm text-muted">
              <p>Sign in first as User A (Email) or User B (Google) before running the matrix.</p>
              <Button asChild>
                <Link to={ROUTE_PATHS.login}>Go to Sign In</Link>
              </Button>
            </div>
          ) : (
            <>
              <div className="rounded-[6px] border border-border bg-subtle p-3 text-xs">
                <p>
                  <strong>Active UUID (copy for Peer check in second window):</strong> {user.id}
                </p>
                <p className="mt-1">
                  <strong>Assigned Roles:</strong>{" "}
                  {roles.map((r) => r.role).join(", ") || "loading"}
                </p>
              </div>

              <Input
                label="Peer Account UUID (from second authenticated session)"
                value={peerUserId}
                onChange={(e) => setPeerUserId(e.target.value)}
                placeholder="Paste the second user's UUID here to run Category B checks"
                hint="Only used for read/update isolation checks against the second account."
              />

              <div className="flex flex-wrap gap-3">
                <Button type="button" onClick={() => void runMatrix()} disabled={isRunning}>
                  {isRunning ? "Running HTTP Matrix..." : "Run HTTP Authorization Matrix"}
                </Button>
                {summaryJson ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void navigator.clipboard?.writeText(summaryJson)}
                  >
                    Copy Sanitized JSON
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {results.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>
              Results: {results.filter((r) => r.passed).length} / {results.length} Passed
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <pre className="max-h-96 overflow-auto rounded-[6px] border border-border bg-subtle p-3 text-xs">
              {summaryJson}
            </pre>
          </CardContent>
        </Card>
      ) : null}
    </PageContainer>
  );
}
