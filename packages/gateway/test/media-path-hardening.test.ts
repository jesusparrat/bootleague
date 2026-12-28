import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createEngine } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { resolveEnginePath, rewritePlaylist } from "../src/hls.ts";
import { isSafeCommandPath, isSafeEnginePath, isSafeMediaPath } from "../src/paths.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, TOKEN } from "./stack.ts";

describe("endurecimiento coherente de validadores de rutas (paths.ts y hls.ts)", () => {
  const engineOrigin = "http://127.0.0.1:6878";
  const base = new URL("/ace/m/abc/index.m3u8", engineOrigin);

  it("rechaza doble codificación (%25), codificación simple, barras dobles, backslashes y traversal en todos los validadores", () => {
    const maliciousPaths = [
      "/ace/m/%252e/seg.ts",
      "/ace/m/%252E/seg.ts",
      "/ace/m/%252e%252e/cmd/stop",
      "/ace/m/%252E%252e/stat/info",
      "/ace/m/%252f/seg.ts",
      "/ace/m/%252F/seg.ts",
      "/ace/m/%255c/seg.ts",
      "/ace/m/%255C/seg.ts",
      "/ace/m/%2e%2e/cmd/stop",
      "/ace/m/%2E%2e/stat/abc",
      "/ace/m/foo%2fbar.ts",
      "/ace/m/foo%2Fbar.ts",
      "/ace/m/foo%5cbar.ts",
      "/ace/m/foo%5Cbar.ts",
      "//127.0.0.1:6878/ace/m/seg.ts",
      "//evil.example/ace/m/seg.ts",
      "/ace/m/foo//bar.ts",
      "/content/foo//bar.ts",
      "/ace/m/foo\\bar.ts",
      "/ace/m/../c/seg.ts",
      "/ace/m/../cmd/abc",
      "/ace/m/\0seg.ts",
      "https://evil.example/ace/m/seg.ts",
      "http://evil.example/ace/c/seg.ts",
      "file:///ace/m/seg.ts",
    ];

    for (const candidate of maliciousPaths) {
      assert.equal(isSafeEnginePath(candidate), false, `isSafeEnginePath debe rechazar ${candidate}`);
      assert.equal(isSafeMediaPath(candidate), false, `isSafeMediaPath debe rechazar ${candidate}`);
      assert.equal(
        resolveEnginePath(candidate, base, engineOrigin),
        null,
        `resolveEnginePath debe rechazar ${candidate}`,
      );
    }
  });

  it("rechaza endpoints de control en isSafeMediaPath y resolveEnginePath aunque usen codificación simple o doble", () => {
    const controlTargets = [
      "/ace/cmd/abc/tok",
      "/ace/cmd/abc/tok?method=stop",
      "/ace/stat/abc/tok",
      "/ace/manifest.m3u8?id=abc",
      "/webui/api/service?method=get_version",
      "../../cmd/abc/tok",
      "../../stat/abc/tok",
      "../../manifest.m3u8?id=abc",
      "%252e%252e/%252e%252e/cmd/abc/tok",
      "%2e%2e/%2e%2e/cmd/abc/tok",
      "http://127.0.0.1:6878/ace/cmd/abc/tok",
      "http://127.0.0.1:6878/ace/m/%252e%252e/cmd/abc/tok",
      "http://127.0.0.1:6878/ace/m/foo//bar.ts",
      "foo//bar.ts",
    ];

    for (const candidate of controlTargets) {
      assert.equal(isSafeMediaPath(candidate), false, `isSafeMediaPath debe rechazar ${candidate}`);
      assert.equal(
        resolveEnginePath(candidate, base, engineOrigin),
        null,
        `resolveEnginePath debe rechazar ${candidate}`,
      );
    }
  });

  it("no debilita isSafeCommandPath() y mantiene rechazo de %25 y //", () => {
    assert.equal(isSafeCommandPath("/ace/cmd/session1/tok1"), true);
    assert.equal(isSafeCommandPath("/ace/cmd/session1/tok1?method=stop"), true);
    assert.equal(isSafeCommandPath("/ace/cmd/%252e%252e/stat/abc"), false);
    assert.equal(isSafeCommandPath("/ace/cmd/foo//bar"), false);
    assert.equal(isSafeCommandPath("/ace/m/session1/tok1"), false);
  });

  it("acepta rutas válidas relativas, absolutas del mismo origen y queries legítimas con %25 o // en parámetros", () => {
    const validMedia = [
      "/ace/m/abc/sub.m3u8",
      "/ace/c/abc/seg0.ts",
      "/content/abc/seg0.ts",
      "/ace/c/abc/seg0.ts?token=abc123&sig=100%25&ref=a//b",
      "/ace/m/abc/sub.m3u8?quality=hd&pct=50%25",
    ];
    for (const candidate of validMedia) {
      assert.equal(isSafeEnginePath(candidate), true, `isSafeEnginePath debe aceptar ${candidate}`);
      assert.equal(isSafeMediaPath(candidate), true, `isSafeMediaPath debe aceptar ${candidate}`);
      assert.equal(
        resolveEnginePath(candidate, base, engineOrigin),
        candidate,
        `resolveEnginePath debe aceptar ${candidate}`,
      );
    }

    assert.equal(resolveEnginePath("seg0.ts", base, engineOrigin), "/ace/m/abc/seg0.ts");
    assert.equal(
      resolveEnginePath("seg0.ts?token=ok&pct=100%25", base, engineOrigin),
      "/ace/m/abc/seg0.ts?token=ok&pct=100%25",
    );
    assert.equal(resolveEnginePath("../../c/abc/seg2.ts", base, engineOrigin), "/ace/c/abc/seg2.ts");
    assert.equal(
      resolveEnginePath("http://127.0.0.1:6878/ace/c/abc/seg3.ts?v=1", base, engineOrigin),
      "/ace/c/abc/seg3.ts?v=1",
    );
  });
});

