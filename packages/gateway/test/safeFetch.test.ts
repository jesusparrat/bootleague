import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import {
  isBlockedIp,
  SafeFetchError,
  safeFetchText,
  type ResolvedAddress,
  type SafeFetchResolver,
  type SafeFetchTransport,
} from "../src/safeFetch.ts";

function streamFrom(chunks: (string | Buffer)[]): Readable {
  return Readable.from(chunks.map((c) => (typeof c === "string" ? Buffer.from(c, "utf8") : c)));
}

function fixedResolver(address: string, family: 4 | 6 = 4): SafeFetchResolver {
  return async () => [{ address, family }];
}

function assertSafeFetchError(code: SafeFetchError["code"]) {
  return (error: unknown): boolean => error instanceof SafeFetchError && error.code === code;
}

describe("safeFetchText", () => {
  it("descarga texto en el caso feliz HTTPS y fija la IP validada", async () => {
    const seenPinned: ResolvedAddress[] = [];
    const transport: SafeFetchTransport = async (req) => {
      seenPinned.push(req.pinned);
      assert.equal(req.url.toString(), "https://ejemplo.test/lista.m3u");
      return {
        status: 200,
        headers: { "content-type": "text/plain" },
        body: streamFrom(["#EXTM3U\n", "#EXTINF:-1,Prueba\n"]),
      };
    };

    const result = await safeFetchText("https://ejemplo.test/lista.m3u", {
      resolver: fixedResolver("93.184.216.34", 4),
      transport,
    });

    assert.equal(result.status, 200);
    assert.equal(result.url, "https://ejemplo.test/lista.m3u");
    assert.equal(result.body, "#EXTM3U\n#EXTINF:-1,Prueba\n");
    assert.equal(result.bytes, Buffer.byteLength(result.body, "utf8"));
    assert.deepEqual(seenPinned, [{ address: "93.184.216.34", family: 4 }]);
  });

  it("rechaza HTTP por defecto y lo permite solo con allowHttp", async () => {
    const transport: SafeFetchTransport = async () => ({
      status: 200,
      headers: {},
      body: streamFrom(["ok"]),
    });

    await assert.rejects(
      () => safeFetchText("http://ejemplo.test/lista.m3u", {
        resolver: fixedResolver("93.184.216.34"),
        transport,
      }),
      assertSafeFetchError("protocol_not_allowed"),
    );

    const allowed = await safeFetchText("http://ejemplo.test/lista.m3u", {
      allowHttp: true,
      resolver: fixedResolver("93.184.216.34"),
      transport,
    });
    assert.equal(allowed.body, "ok");
  });

  it("rechaza credenciales en la URL y URLs malformadas", async () => {
    await assert.rejects(
      () => safeFetchText("https://usuario:clave@ejemplo.test/lista.m3u"),
      assertSafeFetchError("credentials_not_allowed"),
    );
    await assert.rejects(
      () => safeFetchText("https://usuario@ejemplo.test/lista.m3u"),
      assertSafeFetchError("credentials_not_allowed"),
    );
    await assert.rejects(
      () => safeFetchText("no-es-una-url"),
      assertSafeFetchError("invalid_url"),
    );
  });

  it("bloquea rangos IPv4 e IPv6 no públicos e IPv4 mapeadas en IPv6", () => {
    const blocked = [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.254",
      "100.64.0.1",
      "100.127.255.254",
      "127.0.0.1",
      "127.5.5.5",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.0.1",
      "192.168.255.254",
      "224.0.0.1",
      "240.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "fe80::1%eth0",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:10.0.0.5",
      "::ffff:169.254.169.254",
      "::ffff:192.168.1.10",
      "::ffff:7f00:1",
      "64:ff9b:1::1",
      "64:ff9b:1::c0a8:101",
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIp(ip), true, `se esperaba bloqueada: ${ip}`);
    }

    const allowed = [
      "1.1.1.1",
      "8.8.8.8",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.0",
      "172.15.255.255",
      "172.32.0.0",
      "2606:2800:220:1:248:1893:25c8:1946",
      "::ffff:93.184.216.34",
    ];
    for (const ip of allowed) {
      assert.equal(isBlockedIp(ip), false, `se esperaba permitida: ${ip}`);
    }
  });

  it("bloquea hosts cuyo DNS devuelve loopback, privada, metadata o IPv4-mapped IPv6", async () => {
    const cases: ResolvedAddress[] = [
      { address: "127.0.0.1", family: 4 },
      { address: "10.0.0.8", family: 4 },
      { address: "172.16.5.4", family: 4 },
      { address: "192.168.1.20", family: 4 },
      { address: "169.254.169.254", family: 4 },
      { address: "100.64.10.10", family: 4 },
      { address: "::1", family: 6 },
      { address: "::ffff:127.0.0.1", family: 6 },
      { address: "::ffff:169.254.169.254", family: 6 },
      { address: "fc00::abcd", family: 6 },
      { address: "fe80::1", family: 6 },
    ];

    let transportCalled = false;
    const transport: SafeFetchTransport = async () => {
      transportCalled = true;
      return { status: 200, headers: {}, body: streamFrom(["no"]) };
    };

    for (const entry of cases) {
      await assert.rejects(
        () => safeFetchText("https://interno.test/feed", {
          resolver: async () => [entry],
          transport,
        }),
        assertSafeFetchError("ip_blocked"),
      );
    }

    // Si una sola dirección del conjunto DNS es privada, también se bloquea.
    await assert.rejects(
      () => safeFetchText("https://mixto.test/feed", {
        resolver: async () => [
          { address: "93.184.216.34", family: 4 },
          { address: "10.0.0.2", family: 4 },
        ],
        transport,
      }),
      assertSafeFetchError("ip_blocked"),
    );

    assert.equal(transportCalled, false);
  });

  it("bloquea una redirección hacia una IP privada y destruye el stream previo", async () => {
    const redirectBody = streamFrom(["redirect"]);
    const resolver: SafeFetchResolver = async (host) => {
      if (host === "publico.test") return [{ address: "93.184.216.34", family: 4 }];
      if (host === "interno.test") return [{ address: "169.254.169.254", family: 4 }];
      throw new Error(`host inesperado: ${host}`);
    };
    const transport: SafeFetchTransport = async (req) => {
      if (req.url.hostname === "publico.test") {
        return {
          status: 302,
          headers: { location: "https://interno.test/latest/meta-data" },
          body: redirectBody,
        };
      }
      throw new Error("no debería conectar al destino interno");
    };

    await assert.rejects(
      () => safeFetchText("https://publico.test/start", { resolver, transport }),
      assertSafeFetchError("ip_blocked"),
    );
    assert.equal(redirectBody.destroyed, true);
  });

  it("revalida protocolo en redirecciones y hace respetar el límite de redirecciones", async () => {
    const resolver = fixedResolver("93.184.216.34", 4);

    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/downgrade", {
        resolver,
        transport: async () => ({
          status: 301,
          headers: { location: "http://ejemplo.test/final" },
          body: streamFrom([]),
        }),
      }),
      assertSafeFetchError("protocol_not_allowed"),
    );

    let hops = 0;
    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/loop", {
        resolver,
        maxRedirects: 3,
        transport: async () => {
          hops += 1;
          return {
            status: 302,
            headers: { location: `/hop/${hops}` },
            body: streamFrom([]),
          };
        },
      }),
      assertSafeFetchError("too_many_redirects"),
    );
    assert.equal(hops, 4);

    const okRedirect = await safeFetchText("https://ejemplo.test/r0", {
      resolver,
      transport: async (req) => {
        if (req.url.pathname === "/r0") {
          return { status: 302, headers: { location: "/r1" }, body: streamFrom([]) };
        }
        return { status: 200, headers: {}, body: streamFrom(["final"]) };
      },
    });
    assert.equal(okRedirect.url, "https://ejemplo.test/r1");
    assert.equal(okRedirect.body, "final");
  });

  it("corta y destruye el stream cuando supera maxBytes", async () => {
    const chunkedStream = new Readable({
      read() {
        this.push(Buffer.alloc(16, 0x41));
      },
    });
    const transport: SafeFetchTransport = async () => ({
      status: 200,
      headers: {},
      body: chunkedStream,
    });

    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/gigante", {
        resolver: fixedResolver("93.184.216.34", 4),
        maxBytes: 40,
        transport,
      }),
      assertSafeFetchError("response_too_large"),
    );
    assert.equal(chunkedStream.destroyed, true);

    const oversizeBody = streamFrom(["demasiado"]);
    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/header-gigante", {
        resolver: fixedResolver("93.184.216.34", 4),
        maxBytes: 10,
        transport: async () => ({
          status: 200,
          headers: { "content-length": "999999" },
          body: oversizeBody,
        }),
      }),
      assertSafeFetchError("response_too_large"),
    );
    assert.equal(oversizeBody.destroyed, true);
  });

  it("aborta por timeout cuando el transporte o el stream se quedan colgados", async () => {
    let aborted = false;
    const slowTransport: SafeFetchTransport = async (req) => new Promise((_resolve, reject) => {
      req.signal.addEventListener("abort", () => {
        aborted = true;
        reject(req.signal.reason ?? new Error("abort"));
      }, { once: true });
    });

    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/lento", {
        resolver: fixedResolver("93.184.216.34", 4),
        timeoutMs: 40,
        transport: slowTransport,
      }),
      assertSafeFetchError("timeout"),
    );
    assert.equal(aborted, true);

    const stalledStream = new Readable({ read() {} });
    await assert.rejects(
      () => safeFetchText("https://ejemplo.test/stream-lento", {
        resolver: fixedResolver("93.184.216.34", 4),
        timeoutMs: 40,
        transport: async () => ({
          status: 200,
          headers: {},
          body: stalledStream,
        }),
      }),
      assertSafeFetchError("timeout"),
    );
    assert.equal(stalledStream.destroyed, true);
  });

  it("aborta por timeout cuando el resolver DNS personalizado se queda colgado", async () => {
    const hangingResolver: SafeFetchResolver = () => new Promise(() => {});
    const transport: SafeFetchTransport = async () => ({
      status: 200,
      headers: {},
      body: streamFrom(["no debería llegar"]),
    });

    const started = performance.now();
    await assert.rejects(
      () => safeFetchText("https://dns-lento.test/feed", {
        resolver: hangingResolver,
        timeoutMs: 50,
        transport,
      }),
      assertSafeFetchError("timeout"),
    );
    assert.ok(performance.now() - started < 500, "el timeout DNS no debería tardar mucho más que 50 ms");
  });

  it("bloquea rangos IPv6 2002::/16 (6to4), 2001::/32 (Teredo), fec0::/10, 100::/64 y ::ffff:0:0:0/96", () => {
    const blocked = [
      "2002:7f00:0001::1",
      "2002:5db8:d822::1",
      "2001:0000:4136:e378:8000:63bf:3fff:fdd2",
      "2001::1",
      "fec0::1",
      "feff::1",
      "100::1",
      "0100::abcd",
      "::ffff:0:93.184.216.34",
      "::ffff:0:0:1",
    ];
    for (const ip of blocked) {
      assert.equal(isBlockedIp(ip), true, `se esperaba bloqueada: ${ip}`);
    }
  });

  it("prefiere IPv4 (family 4) cuando DNS devuelve primero AAAA y luego A", async () => {
    const seenPinned: ResolvedAddress[] = [];
    const transport: SafeFetchTransport = async (req) => {
      seenPinned.push(req.pinned);
      return {
        status: 200,
        headers: {},
        body: streamFrom(["ok"]),
      };
    };

    const result = await safeFetchText("https://dualstack.test/logo.png", {
      resolver: async () => [
        { address: "2606:2800:220:1:248:1893:25c8:1946", family: 6 },
        { address: "93.184.216.34", family: 4 },
      ],
      transport,
    });
    assert.equal(result.body, "ok");
    assert.deepEqual(seenPinned, [{ address: "93.184.216.34", family: 4 }]);
  });
});
