import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createEngine, type Engine, type EngineResponse, type PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createApp } from "../src/server.ts";
import { createSessions } from "../src/sessions.ts";
import { ace, headers, openSession, TOKEN } from "./stack.ts";

function makeHandle(aceId: string): PlaybackHandle {
  return {
    aceId,
    infohash: aceId,
    playbackPath: `/ace/m/${aceId}/tok.m3u8`,
    commandPath: `/ace/cmd/${aceId}/tok`,
    statPath: `/ace/stat/${aceId}/tok`,
  };
}

function makeFakeEngine(opts: {
  onFetch?: (path: string) => Promise<EngineResponse> | EngineResponse;
  onStop?: (handle: PlaybackHandle) => Promise<void> | void;
} = {}): Engine & { opens: string[]; stops: string[] } {
  const opens: string[] = [];
  const stops: string[] = [];
  return {
    opens,
    stops,
    async open(aceId) {
      opens.push(aceId);
      return makeHandle(aceId);
    },
    async stop(handle) {
      stops.push(handle.aceId);
      await opts.onStop?.(handle);
    },
    async stat() {
      return { ok: false, reason: "no_stat_url" };
    },
    async fetch(mediaPath) {
      if (opts.onFetch) return opts.onFetch(mediaPath);
      return {
        status: 503,
        contentType: "text/plain",
        contentLength: null,
        contentRange: null,
        acceptRanges: null,
        text: async () => "prebuf",
        stream: null,
      };
    },
    async probe() {
      return { ok: true, version: "test" };
    },
  };
}

