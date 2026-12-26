import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { manualClock } from "../src/clock.ts";
import { detectLogoMime, LOGO_MAX_BYTES, type LogoProxyOptions } from "../src/logoProxy.ts";
import type { SafeFetchResolver, SafeFetchTransport } from "../src/safeFetch.ts";
import { createApp, type AppServer } from "../src/server.ts";

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from("png-payload"),
]);
const JPEG_BYTES = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("jpeg-payload")]);
const WEBP_BYTES = Buffer.concat([
  Buffer.from("RIFF", "ascii"),
  Buffer.from([0x10, 0x00, 0x00, 0x00]),
  Buffer.from("WEBP", "ascii"),
  Buffer.from("VP8 "),
]);
const GIF_BYTES = Buffer.from("GIF89a\x01\x00\x01\x00", "binary");
const SVG_BYTES = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>", "utf8");
const AVIF_BYTES = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x1c]),
  Buffer.from("ftypavif", "ascii"),
  Buffer.alloc(16),
]);

const MASTER_TOKEN = "master-token-wave8b1-logos-000000";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

const publicResolver: SafeFetchResolver = async () => [{ address: "93.184.216.34", family: 4 }];

async function startLogoGateway(logoProxyOptions: Omit<LogoProxyOptions, "clock"> = {}): Promise<{
  app: AppServer;
  base: string;
  clock: ReturnType<typeof manualClock>;
}> {
  const dir = mkdtempSync(path.join(tmpdir(), "bootleague-logo-"));
  const clock = manualClock(Date.parse("2026-12-26T10:00:00.000Z"));
  const config = loadConfig(
    {
      NODE_ENV: "test",
      BOOTLEAGUE_TOKEN: MASTER_TOKEN,
      CATALOG_PATH: path.join(dir, "catalog.json"),
      BOOTLEAGUE_AUTH_DB: path.join(dir, "auth.db"),
      ACE_BASE: "http://127.0.0.1:6878",
    },
    clock,
  );
  const app = createApp(config, { logoProxyOptions });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const addr = app.address();
  assert.ok(addr && typeof addr !== "string");
  cleanups.push(async () => {
    await app.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  return { app, base: `http://127.0.0.1:${addr.port}`, clock };
}

function authHeaders(token = MASTER_TOKEN): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe("detectLogoMime", () => {
  it("reconoce solo PNG, JPEG y WebP por magic bytes", () => {
    assert.equal(detectLogoMime(PNG_BYTES), "image/png");
    assert.equal(detectLogoMime(JPEG_BYTES), "image/jpeg");
    assert.equal(detectLogoMime(WEBP_BYTES), "image/webp");
    assert.equal(detectLogoMime(GIF_BYTES), null);
    assert.equal(detectLogoMime(SVG_BYTES), null);
    assert.equal(detectLogoMime(AVIF_BYTES), null);
    assert.equal(detectLogoMime(Buffer.from("<html>error</html>")), null);
    assert.equal(detectLogoMime(Buffer.alloc(0)), null);
  });
});

describe("GET /v1/logo", () => {
  it("exige autenticación Bearer y mantiene CSP img-src 'self' data: blob:", async () => {
    const { base } = await startLogoGateway({ resolver: publicResolver });
    const res = await fetch(`${base}/v1/logo?url=${encodeURIComponent("https://example.com/a.png")}`);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("content-security-policy")?.includes("img-src 'self' data: blob:"), true);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("sirve logos válidos PNG, JPEG y WebP con cache privada de 24h", async () => {
    const payloads = new Map<string, { bytes: Buffer; mime: string }>([
      ["https://cdn.example.com/a.png", { bytes: PNG_BYTES, mime: "image/png" }],
      ["https://cdn.example.com/b.jpg", { bytes: JPEG_BYTES, mime: "image/jpeg" }],
      ["https://cdn.example.com/c.webp", { bytes: WEBP_BYTES, mime: "image/webp" }],
    ]);
    const transport: SafeFetchTransport = async (req) => {
      const entry = payloads.get(req.url.toString());
      assert.ok(entry);
      return {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
        body: Readable.from([entry.bytes]),
      };
    };
    const { base } = await startLogoGateway({ resolver: publicResolver, transport });

    for (const [url, expected] of payloads) {
      const res = await fetch(`${base}/v1/logo?url=${encodeURIComponent(url)}`, {
        headers: authHeaders(),
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-type"), expected.mime);
      assert.equal(res.headers.get("cache-control"), "private, max-age=86400");
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("set-cookie"), null);
      const buf = Buffer.from(await res.arrayBuffer());
      assert.deepEqual(buf, expected.bytes);
    }
  });

  it("bloquea localhost, IP privada, credenciales en URL y 302 hacia IP privada", async () => {
    let transportCalls = 0;
    const transport: SafeFetchTransport = async () => {
      transportCalls += 1;
      return {
        status: 302,
        headers: { location: "http://10.0.0.1/secret.png" },
        body: Readable.from([]),
      };
    };
    const { base } = await startLogoGateway({ resolver: publicResolver, transport });

    const localhostRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("http://127.0.0.1:8080/logo.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(localhostRes.status, 403);
    assert.equal(localhostRes.headers.get("cache-control"), "no-store");

    const privateRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("http://192.168.1.10/logo.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(privateRes.status, 403);

    const credsRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://user:pass@cdn.example.com/logo.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(credsRes.status, 400);
    assert.equal(transportCalls, 0);

    const redirectRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/redirect.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(redirectRes.status, 403);
    assert.equal(redirectRes.headers.get("cache-control"), "no-store");
    const redirectBody = (await redirectRes.json()) as { code: string };
    assert.equal(redirectBody.code, "ip_blocked");
    assert.equal(transportCalls, 1);
  });

  it("rechaza MIME falso, formatos excluidos (SVG/GIF/AVIF) y HTML remoto de error", async () => {
    const responses = new Map<string, { status: number; type: string; body: Buffer }>([
      ["https://cdn.example.com/fake.png", { status: 200, type: "image/png", body: Buffer.from("<html>hola</html>") }],
      ["https://cdn.example.com/a.svg", { status: 200, type: "image/png", body: SVG_BYTES }],
      ["https://cdn.example.com/a.gif", { status: 200, type: "image/png", body: GIF_BYTES }],
      ["https://cdn.example.com/a.avif", { status: 200, type: "image/png", body: AVIF_BYTES }],
      ["https://cdn.example.com/err.png", { status: 500, type: "text/html", body: Buffer.from("<h1>boom</h1>") }],
    ]);
    const transport: SafeFetchTransport = async (req) => {
      const entry = responses.get(req.url.toString());
      assert.ok(entry);
      return {
        status: entry.status,
        headers: { "content-type": entry.type },
        body: Readable.from([entry.body]),
      };
    };
    const { base } = await startLogoGateway({ resolver: publicResolver, transport });

    for (const [url, expected] of [
      ["https://cdn.example.com/fake.png", 415],
      ["https://cdn.example.com/a.svg", 415],
      ["https://cdn.example.com/a.gif", 415],
      ["https://cdn.example.com/a.avif", 415],
      ["https://cdn.example.com/err.png", 502],
    ] as const) {
      const res = await fetch(`${base}/v1/logo?url=${encodeURIComponent(url)}`, {
        headers: authHeaders(),
      });
      assert.equal(res.status, expected);
      assert.equal(res.headers.get("cache-control"), "no-store");
      const text = await res.text();
      assert.equal(text.includes("<h1>boom</h1>"), false);
      assert.equal(text.includes("<html>hola</html>"), false);
    }
  });

  it("aborta en streaming si el cuerpo supera 256 KB sin Content-Length", async () => {
    let streamDestroyed = false;
    const transport: SafeFetchTransport = async () => {
      const chunk = Buffer.alloc(64 * 1024, 0x41);
      let sent = 0;
      const body = new Readable({
        read() {
          if (sent === 0) {
            this.push(PNG_BYTES);
            sent += PNG_BYTES.byteLength;
            return;
          }
          if (sent <= LOGO_MAX_BYTES + chunk.byteLength) {
            this.push(chunk);
            sent += chunk.byteLength;
            return;
          }
          this.push(null);
        },
        destroy(err, cb) {
          streamDestroyed = true;
          cb(err);
        },
      });
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        body,
      };
    };

    const { base } = await startLogoGateway({ resolver: publicResolver, transport });
    const res = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/huge.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(res.status, 413);
    assert.equal(streamDestroyed, true);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("corta por timeout en lectura cuando el servidor remoto es lento", async () => {
    const transport: SafeFetchTransport = async (req) => {
      const body = new Readable({
        read() {
          // Simula servidor lento que nunca termina de enviar el cuerpo.
        },
      });
      req.signal.addEventListener("abort", () => body.destroy(), { once: true });
      body.push(PNG_BYTES);
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        body,
      };
    };

    const { base } = await startLogoGateway({
      resolver: publicResolver,
      transport,
      timeoutMs: 60,
    });
    const res = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/slow.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(res.status, 504);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });

  it("aplica rate limit por dispositivo y límite de concurrencia por instancia", async () => {
    let releaseSlow!: () => void;
    const slowGate = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let firstStarted!: () => void;
    const startedPromise = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });

    const transport: SafeFetchTransport = async (req) => {
      if (req.url.pathname === "/slow.png") {
        firstStarted();
        await slowGate;
      }
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        body: Readable.from([PNG_BYTES]),
      };
    };

    const { base, clock } = await startLogoGateway({
      resolver: publicResolver,
      transport,
      rateLimit: 2,
      rateWindowMs: 60_000,
      maxConcurrency: 1,
    });

    const firstPromise = fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/slow.png")}`,
      { headers: authHeaders() },
    );
    await startedPromise;

    const concurrentRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/fast.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(concurrentRes.status, 503);
    assert.equal(concurrentRes.headers.get("retry-after"), "1");

    releaseSlow();
    const firstRes = await firstPromise;
    assert.equal(firstRes.status, 200);

    // El 503 anterior no consumió cupo de rate limit: esta segunda petición entra.
    const secondRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/fast.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(secondRes.status, 200);

    const limitedRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/third.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(limitedRes.status, 429);
    assert.ok(Number(limitedRes.headers.get("retry-after")) >= 1);

    clock.advance(61_000);
    const afterWindowRes = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/third.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(afterWindowRes.status, 200);
  });

  it("sirve hits desde la caché LRU sin volver al origen y caduca al vencer el TTL", async () => {
    let upstreamCalls = 0;
    const transport: SafeFetchTransport = async () => {
      upstreamCalls += 1;
      return {
        status: 200,
        headers: { "content-type": "image/png" },
        body: Readable.from([PNG_BYTES]),
      };
    };

    const { base, clock } = await startLogoGateway({
      resolver: publicResolver,
      transport,
      cacheMaxEntries: 2,
      cacheTtlMs: 60_000,
    });

    const url = "https://cdn.example.com/cached.png";
    const r1 = await fetch(`${base}/v1/logo?url=${encodeURIComponent(url)}`, { headers: authHeaders() });
    assert.equal(r1.status, 200);
    assert.equal(upstreamCalls, 1);

    const r2 = await fetch(`${base}/v1/logo?url=${encodeURIComponent(url)}`, { headers: authHeaders() });
    assert.equal(r2.status, 200);
    assert.deepEqual(Buffer.from(await r2.arrayBuffer()), PNG_BYTES);
    assert.equal(upstreamCalls, 1, "el segundo pedido debe servirse desde la caché LRU");

    // Al caducar el TTL vuelve a pedir al origen.
    clock.advance(61_000);
    const r3 = await fetch(`${base}/v1/logo?url=${encodeURIComponent(url)}`, { headers: authHeaders() });
    assert.equal(r3.status, 200);
    assert.equal(upstreamCalls, 2);
  });

  it("permite hasta 2 redirecciones seguras en /v1/logo y bloquea la tercera", async () => {
    const transport: SafeFetchTransport = async (req) => {
      if (req.url.pathname === "/hop0.png") {
        return { status: 302, headers: { location: "https://cdn.example.com/hop1.png" }, body: Readable.from([]) };
      }
      if (req.url.pathname === "/hop1.png") {
        return { status: 302, headers: { location: "https://cdn.example.com/hop2.png" }, body: Readable.from([]) };
      }
      if (req.url.pathname === "/hop2.png") {
        return { status: 200, headers: { "content-type": "image/png" }, body: Readable.from([PNG_BYTES]) };
      }
      if (req.url.pathname === "/too-many.png") {
        return { status: 302, headers: { location: "https://cdn.example.com/hop0.png" }, body: Readable.from([]) };
      }
      return { status: 404, headers: {}, body: Readable.from([]) };
    };

    const { base } = await startLogoGateway({ resolver: publicResolver, transport });

    const okTwoHops = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/hop0.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(okTwoHops.status, 200);

    const tooManyHops = await fetch(
      `${base}/v1/logo?url=${encodeURIComponent("https://cdn.example.com/too-many.png")}`,
      { headers: authHeaders() },
    );
    assert.equal(tooManyHops.status, 502);
    const body = (await tooManyHops.json()) as { code: string };
    assert.equal(body.code, "redirect_not_allowed");
  });
});
