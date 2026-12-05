import {
  getLazySupabaseClient,
  signOutRoadSenseSession,
} from "@/features/auth/services/authService";
import type {
  AccountDeletionResult,
  LegalOnboardingResult,
  MyPrivacyReportRecord,
  PrivacyPreferencesResult,
  PrivacyReportCategory,
  PrivacyReportStatus,
  PrivacyReportSubmissionResult,
  PrivacyReportTargetType,
  PrivacyServiceResult,
  SubmitPrivacyReportInput,
} from "@/features/privacy/types";

function mapPrivacyError(
  rawMessage: string | undefined,
  statusCode?: number,
): {
  code: PrivacyServiceResult<never>["errorCode"];
  message: string;
} {
  const msg = rawMessage?.trim() ?? "";
  const lower = msg.toLowerCase();

  if (
    statusCode === 401 ||
    lower.includes("authentication is required") ||
    lower.includes("invalid_or_expired_session") ||
    lower.includes("jwt")
  ) {
    return { code: "unauthenticated", message: msg };
  }
  if (lower.includes("rate limit") || lower.includes("submission limit")) {
    return { code: "rate_limit", message: msg };
  }
  if (lower.includes("explicit_confirmation_required") || lower.includes("type delete")) {
    return { code: "confirmation_required", message: msg };
  }
  if (
    lower.includes("invalid") ||
    lower.includes("between") ||
    lower.includes("required") ||
    lower.includes("does not exist")
  ) {
    return { code: "validation", message: msg };
  }
  if (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network")
  ) {
    return { code: "network", message: msg };
  }

  return { code: "unknown", message: msg || "Unexpected privacy service error." };
}

export async function recordMyLegalOnboarding(params: {
  termsVersion: string;
  optionalPrivacyConsent: boolean;
}): Promise<PrivacyServiceResult<LegalOnboardingResult>> {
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
    const { data, error } = await client.rpc("record_my_legal_onboarding", {
      p_terms_version: params.termsVersion,
      p_optional_privacy_consent: params.optionalPrivacyConsent,
    });
    if (error) {
      const mapped = mapPrivacyError(error.message);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: false, data: null, errorCode: "unknown", errorMessage: "No record returned." };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        profileId: row.profile_id,
        termsAcceptedVersion: row.terms_accepted_version,
        termsAcceptedAt: row.terms_accepted_at,
        privacyNoticeAcknowledgedAt: row.privacy_notice_acknowledged_at,
        optionalPrivacyUpdatesConsent: row.optional_privacy_updates_consent,
        optionalPrivacyConsentUpdatedAt: row.optional_privacy_consent_updated_at,
      },
    };
  } catch (err) {
    const mapped = mapPrivacyError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
  }
}

export async function updateMyPrivacyPreferences(
  optionalPrivacyConsent: boolean,
): Promise<PrivacyServiceResult<PrivacyPreferencesResult>> {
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
    const { data, error } = await client.rpc("update_my_privacy_preferences", {
      p_optional_privacy_consent: optionalPrivacyConsent,
    });
    if (error) {
      const mapped = mapPrivacyError(error.message);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: false, data: null, errorCode: "unknown", errorMessage: "No record returned." };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        profileId: row.profile_id,
        optionalPrivacyUpdatesConsent: row.optional_privacy_updates_consent,
        optionalPrivacyConsentUpdatedAt: row.optional_privacy_consent_updated_at,
      },
    };
  } catch (err) {
    const mapped = mapPrivacyError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
  }
}

export async function submitPrivacyOrContentReport(
  input: SubmitPrivacyReportInput,
): Promise<PrivacyServiceResult<PrivacyReportSubmissionResult>> {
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
    const cleanEmail = input.contactEmail?.trim() || undefined;
    const { data, error } = await client.rpc("submit_privacy_or_content_report", {
      p_target_type: input.targetType,
      p_report_category: input.reportCategory,
      p_details: input.details.trim(),
      p_target_hazard_id: input.targetHazardId ?? undefined,
      p_contact_email: cleanEmail,
    });

    if (error) {
      const mapped = mapPrivacyError(error.message);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: false, data: null, errorCode: "unknown", errorMessage: "No record returned." };
    }
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        reportId: row.report_id,
        status: row.status as PrivacyReportStatus,
        createdAt: row.created_at,
      },
    };
  } catch (err) {
    const mapped = mapPrivacyError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
  }
}

export async function fetchMyPrivacyAndContentReports(): Promise<
  PrivacyServiceResult<MyPrivacyReportRecord[]>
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
    const { data, error } = await client.rpc("get_my_privacy_and_content_reports");
    if (error) {
      const mapped = mapPrivacyError(error.message);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }

    const rows = Array.isArray(data) ? data : [];
    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: rows.map((row) => ({
        reportId: row.report_id,
        targetType: row.target_type as PrivacyReportTargetType,
        targetHazardId: row.target_hazard_id,
        reportCategory: row.report_category as PrivacyReportCategory,
        details: row.details,
        status: row.status as PrivacyReportStatus,
        resolutionSummary: row.resolution_summary,
        reviewedAt: row.reviewed_at,
        createdAt: row.created_at,
      })),
    };
  } catch (err) {
    const mapped = mapPrivacyError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
  }
}

/**
 * Invokes the authenticated `delete-my-account` Edge Function to remove Storage evidence
 * binaries, anonymize canonical telemetry, purge profile/identity data, and delete auth user.
 */
export async function executeSelfServiceAccountDeletion(params: {
  confirmationText: string;
  acknowledged: boolean;
}): Promise<PrivacyServiceResult<AccountDeletionResult>> {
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
    const response = (await client.functions.invoke<Record<string, unknown>>("delete-my-account", {
      body: {
        confirmationText: params.confirmationText.trim(),
        acknowledged: params.acknowledged,
      },
    })) as { data: Record<string, unknown> | null; error: unknown };

    const { data, error: rawError } = response;
    if (rawError) {
      const errorMessage =
        typeof rawError === "object" &&
        rawError !== null &&
        "message" in rawError &&
        typeof rawError.message === "string"
          ? rawError.message
          : undefined;
      const mapped = mapPrivacyError(errorMessage);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }

    if (!data || data.ok !== true) {
      const errCodeRaw = typeof data?.error === "string" ? data.error : undefined;
      const errMsgRaw = typeof data?.message === "string" ? data.message : errCodeRaw;
      const mapped = mapPrivacyError(errMsgRaw);
      return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
    }

    await signOutRoadSenseSession();

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      data: {
        ok: true,
        purgedStorageObjects: Number(data.purgedStorageObjects ?? 0),
        deletedDraftReports: Number(data.deletedDraftReports ?? 0),
        anonymizedRecords: Number(data.anonymizedRecords ?? 0),
        deletedAt: typeof data.deletedAt === "string" ? data.deletedAt : new Date().toISOString(),
      },
    };
  } catch (err) {
    const mapped = mapPrivacyError(err instanceof Error ? err.message : undefined);
    return { ok: false, data: null, errorCode: mapped.code, errorMessage: mapped.message };
  }
}
