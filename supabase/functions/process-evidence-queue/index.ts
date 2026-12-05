import { createClient } from "@supabase/supabase-js";
import { Image } from "imagescript";
import {
  computeDHashFrom9x8Rgba,
  downsampleAreaRgba,
  EvidenceBinaryValidationError,
  MAX_EVIDENCE_BYTES,
  orientedDimensions,
  timingSafeEqual,
  validateEvidenceImageHeaders,
} from "./binaryInspector.ts";

interface ClaimedEvidenceJob {
  job_id: string;
  lease_token: string;
  attempt_count: number;
  max_attempts: number;
  report_id: string | null;
  repair_claim_id: string | null;
  job_kind: string;
  image_id: string;
  storage_bucket: string;
  storage_object_path: string;
  expected_mime_type: string;
  expected_file_size_bytes: number;
  expected_sha256: string;
  client_perceptual_hash: string | null;
  client_width_px: number | null;
  client_height_px: number | null;
}

interface WorkerRequestPayload {
  source?: string;
  max_jobs?: number;
  lease_seconds?: number;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
}

function orient9x8Rgba(rawRgba: Uint8Array, orientation: number | null): Uint8Array {
  if (!orientation || orientation === 1) {
    return rawRgba;
  }

  const out = new Uint8Array(9 * 8 * 4);
  const swapAxes = orientation >= 5 && orientation <= 8;
  const rawW = swapAxes ? 8 : 9;
  const rawH = swapAxes ? 9 : 8;

  for (let y = 0; y < rawH; y++) {
    for (let x = 0; x < rawW; x++) {
      let ox = x;
      let oy = y;
      switch (orientation) {
        case 2:
          ox = 8 - x;
          oy = y;
          break;
        case 3:
          ox = 8 - x;
          oy = 7 - y;
          break;
        case 4:
          ox = x;
          oy = 7 - y;
          break;
        case 5:
          ox = y;
          oy = x;
          break;
        case 6:
          ox = 8 - y;
          oy = x;
          break;
        case 7:
          ox = 8 - y;
          oy = 7 - x;
          break;
        case 8:
          ox = y;
          oy = 7 - x;
          break;
      }

      const src = (y * rawW + x) * 4;
      const dst = (oy * 9 + ox) * 4;
      out[dst] = rawRgba[src]!;
      out[dst + 1] = rawRgba[src + 1]!;
      out[dst + 2] = rawRgba[src + 2]!;
      out[dst + 3] = rawRgba[src + 3]!;
    }
  }
  return out;
}

