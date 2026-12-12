export const MAX_EVIDENCE_BYTES = 1_048_576; // 1 MiB
export const MAX_DIMENSION_PX = 4096;
export const MAX_TOTAL_PIXELS = 12_582_912; // ~12 MP
export const DAILY_LIMIT_EXCEEDED_MESSAGE =
  "You have reached the daily limit of 3 anonymous reports. Please try again tomorrow.";

export const DEFAULT_ALLOWED_ORIGINS = [
  "https://roadsense.pages.dev",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
] as const;

export const PREVIEW_SUBDOMAIN_PATTERN = /^https:\/\/[a-z0-9-]+\.roadsense\.pages\.dev$/;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_ANY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DHASH_RE = /^[0-9a-f]{16}$/;

export type SupportedEvidenceMime = "image/jpeg" | "image/png" | "image/webp";

export interface BinaryImageInspection {
  mimeType: SupportedEvidenceMime;
  fileExtension: "jpg" | "png" | "webp";
  byteSize: number;
  widthPx: number;
  heightPx: number;
  exifPresent: boolean;
  sha256Hex: string;
}

export class AnonymousPayloadError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(code: string, message: string, status = 400) {
    super(message);
    this.name = "AnonymousPayloadError";
    this.code = code;
    this.status = status;
  }
}

export function buildAllowedOriginSet(envGet: (name: string) => string | undefined): Set<string> {
  const allowed = new Set<string>(DEFAULT_ALLOWED_ORIGINS);
  const siteUrl = envGet("SITE_URL")?.trim() ?? "";
  if (siteUrl) {
    try {
      allowed.add(new URL(siteUrl).origin);
    } catch {
      // Ignore malformed optional SITE_URL
    }
  }
  const extraOrigins = envGet("ROADSENSE_ALLOWED_ORIGINS")?.trim() ?? "";
  if (extraOrigins) {
    for (const raw of extraOrigins.split(",")) {
      const candidate = raw.trim().replace(/\/+$/, "");
      if (candidate) {
        try {
          allowed.add(new URL(candidate).origin);
        } catch {
          // Ignore invalid allowlist entry
        }
      }
    }
  }
  return allowed;
}

export function resolveCorsHeaders(
  reqOrigin: string | null,
  allowedOrigins: Set<string>,
): { isAllowedOrigin: boolean; headers: Record<string, string> } {
  if (!reqOrigin) {
    return {
      isAllowedOrigin: true,
      headers: {
        Vary: "Origin",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
        "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
      },
    };
  }

  const normalizedOrigin = reqOrigin.replace(/\/+$/, "");
  const isAllowed =
    allowedOrigins.has(normalizedOrigin) || PREVIEW_SUBDOMAIN_PATTERN.test(normalizedOrigin);

  return {
    isAllowedOrigin: isAllowed,
    headers: isAllowed
      ? {
          "Access-Control-Allow-Origin": normalizedOrigin,
          Vary: "Origin",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
        }
      : {
          Vary: "Origin",
        },
  };
}

export function jsonResponse(
  body: Record<string, unknown>,
  status: number,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...corsHeaders,
    },
  });
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return false;
  }
  return parts.every((part) => {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) {
      return false;
    }
    const n = Number(part);
    return n >= 0 && n <= 255;
  });
}

