import { createClient } from "@supabase/supabase-js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

interface DeleteAccountPayload {
  confirmationText?: string;
  acknowledged?: boolean;
}

interface StoragePathRow {
  bucket_id: string;
  object_path: string;
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: CORS_HEADERS });
  }

  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY") ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";

  if (!supabaseUrl || !supabaseAnonKey || !serviceRoleKey) {
    return jsonResponse({ ok: false, error: "server_config_missing" }, 500);
  }

  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ") || authHeader.length < 24) {
    return jsonResponse({ ok: false, error: "authentication_required" }, 401);
  }

  let payload: DeleteAccountPayload = {};
  try {
    payload = (await req.json()) as DeleteAccountPayload;
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json_payload" }, 400);
  }

  if (
    payload.acknowledged !== true ||
    (payload.confirmationText ?? "").trim().toUpperCase() !== "DELETE"
  ) {
    return jsonResponse(
      {
        ok: false,
        error: "explicit_confirmation_required",
        message: "Acknowledge deletion terms and type DELETE to confirm.",
      },
      400,
    );
  }

  // Verify caller session strictly via Auth server using caller Bearer token
  const userClient = createClient(supabaseUrl, supabaseAnonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: authHeader } },
  });

  const {
    data: { user },
    error: userError,
  } = await userClient.auth.getUser();

  if (userError || !user) {
    return jsonResponse({ ok: false, error: "invalid_or_expired_session" }, 401);
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Enumerate private storage paths owned by the user across evidence buckets
  const { data: storageRows, error: listError } = await adminClient.rpc(
    "privacy_service_list_user_storage",
    { p_user_id: user.id },
  );

  if (listError) {
    return jsonResponse(
      { ok: false, error: "storage_lookup_failed", detail: listError.message.slice(0, 120) },
      500,
    );
  }

  const groupedPaths = new Map<string, string[]>();
  for (const row of (storageRows as StoragePathRow[] | null) ?? []) {
    if (!row.bucket_id || !row.object_path) {
      continue;
    }
    const existing = groupedPaths.get(row.bucket_id) ?? [];
    existing.push(row.object_path);
    groupedPaths.set(row.bucket_id, existing);
  }

  // 2. Remove raw citizen photograph binaries via official Storage API (chunks of 100)
  // Ignore missing/already-removed errors so retries after partial failures succeed idempotently.
  let purgedStorageCount = 0;
  for (const [bucket, paths] of groupedPaths.entries()) {
    for (let offset = 0; offset < paths.length; offset += 100) {
      const chunk = paths.slice(offset, offset + 100);
      const { error: removeErr } = await adminClient.storage.from(bucket).remove(chunk);
      if (removeErr) {
        const msg = (removeErr.message ?? "").toLowerCase();
        const isNotFound =
          msg.includes("not found") ||
          msg.includes("no such") ||
          String((removeErr as { statusCode?: string | number }).statusCode ?? "") === "404";
        if (!isNotFound) {
          return jsonResponse(
            {
              ok: false,
              error: "storage_purge_failed",
              detail: removeErr.message.slice(0, 120),
            },
            500,
          );
        }
      }
      purgedStorageCount += chunk.length;
    }
  }

  // 3. Anonymize public contributions, purge private PII rows, and record non-PII deletion audit log
  const { data: purgeData, error: purgeError } = await adminClient.rpc(
    "privacy_service_anonymize_user",
    {
      p_user_id: user.id,
      p_purged_storage_objects_count: purgedStorageCount,
      p_deletion_mode: "self_service_edge",
    },
  );

  if (purgeError) {
    return jsonResponse(
      {
        ok: false,
        error: "database_anonymization_failed",
        detail: purgeError.message.slice(0, 120),
      },
      500,
    );
  }

  // 4. Delete Supabase Auth identity, emails, OAuth tokens, and active sessions
  const { error: deleteAuthErr } = await adminClient.auth.admin.deleteUser(user.id);
  if (deleteAuthErr) {
    return jsonResponse(
      {
        ok: false,
        error: "auth_user_deletion_failed",
        detail: deleteAuthErr.message.slice(0, 120),
      },
      500,
    );
  }

  const purgeRow = Array.isArray(purgeData) ? purgeData[0] : purgeData;

  return jsonResponse({
    ok: true,
    purgedStorageObjects: purgedStorageCount,
    deletedDraftReports: purgeRow?.deleted_draft_reports ?? 0,
    anonymizedRecords: purgeRow?.anonymized_records ?? 0,
    deletedAt: new Date().toISOString(),
  });
});
