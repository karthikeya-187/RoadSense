// Adapted from Ink Bleed (Copyright (c) 2026 Codemure, MIT License).
import { sampleNoiseCpu } from "@/features/theme/ink/noiseTexture";

export interface Point {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface InkSeed {
  x: number;
  y: number;
  angle: number;
}

/** Exact parameters from C:\Theme/src/gl/params.ts + shaders.ts. */
export const INK_PARAMS = {
  duration: 1.4,
  tendril: 1,
  noiseScale: 1,
  softness: 1.4,
  drift: 1,
  timeScale: 1,
} as const;

export const SPREAD = {
  growth: 0.7,
  cleanupFrom: 0.45,
  cleanupReach: 0.4,
  cleanupPow: 2,
} as const;

const VERTEX_COUNT = 180;
const KEYFRAME_COUNT = 36;
const A_LOBE = 0.22;
const A_BLOB = 0.2;
const A_SUM = A_LOBE + A_BLOB;
const TENDRIL_REACH = 0.24;
const FIBRE_PX = 1.8;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function fbm3(px: number, py: number): number {
  let s = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 3; i++) {
    s += a * sampleNoiseCpu(x, y, 0);
    const nx = (0.8 * x - 0.6 * y) * 2.03 + 17.13;
    const ny = (0.6 * x + 0.8 * y) * 2.03 + 17.13;
    x = nx;
    y = ny;
    a *= 0.5;
  }
  return s / 0.875;
}

function fbm4(px: number, py: number): number {
  let s = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 4; i++) {
    s += a * sampleNoiseCpu(x, y, 0);
    const nx = (0.8 * x - 0.6 * y) * 2.03 + 17.13;
    const ny = (0.6 * x + 0.8 * y) * 2.03 + 17.13;
    x = nx;
    y = ny;
    a *= 0.5;
  }
  return s / 0.9375;
}

function fbm5(px: number, py: number): number {
  let s = 0;
  let a = 0.5;
  let x = px;
  let y = py;
  for (let i = 0; i < 5; i++) {
    s += a * sampleNoiseCpu(x, y, 0);
    const nx = (0.8 * x - 0.6 * y) * 2.03 + 17.13;
    const ny = (0.6 * x + 0.8 * y) * 2.03 + 17.13;
    x = nx;
    y = ny;
    a *= 0.5;
  }
  return s / 0.96875;
}

export function randomSeed(): InkSeed {
  return {
    x: Math.random() * 64 - 32,
    y: Math.random() * 64 - 32,
    angle: Math.random() * Math.PI * 2,
  };
}

export function farthestCorner(point: Point, viewport: ViewportSize): number {
  return (
    Math.max(
      Math.hypot(point.x, point.y),
      Math.hypot(viewport.width - point.x, point.y),
      Math.hypot(point.x, viewport.height - point.y),
      Math.hypot(viewport.width - point.x, viewport.height - point.y),
    ) + 4
  );
}

export function inkArrivalFraction(center: Point, maxDist: number, target: Point): number {
  const dist = Math.hypot(target.x - center.x, target.y - center.y);
  if (dist < 28) {
    return 0;
  }
  const p = Math.min(1, dist / Math.max(1, maxDist * SPREAD.growth * 1.15));
  return Math.min(0.85, 1 - Math.cbrt(1 - p));
}

export function computeCleanup(timeS: number, maxDist: number): number {
  const linear = Math.min(1, timeS / INK_PARAMS.duration);
  const ramp = Math.max(0, (linear - SPREAD.cleanupFrom) / (1 - SPREAD.cleanupFrom));
  return (
    ramp ** SPREAD.cleanupPow * maxDist * SPREAD.cleanupReach +
    Math.max(0, (linear - 0.97) / 0.03) * maxDist
  );
}

/**
 * Evaluates the exact signed distance field `f` used in the WebGL2 frontier shader at `(center + dir*d)`.
 * Positive `f` = ahead of ink; negative `f` = inked.
 */
