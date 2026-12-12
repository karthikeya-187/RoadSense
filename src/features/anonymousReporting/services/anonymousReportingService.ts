import { getLazySupabaseClient } from "@/features/auth/services/authService";
import { publicSupabaseConfig } from "@/lib/supabase/config";
import type {
  AnonymousReportingErrorCode,
  AnonymousReportingServiceResult,
  AnonymousReportingStatus,
  AnonymousReportSubmissionInput,
  SubmittedAnonymousReportResult,
} from "@/features/anonymousReporting/types";

export const DAILY_LIMIT_REACHED_FALLBACK_MESSAGE =
  "You have reached the daily limit of 3 anonymous reports. Please try again tomorrow.";

interface EdgeAnonymousResponse {
  ok?: boolean;
  error?: string;
  message?: string;
  isIdempotentReplay?: boolean;
  reportId?: string;
  referenceCode?: string;
  evidenceProcessingStatus?: string | null;
  moderationState?: string | null;
  hazardId?: string | null;
  remainingDailyReports?: number;
  nextResetAt?: string | null;
}

export function mapAnonymousErrorCode(
  errorKey: string | undefined,
  statusCode: number,
  rawMessage?: string,
): { code: AnonymousReportingErrorCode; message: string } {
  const codeRaw = (errorKey ?? "").trim().toLowerCase();
  const msg = rawMessage?.trim() ?? "";

  if (codeRaw === "daily_limit_reached") {
    return {
      code: "daily_limit_reached",
      message: msg || DAILY_LIMIT_REACHED_FALLBACK_MESSAGE,
    };
  }
  if (codeRaw === "too_many_requests" || codeRaw === "rate_limited_burst") {
    return {
      code: "rate_limit_burst",
      message: msg || "Too many attempts in a short window. Please wait a few minutes.",
    };
  }
  if (codeRaw === "anonymous_reporting_disabled" || codeRaw === "disabled") {
    return {
      code: "disabled",
      message: msg || "Anonymous hazard reporting is currently disabled.",
    };
  }
  if (codeRaw === "global_capacity_reached" || codeRaw === "global_cap_reached") {
    return {
      code: "global_cap",
      message:
        msg || "Daily anonymous reporting capacity has been reached. Please try again tomorrow.",
    };
  }
  if (
    codeRaw === "turnstile_verification_failed" ||
    codeRaw === "turnstile_hostname_mismatch" ||
    codeRaw === "turnstile_token_required"
  ) {
    return {
      code: "turnstile_failed",
      message: msg || "Security verification did not pass. Please complete the check again.",
    };
  }
  if (codeRaw === "out_of_coverage") {
    return {
      code: "out_of_coverage",
      message: msg || "Selected coordinates lie outside supported India coverage.",
    };
  }
  if (codeRaw === "image_too_large") {
    return {
      code: "image_too_large",
      message: msg || "Photograph exceeds the maximum allowed size of 1 MiB.",
    };
  }
  if (statusCode === 400 || codeRaw.startsWith("invalid_") || codeRaw.includes("required")) {
    return {
      code: "validation",
      message: msg || "Please review the report details and try again.",
    };
  }
  if (statusCode === 503) {
    return {
      code: "disabled",
      message: msg || "Anonymous hazard reporting is temporarily unavailable.",
    };
  }
  return {
    code: "unknown",
    message: msg || "Unable to submit report right now.",
  };
}

export async function fetchAnonymousReportingStatus(): Promise<
  AnonymousReportingServiceResult<AnonymousReportingStatus>
> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  try {
    const { data, error } = await client.rpc("get_anonymous_reporting_public_status");
    if (error) {
      return {
        ok: false,
        data: null,
        errorCode: "unknown",
        errorMessage: error.message,
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return {
        ok: true,
        errorCode: null,
        errorMessage: null,
        data: {
          isEnabled: false,
          maxReportsPerIpPerDay: 3,
          maxImageBytes: 1_048_576,
          resetTimezone: "UTC",
          nextResetAt: new Date().toISOString(),
        },
      };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        isEnabled: Boolean(row.is_enabled),
        maxReportsPerIpPerDay: Number(row.max_reports_per_ip_per_day ?? 3),
        maxImageBytes: Number(row.max_image_bytes ?? 1_048_576),
        resetTimezone: row.reset_timezone ?? "UTC",
        nextResetAt: row.next_reset_at ?? new Date().toISOString(),
      },
    };
  } catch (err) {
    return {
      ok: false,
      data: null,
      errorCode: "network",
      errorMessage: err instanceof Error ? err.message : "Network error",
    };
  }
}

export async function submitAnonymousHazardReport(
  input: AnonymousReportSubmissionInput,
): Promise<AnonymousReportingServiceResult<SubmittedAnonymousReportResult>> {
  if (!publicSupabaseConfig.url || !publicSupabaseConfig.publishableKey) {
    return {
      ok: false,
      data: null,
      errorCode: "config_missing",
      errorMessage: "Backend configuration missing.",
    };
  }

  const formData = new FormData();
  formData.set("categoryId", input.categoryId);
  formData.set("latitude", String(input.latitude));
  formData.set("longitude", String(input.longitude));
  formData.set("locationSource", input.locationSource);
  if (input.gpsAccuracyMeters !== null && Number.isFinite(input.gpsAccuracyMeters)) {
    formData.set("gpsAccuracyMeters", String(input.gpsAccuracyMeters));
  }
  if (input.clientCapturedAt) {
    formData.set("clientCapturedAt", input.clientCapturedAt);
  }
  if (input.description) {
    formData.set("description", input.description);
  }
  formData.set("privacyAcknowledged", String(input.privacyAcknowledged));
  formData.set("clientIdempotencyKey", input.idempotencyKey);
  formData.set("captureSource", input.image.captureSource);
  if (input.image.perceptualHash) {
    formData.set("perceptualHash", input.image.perceptualHash);
  }
  if (input.image.perceptualHashAlgorithm) {
    formData.set("perceptualHashAlgorithm", input.image.perceptualHashAlgorithm);
  }
  formData.set("turnstileToken", input.turnstileToken);

  const fileName = `hazard-evidence.${input.image.fileExtension}`;
  formData.set("photo", input.image.blob, fileName);

  const endpointUrl = `${publicSupabaseConfig.url}/functions/v1/submit-anonymous-report`;

  try {
    const response = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        apikey: publicSupabaseConfig.publishableKey,
      },
      body: formData,
    });

    let payload: EdgeAnonymousResponse = {};
    try {
      payload = (await response.json()) as EdgeAnonymousResponse;
    } catch {
      payload = {};
    }

    if (!response.ok || payload.ok !== true || !payload.reportId || !payload.referenceCode) {
      const mapped = mapAnonymousErrorCode(payload.error, response.status, payload.message);
      return {
        ok: false,
        data: null,
        errorCode: mapped.code,
        errorMessage: mapped.message,
        nextResetAt: payload.nextResetAt ?? null,
      };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        reportId: payload.reportId,
        referenceCode: payload.referenceCode,
        isIdempotentReplay: Boolean(payload.isIdempotentReplay),
        evidenceProcessingStatus: payload.evidenceProcessingStatus ?? null,
        moderationState: payload.moderationState ?? null,
        hazardId: payload.hazardId ?? null,
        remainingDailyReports: Number(payload.remainingDailyReports ?? 0),
        nextResetAt: payload.nextResetAt ?? null,
      },
    };
  } catch (err) {
    return {
      ok: false,
      data: null,
      errorCode: "network",
      errorMessage: err instanceof Error ? err.message : "Network connection interrupted.",
    };
  }
}
