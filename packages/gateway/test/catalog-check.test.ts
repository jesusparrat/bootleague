import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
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
  createSafeHlsProbe,
  type HlsProbeFn,
} from "../src/catalogCheck.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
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
  hlsProbe?: HlsProbeFn;
  concurrency?: number;
  maxChannels?: number;
  maxSources?: number;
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
    catalogCheckerOptions: {
      hlsProbe: opts.hlsProbe,
      concurrency: opts.concurrency,
      maxChannels: opts.maxChannels,
      maxSources: opts.maxSources,
    },
    ...(opts.engineProbe || opts.inMemoryCatalog
      ? {
          catalogChecker: createCatalogChecker({
            readCatalog: async () => opts.catalog,
            clock,
            engineProbe: opts.engineProbe ?? (async () => ({ ok: true, version: "test" })),
            hlsProbe: opts.hlsProbe,
            concurrency: opts.concurrency,
            maxChannels: opts.maxChannels,
            maxSources: opts.maxSources,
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
});
