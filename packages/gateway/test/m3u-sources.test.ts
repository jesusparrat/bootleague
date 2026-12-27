import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import type {
  ListM3uSourcesResponse,
  M3uSourceResponse,
  RefreshM3uSourceResponse,
} from "@bootleague/domain";
import { startMock } from "../../mock-engine/src/server.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { M3uSourceFetcher } from "../src/m3uSourcesManager.ts";
import { createM3uSourcesStore } from "../src/m3uSourcesStore.ts";
import { SafeFetchError } from "../src/safeFetch.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, TOKEN } from "./stack.ts";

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