async function flush(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

describe("timeout de inicialización sin manifiesto", () => {
  it("para la sesión y libera la plaza si no se entrega manifiesto antes de startupTimeoutMs", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeFakeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 1,
      maxViewers: 5,
      ttlMs: 120_000,
      viewerGraceMs: 45_000,
      startupTimeoutMs: 25_000,
    });
    try {
      const idA = ace("a");
      const idB = ace("b");
      const opened = await sessions.open(idA);
      assert.equal(sessions.stats().activeSessions, 1);

      await clock.advance(24_999);
      assert.ok(sessions.get(opened.sessionId));
      assert.equal(engine.stops.length, 0);

      await clock.advance(1);
      await flush();

      assert.equal(sessions.get(opened.sessionId), null);
      assert.equal(sessions.stats().activeSessions, 0);
      assert.deepEqual(engine.stops, [idA]);

      const next = await sessions.open(idB);
      assert.ok(sessions.get(next.sessionId));
    } finally {
      await sessions.dispose();
    }
  });

  it("entregar un manifiesto válido cancela el timeout de inicialización y respeta el TTL normal", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeFakeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 120_000,
      viewerGraceMs: 45_000,
      startupTimeoutMs: 25_000,
    });
    try {
      const id = ace("c");
      const opened = await sessions.open(id);
      await clock.advance(10_000);
      sessions.markManifestDelivered(opened.sessionId);

      const live = sessions.get(opened.sessionId);
      assert.ok(live);
      assert.equal(live.manifestDeliveredAt, 1_010_000);

      await clock.advance(30_000);
      await flush();
      assert.ok(sessions.get(opened.sessionId));
      assert.equal(engine.stops.length, 0);
    } finally {
      await sessions.dispose();
    }
  });

  it("en fan-out durante la inicialización, el timeout es de la sesión y la entrega de cualquiera la marca lista", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeFakeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 120_000,
      viewerGraceMs: 45_000,
      startupTimeoutMs: 25_000,
    });
    try {
      const id = ace("d");
      const v1 = await sessions.open(id);
      await clock.advance(10_000);
      const v2 = await sessions.open(id);
      assert.equal(v2.sessionId, v1.sessionId);

      // Si el segundo espectador entrega el manifiesto antes del timeout, ambos siguen vivos.
      await clock.advance(10_000);
      sessions.markManifestDelivered(v2.sessionId);
      await clock.advance(20_000);
      await flush();
      assert.ok(sessions.get(v1.sessionId));
      assert.equal(engine.stops.length, 0);

      // Otra sesión con dos espectadores que nunca entrega manifiesto se cierra una sola vez.
      const id2 = ace("e");
      const w1 = await sessions.open(id2);
      await clock.advance(5_000);
      await sessions.open(id2);
      await clock.advance(20_000);
      await flush();
      assert.equal(sessions.get(w1.sessionId), null);
      assert.deepEqual(engine.stops, [id2]);
    } finally {
      await sessions.dispose();
    }
  });

  it("no mata la sesión mientras una entrega de manifiesto está en curso", async () => {
    const clock = manualClock(1_000_000);
    const engine = makeFakeEngine();
    const sessions = createSessions({
      engine,
      clock,
      maxSessions: 2,
      maxViewers: 5,
      ttlMs: 120_000,
      viewerGraceMs: 45_000,
      startupTimeoutMs: 25_000,
    });
    try {
      // Caso A: entrega en curso que termina con éxito.
      const idOk = ace("1");
      const sOk = await sessions.open(idOk);
      assert.equal(sessions.beginManifestDelivery(sOk.sessionId), true);
      await clock.advance(25_000);
      await flush();
      assert.ok(sessions.get(sOk.sessionId));
      assert.equal(engine.stops.length, 0);

      sessions.markManifestDelivered(sOk.sessionId);
      sessions.endManifestDelivery(sOk.sessionId);
      await flush();
      assert.ok(sessions.get(sOk.sessionId));
      assert.equal(engine.stops.length, 0);

      // Caso B: entrega en curso que falla sin marcar entrega -> se detiene al terminar.
      const idFail = ace("2");
      const sFail = await sessions.open(idFail);
      assert.equal(sessions.beginManifestDelivery(sFail.sessionId), true);
      await clock.advance(25_000);
      await flush();
      assert.ok(sessions.get(sFail.sessionId));
      assert.equal(engine.stops.length, 0);

      sessions.endManifestDelivery(sFail.sessionId);
      await flush();
      assert.equal(sessions.get(sFail.sessionId), null);
      assert.deepEqual(engine.stops, [idFail]);
    } finally {
      await sessions.dispose();
    }
  });

  it("reintentos fallidos de manifiesto por HTTP no renuevan el TTL ni impiden el timeout de inicialización", async () => {
    const clock = manualClock(1_000_000);
    let deliverValid = false;
    const engine = makeFakeEngine({
      onFetch: async () => {
        if (!deliverValid) {
          return {
            status: 503,
            contentType: "text/plain",
            contentLength: null,
            contentRange: null,
            acceptRanges: null,
            text: async () => "prebuf",
            stream: null,
          };
        }
        return {
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => "#EXTM3U\n#EXT-X-VERSION:3\n#EXTINF:4.0,\nseg0.ts\n",
          stream: null,
        };
      },
    });
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-startup-"));
    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: "http://127.0.0.1:6878",
      CATALOG_PATH: path.join(dir, "catalog.json"),
      BOOTLEAGUE_AUTH_DB: path.join(dir, "auth.db"),
      SESSION_TTL_MS: "120000",
      SESSION_VIEWER_GRACE_MS: "45000",
      SESSION_STARTUP_TIMEOUT_MS: "20000",
      NODE_ENV: "test",
    }, clock);
    const server = createApp(config, { engine, healthReportThrottleMs: 0 });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
      const opened = await openSession(base, ace("f"));
      assert.equal(opened.response.status, 201);
      const sessionId = opened.body.sessionId;

      // Sondeos fallidos repetidos antes del vencimiento no renuevan TTL ni evitan la parada.
      for (let i = 0; i < 3; i += 1) {
        const res = await fetch(`${base}/v1/hls/${sessionId}/index.m3u8`, { headers: headers() });
        assert.equal(res.status, 503);
        await clock.advance(6_000);
      }

      // Al superar 20s sin manifiesto válido, la sesión muere aunque el cliente siga reintentando.
      await clock.advance(2_000);
      await flush();
      assert.deepEqual(engine.stops, [ace("f")]);

      const afterTimeout = await fetch(`${base}/v1/hls/${sessionId}/index.m3u8`, { headers: headers() });
      assert.equal(afterTimeout.status, 404);

      // Si el manifiesto sí llega con 200 #EXTM3U, la sesión sobrevive más allá de startupTimeoutMs.
      deliverValid = true;
      const openedOk = await openSession(base, ace("9"));
      assert.equal(openedOk.response.status, 201);
      const okSessionId = openedOk.body.sessionId;

      const manifestRes = await fetch(`${base}/v1/hls/${okSessionId}/index.m3u8`, { headers: headers() });
      assert.equal(manifestRes.status, 200);
      const m3u = await manifestRes.text();
      assert.ok(m3u.includes("#EXTM3U"));

      await clock.advance(30_000);
      await flush();
      assert.equal(engine.stops.includes(ace("9")), false);
    } finally {
      await server.shutdown();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("limpieza de aperturas parciales en engine.open()", () => {
  it("llama a method=stop cuando command_url existe pero falta playback_url o la ruta es inválida", async () => {
    const stopCalls: string[] = [];
    let mode: "missing_playback" | "bad_playback" | "missing_command" = "missing_playback";

    const mockServer = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/ace/cmd/partial" && url.searchParams.get("method") === "stop") {
        stopCalls.push(url.pathname + url.search);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ response: "ok" }));
        return;
      }
      if (url.pathname === "/ace/manifest.m3u8") {
        res.writeHead(200, { "content-type": "application/json" });
        if (mode === "missing_playback") {
          res.end(JSON.stringify({ response: { command_url: "/ace/cmd/partial" } }));
          return;
        }
        if (mode === "bad_playback") {
          res.end(JSON.stringify({
            response: {
              command_url: "/ace/cmd/partial",
              playback_url: "/etc/passwd",
            },
          }));
          return;
        }
        res.end(JSON.stringify({ response: { playback_url: "/ace/m/only-playback.m3u8" } }));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    await new Promise<void>((resolve) => mockServer.listen(0, "127.0.0.1", resolve));
    const port = (mockServer.address() as AddressInfo).port;
    const engine = createEngine(`http://127.0.0.1:${port}`);

    try {
      mode = "missing_playback";
      await assert.rejects(
        () => engine.open(ace("a")),
        (err: unknown) => err instanceof HttpError && err.status === 502,
      );
      assert.equal(stopCalls.length, 1);

      mode = "bad_playback";
      await assert.rejects(
        () => engine.open(ace("b")),
        (err: unknown) => err instanceof HttpError && err.status === 502,
      );
      assert.equal(stopCalls.length, 2);

      mode = "missing_command";
      await assert.rejects(
        () => engine.open(ace("c")),
        (err: unknown) => err instanceof HttpError && err.status === 502,
      );
      assert.equal(stopCalls.length, 2);
    } finally {
      await new Promise<void>((resolve) => mockServer.close(() => resolve()));
    }
  });
});

describe("config SESSION_STARTUP_TIMEOUT_MS", () => {
  it("usa 25000 por defecto y valida enteros no negativos", () => {
    const def = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN });
    assert.equal(def.startupTimeoutMs, 25_000);

    const zero = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, SESSION_STARTUP_TIMEOUT_MS: "0" });
    assert.equal(zero.startupTimeoutMs, 0);

    const custom = loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, SESSION_STARTUP_TIMEOUT_MS: "30000" });
    assert.equal(custom.startupTimeoutMs, 30_000);

    assert.throws(() => loadConfig({ BOOTLEAGUE_TOKEN: TOKEN, SESSION_STARTUP_TIMEOUT_MS: "-1" }));
  });
});
