import { getLazySupabaseClient } from "@/features/auth/services/authService";
import { saveCachedHazardCategories } from "@/features/offline/services/categoryCache";
import { MAP_QUERY_LIMIT } from "@/features/map/config/mapConfig";
import { uploadVerificationEvidenceSlot } from "@/features/reporting/services/evidenceUploadService";
import type { CompressedEvidenceImage } from "@/features/reporting/types";
import type { Json } from "@/types/database.generated";
import type {
  CommunityVerificationStance,
  HazardBboxQueryResult,
  HazardCategoryRow,
  HazardCommunityVerificationSummary,
  MapBoundingBox,
  PilotCoverageMetadata,
  PublicHazardLifecycleStatus,
  PublishedHazardDetailRecord,
  PublishedHazardMapRecord,
  SubmittedHazardVerificationResult,
} from "@/features/map/types";
import { clampBoundsToSafeSpan } from "@/features/map/utils/geo";

export type MapQueryErrorType = "config" | "network" | "database" | "aborted";

export type VerificationErrorCode =
  | "config"
  | "unauthenticated"
  | "pilot_restricted"
  | "account_restricted"
  | "self_confirmation"
  | "cooldown"
  | "edit_limit"
  | "rate_limit"
  | "unavailable"
  | "network"
  | "unknown";

const RETRY_DELAY_MS = 350;
const METADATA_CACHE_TTL_MS = 10 * 60 * 1000;

const categoriesCacheByClient = new WeakMap<
  object,
  { expiresAt: number; categories: HazardCategoryRow[] }
>();
const pendingCategoriesByClient = new WeakMap<
  object,
  Promise<{ ok: boolean; categories: HazardCategoryRow[]; errorType: MapQueryErrorType | null }>
>();
const pilotCacheByClient = new WeakMap<
  object,
  { expiresAt: number; pilot: PilotCoverageMetadata }
>();
const pendingPilotByClient = new WeakMap<
  object,
  Promise<{ ok: boolean; pilot: PilotCoverageMetadata | null }>
>();

function isAbortError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const msg = (error as { message?: unknown }).message;
    return typeof msg === "string" && msg.toLowerCase().includes("abort");
  }
  return false;
}

function isTransientNetworkOrServerError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("failed to fetch") ||
    lower.includes("networkerror") ||
    lower.includes("network request failed") ||
    lower.includes("load failed") ||
    lower.includes("timeout") ||
    lower.includes("502") ||
    lower.includes("503") ||
    lower.includes("504")
  );
}

function normalizeLifecycleStatus(value: string): PublicHazardLifecycleStatus {
  if (value === "rejected") {
    return "reported";
  }
  return value as PublicHazardLifecycleStatus;
}

function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export async function fetchHazardCategories(): Promise<{
  ok: boolean;
  categories: HazardCategoryRow[];
  errorType: MapQueryErrorType | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, categories: [], errorType: "config" };
  }

  const cached = categoriesCacheByClient.get(client);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, categories: cached.categories, errorType: null };
  }

  const inflight = pendingCategoriesByClient.get(client);
  if (inflight) {
    return inflight;
  }

  const request: Promise<{
    ok: boolean;
    categories: HazardCategoryRow[];
    errorType: MapQueryErrorType | null;
  }> = (async () => {
    try {
      const { data, error } = await client
        .from("hazard_categories")
        .select(
          "id, code, translation_key, name_en, name_te, display_order, requires_baseline_evidence, requires_manual_verification",
        )
        .eq("is_active", true)
        .order("display_order", { ascending: true });

      if (error) {
        return {
          ok: false,
          categories: [],
          errorType: isTransientNetworkOrServerError(error.message) ? "network" : "database",
        };
      }

      const rows = data ?? [];
      if (rows.length > 0) {
        categoriesCacheByClient.set(client, {
          expiresAt: Date.now() + METADATA_CACHE_TTL_MS,
          categories: rows,
        });
        saveCachedHazardCategories(rows);
      }
      return { ok: true, categories: rows, errorType: null };
    } catch (error) {
      return {
        ok: false,
        categories: [],
        errorType: isAbortError(error) ? "aborted" : "network",
      };
    } finally {
      pendingCategoriesByClient.delete(client);
    }
  })();

  pendingCategoriesByClient.set(client, request);
  return request;
}

