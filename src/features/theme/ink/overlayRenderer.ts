// Adapted from Ink Bleed (Copyright (c) 2026 Codemure, MIT License).
import { INK_PARAMS, type InkSeed } from "@/features/theme/ink/inkContour";
import { createNoiseTexture, NOISE_CELLS } from "@/features/theme/ink/noiseTexture";
import type { ResolvedTheme } from "@/types/theme";

const TARGET_BG: Record<ResolvedTheme, [number, number, number]> = {
  dark: [11 / 255, 11 / 255, 15 / 255], // #0b0b0f
  light: [248 / 255, 250 / 255, 252 / 255], // #f8fafc
};

const RIM_COLOR: Record<ResolvedTheme, [number, number, number]> = {
  dark: [0.0, 0.0, 0.01],
  light: [1.0, 0.996, 0.985],
};

const FULLSCREEN_VERT = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

const INK_FRONTIER_FRAG = /* glsl */ `#version 300 es
precision highp float;
precision highp int;

uniform float uCanvasScale;
uniform vec2 uRes;

uniform vec2 uCenter;
uniform float uRadius;
uniform float uCleanup;
uniform float uTime;
uniform float uRef;
uniform vec2 uSeed;
uniform mat2 uSeedRot;

uniform float uTendril;
uniform float uNoiseScale;
uniform float uSoftness;
uniform float uDrift;
uniform vec3 uTargetBg;
uniform vec3 uRimColor;

out vec4 outColor;

const float A_LOBE = 0.22;
const float A_BLOB = 0.20;
const float A_SUM = A_LOBE + A_BLOB;
const float TENDRIL_REACH = 0.24;
const float FIBRE_PX = 1.8;
const float THIN_MAX_PX = 26.0;
const float SPECK_PX = 18.0;
const float HAZE_PX = 16.0;

uniform sampler2D uNoise;
const float INV_CELLS = 1.0 / ${NOISE_CELLS.toFixed(1)};

float gnoise(vec2 p) {
  return textureLod(uNoise, p * INV_CELLS, 0.0).r * 2.0 - 1.0;
}

float gnoise2(vec2 p) {
  return textureLod(uNoise, p * INV_CELLS, 0.0).g * 2.0 - 1.0;
}

const mat2 OCT = mat2(0.8, 0.6, -0.6, 0.8) * 2.03;

float fbm3(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 3; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; }
  return s / 0.875;
}

float fbm4(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; }
  return s / 0.9375;
}

float fbm5(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * gnoise(p); p = OCT * p + 17.13; a *= 0.5; }
  return s / 0.96875;
}

void main() {
  vec2 devPx = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 css = devPx / uCanvasScale;
  vec2 rel = css - uCenter;
  float d = length(rel);
  float R = uRadius;
  float cleanup = uCleanup;

  float inner = R * (1.0 - A_SUM) + cleanup - FIBRE_PX - THIN_MAX_PX - uSoftness * 2.0;
  float outer = R * (1.0 + A_SUM) * (1.0 + TENDRIL_REACH * uTendril) + cleanup + FIBRE_PX + SPECK_PX + uSoftness * 2.0;
  if (d < inner || d > outer) {
    outColor = vec4(0.0);
    return;
  }

  float t = uTime * uDrift;
  vec2 p = rel / uRef;
  vec2 dir = uSeedRot * (rel / max(d, 1e-3));
  float ns = uNoiseScale;

  vec2 q = p * (2.4 * ns) + uSeed;
  vec2 w = vec2(
    fbm3(q + vec2(0.0, 0.31 * t)),
    fbm3(q + vec2(5.2, 1.3) - vec2(0.27 * t, 0.0))
  );

  float blob = fbm5(q + 2.3 * w + vec2(0.12 * t, -0.08 * t));
  vec2 lq = dir * 0.9 + uSeed.yx * 0.37 + vec2(0.06 * t);
  float lobes = gnoise(lq) * 0.75 + gnoise(lq * 2.1 + 9.1) * 0.25;
  float reach = clamp(1.0 + A_LOBE * 1.6 * lobes + A_BLOB * 1.5 * blob, 1.0 - A_SUM, 1.0 + A_SUM);
  float f = d - R * reach;

  float gate = smoothstep(-0.35, 0.4, fbm3(dir * 1.6 + uSeed * 0.61 + 3.7));
  vec2 tq = dir * (2.2 * ns) + (d / uRef) * vec2(2.6, -1.9) * ns + 1.2 * w + uSeed * 1.7 + vec2(0.0, 0.18 * t);
  float n = fbm4(tq);
  float ridgePx = abs(n) * max(d, 24.0) / (4.0 * ns);
  float lenN = gnoise(dir * 3.1 + uSeed * 0.43 + vec2(0.1 * t)) * 0.5 + 0.5;
  float L = uTendril * TENDRIL_REACH * R * gate * (0.35 + 0.65 * lenN);
  float along = clamp(f / max(L, 1.0), 0.0, 1.0);
  float width = clamp(R * 0.022, 1.5, 9.0) * (1.0 - along * along) * gate;
  float ft = max(f - L, ridgePx - width);
  float k = 6.0;
  float hh = clamp(0.5 + 0.5 * (ft - f) / k, 0.0, 1.0);
  f = mix(ft, f, hh) - k * hh * (1.0 - hh);

  vec2 fq = css * 0.34 + uSeed * 13.0;
  float fibre = gnoise2(fq) * 0.65 + gnoise2(OCT * fq + 5.3) * 0.35;
  f += fibre * FIBRE_PX;

  f -= cleanup;

  float soft = max(uSoftness, 1.0);
  float thinW = mix(4.0, THIN_MAX_PX, clamp(blob * 0.8 + 0.3, 0.0, 1.0));
  float behind = step(f, 0.0) * (1.0 - smoothstep(0.0, thinW, -f)) * 0.42;
  float seam = exp(-pow(f / (soft * 1.35 + 1.0), 2.0)) * 0.92;

  float hazeW = mix(4.0, HAZE_PX, clamp(0.5 + 0.5 * blob, 0.0, 1.0));
  float aheadHaze = step(0.0, f) * (1.0 - smoothstep(0.0, hazeW, f)) * smoothstep(-0.3, 0.6, 0.35 * fibre + w.x) * 0.34;

  float speck = 0.0;
  float ahead = clamp(f / SPECK_PX, 0.0, 1.0);
  if (f > 0.0 && ahead < 1.0) {
    float sn = gnoise2(css * 0.55 + uSeed * 7.0 + 41.0) * 0.5 + 0.5;
    float th = mix(0.80, 0.96, ahead);
    speck = smoothstep(th, th + 0.04, sn) * 0.80 * (1.0 - ahead);
  }

  float alpha = clamp(max(max(behind, seam), max(aheadHaze, speck)), 0.0, 0.96);
  float rimX = (f + soft * 1.1) / (soft * 1.4 + 1.2);
  float rim = exp(-rimX * rimX) * (1.0 - smoothstep(-soft, soft, f));
  vec3 col = mix(uTargetBg, uRimColor, rim * 0.55);

  outColor = vec4(col * alpha, alpha);
}
`;

