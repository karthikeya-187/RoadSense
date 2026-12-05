import type { CompressedEvidenceImage, ImageCaptureSource } from "@/features/reporting/types";
import {
  computeDHash64FromBlob,
  PERCEPTUAL_HASH_ALGORITHM,
} from "@/features/reporting/utils/perceptualHash";

export const MAX_RAW_UPLOAD_SOURCE_BYTES = 20 * 1024 * 1024; // 20 MiB guard before bitmap decode
export const MAX_COMPRESSED_EVIDENCE_BYTES = 1_048_576; // 1 MiB server cap
export const TARGET_EVIDENCE_BYTES = 320 * 1024;
export const MAX_EVIDENCE_DIMENSION_PX = 1600;

export type ImageValidationErrorCode =
  | "empty_file"
  | "heic_unsupported"
  | "unsupported_format"
  | "raw_too_large"
  | "decode_failed"
  | "compressed_too_large";

export class ImageProcessingError extends Error {
  readonly code: ImageValidationErrorCode;

  constructor(code: ImageValidationErrorCode, message: string) {
    super(message);
    this.name = "ImageProcessingError";
    this.code = code;
  }
}

const ALLOWED_INPUT_MIME_TYPES = new Set(["image/jpeg", "image/jpg", "image/png", "image/webp"]);
const ALLOWED_INPUT_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp"]);

function getFileExtension(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  if (idx < 0 || idx === fileName.length - 1) {
    return "";
  }
  return fileName
    .slice(idx + 1)
    .toLowerCase()
    .trim();
}

export function validateRawImageSelection(file: File): void {
  if (file.size <= 0) {
    throw new ImageProcessingError("empty_file", "Selected file is empty.");
  }

  const ext = getFileExtension(file.name);
  const mime = file.type.toLowerCase().trim();

  if (mime === "image/heic" || mime === "image/heif" || ext === "heic" || ext === "heif") {
    throw new ImageProcessingError(
      "heic_unsupported",
      "HEIC/HEIF photos are not supported directly in all browsers. Choose JPEG, PNG, or WebP.",
    );
  }

  if (mime === "image/svg+xml" || ext === "svg") {
    throw new ImageProcessingError(
      "unsupported_format",
      "SVG vector files cannot be uploaded as photographic hazard evidence.",
    );
  }

  const mimeValid = mime.length > 0 ? ALLOWED_INPUT_MIME_TYPES.has(mime) : true;
  const extValid = ext.length > 0 ? ALLOWED_INPUT_EXTENSIONS.has(ext) : mimeValid;

  if (!mimeValid || !extValid || (mime.length === 0 && ext.length === 0)) {
    throw new ImageProcessingError(
      "unsupported_format",
      "Unsupported file type. Select a JPEG, PNG, or WebP photograph.",
    );
  }

  if (file.size > MAX_RAW_UPLOAD_SOURCE_BYTES) {
    throw new ImageProcessingError(
      "raw_too_large",
      "Selected photo exceeds the 20 MiB browser decode ceiling.",
    );
  }
}

