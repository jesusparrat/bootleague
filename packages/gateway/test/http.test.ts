import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { emptyCatalog, parseCatalog } from "@bootleague/domain";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createEngine, type Engine } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { rewritePlaylist } from "../src/hls.ts";
import { createApp } from "../src/server.ts";
import { createBoundedSet, MAX_ALLOWED_PLAYLISTS, MAX_ALLOWED_SEGMENTS } from "../src/sessions.ts";
import { ace, headers, openSession, startStack, stats, TOKEN } from "./stack.ts";

describe("auth y cors", () => {
  it("rechaza la clave en la query y no abre sin cabecera", async () => {
    const stack = await startStack();
    const logs: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    try {
      const health = await fetch(`${stack.base}/health?token=${TOKEN}`);
      assert.equal(health.status, 400);
      const leaked = await fetch(`${stack.base}/v1/stats?token=${TOKEN}`, { headers: headers() });
      assert.equal(leaked.status, 400);
      const missing = await fetch(`${stack.base}/v1/stats`);
      assert.equal(missing.status, 401);
      const wrong = await fetch(`${stack.base}/v1/stats`, { headers: { authorization: "Bearer no-es" } });
      assert.equal(wrong.status, 401);
      const ok = await fetch(`${stack.base}/v1/stats`, { headers: headers() });
      assert.equal(ok.status, 200);
      assert.equal(logs.some((line) => line.includes(TOKEN)), false);
      const unauthReady = await fetch(`${stack.base}/health/ready`);
      assert.equal(unauthReady.status, 401);
      const unauthHealth = await fetch(`${stack.base}/health`);
      assert.equal(unauthHealth.status, 401);
      const ready = await fetch(`${stack.base}/health/ready`, { headers: headers() });
      assert.equal(ready.status, 200);
      const live = await (await fetch(`${stack.base}/health`, { headers: headers() })).json() as { engine: { version: string } };
      assert.equal(live.engine.version, "mock-1");
    } finally {
      console.log = original;
      await stack.close();
    }
  });

  it("el origen permitido se refleja con credenciales y el resto no, nunca con asterisco", async () => {
    const stack = await startStack({ origins: "https://salon.casa" });
    try {
      const allowed = await fetch(`${stack.base}/health/live`, { headers: { origin: "https://salon.casa" } });
      assert.equal(allowed.headers.get("access-control-allow-origin"), "https://salon.casa");
      assert.equal(allowed.headers.get("access-control-allow-credentials"), "true");
      assert.equal(
        allowed.headers.get("access-control-expose-headers"),
        "X-BootLeague-Upstream-Reason",
      );
      const denied = await fetch(`${stack.base}/health/live`, { headers: { origin: "https://otro.example" } });
      assert.equal(denied.headers.get("access-control-allow-origin"), null);
      assert.equal(denied.headers.get("access-control-allow-credentials"), null);
      const preflight = await fetch(`${stack.base}/v1/stats`, { method: "OPTIONS", headers: { origin: "https://otro.example" } });
      assert.equal(preflight.status, 403);
      assert.equal(preflight.headers.get("access-control-allow-origin"), null);
    } finally {
      await stack.close();
    }
  });

  it("un asterisco en la configuración no arranca", () => {
    assert.throws(() => loadConfig({ BOOTLEAGUE_TOKEN: "x", BOOTLEAGUE_CORS_ORIGINS: "*" }), /no admite/);
  });

  it("el token de CI y los de ejemplo se rechazan en producción", () => {
    assert.throws(
      () => loadConfig({ NODE_ENV: "production", BOOTLEAGUE_TOKEN: "ci-bootleague-token-018" }),
      /ejemplo/,
    );
    const ok = loadConfig({ NODE_ENV: "production", BOOTLEAGUE_TOKEN: "clave-real-de-casa-123456" });
    assert.equal(ok.token, "clave-real-de-casa-123456");
  });

  it("/health y /health/ready exigen sesión en admin y nunca exponen stats ni aceId", async () => {
    const stack = await startStack();
    try {
      const id = ace("f");
      const opened = await openSession(stack.base, id);
      assert.equal(opened.response.status, 201);

      for (const route of ["/health", "/health/ready"]) {
        const unauth = await fetch(`${stack.base}${route}`);
        assert.equal(unauth.status, 401);
        const response = await fetch(`${stack.base}${route}`, { headers: headers() });
        assert.equal(response.status, 200);
        const text = await response.text();
        assert.equal(text.includes(id), false);
        const body = JSON.parse(text) as Record<string, unknown>;
        assert.equal("stats" in body, false);
      }

      const authStats = await stats(stack.base);
      assert.equal(authStats.activeSessions, 1);
      assert.equal(authStats.sessions[0]?.aceId, id.slice(0, 6));
      const statsRaw = JSON.stringify(authStats);
      assert.equal(statsRaw.includes(id), false);
      assert.match(authStats.sessions[0]?.aceId ?? "", /^[a-f0-9]{6}$/);
    } finally {
      await stack.close();
    }
  });
});

