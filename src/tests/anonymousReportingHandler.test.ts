import { describe, expect, it, vi } from "vitest";
import headersRaw from "../../public/_headers?raw";
import supabaseConfigRaw from "../../supabase/config.jsonc?raw";
import {
  canonicalizeIpForRateLimit,
  computeKeyedIpHash,
  DAILY_LIMIT_EXCEEDED_MESSAGE,
  extractTrustedClientIp,
  handleSubmitAnonymousRequest,
  type AnonymousHandlerDeps,
} from "../../supabase/functions/submit-anonymous-report/handler";

// Minimal valid 1x1 PNG bytes for deterministic binary validation tests
const MINIMAL_VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const SAMPLE_CATEGORY_ID = "11111111-1111-4111-8111-111111111111";

function createStatefulBackendDeps(options?: {
  enabled?: boolean;
  turnstileValid?: boolean;
  maxPerIpDay?: number;
  globalMaxReports?: number;
}) {
  const ipCounts = new Map<string, number>();
  const idempotentRecords = new Map<string, { reportId: string; referenceCode: string }>();
  const uploadedObjects = new Set<string>();
  const storedReports: Array<{
    id: string;
    referenceCode: string;
    ipHash: string;
    description: string | null;
  }> = [];
  const attempts: Array<{ ipHash: string; outcome: string }> = [];
  let seq = 0;

  const envMap: Record<string, string> = {
    ANONYMOUS_REPORTING_ENABLED: options?.enabled === false ? "false" : "true",
    TURNSTILE_SECRET_KEY: "test-turnstile-secret-value-for-unit-tests",
    ANONYMOUS_IP_HASH_PEPPER: "test-pepper-at-least-thirty-two-characters-long",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
    ROADSENSE_TRUSTED_IP_HEADER: "cf-connecting-ip",
    TURNSTILE_EXPECTED_HOSTNAMES: "roadsense.pages.dev,localhost",
  };

  const maxPerDay = options?.maxPerIpDay ?? 3;
  const globalMax = options?.globalMaxReports ?? 150;

  const deps: AnonymousHandlerDeps = {
    getEnv: (name: string) => envMap[name],
    randomUuid: () => {
      seq += 1;
      return `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
    },
    now: () => new Date("2026-12-12T10:00:00Z"),
    verifyTurnstile: vi.fn<AnonymousHandlerDeps["verifyTurnstile"]>(({ token }) => {
      if (options?.turnstileValid === false || token === "bad-token") {
        return Promise.resolve({ ok: false, errorCodes: ["invalid-input-response"] });
      }
      return Promise.resolve({ ok: true, hostname: "roadsense.pages.dev" });
    }),
    rpcPreflight: vi.fn<AnonymousHandlerDeps["rpcPreflight"]>(({ ipHash, idempotencyKey }) => {
      const idemKey = `${ipHash}:${idempotencyKey}`;
      const existing = idempotentRecords.get(idemKey);
      const count = ipCounts.get(ipHash) ?? 0;
      if (existing) {
        return Promise.resolve({
          allowed: true,
          status_code: "already_submitted",
          remaining_quota: Math.max(0, maxPerDay - count),
          max_reports_per_day: maxPerDay,
          max_image_bytes: 1_048_576,
          next_reset_at: "2026-12-13T00:00:00Z",
          existing_report_id: existing.reportId,
          existing_reference_code: existing.referenceCode,
          existing_evidence_status: "pending",
          existing_moderation_state: "pending_review",
          existing_hazard_id: null,
        });
      }
      if (count >= maxPerDay) {
        return Promise.resolve({
          allowed: false,
          status_code: "rate_limited_daily",
          remaining_quota: 0,
          max_reports_per_day: maxPerDay,
          max_image_bytes: 1_048_576,
          next_reset_at: "2026-12-13T00:00:00Z",
          existing_report_id: null,
          existing_reference_code: null,
          existing_evidence_status: null,
          existing_moderation_state: null,
          existing_hazard_id: null,
        });
      }
      if (storedReports.length >= globalMax) {
        return Promise.resolve({
          allowed: false,
          status_code: "global_cap_reached",
          remaining_quota: 0,
          max_reports_per_day: maxPerDay,
          max_image_bytes: 1_048_576,
          next_reset_at: "2026-12-13T00:00:00Z",
          existing_report_id: null,
          existing_reference_code: null,
          existing_evidence_status: null,
          existing_moderation_state: null,
          existing_hazard_id: null,
        });
      }
      return Promise.resolve({
        allowed: true,
        status_code: "allowed",
        remaining_quota: maxPerDay - count,
        max_reports_per_day: maxPerDay,
        max_image_bytes: 1_048_576,
        next_reset_at: "2026-12-13T00:00:00Z",
        existing_report_id: null,
        existing_reference_code: null,
        existing_evidence_status: null,
        existing_moderation_state: null,
        existing_hazard_id: null,
      });
    }),
    rpcRecordAttempt: vi.fn<AnonymousHandlerDeps["rpcRecordAttempt"]>((entry) => {
      attempts.push(entry);
      return Promise.resolve();
    }),
    uploadPhotoToStorage: vi.fn<AnonymousHandlerDeps["uploadPhotoToStorage"]>(({ objectPath }) => {
      uploadedObjects.add(objectPath);
      return Promise.resolve({ ok: true });
    }),
    removeStorageObject: vi.fn<AnonymousHandlerDeps["removeStorageObject"]>((objectPath) => {
      uploadedObjects.delete(objectPath);
      return Promise.resolve();
    }),
    rpcSubmitAnonymousReport: vi.fn<AnonymousHandlerDeps["rpcSubmitAnonymousReport"]>((params) => {
      const ipHash = typeof params.p_ip_hash === "string" ? params.p_ip_hash : "";
      const idempotencyKey =
        typeof params.p_idempotency_key === "string" ? params.p_idempotency_key : "";
      const lat = Number(params.p_latitude);
      const lng = Number(params.p_longitude);
      const count = ipCounts.get(ipHash) ?? 0;

      const idemKey = `${ipHash}:${idempotencyKey}`;
      const existing = idempotentRecords.get(idemKey);
      if (existing) {
        return Promise.resolve({
          accepted: true,
          outcome_code: "already_submitted",
          is_duplicate_idempotency: true,
          report_id: existing.reportId,
          reference_code: existing.referenceCode,
          remaining_quota: Math.max(0, maxPerDay - count),
          next_reset_at: "2026-12-13T00:00:00Z",
          evidence_processing_status: "pending",
          moderation_state: "pending_review",
          hazard_id: null,
          worker_dispatch_result: "idempotent_existing",
        });
      }

      if (lat < 6 || lat > 37 || lng < 68 || lng > 97.5) {
        return Promise.resolve({
          accepted: false,
          outcome_code: "out_of_coverage",
          is_duplicate_idempotency: false,
          report_id: null,
          reference_code: null,
          remaining_quota: Math.max(0, maxPerDay - count),
          next_reset_at: "2026-12-13T00:00:00Z",
          evidence_processing_status: null,
          moderation_state: null,
          hazard_id: null,
          worker_dispatch_result: "rejected",
        });
      }

      if (count >= maxPerDay) {
        return Promise.resolve({
          accepted: false,
          outcome_code: "rate_limited_daily",
          is_duplicate_idempotency: false,
          report_id: null,
          reference_code: null,
          remaining_quota: 0,
          next_reset_at: "2026-12-13T00:00:00Z",
          evidence_processing_status: null,
          moderation_state: null,
          hazard_id: null,
          worker_dispatch_result: "rate_limited",
        });
      }

      const nextCount = count + 1;
      ipCounts.set(ipHash, nextCount);
      const reportId = `aaaa0000-0000-4000-8000-${String(storedReports.length + 1).padStart(12, "0")}`;
      const referenceCode = `RS-ANON-TEST00000${storedReports.length + 1}`.slice(0, 18);
      idempotentRecords.set(idemKey, { reportId, referenceCode });
      storedReports.push({
        id: reportId,
        referenceCode,
        ipHash,
        description: typeof params.p_description === "string" ? params.p_description : null,
      });

      return Promise.resolve({
        accepted: true,
        outcome_code: "accepted",
        is_duplicate_idempotency: false,
        report_id: reportId,
        reference_code: referenceCode,
        remaining_quota: maxPerDay - nextCount,
        next_reset_at: "2026-12-13T00:00:00Z",
        evidence_processing_status: "pending",
        moderation_state: "pending_review",
        hazard_id: null,
        worker_dispatch_result: "dispatched_req_1",
      });
    }),
  };

  return { deps, envMap, ipCounts, storedReports, uploadedObjects, attempts };
}

function buildValidMultipartRequest(overrides?: {
  ip?: string;
  spoofedXff?: string;
  idempotencyKey?: string;
  latitude?: number;
  longitude?: number;
  turnstileToken?: string;
  photoBytes?: Uint8Array;
  photoMime?: string;
  privacyAcknowledged?: string;
  origin?: string;
}) {
  const fd = new FormData();
  fd.set("categoryId", SAMPLE_CATEGORY_ID);
  fd.set("latitude", String(overrides?.latitude ?? 17.385));
  fd.set("longitude", String(overrides?.longitude ?? 78.4867));
  fd.set("locationSource", "manual_pin");
  fd.set("privacyAcknowledged", overrides?.privacyAcknowledged ?? "true");
  fd.set(
    "clientIdempotencyKey",
    overrides?.idempotencyKey ?? "99999999-9999-4999-8999-999999999999",
  );
  fd.set("captureSource", "camera_capture");
  fd.set("turnstileToken", overrides?.turnstileToken ?? "valid-turnstile-token");
  fd.set("description", "Large pothole near main junction");

  const photoBytes = (overrides?.photoBytes ?? MINIMAL_VALID_PNG).slice();
  const file = new File([photoBytes], "pothole.png", {
    type: overrides?.photoMime ?? "image/png",
  });
  fd.set("photo", file, "pothole.png");

  const headers = new Headers();
  headers.set("Origin", overrides?.origin ?? "https://roadsense.pages.dev");
  if (overrides?.ip) {
    headers.set("cf-connecting-ip", overrides.ip);
  }
  if (overrides?.spoofedXff) {
    headers.set("x-forwarded-for", overrides.spoofedXff);
  }

  return {
    method: "POST",
    headers,
    formData: () => Promise.resolve(fd),
  } as unknown as Request;
}

describe("Phase 18 Edge Function Handler & Abuse Protection", () => {
  it("canonicalizes IPs safely, masks IPv6 /64 prefixes, and ignores untrusted client headers", async () => {
    expect(canonicalizeIpForRateLimit("10.0.0.5", false)).toBeNull();
    expect(canonicalizeIpForRateLimit("127.0.0.1", false)).toBeNull();
    expect(canonicalizeIpForRateLimit("::ffff:203.0.113.45", false)).toEqual({
      rawIp: "203.0.113.45",
      rateLimitKey: "v4:203.0.113.45",
    });

    const v6a = canonicalizeIpForRateLimit("2401:4900:1c2a:3b4c::1111", false);
    const v6b = canonicalizeIpForRateLimit("2401:4900:1c2a:3b4c:9abc:def0:1234:5678", false);
    expect(v6a?.rateLimitKey).toBe("v6_64:2401:4900:1c2a:3b4c::/64");
    expect(v6b?.rateLimitKey).toBe(v6a?.rateLimitKey);

    const headers = new Headers({
      "x-client-ip": "1.2.3.4",
      "x-forwarded-for": "8.8.8.8, 198.51.100.22",
      "cf-connecting-ip": "203.0.113.77",
    });
    expect(
      extractTrustedClientIp(headers, { trustedHeaderName: "cf-connecting-ip" })?.rateLimitKey,
    ).toBe("v4:203.0.113.77");

    const missingTrusted = new Headers({
      "x-client-ip": "1.2.3.4",
      "x-real-ip": "203.0.113.99",
      "x-forwarded-for": "8.8.8.8",
    });
    expect(
      extractTrustedClientIp(missingTrusted, { trustedHeaderName: "cf-connecting-ip" }),
    ).toBeNull();
    // Even if trustedHeaderName is unset in production mode, never fall back to forwarding headers or remoteAddr
    expect(
      extractTrustedClientIp(missingTrusted, { remoteAddrHostname: "203.0.113.50" }),
    ).toBeNull();

    for (const invalidCf of [
      "",
      "not-an-ip",
      "127.0.0.1",
      "10.0.0.1",
      "203.0.113.1, 203.0.113.2",
      "::1",
    ]) {
      const h = new Headers({
        "x-real-ip": "203.0.113.99",
        "x-forwarded-for": "203.0.113.88",
      });
      if (invalidCf) {
        h.set("cf-connecting-ip", invalidCf);
      }
      expect(
        extractTrustedClientIp(h, {
          trustedHeaderName: "cf-connecting-ip",
          remoteAddrHostname: "203.0.113.50",
        }),
      ).toBeNull();
    }

    const hashA = await computeKeyedIpHash("secret-pepper-value", "v4:203.0.113.77");
    const hashB = await computeKeyedIpHash("different-pepper", "v4:203.0.113.77");
    expect(hashA).toMatch(/^[0-9a-f]{64}$/);
    expect(hashA).not.toBe(hashB);
    expect(hashA).not.toContain("203.0.113.77");
  });

  it("enforces fail-closed feature flag, Turnstile check, binary image verification, and India bounds on the Edge handler", async () => {
    const disabledBackend = createStatefulBackendDeps({ enabled: false });
    const resDisabled = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({ ip: "203.0.113.10" }),
      disabledBackend.deps,
    );
    expect(resDisabled.status).toBe(503);
    expect(disabledBackend.storedReports).toHaveLength(0);

    const badTurnstileBackend = createStatefulBackendDeps({ turnstileValid: false });
    const resTurnstile = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({ ip: "203.0.113.10", turnstileToken: "bad-token" }),
      badTurnstileBackend.deps,
    );
    expect(resTurnstile.status).toBe(403);
    expect(badTurnstileBackend.uploadedObjects.size).toBe(0);
    expect(badTurnstileBackend.storedReports).toHaveLength(0);

    const ipCheckBackend = createStatefulBackendDeps();
    const missingCfReq = buildValidMultipartRequest({ spoofedXff: "203.0.113.88" });
    missingCfReq.headers.set("x-real-ip", "203.0.113.77");
    const resMissingCf = await handleSubmitAnonymousRequest(
      missingCfReq,
      ipCheckBackend.deps,
      "203.0.113.50",
    );
    expect(resMissingCf.status).toBe(503);
    expect(((await resMissingCf.json()) as { error: string }).error).toBe(
      "trusted_network_identity_unavailable",
    );

    const invalidCfReq = buildValidMultipartRequest({
      ip: "not-a-valid-ip",
      spoofedXff: "203.0.113.88",
    });
    const resInvalidCf = await handleSubmitAnonymousRequest(
      invalidCfReq,
      ipCheckBackend.deps,
      "203.0.113.50",
    );
    expect(resInvalidCf.status).toBe(503);
    expect(((await resInvalidCf.json()) as { error: string }).error).toBe(
      "trusted_network_identity_unavailable",
    );
    expect(ipCheckBackend.uploadedObjects.size).toBe(0);
    expect(ipCheckBackend.storedReports).toHaveLength(0);

    const backend = createStatefulBackendDeps();
    const resFakeImg = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({
        ip: "203.0.113.10",
        photoBytes: new TextEncoder().encode("not an image file"),
        photoMime: "image/jpeg",
      }),
      backend.deps,
    );
    expect(resFakeImg.status).toBe(400);
    expect(backend.uploadedObjects.size).toBe(0);

    const resOutOfIndia = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({
        ip: "203.0.113.10",
        latitude: 51.5072,
        longitude: -0.1276,
      }),
      backend.deps,
    );
    expect(resOutOfIndia.status).toBe(400);
    expect(backend.uploadedObjects.size).toBe(0);
    expect(backend.storedReports).toHaveLength(0);
  });

  it("accepts first 3 reports per IP per day, preserves idempotency on retries, blocks the 4th, and enforces concurrent atomic limits", async () => {
    const backend = createStatefulBackendDeps({ maxPerIpDay: 3 });

    const key1 = "11111111-1111-4111-8111-000000000001";
    const r1 = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({ ip: "203.0.113.55", idempotencyKey: key1 }),
      backend.deps,
    );
    const body1 = (await r1.json()) as {
      ok: boolean;
      referenceCode: string;
      reportId: string;
      remainingDailyReports: number;
    };
    expect(r1.status).toBe(201);
    expect(body1.ok).toBe(true);
    expect(body1.referenceCode).toMatch(/^RS-ANON-/);
    expect(body1.remainingDailyReports).toBe(2);

    const r1Retry = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({ ip: "203.0.113.55", idempotencyKey: key1 }),
      backend.deps,
    );
    const body1Retry = (await r1Retry.json()) as {
      ok: boolean;
      isIdempotentReplay: boolean;
      referenceCode: string;
      remainingDailyReports: number;
    };
    expect(r1Retry.status).toBe(200);
    expect(body1Retry.isIdempotentReplay).toBe(true);
    expect(body1Retry.referenceCode).toBe(body1.referenceCode);
    expect(body1Retry.remainingDailyReports).toBe(2);

    const r2 = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({
        ip: "203.0.113.55",
        idempotencyKey: "11111111-1111-4111-8111-000000000002",
      }),
      backend.deps,
    );
    expect(r2.status).toBe(201);

    const r3 = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({
        ip: "203.0.113.55",
        idempotencyKey: "11111111-1111-4111-8111-000000000003",
      }),
      backend.deps,
    );
    expect(r3.status).toBe(201);

    const r4 = await handleSubmitAnonymousRequest(
      buildValidMultipartRequest({
        ip: "203.0.113.55",
        idempotencyKey: "11111111-1111-4111-8111-000000000004",
      }),
      backend.deps,
    );
    const body4 = (await r4.json()) as { ok: boolean; error: string; message: string };
    expect(r4.status).toBe(429);
    expect(body4.ok).toBe(false);
    expect(body4.error).toBe("daily_limit_reached");
    expect(body4.message).toBe(DAILY_LIMIT_EXCEEDED_MESSAGE);
    expect(backend.storedReports).toHaveLength(3);
    expect(backend.uploadedObjects.size).toBe(3);

    const concurrentResponses = await Promise.all(
      [1, 2, 3, 4, 5].map((idx) =>
        handleSubmitAnonymousRequest(
          buildValidMultipartRequest({
            ip: "198.51.100.88",
            idempotencyKey: `22222222-2222-4222-8222-00000000000${idx}`,
          }),
          backend.deps,
        ),
      ),
    );
    const statuses = concurrentResponses.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
    expect(backend.storedReports).toHaveLength(6);
    expect(backend.uploadedObjects.size).toBe(6);
  });

  function stripJsonc(raw: string): string {
    let out = "";
    let inString = false;
    let escaped = false;
    let inLineComment = false;
    let inBlockComment = false;

    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i] ?? "";
      const next = raw[i + 1] ?? "";

      if (inLineComment) {
        if (ch === "\n") {
          inLineComment = false;
          out += ch;
        }
        continue;
      }

      if (inBlockComment) {
        if (ch === "*" && next === "/") {
          inBlockComment = false;
          i++;
        }
        continue;
      }

      if (inString) {
        out += ch;
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === "/" && next === "/") {
        inLineComment = true;
        i++;
        continue;
      }
      if (ch === "/" && next === "*") {
        inBlockComment = true;
        i++;
        continue;
      }
      if (ch === '"') {
        inString = true;
      }
      out += ch;
    }

    // Strip trailing commas before closing object/array braces outside string literals
    let normalized = "";
    inString = false;
    escaped = false;
    for (let i = 0; i < out.length; i++) {
      const ch = out[i] ?? "";
      if (inString) {
        normalized += ch;
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        normalized += ch;
        continue;
      }
      if (ch === ",") {
        let j = i + 1;
        while (j < out.length && /\s/.test(out[j] ?? "")) {
          j++;
        }
        if (out[j] === "}" || out[j] === "]") {
          continue;
        }
      }
      normalized += ch;
    }

    return normalized;
  }

  it("reconciles supabase/config.jsonc without conflicting config.toml and configures strict Turnstile CSP directives", () => {
    const legacyTomlFiles = import.meta.glob("../../supabase/config.toml");
    expect(Object.keys(legacyTomlFiles)).toHaveLength(0);

    const parsedConfig = JSON.parse(stripJsonc(supabaseConfigRaw)) as {
      functions?: Record<string, { verify_jwt?: boolean }>;
    };
    expect(parsedConfig.functions?.["submit-anonymous-report"]?.verify_jwt).toBe(false);
    expect(parsedConfig.functions?.["delete-my-account"]).toBeUndefined();
    expect(parsedConfig.functions?.["process-evidence-queue"]).toBeUndefined();

    const cspLine = headersRaw
      .split(/\r?\n/)
      .find((line: string) => line.trim().startsWith("Content-Security-Policy:"));
    expect(cspLine).toBeDefined();
    expect(cspLine).toMatch(/script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(cspLine).toMatch(/frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(cspLine).toMatch(/connect-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(cspLine).toContain("object-src 'none'");
    expect(cspLine).toContain("frame-ancestors 'none'");
    expect(cspLine).toContain("base-uri 'self'");
    expect(cspLine).toContain("form-action 'self'");
    expect(cspLine).not.toContain("unsafe-eval");
  });
});
