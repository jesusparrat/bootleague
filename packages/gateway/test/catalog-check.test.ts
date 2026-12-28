import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  emptyCatalog,
  type Catalog,
  type CatalogCheckResponse,
  type Channel,
  type Source,
} from "@bootleague/domain";
import { startMock } from "../../mock-engine/src/server.ts";
import {
  createCatalogChecker,
  createRealAceStreamProbe,
  createSafeHlsProbe,
  MAX_REAL_CATALOG_CHECK_SOURCES,
  type AceStreamProbeFn,
  type HlsProbeFn,
} from "../src/catalogCheck.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { Engine, PlaybackHandle } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, TOKEN } from "./stack.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeHlsChannel(id: string, name: string, sourceId: string, hlsUrl: string): { channel: Channel; source: Source } {
  return {
    channel: {
      id,
      name,
      aliases: [],
      group: "General",
      broadcaster: null,
      sports: [],
    },
    source: {
      id: sourceId,
      channelId: id,
      acestreamId: "",
      kind: "hls",
      hlsUrl,
      quality: "HD",
      label: null,
      priority: 1,
      health: { checks: 0, ok: 0, lastOkAt: null },
    },
  };
}

function makeAceChannel(id: string, name: string, sourceId: string, aceId: string): { channel: Channel; source: Source } {
  return {
    channel: {
      id,
      name,
      aliases: [],
      group: "Deportes",
      broadcaster: null,
      sports: ["football"],
    },
    source: {
      id: sourceId,
      channelId: id,
      acestreamId: aceId,
      kind: "acestream",
      quality: "FHD",
      label: null,
      priority: 1,
      health: { checks: 0, ok: 0, lastOkAt: null },
    },
  };
}

function uuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

