const CACHE_VERSION = "roadsense-shell-v1";
const PRECACHE_SHELL_URLS = [
  "/",
  "/index.html",
  "/manifest.webmanifest",
  "/favicon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];

const PRIVATE_PATH_PREFIXES = [
  "/rest/",
  "/auth/",
  "/storage/",
  "/functions/",
  "/realtime/",
  "/api/",
];

const DEV_RUNTIME_PREFIXES = ["/@vite", "/@react-refresh", "/src/", "/node_modules/"];
const LANDING_MEDIA_PREFIX = "/assets/landing/";
const SENSITIVE_QUERY_KEYS = [
  "token",
  "access_token",
  "refresh_token",
  "code",
  "sig",
  "x-amz-signature",
];
const STATIC_PATH_PREFIXES = ["/assets/", "/icons/"];
const EXACT_SHELL_ASSETS = new Set(["/manifest.webmanifest", "/favicon.svg"]);
const STATIC_EXTENSION_PATTERN = /\.(?:js|css|woff2?|svg|png|webp|webmanifest)$/i;

function classifyRequest(request) {
  if (!request || request.method !== "GET") {
    return "ignore";
  }

  if (request.headers && request.headers.has("authorization")) {
    return "ignore";
  }

  let parsed;
  try {
    parsed = new URL(request.url, self.location.origin);
  } catch {
    return "ignore";
  }

  // Never intercept or cache cross-origin traffic (Supabase Auth/REST/Storage, OpenFreeMap tiles).
  if (parsed.origin !== self.location.origin) {
    return "ignore";
  }

  const lowerPath = parsed.pathname.toLowerCase();

  if (DEV_RUNTIME_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) {
    return "ignore";
  }

  if (lowerPath.startsWith(LANDING_MEDIA_PREFIX)) {
    return "ignore";
  }

  if (PRIVATE_PATH_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) {
    return "ignore";
  }

  for (const key of SENSITIVE_QUERY_KEYS) {
    if (parsed.searchParams.has(key)) {
      return "ignore";
    }
  }

  if (request.mode === "navigate") {
    return "navigation_shell";
  }

  if (
    EXACT_SHELL_ASSETS.has(lowerPath) ||
    STATIC_PATH_PREFIXES.some((prefix) => lowerPath.startsWith(prefix)) ||
    STATIC_EXTENSION_PATTERN.test(lowerPath)
  ) {
    return "static_asset";
  }

  return "ignore";
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(async (cache) => {
      for (const shellUrl of PRECACHE_SHELL_URLS) {
        try {
          const response = await fetch(shellUrl, { cache: "no-cache" });
          if (response && response.ok && response.type === "basic") {
            await cache.put(shellUrl, response.clone());
          }
        } catch {
          // Ignore individual precache failures so install completes gracefully.
        }
      }
    }),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("roadsense-shell-") && key !== CACHE_VERSION)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    void self.skipWaiting();
  }
});

self.addEventListener("fetch", (event) => {
  const classification = classifyRequest(event.request);
  if (classification === "ignore") {
    return;
  }

  if (classification === "navigation_shell") {
    event.respondWith(
      fetch(event.request)
        .then(async (response) => {
          if (response && response.ok && response.type === "basic") {
            const url = new URL(event.request.url);
            if (!url.search) {
              const cache = await caches.open(CACHE_VERSION);
              await cache.put("/index.html", response.clone());
            }
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_VERSION);
          const fallback = (await cache.match("/index.html")) || (await cache.match("/"));
          if (fallback) {
            return fallback;
          }
          return new Response("Offline shell unavailable.", {
            status: 503,
            statusText: "Service Unavailable",
            headers: { "Content-Type": "text/plain; charset=utf-8" },
          });
        }),
    );
    return;
  }

  event.respondWith(
    caches.open(CACHE_VERSION).then(async (cache) => {
      const cached = await cache.match(event.request);
      if (cached) {
        event.waitUntil(
          fetch(event.request)
            .then((networkResponse) => {
              if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
                return cache.put(event.request, networkResponse.clone());
              }
              return undefined;
            })
            .catch(() => undefined),
        );
        return cached;
      }

      const networkResponse = await fetch(event.request);
      if (networkResponse && networkResponse.ok && networkResponse.type === "basic") {
        await cache.put(event.request, networkResponse.clone());
      }
      return networkResponse;
    }),
  );
});