function expandIpv6Groups(raw: string): number[] | null {
  let ip = raw.toLowerCase();
  const zoneIndex = ip.indexOf("%");
  if (zoneIndex !== -1) {
    ip = ip.slice(0, zoneIndex);
  }
  if (!ip || ip.includes(":::")) {
    return null;
  }

  // Handle embedded IPv4 suffix (e.g. ::ffff:203.0.113.5)
  const lastColon = ip.lastIndexOf(":");
  if (lastColon !== -1 && ip.slice(lastColon + 1).includes(".")) {
    const v4Part = ip.slice(lastColon + 1);
    if (!isValidIpv4(v4Part)) {
      return null;
    }
    const octets = v4Part.split(".").map(Number);
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const sides = ip.split("::");
  if (sides.length > 2) {
    return null;
  }

  const parseGroups = (segment: string): number[] | null => {
    if (!segment) {
      return [];
    }
    const parts = segment.split(":");
    const parsed: number[] = [];
    for (const part of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(part)) {
        return null;
      }
      parsed.push(parseInt(part, 16));
    }
    return parsed;
  };

  if (sides.length === 1) {
    const groups = parseGroups(sides[0]!);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseGroups(sides[0]!);
  const right = parseGroups(sides[1]!);
  if (!left || !right) {
    return null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const a = parts[0]!;
  const b = parts[1]!;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

function isPrivateOrReservedIpv6(groups: number[]): boolean {
  const g0 = groups[0]!;
  const isLoopback = groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
  const isUnspecified = groups.every((g) => g === 0);
  const isUniqueLocal = (g0 & 0xfe00) === 0xfc00;
  const isLinkLocal = (g0 & 0xffc0) === 0xfe80;
  const isMulticast = (g0 & 0xff00) === 0xff00;
  return isLoopback || isUnspecified || isUniqueLocal || isLinkLocal || isMulticast;
}

/**
 * Validates and canonicalizes a public IPv4/IPv6 network address for server-side
 * rate limiting. Global IPv6 addresses are masked to `/64` so mobile/broadband
 * SLAAC lower-64 host rotation cannot trivially multiply daily quotas.
 */
export function canonicalizeIpForRateLimit(
  rawValue: string | null | undefined,
  allowLoopbackForDev = false,
): { rawIp: string; rateLimitKey: string } | null {
  if (!rawValue) {
    return null;
  }
  let candidate = rawValue.trim();
  if (candidate.startsWith("[")) {
    const closeIdx = candidate.indexOf("]");
    if (closeIdx !== -1) {
      candidate = candidate.slice(1, closeIdx);
    }
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(candidate)) {
    candidate = candidate.slice(0, candidate.lastIndexOf(":"));
  }

  if (isValidIpv4(candidate)) {
    if (!allowLoopbackForDev && isPrivateOrReservedIpv4(candidate)) {
      return null;
    }
    return { rawIp: candidate, rateLimitKey: `v4:${candidate}` };
  }

  const groups = expandIpv6Groups(candidate);
  if (!groups) {
    return null;
  }

  // Unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d) to canonical IPv4
  if (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff
  ) {
    const v4 = `${groups[6]! >> 8}.${groups[6]! & 0xff}.${groups[7]! >> 8}.${groups[7]! & 0xff}`;
    if (!allowLoopbackForDev && isPrivateOrReservedIpv4(v4)) {
      return null;
    }
    return { rawIp: v4, rateLimitKey: `v4:${v4}` };
  }

  if (!allowLoopbackForDev && isPrivateOrReservedIpv6(groups)) {
    return null;
  }

  const prefix64 = groups
    .slice(0, 4)
    .map((g) => g.toString(16).padStart(4, "0"))
    .join(":");
  const full64 = groups.map((g) => g.toString(16).padStart(4, "0")).join(":");
  return { rawIp: full64, rateLimitKey: `v6_64:${prefix64}::/64` };
}

/**
 * Extracts trusted client network IP without falling back to client-spoofable
 * forwarding headers (`x-forwarded-for`, `x-real-ip`, `x-client-ip`) in production.
 */
export function extractTrustedClientIp(
  headers: Headers,
  options: {
    trustedHeaderName?: string | undefined;
    remoteAddrHostname?: string | undefined;
    allowLoopbackForDev?: boolean;
  } = {},
): { rawIp: string; rateLimitKey: string } | null {
  const allowLoopback = Boolean(options.allowLoopbackForDev);
  const configuredHeader = options.trustedHeaderName?.trim().toLowerCase();

  if (!allowLoopback) {
    const productionHeader = configuredHeader || "cf-connecting-ip";
    if (productionHeader !== "cf-connecting-ip") {
      return null;
    }
    return canonicalizeIpForRateLimit(headers.get("cf-connecting-ip"), false);
  }

  if (configuredHeader) {
    const val = headers.get(configuredHeader);
    return canonicalizeIpForRateLimit(val, true);
  }

  const cfConnectingIp = canonicalizeIpForRateLimit(headers.get("cf-connecting-ip"), true);
  if (cfConnectingIp) {
    return cfConnectingIp;
  }

  const realIp = canonicalizeIpForRateLimit(headers.get("x-real-ip"), true);
  if (realIp) {
    return realIp;
  }

  // Local dev fallback only when ALLOW_LOCALHOST_ANON_DEV=true
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim());
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const parsed = canonicalizeIpForRateLimit(parts[i], true);
      if (parsed) {
        return parsed;
      }
    }
  }

  if (options.remoteAddrHostname) {
    return canonicalizeIpForRateLimit(options.remoteAddrHostname, true);
  }

  return null;
}

export async function computeKeyedIpHash(pepper: string, rateLimitKey: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(pepper),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`roadsense-anon-ip-v1:${rateLimitKey}`),
  );
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

