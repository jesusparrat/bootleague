import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, fetchCapabilities } from "../src/api.ts";
import { DEFAULT_FAIL_CLOSED_CAPABILITIES, parseCapabilities } from "../src/capabilities.ts";

describe("GET /v1/capabilities y fail-closed en PWA", () => {
  it("parsea capacidades de admin y público sin permitir manualLogin en público", () => {
    assert.deepEqual(
      parseCapabilities({
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
      }),
      {
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
      },
    );

    assert.deepEqual(
      parseCapabilities({
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
        publicOrigin: "https://BOOTLEAGUE.DUCKDNS.ORG:8443/",
      }),
      {
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
        publicOrigin: "https://bootleague.duckdns.org:8443",
      },
    );

    // El listener público nunca puede inyectar publicOrigin
    assert.deepEqual(
      parseCapabilities({
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: true,
        publicOrigin: "https://bootleague.duckdns.org:8443",
      }),
      {
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: false,
        legacyPairing: false,
      },
    );

    // Orígenes malformados en admin se descartan en modo fail-closed
    for (const badOrigin of [
      "http://bootleague.duckdns.org:8443",
      "https://user:pass@bootleague.duckdns.org:8443",
      "https://bootleague.duckdns.org:8443/app",
      "https://bootleague.duckdns.org:8443?x=1",
      "https://bootleague.duckdns.org:8443#frag",
      "\nhttps://bootleague.duckdns.org:8443",
      "https://bootleague.duckdns.org:",
      123,
    ]) {
      const parsed = parseCapabilities({
        ingress: "admin",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: false,
        publicOrigin: badOrigin,
      });
      assert.equal("publicOrigin" in parsed, false, `Debía omitir publicOrigin inválido: ${String(badOrigin)}`);
    }

    assert.deepEqual(parseCapabilities(null), DEFAULT_FAIL_CLOSED_CAPABILITIES);
    assert.deepEqual(parseCapabilities("basura"), DEFAULT_FAIL_CLOSED_CAPABILITIES);
  });

  it("fetchCapabilities pide GET /v1/capabilities con no-store y cae en fail-closed ante error", async () => {
    const seen: Array<{ url: string; method?: string; cache?: RequestCache }> = [];
    const okCaps = await fetchCapabilities(async (input, init) => {
      seen.push({ url: String(input), method: init?.method, cache: init?.cache });
      return new Response(
        JSON.stringify({
          ingress: "admin",
          inviteRedeem: true,
          deviceFlow: true,
          manualLogin: true,
          legacyPairing: false,
        }),
        { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" } },
      );
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.url, "/v1/capabilities");
    assert.equal(seen[0]!.method, "GET");
    assert.equal(seen[0]!.cache, "no-store");
    assert.equal(okCaps.manualLogin, true);
    assert.equal(okCaps.legacyPairing, false);

    await assert.rejects(
      () => fetchCapabilities(async () => new Response("error", { status: 500 }), {
        retryDelaysMs: [1],
        sleep: async () => undefined,
        maxAttempts: 2,
      }),
      (error: unknown) => error instanceof ApiError && error.status === 500,
    );

    await assert.rejects(
      () => fetchCapabilities(async () => {
        throw new Error("offline");
      }, {
        retryDelaysMs: [1],
        sleep: async () => undefined,
        maxAttempts: 2,
      }),
    );
  });
});
