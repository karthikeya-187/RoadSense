export const MAX_EVIDENCE_BYTES = 1_048_576; // 1 MiB
export const MAX_DIMENSION_PX = 4096;
export const MAX_TOTAL_PIXELS = 12_582_912; // ~12 MP hard limit before pixel decode

export type SupportedEvidenceMime = "image/jpeg" | "image/png" | "image/webp";

export interface InspectedImageMetadata {
  mimeType: SupportedEvidenceMime;
  byteSize: number;
  headerWidth: number;
  headerHeight: number;
  exifPresent: boolean;
  exifGpsPresent: boolean;
  exifOrientation: number | null;
  sha256Hex: string;
  notes: string[];
}

export class EvidenceBinaryValidationError extends Error {
  readonly code: string;
  readonly outcome: "invalid_evidence" | "transient_failure";

  constructor(
    code: string,
    message: string,
    outcome: "invalid_evidence" | "transient_failure" = "invalid_evidence",
  ) {
    super(message);
    this.name = "EvidenceBinaryValidationError";
    this.code = code;
    this.outcome = outcome;
  }
}

export function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    const x = i < ab.length ? ab[i]! : 0;
    const y = i < bb.length ? bb[i]! : 0;
    diff |= x ^ y;
  }
  return diff === 0;
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Computes 64-bit BT.601 horizontal dHash (dhash_v1) from an already-resized
 * 9x8 RGBA buffer, matching Pillow grayscale BT.601 (`0.299R + 0.587G + 0.114B`)
 * and `left < right` comparator used across RoadSense client & verification tools.
 */
export function computeDHashFrom9x8Rgba(rgba9x8: Uint8Array): string {
  if (rgba9x8.length < 9 * 8 * 4) {
    throw new EvidenceBinaryValidationError(
      "decode_raster_truncated",
      "Resized 9x8 RGBA raster is truncated.",
      "invalid_evidence",
    );
  }

  let hash = 0n;
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const leftIdx = (row * 9 + col) * 4;
      const rightIdx = (row * 9 + (col + 1)) * 4;
      const leftLum =
        0.299 * rgba9x8[leftIdx]! + 0.587 * rgba9x8[leftIdx + 1]! + 0.114 * rgba9x8[leftIdx + 2]!;
      const rightLum =
        0.299 * rgba9x8[rightIdx]! +
        0.587 * rgba9x8[rightIdx + 1]! +
        0.114 * rgba9x8[rightIdx + 2]!;
      hash = (hash << 1n) | (leftLum < rightLum ? 1n : 0n);
    }
  }
  return hash.toString(16).padStart(16, "0");
}

/**
 * Deterministic single-pass box/area downsampler over decoded RGBA bytes.
 * Produces bit-identical 9x8 pixel averages across browser Canvas and Deno ImageScript.
 */
export function downsampleAreaRgba(
  rgba: Uint8Array,
  srcWidth: number,
  srcHeight: number,
  dstWidth = 9,
  dstHeight = 8,
): Uint8Array {
  if (
    srcWidth < 1 ||
    srcHeight < 1 ||
    dstWidth < 1 ||
    dstHeight < 1 ||
    rgba.length < srcWidth * srcHeight * 4
  ) {
    throw new EvidenceBinaryValidationError(
      "decode_raster_truncated",
      "Decoded RGBA buffer is truncated or has invalid dimensions.",
      "invalid_evidence",
    );
  }

  const out = new Uint8Array(dstWidth * dstHeight * 4);
  for (let dy = 0; dy < dstHeight; dy++) {
    const sy0 = Math.floor((dy * srcHeight) / dstHeight);
    const sy1 = Math.max(sy0 + 1, Math.floor(((dy + 1) * srcHeight) / dstHeight));
    for (let dx = 0; dx < dstWidth; dx++) {
      const sx0 = Math.floor((dx * srcWidth) / dstWidth);
      const sx1 = Math.max(sx0 + 1, Math.floor(((dx + 1) * srcWidth) / dstWidth));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy++) {
        let idx = (sy * srcWidth + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx++) {
          r += rgba[idx]!;
          g += rgba[idx + 1]!;
          b += rgba[idx + 2]!;
          idx += 4;
          count += 1;
        }
      }
      const oi = (dy * dstWidth + dx) * 4;
      out[oi] = Math.round(r / count);
      out[oi + 1] = Math.round(g / count);
      out[oi + 2] = Math.round(b / count);
      out[oi + 3] = 255;
    }
  }
  return out;
}

