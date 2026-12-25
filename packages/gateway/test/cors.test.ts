import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canonicalPairingHost } from "../src/cors.ts";

describe("canonicalPairingHost", () => {
  it("equivale puertos por defecto con y sin puerto explícito", () => {
    assert.equal(canonicalPairingHost("http:", "example.com"), "example.com");
    assert.equal(canonicalPairingHost("http:", "example.com:80"), "example.com");
    assert.equal(canonicalPairingHost("https:", "example.com"), "example.com");
    assert.equal(canonicalPairingHost("https:", "example.com:443"), "example.com");
    assert.equal(canonicalPairingHost("http:", "example.com:8080"), "example.com:8080");
  });
});