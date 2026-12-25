import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isTrustedProxyAddress, resolveSecureCookie } from "../src/auth.ts";

describe("cookie Secure", () => {
  it("modo true o false no mira X-Forwarded-Proto", () => {
    const spoofed = {
      encrypted: false,
      remoteAddress: "203.0.113.44",
      forwardedProto: "https",
    };
    assert.equal(resolveSecureCookie("true", spoofed), true);
    assert.equal(resolveSecureCookie("false", spoofed), false);
  });

  it("modo auto ignora X-Forwarded-Proto desde clientes no locales", () => {
    assert.equal(
      resolveSecureCookie("auto", {
        encrypted: false,
        remoteAddress: "192.168.1.50",
        forwardedProto: "https",
      }),
      false,
    );
    assert.equal(
      resolveSecureCookie("auto", {
        encrypted: false,
        remoteAddress: "127.0.0.1",
        forwardedProto: "https",
      }),
      true,
    );
    assert.equal(
      resolveSecureCookie("auto", {
        encrypted: false,
        remoteAddress: "::ffff:127.0.0.1",
        forwardedProto: "https",
      }),
      true,
    );
  });

  it("detecta proxies locales habituales", () => {
    assert.equal(isTrustedProxyAddress("127.0.0.1"), true);
    assert.equal(isTrustedProxyAddress("::1"), true);
    assert.equal(isTrustedProxyAddress("10.0.0.5"), false);
  });
});