describe("proxy", () => {
  it("reescribe absolutas del motor, relativas y descarta orígenes externos y rutas de control", () => {
    const playlist = [
      "#EXTM3U",
      "#EXTINF:2,",
      "http://127.0.0.1:6878/ace/c/abc/0.ts",
      "#EXTINF:2,",
      "http://acestream:6878/ace/c/abc/1.ts",
      "#EXTINF:2,",
      "../../c/abc/2.ts",
      "#EXTINF:2,",
      "http://evil.example/ace/c/abc/steal.ts",
      "#EXTINF:2,",
      "http://127.0.0.1:6878/ace/cmd/abc/tok?method=stop",
      '#EXT-X-KEY:METHOD=AES-128,URI="http://127.0.0.1:6878/ace/c/abc/key.bin"',
      '#EXT-X-MAP:URI="../../c/abc/init.mp4"',
      '#EXT-X-MEDIA:URI="http://127.0.0.1:6878/ace/m/abc/sub.m3u8"',
    ].join("\n");
    const session = "11111111-1111-4111-8111-111111111111";
    const rewritten = rewritePlaylist(playlist, session, "/ace/m/abc/token.m3u8", "http://127.0.0.1:6878");
    assert.equal(rewritten.body.includes("6878"), false);
    assert.equal(rewritten.body.includes("evil.example"), false);
    assert.equal(rewritten.body.includes("acestream"), false);
    assert.equal(rewritten.body.includes("method=stop"), false);
    assert.equal(rewritten.body.includes(`/v1/hls/${session}/media?path=`), true);
    assert.deepEqual(rewritten.playlists, ["/ace/m/abc/sub.m3u8"]);
    assert.deepEqual(rewritten.segments, [
      "/ace/c/abc/0.ts",
      "/ace/c/abc/2.ts",
      "/ace/c/abc/key.bin",
      "/ace/c/abc/init.mp4",
    ]);
  });

  it("al borrar la sesión el manifiesto deja de servirse", async () => {
    const stack = await startStack();
    try {
      const opened = await openSession(stack.base, ace("b"));
      const released = await fetch(
        `${stack.base}/v1/sessions/${opened.body.sessionId}/viewers/${opened.body.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(released.status, 200);
      const gone = await fetch(`${stack.base}${opened.body.manifestUrl}`, { headers: headers() });
      assert.equal(gone.status, 404);
    } finally {
      await stack.close();
    }
  });

  it("al apagar el gateway se paran las sesiones activas en el motor", async () => {
    const stack = await startStack();
    try {
      await openSession(stack.base, ace("a"));
      await openSession(stack.base, ace("b"));
      assert.equal(stack.mock.snapshot().active.length, 2);

      await stack.shutdown();

      const snap = stack.mock.snapshot();
      assert.equal(snap.active.length, 0);
      assert.equal(snap.stops.length, 2);
    } finally {
      await stack.close();
    }
  });

  it("engine.fetch corta con 504 si el motor no responde a tiempo", async () => {
    const sockets = new Set<import("node:net").Socket>();
    const slow = createServer((_req, _res) => {
      // mantiene la petición colgada a propósito
    });
    slow.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    await new Promise<void>((resolve) => slow.listen(0, "127.0.0.1", resolve));
    const port = (slow.address() as AddressInfo).port;
    try {
      const engine = createEngine(`http://127.0.0.1:${port}`, { fetchTimeoutMs: 80 });
      await assert.rejects(
        () => engine.fetch("/ace/c/slow/0.ts", {}),
        (error: unknown) => error instanceof HttpError && error.status === 504,
      );
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => slow.close(() => resolve()));
    }
  });

  it("e2e-stack.sh no sobrescribe .env ni fija el token de CI", async () => {
    const script = await readFile(path.resolve(import.meta.dirname, "../../../scripts/e2e-stack.sh"), "utf8");
    assert.equal(/>\s*\.env\b/.test(script), false);
    assert.equal(script.includes("ci-bootleague-token-018"), false);
  });

  it("GET /v1/sessions/:id/stat exige auth y devuelve telemetría real del motor", async () => {
    const stack = await startStack();
    try {
      const opened = await openSession(stack.base, ace("d"));
      assert.equal(opened.response.status, 201);

      const unauth = await fetch(`${stack.base}/v1/sessions/${opened.body.sessionId}/stat`);
      assert.equal(unauth.status, 401);

      const ok = await fetch(`${stack.base}/v1/sessions/${opened.body.sessionId}/stat`, { headers: headers() });
      assert.equal(ok.status, 200);
      const body = await ok.json() as {
        available: boolean;
        stat: { status: string; peers: number } | null;
        statError: string | null;
      };
      assert.equal(body.available, true);
      assert.equal(body.statError, null);
      assert.equal(body.stat?.status, "dl");
      assert.equal(body.stat?.peers, 1);

      const missing = await fetch(`${stack.base}/v1/sessions/11111111-1111-4111-8111-111111111111/stat`, {
        headers: headers(),
      });
      assert.equal(missing.status, 404);
    } finally {
      await stack.close();
    }
  });

  it("cookie HLS HttpOnly autoriza solo GET /v1/hls/..., respeta Secure y Range/206, y caduca", async () => {
    assert.throws(
      () => loadConfig({ BOOTLEAGUE_TOKEN: "x", BOOTLEAGUE_SECURE_COOKIE: "siempre" }),
      /BOOTLEAGUE_SECURE_COOKIE/,
    );

    const stack = await startStack({ hlsCookieTtlSec: 60 });
    try {
      const id = ace("e");
      const opened = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: headers({
          "content-type": "application/json",
          "x-forwarded-proto": "https",
        }),
        body: JSON.stringify({ aceId: id }),
      });
      assert.equal(opened.status, 201);
      const setCookie = opened.headers.get("set-cookie") ?? "";
      assert.equal(setCookie.includes("bootleague_hls="), true);
      assert.equal(setCookie.includes("HttpOnly"), true);
      assert.equal(setCookie.includes("SameSite=Lax"), true);
      assert.equal(setCookie.includes("Path=/v1/hls/"), true);
      assert.equal(setCookie.includes("Secure"), true);
      assert.equal(setCookie.includes(TOKEN), false);

      const cookiePair = setCookie.split(";")[0] ?? "";
      const session = await opened.json() as { sessionId: string; playbackId: string; manifestUrl: string };

      const manifest = await fetch(`${stack.base}${session.manifestUrl}`, { headers: { cookie: cookiePair } });
      assert.equal(manifest.status, 200);
      const playlist = await manifest.text();
      assert.equal(playlist.includes("#EXTM3U"), true);
      const media = playlist.split("\n").find((line) => line.startsWith("/v1/hls/"));
      assert.ok(media);

      const partial = await fetch(`${stack.base}${media}`, {
        headers: { cookie: cookiePair, range: "bytes=0-187" },
      });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get("content-length"), "188");
      assert.equal(partial.headers.get("accept-ranges"), "bytes");
      assert.match(partial.headers.get("content-range") ?? "", /^bytes 0-187\/\d+$/);
      const bytes = new Uint8Array(await partial.arrayBuffer());
      assert.equal(bytes.length, 188);
      assert.equal(bytes[0], 0x47);

      const leaked = await fetch(`${stack.base}${session.manifestUrl}?token=${TOKEN}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(leaked.status, 400);

      for (const [method, urlPath] of [
        ["GET", "/v1/catalog"],
        ["GET", "/v1/stats"],
        ["GET", `/v1/sessions/${session.sessionId}/stat`],
        ["POST", "/v1/sessions"],
        ["DELETE", `/v1/sessions/${session.sessionId}`],
        ["DELETE", `/v1/sessions/${session.sessionId}/viewers/${session.playbackId}`],
      ] as const) {
        const denied = await fetch(`${stack.base}${urlPath}`, {
          method,
          headers: { cookie: cookiePair },
        });
        assert.equal(denied.status, 401, `${method} ${urlPath} no debe aceptar la cookie HLS`);
      }

      const tampered = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: `${cookiePair}x` },
      });
      assert.equal(tampered.status, 401);

      await stack.clock.advance(35_000);
      const renewedManifest = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair, "x-forwarded-proto": "https" },
      });
      assert.equal(renewedManifest.status, 200);
      const renewedSetCookie = renewedManifest.headers.get("set-cookie") ?? "";
      assert.equal(renewedSetCookie.includes("bootleague_hls="), true);
      assert.equal(renewedSetCookie.includes("Secure"), true);
      const renewedPair = renewedSetCookie.split(";")[0] ?? "";

      await stack.clock.advance(30_000);
      const expiredOld = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: cookiePair },
      });
      assert.equal(expiredOld.status, 401);
      const stillValidRenewed = await fetch(`${stack.base}${session.manifestUrl}`, {
        headers: { cookie: renewedPair },
      });
      assert.equal(stillValidRenewed.status, 200);

      const cleared = await fetch(`${stack.base}/v1/hls/auth`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(cleared.status, 200);
      const clearHeader = cleared.headers.get("set-cookie") ?? "";
      assert.equal(clearHeader.includes("Max-Age=0"), true);
      assert.equal(clearHeader.includes("Secure"), false);
    } finally {
      await stack.close();
    }
  });

  it("confinamiento H1: permite sub-playlist, hijos, relativos, EXT-X-KEY y EXT-X-MAP; bloquea 403 el resto", async () => {
    const engineBase = "http://engine.local:6878";
    const responses = new Map<string, { status: number; contentType: string; body: string | Uint8Array }>([
      [
        "/ace/m/sessA/master.m3u8",
        {
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          body: [
            "#EXTM3U",
            "#EXT-X-STREAM-INF:BANDWIDTH=2000000",
            "variant.m3u8",
            `#EXT-X-MEDIA:TYPE=AUDIO,URI="${engineBase}/ace/m/sessA/audio.m3u8"`,
            "#EXT-X-STREAM-INF:BANDWIDTH=1000000",
            "http://evil.example/ace/m/sessA/evil.m3u8",
          ].join("\n"),
        },
      ],
      [
        "/ace/m/sessA/variant.m3u8",
        {
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          body: [
            "#EXTM3U",
            '#EXT-X-KEY:METHOD=AES-128,URI="../../c/sessA/key.bin"',
            '#EXT-X-MAP:URI="../../c/sessA/init.mp4"',
            "#EXTINF:2.0,",
            "seg0.ts",
            "#EXTINF:2.0,",
            "../../c/sessA/seg1.ts",
          ].join("\n"),
        },
      ],
      ["/ace/m/sessA/c/sessA/key.bin", { status: 200, contentType: "application/octet-stream", body: new Uint8Array([1, 2, 3, 4]) }],
      ["/ace/c/sessA/key.bin", { status: 200, contentType: "application/octet-stream", body: new Uint8Array([1, 2, 3, 4]) }],
      ["/ace/c/sessA/init.mp4", { status: 200, contentType: "video/mp4", body: new Uint8Array([5, 6, 7, 8]) }],
      ["/ace/m/sessA/seg0.ts", { status: 200, contentType: "video/mp2t", body: new Uint8Array([0x47, 0x00, 0x01]) }],
      ["/ace/c/sessA/seg1.ts", { status: 200, contentType: "video/mp2t", body: new Uint8Array([0x47, 0x00, 0x02]) }],
      [
        "/ace/m/sessB/master.m3u8",
        {
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          body: ["#EXTM3U", "#EXTINF:2.0,", "/ace/c/sessB/other.ts"].join("\n"),
        },
      ],
      ["/ace/c/sessB/other.ts", { status: 200, contentType: "video/mp2t", body: new Uint8Array([0x47, 0x99]) }],
    ]);

    const fakeEngine: Engine = {
      async open(aceId) {
        const tag = aceId === ace("a") ? "sessA" : "sessB";
        return {
          aceId,
          infohash: aceId,
          playbackPath: `/ace/m/${tag}/master.m3u8`,
          commandPath: `/ace/cmd/${tag}/tok`,
          statPath: `/ace/stat/${tag}/tok`,
        };
      },
      async stop() {},
      async stat() {
        return {
          ok: true,
          telemetry: { status: "dl", peers: 3, progress: 100, speedDown: 500 },
        };
      },
      async fetch(mediaPath) {
        if (mediaPath === "/ace/c/sessA/timeout.ts") {
          throw new HttpError(504, "El motor ha tardado demasiado en responder.");
        }
        const hit = responses.get(mediaPath);
        if (!hit) return { status: 404, contentType: "text/plain", contentLength: null, contentRange: null, acceptRanges: null, text: async () => "no", stream: null };
        const bytes = typeof hit.body === "string" ? Buffer.from(hit.body) : Buffer.from(hit.body);
        return {
          status: hit.status,
          contentType: hit.contentType,
          contentLength: String(bytes.length),
          contentRange: null,
          acceptRanges: "bytes",
          text: async () => bytes.toString("utf8"),
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue(bytes);
              controller.close();
            },
          }),
        };
      },
      async probe() {
        return { ok: true, version: "fake-1" };
      },
    };

    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-h1-"));
    const clock = manualClock(1_000_000);
    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: engineBase,
      CATALOG_PATH: path.join(dir, "catalog.json"),
      NODE_ENV: "test",
    }, clock);
    const app = createApp(config, { engine: fakeEngine });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

    try {
      const openA = await fetch(`${base}/v1/sessions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("a") }),
      });
      assert.equal(openA.status, 201);
      const cookie = (openA.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
      const sessA = await openA.json() as { sessionId: string; playbackId: string; manifestUrl: string };

      const openB = await openSession(base, ace("b"));
      assert.equal(openB.response.status, 201);
      const manifestB = await fetch(`${base}${openB.body.manifestUrl}`, { headers: headers() });
      assert.equal(manifestB.status, 200);

      const master = await fetch(`${base}${sessA.manifestUrl}`, { headers: { cookie } });
      assert.equal(master.status, 200);
      const masterText = await master.text();
      assert.equal(masterText.includes("evil.example"), false);
      const variantLine = masterText.split("\n").find((line) => line.includes(encodeURIComponent("/ace/m/sessA/variant.m3u8")));
      assert.ok(variantLine);

      const variant = await fetch(`${base}${variantLine}`, { headers: { cookie } });
      assert.equal(variant.status, 200);
      const variantText = await variant.text();

      for (const expectedPath of [
        "/ace/c/sessA/key.bin",
        "/ace/c/sessA/init.mp4",
        "/ace/m/sessA/seg0.ts",
        "/ace/c/sessA/seg1.ts",
      ]) {
        assert.equal(variantText.includes(encodeURIComponent(expectedPath)), true, `falta ${expectedPath}`);
        const res = await fetch(`${base}/v1/hls/${sessA.sessionId}/media?path=${encodeURIComponent(expectedPath)}`, {
          headers: { cookie },
        });
        assert.equal(res.status, 200, `debe permitir ${expectedPath}`);
      }

      const forbiddenPaths = [
        `/ace/manifest.m3u8?id=${ace("f")}&format=json`,
        "/ace/cmd/sessA/tok?method=stop",
        "/ace/stat/sessA/tok",
        "/webui/api/service?method=get_version",
        "/ace/c/sessA/%2e%2e/cmd/sessA/tok",
        "/ace/c/sessA/%2fsecret.ts",
        "/ace/c/sessA/%5csecret.ts",
        "/ace/c/sessA/no-registrado.ts",
        "/ace/c/sessB/other.ts",
        "http://evil.example/ace/c/sessA/seg1.ts",
      ];
      for (const forbidden of forbiddenPaths) {
        const res = await fetch(`${base}/v1/hls/${sessA.sessionId}/media?path=${encodeURIComponent(forbidden)}`, {
          headers: { cookie },
        });
        assert.equal(res.status, 403, `debe bloquear 403 para ${forbidden}`);
      }
    } finally {
      await app.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("cota LRU en allowedPlaylists y allowedSegments: los segmentos no expulsan playlists", () => {
    const playlists = createBoundedSet(MAX_ALLOWED_PLAYLISTS);
    const segments = createBoundedSet(MAX_ALLOWED_SEGMENTS);

    for (let i = 0; i < MAX_ALLOWED_PLAYLISTS + 5; i += 1) {
      playlists.add(`/ace/m/a/p${i}.m3u8`);
    }
    assert.equal(playlists.size, MAX_ALLOWED_PLAYLISTS);
    assert.equal(playlists.has("/ace/m/a/p0.m3u8"), false);
    assert.equal(playlists.has(`/ace/m/a/p${MAX_ALLOWED_PLAYLISTS + 4}.m3u8`), true);

    playlists.add("/ace/m/a/p5.m3u8");
    playlists.add("/ace/m/a/p-new.m3u8");
    assert.equal(playlists.has("/ace/m/a/p5.m3u8"), true);
    assert.equal(playlists.has("/ace/m/a/p6.m3u8"), false);

    for (let i = 0; i < MAX_ALLOWED_SEGMENTS + 40; i += 1) {
      segments.add(`/ace/c/a/s${i}.ts`);
    }
    assert.equal(segments.size, MAX_ALLOWED_SEGMENTS);
    assert.equal(segments.has("/ace/c/a/s0.ts"), false);
    assert.equal(segments.has(`/ace/c/a/s${MAX_ALLOWED_SEGMENTS + 39}.ts`), true);
    assert.equal(playlists.has("/ace/m/a/p5.m3u8"), true);
    assert.equal(playlists.size, MAX_ALLOWED_PLAYLISTS);
  });

  it("DELETE /v1/sessions/:sessionId fuerza parada y rechaza ?token= con 400", async () => {
    const stack = await startStack();
    try {
      const id = ace("a");
      const first = await openSession(stack.base, id);
      const second = await openSession(stack.base, id);
      assert.equal(first.body.sessionId, second.body.sessionId);

      const leakedViewer = await fetch(
        `${stack.base}/v1/sessions/${first.body.sessionId}/viewers/${first.body.playbackId}?token=${TOKEN}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(leakedViewer.status, 400);

      const leakedForce = await fetch(
        `${stack.base}/v1/sessions/${first.body.sessionId}?token=${TOKEN}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(leakedForce.status, 400);

      const forced = await fetch(`${stack.base}/v1/sessions/${first.body.sessionId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(forced.status, 200);
      assert.equal((await stats(stack.base)).activeSessions, 0);
      assert.equal(stack.mock.snapshot().stops.length, 1);

      const missingViewer = await fetch(
        `${stack.base}/v1/sessions/${first.body.sessionId}/viewers/${first.body.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(missingViewer.status, 404);
    } finally {
      await stack.close();
    }
  });

  it("proxyMedia traduce 504 a 503 Retry-After, readBody devuelve 413 limpio y manifest.webmanifest usa no-cache", async () => {
    const engineBase = "http://engine.local:6878";
    const fakeEngine: Engine = {
      async open(aceId) {
        return {
          aceId,
          infohash: aceId,
          playbackPath: "/ace/m/slow/index.m3u8",
          commandPath: "/ace/cmd/slow/tok",
          statPath: null,
        };
      },
      async stop() {},
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async fetch(mediaPath) {
        if (mediaPath === "/ace/m/slow/index.m3u8") {
          const text = "#EXTM3U\n#EXTINF:2.0,\n/ace/c/slow/0.ts\n";
          return {
            status: 200,
            contentType: "application/vnd.apple.mpegurl",
            contentLength: String(text.length),
            contentRange: null,
            acceptRanges: null,
            text: async () => text,
            stream: null,
          };
        }
        throw new HttpError(504, "El motor ha tardado demasiado en responder.");
      },
      async probe() {
        return { ok: true, version: "fake-1" };
      },
    };

    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-res-"));
    const webRoot = path.join(dir, "public");
    const { mkdir } = await import("node:fs/promises");
    await mkdir(webRoot, { recursive: true });
    await writeFile(path.join(webRoot, "manifest.webmanifest"), JSON.stringify({ name: "BootLeague" }));

    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: engineBase,
      CATALOG_PATH: path.join(dir, "catalog.json"),
      WEB_ROOT: webRoot,
      NODE_ENV: "test",
    }, manualClock(1_000_000));
    const app = createApp(config, { engine: fakeEngine });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

    try {
      const manifestAsset = await fetch(`${base}/manifest.webmanifest`);
      assert.equal(manifestAsset.status, 200);
      assert.equal(manifestAsset.headers.get("cache-control"), "no-cache");

      const opened = await openSession(base, ace("a"));
      const manifest = await fetch(`${base}${opened.body.manifestUrl}`, { headers: headers() });
      assert.equal(manifest.status, 200);
      const playlist = await manifest.text();
      const segLine = playlist.split("\n").find((line) => line.startsWith("/v1/hls/"));
      assert.ok(segLine);

      const segRes = await fetch(`${base}${segLine}`, { headers: headers() });
      assert.equal(segRes.status, 503);
      assert.equal(segRes.headers.get("retry-after"), "1");
      assert.equal(segRes.headers.get("x-bootleague-upstream-reason"), "engine_timeout");

      const huge = JSON.stringify({ text: "x".repeat(1_050_000) });
      const tooLarge = await fetch(`${base}/v1/import/m3u`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: huge,
      });
      assert.equal(tooLarge.status, 413);
    } finally {
      await app.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("catálogo", () => {
  it("guarda un canal de la persona y no pierde el evento", async () => {
    const stack = await startStack();
    try {
      const { writeFile } = await import("node:fs/promises");
      const seeded = {
        ...emptyCatalog(),
        events: [{
          id: "22222222-2222-4222-8222-222222222222",
          sport: "f1",
          competition: "F1",
          title: "Carrera",
          home: null,
          away: null,
          startsAt: "2026-07-15T18:00:00.000Z",
          timeKnown: true,
          durationEstMin: 120,
          broadcasters: ["emisora"],
          source: "manual",
          confidence: "confirmed",
        }],
      };
      await writeFile(stack.catalogPath, JSON.stringify(seeded));
      const created = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Carrera de prueba", group: "Fórmula 1", acestreamId: ace("c"), quality: "FHD" }),
      });
      assert.equal(created.status, 201);
      const read = await fetch(`${stack.base}/v1/catalog`, { headers: headers() });
      const catalog = parseCatalog(await read.json());
      assert.equal(catalog.channels[0]?.name, "Carrera de prueba");
      assert.equal(catalog.sources[0]?.quality, "FHD");
      assert.equal(catalog.events[0]?.startsAt, "2026-07-15T18:00:00.000Z");
      assert.equal(catalog.events[0]?.timeKnown, true);
    } finally {
      await stack.close();
    }
  });
});