describe("integración: playlist con URIs maliciosas no alcanza allowlist ni motor AceStream", () => {
  it("rechaza URIs doblemente codificadas y con // al reescribir, bloquea peticiones directas y mantiene los recursos válidos", async () => {
    const engineRequests: string[] = [];
    const tsPayload = Buffer.from([0x47, 0x40, 0x00, 0x10, 0x01, 0x02, 0x03, 0x04]);

    const mockEngine = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      const fullPath = reqUrl.pathname + reqUrl.search;
      engineRequests.push(fullPath);

      if (reqUrl.pathname === "/ace/manifest.m3u8") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            response: {
              playback_url: "/ace/m/sess1/master.m3u8",
              command_url: "/ace/cmd/sess1/tok1",
              stat_url: "/ace/stat/sess1/tok1",
              infohash: ace("a"),
            },
          }),
        );
        return;
      }

      if (reqUrl.pathname === "/ace/m/sess1/master.m3u8") {
        const playlist = [
          "#EXTM3U",
          "#EXT-X-VERSION:3",
          "#EXT-X-TARGETDURATION:4",
          '#EXT-X-MAP:URI="/ace/m/sess1/%252e%252e/cmd/sess1/tok1?method=stop"',
          "#EXTINF:4.0,",
          "/ace/m/sess1/%252e%252e/stat/sess1/tok1",
          "#EXTINF:4.0,",
          "/ace/m/sess1/%252f/evil.ts",
          "#EXTINF:4.0,",
          "/ace/m/sess1/foo//bar.ts",
          "#EXTINF:4.0,",
          "https://evil.example/ace/c/sess1/steal.ts",
          "#EXTINF:4.0,",
          "/ace/c/sess1/valid0.ts?token=abc&pct=100%25",
          "#EXTINF:4.0,",
          "../../c/sess1/valid1.ts",
          "#EXT-X-STREAM-INF:BANDWIDTH=1200000",
          "/ace/m/sess1/sub.m3u8?quality=hd",
        ].join("\n");
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end(playlist);
        return;
      }

      if (reqUrl.pathname === "/ace/m/sess1/sub.m3u8") {
        const subPlaylist = [
          "#EXTM3U",
          "#EXT-X-VERSION:3",
          "#EXTINF:4.0,",
          "/ace/m/sess1/%255c/blocked.ts",
          "#EXTINF:4.0,",
          "/ace/c/sess1/sub_valid.ts",
        ].join("\n");
        res.writeHead(200, { "content-type": "application/vnd.apple.mpegurl" });
        res.end(subPlaylist);
        return;
      }

      if (
        reqUrl.pathname === "/ace/c/sess1/valid0.ts"
        || reqUrl.pathname === "/ace/c/sess1/valid1.ts"
        || reqUrl.pathname === "/ace/c/sess1/sub_valid.ts"
      ) {
        res.writeHead(200, { "content-type": "video/mp2t" });
        res.end(tsPayload);
        return;
      }

      if (reqUrl.pathname === "/ace/cmd/sess1/tok1") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ response: "ok" }));
        return;
      }

      res.writeHead(404);
      res.end("not found");
    });

    await new Promise<void>((resolve) => mockEngine.listen(0, "127.0.0.1", resolve));
    const enginePort = (mockEngine.address() as AddressInfo).port;
    const engineBase = `http://127.0.0.1:${enginePort}`;
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-media-hardening-"));

    const config = loadConfig(
      {
        BOOTLEAGUE_TOKEN: TOKEN,
        ACE_BASE: engineBase,
        CATALOG_PATH: path.join(dir, "catalog.json"),
        BOOTLEAGUE_AUTH_DB: path.join(dir, "auth.db"),
        NODE_ENV: "test",
      },
      manualClock(1_000_000),
    );
    const app = createApp(config, { engine: createEngine(engineBase), healthReportThrottleMs: 0 });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const appBase = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

    try {
      // 1. Abrir sesión
      const openRes = await fetch(`${appBase}/v1/sessions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("a") }),
      });
      assert.equal(openRes.status, 201);
      const { sessionId, manifestUrl } = (await openRes.json()) as {
        sessionId: string;
        manifestUrl: string;
      };

      // 2. Pedir manifiesto: las URIs maliciosas deben omitirse y no entrar en la allowlist
      const manRes = await fetch(`${appBase}${manifestUrl}`, { headers: headers() });
      assert.equal(manRes.status, 200);
      const body = await manRes.text();

      assert.equal(body.includes("%252e"), false);
      assert.equal(body.includes("%252f"), false);
      assert.equal(body.includes("foo//bar"), false);
      assert.equal(body.includes("evil.example"), false);
      assert.equal(body.includes("method=stop"), false);
      assert.equal(body.includes("valid0.ts"), true);
      assert.equal(body.includes("valid1.ts"), true);
      assert.equal(body.includes("sub.m3u8"), true);

      // 3. Intentar pedir directamente las rutas maliciosas por /v1/hls/:id/media -> 403
      const attackPaths = [
        "/ace/m/sess1/%252e%252e/stat/sess1/tok1",
        "/ace/m/sess1/%252e%252e/cmd/sess1/tok1?method=stop",
        "/ace/m/sess1/%252f/evil.ts",
        "/ace/m/sess1/foo//bar.ts",
        "/ace/m/sess1/%255c/blocked.ts",
      ];
      for (const badPath of attackPaths) {
        const attackRes = await fetch(
          `${appBase}/v1/hls/${sessionId}/media?path=${encodeURIComponent(badPath)}`,
          { headers: headers() },
        );
        assert.equal(attackRes.status, 403, `proxyMedia debe devolver 403 para ${badPath}`);
      }

      // 4. Los recursos válidos de la misma playlist y sub-playlist siguen funcionando con 200
      const valid0 = await fetch(
        `${appBase}/v1/hls/${sessionId}/media?path=${encodeURIComponent("/ace/c/sess1/valid0.ts?token=abc&pct=100%25")}`,
        { headers: headers() },
      );
      assert.equal(valid0.status, 200);
      assert.equal((await valid0.arrayBuffer()).byteLength, tsPayload.byteLength);

      const valid1 = await fetch(
        `${appBase}/v1/hls/${sessionId}/media?path=${encodeURIComponent("/ace/c/sess1/valid1.ts")}`,
        { headers: headers() },
      );
      assert.equal(valid1.status, 200);

      const subRes = await fetch(
        `${appBase}/v1/hls/${sessionId}/media?path=${encodeURIComponent("/ace/m/sess1/sub.m3u8?quality=hd")}`,
        { headers: headers() },
      );
      assert.equal(subRes.status, 200);
      const subBody = await subRes.text();
      assert.equal(subBody.includes("%255c"), false);
      assert.equal(subBody.includes("sub_valid.ts"), true);

      const subValid = await fetch(
        `${appBase}/v1/hls/${sessionId}/media?path=${encodeURIComponent("/ace/c/sess1/sub_valid.ts")}`,
        { headers: headers() },
      );
      assert.equal(subValid.status, 200);

      // 5. Verificar que el motor nunca recibió ninguna petición con rutas maliciosas
      for (const seen of engineRequests) {
        assert.equal(/%25/i.test(seen.split("?")[0] ?? ""), false, `El motor recibió %25: ${seen}`);
        assert.equal((seen.split("?")[0] ?? "").includes("//"), false, `El motor recibió //: ${seen}`);
        assert.equal(seen.includes("evil.ts"), false);
        assert.equal(seen.includes("blocked.ts"), false);
      }

      // Verificar también directamente rewritePlaylist en aislamiento
      const direct = rewritePlaylist(
        "#EXTM3U\n/ace/m/sess1/%252e%252e/cmd/x\n/ace/c/sess1/ok.ts\n",
        sessionId,
        "/ace/m/sess1/master.m3u8",
        engineBase,
      );
      assert.deepEqual(direct.playlists, []);
      assert.deepEqual(direct.segments, ["/ace/c/sess1/ok.ts"]);
    } finally {
      await app.shutdown();
      await new Promise<void>((resolve) => mockEngine.close(() => resolve()));
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("validación de origen en engine.open() (toEnginePath)", () => {
  it("acepta origen configurado y rutas relativas válidas, y rechaza orígenes externos o esquemas no HTTP(S)", async () => {
    const stopCalls: string[] = [];
    let responsePayload: Record<string, unknown> = {};

    const mockEngine = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/ace/manifest.m3u8") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ response: responsePayload }));
        return;
      }
      if (url.pathname.startsWith("/ace/cmd/")) {
        stopCalls.push(url.pathname + url.search);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ response: "ok" }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockEngine.listen(0, "127.0.0.1", resolve));
    const port = (mockEngine.address() as AddressInfo).port;
    const engineBase = `http://127.0.0.1:${port}`;
    const engine = createEngine(engineBase);

    try {
      // 1. URL absoluta con el origen exacto del motor configurado: aceptada
      responsePayload = {
        playback_url: `${engineBase}/ace/m/s1/master.m3u8?v=1`,
        stat_url: `${engineBase}/ace/stat/s1/tok1`,
        command_url: `${engineBase}/ace/cmd/s1/tok1`,
      };
      const okAbs = await engine.open(ace("1"));
      assert.equal(okAbs.playbackPath, "/ace/m/s1/master.m3u8?v=1");
      assert.equal(okAbs.statPath, "/ace/stat/s1/tok1");

      // 2. Ruta relativa válida desde raíz: aceptada
      responsePayload = {
        playback_url: "/ace/m/s2/master.m3u8",
        stat_url: "/ace/stat/s2/tok2",
        command_url: "/ace/cmd/s2/tok2",
      };
      const okRel = await engine.open(ace("2"));
      assert.equal(okRel.playbackPath, "/ace/m/s2/master.m3u8");
      assert.equal(okRel.statPath, "/ace/stat/s2/tok2");

      // 3. Origen externo en playback_url: rechazado con 502 y limpieza con stop
      responsePayload = {
        playback_url: "https://evil.example/ace/m/s3/master.m3u8",
        command_url: "/ace/cmd/s3/tok3",
      };
      await assert.rejects(
        () => engine.open(ace("3")),
        (err: unknown) => err instanceof HttpError && err.status === 502,
      );
      assert.ok(stopCalls.includes("/ace/cmd/s3/tok3?method=stop"));

      // 4. Origen externo en stat_url: rechazado con 502 y limpieza con stop
      responsePayload = {
        playback_url: `${engineBase}/ace/m/s4/master.m3u8`,
        stat_url: "https://evil.example/ace/stat/s4/tok4",
        command_url: "/ace/cmd/s4/tok4",
      };
      await assert.rejects(
        () => engine.open(ace("4")),
        (err: unknown) => err instanceof HttpError && err.status === 502,
      );
      assert.ok(stopCalls.includes("/ace/cmd/s4/tok4?method=stop"));

      // 5. Esquema no HTTP(S) y protocol-relative en playback_url: rechazados con 502
      for (const badPlayback of [
        "file:///ace/m/s5/master.m3u8",
        "//evil.example/ace/m/s5/master.m3u8",
        `${engineBase}/ace/m/s5/%252e%252e/cmd/s5/tok5`,
        `${engineBase}/ace/m/s5/foo//bar.m3u8`,
      ]) {
        responsePayload = {
          playback_url: badPlayback,
          command_url: "/ace/cmd/s5/tok5",
        };
        await assert.rejects(
          () => engine.open(ace("5")),
          (err: unknown) => err instanceof HttpError && err.status === 502,
        );
      }
    } finally {
      await new Promise<void>((resolve) => mockEngine.close(() => resolve()));
    }
  });
});
