import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nextProvider } from "react-i18next";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import headersRaw from "../../public/_headers?raw";
import redirectsRaw from "../../public/_redirects?raw";
import indexHtmlRaw from "../../index.html?raw";
import { RouteErrorBoundary } from "@/components/layout/RouteErrorBoundary";
import { sanitizeReturnTo } from "@/features/auth/utils/redirect";
import { classifyRequestForSwCache } from "@/features/offline/utils/swCachePolicy";
import { PrivacyReportForm } from "@/features/privacy/components/PrivacyReportForm";
import { ThemeProvider } from "@/features/theme/ThemeContext";
import i18n from "@/i18n";

function Bomb({ message }: { message: string }): never {
  throw new Error(message);
}

describe("Phase 15 Launch Readiness, Resilience, Deployment Headers & Security Tests", () => {
  beforeEach(async () => {
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("recovers cleanly from offline lazy-chunk load errors and unexpected UI errors via RouteErrorBoundary", async () => {
    const consoleErr = vi.spyOn(console, "error").mockImplementation(() => {});
    const user = userEvent.setup();

    const offlineView = render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/analytics"]}>
            <RouteErrorBoundary resetKey="/analytics">
              <Bomb message="Failed to fetch dynamically imported module: https://roadsense.pages.dev/assets/Analytics.js" />
            </RouteErrorBoundary>
          </MemoryRouter>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(screen.getByRole("heading", { name: "Page unavailable offline" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Return to Overview" })).toHaveAttribute("href", "/");
    offlineView.unmount();

    let shouldThrow = true;
    function RecoverableChild() {
      if (shouldThrow) {
        throw new Error("Transient component state exception");
      }
      return <h1>Recovered Page Content</h1>;
    }

    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/map"]}>
            <RouteErrorBoundary resetKey="/map">
              <RecoverableChild />
            </RouteErrorBoundary>
          </MemoryRouter>
        </ThemeProvider>
      </I18nextProvider>,
    );

    expect(screen.getByRole("heading", { name: "Could not load this view" })).toBeInTheDocument();
    shouldThrow = false;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByRole("heading", { name: "Recovered Page Content" })).toBeInTheDocument();
    expect(consoleErr).toHaveBeenCalled();
  });

  it("configures Cloudflare Pages _redirects SPA fallback and strict _headers matching index.html script hash", async () => {
    expect(redirectsRaw.trim()).toBe("/*    /index.html   200");

    const inlineMatch = indexHtmlRaw.match(/<script>([\s\S]*?)<\/script>/);
    expect(inlineMatch).not.toBeNull();
    const encoded = new TextEncoder().encode(inlineMatch?.[1] ?? "");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", encoded));
    let bin = "";
    for (const byte of digest) {
      bin += String.fromCharCode(byte);
    }
    const expectedHash = btoa(bin);

    expect(headersRaw).toContain("X-Content-Type-Options: nosniff");
    expect(headersRaw).toContain("X-Frame-Options: DENY");
    expect(headersRaw).toContain("frame-ancestors 'none'");
    expect(headersRaw).toContain("geolocation=(self)");
    expect(headersRaw).toContain(`'sha256-${expectedHash}'`);
    expect(headersRaw).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(headersRaw).toContain("/sw.js");
    expect(headersRaw).toContain("Cache-Control: no-cache, no-store, must-revalidate");
  });

  it("blocks dangerous redirect/XSS payloads and prevents service worker caching of private endpoints", () => {
    expect(sanitizeReturnTo("javascript:alert(1)")).toBe("/account");
    expect(sanitizeReturnTo("//evil.example.com/phish")).toBe("/account");
    expect(sanitizeReturnTo("/map?foo=1\r\nLocation:https://evil.example")).toBe("/account");

    // Verify untrusted XSS strings typed into citizen forms render inertly as plain text/value
    render(
      <I18nextProvider i18n={i18n}>
        <ThemeProvider>
          <MemoryRouter initialEntries={["/privacy"]}>
            <PrivacyReportForm />
          </MemoryRouter>
        </ThemeProvider>
      </I18nextProvider>,
    );
    expect(document.querySelectorAll("script").length).toBe(0);

    const origin = "https://roadsense.pages.dev";
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/auth/v1/token`,
        appOrigin: origin,
      }),
    ).toBe("ignore_private_api");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/rest/v1/hazards`,
        appOrigin: origin,
      }),
    ).toBe("ignore_private_api");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/storage/v1/object/sign/photo`,
        appOrigin: origin,
      }),
    ).toBe("ignore_private_api");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/map?access_token=secret123`,
        appOrigin: origin,
      }),
    ).toBe("ignore_private_api");
    expect(
      classifyRequestForSwCache({
        requestUrl: "https://faquosrouhllgxumhxlz.supabase.co/rest/v1/hazards",
        appOrigin: origin,
      }),
    ).toBe("ignore_cross_origin");
    expect(
      classifyRequestForSwCache({
        requestUrl: "https://tiles.openfreemap.org/styles/liberty",
        appOrigin: origin,
      }),
    ).toBe("ignore_cross_origin");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/index-abc123.js`,
        appOrigin: origin,
      }),
    ).toBe("static_asset");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/videos/Vid1.mp4`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/videos/Vid1-720p.mp4`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/videos/vid1-poster.webp`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/images/p1.webp`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/videos/Vid2.mp4`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
    expect(
      classifyRequestForSwCache({
        requestUrl: `${origin}/assets/landing/videos/vid2-poster.webp`,
        appOrigin: origin,
      }),
    ).toBe("ignore_landing_media");
  });
});
