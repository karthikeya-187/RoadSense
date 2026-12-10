import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LANDING_VIDEO_META, VELVET_GLASS_CONFIG } from "@/features/landing/config/landingConfig";
import i18n from "@/i18n";
import { LandingPage } from "@/pages/LandingPage";

describe("Liquid Glass Landing Configuration, Mirrored Video, Motion Prefs, and Footer", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("configures faststart Vid1.mp4 under Cloudflare 25 MiB limit with Velvet Crystal optical parameters", () => {
    const maxIndividualBytes = 25 * 1024 * 1024;
    expect(LANDING_VIDEO_META.file).toBe("Vid1.mp4");
    expect(LANDING_VIDEO_META.faststart).toBe(true);
    expect(LANDING_VIDEO_META.width).toBe(1920);
    expect(LANDING_VIDEO_META.height).toBe(1080);
    expect(LANDING_VIDEO_META.optimizedBytes).toBeLessThan(maxIndividualBytes);
    expect(LANDING_VIDEO_META.videoSrc).toBe("/assets/landing/videos/Vid1.mp4");
    expect(LANDING_VIDEO_META.posterSrc).toBe("/assets/landing/videos/vid1-poster.webp");

    expect(VELVET_GLASS_CONFIG.ior).toBe(1.54);
    expect(VELVET_GLASS_CONFIG.dispersion).toBe(0.65);
    expect(VELVET_GLASS_CONFIG.fresnel).toBe(0.48);
  });

  it("renders a single continuous mirrored video element inside the glass container with CSS fallback and pause toggle", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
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
    expect(video.className).toContain("rs-glass-video-media");

    // In JSDOM without WebGL drivers, CSS glass fallback activates automatically.
    const glassContainer = container.querySelector(".rs-glass-container");
    expect(glassContainer).toHaveAttribute("data-glass-fallback", "true");

    const pauseButton = screen.getByRole("button", { name: "Pause background video" });
    expect(pauseButton).toHaveAttribute("aria-pressed", "false");

    await user.click(pauseButton);
    const playButton = screen.getByRole("button", { name: "Play background video" });
    expect(playButton).toHaveAttribute("aria-pressed", "true");

    const footer = screen.getByRole("contentinfo");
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

  it("respects prefers-reduced-motion by pausing video and activating lightweight static glass", () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const { container, unmount } = render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <LandingPage />
        </MemoryRouter>
      </I18nextProvider>,
    );

    const playButton = screen.getByRole("button", { name: "Play background video" });
    expect(playButton).toHaveAttribute("aria-pressed", "true");
    expect(container.querySelector(".rs-glass-container")).toHaveAttribute(
      "data-glass-fallback",
      "true",
    );
    unmount();
  });
});
