const CACHE_PREFIX = "bootleague-";
const SHELL = `${CACHE_PREFIX}shell-v3`;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(pruneOwnCaches().then(() => self.clients.claim()));
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET") return;
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/v1/") || url.pathname === "/v1" || url.pathname.startsWith("/health")) return;
  if (url.searchParams.has("pair")) return;
  if (isAuthenticatedAsset(url.pathname)) {
    event.respondWith(authenticatedAsset(event.request));
    return;
  }
  event.respondWith(networkThenCache(event.request));
});

function isAuthenticatedAsset(pathname) {
  return pathname === "/assets/app" || pathname.startsWith("/assets/app/");
}

async function pruneOwnCaches() {
  const keys = await caches.keys();
  const obsolete = keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== SHELL);
  await Promise.all(obsolete.map((key) => caches.delete(key)));
}

async function networkThenCache(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("sin red y sin copia");
  }
}

async function authenticatedAsset(request) {
  const cache = await caches.open(SHELL);
  try {
    let response = await fetch(request);
    if (!response.ok && (response.status === 401 || response.status === 408 || response.status === 429 || response.status >= 500)) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      response = await fetch(request);
    }
    if (response.ok) await cache.put(request, response.clone());
    else if (response.status === 401 || response.status === 404) await cache.delete(request);
    return response;
  } catch {
    const cached = await cache.match(request);
    if (cached) return cached;
    throw new Error("sin red y sin copia");
  }
}
