import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LANDING_SHOWCASE_IMAGES } from "@/features/landing/config/imageConfig";
import {
  LANDING_CHAPTER_ANCHORS,
  LANDING_VIDEO_META,
  resolveLandingHardwareProfile,
  selectPreferredLandingVideoSrc,
  VELVET_GLASS_CONFIG,
} from "@/features/landing/config/landingConfig";
import { DEMO_MAP_MARKERS } from "@/features/landing/config/staticMapData";
import i18n from "@/i18n";
import { LandingPage } from "@/pages/LandingPage";

function mockNavigatorCapabilities(opts: {
  cores?: number;
  deviceMemory?: number;
  saveData?: boolean;
  effectiveType?: string;
  innerWidth?: number;
  coarsePointer?: boolean;
  reducedMotion?: boolean;
}) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: opts.innerWidth ?? 1440,
  });
  Object.defineProperty(window.navigator, "hardwareConcurrency", {
    configurable: true,
    value: opts.cores ?? 8,
  });
  Object.defineProperty(window.navigator, "deviceMemory", {
    configurable: true,
    value: opts.deviceMemory ?? 8,
  });
  Object.defineProperty(window.navigator, "connection", {
    configurable: true,
    value: {
      saveData: opts.saveData ?? false,
      effectiveType: opts.effectiveType ?? "4g",
    },
  });
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
    matches:
      (query === "(prefers-reduced-motion: reduce)" && Boolean(opts.reducedMotion)) ||
      (query === "(pointer: coarse)" && Boolean(opts.coarsePointer)),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe("Liquid Glass Landing Configuration, Mirrored Video, Motion Prefs, Adaptive Perf, and Footer", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    delete (HTMLVideoElement.prototype as { requestVideoFrameCallback?: unknown })
      .requestVideoFrameCallback;
    delete (HTMLVideoElement.prototype as { cancelVideoFrameCallback?: unknown })
      .cancelVideoFrameCallback;
    vi.restoreAllMocks();
  });

  it("configures faststart Vid1.mp4 and hardware-friendly 720p variant under Cloudflare 25 MiB limit", () => {
    const maxIndividualBytes = 25 * 1024 * 1024;
    expect(LANDING_VIDEO_META.file).toBe("Vid1.mp4");
    expect(LANDING_VIDEO_META.faststart).toBe(true);
    expect(LANDING_VIDEO_META.width).toBe(1920);
    expect(LANDING_VIDEO_META.height).toBe(1080);
    expect(LANDING_VIDEO_META.optimizedBytes).toBeLessThan(maxIndividualBytes);
    expect(LANDING_VIDEO_META.videoSrc).toBe("/assets/landing/videos/Vid1.mp4");
    expect(LANDING_VIDEO_META.posterSrc).toBe("/assets/landing/videos/vid1-poster.webp");

    expect(LANDING_VIDEO_META.liteVideoSrc).toBe("/assets/landing/videos/Vid1-720p.mp4");
    expect(LANDING_VIDEO_META.liteWidth).toBe(1280);
    expect(LANDING_VIDEO_META.liteHeight).toBe(720);
    expect(LANDING_VIDEO_META.liteBytes).toBeLessThan(LANDING_VIDEO_META.optimizedBytes);

    expect(VELVET_GLASS_CONFIG.ior).toBe(1.54);
    expect(VELVET_GLASS_CONFIG.dispersion).toBe(0.65);
    expect(VELVET_GLASS_CONFIG.tintHex).toBe("#141414");
    expect(VELVET_GLASS_CONFIG.tint[0]).toBe(VELVET_GLASS_CONFIG.tint[1]);
    expect(VELVET_GLASS_CONFIG.tint[1]).toBe(VELVET_GLASS_CONFIG.tint[2]);
    expect(VELVET_GLASS_CONFIG.tintDensity).toBe(0.44);
    expect(VELVET_GLASS_CONFIG.cardVeil).toBe(0.16);
    expect(VELVET_GLASS_CONFIG.edgeBorder).toBe(0.34);
    expect(VELVET_GLASS_CONFIG.specular).toBe(0.32);
    expect(VELVET_GLASS_CONFIG.fresnel).toBe(0.22);
    expect(VELVET_GLASS_CONFIG.lightAzimuthDeg).toBe(275);
    expect(VELVET_GLASS_CONFIG.lightElevationDeg).toBe(18);
    expect(VELVET_GLASS_CONFIG.followCursorLight).toBe(true);
  });

  it("selects 720p video and lightweight glass automatically for resource-constrained hardware or mobile", () => {
    mockNavigatorCapabilities({
      cores: 8,
      deviceMemory: 8,
      innerWidth: 1440,
      saveData: false,
      coarsePointer: false,
    });
    expect(selectPreferredLandingVideoSrc()).toBe("/assets/landing/videos/Vid1.mp4");
    expect(resolveLandingHardwareProfile().startInLightweightGlass).toBe(false);

    mockNavigatorCapabilities({
      cores: 2,
      deviceMemory: 2,
      innerWidth: 1280,
      saveData: false,
      coarsePointer: false,
    });
    expect(selectPreferredLandingVideoSrc()).toBe("/assets/landing/videos/Vid1-720p.mp4");
    expect(resolveLandingHardwareProfile().startInLightweightGlass).toBe(true);

    mockNavigatorCapabilities({
      cores: 8,
      deviceMemory: 8,
      innerWidth: 390,
      coarsePointer: true,
    });
    expect(selectPreferredLandingVideoSrc()).toBe("/assets/landing/videos/Vid1-720p.mp4");
    expect(resolveLandingHardwareProfile().useSimpleShaderOptics).toBe(true);
  });

  it("renders expanded Chapter 01 content without playback controls inside the glass container, keeping accessible pause in footer", async () => {
    const user = userEvent.setup();
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440 });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const glassContainer = container.querySelector(".rs-glass-container") as HTMLElement;
    expect(glassContainer).not.toBeNull();
    // In JSDOM without WebGL drivers, CSS glass fallback activates automatically.
    expect(glassContainer).toHaveAttribute("data-glass-fallback", "true");

    // Zero playback control buttons inside the liquid glass container during normal use
    expect(within(glassContainer).queryByRole("button")).toBeNull();

    // Header hosts neutral dark Velvet Crystal controls plus ignite-orange Create Account CTA
    const header = screen.getByRole("banner");
    expect(header.querySelector(".rs-nav-glass-cluster")).not.toBeNull();
    expect(header.querySelector(".rs-nav-glass-lang")).not.toBeNull();
    const headerExploreMap = within(header).getByRole("link", { name: "Explore Map" });
    expect(headerExploreMap).toHaveAttribute("href", `#${LANDING_CHAPTER_ANCHORS.mapPreview}`);
    const headerSignIn = within(header).getByRole("link", { name: "Sign In" });
    expect(headerSignIn.className).toContain("rs-nav-glass-btn");
    expect(headerSignIn.className).toContain("rs-lg-surface");
    expect(headerSignIn.className).not.toContain("rs-lg-surface--orange");

    const headerCreateAccount = within(header).getByRole("link", { name: "Create Account" });
    expect(headerCreateAccount.className).toContain("rs-nav-glass-btn--primary");
    expect(headerCreateAccount.className).toContain("rs-lg-surface--orange");

    // Expanded Chapter 01 copy + About RoadSense section + CTAs inside left container
    expect(
      within(glassContainer).getByRole("heading", { level: 1, name: "Every road matters." }),
    ).toBeInTheDocument();
    expect(
      within(glassContainer).getByText(
        "Report road hazards, verify them together, and track repairs across India.",
      ),
    ).toBeInTheDocument();
    expect(
      within(glassContainer).getByText(
        /RoadSense is an independent, community-driven platform that connects citizens through shared observations of road conditions/i,
      ),
    ).toBeInTheDocument();

    // Hero CTAs match ignite-orange and neutral-dark liquid glass styling, pointing Report a Hazard to /report-anonymous
    const reportHazardCta = within(glassContainer).getByRole("link", { name: "Report a Hazard" });
    expect(reportHazardCta).toHaveAttribute("href", "/report-anonymous");
    expect(reportHazardCta.className).toContain("rs-lg-surface--orange");
    expect(within(glassContainer).getByText("No account required.")).toBeInTheDocument();

    const exploreMap = within(glassContainer).getByRole("link", { name: "Explore Hazard Map" });
    expect(exploreMap).toHaveAttribute("href", `#${LANDING_CHAPTER_ANCHORS.mapPreview}`);
    expect(exploreMap.className).toContain("rs-lg-surface");
    expect(exploreMap.className).not.toContain("rs-lg-surface--orange");

    // Clicking header or hero Explore Map links scrolls smoothly to #landing-map-preview
    const scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    await user.click(exploreMap);
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        behavior: "smooth",
      }),
    );

    const videos = container.querySelectorAll("video");
    expect(videos).toHaveLength(1);
    const video = videos[0]!;
    expect(video.getAttribute("src")).toBe("/assets/landing/videos/Vid1.mp4");
    expect(video.getAttribute("poster")).toBe("/assets/landing/videos/vid1-poster.webp");
    expect(video.loop).toBe(true);
    expect(video.muted).toBe(true);
    expect(video.playsInline).toBe(true);
    expect(video.controls).toBe(false);

    // Accessibility pause toggle lives cleanly outside in the footer
    const footer = screen.getByRole("contentinfo");
    const pauseButton = within(footer).getByRole("button", { name: "Pause background video" });
    expect(pauseButton).toHaveAttribute("aria-pressed", "false");

    await user.click(pauseButton);
    const playButton = within(footer).getByRole("button", { name: "Play background video" });
    expect(playButton).toHaveAttribute("aria-pressed", "true");

    expect(within(footer).getByRole("link", { name: "About" })).toHaveAttribute(
      "href",
      "#chapter-about",
    );
    expect(within(footer).getByRole("link", { name: "How It Works" })).toHaveAttribute(
      "href",
      "#chapter-how-it-works",
    );
    expect(within(footer).getByRole("link", { name: "Explore Map" })).toHaveAttribute(
      "href",
      "/map",
    );
    expect(within(footer).getByRole("link", { name: "Privacy Policy" })).toHaveAttribute(
      "href",
      "/privacy",
    );
    expect(within(footer).getByRole("link", { name: "Terms and Conditions" })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(within(footer).getByRole("link", { name: "Community Guidelines" })).toHaveAttribute(
      "href",
      "/community-guidelines",
    );
  });

  it("respects prefers-reduced-motion with a static poster fallback and lightweight glass", () => {
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440, reducedMotion: true });

    const { container, unmount } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    expect(container.querySelectorAll("video")).toHaveLength(0);
    const posterImg = container.querySelector("img.rs-glass-video-media");
    expect(posterImg).not.toBeNull();
    expect(posterImg?.getAttribute("src")).toBe("/assets/landing/videos/vid1-poster.webp");
    expect(container.querySelector(".rs-glass-container")).toHaveAttribute(
      "data-glass-fallback",
      "true",
    );
    unmount();
  });

  it("uses requestVideoFrameCallback and automatically degrades to CSS glass fallback on sustained lag without unmounting the video", () => {
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440 });

    const rvfcQueue: Array<(now: number, meta: unknown) => void> = [];
    const mockGl = {
      VERTEX_SHADER: 35633,
      FRAGMENT_SHADER: 35632,
      COMPILE_STATUS: 35713,
      LINK_STATUS: 35714,
      ARRAY_BUFFER: 34962,
      STATIC_DRAW: 35044,
      FLOAT: 5126,
      UNPACK_FLIP_Y_WEBGL: 37440,
      TEXTURE_2D: 3553,
      TEXTURE_WRAP_S: 10242,
      TEXTURE_WRAP_T: 10243,
      CLAMP_TO_EDGE: 33071,
      TEXTURE_MIN_FILTER: 10241,
      TEXTURE_MAG_FILTER: 10240,
      LINEAR: 9729,
      BLEND: 3042,
      ONE: 1,
      ONE_MINUS_SRC_ALPHA: 771,
      RGBA: 6408,
      UNSIGNED_BYTE: 5121,
      COLOR_BUFFER_BIT: 16384,
      TRIANGLES: 4,
      createShader: vi.fn(() => ({})),
      shaderSource: vi.fn(),
      compileShader: vi.fn(),
      getShaderParameter: vi.fn(() => true),
      deleteShader: vi.fn(),
      createProgram: vi.fn(() => ({})),
      attachShader: vi.fn(),
      linkProgram: vi.fn(),
      getProgramParameter: vi.fn(() => true),
      deleteProgram: vi.fn(),
      createBuffer: vi.fn(() => ({})),
      bindBuffer: vi.fn(),
      bufferData: vi.fn(),
      deleteBuffer: vi.fn(),
      getAttribLocation: vi.fn(() => 0),
      enableVertexAttribArray: vi.fn(),
      vertexAttribPointer: vi.fn(),
      pixelStorei: vi.fn(),
      createTexture: vi.fn(() => ({})),
      bindTexture: vi.fn(),
      texParameteri: vi.fn(),
      texImage2D: vi.fn(),
      deleteTexture: vi.fn(),
      enable: vi.fn(),
      blendFunc: vi.fn(),
      getUniformLocation: vi.fn(() => ({})),
      viewport: vi.fn(),
      clearColor: vi.fn(),
      clear: vi.fn(),
      useProgram: vi.fn(),
      uniform1i: vi.fn(),
      uniform1f: vi.fn(),
      uniform2f: vi.fn(),
      uniform3f: vi.fn(),
      drawArrays: vi.fn(),
    };

    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => mockGl as never);
    let nextHandle = 1;
    Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", {
      configurable: true,
      value: vi.fn((cb: (now: number, meta: unknown) => void) => {
        rvfcQueue.push(cb);
        return nextHandle++;
      }),
    });
    Object.defineProperty(HTMLVideoElement.prototype, "cancelVideoFrameCallback", {
      configurable: true,
      value: vi.fn(),
    });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const glassContainer = container.querySelector(".rs-glass-container") as HTMLElement;
    const video = container.querySelector("video")!;
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    Object.defineProperty(video, "videoWidth", { configurable: true, value: 1920 });
    Object.defineProperty(video, "videoHeight", { configurable: true, value: 1080 });

    let fakeVideoTime = 0.04;
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => fakeVideoTime,
    });

    // Fire initial canplay so loop binds rvfc cleanly
    act(() => {
      video.dispatchEvent(new Event("canplay"));
    });

    expect(glassContainer).toHaveAttribute("data-glass-fallback", "false");
    expect(rvfcQueue.length).toBeGreaterThan(0);

    // Simulate 16 slow decoded frames (>100ms frame intervals) -> triggers adaptive CSS fallback
    act(() => {
      let timestamp = 100;
      for (let i = 0; i < 16 && rvfcQueue.length > 0; i += 1) {
        const cb = rvfcQueue.shift()!;
        fakeVideoTime += 0.0417;
        timestamp += 110;
        cb(timestamp, {});
      }
    });

    expect(glassContainer).toHaveAttribute("data-glass-fallback", "true");
    // Single video element remains intact without unmounting/restarting
    expect(container.querySelectorAll("video")).toHaveLength(1);
  });

  it("renders the lazy-loaded P2-P1-P3 showcase section after Chapter 04 with Create Account and Sign In CTAs", () => {
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440 });

    expect(LANDING_SHOWCASE_IMAGES.p1.src).toBe("/assets/landing/images/p1.webp");
    expect(LANDING_SHOWCASE_IMAGES.p2.src).toBe("/assets/landing/images/p2.webp");
    expect(LANDING_SHOWCASE_IMAGES.p3.src).toBe("/assets/landing/images/p3.webp");
    expect(LANDING_SHOWCASE_IMAGES.p1.width).toBe(960);

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const fanSection = container.querySelector("section.rs-fan-scroll-wrapper") as HTMLElement;
    expect(fanSection).not.toBeNull();
    expect(fanSection).toHaveAttribute("aria-label", "Road hazard visual field capture showcase");

    // Verify order inside fanned section stage: Create Account (left), P2/P1/P3 triad (center), Sign In (right)
    const stageChildren = Array.from(fanSection.querySelector(".rs-fan-stage")!.children);
    expect(stageChildren).toHaveLength(3);
    expect(
      within(stageChildren[0] as HTMLElement).getByRole("link", { name: "Create Account" }),
    ).toHaveAttribute("href", "/register");
    expect(
      within(stageChildren[2] as HTMLElement).getByRole("link", { name: "Sign In" }),
    ).toHaveAttribute("href", "/login");

    const triadEl = stageChildren[1] as HTMLElement;
    const wordmark = triadEl.querySelector(".rs-fan-backdrop-wordmark") as HTMLElement;
    expect(wordmark).not.toBeNull();
    expect(wordmark).toHaveTextContent("RoadSense");
    expect(wordmark).toHaveAttribute("aria-hidden", "true");
    expect(triadEl.firstElementChild).toBe(wordmark);

    const triadImgs = Array.from(triadEl.querySelectorAll("img"));
    expect(triadImgs).toHaveLength(3);
    expect(triadImgs.map((img) => img.getAttribute("src"))).toEqual([
      "/assets/landing/images/p2.webp",
      "/assets/landing/images/p3.webp",
      "/assets/landing/images/p1.webp",
    ]);
    for (const img of triadImgs) {
      expect(img).toHaveAttribute("loading", "lazy");
    }
  });

  it("renders the static non-interactive Explore Map preview between the glass stage and 3-image showcase", () => {
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440 });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const mainEl = screen.getByRole("main");
    const mainSections = Array.from(mainEl.querySelectorAll(":scope > section"));
    expect(mainSections.map((el) => el.id || el.className)).toEqual([
      "rs-glass-scroll-wrapper",
      "landing-map-preview",
      "rs-fan-scroll-wrapper",
    ]);

    const mapSection = container.querySelector("#landing-map-preview") as HTMLElement;
    expect(mapSection).not.toBeNull();
    expect(within(mapSection).getByText("Illustrative map · Demo reports")).toBeInTheDocument();
    expect(
      within(mapSection).getByText("Map boundary: Survey of India / DataMeet (CC-BY-SA-2.5)"),
    ).toBeInTheDocument();
    expect(within(mapSection).getByText("Unconfirmed")).toBeInTheDocument();
    expect(within(mapSection).getByText("Community Confirmed")).toBeInTheDocument();
    expect(within(mapSection).getByText("Community Resolved")).toBeInTheDocument();
    expect(within(mapSection).getByText("Potholes")).toBeInTheDocument();
    expect(within(mapSection).getByText("Road cracks")).toBeInTheDocument();
    expect(within(mapSection).getByText("Damaged dividers")).toBeInTheDocument();
    expect(within(mapSection).getByText("Damaged road signs")).toBeInTheDocument();

    // Verify 14 strictly non-interactive demo markers with zero buttons or clickable controls inside .rs-map-frame
    expect(DEMO_MAP_MARKERS).toHaveLength(14);
    const mapFrame = mapSection.querySelector(".rs-map-frame") as HTMLElement;
    expect(within(mapFrame).queryAllByRole("button")).toHaveLength(0);
    expect(within(mapFrame).queryAllByRole("link")).toHaveLength(0);
  });

  it("shows the static final fanned showcase immediately under prefers-reduced-motion", async () => {
    mockNavigatorCapabilities({ cores: 8, deviceMemory: 8, innerWidth: 1440, reducedMotion: true });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const fanStage = container.querySelector(".rs-fan-stage") as HTMLElement;
    expect(fanStage).toHaveAttribute("data-fan-ready", "true");
    await waitFor(() => {
      expect(fanStage.style.getPropertyValue("--rs-fan-wordmark")).toBe("1");
    });
  });

  it("adapts the mobile hero naturally without viewport height locks or hidden CTA notes", () => {
    mockNavigatorCapabilities({
      cores: 8,
      deviceMemory: 8,
      innerWidth: 390,
      coarsePointer: true,
    });

    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const scrollWrapper = container.querySelector(".rs-glass-scroll-wrapper") as HTMLElement;
    const glassContainer = container.querySelector(".rs-glass-container") as HTMLElement;
    const textFlow = container.querySelector(".rs-glass-chapters-flow") as HTMLElement;

    expect(scrollWrapper).not.toBeNull();
    expect(scrollWrapper.style.height).toBe("");
    expect(textFlow.style.transform).toBe("");
    expect(glassContainer).toHaveAttribute("data-glass-fallback", "true");

    expect(within(glassContainer).getByRole("link", { name: "Report a Hazard" })).toHaveAttribute(
      "href",
      "/report-anonymous",
    );
    expect(within(glassContainer).getByText("No account required.")).toBeInTheDocument();
    expect(within(glassContainer).getByRole("link", { name: "Explore Hazard Map" })).toBeVisible();
  });
});
