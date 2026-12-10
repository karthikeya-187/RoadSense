// Adapted from Ink Bleed (Copyright (c) 2026 Codemure, MIT License).

export const NOISE_SIZE = 256;
export const NOISE_CELLS = 32;

const TEXELS_PER_CELL = NOISE_SIZE / NOISE_CELLS;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildChannel(rand: () => number): Float32Array {
  const gx = new Float32Array(NOISE_CELLS * NOISE_CELLS);
  const gy = new Float32Array(NOISE_CELLS * NOISE_CELLS);
  for (let i = 0; i < gx.length; i++) {
    const a = rand() * Math.PI * 2;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  const out = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);
  const at = (cx: number, cy: number): number =>
    ((cy + NOISE_CELLS) % NOISE_CELLS) * NOISE_CELLS + ((cx + NOISE_CELLS) % NOISE_CELLS);

  for (let y = 0; y < NOISE_SIZE; y++) {
    const py = (y + 0.5) / TEXELS_PER_CELL;
    const cy = Math.floor(py);
    const fy = py - cy;
    const v = fade(fy);
    for (let x = 0; x < NOISE_SIZE; x++) {
      const px = (x + 0.5) / TEXELS_PER_CELL;
      const cx = Math.floor(px);
      const fx = px - cx;
      const u = fade(fx);
      const i00 = at(cx, cy);
      const i10 = at(cx + 1, cy);
      const i01 = at(cx, cy + 1);
      const i11 = at(cx + 1, cy + 1);
      const n00 = (gx[i00] ?? 0) * fx + (gy[i00] ?? 0) * fy;
      const n10 = (gx[i10] ?? 0) * (fx - 1) + (gy[i10] ?? 0) * fy;
      const n01 = (gx[i01] ?? 0) * fx + (gy[i01] ?? 0) * (fy - 1);
      const n11 = (gx[i11] ?? 0) * (fx - 1) + (gy[i11] ?? 0) * (fy - 1);
      const nx0 = n00 + (n10 - n00) * u;
      const nx1 = n01 + (n11 - n01) * u;
      out[y * NOISE_SIZE + x] = nx0 + (nx1 - nx0) * v;
    }
  }
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.max(-1, Math.min(1, (out[i] ?? 0) * 1.45));
  }
  return out;
}

let cachedNoiseData: Uint8Array | null = null;

/** Generates and caches the 256x256 RGBA gradient noise buffer shared by CPU contour and GPU shader. */
export function getSharedNoiseData(): Uint8Array {
  if (cachedNoiseData) {
    return cachedNoiseData;
  }
  const rand = mulberry32(0x1b1eed);
  const channels = [buildChannel(rand), buildChannel(rand), buildChannel(rand), buildChannel(rand)];
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  for (let i = 0; i < NOISE_SIZE * NOISE_SIZE; i++) {
    for (let c = 0; c < 4; c++) {
      const val = channels[c]?.[i] ?? 0;
      data[i * 4 + c] = Math.round((val * 0.5 + 0.5) * 255);
    }
  }
  cachedNoiseData = data;
  return data;
}

/** CPU bilinear lookup matching WebGL `textureLod(uNoise, p / NOISE_CELLS, 0.0).r * 2.0 - 1.0`. */
export function sampleNoiseCpu(pX: number, pY: number, channel: 0 | 1 = 0): number {
  const data = getSharedNoiseData();
  const u = (pX / NOISE_CELLS) * NOISE_SIZE - 0.5;
  const v = (pY / NOISE_CELLS) * NOISE_SIZE - 0.5;
  const x0 = Math.floor(u);
  const y0 = Math.floor(v);
  const fx = u - x0;
  const fy = v - y0;
  const ix0 = ((x0 % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
  const iy0 = ((y0 % NOISE_SIZE) + NOISE_SIZE) % NOISE_SIZE;
  const ix1 = (ix0 + 1) % NOISE_SIZE;
  const iy1 = (iy0 + 1) % NOISE_SIZE;

  const s00 = data[(iy0 * NOISE_SIZE + ix0) * 4 + channel] ?? 128;
  const s10 = data[(iy0 * NOISE_SIZE + ix1) * 4 + channel] ?? 128;
  const s01 = data[(iy1 * NOISE_SIZE + ix0) * 4 + channel] ?? 128;
  const s11 = data[(iy1 * NOISE_SIZE + ix1) * 4 + channel] ?? 128;

  const top = s00 + (s10 - s00) * fx;
  const bot = s01 + (s11 - s01) * fx;
  const val = top + (bot - top) * fy;
  return (val / 255) * 2 - 1;
}

export function createNoiseTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const data = getSharedNoiseData();
  const tex = gl.createTexture();
  if (!tex) {
    throw new Error("createTexture failed");
  }
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    NOISE_SIZE,
    NOISE_SIZE,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    data,
  );
  return tex;
}
