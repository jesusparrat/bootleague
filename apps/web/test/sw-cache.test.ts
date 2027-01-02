import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";

describe("service worker y poda segura de cachés", () => {
  it("poda solo cachés propias bootleague-* obsoletas y excluye /v1/* y /health", async () => {
    const swPath = resolve(import.meta.dirname, "../public/sw.js");
    const code = readFileSync(swPath, "utf8");

    const listeners = new Map<string, (event: unknown) => void>();
    const existingCaches = new Set(["bootleague-shell", "bootleague-shell-v1", "bootleague-shell-v2", "otra-app-cache", "workbox-precache"]);
    const deleted: string[] = [];

    const context = {
      URL,
      caches: {
        keys: async () => [...existingCaches],
        delete: async (name: string) => {
          deleted.push(name);
          return existingCaches.delete(name);
        },
        open: async () => ({
          put: async () => undefined,
          match: async () => undefined,
        }),
      },
      fetch: async () => ({ ok: true, clone: () => ({}) }),
      self: {
        location: { origin: "https://bootleague.local" },
        skipWaiting: async () => undefined,
        clients: { claim: async () => undefined },
        addEventListener: (type: string, fn: (event: unknown) => void) => {
          listeners.set(type, fn);
        },
      },
    };

    vm.runInNewContext(code, context);

    const activate = listeners.get("activate");
    assert.ok(activate, "debe registrar activate");
    let waitPromise: Promise<unknown> | null = null;
    activate({
      waitUntil: (p: Promise<unknown>) => {
        waitPromise = p;
      },
    });
    await waitPromise;

    assert.deepEqual(deleted.sort(), ["bootleague-shell", "bootleague-shell-v1", "bootleague-shell-v2"]);
    assert.equal(existingCaches.has("otra-app-cache"), true);
    assert.equal(existingCaches.has("workbox-precache"), true);

    const fetchListener = listeners.get("fetch");
    assert.ok(fetchListener, "debe registrar fetch");

    let responded = false;
    const mkFetchEvent = (url: string, method = "GET") => ({
      request: { url, method },
      respondWith: () => {
        responded = true;
      },
    });

    responded = false;
    fetchListener(mkFetchEvent("https://bootleague.local/v1/catalog"));
    assert.equal(responded, false, "/v1/* no debe pasar por caché");

    responded = false;
    fetchListener(mkFetchEvent("https://bootleague.local/health"));
    assert.equal(responded, false, "/health no debe pasar por caché");

    responded = false;
    fetchListener(mkFetchEvent("https://other.example/asset.js"));
    assert.equal(responded, false, "otro origen no debe interceptarse");

    responded = false;
    fetchListener(mkFetchEvent("https://bootleague.local/?pair=123456"));
    assert.equal(responded, false, "las URLs con ?pair= no deben pasar por caché");

    responded = false;
    fetchListener(mkFetchEvent("https://bootleague.local/index.html"));
    assert.equal(responded, true, "el shell GET propio sí se gestiona");

    responded = false;
    fetchListener(mkFetchEvent("https://bootleague.local/assets/app/authenticated-app.js"));
    assert.equal(responded, true, "los chunks autenticados pasan por el SW sin precache");
  });
});
