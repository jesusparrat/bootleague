import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, it } from "node:test";
import {
  emptyCatalog,
  type Catalog,
  type ListM3uSourcesResponse,
  type M3uSourceResponse,
  type RefreshM3uSourceResponse,
} from "@bootleague/domain";
import { startMock } from "../../mock-engine/src/server.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import { HttpError } from "../src/errors.ts";
import { createM3uSourcesManager, type M3uSourceFetcher } from "../src/m3uSourcesManager.ts";
import { createM3uSourcesStore } from "../src/m3uSourcesStore.ts";
import { SafeFetchError, type SafeFetchTransport } from "../src/safeFetch.ts";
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

function makeSerializedCatalog() {
  let catalog: Catalog = emptyCatalog();
  let queue: Promise<void> = Promise.resolve();
  return {
    get: () => catalog,
    mutate<T>(fn: (current: Catalog) => { catalog: Catalog; value: T }): Promise<T> {
      const next = queue.then(() => {
        const res = fn(catalog);
        catalog = res.catalog;
        return res.value;
      });
      queue = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}

async function startCustomStack(fetcher: M3uSourceFetcher) {
  const clock = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
  const mock = await startMock();
  const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-"));
  const catalogPath = path.join(dir, "catalog.json");
  const m3uSourcesPath = path.join(dir, "m3u-sources.json");
  const authDbPath = path.join(dir, "auth.db");
  const config = loadConfig({
    BOOTLEAGUE_TOKEN: TOKEN,
    ACE_BASE: mock.url,
    CATALOG_PATH: catalogPath,
    M3U_SOURCES_PATH: m3uSourcesPath,
    BOOTLEAGUE_AUTH_DB: authDbPath,
    NODE_ENV: "test",
  }, clock);
  const server = createApp(config, {
    m3uSourceFetcher: fetcher,
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    clock,
    base: `http://127.0.0.1:${port}`,
    dir,
    catalogPath,
    m3uSourcesPath,
    async close() {
      await server.shutdown();
      await mock.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

describe("m3uSourcesStore persistencia atómica", () => {
  it("crea copia .bak y recupera si el archivo principal está corrupto", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-store-"));
    const filePath = path.join(dir, "m3u-sources.json");
    try {
      const store = createM3uSourcesStore(filePath);
      await store.change((sources) => ({
        sources: [
          ...sources,
          {
            id: "11111111-1111-4111-8111-111111111111",
            name: "Lista Uno",
            url: "https://lists.example.test/one.m3u",
            groups: ["Deportes"],
            refreshIntervalMinutes: 60,
            lastRefreshedAt: null,
            lastStatus: "never",
            lastError: null,
            lastAddedChannels: 0,
            lastAddedSources: 0,
            lastSkipped: 0,
            createdAt: "2026-12-27T12:00:00.000Z",
            updatedAt: "2026-12-27T12:00:00.000Z",
          },
        ],
        value: undefined,
      }));
      await store.change((sources) => ({
        sources: sources.map((s) => ({ ...s, name: "Lista Uno Editada" })),
        value: undefined,
      }));

      // El archivo .bak tiene la versión válida anterior.
      const bakText = await readFile(`${filePath}.bak`, "utf8");
      assert.match(bakText, /Lista Uno/);

      // Corrompemos el archivo principal.
      await writeFile(filePath, "{corrupt json");
      const recovered = await store.read();
      assert.equal(recovered.length, 1);
      assert.equal(recovered[0]?.name, "Lista Uno");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("endpoints /v1/m3u-sources", () => {
  it("crea, actualiza, refresca con dedup/filtro, maneja errores y borra fuentes", async () => {
    const ID_A = ace("a");
    const ID_B = ace("b");
    const ID_C = ace("c");
    let fetchCount = 0;
    let shouldFail = false;

    const playlist = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Deportes",Canal A',
      `acestream://${ID_A}`,
      '#EXTINF:-1 group-title="Deportes",Canal B',
      `http://engine.example.test:6878/ace/getstream?id=${ID_B.toUpperCase()}`,
      '#EXTINF:-1 group-title="Deportes",Canal B Duplicado',
      `acestream://${ID_B}`,
      '#EXTINF:-1 group-title="Cine",Canal C',
      `acestream://${ID_C}`,
    ].join("\n");

    const stack = await startCustomStack(async () => {
      fetchCount += 1;
      if (shouldFail) {
        throw new SafeFetchError("http_error", "El servidor remoto respondió con estado HTTP 503.", 503);
      }
      return {
        url: "https://lists.example.test/sample.m3u",
        status: 200,
        headers: {},
        body: playlist,
        bytes: Buffer.byteLength(playlist),
      };
    });

    try {
      // Rechaza URLs sin https y con credenciales
      const badHttp = await fetch(`${stack.base}/v1/m3u-sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Mala", url: "http://lists.example.test/list.m3u" }),
      });
      assert.equal(badHttp.status, 400);

      const badCreds = await fetch(`${stack.base}/v1/m3u-sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Creds", url: "https://user:pass@lists.example.test/list.m3u" }),
      });
      assert.equal(badCreds.status, 400);

      const badInterval = await fetch(`${stack.base}/v1/m3u-sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "Rápida",
          url: "https://lists.example.test/list.m3u",
          refreshIntervalMinutes: 5,
        }),
      });
      assert.equal(badInterval.status, 400);

      // Crear fuente válida
      const createdRes = await fetch(`${stack.base}/v1/m3u-sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "Lista Principal",
          url: "https://lists.example.test/sample.m3u",
          groups: ["  deportes "],
          refreshIntervalMinutes: 30,
        }),
      });
      assert.equal(createdRes.status, 201);
      const created = await createdRes.json() as M3uSourceResponse;
      const sourceId = created.source.id;
      assert.equal(created.source.name, "Lista Principal");
      assert.deepEqual(created.source.groups, ["deportes"]);
      assert.equal(created.source.lastStatus, "never");

      // Primer refresco: importa A y B, omite B duplicado y C (grupo Cine)
      const refresh1Res = await fetch(`${stack.base}/v1/m3u-sources/${sourceId}/refresh`, {
        method: "POST",
        headers: headers(),
      });
      assert.equal(refresh1Res.status, 200);
      const refresh1 = await refresh1Res.json() as RefreshM3uSourceResponse;
      assert.equal(refresh1.addedChannels, 2);
      assert.equal(refresh1.addedSources, 2);
      assert.equal(refresh1.skipped, 2);
      assert.equal(refresh1.source.lastStatus, "ok");
      assert.equal(refresh1.source.lastError, null);
      assert.equal(fetchCount, 1);

      // Refresco programado con el reloj manual: no duplica
      await stack.clock.advance(30 * 60_000);
      assert.equal(fetchCount, 2);
      const listAfterTick = await (await fetch(`${stack.base}/v1/m3u-sources`, { headers: headers() })).json() as ListM3uSourcesResponse;
      assert.equal(listAfterTick.sources[0]?.lastAddedChannels, 0);
      assert.equal(listAfterTick.sources[0]?.lastAddedSources, 0);
      assert.equal(listAfterTick.sources[0]?.lastSkipped, 4);

      // Fallo de descarga registrado sin tirar el servidor
      shouldFail = true;
      const failRes = await fetch(`${stack.base}/v1/m3u-sources/${sourceId}/refresh`, {
        method: "POST",
        headers: headers(),
      });
      assert.equal(failRes.status, 502);
      const listAfterFail = await (await fetch(`${stack.base}/v1/m3u-sources`, { headers: headers() })).json() as ListM3uSourcesResponse;
      assert.equal(listAfterFail.sources[0]?.lastStatus, "error");
      assert.match(listAfterFail.sources[0]?.lastError ?? "", /503/);

      // Actualizar fuente quitando filtro y desactivando refresco automático
      const updatedRes = await fetch(`${stack.base}/v1/m3u-sources/${sourceId}`, {
        method: "PUT",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "Lista Completa",
          url: "https://lists.example.test/sample.m3u",
          groups: [],
          refreshIntervalMinutes: null,
        }),
      });
      assert.equal(updatedRes.status, 200);
      const updated = await updatedRes.json() as M3uSourceResponse;
      assert.equal(updated.source.name, "Lista Completa");
      assert.equal(updated.source.refreshIntervalMinutes, null);

      // Al avanzar el reloj ya no debe refrescar automáticamente
      const fetchesBefore = fetchCount;
      await stack.clock.advance(60 * 60_000);
      assert.equal(fetchCount, fetchesBefore);

      // Borrar fuente
      const delRes = await fetch(`${stack.base}/v1/m3u-sources/${sourceId}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(delRes.status, 200);
      const finalList = await (await fetch(`${stack.base}/v1/m3u-sources`, { headers: headers() })).json() as ListM3uSourcesResponse;
      assert.equal(finalList.sources.length, 0);
    } finally {
      await stack.close();
    }
  });

  it("restringe /v1/m3u-sources a admin (lector recibe 403) y permite groups en /v1/import/m3u", async () => {
    const stack = await startCustomStack(async () => {
      throw new Error("no debería llamarse");
    });
    try {
      // Emitir código de emparejamiento y canjear como lector
      const pairRes = await fetch(`${stack.base}/v1/pairing`, {
        method: "POST",
        headers: headers(),
      });
      assert.equal(pairRes.status, 201);
      const { code } = await pairRes.json() as { code: string };

      const redeemRes = await fetch(`${stack.base}/v1/pairing/redeem`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code, name: "Lector Test" }),
      });
      assert.equal(redeemRes.status, 201);
      const { token: lectorToken } = await redeemRes.json() as { token: string };
      const lectorHeaders = { authorization: `Bearer ${lectorToken}`, "content-type": "application/json" };

      assert.equal((await fetch(`${stack.base}/v1/m3u-sources`, { headers: lectorHeaders })).status, 403);
      assert.equal((await fetch(`${stack.base}/v1/m3u-sources`, {
        method: "POST",
        headers: lectorHeaders,
        body: JSON.stringify({ name: "X", url: "https://lists.example.test/x.m3u" }),
      })).status, 403);

      // Admin puede filtrar por grupos en POST /v1/import/m3u
      const text = [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",Canal Uno',
        `acestream://${ace("a")}`,
        '#EXTINF:-1 group-title="Cine",Canal Dos',
        `acestream://${ace("b")}`,
      ].join("\n");
      const impRes = await fetch(`${stack.base}/v1/import/m3u`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ text, groups: ["deportes"] }),
      });
      assert.equal(impRes.status, 200);
      const imp = await impRes.json() as { addedChannels: number; skipped: number };
      assert.equal(imp.addedChannels, 1);
      assert.equal(imp.skipped, 1);
    } finally {
      await stack.close();
    }
  });
});