function readUint16BE(b: Uint8Array, i: number): number {
  return (b[i]! << 8) | b[i + 1]!;
}
function readUint32BE(b: Uint8Array, i: number): number {
  return ((b[i]! << 24) | (b[i + 1]! << 16) | (b[i + 2]! << 8) | b[i + 3]!) >>> 0;
}
function readUint24LE(b: Uint8Array, i: number): number {
  return (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16)) >>> 0;
}
function readUint32LE(b: Uint8Array, i: number): number {
  return (b[i]! | (b[i + 1]! << 8) | (b[i + 2]! << 16) | (b[i + 3]! << 24)) >>> 0;
}
function asciiAt(b: Uint8Array, offset: number, len: number): string {
  if (offset < 0 || offset + len > b.length) {
    return "";
  }
  let out = "";
  for (let i = 0; i < len; i += 1) {
    out += String.fromCharCode(b[offset + i]!);
  }
  return out;
}

function detectMagicMime(bytes: Uint8Array): SupportedEvidenceMime | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 12 && asciiAt(bytes, 0, 4) === "RIFF" && asciiAt(bytes, 8, 4) === "WEBP") {
    return "image/webp";
  }
  return null;
}

function parsePngDimensions(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
} {
  if (bytes.length < 33 || asciiAt(bytes, 12, 4) !== "IHDR") {
    throw new AnonymousPayloadError("invalid_png_header", "Invalid PNG header.", 400);
  }
  const width = readUint32BE(bytes, 16);
  const height = readUint32BE(bytes, 20);
  let offset = 8;
  let exifPresent = false;
  while (offset + 12 <= bytes.length) {
    const chunkLen = readUint32BE(bytes, offset);
    const chunkType = asciiAt(bytes, offset + 4, 4);
    if (chunkType === "eXIf") {
      exifPresent = true;
    }
    if (chunkType === "IEND" || offset + 12 + chunkLen > bytes.length) {
      break;
    }
    offset += 12 + chunkLen;
  }
  return { width, height, exifPresent };
}

function parseJpegDimensions(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
} {
  let offset = 2;
  let width = 0;
  let height = 0;
  let exifPresent = false;

  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new AnonymousPayloadError("corrupt_jpeg_stream", "Corrupt JPEG stream.", 400);
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) {
      break;
    }
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) {
      throw new AnonymousPayloadError("truncated_jpeg", "Truncated JPEG segment.", 400);
    }
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new AnonymousPayloadError("invalid_jpeg_segment", "Invalid JPEG segment.", 400);
    }
    const dataStart = offset + 2;
    if (marker === 0xe1 && asciiAt(bytes, dataStart, 6) === "Exif\0\0") {
      exifPresent = true;
    }
    if (
      width === 0 &&
      ((marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)) &&
      segLen >= 7
    ) {
      height = readUint16BE(bytes, dataStart + 1);
      width = readUint16BE(bytes, dataStart + 3);
    }
    offset += segLen;
  }

  return { width, height, exifPresent };
}

function parseWebpDimensions(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
} {
  let offset = 12;
  let width = 0;
  let height = 0;
  let exifPresent = false;

  while (offset + 8 <= bytes.length) {
    const fourcc = asciiAt(bytes, offset, 4);
    const chunkLen = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    if (dataStart + chunkLen > bytes.length) {
      break;
    }
    if (fourcc === "VP8 " && chunkLen >= 10) {
      if (
        bytes[dataStart + 3] === 0x9d &&
        bytes[dataStart + 4] === 0x01 &&
        bytes[dataStart + 5] === 0x2a
      ) {
        width = (bytes[dataStart + 6]! | (bytes[dataStart + 7]! << 8)) & 0x3fff;
        height = (bytes[dataStart + 8]! | (bytes[dataStart + 9]! << 8)) & 0x3fff;
      }
    } else if (fourcc === "VP8L" && chunkLen >= 5 && bytes[dataStart] === 0x2f) {
      const b0 = bytes[dataStart + 1]!;
      const b1 = bytes[dataStart + 2]!;
      const b2 = bytes[dataStart + 3]!;
      const b3 = bytes[dataStart + 4]!;
      width = 1 + (((b1 & 0x3f) << 8) | b0);
      height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
    } else if (fourcc === "VP8X" && chunkLen >= 10) {
      width = readUint24LE(bytes, dataStart + 4) + 1;
      height = readUint24LE(bytes, dataStart + 7) + 1;
      if ((bytes[dataStart]! & 0x08) !== 0) {
        exifPresent = true;
      }
    } else if (fourcc === "EXIF") {
      exifPresent = true;
    }
    offset = dataStart + chunkLen + (chunkLen % 2);
  }

  return { width, height, exifPresent };
}

