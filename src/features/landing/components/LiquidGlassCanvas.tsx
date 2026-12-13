import { useEffect, useRef } from "react";
import {
  LANDING_VIDEO_META,
  resolveLandingHardwareProfile,
  VELVET_GLASS_CONFIG,
} from "@/features/landing/config/landingConfig";

interface LiquidGlassCanvasProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  posterImgRef: React.RefObject<HTMLImageElement | null>;
  isPlaying: boolean;
  isInViewport: boolean;
  reducedMotion: boolean;
  onWebglStateChange: (supported: boolean) => void;
}

const VERTEX_SHADER_SOURCE = `
attribute vec2 p;
varying vec2 v;
void main() {
  v = vec2(p.x, 1.0 - p.y);
  gl_Position = vec4(p.x * 2.0 - 1.0, p.y * 2.0 - 1.0, 0.0, 1.0);
}
`;

// Perimeter-only optical bevel shader adapted from Velvet Crystal:
// - Discards all interior pixels before SDF gradients or texture reads
// - Applies smooth fog blur + atmospheric dark veil along the left/top fog zone so
//   sharp refracted strips never expose around left/top-left/bottom-left corners
// - Reduces texture fetches to 1 lookup (simpleOptics) or 3 single-tap RGB offsets
const FRAGMENT_SHADER_SOURCE = `
precision mediump float;
varying vec2 v;
uniform sampler2D bg;
uniform vec2 sz;
uniform vec2 coverScale;
uniform float cornerPx, ior, thk, bev, dsp, frs, cst, zoom, td, spc, fres, eb, va, fogSplit, simpleOptics;
uniform vec3 tint, ld;

float smax(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.0) / max(k, 0.0005);
  return max(a, b) + h * h * k * 0.25;
}

float sd(vec2 p, vec2 b, float rd) {
  vec2 q = abs(p) - b + rd;
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - rd;
}

float sdS(vec2 p, vec2 b, float rd, float k) {
  vec2 q = abs(p) - b + rd;
  return min(smax(q.x, q.y, k), 0.0) + length(max(q, 0.0)) - rd;
}

vec2 toMirroredCoverUV(vec2 screenUv) {
  vec2 mirrored = vec2(1.0 - screenUv.x, screenUv.y);
  return (mirrored - 0.5) * coverScale + 0.5;
}

vec3 sampleFast(vec2 uv) {
  return texture2D(bg, clamp(uv, 0.002, 0.998)).rgb;
}

vec3 sampleSoft(vec2 uv, float b) {
  vec2 u = clamp(uv, 0.002, 0.998);
  if (b < 0.0008) return texture2D(bg, u).rgb;
  float o = b;
  return (
    texture2D(bg, clamp(u + vec2(o, o), 0.002, 0.998)).rgb +
    texture2D(bg, clamp(u + vec2(-o, -o), 0.002, 0.998)).rgb +
    texture2D(bg, clamp(u + vec2(o, -o), 0.002, 0.998)).rgb +
    texture2D(bg, clamp(u + vec2(-o, o), 0.002, 0.998)).rgb
  ) * 0.25;
}

void main() {
  float safeH = max(sz.y, 1.0);
  float a = sz.x / safeH;
  vec2 p = (v - 0.5) * vec2(a, 1.0);
  vec2 h = vec2(a * 0.5, 0.5);
  float rd = clamp(cornerPx / safeH, 0.02, min(0.24, a * 0.24));
  vec2 hb = h - 0.002;

  float d = sd(p, hb, rd);
  float al = 1.0 - smoothstep(-0.004, 0.004, d);
  if (al <= 0.001) discard;

  float bevelPx = mix(8.0, min(22.0, min(sz.x, sz.y) * 0.038), bev);
  float bw = bevelPx / safeH;
  float ed = clamp(-d / max(bw, 0.008), 0.0, 1.0);
  if (ed >= 0.995) discard;

  float sk = max(rd * 0.72, bw * 0.9);
  float eps = 0.004;
  float d0 = sdS(p, hb, rd, sk);
  vec2 g = vec2(
    sdS(p + vec2(eps, 0.0), hb, rd, sk) - d0,
    sdS(p + vec2(0.0, eps), hb, rd, sk) - d0
  );
  float gl2 = length(g);
  g = gl2 > 0.0001 ? (g / gl2) : vec2(0.0);

  float sl = pow(1.0 - ed, 1.2) * (1.0 - smoothstep(0.65, 1.0, ed)) * 0.94;
  vec3 N = normalize(vec3(g * sl, sqrt(max(0.08, 1.0 - sl * sl))));
  vec3 V = vec3(0.0, 0.0, 1.0);

  vec2 bu = toMirroredCoverUV(v);
  bu -= vec2(-1.0, 1.0) * (v - 0.5) * coverScale * (clamp((zoom - 1.0) * 0.16, 0.0, 0.11) * (1.0 - ed * 0.45));

  float fogWeight = fogSplit >= 0.5
    ? (1.0 - smoothstep(0.46, 0.74, v.y))
    : (1.0 - smoothstep(0.32, 0.58, v.x));

  float br = frs * 0.011;
  float thS = thk / 16.0;
  float dp = dsp * 0.055;
  float rs = 0.024 * thS;

  vec3 col;
  if (fogWeight > 0.08) {
    vec2 refrFog = refract(-V, N, 1.0 / max(1.01, ior)).xy * vec2(-1.0, 1.0);
    float fogBlur = max(br, fogWeight * 0.022);
    col = sampleSoft(bu + refrFog * rs * 0.45, fogBlur);
  } else if (simpleOptics >= 0.5 || dp < 0.001 || ed > 0.82) {
    vec2 refr = refract(-V, N, 1.0 / max(1.01, ior)).xy * vec2(-1.0, 1.0);
    col = sampleFast(bu + refr * rs);
  } else {
    vec2 refrR = refract(-V, N, 1.0 / max(1.01, ior - dp)).xy * vec2(-1.0, 1.0);
    vec2 refrG = refract(-V, N, 1.0 / max(1.01, ior)).xy * vec2(-1.0, 1.0);
    vec2 refrB = refract(-V, N, 1.0 / max(1.01, ior + dp)).xy * vec2(-1.0, 1.0);
    col = vec3(
      sampleFast(bu + refrR * rs).r,
      sampleFast(bu + refrG * rs).g,
      sampleFast(bu + refrB * rs).b
    );
  }

  if (fogWeight > 0.001) {
    vec3 fogVeil = vec3(0.048, 0.056, 0.084);
    col = mix(col, fogVeil, fogWeight * 0.76);
  }

  float op = mix(0.18, 1.0, pow(1.0 - ed, 1.45)) * td;
  if (op > 0.001) {
    col = col * exp(-(1.0 - tint) * op * 2.8) + tint * (op * 0.22);
  }
  if (va > 0.001) {
    vec3 veilCol = mix(vec3(0.043, 0.043, 0.045), tint, 0.22);
    col = mix(col, veilCol, va * (1.0 - ed) * (1.0 - fogWeight * 0.65) * 0.72);
  }

  vec3 L = normalize(ld);
  vec3 H = normalize(L + V);
  float rm = smoothstep(0.09, 0.0, abs(ed - 0.045));
  vec3 silver = vec3(0.95, 0.96, 0.98);
  col += silver * (pow(max(dot(N, H), 0.0), 64.0) * 1.05 * spc + pow(1.0 - max(dot(N, V), 0.0), 3.0) * fres * 0.56);
  col += silver * rm * eb * 0.58;
  col += silver * pow(max(dot(N, normalize(vec3(-L.xy, 0.45))), 0.0), 6.0) * (1.0 - ed) * 0.28 * cst * 0.4;

  float rimFade = 1.0 - smoothstep(0.74, 1.0, ed);
  float outAlpha = al * rimFade;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0) * outAlpha, outAlpha);
}
`;