describe("m3uSourcesManager concurrencia, recuperación y SSRF", () => {
  it("descarta la descarga obsoleta si se actualiza la fuente mientras el fetch está en vuelo", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-race-upd-"));
    try {
      const store = createM3uSourcesStore(path.join(dir, "m3u-sources.json"));
      const clock = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
      const cat = makeSerializedCatalog();
      const firstFetch = deferred<{
        url: string;
        status: number;
        headers: Record<string, string>;
        body: string;
        bytes: number;
      }>();

      const manager = createM3uSourcesManager({
        store,
        clock,
        mutateCatalog: cat.mutate,
        fetchText: async () => firstFetch.promise,
      });

      const created = await manager.create({
        name: "Lista Vieja",
        url: "https://lists.example.test/old.m3u",
        groups: ["Deportes"],
        refreshIntervalMinutes: null,
      });

      const refreshPromise = manager.refresh(created.id);
      // Actualizamos URL y grupos mientras la descarga sigue pendiente
      const updated = await manager.update(created.id, {
        name: "Lista Nueva",
        url: "https://lists.example.test/new.m3u",
        groups: ["Cine"],
        refreshIntervalMinutes: 60,
      });

      const staleBody = [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",Canal Viejo',
        `acestream://${ace("1")}`,
      ].join("\n");
      firstFetch.resolve({
        url: "https://lists.example.test/old.m3u",
        status: 200,
        headers: {},
        body: staleBody,
        bytes: Buffer.byteLength(staleBody),
      });

      await assert.rejects(
        () => refreshPromise,
        (error: unknown) => error instanceof HttpError && error.status === 409 && error.code === "source_stale",
      );

      // No se ha importado contenido obsoleto ni se han pisado los metadatos nuevos
      assert.equal(cat.get().channels.length, 0);
      const list = await manager.list();
      assert.equal(list.length, 1);
      assert.equal(list[0]?.name, updated.name);
      assert.equal(list[0]?.url, "https://lists.example.test/new.m3u");
      assert.deepEqual(list[0]?.groups, ["Cine"]);
      assert.equal(list[0]?.refreshIntervalMinutes, 60);
      assert.equal(list[0]?.lastStatus, "never");
      assert.equal(list[0]?.lastError, null);
      await manager.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("descarta la descarga obsoleta si se borra la fuente mientras el fetch está en vuelo", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-race-del-"));
    try {
      const store = createM3uSourcesStore(path.join(dir, "m3u-sources.json"));
      const clock = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
      const cat = makeSerializedCatalog();
      const pendingFetch = deferred<{
        url: string;
        status: number;
        headers: Record<string, string>;
        body: string;
        bytes: number;
      }>();

      const manager = createM3uSourcesManager({
        store,
        clock,
        mutateCatalog: cat.mutate,
        fetchText: async () => pendingFetch.promise,
      });

      const created = await manager.create({
        name: "Lista Temporal",
        url: "https://lists.example.test/temp.m3u",
        groups: [],
        refreshIntervalMinutes: null,
      });

      const refreshPromise = manager.refresh(created.id);
      await manager.remove(created.id);

      const staleBody = [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",Canal Borrado',
        `acestream://${ace("2")}`,
      ].join("\n");
      pendingFetch.resolve({
        url: "https://lists.example.test/temp.m3u",
        status: 200,
        headers: {},
        body: staleBody,
        bytes: Buffer.byteLength(staleBody),
      });

      await assert.rejects(
        () => refreshPromise,
        (error: unknown) => error instanceof HttpError && error.status === 404,
      );

      assert.equal(cat.get().channels.length, 0);
      assert.equal((await manager.list()).length, 0);
      await manager.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("publica sin pérdidas dos refrescos simultáneos de fuentes distintas", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-concurrent-"));
    try {
      const store = createM3uSourcesStore(path.join(dir, "m3u-sources.json"));
      const clock = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
      const cat = makeSerializedCatalog();
      const fetchA = deferred<string>();
      const fetchB = deferred<string>();

      const manager = createM3uSourcesManager({
        store,
        clock,
        mutateCatalog: cat.mutate,
        fetchText: async (url) => {
          const body = url.endsWith("/a.m3u") ? await fetchA.promise : await fetchB.promise;
          return { url, status: 200, headers: {}, body, bytes: Buffer.byteLength(body) };
        },
      });

      const srcA = await manager.create({
        name: "Fuente A",
        url: "https://lists.example.test/a.m3u",
        groups: [],
        refreshIntervalMinutes: null,
      });
      const srcB = await manager.create({
        name: "Fuente B",
        url: "https://lists.example.test/b.m3u",
        groups: [],
        refreshIntervalMinutes: null,
      });

      const pA = manager.refresh(srcA.id);
      const pB = manager.refresh(srcB.id);

      fetchB.resolve([
        "#EXTM3U",
        '#EXTINF:-1 group-title="Cine",Canal B',
        `acestream://${ace("b")}`,
      ].join("\n"));
      fetchA.resolve([
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",Canal A',
        `acestream://${ace("a")}`,
      ].join("\n"));

      const [resA, resB] = await Promise.all([pA, pB]);
      assert.equal(resA.addedChannels, 1);
      assert.equal(resB.addedChannels, 1);
      const names = cat.get().channels.map((ch) => ch.name).sort();
      assert.deepEqual(names, ["Canal A", "Canal B"]);

      const stored = await manager.list();
      assert.equal(stored.every((s) => s.lastStatus === "ok"), true);
      await manager.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("recarga y reprograma al arrancar las fuentes guardadas con refreshIntervalMinutes", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-restart-"));
    const filePath = path.join(dir, "m3u-sources.json");
    try {
      const store1 = createM3uSourcesStore(filePath);
      const clock1 = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
      const cat1 = makeSerializedCatalog();
      const manager1 = createM3uSourcesManager({
        store: store1,
        clock: clock1,
        mutateCatalog: cat1.mutate,
        fetchText: async () => {
          throw new Error("no debería llamarse en la primera instancia");
        },
      });
      await manager1.create({
        name: "Fuente Persistente",
        url: "https://lists.example.test/persist.m3u",
        groups: [],
        refreshIntervalMinutes: 30,
      });
      await manager1.dispose();

      // Reinicio: nueva instancia con el mismo archivo de almacén
      let fetchCalls = 0;
      const store2 = createM3uSourcesStore(filePath);
      const clock2 = manualClock(Date.UTC(2026, 11, 27, 12, 5, 0));
      const cat2 = makeSerializedCatalog();
      const body = [
        "#EXTM3U",
        '#EXTINF:-1 group-title="Deportes",Canal Reinicio',
        `acestream://${ace("9")}`,
      ].join("\n");
      const manager2 = createM3uSourcesManager({
        store: store2,
        clock: clock2,
        mutateCatalog: cat2.mutate,
        fetchText: async (url) => {
          fetchCalls += 1;
          return { url, status: 200, headers: {}, body, bytes: Buffer.byteLength(body) };
        },
      });
      await manager2.start();
      await clock2.advance(30 * 60_000);
      assert.equal(fetchCalls, 1);
      assert.equal(cat2.get().channels.length, 1);
      assert.equal(cat2.get().channels[0]?.name, "Canal Reinicio");
      await manager2.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("usa safeFetchText por defecto y bloquea redirecciones a IP privada y DNS mixto", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-m3u-ssrf-"));
    try {
      const store = createM3uSourcesStore(path.join(dir, "m3u-sources.json"));
      const clock = manualClock(Date.UTC(2026, 11, 27, 12, 0, 0));
      const cat = makeSerializedCatalog();
      const seenHosts: string[] = [];

      const transport: SafeFetchTransport = async (req) => {
        seenHosts.push(req.url.hostname);
        if (req.url.hostname === "redirect.example.test") {
          return {
            status: 302,
            headers: { location: "https://internal.example.test/secret.m3u" },
            body: Readable.from([]),
          };
        }
        return {
          status: 200,
          headers: {},
          body: Readable.from([Buffer.from("#EXTM3U\n", "utf8")]),
        };
      };

      const manager = createM3uSourcesManager({
        store,
        clock,
        mutateCatalog: cat.mutate,
        // fetchText omitido a propósito para ejercitar el safeFetchText real
        fetchOptions: {
          resolver: async (hostname) => {
            if (hostname === "redirect.example.test") {
              return [{ address: "93.184.216.34", family: 4 }];
            }
            if (hostname === "internal.example.test") {
              return [{ address: "127.0.0.1", family: 4 }];
            }
            if (hostname === "mixed.example.test") {
              return [
                { address: "93.184.216.34", family: 4 },
                { address: "10.0.0.5", family: 4 },
              ];
            }
            throw new Error(`host inesperado: ${hostname}`);
          },
          transport,
        },
      });

      const redirSource = await manager.create({
        name: "Redirección Privada",
        url: "https://redirect.example.test/list.m3u",
        groups: [],
        refreshIntervalMinutes: null,
      });
      await assert.rejects(
        () => manager.refresh(redirSource.id),
        (error: unknown) => error instanceof HttpError && error.status === 502 && error.code === "ip_blocked",
      );
      assert.deepEqual(seenHosts, ["redirect.example.test"]);

      const mixedSource = await manager.create({
        name: "DNS Mixto",
        url: "https://mixed.example.test/list.m3u",
        groups: [],
        refreshIntervalMinutes: null,
      });
      await assert.rejects(
        () => manager.refresh(mixedSource.id),
        (error: unknown) => error instanceof HttpError && error.status === 502 && error.code === "ip_blocked",
      );

      assert.equal(cat.get().channels.length, 0);
      const list = await manager.list();
      assert.equal(list.every((s) => s.lastStatus === "error"), true);
      await manager.dispose();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
