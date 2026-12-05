export const PERCEPTUAL_HASH_ALGORITHM = "dhash_v2" as const;

const DHASH_WIDTH = 9;
const DHASH_HEIGHT = 8;

function getSourceDimensions(source: CanvasImageSource): { width: number; height: number } | null {
  if (typeof HTMLImageElement !== "undefined" && source instanceof HTMLImageElement) {
    const w = source.naturalWidth || source.width;
    const h = source.naturalHeight || source.height;
    return w > 0 && h > 0 ? { width: w, height: h } : null;
  }
  if ("width" in source && "height" in source) {
    const w = Number(source.width);
    const h = Number(source.height);
    if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
      return { width: w, height: h };
    }
  }
  return null;
}

/**
 * Deterministic single-pass box/area downsampler to 9x8 matching server-side
 * Edge Function verification bitwise across JPEG, PNG, WebP, and EXIF rotations.
 */
export function downsampleAreaRgbaTo9x8(
  rgba: Uint8ClampedArray | Uint8Array,
  srcWidth: number,
  srcHeight: number,
): Uint8Array {
  const out = new Uint8Array(DHASH_WIDTH * DHASH_HEIGHT * 4);
  for (let dy = 0; dy < DHASH_HEIGHT; dy += 1) {
    const sy0 = Math.floor((dy * srcHeight) / DHASH_HEIGHT);
    const sy1 = Math.max(sy0 + 1, Math.floor(((dy + 1) * srcHeight) / DHASH_HEIGHT));
    for (let dx = 0; dx < DHASH_WIDTH; dx += 1) {
      const sx0 = Math.floor((dx * srcWidth) / DHASH_WIDTH);
      const sx1 = Math.max(sx0 + 1, Math.floor(((dx + 1) * srcWidth) / DHASH_WIDTH));
      let r = 0;
      let g = 0;
      let b = 0;
      let count = 0;
      for (let sy = sy0; sy < sy1; sy += 1) {
        let idx = (sy * srcWidth + sx0) * 4;
        for (let sx = sx0; sx < sx1; sx += 1) {
          r += rgba[idx] ?? 0;
          g += rgba[idx + 1] ?? 0;
          b += rgba[idx + 2] ?? 0;
          idx += 4;
          count += 1;
        }
      }
      const oi = (dy * DHASH_WIDTH + dx) * 4;
      out[oi] = Math.round(r / count);
      out[oi + 1] = Math.round(g / count);
      out[oi + 2] = Math.round(b / count);
      out[oi + 3] = 255;
    }
  }
  return out;
}

/**
 * Computes a deterministic 64-bit horizontal difference hash (dHash) over an
 * image source by resizing to 9x8 and comparing adjacent BT.601 grayscale pixels.
 * Returns a fixed 16-character lowercase hexadecimal string.
 */
export function computeDHash64FromSource(drawSource: CanvasImageSource): string | null {
  const dims = getSourceDimensions(drawSource);
  const canvas = document.createElement("canvas");
  let rgba9x8: Uint8ClampedArray | Uint8Array;

  if (dims && dims.width <= 4096 && dims.height <= 4096) {
    canvas.width = dims.width;
    canvas.height = dims.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return null;
    }
    ctx.drawImage(drawSource, 0, 0, dims.width, dims.height);
    const fullImage = ctx.getImageData(0, 0, dims.width, dims.height);
    rgba9x8 = downsampleAreaRgbaTo9x8(fullImage.data, dims.width, dims.height);
  } else {
    canvas.width = DHASH_WIDTH;
    canvas.height = DHASH_HEIGHT;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      return null;
    }
    ctx.drawImage(drawSource, 0, 0, DHASH_WIDTH, DHASH_HEIGHT);
    rgba9x8 = ctx.getImageData(0, 0, DHASH_WIDTH, DHASH_HEIGHT).data;
  }

  const luminance = new Float64Array(DHASH_WIDTH * DHASH_HEIGHT);
  for (let i = 0; i < DHASH_WIDTH * DHASH_HEIGHT; i += 1) {
    const base = i * 4;
    const r = rgba9x8[base] ?? 0;
    const g = rgba9x8[base + 1] ?? 0;
    const b = rgba9x8[base + 2] ?? 0;
    luminance[i] = 0.299 * r + 0.587 * g + 0.114 * b;
  }

  return computeDHash64FromLuminanceMatrix(luminance);
}

/**
 * Pure numeric helper exposed for deterministic unit testing and cross-platform
 * alignment with server-side Python/Pillow BT.601 9x8 dHash computation.
 */
export function computeDHash64FromLuminanceMatrix(luminance: Float64Array): string {
  if (luminance.length < DHASH_WIDTH * DHASH_HEIGHT) {
    throw new Error("Expected at least 72 luminance samples (9x8 grid) for 64-bit dHash.");
  }

  const bytes = new Uint8Array(8);
  for (let row = 0; row < DHASH_HEIGHT; row += 1) {
    let byteVal = 0;
    for (let col = 0; col < 8; col += 1) {
      const left = luminance[row * DHASH_WIDTH + col] ?? 0;
      const right = luminance[row * DHASH_WIDTH + col + 1] ?? 0;
      byteVal = (byteVal << 1) | (left < right ? 1 : 0);
    }
    bytes[row] = byteVal;
  }

  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Computes Hamming distance [0..64] between two 16-character hexadecimal 64-bit hashes.
 */
export function hammingDistanceHex64(hexA: string, hexB: string): number | null {
  const cleanA = hexA.trim().toLowerCase();
  const cleanB = hexB.trim().toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(cleanA) || !/^[0-9a-f]{16}$/.test(cleanB)) {
    return null;
  }

  let distance = 0;
  for (let i = 0; i < 16; i += 2) {
    const byteA = Number.parseInt(cleanA.slice(i, i + 2), 16);
    const byteB = Number.parseInt(cleanB.slice(i, i + 2), 16);
    let diff = byteA ^ byteB;
    while (diff !== 0) {
      distance += diff & 1;
      diff >>= 1;
    }
  }
  return distance;
}

/**
 * Computes dhash_v1 directly from the final encoded Blob being uploaded
 * so client fingerprints represent the exact uploaded asset rather than raw source bytes.
 */
export async function computeDHash64FromBlob(blob: Blob): Promise<string | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        return computeDHash64FromSource(bitmap);
      } finally {
        bitmap.close();
      }
    } catch {
      // Fallback below
    }
  }

  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Failed to decode compressed blob for hashing."));
      el.src = url;
    });
    return computeDHash64FromSource(img);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
