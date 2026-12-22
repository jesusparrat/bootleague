import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { ApiError, createPairingCode, redeemPairingCode } from "../src/api.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

function mockFetch(status: number, body: unknown, calls: { url: string; init?: RequestInit }[] = []) {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}

describe("emparejamiento por código", () => {
  it("createPairingCode envía Bearer y devuelve código y caducidad", async () => {
    const calls = mockFetch(201, { code: "123456", expiresAt: "2026-01-01T00:05:00.000Z" });
    const result = await createPairingCode("tok");
    assert.deepEqual(result, { code: "123456", expiresAt: "2026-01-01T00:05:00.000Z" });
    assert.equal(calls[0].url, "/v1/pairing");
    assert.equal(calls[0].init?.method, "POST");
    assert.equal((calls[0].init?.headers as Record<string, string>).authorization, "Bearer tok");
  });

  it("createPairingCode lanza ApiError si el gateway responde 404", async () => {
    mockFetch(404, { error: "not_found" });
    await assert.rejects(createPairingCode("tok"), (e: unknown) => e instanceof ApiError && e.status === 404);
  });

  it("redeemPairingCode devuelve el token y no manda Bearer", async () => {
    const calls = mockFetch(200, { token: "nuevo" });
    assert.equal(await redeemPairingCode("123456"), "nuevo");
    assert.equal(calls[0].url, "/v1/pairing/redeem");
    assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { code: "123456" });
    assert.equal((calls[0].init?.headers as Record<string, string>).authorization, undefined);
  });

  for (const [status, error, text] of [
    [400, "invalid_code", "6 dígitos"],
    [401, "pairing_invalid_or_expired", "caducado"],
    [429, "too_many_attempts", "Demasiados intentos"],
  ] as const) {
    it(`redeemPairingCode traduce ${status}`, async () => {
      mockFetch(status, { error });
      await assert.rejects(redeemPairingCode("123456"), (e: unknown) =>
        e instanceof ApiError && e.status === status && e.message.includes(text));
    });
  }
});