export async function fetchPilotCoverageMetadata(): Promise<{
  ok: boolean;
  pilot: PilotCoverageMetadata | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, pilot: null };
  }

  const cached = pilotCacheByClient.get(client);
  if (cached && cached.expiresAt > Date.now()) {
    return { ok: true, pilot: cached.pilot };
  }

  const inflight = pendingPilotByClient.get(client);
  if (inflight) {
    return inflight;
  }

  const request = (async () => {
    try {
      const { data, error } = await client
        .from("pilot_areas")
        .select(
          "id, code, name_en, name_te, is_active, reporting_enabled, boundary_enforcement_active, coverage_mode, coverage_center_latitude, coverage_center_longitude, coverage_radius_meters",
        )
        .eq("code", "india_in")
        .maybeSingle();

      if (error || !data) {
        return { ok: false, pilot: null };
      }

      const pilot: PilotCoverageMetadata = {
        id: data.id,
        code: data.code,
        nameEn: data.name_en,
        nameTe: data.name_te,
        isActive: data.is_active,
        reportingEnabled: data.reporting_enabled,
        boundaryEnforcementActive: data.boundary_enforcement_active,
        coverageMode: data.coverage_mode === "verified_polygon" ? "verified_polygon" : "radius",
        coverageCenterLat: data.coverage_center_latitude,
        coverageCenterLng: data.coverage_center_longitude,
        coverageRadiusMeters: data.coverage_radius_meters,
      };
      pilotCacheByClient.set(client, {
        expiresAt: Date.now() + METADATA_CACHE_TTL_MS,
        pilot,
      });

      return { ok: true, pilot };
    } catch {
      return { ok: false, pilot: null };
    } finally {
      pendingPilotByClient.delete(client);
    }
  })();

  pendingPilotByClient.set(client, request);
  return request;
}

export async function fetchPublishedHazardsInBbox(params: {
  bounds: MapBoundingBox;
  categoryId: string | null;
  lifecycleStatus: "all" | PublicHazardLifecycleStatus;
  limit?: number;
  offset?: number;
  signal?: AbortSignal;
}): Promise<{
  ok: boolean;
  data: HazardBboxQueryResult | null;
  errorType: MapQueryErrorType | null;
}> {
  if (params.signal?.aborted) {
    return { ok: false, data: null, errorType: "aborted" };
  }

  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, data: null, errorType: "config" };
  }

  const safeBounds = clampBoundsToSafeSpan(params.bounds);
  const limit = Math.min(Math.max(params.limit ?? MAP_QUERY_LIMIT, 1), MAP_QUERY_LIMIT);
  const offset = Math.max(params.offset ?? 0, 0);

  const executeAttempt = async () => {
    const rpcBuilder = client.rpc("find_published_hazards_in_bbox", {
      p_min_lng: safeBounds.minLng,
      p_min_lat: safeBounds.minLat,
      p_max_lng: safeBounds.maxLng,
      p_max_lat: safeBounds.maxLat,
      p_category_ids: params.categoryId ? [params.categoryId] : undefined,
      p_lifecycle_statuses: params.lifecycleStatus !== "all" ? [params.lifecycleStatus] : undefined,
      p_limit: limit,
      p_offset: offset,
    });

    if (params.signal) {
      rpcBuilder.abortSignal(params.signal);
    }

    return rpcBuilder;
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { data, error } = await executeAttempt();
      if (params.signal?.aborted) {
        return { ok: false, data: null, errorType: "aborted" };
      }

      if (error) {
        if (isAbortError(error)) {
          return { ok: false, data: null, errorType: "aborted" };
        }
        const transient = isTransientNetworkOrServerError(error.message);
        if (attempt === 0 && transient) {
          await waitMs(RETRY_DELAY_MS, params.signal);
          continue;
        }
        return { ok: false, data: null, errorType: transient ? "network" : "database" };
      }

      const rawRows = Array.isArray(data) ? data : [];
      const hazards: PublishedHazardMapRecord[] = rawRows
        .filter((row) => row.lifecycle_status !== "rejected")
        .map((row) => ({
          id: row.id,
          categoryId: row.category_id,
          categoryCode: row.category_code,
          categoryTranslationKey: row.category_translation_key,
          pilotAreaId: typeof row.pilot_area_id === "string" ? row.pilot_area_id : null,
          latitude: Number(row.latitude),
          longitude: Number(row.longitude),
          locationAccuracyMeters:
            typeof row.location_accuracy_meters === "number" ? row.location_accuracy_meters : null,
          lifecycleStatus: normalizeLifecycleStatus(row.lifecycle_status),
          estimatedSeverity:
            typeof row.estimated_severity === "number" ? row.estimated_severity : null,
          severityUncertainty: row.severity_uncertainty,
          evidenceConfidence:
            typeof row.evidence_confidence === "number" ? Number(row.evidence_confidence) : null,
          confidenceStatus: row.confidence_status,
          independentConfirmationCount: Number(row.independent_confirmation_count ?? 0),
          reportCount: Number(row.report_count ?? 0),
          firstObservedAt: row.first_observed_at,
          lastObservedAt: row.last_observed_at,
          updatedAt: row.updated_at,
        }));

      const totalMatching =
        rawRows.length > 0 && rawRows[0] !== undefined
          ? Number(rawRows[0].total_matching ?? hazards.length)
          : 0;

      return {
        ok: true,
        data: {
          hazards,
          totalMatching,
          isTruncated: hazards.length < totalMatching,
        },
        errorType: null,
      };
    } catch (error) {
      if (params.signal?.aborted || isAbortError(error)) {
        return { ok: false, data: null, errorType: "aborted" };
      }
      if (attempt === 0) {
        try {
          await waitMs(RETRY_DELAY_MS, params.signal);
          continue;
        } catch {
          return { ok: false, data: null, errorType: "aborted" };
        }
      }
      return { ok: false, data: null, errorType: "network" };
    }
  }

  return { ok: false, data: null, errorType: "network" };
}