export function orientedDimensions(
  rawWidth: number,
  rawHeight: number,
  exifOrientation: number | null,
): { width: number; height: number } {
  if (
    exifOrientation === 5 ||
    exifOrientation === 6 ||
    exifOrientation === 7 ||
    exifOrientation === 8
  ) {
    return { width: rawHeight, height: rawWidth };
  }
  return { width: rawWidth, height: rawHeight };
}

function readUint16BE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 8) | bytes[offset + 1]!) >>> 0;
}

function readUint16LE(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset + 1]! << 8) | bytes[offset]!) >>> 0;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset + 3]! << 24) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 1]! << 8) |
      bytes[offset]!) >>>
    0
  );
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  if (offset < 0 || offset + length > bytes.length) return "";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(bytes[offset + i]!);
  }
  return out;
}

function parseTiffExifHeader(tiff: Uint8Array): {
  gpsDetected: boolean;
  orientation: number | null;
} {
  if (tiff.length < 8) {
    return { gpsDetected: false, orientation: null };
  }
  const byteOrder = asciiAt(tiff, 0, 2);
  let littleEndian: boolean;
  if (byteOrder === "II") littleEndian = true;
  else if (byteOrder === "MM") littleEndian = false;
  else return { gpsDetected: false, orientation: null };

  const u16 = (off: number) => (littleEndian ? readUint16LE(tiff, off) : readUint16BE(tiff, off));
  const u32 = (off: number) => (littleEndian ? readUint32LE(tiff, off) : readUint32BE(tiff, off));

  if (u16(2) !== 42) {
    return { gpsDetected: false, orientation: null };
  }

  const ifd0Offset = u32(4);
  if (ifd0Offset < 8 || ifd0Offset + 2 > tiff.length) {
    return { gpsDetected: false, orientation: null };
  }

  const count = Math.min(u16(ifd0Offset), 128);
  let orientation: number | null = null;
  let gpsDetected = false;

  for (let i = 0; i < count; i++) {
    const entryOffset = ifd0Offset + 2 + i * 12;
    if (entryOffset + 12 > tiff.length) break;
    const tag = u16(entryOffset);
    const type = u16(entryOffset + 2);
    const valueCount = u32(entryOffset + 4);

    if (tag === 0x0112 && type === 3 && valueCount >= 1) {
      const val = u16(entryOffset + 8);
      if (val >= 1 && val <= 8) {
        orientation = val;
      }
    } else if (tag === 0x8825) {
      gpsDetected = true;
    }
  }

  return { gpsDetected, orientation };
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

function parseJpegHeaders(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
  exifGpsPresent: boolean;
  exifOrientation: number | null;
  notes: string[];
} {
  let offset = 2;
  let width = 0;
  let height = 0;
  let exifPresent = false;
  let exifGpsPresent = false;
  let exifOrientation: number | null = null;
  const notes: string[] = [];

  // Bounded segment scan stops safely at SOS (0xDA) or EOF
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) {
      offset++;
      continue;
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset++;
    }
    if (offset >= bytes.length) break;
    const marker = bytes[offset]!;
    offset++;

    if (marker === 0xd8 || marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }
    if (offset + 2 > bytes.length) {
      throw new EvidenceBinaryValidationError("corrupt_jpeg_segment", "Truncated JPEG segment.");
    }
    const segLen = readUint16BE(bytes, offset);
    if (segLen < 2 || offset + segLen > bytes.length) {
      throw new EvidenceBinaryValidationError(
        "corrupt_jpeg_segment",
        "Invalid JPEG segment length.",
      );
    }

    const dataStart = offset + 2;
    const dataLen = segLen - 2;

    // SOF0 / SOF1 / SOF2 contain baseline/extended/progressive dimensions
    if ((marker === 0xc0 || marker === 0xc1 || marker === 0xc2) && dataLen >= 5 && width === 0) {
      height = readUint16BE(bytes, dataStart + 1);
      width = readUint16BE(bytes, dataStart + 3);
    } else if (marker === 0xe1 && dataLen >= 6) {
      const head = asciiAt(bytes, dataStart, 6);
      if (head === "Exif\0\0") {
        exifPresent = true;
        notes.push("jpeg_app1_exif_detected");
        const parsed = parseTiffExifHeader(bytes.subarray(dataStart + 6, dataStart + dataLen));
        if (parsed.gpsDetected) exifGpsPresent = true;
        if (parsed.orientation !== null && exifOrientation === null) {
          exifOrientation = parsed.orientation;
        }
      } else if (
        asciiAt(bytes, dataStart, Math.min(28, dataLen)).startsWith("http://ns.adobe.com/xap/1.0/")
      ) {
        exifPresent = true;
        notes.push("jpeg_app1_xmp_detected");
      }
    } else if (marker === 0xed) {
      exifPresent = true;
      notes.push("jpeg_app13_iptc_detected");
    }

    offset += segLen;
  }

  if (width <= 0 || height <= 0) {
    throw new EvidenceBinaryValidationError(
      "missing_jpeg_sof_dimensions",
      "JPEG frame dimensions header (SOF) is missing.",
    );
  }

  return { width, height, exifPresent, exifGpsPresent, exifOrientation, notes };
}

