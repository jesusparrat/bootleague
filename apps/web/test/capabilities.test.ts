import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { fetchCapabilities } from "../src/api.ts";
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
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: true,
        legacyPairing: true,
      }),
      {
        ingress: "public",
        inviteRedeem: true,
        deviceFlow: true,
        manualLogin: false,
        legacyPairing: false,
      },
    );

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

    const on500 = await fetchCapabilities(async () => new Response("error", { status: 500 }));
    assert.deepEqual(on500, DEFAULT_FAIL_CLOSED_CAPABILITIES);

    const onNetwork = await fetchCapabilities(async () => {
      throw new Error("offline");
    });
    assert.deepEqual(onNetwork, DEFAULT_FAIL_CLOSED_CAPABILITIES);
  });
});