function evaluateSdf(
  d: number,
  cosTheta: number,
  sinTheta: number,
  dirX: number,
  dirY: number,
  center: Point,
  radius: number,
  cleanup: number,
  timeS: number,
  refLen: number,
  seed: InkSeed,
): number {
  const t = timeS * INK_PARAMS.drift;
  const relX = cosTheta * d;
  const relY = sinTheta * d;
  const pX = relX / refLen;
  const pY = relY / refLen;
  const ns = INK_PARAMS.noiseScale;

  const qX = pX * (2.4 * ns) + seed.x;
  const qY = pY * (2.4 * ns) + seed.y;
  const wX = fbm3(qX, qY + 0.31 * t);
  const wY = fbm3(qX + 5.2 - 0.27 * t, qY + 1.3);

  const blob = fbm5(qX + 2.3 * wX + 0.12 * t, qY + 2.3 * wY - 0.08 * t);
  const lqX = dirX * 0.9 + seed.y * 0.37 + 0.06 * t;
  const lqY = dirY * 0.9 + seed.x * 0.37 + 0.06 * t;
  const lobes =
    sampleNoiseCpu(lqX, lqY, 0) * 0.75 + sampleNoiseCpu(lqX * 2.1 + 9.1, lqY * 2.1 + 9.1, 0) * 0.25;
  const reach = clamp(1.0 + A_LOBE * 1.6 * lobes + A_BLOB * 1.5 * blob, 1.0 - A_SUM, 1.0 + A_SUM);
  let f = d - radius * reach;

  const gate = smoothstep(
    -0.35,
    0.4,
    fbm3(dirX * 1.6 + seed.x * 0.61 + 3.7, dirY * 1.6 + seed.y * 0.61 + 3.7),
  );
  const dOverRef = d / refLen;
  const tqX = dirX * (2.2 * ns) + dOverRef * 2.6 * ns + 1.2 * wX + seed.x * 1.7;
  const tqY = dirY * (2.2 * ns) - dOverRef * 1.9 * ns + 1.2 * wY + seed.y * 1.7 + 0.18 * t;
  const n = fbm4(tqX, tqY);
  const ridgePx = (Math.abs(n) * Math.max(d, 24.0)) / (4.0 * ns);
  const lenN =
    sampleNoiseCpu(dirX * 3.1 + seed.x * 0.43, dirY * 3.1 + seed.y * 0.43 + 0.1 * t, 0) * 0.5 + 0.5;
  const L = INK_PARAMS.tendril * TENDRIL_REACH * radius * gate * (0.35 + 0.65 * lenN);
  const along = clamp(f / Math.max(L, 1.0), 0.0, 1.0);
  const width = clamp(radius * 0.022, 1.5, 9.0) * (1.0 - along * along) * gate;
  const ft = Math.max(f - L, ridgePx - width);
  const k = 6.0;
  const hh = clamp(0.5 + (0.5 * (ft - f)) / k, 0.0, 1.0);
  f = mix(ft, f, hh) - k * hh * (1.0 - hh);

  const cssX = center.x + relX;
  const cssY = center.y + relY;
  const fqX = cssX * 0.34 + seed.x * 13.0;
  const fqY = cssY * 0.34 + seed.y * 13.0;
  const octX = (0.8 * fqX - 0.6 * fqY) * 2.03 + 5.3;
  const octY = (0.6 * fqX + 0.8 * fqY) * 2.03 + 5.3;
  const fibre = sampleNoiseCpu(fqX, fqY, 1) * 0.65 + sampleNoiseCpu(octX, octY, 1) * 0.35;
  f += fibre * FIBRE_PX;

  return f - cleanup;
}

/**
 * Generates `clip-path: polygon(...)` keyframes matching the zero-level set (`f = 0`)
 * of the WebGL2 ink frontier shader using the exact shared noise table and seed.
 */
export function buildInkClipKeyframes(
  center: Point,
  viewport: ViewportSize,
  seed: InkSeed,
): string[] {
  const maxDist = farthestCorner(center, viewport);
  const refLen = Math.max(viewport.width, viewport.height, 1);
  const seedCos = Math.cos(seed.angle);
  const seedSin = Math.sin(seed.angle);

  const frames: string[] = [];
  for (let frameIdx = 0; frameIdx < KEYFRAME_COUNT; frameIdx++) {
    const linear = frameIdx / (KEYFRAME_COUNT - 1);
    const timeS = linear * INK_PARAMS.duration;
    const progress = 1 - Math.pow(1 - linear, 3); // power3.out
    const radius = progress * maxDist * SPREAD.growth;
    const cleanup = computeCleanup(timeS, maxDist);

    const coords: string[] = new Array<string>(VERTEX_COUNT);
    for (let i = 0; i < VERTEX_COUNT; i++) {
      const theta = (i / VERTEX_COUNT) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const dirX = seedCos * cosT - seedSin * sinT;
      const dirY = seedSin * cosT + seedCos * sinT;

      if (frameIdx === 0) {
        coords[i] =
          `${(center.x + cosT * 1.5).toFixed(1)}px ${(center.y + sinT * 1.5).toFixed(1)}px`;
        continue;
      }

      if (frameIdx === KEYFRAME_COUNT - 1) {
        const finalR = maxDist * 1.45;
        coords[i] =
          `${(center.x + cosT * finalR).toFixed(1)}px ${(center.y + sinT * finalR).toFixed(1)}px`;
        continue;
      }

      let lo = Math.max(0, radius * 0.52 + cleanup - 28);
      let hi = radius * (1 + A_SUM) * (1 + TENDRIL_REACH * INK_PARAMS.tendril) + cleanup + 28;
      for (let iter = 0; iter < 6; iter++) {
        const mid = (lo + hi) * 0.5;
        const f = evaluateSdf(
          mid,
          cosT,
          sinT,
          dirX,
          dirY,
          center,
          radius,
          cleanup,
          timeS,
          refLen,
          seed,
        );
        if (f < 0) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const rZero = (lo + hi) * 0.5;
      const px = (center.x + cosT * rZero).toFixed(1);
      const py = (center.y + sinT * rZero).toFixed(1);
      coords[i] = `${px}px ${py}px`;
    }

    frames.push(`polygon(${coords.join(",")})`);
  }

  return frames;
}
