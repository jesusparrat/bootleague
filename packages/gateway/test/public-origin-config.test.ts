import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig, parsePublicOrigin } from "../src/config.ts";
import { TOKEN } from "./stack.ts";

describe("PUBLIC_ORIGIN: validación fail-closed y normalización canónica", () => {
  it("acepta ausencia o espacios ASCII y normaliza orígenes HTTPS válidos", () => {
    assert.equal(parsePublicOrigin(undefined), null);
    assert.equal(parsePublicOrigin(""), null);
    assert.equal(parsePublicOrigin("   "), null);

    assert.equal(parsePublicOrigin("https://bootleague.duckdns.org:8443"), "https://bootleague.duckdns.org:8443");
    assert.equal(parsePublicOrigin("https://BOOTLEAGUE.DUCKDNS.ORG:8443/"), "https://bootleague.duckdns.org:8443");
    assert.equal(parsePublicOrigin("  https://TV.EXAMPLE.COM:443/  "), "https://tv.example.com");
    assert.equal(parsePublicOrigin("https://tv.example.com/"), "https://tv.example.com");
    assert.equal(parsePublicOrigin("https://[2001:db8::1]:8443/"), "https://[2001:db8::1]:8443");
  });

  it("rechaza HTTP, userinfo, rutas distintas de /, query, fragmento, puertos inválidos y controles C0/DEL/C1 antes de trim()", () => {
    const rejected = [
      // Esquema distinto de HTTPS
      "http://bootleague.duckdns.org:8443",
      "http://127.0.0.1:8080",
      "ftp://tv.example.com",
      "javascript:alert(1)",
      "//tv.example.com",
      // Userinfo
      "https://user:pass@tv.example.com",
      "https://user@tv.example.com",
      "https://@tv.example.com",
      // Rutas distintas de /
      "https://tv.example.com/app",
      "https://tv.example.com/admin/",
      "https://tv.example.com//",
      // Query y fragmento (incluso vacíos)
      "https://tv.example.com?token=1",
      "https://tv.example.com?",
      "https://tv.example.com#frag",
      "https://tv.example.com#",
      // Controles C0, DEL y C1 en extremos e interior (comprobados ANTES de trim)
      "\nhttps://tv.example.com",
      "https://tv.example.com\r",
      "\thttps://tv.example.com",
      "https://tv.example.com\t",
      "\u0000https://tv.example.com",
      "https://tv.example.com\u0000",
      "https://tv.ex\nample.com",
      "https://tv.example.com\u007f",
      "https://tv.example.com\u0080",
      "\u0085https://tv.example.com",
      "https://tv.example.com\u009f",
      "\n",
      "\t",
      // Host vacío, espacios internos o URL malformada
      "https://",
      "https:///",
      "https://tv example.com",
      "not-a-url",
      // Puertos fuera de rango o malformados
      "https://tv.example.com:0",
      "https://tv.example.com:65536",
      "https://tv.example.com:08443",
      "https://tv.example.com:",
      "https://[2001:db8::1]:0",
      "https://[2001:db8::1]:70000",
    ];

    for (const bad of rejected) {
      assert.throws(
        () => parsePublicOrigin(bad),
        /PUBLIC_ORIGIN/,
        `parsePublicOrigin debía rechazar: ${JSON.stringify(bad)}`,
      );
    }
  });

  it("loadConfig falla al arrancar si PUBLIC_ORIGIN es inválido y conserva null si no está definido", () => {
    const baseCfg = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, NODE_ENV: "test" });
    assert.equal(baseCfg.publicOrigin, null);

    const validCfg = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      PUBLIC_ORIGIN: "https://BOOTLEAGUE.DUCKDNS.ORG:8443/",
      NODE_ENV: "test",
    });
    assert.equal(validCfg.publicOrigin, "https://bootleague.duckdns.org:8443");

    assert.throws(
      () => loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        PUBLIC_ORIGIN: "http://bootleague.duckdns.org:8443",
        NODE_ENV: "test",
      }),
      /PUBLIC_ORIGIN/,
    );

    assert.throws(
      () => loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        PUBLIC_ORIGIN: "\nhttps://bootleague.duckdns.org:8443",
        NODE_ENV: "test",
      }),
      /PUBLIC_ORIGIN/,
    );
  });
});