function isStorageNotFoundError(err: { statusCode?: string | number; message?: string }): boolean {
  const code = String(err.statusCode ?? "");
  const msg = (err.message ?? "").toLowerCase();
  return (
    code === "404" ||
    (code === "400" && msg.includes("not found")) ||
    msg.includes("object not found")
  );
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") {
    return jsonResponse({ ok: false, error: "method_not_allowed" }, 405);
  }

  const expectedSecret = Deno.env.get("EVIDENCE_WORKER_SECRET")?.trim() ?? "";
  if (!expectedSecret) {
    return jsonResponse({ ok: false, error: "worker_not_configured" }, 503);
  }

  const providedSecret = req.headers.get("x-roadsense-worker-secret")?.trim() ?? "";
  if (!providedSecret || !timingSafeEqual(providedSecret, expectedSecret)) {
    return jsonResponse({ ok: false, error: "unauthorized" }, 401);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim() ?? "";
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonResponse({ ok: false, error: "supabase_env_missing" }, 503);
  }

  let payload: WorkerRequestPayload = {};
  try {
    const rawBody = await req.text();
    if (rawBody.trim().length > 0) {
      payload = JSON.parse(rawBody) as WorkerRequestPayload;
    }
  } catch {
    return jsonResponse({ ok: false, error: "invalid_json_payload" }, 400);
  }

  const maxJobs = Math.min(Math.max(Math.trunc(payload.max_jobs ?? 1), 1), 3);
  const leaseSeconds = Math.min(Math.max(Math.trunc(payload.lease_seconds ?? 90), 30), 180);
  const workerId = `edge-${crypto.randomUUID().slice(0, 8)}`;
  const fnStartedAt = performance.now();

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });

  const { data: claimedRows, error: claimError } = await supabase.rpc(
    "worker_claim_evidence_jobs",
    {
      p_worker_id: workerId,
      p_limit: maxJobs,
      p_lease_seconds: leaseSeconds,
    },
  );

  if (claimError) {
    return jsonResponse(
      { ok: false, error: "claim_failed", detail: claimError.message.slice(0, 120) },
      500,
    );
  }

  const jobs = (Array.isArray(claimedRows) ? claimedRows : []) as ClaimedEvidenceJob[];
  if (jobs.length === 0) {
    return jsonResponse({
      ok: true,
      worker_id: workerId,
      claimed: 0,
      processed: 0,
      wall_ms: Math.round(performance.now() - fnStartedAt),
      results: [],
    });
  }

  const results: Array<Record<string, unknown>> = [];

  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]!;
    const jobStartedAt = performance.now();
    const fnElapsedMs = jobStartedAt - fnStartedAt;

    // Guard Edge Function 2,000 ms CPU / runtime limit cleanly so no lease is left dangling
    if (i > 0 && fnElapsedMs > 650) {
      await supabase.rpc("worker_complete_evidence_job", {
        p_job_id: job.job_id,
        p_lease_token: job.lease_token,
        p_outcome: "transient_failure",
        p_error_code: "worker_budget_deferred",
        p_error_summary: "Deferred to next scheduled batch to keep execution within worker budget.",
        p_wall_ms: Math.round(performance.now() - jobStartedAt),
      });
      results.push({ job_id: job.job_id, outcome: "deferred" });
      continue;
    }

    try {
      const { data: blob, error: downloadError } = await supabase.storage
        .from(job.storage_bucket)
        .download(job.storage_object_path);

      if (downloadError || !blob) {
        const isMissing = downloadError ? isStorageNotFoundError(downloadError) : false;
        const { data: doneRow } = await supabase.rpc("worker_complete_evidence_job", {
          p_job_id: job.job_id,
          p_lease_token: job.lease_token,
          p_outcome: isMissing ? "invalid_evidence" : "transient_failure",
          p_error_code: isMissing ? "storage_object_missing" : "storage_download_failed",
          p_error_summary: isMissing
            ? "Private evidence object is missing from storage."
            : "Temporary storage download failure while fetching evidence.",
          p_wall_ms: Math.round(performance.now() - jobStartedAt),
        });
        results.push({
          job_id: job.job_id,
          outcome: isMissing ? "invalid_evidence" : "transient_failure",
          db: doneRow?.[0] ?? null,
        });
        continue;
      }

      if (blob.size <= 0 || blob.size > MAX_EVIDENCE_BYTES) {
        const { data: doneRow } = await supabase.rpc("worker_complete_evidence_job", {
          p_job_id: job.job_id,
          p_lease_token: job.lease_token,
          p_outcome: "invalid_evidence",
          p_actual_byte_size: blob.size,
          p_error_code: blob.size <= 0 ? "empty_evidence_file" : "evidence_exceeds_byte_limit",
          p_error_summary: `Downloaded file byte length (${blob.size}) violates allowed size constraints.`,
          p_wall_ms: Math.round(performance.now() - jobStartedAt),
        });
        results.push({ job_id: job.job_id, outcome: "invalid_evidence", db: doneRow?.[0] ?? null });
        continue;
      }

      const bytes = new Uint8Array(await blob.arrayBuffer());
      const inspected = await validateEvidenceImageHeaders(bytes, job.expected_mime_type);

      let decoded: Image;
      try {
        decoded = await Image.decode(bytes);
      } catch (decodeErr) {
        throw new EvidenceBinaryValidationError(
          "pixel_decode_failed",
          decodeErr instanceof Error
            ? decodeErr.message.slice(0, 120)
            : "Image pixel decode failed.",
          "invalid_evidence",
        );
      }

      const oriented = orientedDimensions(
        inspected.headerWidth,
        inspected.headerHeight,
        inspected.exifOrientation,
      );
      const rawDecodedWidth = decoded.width;
      const rawDecodedHeight = decoded.height;
      const alreadyOriented =
        rawDecodedWidth === oriented.width && rawDecodedHeight === oriented.height;
      const matchesRawHeader =
        rawDecodedWidth === inspected.headerWidth && rawDecodedHeight === inspected.headerHeight;

      if (!alreadyOriented && !matchesRawHeader) {
        throw new EvidenceBinaryValidationError(
          "header_decoded_dimension_mismatch",
          `Header ${inspected.headerWidth}x${inspected.headerHeight} (oriented ${oriented.width}x${oriented.height}) mismatches decoded ${rawDecodedWidth}x${rawDecodedHeight}.`,
          "invalid_evidence",
        );
      }

      // ImageScript auto-orients EXIF 1..8 across JPEG, PNG, and WebP.
      // Only apply orient9x8Rgba if decoded dims remained raw header dimensions with 90/270 rotation.
      let rgba9x8: Uint8Array;
      if (alreadyOriented) {
        rgba9x8 = downsampleAreaRgba(decoded.bitmap, rawDecodedWidth, rawDecodedHeight, 9, 8);
      } else {
        const swapAxes =
          inspected.exifOrientation !== null &&
          inspected.exifOrientation >= 5 &&
          inspected.exifOrientation <= 8;
        const resized = downsampleAreaRgba(
          decoded.bitmap,
          rawDecodedWidth,
          rawDecodedHeight,
          swapAxes ? 8 : 9,
          swapAxes ? 9 : 8,
        );
        rgba9x8 = orient9x8Rgba(resized, inspected.exifOrientation);
      }
      const serverDhash = computeDHashFrom9x8Rgba(rgba9x8);

      const wallMs = Math.round(performance.now() - jobStartedAt);

      const { data: completeRows, error: completeErr } = await supabase.rpc(
        "worker_complete_evidence_job",
        {
          p_job_id: job.job_id,
          p_lease_token: job.lease_token,
          p_outcome: "completed",
          p_actual_byte_size: inspected.byteSize,
          p_decoded_width: oriented.width,
          p_decoded_height: oriented.height,
          p_server_sha256: inspected.sha256Hex,
          p_server_dhash: serverDhash,
          p_dhash_algorithm: "dhash_v2",
          p_exif_present: inspected.exifPresent,
          p_exif_gps_present: inspected.exifGpsPresent,
          p_exif_orientation: inspected.exifOrientation,
          p_error_code: null,
          p_error_summary: inspected.notes.length > 0 ? inspected.notes.join(",") : null,
          p_cpu_ms: wallMs,
          p_wall_ms: wallMs,
        },
      );

      if (completeErr) {
        throw new Error(`DB completion failed: ${completeErr.message.slice(0, 120)}`);
      }

      results.push({
        job_id: job.job_id,
        job_kind: job.job_kind ?? "hazard_report",
        outcome: "completed",
        wall_ms: wallMs,
        exif_present: inspected.exifPresent,
        db: completeRows?.[0] ?? null,
      });
    } catch (err) {
      const wallMs = Math.round(performance.now() - jobStartedAt);
      const isBinaryErr = err instanceof EvidenceBinaryValidationError;
      const outcome = isBinaryErr ? err.outcome : "transient_failure";
      const code = isBinaryErr ? err.code : "unexpected_worker_error";
      const msg = err instanceof Error ? err.message.slice(0, 240) : "Unknown worker failure.";

      const { data: errComplete } = await supabase.rpc("worker_complete_evidence_job", {
        p_job_id: job.job_id,
        p_lease_token: job.lease_token,
        p_outcome: outcome,
        p_error_code: code,
        p_error_summary: msg,
        p_cpu_ms: wallMs,
        p_wall_ms: wallMs,
      });

      results.push({
        job_id: job.job_id,
        outcome,
        error_code: code,
        wall_ms: wallMs,
        db: errComplete?.[0] ?? null,
      });
    }
  }

  return jsonResponse({
    ok: true,
    worker_id: workerId,
    claimed: jobs.length,
    processed: results.length,
    wall_ms: Math.round(performance.now() - fnStartedAt),
    results,
  });
});