export interface OverlayFrame {
  to: ResolvedTheme;
  center: { x: number; y: number };
  radius: number;
  cleanup: number;
  time: number;
  seed: InkSeed;
}

interface CompiledProgram {
  program: WebGLProgram;
  uniform(name: string): WebGLUniformLocation | null;
}

function compileShader(gl: WebGL2RenderingContext, type: GLenum, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error("createShader failed");
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
    const log = gl.getShaderInfoLog(shader) ?? "";
    gl.deleteShader(shader);
    throw new Error(`Shader compile error:\n${log}`);
  }
  return shader;
}

function createProgram(gl: WebGL2RenderingContext, vert: string, frag: string): CompiledProgram {
  const program = gl.createProgram();
  if (!program) {
    throw new Error("createProgram failed");
  }
  const vs = compileShader(gl, gl.VERTEX_SHADER, vert);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, frag);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`Program link error:\n${gl.getProgramInfoLog(program) ?? ""}`);
  }
  const cache = new Map<string, WebGLUniformLocation | null>();
  return {
    program,
    uniform(name: string) {
      if (!cache.has(name)) {
        cache.set(name, gl.getUniformLocation(program, name));
      }
      return cache.get(name) ?? null;
    },
  };
}

/** Transparent WebGL2 watercolor rim, haze, and droplets layered over the View Transition seam. */
export class InkOverlayRenderer {
  readonly canvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private program!: CompiledProgram;
  private vao!: WebGLVertexArrayObject;
  private noise!: WebGLTexture;
  private canvasScale = 1;
  private lost = false;