function normalizeStance(value: string | null | undefined): CommunityVerificationStance | null {
  if (value === "still_exists" || value === "incorrect_info") {
    return value;
  }
  return null;
}

export function classifyVerificationError(rawMessage: string | undefined): VerificationErrorCode {
  const lower = (rawMessage ?? "").toLowerCase();
  if (lower.includes("authentication is required") || lower.includes("jwt")) {
    return "unauthenticated";
  }
  if (lower.includes("48 hours") || lower.includes("account_too_new_48h")) {
    return "account_restricted";
  }
  if (lower.includes("cannot verify a hazard associated with your own")) {
    return "self_confirmation";
  }
  if (lower.includes("wait before updating")) {
    return "cooldown";
  }
  if (lower.includes("maximum") && lower.includes("edits")) {
    return "edit_limit";
  }
  if (lower.includes("hourly verification action limit")) {
    return "rate_limit";
  }
  if (lower.includes("restricted to approved pilot")) {
    return "pilot_restricted";
  }
  if (lower.includes("restricted") && lower.includes("verification")) {
    return "account_restricted";
  }
  if (
    lower.includes("not found") ||
    lower.includes("not open for verification") ||
    lower.includes("no longer open")
  ) {
    return "unavailable";
  }
  if (isTransientNetworkOrServerError(lower)) {
    return "network";
  }
  return "unknown";
}

export async function fetchPublishedHazardDetail(hazardId: string): Promise<{
  ok: boolean;
  hazard: PublishedHazardDetailRecord | null;
  errorType: MapQueryErrorType | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, hazard: null, errorType: "config" };
  }

  try {
    const { data, error } = await client.rpc("get_published_hazard_detail", {
      p_hazard_id: hazardId,
    });
    if (error) {
      return {
        ok: false,
        hazard: null,
        errorType: isTransientNetworkOrServerError(error.message) ? "network" : "database",
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: true, hazard: null, errorType: null };
    }

    return {
      ok: true,
      errorType: null,
      hazard: {
        id: row.id,
        categoryId: row.category_id,
        categoryCode: row.category_code,
        categoryTranslationKey: row.category_translation_key,
        categoryNameEn: row.category_name_en,
        categoryNameTe: row.category_name_te,
        pilotAreaId: typeof row.pilot_area_id === "string" ? row.pilot_area_id : null,
        latitude: Number(row.latitude),
        longitude: Number(row.longitude),
        locationAccuracyMeters:
          typeof row.location_accuracy_meters === "number" ? row.location_accuracy_meters : null,
        lifecycleStatus: normalizeLifecycleStatus(row.lifecycle_status),
        estimatedSeverity:
          typeof row.estimated_severity === "number" ? row.estimated_severity : null,
        severityUncertainty: row.severity_uncertainty,
        evidenceConfidence:
          typeof row.evidence_confidence === "number" ? Number(row.evidence_confidence) : null,
        confidenceStatus: row.confidence_status,
        independentConfirmationCount: Number(row.independent_confirmation_count ?? 0),
        reportCount: Number(row.report_count ?? 0),
        firstObservedAt: row.first_observed_at,
        lastObservedAt: row.last_observed_at,
        updatedAt: row.updated_at,
      },
    };
  } catch {
    return { ok: false, hazard: null, errorType: "network" };
  }
}