export async function inspectSubmittedImageBinary(
  bytes: Uint8Array,
  declaredMime?: string | null,
): Promise<BinaryImageInspection> {
  if (bytes.byteLength <= 0) {
    throw new AnonymousPayloadError("empty_evidence_file", "Photograph upload is empty.", 400);
  }
  if (bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new AnonymousPayloadError(
      "image_too_large",
      "Photograph exceeds the maximum allowed size of 1 MiB.",
      400,
    );
  }

  const detectedMime = detectMagicMime(bytes);
  if (!detectedMime) {
    throw new AnonymousPayloadError(
      "unsupported_image_signature",
      "Only valid JPEG, PNG, and WebP photographs are accepted.",
      400,
    );
  }
  if (
    declaredMime &&
    declaredMime !== detectedMime &&
    !(declaredMime === "image/jpg" && detectedMime === "image/jpeg")
  ) {
    throw new AnonymousPayloadError(
      "mime_signature_mismatch",
      "Photograph content does not match the declared file type.",
      400,
    );
  }

  const parsed =
    detectedMime === "image/jpeg"
      ? parseJpegDimensions(bytes)
      : detectedMime === "image/png"
        ? parsePngDimensions(bytes)
        : parseWebpDimensions(bytes);

  if (
    parsed.width < 1 ||
    parsed.height < 1 ||
    parsed.width > MAX_DIMENSION_PX ||
    parsed.height > MAX_DIMENSION_PX ||
    parsed.width * parsed.height > MAX_TOTAL_PIXELS
  ) {
    throw new AnonymousPayloadError(
      "invalid_image_dimensions",
      "Photograph dimensions fall outside supported safety limits.",
      400,
    );
  }

  const digestCopy = new Uint8Array(bytes.byteLength);
  digestCopy.set(bytes);
  const hashBuf = await crypto.subtle.digest("SHA-256", digestCopy.buffer);
  const sha256Hex = Array.from(new Uint8Array(hashBuf), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

  return {
    mimeType: detectedMime,
    fileExtension:
      detectedMime === "image/webp" ? "webp" : detectedMime === "image/png" ? "png" : "jpg",
    byteSize: bytes.byteLength,
    widthPx: parsed.width,
    heightPx: parsed.height,
    exifPresent: parsed.exifPresent,
    sha256Hex,
  };
}

export interface ParsedAnonymousFormFields {
  categoryId: string;
  latitude: number;
  longitude: number;
  locationSource: "browser_gps" | "manual_pin" | "gps_adjusted";
  gpsAccuracyMeters: number | null;
  clientCapturedAt: string | null;
  description: string | null;
  privacyAcknowledged: boolean;
  clientIdempotencyKey: string;
  captureSource: "camera_capture" | "gallery_file";
  perceptualHash: string | null;
  perceptualHashAlgorithm: "dhash_v2" | "dhash_v1";
  turnstileToken: string;
  photoBytes: Uint8Array;
  declaredPhotoMime: string | null;
}

export async function parseAndValidateAnonymousFormData(
  formData: FormData,
): Promise<ParsedAnonymousFormFields> {
  const categoryId = String(formData.get("categoryId") ?? "").trim();
  const latitude = Number(formData.get("latitude"));
  const longitude = Number(formData.get("longitude"));
  const locationSourceRaw = String(formData.get("locationSource") ?? "manual_pin").trim();
  const gpsAccRaw = formData.get("gpsAccuracyMeters");
  const gpsAccuracyMeters =
    gpsAccRaw !== null && String(gpsAccRaw).trim() !== "" ? Number(gpsAccRaw) : null;
  const capturedRaw = String(formData.get("clientCapturedAt") ?? "").trim();
  const descriptionRaw = String(formData.get("description") ?? "").trim();
  const privacyRaw = String(formData.get("privacyAcknowledged") ?? "")
    .trim()
    .toLowerCase();
  const idempotencyKey = String(formData.get("clientIdempotencyKey") ?? "").trim();
  const captureSourceRaw = String(formData.get("captureSource") ?? "gallery_file").trim();
  const perceptualHashRaw = String(formData.get("perceptualHash") ?? "")
    .trim()
    .toLowerCase();
  const algoRaw = String(formData.get("perceptualHashAlgorithm") ?? "dhash_v2").trim();
  const turnstileToken = String(formData.get("turnstileToken") ?? "").trim();
  const photoEntry = formData.get("photo");

  if (!UUID_ANY_RE.test(categoryId)) {
    throw new AnonymousPayloadError("invalid_category", "Select a valid hazard category.", 400);
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new AnonymousPayloadError("invalid_coordinates", "Valid latitude is required.", 400);
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new AnonymousPayloadError("invalid_coordinates", "Valid longitude is required.", 400);
  }
  if (
    locationSourceRaw !== "browser_gps" &&
    locationSourceRaw !== "manual_pin" &&
    locationSourceRaw !== "gps_adjusted"
  ) {
    throw new AnonymousPayloadError("invalid_location_source", "Invalid location source.", 400);
  }
  if (
    gpsAccuracyMeters !== null &&
    (!Number.isFinite(gpsAccuracyMeters) || gpsAccuracyMeters < 0 || gpsAccuracyMeters > 100_000)
  ) {
    throw new AnonymousPayloadError("invalid_gps_accuracy", "Invalid GPS accuracy value.", 400);
  }

  let clientCapturedAt: string | null = null;
  if (capturedRaw) {
    const parsedTime = Date.parse(capturedRaw);
    if (!Number.isFinite(parsedTime)) {
      throw new AnonymousPayloadError("invalid_timestamp", "Invalid capture timestamp.", 400);
    }
    clientCapturedAt = new Date(parsedTime).toISOString();
  }

  if (descriptionRaw.length > 1000) {
    throw new AnonymousPayloadError(
      "description_too_long",
      "Description must be 1000 characters or fewer.",
      400,
    );
  }

  if (privacyRaw !== "true") {
    throw new AnonymousPayloadError(
      "privacy_acknowledgement_required",
      "Please acknowledge the privacy notice before submitting.",
      400,
    );
  }

  if (!UUID_V4_RE.test(idempotencyKey)) {
    throw new AnonymousPayloadError(
      "invalid_idempotency_key",
      "A valid request identifier is required.",
      400,
    );
  }

  if (captureSourceRaw !== "camera_capture" && captureSourceRaw !== "gallery_file") {
    throw new AnonymousPayloadError("invalid_capture_source", "Invalid photo capture source.", 400);
  }

  if (perceptualHashRaw && !DHASH_RE.test(perceptualHashRaw)) {
    throw new AnonymousPayloadError(
      "invalid_perceptual_hash",
      "Invalid perceptual hash format.",
      400,
    );
  }

  const perceptualHashAlgorithm: "dhash_v2" | "dhash_v1" =
    algoRaw === "dhash_v1" ? "dhash_v1" : "dhash_v2";

  if (!turnstileToken || turnstileToken.length > 4096) {
    throw new AnonymousPayloadError(
      "turnstile_token_required",
      "Complete the security verification challenge before submitting.",
      400,
    );
  }

  const isBinaryFile =
    photoEntry !== null &&
    typeof photoEntry === "object" &&
    "size" in photoEntry &&
    "arrayBuffer" in photoEntry &&
    typeof (photoEntry as Blob).arrayBuffer === "function";

  if (!isBinaryFile) {
    throw new AnonymousPayloadError("photo_required", "A hazard photograph is required.", 400);
  }
  const photoBlob = photoEntry as Blob & { type?: string };
  if (photoBlob.size <= 0) {
    throw new AnonymousPayloadError("empty_evidence_file", "Photograph upload is empty.", 400);
  }
  if (photoBlob.size > MAX_EVIDENCE_BYTES) {
    throw new AnonymousPayloadError(
      "image_too_large",
      "Photograph exceeds the maximum allowed size of 1 MiB.",
      400,
    );
  }

  const photoBytes = new Uint8Array(await photoBlob.arrayBuffer());
  return {
    categoryId,
    latitude,
    longitude,
    locationSource: locationSourceRaw,
    gpsAccuracyMeters,
    clientCapturedAt,
    description: descriptionRaw || null,
    privacyAcknowledged: true,
    clientIdempotencyKey: idempotencyKey,
    captureSource: captureSourceRaw,
    perceptualHash: perceptualHashRaw || null,
    perceptualHashAlgorithm,
    turnstileToken,
    photoBytes,
    declaredPhotoMime: photoBlob.type || null,
  };
}

export interface AnonymousSubmitRpcResult {
  accepted: boolean;
  outcome_code: string;
  is_duplicate_idempotency: boolean;
  report_id: string | null;
  reference_code: string | null;
  remaining_quota: number;
  next_reset_at: string;
  evidence_processing_status: string | null;
  moderation_state: string | null;
  hazard_id: string | null;
  worker_dispatch_result: string | null;
}

export interface AnonymousPreflightRpcResult {
  allowed: boolean;
  status_code: string;
  remaining_quota: number;
  max_reports_per_day: number;
  max_image_bytes: number;
  next_reset_at: string;
  existing_report_id: string | null;
  existing_reference_code: string | null;
  existing_evidence_status: string | null;
  existing_moderation_state: string | null;
  existing_hazard_id: string | null;
}

export interface AnonymousHandlerDeps {
  getEnv: (name: string) => string | undefined;
  verifyTurnstile: (params: {
    secret: string;
    token: string;
    remoteIp: string;
  }) => Promise<{ ok: boolean; errorCodes?: string[]; hostname?: string }>;
  rpcPreflight: (params: {
    ipHash: string;
    idempotencyKey: string;
    declaredByteSize: number;
  }) => Promise<AnonymousPreflightRpcResult>;
  rpcRecordAttempt: (params: { ipHash: string; outcome: string }) => Promise<void>;
  uploadPhotoToStorage: (params: {
    objectPath: string;
    bytes: Uint8Array;
    mimeType: SupportedEvidenceMime;
  }) => Promise<{ ok: boolean; errorMessage?: string }>;
  removeStorageObject: (objectPath: string) => Promise<void>;
  rpcSubmitAnonymousReport: (params: Record<string, unknown>) => Promise<AnonymousSubmitRpcResult>;
  randomUuid: () => string;
  now?: () => Date;
}

export function isAnonymousReportingConfiguredAndEnabled(
  getEnv: (name: string) => string | undefined,
): boolean {
  const flag = getEnv("ANONYMOUS_REPORTING_ENABLED")?.trim().toLowerCase();
  const turnstileSecret = getEnv("TURNSTILE_SECRET_KEY")?.trim() ?? "";
  const pepper = getEnv("ANONYMOUS_IP_HASH_PEPPER")?.trim() ?? "";
  const supabaseUrl = getEnv("SUPABASE_URL")?.trim() ?? "";
  const serviceKey = getEnv("SUPABASE_SERVICE_ROLE_KEY")?.trim() ?? "";
  const allowLoopback = getEnv("ALLOW_LOCALHOST_ANON_DEV")?.trim().toLowerCase() === "true";
  const trustedHeader = getEnv("ROADSENSE_TRUSTED_IP_HEADER")?.trim().toLowerCase() ?? "";
  const trustedHeaderOk = allowLoopback || trustedHeader === "cf-connecting-ip";
  return (
    flag === "true" &&
    trustedHeaderOk &&
    turnstileSecret.length > 0 &&
    pepper.length >= 16 &&
    supabaseUrl.length > 0 &&
    serviceKey.length > 0
  );
}

export async function handleSubmitAnonymousRequest(
  req: Request,
  deps: AnonymousHandlerDeps,
  remoteAddrHostname?: string,
): Promise<Response> {
  const allowedOrigins = buildAllowedOriginSet(deps.getEnv);
  const reqOrigin = req.headers.get("Origin");
  const { isAllowedOrigin, headers: corsHeaders } = resolveCorsHeaders(reqOrigin, allowedOrigins);

  if (reqOrigin && !isAllowedOrigin) {
    return jsonResponse(
      { ok: false, error: "origin_not_allowed", message: "Request origin is not permitted." },
      403,
      corsHeaders,
    );
  }

  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse(
      { ok: false, error: "method_not_allowed", message: "Use POST to submit a hazard report." },
      405,
      corsHeaders,
    );
  }

  if (!isAnonymousReportingConfiguredAndEnabled(deps.getEnv)) {
    return jsonResponse(
      {
        ok: false,
        error: "anonymous_reporting_disabled",
        message: "Anonymous hazard reporting is currently disabled.",
      },
      503,
      corsHeaders,
    );
  }

  const contentLengthRaw = req.headers.get("content-length");
  if (contentLengthRaw && Number(contentLengthRaw) > 2 * 1024 * 1024) {
    return jsonResponse(
      { ok: false, error: "payload_too_large", message: "Submission payload exceeds size limit." },
      413,
      corsHeaders,
    );
  }

  const allowLoopback = deps.getEnv("ALLOW_LOCALHOST_ANON_DEV")?.trim().toLowerCase() === "true";
  const trustedIp = extractTrustedClientIp(req.headers, {
    trustedHeaderName: deps.getEnv("ROADSENSE_TRUSTED_IP_HEADER"),
    remoteAddrHostname,
    allowLoopbackForDev: allowLoopback,
  });

  if (!trustedIp) {
    return jsonResponse(
      {
        ok: false,
        error: "trusted_network_identity_unavailable",
        message: "Unable to verify network eligibility for anonymous reporting.",
      },
      503,
      corsHeaders,
    );
  }

  const pepper = deps.getEnv("ANONYMOUS_IP_HASH_PEPPER")!.trim();
  const ipHash = await computeKeyedIpHash(pepper, trustedIp.rateLimitKey);

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    await deps.rpcRecordAttempt({ ipHash, outcome: "rejected_validation" });
    return jsonResponse(
      { ok: false, error: "invalid_multipart_payload", message: "Invalid submission payload." },
      400,
      corsHeaders,
    );
  }

  let fields: ParsedAnonymousFormFields;
  try {
    fields = await parseAndValidateAnonymousFormData(formData);
  } catch (err) {
    await deps.rpcRecordAttempt({ ipHash, outcome: "rejected_validation" });
    if (err instanceof AnonymousPayloadError) {
      return jsonResponse(
        { ok: false, error: err.code, message: err.message },
        err.status,
        corsHeaders,
      );
    }
    return jsonResponse(
      { ok: false, error: "invalid_submission_payload", message: "Invalid submission payload." },
      400,
      corsHeaders,
    );
  }

  // Verify Cloudflare Turnstile server-side before allocating Storage or DB slots
  const turnstileSecret = deps.getEnv("TURNSTILE_SECRET_KEY")!.trim();
  const turnstileCheck = await deps.verifyTurnstile({
    secret: turnstileSecret,
    token: fields.turnstileToken,
    remoteIp: trustedIp.rawIp,
  });

  if (!turnstileCheck.ok) {
    await deps.rpcRecordAttempt({ ipHash, outcome: "rejected_turnstile" });
    return jsonResponse(
      {
        ok: false,
        error: "turnstile_verification_failed",
        message: "Security check could not be verified. Please try again.",
      },
      403,
      corsHeaders,
    );
  }

  const allowedHostnames = (deps.getEnv("TURNSTILE_EXPECTED_HOSTNAMES") ?? "")
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  if (
    allowedHostnames.length > 0 &&
    turnstileCheck.hostname &&
    !allowedHostnames.includes(turnstileCheck.hostname.toLowerCase())
  ) {
    await deps.rpcRecordAttempt({ ipHash, outcome: "rejected_turnstile" });
    return jsonResponse(
      {
        ok: false,
        error: "turnstile_hostname_mismatch",
        message: "Security check could not be verified for this host.",
      },
      403,
      corsHeaders,
    );
  }

  let preflight: AnonymousPreflightRpcResult;
  try {
    preflight = await deps.rpcPreflight({
      ipHash,
      idempotencyKey: fields.clientIdempotencyKey,
      declaredByteSize: fields.photoBytes.byteLength,
    });
  } catch {
    return jsonResponse(
      {
        ok: false,
        error: "service_temporarily_unavailable",
        message: "Unable to verify reporting availability right now.",
      },
      503,
      corsHeaders,
    );
  }

  if (preflight.status_code === "already_submitted" && preflight.existing_report_id) {
    return jsonResponse(
      {
        ok: true,
        isIdempotentReplay: true,
        reportId: preflight.existing_report_id,
        referenceCode: preflight.existing_reference_code,
        status: "received",
        evidenceProcessingStatus: preflight.existing_evidence_status,
        moderationState: preflight.existing_moderation_state,
        hazardId: preflight.existing_hazard_id,
        remainingDailyReports: preflight.remaining_quota,
        nextResetAt: preflight.next_reset_at,
      },
      200,
      corsHeaders,
    );
  }

  if (!preflight.allowed) {
    if (preflight.status_code === "disabled") {
      return jsonResponse(
        {
          ok: false,
          error: "anonymous_reporting_disabled",
          message: "Anonymous hazard reporting is currently disabled.",
        },
        503,
        corsHeaders,
      );
    }
    if (preflight.status_code === "rate_limited_daily") {
      return jsonResponse(
        {
          ok: false,
          error: "daily_limit_reached",
          message: DAILY_LIMIT_EXCEEDED_MESSAGE,
          remainingDailyReports: 0,
          nextResetAt: preflight.next_reset_at,
        },
        429,
        corsHeaders,
      );
    }
    if (preflight.status_code === "rate_limited_burst") {
      return jsonResponse(
        {
          ok: false,
          error: "too_many_requests",
          message: "Too many submission attempts in a short window. Please wait a few minutes.",
          nextResetAt: preflight.next_reset_at,
        },
        429,
        corsHeaders,
      );
    }
    if (preflight.status_code === "global_cap_reached") {
      return jsonResponse(
        {
          ok: false,
          error: "global_capacity_reached",
          message:
            "Daily anonymous reporting capacity has been reached. Please try again tomorrow.",
          nextResetAt: preflight.next_reset_at,
        },
        503,
        corsHeaders,
      );
    }
    return jsonResponse(
      {
        ok: false,
        error: preflight.status_code,
        message: "Submission cannot be accepted right now.",
      },
      400,
      corsHeaders,
    );
  }

  let binaryInfo: BinaryImageInspection;
  try {
    binaryInfo = await inspectSubmittedImageBinary(fields.photoBytes, fields.declaredPhotoMime);
  } catch (err) {
    await deps.rpcRecordAttempt({ ipHash, outcome: "rejected_validation" });
    if (err instanceof AnonymousPayloadError) {
      return jsonResponse(
        { ok: false, error: err.code, message: err.message },
        err.status,
        corsHeaders,
      );
    }
    return jsonResponse(
      { ok: false, error: "invalid_image_binary", message: "Invalid image upload." },
      400,
      corsHeaders,
    );
  }

  const nowDate = deps.now ? deps.now() : new Date();
  const utcDay = nowDate.toISOString().slice(0, 10);
  const objectPath = `anonymous/${utcDay}/${deps.randomUuid()}.${binaryInfo.fileExtension}`;

  const uploadRes = await deps.uploadPhotoToStorage({
    objectPath,
    bytes: fields.photoBytes,
    mimeType: binaryInfo.mimeType,
  });
  if (!uploadRes.ok) {
    await deps.rpcRecordAttempt({ ipHash, outcome: "error" });
    return jsonResponse(
      {
        ok: false,
        error: "evidence_storage_failed",
        message: "Unable to store your photograph securely right now.",
      },
      502,
      corsHeaders,
    );
  }

  let dbResult: AnonymousSubmitRpcResult;
  try {
    dbResult = await deps.rpcSubmitAnonymousReport({
      p_ip_hash: ipHash,
      p_idempotency_key: fields.clientIdempotencyKey,
      p_category_id: fields.categoryId,
      p_latitude: fields.latitude,
      p_longitude: fields.longitude,
      p_location_source: fields.locationSource,
      p_gps_accuracy_meters: fields.gpsAccuracyMeters,
      p_description: fields.description,
      p_client_captured_at: fields.clientCapturedAt,
      p_privacy_acknowledged: fields.privacyAcknowledged,
      p_storage_object_path: objectPath,
      p_mime_type: binaryInfo.mimeType,
      p_file_size_bytes: binaryInfo.byteSize,
      p_width_px: binaryInfo.widthPx,
      p_height_px: binaryInfo.heightPx,
      p_sha256_checksum: binaryInfo.sha256Hex,
      p_perceptual_hash: fields.perceptualHash,
      p_perceptual_hash_algorithm: fields.perceptualHashAlgorithm,
      p_capture_source: fields.captureSource,
      p_exif_present: binaryInfo.exifPresent,
    });
  } catch {
    await deps.removeStorageObject(objectPath);
    await deps.rpcRecordAttempt({ ipHash, outcome: "error" });
    return jsonResponse(
      {
        ok: false,
        error: "submission_failed",
        message: "Unable to save your report right now. Please try again.",
      },
      500,
      corsHeaders,
    );
  }

  // Delete newly uploaded duplicate object if idempotent replay or rejection occurred
  if (!dbResult.accepted || dbResult.is_duplicate_idempotency) {
    await deps.removeStorageObject(objectPath);
  }

  if (!dbResult.accepted) {
    if (dbResult.outcome_code === "disabled") {
      return jsonResponse(
        {
          ok: false,
          error: "anonymous_reporting_disabled",
          message: "Anonymous hazard reporting is currently disabled.",
        },
        503,
        corsHeaders,
      );
    }
    if (dbResult.outcome_code === "rate_limited_daily") {
      return jsonResponse(
        {
          ok: false,
          error: "daily_limit_reached",
          message: DAILY_LIMIT_EXCEEDED_MESSAGE,
          remainingDailyReports: 0,
          nextResetAt: dbResult.next_reset_at,
        },
        429,
        corsHeaders,
      );
    }
    if (dbResult.outcome_code === "global_cap_reached") {
      return jsonResponse(
        {
          ok: false,
          error: "global_capacity_reached",
          message:
            "Daily anonymous reporting capacity has been reached. Please try again tomorrow.",
          nextResetAt: dbResult.next_reset_at,
        },
        503,
        corsHeaders,
      );
    }
    if (dbResult.outcome_code === "out_of_coverage") {
      return jsonResponse(
        {
          ok: false,
          error: "out_of_coverage",
          message: "Selected coordinates lie outside supported India coverage.",
        },
        400,
        corsHeaders,
      );
    }
    return jsonResponse(
      {
        ok: false,
        error: dbResult.outcome_code,
        message: "Submitted report details failed validation.",
      },
      400,
      corsHeaders,
    );
  }

  return jsonResponse(
    {
      ok: true,
      isIdempotentReplay: dbResult.is_duplicate_idempotency,
      reportId: dbResult.report_id,
      referenceCode: dbResult.reference_code,
      status: "received",
      evidenceProcessingStatus: dbResult.evidence_processing_status,
      moderationState: dbResult.moderation_state,
      hazardId: dbResult.hazard_id,
      remainingDailyReports: dbResult.remaining_quota,
      nextResetAt: dbResult.next_reset_at,
    },
    dbResult.is_duplicate_idempotency ? 200 : 201,
    corsHeaders,
  );
}
