import { createClient } from "@supabase/supabase-js";
import {
  type AnonymousHandlerDeps,
  type AnonymousPreflightRpcResult,
  type AnonymousSubmitRpcResult,
  handleSubmitAnonymousRequest,
} from "./handler.ts";

interface TurnstileSiteverifyResponse {
  success?: boolean;
  hostname?: string;
  "error-codes"?: string[];
}

Deno.serve(async (req, info) => {
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim() ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";

  const adminClient =
    supabaseUrl && serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null;

  const deps: AnonymousHandlerDeps = {
    getEnv: (name: string) => Deno.env.get(name),
    randomUuid: () => crypto.randomUUID(),
    verifyTurnstile: async ({ secret, token, remoteIp }) => {
      const form = new URLSearchParams();
      form.set("secret", secret);
      form.set("response", token);
      if (remoteIp) {
        form.set("remoteip", remoteIp);
      }

      try {
        const resp = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form.toString(),
          signal: AbortSignal.timeout(8000),
        });
        if (!resp.ok) {
          return { ok: false, errorCodes: [`http_${resp.status}`] };
        }
        const json = (await resp.json()) as TurnstileSiteverifyResponse;
        return {
          ok: json.success === true,
          errorCodes: json["error-codes"],
          hostname: json.hostname,
        };
      } catch {
        return { ok: false, errorCodes: ["turnstile_network_error"] };
      }
    },
    rpcPreflight: async ({ ipHash, idempotencyKey, declaredByteSize }) => {
      if (!adminClient) {
        throw new Error("Admin client unavailable.");
      }
      const { data, error } = await adminClient.rpc("anonymous_preflight_submission_check", {
        p_ip_hash: ipHash,
        p_idempotency_key: idempotencyKey,
        p_declared_byte_size: declaredByteSize,
      });
      if (error) {
        throw new Error(error.message);
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) {
        throw new Error("Empty preflight response.");
      }
      return row as AnonymousPreflightRpcResult;
    },
    rpcRecordAttempt: async ({ ipHash, outcome }) => {
      if (!adminClient) {
        return;
      }
      try {
        await adminClient.rpc("record_anonymous_attempt", {
          p_ip_hash: ipHash,
          p_outcome: outcome,
        });
      } catch {
        // Non-fatal audit logging failure
      }
    },
    uploadPhotoToStorage: async ({ objectPath, bytes, mimeType }) => {
      if (!adminClient) {
        return { ok: false, errorMessage: "Admin client unavailable." };
      }
      const { error } = await adminClient.storage
        .from("private-evidence-originals")
        .upload(objectPath, bytes, {
          contentType: mimeType,
          cacheControl: "3600",
          upsert: false,
        });
      if (error) {
        return { ok: false, errorMessage: error.message };
      }
      return { ok: true };
    },
    removeStorageObject: async (objectPath: string) => {
      if (!adminClient) {
        return;
      }
      try {
        await adminClient.storage.from("private-evidence-originals").remove([objectPath]);
      } catch {
        // Best-effort cleanup if DB commit rejected
      }
    },
    rpcSubmitAnonymousReport: async (params) => {
      if (!adminClient) {
        throw new Error("Admin client unavailable.");
      }
      const { data, error } = await adminClient.rpc("submit_anonymous_hazard_report", params);
      if (error) {
        throw new Error(error.message);
      }
      const row = Array.isArray(data) ? data[0] : data;
      if (!row) {
        throw new Error("Empty anonymous submission response.");
      }
      return row as AnonymousSubmitRpcResult;
    },
  };

  const remoteHostname = info.remoteAddr.transport === "tcp" ? info.remoteAddr.hostname : undefined;
  return await handleSubmitAnonymousRequest(req, deps, remoteHostname);
});
