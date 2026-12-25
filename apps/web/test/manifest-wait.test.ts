import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { waitForPlayableManifest } from "../src/manifest-wait.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("waitForPlayableManifest", () => {
  it("devuelve true cuando el manifiesto ya tiene segmento", async () => {
    globalThis.fetch = (async () => new Response("#EXTM3U\n#EXTINF:2,\nseg.ts\n", { status: 200 })) as typeof fetch;
    assert.equal(await waitForPlayableManifest("/m", "t", new AbortController().signal), true);
  });

  it("respeta el deadline absoluto ante 503 lentos y seguidos", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const started = Date.now();
    const ok = await waitForPlayableManifest("/m", "t", new AbortController().signal, {
      deadlineMs: 120,
      retryMs: 20,
      maxAttempts: 10_000,
    });
    assert.equal(ok, false);
    assert.ok(Date.now() - started < 1_000);
    assert.ok(calls < 10_000);
  });

  it("corta una petición colgada al llegar el deadline", async () => {
    globalThis.fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("abortado")));
      })) as typeof fetch;
    const started = Date.now();
    const ok = await waitForPlayableManifest("/m", "t", new AbortController().signal, { deadlineMs: 80 });
    assert.equal(ok, false);
    assert.ok(Date.now() - started < 1_000);
  });

  it("devuelve false si se aborta desde fuera", async () => {
    globalThis.fetch = (async () => new Response("", { status: 503 })) as typeof fetch;
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 30);
    assert.equal(await waitForPlayableManifest("/m", "t", abort.signal, { retryMs: 10 }), false);
  });
});

describe("diagnóstico del calentamiento", () => {
  it("anota la razón del upstream cuando el manifiesto no llega", async () => {
    const { clearIncidents, getIncidents, setIncidentPlaybackRound } = await import("../src/diagnostics.ts");
    clearIncidents();
    setIncidentPlaybackRound(4);
    const original = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response("", { status: 503, headers: { "X-BootLeague-Upstream-Reason": "manifest_not_ready" } })) as typeof fetch;
    try {
      const ok = await waitForPlayableManifest("/m", "t", new AbortController().signal, {
        retryMs: 5,
        maxAttempts: 2,
      });
      assert.equal(ok, false);
    } finally {
      globalThis.fetch = original;
    }
    const [incident] = getIncidents();
    assert.equal(incident?.source, "manifest");
    assert.equal(incident?.upstreamReason, "manifest_not_ready");
    assert.equal(incident?.cause, "engine_error");
    assert.equal(incident?.playbackRound, 4);
  });

  it("el incidente del manifiesto conserva la ronda del inicio del intento", async () => {
    const { clearIncidents, getIncidents, setIncidentPlaybackRound } = await import("../src/diagnostics.ts");
    clearIncidents();
    setIncidentPlaybackRound(2);
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      if (calls === 1) setIncidentPlaybackRound(99);
      return new Response("", { status: 503 });
    }) as typeof fetch;
    const ok = await waitForPlayableManifest("/m", "t", new AbortController().signal, {
      retryMs: 5,
      maxAttempts: 3,
    });
    assert.equal(ok, false);
    const [incident] = getIncidents();
    assert.equal(incident?.playbackRound, 2);
  });
});