  static create(canvas: HTMLCanvasElement): InkOverlayRenderer | null {
    if (typeof navigator !== "undefined" && navigator.userAgent.toLowerCase().includes("jsdom")) {
      return null;
    }
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) {
      return null;
    }
    try {
      return new InkOverlayRenderer(canvas, gl);
    } catch {
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.init();
  }

  private init(): void {
    const gl = this.gl;
    this.program = createProgram(gl, FULLSCREEN_VERT, INK_FRONTIER_FRAG);
    const vao = gl.createVertexArray();
    if (!vao) {
      throw new Error("createVertexArray failed");
    }
    this.vao = vao;
    this.noise = createNoiseTexture(gl);
    gl.clearColor(0, 0, 0, 0);
  }

  get isLost(): boolean {
    return this.lost;
  }

  resize(scale: number): void {
    if (this.lost) {
      return;
    }
    const w = Math.max(1, Math.round(window.innerWidth * scale));
    const h = Math.max(1, Math.round(window.innerHeight * scale));
    if (this.canvas.width !== w) {
      this.canvas.width = w;
    }
    if (this.canvas.height !== h) {
      this.canvas.height = h;
    }
    this.canvasScale = window.innerWidth > 0 ? w / window.innerWidth : scale;
  }

  clear(): void {
    if (this.lost) {
      return;
    }
    const gl = this.gl;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
  }

  draw(frame: OverlayFrame): void {
    if (this.lost) {
      return;
    }
    const gl = this.gl;
    const shader = this.program;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(shader.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.uniform1i(shader.uniform("uNoise"), 0);
    gl.uniform1f(shader.uniform("uCanvasScale"), this.canvasScale);
    gl.uniform2f(shader.uniform("uRes"), this.canvas.width, this.canvas.height);
    gl.uniform2f(shader.uniform("uCenter"), frame.center.x, frame.center.y);
    gl.uniform1f(shader.uniform("uRadius"), frame.radius);
    gl.uniform1f(shader.uniform("uCleanup"), frame.cleanup);
    gl.uniform1f(shader.uniform("uTime"), frame.time);
    gl.uniform1f(
      shader.uniform("uRef"),
      Math.max(this.canvas.width, this.canvas.height) / this.canvasScale,
    );
    gl.uniform2f(shader.uniform("uSeed"), frame.seed.x, frame.seed.y);
    const cos = Math.cos(frame.seed.angle);
    const sin = Math.sin(frame.seed.angle);
    gl.uniformMatrix2fv(shader.uniform("uSeedRot"), false, [cos, sin, -sin, cos]);

    gl.uniform1f(shader.uniform("uTendril"), INK_PARAMS.tendril);
    gl.uniform1f(shader.uniform("uNoiseScale"), INK_PARAMS.noiseScale);
    gl.uniform1f(shader.uniform("uSoftness"), INK_PARAMS.softness);
    gl.uniform1f(shader.uniform("uDrift"), INK_PARAMS.drift);
    gl.uniform3fv(shader.uniform("uTargetBg"), TARGET_BG[frame.to]);
    gl.uniform3fv(shader.uniform("uRimColor"), RIM_COLOR[frame.to]);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  destroy(): void {
    if (!this.lost) {
      const gl = this.gl;
      if (this.noise) {
        gl.deleteTexture(this.noise);
      }
      if (this.vao) {
        gl.deleteVertexArray(this.vao);
      }
      if (this.program?.program) {
        gl.deleteProgram(this.program.program);
      }
    }
    this.lost = true;
  }
}