async function startCheckStack(opts: {
  catalog: Catalog;
  inMemoryCatalog?: boolean;
  engine?: Engine;
  hlsProbe?: HlsProbeFn;
  realHlsProbe?: HlsProbeFn;
  realAcestreamProbe?: AceStreamProbeFn;
  concurrency?: number;
  maxChannels?: number;
  maxSources?: number;
  realMaxSources?: number;
  realSourceTimeoutMs?: number;
  realTotalTimeoutMs?: number;
  realCatalogCheckRateLimit?: number;
  realCatalogCheckRateWindowMs?: number;
  engineProbe?: () => Promise<{ ok: boolean; version: string | null }>;
}) {
  const clock = manualClock(Date.UTC(2026, 11, 27, 13, 0, 0));
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-check-"));
  const catalogPath = path.join(dir, "catalog.json");
  const authDbPath = path.join(dir, "auth.db");
  if (!opts.inMemoryCatalog) {
    await writeFile(catalogPath, JSON.stringify(opts.catalog), "utf8");
  }

  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    NODE_ENV: "test",
  }, clock);

  const server = createApp(config, {
    engine: opts.engine,
    realCatalogCheckRateLimit: opts.realCatalogCheckRateLimit,
    realCatalogCheckRateWindowMs: opts.realCatalogCheckRateWindowMs,
    catalogCheckerOptions: {
      hlsProbe: opts.hlsProbe,
      realHlsProbe: opts.realHlsProbe,
      realAcestreamProbe: opts.realAcestreamProbe,
      concurrency: opts.concurrency,
      maxChannels: opts.maxChannels,
      maxSources: opts.maxSources,
      realMaxSources: opts.realMaxSources,
      realSourceTimeoutMs: opts.realSourceTimeoutMs,
      realTotalTimeoutMs: opts.realTotalTimeoutMs,
    },
    ...(opts.engineProbe || opts.inMemoryCatalog
      ? {
          catalogChecker: createCatalogChecker({
            readCatalog: async () => opts.catalog,
            clock,
            engineProbe: opts.engineProbe ?? (async () => ({ ok: true, version: "test" })),
            engine: opts.engine,
            hlsProbe: opts.hlsProbe,
            realAcestreamProbe: opts.realAcestreamProbe,
            concurrency: opts.concurrency,
            maxChannels: opts.maxChannels,
            maxSources: opts.maxSources,
            realMaxSources: opts.realMaxSources,
            realSourceTimeoutMs: opts.realSourceTimeoutMs,
            realTotalTimeoutMs: opts.realTotalTimeoutMs,
          }),
        }
      : {}),
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    clock,
    mock,
    base: `http://127.0.0.1:${port}`,
    async close() {
      await server.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function createLectorToken(base: string): Promise<string> {
  const pairRes = await fetch(`${base}/v1/pairing`, {
    method: "POST",
    headers: headers(),
  });
  assert.equal(pairRes.status, 201);
  const { code } = await pairRes.json() as { code: string };
  const redeemRes = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Lector TV" }),
  });
  assert.equal(redeemRes.status, 201);
  const { token } = await redeemRes.json() as { token: string };
  return token;
}

describe("POST /v1/catalog/check", () => {
  it("requiere rol admin (401 sin auth, 403 para lector)", async () => {
    const stack = await startCheckStack({ catalog: emptyCatalog() });
    try {
      const unauth = await fetch(`${stack.base}/v1/catalog/check`, { method: "POST" });
      assert.equal(unauth.status, 401);

      const lectorToken = await createLectorToken(stack.base);
      const lector = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${lectorToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({}),
      });
      assert.equal(lector.status, 403);
    } finally {
      await stack.close();
    }
  });

  it("rechaza payload malformado con 400", async () => {
    const stack = await startCheckStack({ catalog: emptyCatalog() });
    try {
      const badJson = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: "{nope",
      });
      assert.equal(badJson.status, 400);

      const nonArray = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ channelIds: "ch-1" }),
      });
      assert.equal(nonArray.status, 400);

      const emptyItem = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ channelIds: [""] }),
      });
      assert.equal(emptyItem.status, 400);

      const numberItem = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ channelIds: [123] }),
      });
      assert.equal(numberItem.status, 400);

      const badMode = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "deep" }),
      });
      assert.equal(badMode.status, 400);

      const duplicateRealChannels = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real", channelIds: [uuid(1), uuid(1)] }),
      });
      assert.equal(duplicateRealChannels.status, 400);
    } finally {
      await stack.close();
    }
  });

  it("deduplica silenciosamente channelIds repetidos en modo metadata (u omitido) y los rechaza con 400 en modo real", async () => {
    const c1 = makeHlsChannel(uuid(9001), "Canal Dedup", uuid(9101), "https://example.test/ok.m3u8");
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel],
      sources: [c1.source],
      events: [],
    };
    const hlsProbe: HlsProbeFn = async () => ({ status: "ok", latencyMs: 5, httpStatus: 200, reason: null });
    const stack = await startCheckStack({ catalog, hlsProbe });
    try {
      const omittedRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ channelIds: [uuid(9001), uuid(9001)] }),
      });
      assert.equal(omittedRes.status, 200);
      const omittedBody = await omittedRes.json() as CatalogCheckResponse;
      assert.equal(omittedBody.mode, "metadata");
      assert.equal(omittedBody.summary.totalChannels, 1);
      assert.equal(omittedBody.summary.checkedChannels, 1);
      assert.equal(omittedBody.channels[0]?.channelId, uuid(9001));

      const metadataRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "metadata", channelIds: [uuid(9001), uuid(9001)] }),
      });
      assert.equal(metadataRes.status, 200);
      const metadataBody = await metadataRes.json() as CatalogCheckResponse;
      assert.equal(metadataBody.mode, "metadata");
      assert.equal(metadataBody.summary.totalChannels, 1);
      assert.equal(metadataBody.channels[0]?.channelId, uuid(9001));

      const realRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real", channelIds: [uuid(9001), uuid(9001)] }),
      });
      assert.equal(realRes.status, 400);
    } finally {
      await stack.close();
    }
  });

  it("comprueba fuentes HLS (ok, timeout, unreachable) y filtra por channelIds", async () => {
    const c1 = makeHlsChannel(uuid(1), "Canal Ok", uuid(101), "https://example.test/ok.m3u8");
    const c2 = makeHlsChannel(uuid(2), "Canal Timeout", uuid(102), "https://example.test/slow.m3u8");
    const c3 = makeHlsChannel(uuid(3), "Canal Error", uuid(103), "https://example.test/down.m3u8");
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel, c2.channel, c3.channel],
      sources: [c1.source, c2.source, c3.source],
      events: [],
    };

    const hlsProbe: HlsProbeFn = async (url) => {
      if (url.includes("ok")) return { status: "ok", latencyMs: 12, httpStatus: 200, reason: null };
      if (url.includes("slow")) return { status: "timeout", latencyMs: 5000, httpStatus: null, reason: "Tiempo de espera agotado." };
      return { status: "unreachable", latencyMs: 40, httpStatus: 503, reason: "HTTP 503." };
    };

    const stack = await startCheckStack({ catalog, hlsProbe });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.totalChannels, 3);
      assert.equal(body.summary.checkedChannels, 3);
      assert.equal(body.summary.ok, 1);
      assert.equal(body.summary.timeout, 1);
      assert.equal(body.summary.unreachable, 1);
      assert.equal(body.summary.unsupported, 0);
      assert.equal(body.channels[0]?.status, "ok");
      assert.equal(body.channels[1]?.status, "timeout");
      assert.equal(body.channels[2]?.status, "unreachable");
      assert.equal(body.channels[2]?.sources[0]?.httpStatus, 503);

      const filteredRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ channelIds: [uuid(1)] }),
      });
      assert.equal(filteredRes.status, 200);
      const filtered = await filteredRes.json() as CatalogCheckResponse;
      assert.equal(filtered.summary.totalChannels, 1);
      assert.equal(filtered.channels[0]?.channelId, uuid(1));
    } finally {
      await stack.close();
    }
  });

  it("respeta concurrencia máxima de 4 y límites de 50 canales / 100 fuentes", async () => {
    const channels: Channel[] = [];
    const sources: Source[] = [];
    for (let i = 0; i < 60; i += 1) {
      const entry = makeHlsChannel(uuid(1000 + i), `Canal ${i}`, uuid(2000 + i), `https://example.test/${i}.m3u8`);
      channels.push(entry.channel);
      sources.push(entry.source);
    }
    const catalog: Catalog = { version: 1, channels, sources, events: [] };

    let active = 0;
    let maxActive = 0;
    const hlsProbe: HlsProbeFn = async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      return { status: "ok", latencyMs: 5, httpStatus: 200, reason: null };
    };

    const stack = await startCheckStack({ catalog, hlsProbe });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.totalChannels, 60);
      assert.equal(body.summary.checkedChannels, 50);
      assert.equal(body.summary.skippedChannels, 10);
      assert.equal(body.summary.checkedSources, 50);
      assert.equal(body.summary.ok, 50);
      assert.ok(maxActive <= 4, `concurrencia observada ${maxActive} > 4`);
    } finally {
      await stack.close();
    }
  });

  it("aplica tope de 100 fuentes cuando un canal tiene más de 100", async () => {
    const chId = uuid(3000);
    const ch: Channel = {
      id: chId,
      name: "Muchas fuentes",
      aliases: [],
      group: "General",
      broadcaster: null,
      sports: [],
    };
    const sources: Source[] = [];
    for (let i = 0; i < 110; i += 1) {
      sources.push({
        id: uuid(4000 + i),
        channelId: chId,
        acestreamId: "",
        kind: "hls",
        hlsUrl: `https://example.test/s${i}.m3u8`,
        quality: "HD",
        label: null,
        priority: i + 1,
        health: { checks: 0, ok: 0, lastOkAt: null },
      });
    }
    const catalog: Catalog = { version: 1, channels: [ch], sources, events: [] };
    const hlsProbe: HlsProbeFn = async () => ({ status: "ok", latencyMs: 1, httpStatus: 200, reason: null });
    const stack = await startCheckStack({ catalog, hlsProbe });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.totalSources, 110);
      assert.equal(body.summary.checkedSources, 100);
      assert.equal(body.summary.skippedSources, 10);
      assert.equal(body.summary.ok, 100);
    } finally {
      await stack.close();
    }
  });

  it("bloquea URLs privadas y loopback con la guarda SSRF real offline", async () => {
    const probe = createSafeHlsProbe({
      resolver: async (host) => {
        if (host === "privado.example.test") return [{ address: "10.0.0.5", family: 4 }];
        return [{ address: "127.0.0.1", family: 4 }];
      },
      transport: async () => {
        throw new Error("no debe conectar a IP bloqueada");
      },
    });

    const loopbackRes = await probe("http://127.0.0.1:8080/live.m3u8", { timeoutMs: 2_000 });
    assert.equal(loopbackRes.status, "unreachable");
    assert.ok(loopbackRes.reason?.toLowerCase().includes("no permitida"));

    const privateRes = await probe("https://privado.example.test/live.m3u8", { timeoutMs: 2_000 });
    assert.equal(privateRes.status, "unreachable");
    assert.ok(privateRes.reason?.toLowerCase().includes("bloqueada"));

    const metadataRes = await probe("http://169.254.169.254/latest/meta-data/", { timeoutMs: 2_000 });
    assert.equal(metadataRes.status, "unreachable");
    assert.ok(metadataRes.reason?.toLowerCase().includes("no permitida"));
  });

  it("comprueba fuentes AceStream sin abrir ni filtrar sesiones P2P", async () => {
    const valid = makeAceChannel(uuid(5001), "Ace Valido", uuid(5101), ace("a"));
    const invalid = makeAceChannel(uuid(5002), "Ace Invalido", uuid(5102), "not-a-hash");
    const catalog: Catalog = {
      version: 1,
      channels: [valid.channel, invalid.channel],
      sources: [valid.source, invalid.source],
      events: [],
    };
    const stack = await startCheckStack({ catalog, inMemoryCatalog: true });
    try {
      const before = stack.mock.snapshot();
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.channels[0]?.status, "ok");
      assert.equal(body.channels[1]?.status, "unsupported");

      const after = stack.mock.snapshot();
      assert.equal(after.active.length, before.active.length);
      assert.equal(after.opens.length, before.opens.length);

      const statsRes = await fetch(`${stack.base}/v1/stats`, { headers: headers() });
      const statsBody = await statsRes.json() as { activeSessions: number };
      assert.equal(statsBody.activeSessions, 0);
    } finally {
      await stack.close();
    }
  });

  it("devuelve 409 si ya hay una comprobación en curso", async () => {
    const c1 = makeHlsChannel(uuid(6001), "Canal Lento", uuid(6101), "https://example.test/slow.m3u8");
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel],
      sources: [c1.source],
      events: [],
    };

    const gate = deferred<void>();
    const started = deferred<void>();
    const hlsProbe: HlsProbeFn = async () => {
      started.resolve();
      await gate.promise;
      return { status: "ok", latencyMs: 5, httpStatus: 200, reason: null };
    };

    const stack = await startCheckStack({ catalog, hlsProbe });
    try {
      const first = fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      await started.promise;

      const second = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({}),
      });
      assert.equal(second.status, 409);

      gate.resolve();
      const firstRes = await first;
      assert.equal(firstRes.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("mode real abre, comprueba #EXTM3U y para siempre en el motor sin filtrar URLs internas ni mutar el catálogo", async () => {
    const c1 = makeAceChannel(uuid(7001), "Ace Real 1", uuid(7101), ace("a"));
    const c2 = makeAceChannel(uuid(7002), "Ace Real 2", uuid(7102), ace("b"));
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel, c2.channel],
      sources: [c1.source, c2.source],
      events: [],
    };

    const stack = await startCheckStack({ catalog });
    try {
      const beforeCatalogRes = await fetch(`${stack.base}/v1/catalog`, { headers: headers() });
      const beforeCatalog = await beforeCatalogRes.json() as Catalog;

      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.mode, "real");
      assert.equal(body.summary.ok, 2);
      assert.equal(body.channels[0]?.status, "ok");
      assert.equal(body.channels[0]?.sources[0]?.httpStatus, 200);
      assert.equal(body.channels[1]?.status, "ok");

      const snap = stack.mock.snapshot();
      assert.equal(snap.opens.length, 2);
      assert.ok(snap.opens.every((o) => o.useApiStop));
      assert.equal(snap.stops.length, 2);
      assert.equal(snap.active.length, 0);

      const serialized = JSON.stringify(body);
      assert.ok(!serialized.includes(stack.mock.url), "no debe filtrar URL del motor");
      assert.ok(!serialized.includes("/ace/"), "no debe filtrar rutas /ace/");
      assert.ok(!serialized.includes("127.0.0.1"), "no debe filtrar loopback del motor");

      const afterCatalogRes = await fetch(`${stack.base}/v1/catalog`, { headers: headers() });
      const afterCatalog = await afterCatalogRes.json() as Catalog;
      assert.deepEqual(afterCatalog, beforeCatalog);
    } finally {
      await stack.close();
    }
  });

  it("mode real ejecuta AceStream en serie (concurrencia 1) aunque el cliente pida concurrencia mayor", async () => {
    const c1 = makeAceChannel(uuid(7201), "Serie 1", uuid(7301), ace("1"));
    const c2 = makeAceChannel(uuid(7202), "Serie 2", uuid(7302), ace("2"));
    const c3 = makeAceChannel(uuid(7203), "Serie 3", uuid(7303), ace("3"));
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel, c2.channel, c3.channel],
      sources: [c1.source, c2.source, c3.source],
      events: [],
    };

    let activeOpens = 0;
    let maxActiveOpens = 0;
    const stopped: string[] = [];
    const fakeEngine: Engine = {
      async open(aceId) {
        activeOpens += 1;
        maxActiveOpens = Math.max(maxActiveOpens, activeOpens);
        await new Promise((r) => setTimeout(r, 10));
        return {
          aceId,
          infohash: aceId,
          playbackPath: `/ace/m/${aceId}/tok.m3u8`,
          commandPath: `/ace/cmd/${aceId}/tok`,
          statPath: null,
        };
      },
      async fetch() {
        await new Promise((r) => setTimeout(r, 10));
        return {
          status: 200,
          contentType: "application/vnd.apple.mpegurl",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => "#EXTM3U\n#EXT-X-VERSION:3\n",
          stream: null,
        };
      },
      async stop(handle) {
        stopped.push(handle.aceId);
        activeOpens -= 1;
      },
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async probe() {
        return { ok: true, version: "fake-1" };
      },
    };

    const stack = await startCheckStack({
      catalog,
      engine: fakeEngine,
      concurrency: 4,
    });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real", concurrency: 8 }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.ok, 3);
      assert.equal(maxActiveOpens, 1, `concurrencia real observada ${maxActiveOpens} !== 1`);
      assert.equal(stopped.length, 3);
      assert.equal(activeOpens, 0);
    } finally {
      await stack.close();
    }
  });

  it("createRealAceStreamProbe garantiza engine.stop en finally en 503, manifiesto invalido, timeout y error de stop sin filtrar URLs", async () => {
    const engineState = { ok: true, version: "test" };

    // 1) HTTP 503 on fetch + stop throws (cleanup failure logged, does not mask 503)
    const stopped503: string[] = [];
    const engine503: Engine = {
      async open(aceId): Promise<PlaybackHandle> {
        return {
          aceId,
          infohash: aceId,
          playbackPath: `/ace/m/${aceId}/tok.m3u8`,
          commandPath: `/ace/cmd/${aceId}/tok`,
          statPath: null,
        };
      },
      async fetch() {
        return {
          status: 503,
          contentType: "text/plain",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => "unavailable",
          stream: null,
        };
      },
      async stop(handle) {
        stopped503.push(handle.aceId);
        throw new HttpError(502, "fallo al parar");
      },
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async probe() {
        return engineState;
      },
    };
    const probe503 = createRealAceStreamProbe(engine503);
    const res503 = await probe503(ace("c"), { timeoutMs: 2_000, engineState });
    assert.equal(res503.status, "unreachable");
    assert.equal(res503.httpStatus, 503);
    assert.deepEqual(stopped503, [ace("c")]);

    // 2) HTTP 200 without #EXTM3U
    const stoppedBadM3u: string[] = [];
    const engineBadM3u: Engine = {
      ...engine503,
      async fetch() {
        return {
          status: 200,
          contentType: "text/plain",
          contentLength: null,
          contentRange: null,
          acceptRanges: null,
          text: async () => "buscando peers",
          stream: null,
        };
      },
      async stop(handle) {
        stoppedBadM3u.push(handle.aceId);
      },
    };
    const resBadM3u = await createRealAceStreamProbe(engineBadM3u)(ace("d"), { timeoutMs: 2_000, engineState });
    assert.equal(resBadM3u.status, "unreachable");
    assert.equal(resBadM3u.httpStatus, 200);
    assert.deepEqual(stoppedBadM3u, [ace("d")]);

    // 3) Timeout during fetch guarantees stop in finally
    const stoppedTimeout: string[] = [];
    const engineTimeout: Engine = {
      ...engine503,
      async fetch(_path, { signal }) {
        return await new Promise((_, reject) => {
          signal?.addEventListener("abort", () => reject(new HttpError(499, "cancelada")), { once: true });
        });
      },
      async stop(handle) {
        stoppedTimeout.push(handle.aceId);
      },
    };
    const resTimeout = await createRealAceStreamProbe(engineTimeout)(ace("e"), { timeoutMs: 30, engineState });
    assert.equal(resTimeout.status, "timeout");
    assert.equal(resTimeout.httpStatus, null);
    assert.deepEqual(stoppedTimeout, [ace("e")]);

    // 4) Error message containing internal URL is sanitized and never leaked
    const engineLeak: Engine = {
      ...engine503,
      async open() {
        throw new HttpError(502, "Error conectando a http://127.0.0.1:6878/ace/manifest.m3u8");
      },
    };
    const resLeak = await createRealAceStreamProbe(engineLeak)(ace("f"), { timeoutMs: 2_000, engineState });
    assert.equal(resLeak.status, "unreachable");
    assert.ok(!resLeak.reason?.includes("127.0.0.1"));
    assert.ok(!resLeak.reason?.includes("/ace/"));
    assert.ok(!resLeak.reason?.includes("http://"));
  });

  it("rechaza mode real con 409 catalog_check_playback_active si hay sesiones activas y permite metadata", async () => {
    const c1 = makeAceChannel(uuid(7401), "Canal Activo", uuid(7501), ace("a"));
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel],
      sources: [c1.source],
      events: [],
    };
    const stack = await startCheckStack({ catalog });
    try {
      const openRes = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("a") }),
      });
      assert.equal(openRes.status, 201);
      const session = await openRes.json() as { sessionId: string; playbackId: string };

      const realRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(realRes.status, 409);
      const realErr = await realRes.json() as { code?: string };
      assert.equal(realErr.code, "catalog_check_playback_active");

      // Metadata mode still works while playback is active
      const metaRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "metadata" }),
      });
      assert.equal(metaRes.status, 200);

      // Releasing the playback session allows real mode (409 did not consume rate limit)
      const releaseRes = await fetch(
        `${stack.base}/v1/sessions/${session.sessionId}/viewers/${session.playbackId}`,
        { method: "DELETE", headers: headers() },
      );
      assert.equal(releaseRes.status, 200);

      const realAfterRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(realAfterRes.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("aplica rate limit por dispositivo en mode real y permite volver tras la ventana", async () => {
    const c1 = makeAceChannel(uuid(7601), "Rate Canal", uuid(7701), ace("a"));
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel],
      sources: [c1.source],
      events: [],
    };
    const stack = await startCheckStack({
      catalog,
      realCatalogCheckRateLimit: 1,
      realCatalogCheckRateWindowMs: 30_000,
    });
    try {
      const first = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(first.status, 200);

      const second = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(second.status, 429);
      assert.ok(Number(second.headers.get("retry-after")) >= 1);
      const rateErr = await second.json() as { code?: string };
      assert.equal(rateErr.code, "catalog_check_real_rate_limit");

      // Metadata mode is unaffected by real rate limit
      const meta = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "metadata" }),
      });
      assert.equal(meta.status, 200);

      // Advance clock past rate limit window
      stack.clock.advance(30_000);
      const third = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(third.status, 200);
    } finally {
      await stack.close();
    }
  });

  it("aplica tope de 20 fuentes en mode real y deduplica hashes repetidos", async () => {
    const channels: Channel[] = [];
    const sources: Source[] = [];
    for (let i = 0; i < 25; i += 1) {
      const hex = (0x20 + i).toString(16).padStart(2, "0");
      const hash = hex.repeat(20);
      const entry = makeAceChannel(uuid(8000 + i), `Real ${i}`, uuid(8100 + i), hash);
      channels.push(entry.channel);
      sources.push(entry.source);
    }
    const catalog: Catalog = { version: 1, channels, sources, events: [] };

    const stack = await startCheckStack({ catalog });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.totalSources, 25);
      assert.equal(body.summary.checkedSources, MAX_REAL_CATALOG_CHECK_SOURCES);
      assert.equal(body.summary.skippedSources, 5);
      assert.equal(body.summary.ok, MAX_REAL_CATALOG_CHECK_SOURCES);
      assert.equal(stack.mock.snapshot().active.length, 0);
    } finally {
      await stack.close();
    }

    // Duplicate AceStream hash across two sources only opens once
    const dup1 = makeAceChannel(uuid(8201), "Dup 1", uuid(8301), ace("7"));
    const dup2 = makeAceChannel(uuid(8202), "Dup 2", uuid(8302), ace("7"));
    const dupStack = await startCheckStack({
      catalog: {
        version: 1,
        channels: [dup1.channel, dup2.channel],
        sources: [dup1.source, dup2.source],
        events: [],
      },
    });
    try {
      const res = await fetch(`${dupStack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(body.summary.ok, 2);
      assert.equal(dupStack.mock.snapshot().opens.length, 1);
      assert.equal(dupStack.mock.snapshot().stops.length, 1);
      assert.equal(dupStack.mock.snapshot().active.length, 0);
    } finally {
      await dupStack.close();
    }
  });

  it("respeta el timeout total de operación en mode real", async () => {
    const c1 = makeAceChannel(uuid(8401), "T1", uuid(8501), ace("1"));
    const c2 = makeAceChannel(uuid(8402), "T2", uuid(8502), ace("2"));
    const catalog: Catalog = {
      version: 1,
      channels: [c1.channel, c2.channel],
      sources: [c1.source, c2.source],
      events: [],
    };
    let probeCalls = 0;
    const stack = await startCheckStack({
      catalog,
      realTotalTimeoutMs: 40,
      realSourceTimeoutMs: 1_000,
      realAcestreamProbe: async () => {
        probeCalls += 1;
        await new Promise((r) => setTimeout(r, 50));
        return { status: "ok", latencyMs: 50, httpStatus: 200, reason: null };
      },
    });
    try {
      const res = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(res.status, 200);
      const body = await res.json() as CatalogCheckResponse;
      assert.equal(probeCalls, 1);
      assert.equal(body.channels[0]?.status, "ok");
      assert.equal(body.channels[1]?.status, "timeout");
    } finally {
      await stack.close();
    }
  });

  it("D4: modo real reordena establemente B, D, F, A, C, E sin eliminar fuentes, respeta persistencia atómica y cambios concurrentes", async () => {
    const chId = uuid(9000);
    const channel: Channel = {
      id: chId,
      name: "Canal Mixto",
      aliases: [],
      group: "Deportes",
      broadcaster: null,
      sports: ["football"],
    };
    const mk = (idx: number, label: string, hexChar: string): Source => ({
      id: uuid(9100 + idx),
      channelId: chId,
      acestreamId: ace(hexChar),
      kind: "acestream",
      quality: "FHD",
      label,
      priority: idx,
      health: { checks: 1, ok: 0, lastOkAt: null },
    });
    const srcA = mk(0, "A", "a"); // HTTP 503
    const srcB = mk(1, "B", "b"); // 200 + #EXTM3U
    const srcC = mk(2, "C", "c"); // Timeout
    const srcD = mk(3, "D", "d"); // 200 + #EXTM3U
    const srcE = mk(4, "E", "e"); // 200 + invalid body
    const srcF = mk(5, "F", "f"); // 200 + #EXTM3U

    const catalog: Catalog = {
      version: 1,
      channels: [channel],
      sources: [srcA, srcB, srcC, srcD, srcE, srcF],
      events: [],
    };

    const probeGate = deferred<void>();
    const probeStarted = deferred<void>();
    let releaseOnFirstCall = false;

    const outcomes = new Map<string, { status: "ok" | "unreachable" | "timeout"; httpStatus: number | null; reason: string | null }>([
      [srcA.acestreamId, { status: "unreachable", httpStatus: 503, reason: "HTTP 503." }],
      [srcB.acestreamId, { status: "ok", httpStatus: 200, reason: null }],
      [srcC.acestreamId, { status: "timeout", httpStatus: null, reason: "Tiempo de espera agotado." }],
      [srcD.acestreamId, { status: "ok", httpStatus: 200, reason: null }],
      [srcE.acestreamId, { status: "unreachable", httpStatus: 200, reason: "El manifiesto HLS no es válido (#EXTM3U ausente)." }],
      [srcF.acestreamId, { status: "ok", httpStatus: 200, reason: null }],
    ]);

    const stack = await startCheckStack({
      catalog,
      realCatalogCheckRateLimit: 10,
      realAcestreamProbe: async (aceId) => {
        if (releaseOnFirstCall && aceId === srcA.acestreamId) {
          probeStarted.resolve();
          await probeGate.promise;
        }
        const out = outcomes.get(aceId)!;
        return { ...out, latencyMs: 5 };
      },
    });

    try {
      // 1. Modo metadata no altera el orden ni añade reordered
      const metaRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "metadata" }),
      });
      assert.equal(metaRes.status, 200);
      const metaBody = await metaRes.json() as CatalogCheckResponse;
      assert.equal(metaBody.reordered, undefined);
      assert.deepEqual(
        metaBody.channels[0]?.sources.map((s) => s.sourceId),
        [srcA.id, srcB.id, srcC.id, srcD.id, srcE.id, srcF.id],
      );

      // 2. Modo real con modificación concurrente durante el vuelo (añadir fuente G)
      releaseOnFirstCall = true;
      const realPromise = fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      await probeStarted.promise;

      const addGRes = await fetch(`${stack.base}/v1/channels/${chId}/sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ acestreamId: ace("9"), label: "G", quality: "HD" }),
      });
      assert.equal(addGRes.status, 201);
      const addedG = (await addGRes.json() as { source: Source }).source;

      probeGate.resolve();
      const realRes = await realPromise;
      assert.equal(realRes.status, 200);
      const realBody = await realRes.json() as CatalogCheckResponse;
      assert.equal(realBody.mode, "real");
      assert.equal(realBody.reordered, true);
      // sources contiene solo las 6 fuentes efectivamente comprobadas (sin inventar resultado para G)
      assert.deepEqual(
        realBody.channels[0]?.sources.map((s) => s.sourceId),
        [srcB.id, srcD.id, srcF.id, srcA.id, srcC.id, srcE.id],
      );
      // finalSourceIds refleja el orden final completo incluyendo G, en paridad 1:1 con GET /v1/catalog
      assert.deepEqual(
        realBody.channels[0]?.finalSourceIds,
        [srcB.id, srcD.id, srcF.id, srcA.id, srcC.id, srcE.id, addedG.id],
      );

      const afterRes = await fetch(`${stack.base}/v1/catalog`, { headers: headers() });
      const afterCatalog = await afterRes.json() as Catalog;
      assert.equal(afterCatalog.sources.length, 7);
      assert.deepEqual(
        afterCatalog.sources.map((s) => s.id),
        [srcB.id, srcD.id, srcF.id, srcA.id, srcC.id, srcE.id, addedG.id],
      );
      assert.deepEqual(realBody.channels[0]?.finalSourceIds, afterCatalog.sources.map((s) => s.id));
      // Todos los IDs y metadatos originales se conservan intactos
      const byId = new Map(afterCatalog.sources.map((s) => [s.id, s]));
      assert.equal(byId.get(srcB.id)?.label, "B");
      assert.equal(byId.get(srcE.id)?.label, "E");
      assert.equal(byId.get(addedG.id)?.label, "G");
      assert.equal(byId.get(srcA.id)?.acestreamId, srcA.acestreamId);

      // 3. Segunda ejecución real con G también fallando es estable y no marca reordered
      outcomes.set(addedG.acestreamId, { status: "unreachable", httpStatus: 500, reason: "HTTP 500." });
      releaseOnFirstCall = false;
      const secondRes = await fetch(`${stack.base}/v1/catalog/check`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ mode: "real" }),
      });
      assert.equal(secondRes.status, 200);
      const secondBody = await secondRes.json() as CatalogCheckResponse;
      assert.equal(secondBody.reordered, false);
      assert.deepEqual(
        secondBody.channels[0]?.sources.map((s) => s.sourceId),
        [srcB.id, srcD.id, srcF.id, srcA.id, srcC.id, srcE.id, addedG.id],
      );
    } finally {
      await stack.close();
    }
  });

  it("D4: createSafeHlsProbe con requireManifest=true rechaza HTTP 200 sin #EXTM3U y HTTP 201", async () => {
    const resolver = async () => [{ address: "93.184.216.34", family: 4 as const }];
    const makeTransport = (status: number, body: string) => async () => ({
      status,
      headers: { "content-type": "text/plain" },
      body: Readable.from([Buffer.from(body, "utf8")]),
    });

    const invalid200 = await createSafeHlsProbe({
      requireManifest: true,
      resolver,
      transport: makeTransport(200, "<html>error page</html>"),
    })("https://example.test/bad.m3u8", { timeoutMs: 2_000 });
    assert.equal(invalid200.status, "unreachable");
    assert.equal(invalid200.httpStatus, 200);
    assert.ok(invalid200.reason?.includes("#EXTM3U"));

    const status201 = await createSafeHlsProbe({
      requireManifest: true,
      resolver,
      transport: makeTransport(201, "#EXTM3U\n"),
    })("https://example.test/201.m3u8", { timeoutMs: 2_000 });
    assert.equal(status201.status, "unreachable");
    assert.equal(status201.httpStatus, 201);

    const valid200 = await createSafeHlsProbe({
      requireManifest: true,
      resolver,
      transport: makeTransport(200, "#EXTM3U\n#EXT-X-VERSION:3\n"),
    })("https://example.test/ok.m3u8", { timeoutMs: 2_000 });
    assert.equal(valid200.status, "ok");
    assert.equal(valid200.httpStatus, 200);
  });

  it("D4: inyectar options.hlsProbe no omite la validación estricta de manifiesto en mode real", async () => {
    const chId = uuid(9300);
    const sBad = {
      id: uuid(9301),
      channelId: chId,
      acestreamId: "",
      kind: "hls" as const,
      hlsUrl: "https://example.test/html-200.m3u8",
      quality: "HD" as const,
      label: "HTML 200",
      priority: 0,
      health: { checks: 0, ok: 0, lastOkAt: null },
    };
    const sGood = {
      id: uuid(9302),
      channelId: chId,
      acestreamId: "",
      kind: "hls" as const,
      hlsUrl: "https://example.test/real-ok.m3u8",
      quality: "HD" as const,
      label: "Real OK",
      priority: 1,
      health: { checks: 0, ok: 0, lastOkAt: null },
    };
    let catalog: Catalog = {
      version: 1,
      channels: [{ id: chId, name: "Canal HLS", aliases: [], group: "G", broadcaster: null, sports: [] }],
      sources: [sBad, sGood],
      events: [],
    };
    let permissiveProbeCalled = 0;

    const checker = createCatalogChecker({
      readCatalog: async () => catalog,
      mutateCatalog: async (fn) => {
        const res = fn(catalog);
        catalog = res.catalog;
        return res.value;
      },
      clock: manualClock(Date.UTC(2026, 11, 27, 13, 0, 0)),
      engineProbe: async () => ({ ok: true, version: "test" }),
      realAcestreamProbe: async () => ({ status: "unsupported", latencyMs: 0, httpStatus: null, reason: "no usado" }),
      // Un probe permisivo inyectado para metadata no debe afectar a mode real
      hlsProbe: async () => {
        permissiveProbeCalled += 1;
        return { status: "ok", latencyMs: 1, httpStatus: 200, reason: null };
      },
      resolver: async () => [{ address: "93.184.216.34", family: 4 as const }],
      transport: async ({ url }) => ({
        status: 200,
        headers: { "content-type": "application/vnd.apple.mpegurl" },
        body: Readable.from([
          Buffer.from(
            url.pathname.includes("html-200") ? "<html>not a playlist</html>" : "#EXTM3U\n",
            "utf8",
          ),
        ]),
      }),
    });

    const result = await checker.check({ mode: "real" });
    assert.equal(permissiveProbeCalled, 0);
    assert.equal(result.reordered, true);
    assert.deepEqual(result.channels[0]?.finalSourceIds, [sGood.id, sBad.id]);
    assert.deepEqual(result.channels[0]?.sources.map((s) => s.status), ["ok", "unreachable"]);
    assert.deepEqual(catalog.sources.map((s) => s.id), [sGood.id, sBad.id]);
  });

  it("D4: si falla la persistencia al reordenar, el error se propaga y el catálogo en disco queda intacto", async () => {
    const chId = uuid(9200);
    const sFail = {
      id: uuid(9201),
      channelId: chId,
      acestreamId: ace("a"),
      kind: "acestream" as const,
      quality: "HD" as const,
      label: "Fail",
      priority: 0,
      health: { checks: 0, ok: 0, lastOkAt: null },
    };
    const sOk = {
      id: uuid(9202),
      channelId: chId,
      acestreamId: ace("b"),
      kind: "acestream" as const,
      quality: "HD" as const,
      label: "Ok",
      priority: 1,
      health: { checks: 0, ok: 0, lastOkAt: null },
    };
    const catalog: Catalog = {
      version: 1,
      channels: [{ id: chId, name: "Canal Persist", aliases: [], group: "G", broadcaster: null, sports: [] }],
      sources: [sFail, sOk],
      events: [],
    };
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-persist-fail-"));
    const catalogPath = path.join(dir, "catalog.json");
    const serialized = JSON.stringify(catalog);
    await writeFile(catalogPath, serialized, "utf8");

    const checker = createCatalogChecker({
      readCatalog: async () => catalog,
      mutateCatalog: async () => {
        throw new Error("disk full");
      },
      clock: manualClock(Date.UTC(2026, 11, 27, 13, 0, 0)),
      engineProbe: async () => ({ ok: true, version: "test" }),
      realAcestreamProbe: async (aceId) => (
        aceId === sOk.acestreamId
          ? { status: "ok", latencyMs: 5, httpStatus: 200, reason: null }
          : { status: "unreachable", latencyMs: 5, httpStatus: 503, reason: "HTTP 503." }
      ),
    });

    try {
      await assert.rejects(() => checker.check({ mode: "real" }), /disk full/);
      assert.equal(checker.isRunning(), false);
      assert.equal(await readFile(catalogPath, "utf8"), serialized);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