function parsePngHeaders(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
  exifGpsPresent: boolean;
  exifOrientation: number | null;
  notes: string[];
} {
  let offset = 8;
  let width = 0;
  let height = 0;
  let exifPresent = false;
  let exifGpsPresent = false;
  let exifOrientation: number | null = null;
  const notes: string[] = [];
  let chunksSeen = 0;

  while (offset + 12 <= bytes.length && chunksSeen < 2048) {
    chunksSeen++;
    const chunkLen = readUint32BE(bytes, offset);
    const chunkType = asciiAt(bytes, offset + 4, 4);
    const dataStart = offset + 8;

    if (chunkLen > MAX_EVIDENCE_BYTES || dataStart + chunkLen + 4 > bytes.length) {
      throw new EvidenceBinaryValidationError(
        "corrupt_png_chunk",
        "PNG chunk length out of bounds.",
      );
    }

    if (chunksSeen === 1) {
      if (chunkType !== "IHDR" || chunkLen !== 13) {
        throw new EvidenceBinaryValidationError(
          "invalid_png_ihdr",
          "Missing valid PNG IHDR chunk.",
        );
      }
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
    } else if (chunkType === "eXIf") {
      exifPresent = true;
      notes.push("png_exif_chunk_detected");
      const parsed = parseTiffExifHeader(bytes.subarray(dataStart, dataStart + chunkLen));
      if (parsed.gpsDetected) exifGpsPresent = true;
      if (parsed.orientation !== null) exifOrientation = parsed.orientation;
    } else if (chunkType === "iTXt" || chunkType === "tEXt" || chunkType === "zTXt") {
      const sample = asciiAt(bytes, dataStart, Math.min(chunkLen, 64)).toLowerCase();
      if (
        sample.includes("xml:com.adobe.xmp") ||
        sample.includes("exif") ||
        sample.includes("gps") ||
        sample.includes("camera")
      ) {
        exifPresent = true;
        notes.push(`png_${chunkType}_metadata_detected`);
      }
    } else if (chunkType === "IEND") {
      break;
    }

    offset = dataStart + chunkLen + 4;
  }

  if (width <= 0 || height <= 0) {
    throw new EvidenceBinaryValidationError("invalid_png_dimensions", "Invalid PNG dimensions.");
  }

  return { width, height, exifPresent, exifGpsPresent, exifOrientation, notes };
}