function resolveCornerRadiusPx(width: number): number {
  return width < 768 ? 22 : 30;
}

function computeCoverScale(
  containerW: number,
  containerH: number,
  mediaW: number,
  mediaH: number,
): [number, number] {
  const safeCW = Math.max(containerW, 1);
  const safeCH = Math.max(containerH, 1);
  const safeMW = Math.max(mediaW, 1);
  const safeMH = Math.max(mediaH, 1);
  const aC = safeCW / safeCH;
  const aM = safeMW / safeMH;

  if (aC < aM) {
    return [aC / aM, 1.0];
  }
  return [1.0, aM / aC];
}

export function LiquidGlassCanvas({
  containerRef,
  videoRef,
  posterImgRef,
  isPlaying,
  isInViewport,
  reducedMotion,
  onWebglStateChange,
}: LiquidGlassCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    isPlaying,
    isInViewport,
    reducedMotion,
    lastVideoTime: -1,
    hasTexture: false,
  });

  useEffect(() => {
    stateRef.current.isPlaying = isPlaying;
    stateRef.current.isInViewport = isInViewport;
    stateRef.current.reducedMotion = reducedMotion;
  }, [isPlaying, isInViewport, reducedMotion]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const hwProfile = resolveLandingHardwareProfile();

    if (
      !canvas ||
      !container ||
      reducedMotion ||
      hwProfile.startInLightweightGlass ||
      window.innerWidth < 768
    ) {
      onWebglStateChange(false);
      return;
    }

    const glOpts: WebGLContextAttributes = {
      alpha: true,
      premultipliedAlpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: "low-power",
    };

    const gl: WebGLRenderingContext | null =
      canvas.getContext("webgl2", glOpts) ?? canvas.getContext("webgl", glOpts);

    if (!gl) {
      onWebglStateChange(false);
      return;
    }

    const compileShader = (type: number, source: string): WebGLShader | null => {
      const shader = gl.createShader(type);
      if (!shader) {
        return null;
      }
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const vs = compileShader(gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE);
    const fs = compileShader(gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      onWebglStateChange(false);
      return;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      onWebglStateChange(false);
      return;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      onWebglStateChange(false);
      return;
    }

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, "p");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const uniforms = {
      bg: gl.getUniformLocation(program, "bg"),
      sz: gl.getUniformLocation(program, "sz"),
      coverScale: gl.getUniformLocation(program, "coverScale"),
      cornerPx: gl.getUniformLocation(program, "cornerPx"),
      ior: gl.getUniformLocation(program, "ior"),
      thk: gl.getUniformLocation(program, "thk"),
      bev: gl.getUniformLocation(program, "bev"),
      dsp: gl.getUniformLocation(program, "dsp"),
      frs: gl.getUniformLocation(program, "frs"),
      cst: gl.getUniformLocation(program, "cst"),
      zoom: gl.getUniformLocation(program, "zoom"),
      td: gl.getUniformLocation(program, "td"),
      spc: gl.getUniformLocation(program, "spc"),
      fres: gl.getUniformLocation(program, "fres"),
      eb: gl.getUniformLocation(program, "eb"),
      va: gl.getUniformLocation(program, "va"),
      fogSplit: gl.getUniformLocation(program, "fogSplit"),
      simpleOptics: gl.getUniformLocation(program, "simpleOptics"),
      tint: gl.getUniformLocation(program, "tint"),
      ld: gl.getUniformLocation(program, "ld"),
    };

    const az = (VELVET_GLASS_CONFIG.lightAzimuthDeg * Math.PI) / 180;
    const el = (VELVET_GLASS_CONFIG.lightElevationDeg * Math.PI) / 180;
    const baseLightDir: [number, number, number] = [
      Math.cos(az) * Math.cos(el),
      Math.sin(az) * Math.cos(el),
      Math.max(0.15, Math.sin(el)),
    ];
    let lightDir: [number, number, number] = [...baseLightDir];

    onWebglStateChange(true);

    let rafId = 0;
    let rvfcId = 0;
    let cursorRafId = 0;
    let cancelled = false;
    let contextLost = false;
    let fallbackTriggered = false;
    let metrics = { width: 0, height: 0 };

    // Rolling cadence and draw-cost telemetry for automatic lag downgrade
    let presentedFrames = 0;
    let prevFrameNow = 0;
    let lastRafPollAt = 0;
    const lagWindow: boolean[] = [];

    const updateCanvasSize = () => {
      const rect = container.getBoundingClientRect();
      const dprCap = hwProfile.preferReducedDpr ? 1.0 : 1.25;
      const dpr = Math.min(window.devicePixelRatio || 1, dprCap);
      const nextW = Math.max(1, Math.floor(rect.width * dpr));
      const nextH = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== nextW || canvas.height !== nextH) {
        canvas.width = nextW;
        canvas.height = nextH;
      }
      metrics = { width: Math.max(1, rect.width), height: Math.max(1, rect.height) };
      gl.viewport(0, 0, canvas.width, canvas.height);
    };

    const uploadMediaSource = (): boolean => {
      const video = videoRef.current;
      const poster = posterImgRef.current;

      if (video && video.readyState >= 2 && video.videoWidth > 0) {
        const videoTime = video.currentTime;
        if (
          !stateRef.current.hasTexture ||
          Math.abs(videoTime - stateRef.current.lastVideoTime) > 0.01
        ) {
          gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
          stateRef.current.lastVideoTime = videoTime;
          stateRef.current.hasTexture = true;
          return true;
        }
        return false;
      }

      if (!stateRef.current.hasTexture && poster && poster.complete && poster.naturalWidth > 0) {
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, poster);
        stateRef.current.hasTexture = true;
        return true;
      }

      return false;
    };

    const drawGlassFrame = () => {
      if (
        cancelled ||
        contextLost ||
        fallbackTriggered ||
        metrics.width < 2 ||
        metrics.height < 2
      ) {
        return;
      }
      if (!stateRef.current.hasTexture) {
        return;
      }

      const video = videoRef.current;
      const mediaW = video && video.videoWidth > 0 ? video.videoWidth : LANDING_VIDEO_META.width;
      const mediaH = video && video.videoHeight > 0 ? video.videoHeight : LANDING_VIDEO_META.height;
      const [coverX, coverY] = computeCoverScale(metrics.width, metrics.height, mediaW, mediaH);
      const isMobileFog = window.innerWidth < 768 ? 1.0 : 0.0;

      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.uniform1i(uniforms.bg, 0);
      gl.uniform2f(uniforms.sz, metrics.width, metrics.height);
      gl.uniform2f(uniforms.coverScale, coverX, coverY);
      gl.uniform1f(uniforms.cornerPx, resolveCornerRadiusPx(metrics.width));
      gl.uniform1f(uniforms.ior, VELVET_GLASS_CONFIG.ior);
      gl.uniform1f(uniforms.thk, VELVET_GLASS_CONFIG.thickness);
      gl.uniform1f(uniforms.bev, VELVET_GLASS_CONFIG.bevel);
      gl.uniform1f(uniforms.dsp, VELVET_GLASS_CONFIG.dispersion);
      gl.uniform1f(uniforms.frs, VELVET_GLASS_CONFIG.frost);
      gl.uniform1f(uniforms.cst, VELVET_GLASS_CONFIG.caustic);
      gl.uniform1f(uniforms.zoom, VELVET_GLASS_CONFIG.lensZoom);
      gl.uniform1f(uniforms.td, VELVET_GLASS_CONFIG.tintDensity);
      gl.uniform1f(uniforms.spc, VELVET_GLASS_CONFIG.specular);
      gl.uniform1f(uniforms.fres, VELVET_GLASS_CONFIG.fresnel);
      gl.uniform1f(uniforms.eb, VELVET_GLASS_CONFIG.edgeBorder);
      gl.uniform1f(uniforms.va, VELVET_GLASS_CONFIG.cardVeil);
      gl.uniform1f(uniforms.fogSplit, isMobileFog);
      gl.uniform1f(uniforms.simpleOptics, hwProfile.useSimpleShaderOptics ? 1.0 : 0.0);
      gl.uniform3f(
        uniforms.tint,
        VELVET_GLASS_CONFIG.tint[0],
        VELVET_GLASS_CONFIG.tint[1],
        VELVET_GLASS_CONFIG.tint[2],
      );
      gl.uniform3f(uniforms.ld, lightDir[0], lightDir[1], lightDir[2]);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    const stopLoops = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (cursorRafId) {
        window.cancelAnimationFrame(cursorRafId);
        cursorRafId = 0;
      }
      const videoEl = videoRef.current;
      if (rvfcId && videoEl && typeof videoEl.cancelVideoFrameCallback === "function") {
        videoEl.cancelVideoFrameCallback(rvfcId);
        rvfcId = 0;
      }
    };

    const degradeToCssFallback = () => {
      if (fallbackTriggered) {
        return;
      }
      fallbackTriggered = true;
      stopLoops();
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      onWebglStateChange(false);
    };

    const recordFrameSample = (now: number, drawCostMs: number) => {
      if (prevFrameNow > 0) {
        const frameGap = now - prevFrameNow;
        if (frameGap < 500) {
          presentedFrames += 1;
          if (presentedFrames > 4) {
            const isLaggy = drawCostMs > 12 || frameGap > 82;
            lagWindow.push(isLaggy);
            if (lagWindow.length > 14) {
              lagWindow.shift();
            }
            if (lagWindow.length >= 10) {
              let lagCount = 0;
              for (const item of lagWindow) {
                if (item) lagCount += 1;
              }
              if (lagCount >= 7) {
                degradeToCssFallback();
                return false;
              }
            }
          }
        }
      }
      prevFrameNow = now;
      return true;
    };

    const renderFrameOnce = (now: number): boolean => {
      const start = performance.now();
      const uploaded = uploadMediaSource();
      if (uploaded) {
        drawGlassFrame();
        const drawCostMs = performance.now() - start;
        return recordFrameSample(now, drawCostMs);
      }
      return true;
    };

    const canAnimate = () =>
      !cancelled &&
      !contextLost &&
      !fallbackTriggered &&
      stateRef.current.isPlaying &&
      stateRef.current.isInViewport &&
      !document.hidden;

    const scheduleNextFrame = () => {
      if (!canAnimate()) {
        return;
      }
      const videoEl = videoRef.current;
      if (videoEl && typeof videoEl.requestVideoFrameCallback === "function") {
        if (!rvfcId) {
          rvfcId = videoEl.requestVideoFrameCallback((now) => {
            rvfcId = 0;
            if (cancelled || contextLost || fallbackTriggered) {
              return;
            }
            const ok = renderFrameOnce(now);
            if (ok) {
              scheduleNextFrame();
            }
          });
        }
        return;
      }

      if (!rafId) {
        rafId = window.requestAnimationFrame((now) => {
          rafId = 0;
          if (cancelled || contextLost || fallbackTriggered) {
            return;
          }
          if (now - lastRafPollAt >= 36) {
            lastRafPollAt = now;
            if (!renderFrameOnce(now)) {
              return;
            }
          }
          scheduleNextFrame();
        });
      }
    };

    const handleResize = () => {
      if (fallbackTriggered) {
        return;
      }
      updateCanvasSize();
      uploadMediaSource();
      drawGlassFrame();
    };

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      contextLost = true;
      stopLoops();
      onWebglStateChange(false);
    };

    const handleMediaReady = () => {
      if (fallbackTriggered) {
        return;
      }
      uploadMediaSource();
      drawGlassFrame();
      scheduleNextFrame();
    };

    const handleVisibilityOrWake = () => {
      if (document.hidden) {
        prevFrameNow = 0;
        stopLoops();
      } else {
        handleMediaReady();
      }
    };

    const scheduleCursorRedraw = () => {
      if (
        cancelled ||
        contextLost ||
        fallbackTriggered ||
        document.hidden ||
        cursorRafId ||
        !stateRef.current.hasTexture
      ) {
        return;
      }
      cursorRafId = window.requestAnimationFrame(() => {
        cursorRafId = 0;
        drawGlassFrame();
      });
    };

    const handlePointerMove = (event: PointerEvent) => {
      if (!VELVET_GLASS_CONFIG.followCursorLight || event.pointerType === "touch") {
        return;
      }
      const rect = container.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        return;
      }
      const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1));
      const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1));
      const blendX = baseLightDir[0] * 0.28 + nx * 0.82;
      const blendY = baseLightDir[1] * 0.28 - ny * 0.82;
      const z = baseLightDir[2];
      const mag = Math.hypot(blendX, blendY, z) || 1;
      lightDir = [blendX / mag, blendY / mag, z / mag];
      scheduleCursorRedraw();
    };

    const handlePointerReset = () => {
      if (!VELVET_GLASS_CONFIG.followCursorLight) {
        return;
      }
      lightDir = [...baseLightDir];
      scheduleCursorRedraw();
    };

    canvas.addEventListener("webglcontextlost", handleContextLost);
    window.addEventListener("resize", handleResize, { passive: true });
    document.addEventListener("visibilitychange", handleVisibilityOrWake);
    if (VELVET_GLASS_CONFIG.followCursorLight) {
      window.addEventListener("pointermove", handlePointerMove, { passive: true });
      document.addEventListener("pointerleave", handlePointerReset);
    }

    const videoEl = videoRef.current;
    const posterEl = posterImgRef.current;
    videoEl?.addEventListener("loadeddata", handleMediaReady);
    videoEl?.addEventListener("canplay", handleMediaReady);
    videoEl?.addEventListener("playing", handleMediaReady);
    posterEl?.addEventListener("load", handleMediaReady);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(container);
    }

    updateCanvasSize();
    uploadMediaSource();
    drawGlassFrame();
    scheduleNextFrame();

    return () => {
      cancelled = true;
      stopLoops();
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      window.removeEventListener("resize", handleResize);
      document.removeEventListener("visibilitychange", handleVisibilityOrWake);
      if (VELVET_GLASS_CONFIG.followCursorLight) {
        window.removeEventListener("pointermove", handlePointerMove);
        document.removeEventListener("pointerleave", handlePointerReset);
      }
      videoEl?.removeEventListener("loadeddata", handleMediaReady);
      videoEl?.removeEventListener("canplay", handleMediaReady);
      videoEl?.removeEventListener("playing", handleMediaReady);
      posterEl?.removeEventListener("load", handleMediaReady);
      resizeObserver?.disconnect();

      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [containerRef, onWebglStateChange, posterImgRef, reducedMotion, videoRef]);

  useEffect(() => {
    if (isPlaying && isInViewport && !reducedMotion && !document.hidden) {
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        video.dispatchEvent(new Event("playing"));
      }
    }
  }, [isInViewport, isPlaying, reducedMotion, videoRef]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[4] h-full w-full"
    />
  );
}