export async function fetchHazardVerificationSummary(hazardId: string): Promise<{
  ok: boolean;
  summary: HazardCommunityVerificationSummary | null;
  errorCode: VerificationErrorCode | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return { ok: false, summary: null, errorCode: "config" };
  }

  try {
    const { data, error } = await client.rpc("get_hazard_community_verification_summary", {
      p_hazard_id: hazardId,
    });
    if (error) {
      return {
        ok: false,
        summary: null,
        errorCode: classifyVerificationError(error.message),
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return { ok: true, summary: null, errorCode: null };
    }

    return {
      ok: true,
      errorCode: null,
      summary: {
        hazardId: row.hazard_id,
        stillExistsCount: Number(row.still_exists_count ?? 0),
        incorrectInfoCount: Number(row.incorrect_info_count ?? 0),
        independentConfirmationCount: Number(row.independent_confirmation_count ?? 0),
        myStance: normalizeStance(row.my_stance),
        myNote: typeof row.my_note === "string" ? row.my_note : null,
        myUpdatedAt: typeof row.my_updated_at === "string" ? row.my_updated_at : null,
        isOriginalReporter: Boolean(row.is_original_reporter),
        canVerify: Boolean(row.can_verify),
        eligibilityReason: row.eligibility_reason ?? "unavailable",
        hasOpenConflict: Boolean(row.has_open_conflict),
        requiredConfirmations: Number(row.required_confirmations ?? 2),
        consequentialEligible: Boolean(row.consequential_eligible),
        consequentialBlockReason: row.consequential_block_reason ?? "unavailable",
        hasMySupportingPhoto: Boolean(row.has_my_supporting_photo),
      },
    };
  } catch {
    return { ok: false, summary: null, errorCode: "network" };
  }
}

export async function submitHazardVerification(
  hazardId: string,
  stance: CommunityVerificationStance,
  note: string | null,
  evidenceImage?: CompressedEvidenceImage | null,
): Promise<{
  ok: boolean;
  result: SubmittedHazardVerificationResult | null;
  errorCode: VerificationErrorCode | null;
  errorMessage: string | null;
}> {
  const client = await getLazySupabaseClient();
  if (!client) {
    return {
      ok: false,
      result: null,
      errorCode: "config",
      errorMessage: null,
    };
  }

  try {
    let uploadedPayload: Record<string, unknown> | null = null;
    if (evidenceImage) {
      const slotRes = await uploadVerificationEvidenceSlot(
        "hazard_confirmation",
        hazardId,
        evidenceImage,
      );
      if (!slotRes.ok || !slotRes.payload) {
        return {
          ok: false,
          result: null,
          errorCode: classifyVerificationError(slotRes.errorMessage ?? undefined),
          errorMessage: slotRes.errorMessage,
        };
      }
      uploadedPayload = slotRes.payload as unknown as Record<string, unknown>;
    }

    const trimmed = note?.trim();
    const { data, error } = await client.rpc("submit_hazard_verification", {
      p_hazard_id: hazardId,
      p_stance: stance,
      ...(trimmed ? { p_note: trimmed } : {}),
      ...(uploadedPayload ? { p_evidence: uploadedPayload as unknown as Json } : {}),
    });

    if (error) {
      return {
        ok: false,
        result: null,
        errorCode: classifyVerificationError(error.message),
        errorMessage: error.message,
      };
    }

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      return {
        ok: false,
        result: null,
        errorCode: "unknown",
        errorMessage: null,
      };
    }

    return {
      ok: true,
      errorCode: null,
      errorMessage: null,
      result: {
        hazardId: row.hazard_id,
        myStance: normalizeStance(row.my_stance) ?? stance,
        myNote: typeof row.my_note === "string" ? row.my_note : null,
        isCountedIndependent: Boolean(row.is_counted_independent),
        stillExistsCount: Number(row.still_exists_count ?? 0),
        incorrectInfoCount: Number(row.incorrect_info_count ?? 0),
        independentConfirmationCount: Number(row.independent_confirmation_count ?? 0),
        updatedAt: row.updated_at,
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : undefined;
    return {
      ok: false,
      result: null,
      errorCode: classifyVerificationError(msg),
      errorMessage: msg ?? null,
    };
  }
}