function parseWebpHeaders(bytes: Uint8Array): {
  width: number;
  height: number;
  exifPresent: boolean;
  exifGpsPresent: boolean;
  exifOrientation: number | null;
  notes: string[];
} {
  let offset = 12;
  let width = 0;
  let height = 0;
  let exifPresent = false;
  let exifGpsPresent = false;
  let exifOrientation: number | null = null;
  const notes: string[] = [];
  let chunksSeen = 0;

  while (offset + 8 <= bytes.length && chunksSeen < 512) {
    chunksSeen++;
    const fourcc = asciiAt(bytes, offset, 4);
    const chunkLen = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;

    if (chunkLen > MAX_EVIDENCE_BYTES || dataStart + chunkLen > bytes.length) {
      throw new EvidenceBinaryValidationError(
        "corrupt_webp_chunk",
        "WebP RIFF chunk length out of bounds.",
      );
    }

    if (fourcc === "VP8 " && chunkLen >= 10 && width === 0) {
      // Lossy keyframe start code 0x9d 0x01 0x2a at offset 3
      if (
        bytes[dataStart + 3] === 0x9d &&
        bytes[dataStart + 4] === 0x01 &&
        bytes[dataStart + 5] === 0x2a
      ) {
        width = readUint16LE(bytes, dataStart + 6) & 0x3fff;
        height = readUint16LE(bytes, dataStart + 8) & 0x3fff;
      }
    } else if (fourcc === "VP8L" && chunkLen >= 5 && bytes[dataStart] === 0x2f && width === 0) {
      const b0 = bytes[dataStart + 1]!;
      const b1 = bytes[dataStart + 2]!;
      const b2 = bytes[dataStart + 3]!;
      const b3 = bytes[dataStart + 4]!;
      const bits = ((b3 << 24) | (b2 << 16) | (b1 << 8) | b0) >>> 0;
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (fourcc === "VP8X" && chunkLen >= 10) {
      const flags = bytes[dataStart]!;
      if ((flags & 0x08) !== 0) {
        exifPresent = true;
        notes.push("webp_vp8x_exif_flag");
      }
      if ((flags & 0x04) !== 0) {
        exifPresent = true;
        notes.push("webp_vp8x_xmp_flag");
      }
      if (width === 0) {
        width =
          ((bytes[dataStart + 4]! |
            (bytes[dataStart + 5]! << 8) |
            (bytes[dataStart + 6]! << 16)) >>>
            0) +
          1;
        height =
          ((bytes[dataStart + 7]! |
            (bytes[dataStart + 8]! << 8) |
            (bytes[dataStart + 9]! << 16)) >>>
            0) +
          1;
      }
    } else if (fourcc === "EXIF") {
      exifPresent = true;
      notes.push("webp_exif_chunk_detected");
      const raw = bytes.subarray(dataStart, dataStart + chunkLen);
      const tiffSlice = asciiAt(raw, 0, 6) === "Exif\0\0" ? raw.subarray(6) : raw;
      const parsed = parseTiffExifHeader(tiffSlice);
      if (parsed.gpsDetected) exifGpsPresent = true;
      if (parsed.orientation !== null && exifOrientation === null) {
        exifOrientation = parsed.orientation;
      }
    } else if (fourcc === "XMP ") {
      exifPresent = true;
      notes.push("webp_xmp_chunk_detected");
    }

    const paddedLen = chunkLen + (chunkLen % 2);
    offset = dataStart + paddedLen;
  }

  if (width <= 0 || height <= 0) {
    throw new EvidenceBinaryValidationError("invalid_webp_dimensions", "Invalid WebP dimensions.");
  }

  return { width, height, exifPresent, exifGpsPresent, exifOrientation, notes };
}

export async function validateEvidenceImageHeaders(
  bytes: Uint8Array,
  expectedMimeType?: string | null,
): Promise<InspectedImageMetadata> {
  if (bytes.byteLength <= 0) {
    throw new EvidenceBinaryValidationError(
      "empty_evidence_file",
      "Uploaded evidence file is empty.",
    );
  }
  if (bytes.byteLength > MAX_EVIDENCE_BYTES) {
    throw new EvidenceBinaryValidationError(
      "evidence_exceeds_byte_limit",
      `Uploaded file size ${bytes.byteLength} exceeds maximum 1 MiB limit.`,
    );
  }

  const detectedMime = detectMagicMime(bytes);
  if (!detectedMime) {
    throw new EvidenceBinaryValidationError(
      "unsupported_image_signature",
      "File binary signature is not JPEG, PNG, or WebP.",
    );
  }

  if (
    expectedMimeType &&
    expectedMimeType !== detectedMime &&
    !(expectedMimeType === "image/jpg" && detectedMime === "image/jpeg")
  ) {
    throw new EvidenceBinaryValidationError(
      "mime_signature_mismatch",
      `Declared MIME ${expectedMimeType} does not match binary signature ${detectedMime}.`,
    );
  }

  const parsed =
    detectedMime === "image/jpeg"
      ? parseJpegHeaders(bytes)
      : detectedMime === "image/png"
        ? parsePngHeaders(bytes)
        : parseWebpHeaders(bytes);

  if (
    parsed.width < 1 ||
    parsed.height < 1 ||
    parsed.width > MAX_DIMENSION_PX ||
    parsed.height > MAX_DIMENSION_PX ||
    parsed.width * parsed.height > MAX_TOTAL_PIXELS
  ) {
    throw new EvidenceBinaryValidationError(
      "decompression_bomb_or_oversized_dimensions",
      `Image header dimensions ${parsed.width}x${parsed.height} exceed allowed safety bounds.`,
    );
  }

  const sha256Hex = await computeSha256Hex(bytes);

  return {
    mimeType: detectedMime,
    byteSize: bytes.byteLength,
    headerWidth: parsed.width,
    headerHeight: parsed.height,
    exifPresent: parsed.exifPresent,
    exifGpsPresent: parsed.exifGpsPresent,
    exifOrientation: parsed.exifOrientation,
    sha256Hex,
    notes: parsed.notes,
  };
}
