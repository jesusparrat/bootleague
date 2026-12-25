import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { createEngine, type Engine, type StatErrorReason } from "../src/engine.ts";
import { HttpError, type UpstreamReason } from "../src/errors.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, openSession, startStack, TOKEN } from "./stack.ts";

describe("diagnóstico upstream P0-A", () => {
  it("cada statError del motor en GET /v1/sessions/:id/stat", async () => {
    const cases: Array<{
      label: string;
      engine: Engine;
      statError?: StatErrorReason;
      available: boolean;
      peers?: number;
    }> = [
      {
        label: "no_stat_url",
        engine: engineWithStat(async () => ({ ok: false, reason: "no_stat_url" })),
        statError: "no_stat_url",
        available: false,
      },
      {
        label: "timeout",
        engine: engineWithStat(async () => ({ ok: false, reason: "timeout" })),
        statError: "timeout",
        available: false,
      },
      {
        label: "http_error",
        engine: engineWithStat(async () => ({ ok: false, reason: "http_error" })),
        statError: "http_error",
        available: false,
      },
      {
        label: "engine_error",
        engine: engineWithStat(async () => ({ ok: false, reason: "engine_error" })),
        statError: "engine_error",
        available: false,
      },
      {
        label: "éxito con peers 0",
        engine: engineWithStat(async () => ({
          ok: true,
          telemetry: { status: "dl", peers: 0, progress: 0, speedDown: 0 },
        })),
        available: true,
        peers: 0,
      },
    ];

    for (const item of cases) {
      const app = await listenApp(item.engine);
      try {
        const opened = await openSession(app.base, ace("a"));
        assert.equal(opened.response.status, 201, item.label);
        const statRes = await fetch(`${app.base}/v1/sessions/${opened.body.sessionId}/stat`, {
          headers: headers(),
        });
        assert.equal(statRes.status, 200, item.label);
        const body = await statRes.json() as {
          available: boolean;
          stat: { peers: number } | null;
          statError: StatErrorReason | null;
        };
        assert.equal(body.available, item.available, item.label);
        if (item.label === "éxito con peers 0") {
          assert.equal(body.statError, null, item.label);
          assert.equal(body.stat?.peers, 0, item.label);
        } else {
          assert.equal(body.statError, item.statError, item.label);
          assert.equal(body.stat, null, item.label);
        }
      } finally {
        await app.shutdown();
      }
    }
  });

  it("cada X-BootLeague-Upstream-Reason en 503 transitorios HLS", async () => {
    const playlist = "#EXTM3U\n#EXTINF:2.0,\n/ace/c/x/0.ts\n";
    const cases: Array<{ reason: UpstreamReason; setup: (engine: MutableEngine) => void; path: "manifest" | "media" }> = [
      {
        reason: "engine_timeout",
        setup: (engine) => {
          engine.fetchImpl = async (mediaPath) => {
            if (mediaPath.includes("index.m3u8") || mediaPath.includes("variant.m3u8")) {
              return okPlaylist(playlist);
            }
            throw new HttpError(504, "El motor ha tardado demasiado en responder.");
          };
        },
        path: "media",
      },
      {
        reason: "manifest_not_ready",
        setup: (engine) => {
          engine.fetchImpl = async () => ({
            status: 200,
            contentType: "text/plain",
            contentLength: "0",
            contentRange: null,
            acceptRanges: null,
            text: async () => "",
            stream: null,
          });
        },
        path: "manifest",
      },
      {
        reason: "manifest_invalid",
        setup: (engine) => {
          const broken = "#EXTINF:2.0,\n/ace/c/x/0.ts\n";
          engine.fetchImpl = async () => ({
            status: 200,
            contentType: "application/vnd.apple.mpegurl",
            contentLength: String(broken.length),
            contentRange: null,
            acceptRanges: null,
            text: async () => broken,
            stream: null,
          });
        },
        path: "manifest",
      },
      {
        reason: "engine_http_error",
        setup: (engine) => {
          engine.fetchImpl = async () => ({
            status: 502,
            contentType: "text/plain",
            contentLength: "3",
            contentRange: null,
            acceptRanges: null,
            text: async () => "bad",
            stream: null,
          });
        },
        path: "manifest",
      },
      {
        reason: "upstream_error",
        setup: (engine) => {
          engine.fetchImpl = async () => {
            throw new TypeError("red caída");
          };
        },
        path: "manifest",
      },
    ];

    for (const item of cases) {
      const engine = baseEngine();
      item.setup(engine);
      const app = await listenApp(engine);
      try {
        const opened = await openSession(app.base, ace("b"));
        assert.equal(opened.response.status, 201, item.reason);
        let url = `${app.base}${opened.body.manifestUrl}`;
        if (item.path === "media") {
          const ok = await fetch(url, { headers: headers() });
          assert.equal(ok.status, 200, item.reason);
          const line = (await ok.text()).split("\n").find((row) => row.startsWith("/v1/hls/"));
          assert.ok(line, item.reason);
          url = `${app.base}${line}`;
        }
        const res = await fetch(url, { headers: headers() });
        assert.equal(res.status, 503, item.reason);
        assert.equal(res.headers.get("retry-after"), "1", item.reason);
        assert.equal(res.headers.get("x-bootleague-upstream-reason"), item.reason, item.reason);
      } finally {
        await app.shutdown();
      }
    }
  });

  it("viewers_capacity en 429 y CORS expone la cabecera upstream con origen permitido", async () => {
    const stack = await startStack({ maxViewers: 1, origins: "https://salon.casa" });
    try {
      const aceId = ace("c");
      const first = await openSession(stack.base, aceId);
      assert.equal(first.response.status, 201);
      const second = await openSession(stack.base, aceId);
      assert.equal(second.response.status, 429);
      assert.equal((second.body as { code?: string }).code, "viewers_capacity");

      const opened = await openSession(stack.base, ace("d"));
      const manifestUrl = `${stack.base}${opened.body.manifestUrl}`;
      const res = await fetch(manifestUrl, {
        headers: {
          ...headers(),
          origin: "https://salon.casa",
        },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-expose-headers"), "X-BootLeague-Upstream-Reason");
    } finally {
      await stack.close();
    }
  });

  it("createEngine.stat distingue fallos reales frente a telemetría con ceros", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-stat-"));
    const { createServer } = await import("node:http");
    let mode: "ok" | "http" | "badjson" | "error_json" | "timeout" = "ok";
    const server = createServer((req, res) => {
      if (mode === "timeout") {
        res.writeHead(200);
        return;
      }
      if (mode === "http") {
        res.writeHead(503);
        res.end("no");
        return;
      }
      if (mode === "badjson") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{");
        return;
      }
      if (mode === "error_json") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "fallo", response: null }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: null,
        response: { status: "dl", peers: 0, progress: 0, speed_down: 0 },
      }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${port}`;
    const engine = createEngine(base, { fetchTimeoutMs: 50 });
    const handle = {
      aceId: ace("e"),
      infohash: ace("e"),
      playbackPath: "/x.m3u8",
      commandPath: "/cmd",
      statPath: "/ace/stat/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tok",
    };

    try {
      mode = "ok";
      const ok = await engine.stat(handle);
      assert.equal(ok.ok, true);
      if (ok.ok) assert.equal(ok.telemetry.peers, 0);

      mode = "http";
      assert.deepEqual(await engine.stat(handle), { ok: false, reason: "http_error" });

      mode = "badjson";
      assert.deepEqual(await engine.stat(handle), { ok: false, reason: "engine_error" });

      mode = "error_json";
      assert.deepEqual(await engine.stat(handle), { ok: false, reason: "engine_error" });

      mode = "timeout";
      assert.deepEqual(await engine.stat(handle), { ok: false, reason: "timeout" });

      const noUrl = await engine.stat({ ...handle, statPath: null });
      assert.deepEqual(noUrl, { ok: false, reason: "no_stat_url" });
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
      await rm(dir, { recursive: true, force: true });
    }
  });
});

type MutableEngine = Engine & { fetchImpl: Engine["fetch"] };

function engineWithStat(stat: Engine["stat"]): Engine {
  return baseEngine({ stat });
}

function baseEngine(overrides: Partial<Engine> = {}): MutableEngine {
  const playlist = "#EXTM3U\n#EXTINF:2.0,\n/ace/c/x/0.ts\n";
  const engine: MutableEngine = {
    async open(aceId) {
      return {
        aceId,
        infohash: aceId,
        playbackPath: "/ace/m/x/index.m3u8",
        commandPath: "/ace/cmd/x/tok",
        statPath: "/ace/stat/x/tok",
      };
    },
    async stop() {},
    async stat() {
      return { ok: false, reason: "no_stat_url" };
    },
    async fetch(mediaPath) {
      return engine.fetchImpl(mediaPath, { signal: undefined, range: null });
    },
    async probe() {
      return { ok: true, version: "fake" };
    },
    fetchImpl: async (mediaPath) => {
      if (mediaPath.endsWith("index.m3u8")) return okPlaylist(playlist);
      return okPlaylist(playlist);
    },
    ...overrides,
  };
  return engine;
}

function okPlaylist(body: string) {
  return {
    status: 200,
    contentType: "application/vnd.apple.mpegurl",
    contentLength: String(body.length),
    contentRange: null,
    acceptRanges: null,
    text: async () => body,
    stream: null,
  };
}

async function listenApp(engine: Engine) {
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-up-"));
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: "http://engine.local:6878",
    CATALOG_PATH: path.join(dir, "catalog.json"),
    NODE_ENV: "test",
  }, manualClock(1_000_000));
  const app = createApp(config, { engine });
  await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  return {
    base,
    async shutdown() {
      await app.shutdown();
      await rm(dir, { recursive: true, force: true });
    },
  };
}