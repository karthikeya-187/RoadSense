import { STORAGE_KEYS } from "@/config/constants";
import type { HazardCategoryRow } from "@/features/map/types";
import { readStorageItem, writeStorageItem } from "@/lib/storage";

const CATEGORY_CACHE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface CachedCategoriesEnvelope {
  version: 1;
  cachedAt: string;
  categories: HazardCategoryRow[];
}

function isValidCategoryRow(value: unknown): value is HazardCategoryRow {
  if (!value || typeof value !== "object") {
    return false;
  }
  const row = value as Partial<HazardCategoryRow>;
  return (
    typeof row.id === "string" &&
    row.id.length > 0 &&
    typeof row.code === "string" &&
    typeof row.translation_key === "string" &&
    typeof row.name_en === "string" &&
    typeof row.name_te === "string" &&
    typeof row.display_order === "number" &&
    typeof row.requires_baseline_evidence === "boolean" &&
    typeof row.requires_manual_verification === "boolean"
  );
}

/**
 * Caches non-sensitive public hazard category taxonomy for offline draft selection.
 */
export function saveCachedHazardCategories(categories: HazardCategoryRow[]): void {
  if (typeof window === "undefined" || categories.length === 0) {
    return;
  }
  const envelope: CachedCategoriesEnvelope = {
    version: 1,
    cachedAt: new Date().toISOString(),
    categories,
  };
  writeStorageItem(STORAGE_KEYS.offlineCategoriesCache, JSON.stringify(envelope));
}

export function readCachedHazardCategories(): {
  categories: HazardCategoryRow[];
  cachedAt: string;
} | null {
  if (typeof window === "undefined") {
    return null;
  }
  const raw = readStorageItem(STORAGE_KEYS.offlineCategoriesCache);
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as Partial<CachedCategoriesEnvelope>;
    if (
      parsed.version !== 1 ||
      typeof parsed.cachedAt !== "string" ||
      !Array.isArray(parsed.categories)
    ) {
      return null;
    }

    const cachedMs = Date.parse(parsed.cachedAt);
    if (!Number.isFinite(cachedMs) || Date.now() - cachedMs > CATEGORY_CACHE_MAX_AGE_MS) {
      return null;
    }

    const valid = parsed.categories.filter(isValidCategoryRow);
    if (valid.length === 0) {
      return null;
    }

    return {
      categories: valid,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    return null;
  }
}