async function computeSha256Hex(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function decodeImageSource(file: File): Promise<{
  width: number;
  height: number;
  draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
}> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (ctx, w, h) => {
          ctx.drawImage(bitmap, 0, 0, w, h);
          bitmap.close();
        },
      };
    } catch {
      // Fallback to HTMLImageElement decode path if createImageBitmap rejects container flavor
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(new ImageProcessingError("decode_failed", "Failed to decode image."));
      el.src = objectUrl;
    });
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (width <= 0 || height <= 0) {
      throw new ImageProcessingError("decode_failed", "Image dimensions are invalid.");
    }
    return {
      width,
      height,
      draw: (ctx, w, h) => {
        ctx.drawImage(img, 0, 0, w, h);
      },
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function encodeCanvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: "image/webp" | "image/jpeg",
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function computeScaledDimensions(
  width: number,
  height: number,
  maxEdge: number,
): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) {
    return { width, height };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Validates, resizes (max edge 1600 px), re-encodes via canvas (WebP primary with
 * JPEG fallback), and hashes photographic hazard evidence strictly under 1 MiB.
 */
export async function prepareEvidenceImage(
  file: File,
  captureSource: ImageCaptureSource,
  maxAllowedBytes: number = MAX_COMPRESSED_EVIDENCE_BYTES,
): Promise<CompressedEvidenceImage> {
  validateRawImageSelection(file);

  const decoded = await decodeImageSource(file);
  if (decoded.width <= 0 || decoded.height <= 0) {
    throw new ImageProcessingError("decode_failed", "Decoded image has invalid dimensions.");
  }

  const primaryDims = computeScaledDimensions(
    decoded.width,
    decoded.height,
    MAX_EVIDENCE_DIMENSION_PX,
  );
  const canvas = document.createElement("canvas");
  canvas.width = primaryDims.width;
  canvas.height = primaryDims.height;

  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new ImageProcessingError("decode_failed", "Browser canvas context unavailable.");
  }

  decoded.draw(ctx, primaryDims.width, primaryDims.height);

  const encodeCandidates: Array<{ mime: "image/webp" | "image/jpeg"; qualities: number[] }> = [
    { mime: "image/webp", qualities: [0.82, 0.72, 0.62, 0.5] },
    { mime: "image/jpeg", qualities: [0.82, 0.72, 0.6, 0.5] },
  ];

  let selectedBlob: Blob | null = null;
  let selectedMime: "image/webp" | "image/jpeg" = "image/webp";

  for (const candidate of encodeCandidates) {
    for (const q of candidate.qualities) {
      const encoded = await encodeCanvasToBlob(canvas, candidate.mime, q);
      if (!encoded || encoded.size === 0) {
        continue;
      }
      // Canvas.toBlob silently falls back to image/png if MIME unsupported
      if (encoded.type !== candidate.mime) {
        break;
      }
      if (!selectedBlob || encoded.size < selectedBlob.size) {
        selectedBlob = encoded;
        selectedMime = candidate.mime;
      }
      if (encoded.size <= TARGET_EVIDENCE_BYTES) {
        selectedBlob = encoded;
        selectedMime = candidate.mime;
        break;
      }
    }
    if (
      selectedBlob &&
      selectedBlob.size <= maxAllowedBytes &&
      selectedBlob.type === candidate.mime
    ) {
      break;
    }
  }

  let finalWidth = primaryDims.width;
  let finalHeight = primaryDims.height;

  // One adaptive downscale pass if high-noise image remains above byte ceiling
  if (!selectedBlob || selectedBlob.size > maxAllowedBytes) {
    const downDims = computeScaledDimensions(primaryDims.width, primaryDims.height, 1200);
    const downCanvas = document.createElement("canvas");
    downCanvas.width = downDims.width;
    downCanvas.height = downDims.height;
    const downCtx = downCanvas.getContext("2d");
    if (downCtx) {
      downCtx.drawImage(canvas, 0, 0, downDims.width, downDims.height);
      for (const mime of ["image/webp", "image/jpeg"] as const) {
        const downBlob = await encodeCanvasToBlob(downCanvas, mime, 0.6);
        if (downBlob && downBlob.type === mime && downBlob.size <= maxAllowedBytes) {
          selectedBlob = downBlob;
          selectedMime = mime;
          finalWidth = downDims.width;
          finalHeight = downDims.height;
          break;
        }
      }
    }
  }

  if (!selectedBlob || selectedBlob.size <= 0 || selectedBlob.size > maxAllowedBytes) {
    throw new ImageProcessingError(
      "compressed_too_large",
      "Compressed photograph still exceeds the upload byte limit. Choose a lower-resolution photo.",
    );
  }

  const sha256Checksum = await computeSha256Hex(selectedBlob);
  const perceptualHash = await computeDHash64FromBlob(selectedBlob);
  const fileExtension = selectedMime === "image/webp" ? "webp" : "jpg";
  const previewUrl = URL.createObjectURL(selectedBlob);

  return {
    blob: selectedBlob,
    mimeType: selectedMime,
    fileExtension,
    widthPx: finalWidth,
    heightPx: finalHeight,
    byteSize: selectedBlob.size,
    originalSizeBytes: file.size,
    sha256Checksum,
    perceptualHash,
    perceptualHashAlgorithm: perceptualHash ? PERCEPTUAL_HASH_ALGORITHM : null,
    previewUrl,
    captureSource,
    originalFileName: file.name,
  };
}
