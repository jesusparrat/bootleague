import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  addChannel,
  parseCatalog,
  type Catalog,
  type Channel,
  type Source,
} from "@bootleague/domain";
import { createCatalogStore, type CatalogStore } from "../src/catalogStore.ts";
import { manualClock } from "../src/clock.ts";
import { loadConfig } from "../src/config.ts";
import type { Engine } from "../src/engine.ts";
import { HttpError } from "../src/errors.ts";
import { createApp } from "../src/server.ts";
import { ace, headers, openSession, startStack, TOKEN } from "./stack.ts";

const MISSING_UUID = "11111111-1111-4111-8111-111111111111";

describe("catalogStore copia .bak y recuperación", () => {
  it("guarda .bak antes de sobrescribir y recupera el catálogo si catalog.json está corrupto", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-bak-"));
    const catalogPath = path.join(dir, "catalog.json");
    const backupPath = `${catalogPath}.bak`;
    try {
      const store = createCatalogStore(catalogPath);
      await store.change((current) => {
        const added = addChannel(current, {
          name: "Canal Uno",
          group: "Fútbol",
          acestreamId: ace("a"),
          quality: "FHD",
        });
        return { catalog: added.catalog, value: added };
      });
      await store.change((current) => {
        const added = addChannel(current, {
          name: "Canal Dos",
          group: "Motor",
          acestreamId: ace("b"),
          quality: "HD",
        });
        return { catalog: added.catalog, value: added };
      });

      const backupRaw = parseCatalog(JSON.parse(await readFile(backupPath, "utf8")) as unknown);
      assert.equal(backupRaw.channels.length, 1);
      assert.equal(backupRaw.channels[0]?.name, "Canal Uno");

      await writeFile(catalogPath, "{ json roto sin cerrar");
      const freshStore = createCatalogStore(catalogPath);
      const recovered = await freshStore.read();
      assert.equal(recovered.channels.length, 1);
      assert.equal(recovered.channels[0]?.name, "Canal Uno");

      const restoredMain = parseCatalog(JSON.parse(await readFile(catalogPath, "utf8")) as unknown);
      assert.equal(restoredMain.channels[0]?.name, "Canal Uno");

      await writeFile(catalogPath, JSON.stringify({ version: 99, channels: [], sources: [], events: [] }));
      const recoveredFromInvalidSchema = await freshStore.read();
      assert.equal(recoveredFromInvalidSchema.channels[0]?.name, "Canal Uno");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("CRUD de canales y fuentes", () => {
  it("permite editar canal, gestionar fuentes, reordenar y bloquea borrar la última con 409", async () => {
    const stack = await startStack();
    try {
      const createdRes = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "DAZN F1",
          group: "Fórmula 1",
          acestreamId: ace("a"),
          quality: "FHD",
        }),
      });
      assert.equal(createdRes.status, 201);
      const created = await createdRes.json() as { catalog: Catalog; channel: Channel; source: Source };
      const channelId = created.channel.id;
      const source1Id = created.source.id;

      const patchChannelRes = await fetch(`${stack.base}/v1/channels/${channelId}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "DAZN Fórmula 1",
          broadcaster: "DAZN",
          sports: ["f1", "motogp"],
          aliases: ["DAZN F1", "DAZN Fórmula 1"],
        }),
      });
      assert.equal(patchChannelRes.status, 200);
      const patchedChannel = await patchChannelRes.json() as { catalog: Catalog; channel: Channel };
      assert.equal(patchedChannel.channel.name, "DAZN Fórmula 1");
      assert.equal(patchedChannel.channel.broadcaster, "DAZN");
      assert.deepEqual(patchedChannel.channel.sports, ["f1", "motogp"]);

      const badPatchChannel = await fetch(`${stack.base}/v1/channels/${channelId}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ sports: "f1" }),
      });
      assert.equal(badPatchChannel.status, 400);

      const missingPatchChannel = await fetch(`${stack.base}/v1/channels/${MISSING_UUID}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Otro" }),
      });
      assert.equal(missingPatchChannel.status, 404);

      const badUuidChannel = await fetch(`${stack.base}/v1/channels/no-uuid`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Otro" }),
      });
      assert.equal(badUuidChannel.status, 400);

      const deleteLast = await fetch(`${stack.base}/v1/sources/${source1Id}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(deleteLast.status, 409);

      const addSourceRes = await fetch(`${stack.base}/v1/channels/${channelId}/sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ acestreamId: ace("b"), quality: "4K", label: "Principal 4K" }),
      });
      assert.equal(addSourceRes.status, 201);
      const addedSource = await addSourceRes.json() as { catalog: Catalog; source: Source };
      const source2Id = addedSource.source.id;
      assert.equal(addedSource.source.label, "Principal 4K");
      assert.equal(addedSource.source.quality, "4K");

      const dupSource = await fetch(`${stack.base}/v1/channels/${channelId}/sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ acestreamId: ace("b") }),
      });
      assert.equal(dupSource.status, 409);

      const missingChannelSource = await fetch(`${stack.base}/v1/channels/${MISSING_UUID}/sources`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ acestreamId: ace("c") }),
      });
      assert.equal(missingChannelSource.status, 404);

      const patchSourceRes = await fetch(`${stack.base}/v1/sources/${source2Id}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ label: "Respaldo UHD", quality: "HD" }),
      });
      assert.equal(patchSourceRes.status, 200);
      const patchedSource = await patchSourceRes.json() as { catalog: Catalog; source: Source };
      assert.equal(patchedSource.source.label, "Respaldo UHD");
      assert.equal(patchedSource.source.quality, "HD");

      const badPatchSource = await fetch(`${stack.base}/v1/sources/${source2Id}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ priority: "cero" }),
      });
      assert.equal(badPatchSource.status, 400);

      const missingPatchSource = await fetch(`${stack.base}/v1/sources/${MISSING_UUID}`, {
        method: "PATCH",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ label: "X" }),
      });
      assert.equal(missingPatchSource.status, 404);

      const reorderRes = await fetch(`${stack.base}/v1/channels/${channelId}/sources/order`, {
        method: "PUT",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ sourceIds: [source2Id, source1Id] }),
      });
      assert.equal(reorderRes.status, 200);
      const reordered = await reorderRes.json() as { catalog: Catalog };
      const byId = new Map(reordered.catalog.sources.map((s) => [s.id, s.priority]));
      assert.equal(byId.get(source2Id), 0);
      assert.equal(byId.get(source1Id), 1);

      const badReorder = await fetch(`${stack.base}/v1/channels/${channelId}/sources/order`, {
        method: "PUT",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ sourceIds: [source2Id] }),
      });
      assert.equal(badReorder.status, 400);

      const missingReorder = await fetch(`${stack.base}/v1/channels/${MISSING_UUID}/sources/order`, {
        method: "PUT",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ sourceIds: [source2Id, source1Id] }),
      });
      assert.equal(missingReorder.status, 404);

      const deleteSourceRes = await fetch(`${stack.base}/v1/sources/${source1Id}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(deleteSourceRes.status, 200);
      const afterDelete = await deleteSourceRes.json() as { catalog: Catalog };
      assert.equal(afterDelete.catalog.sources.length, 1);
      assert.equal(afterDelete.catalog.sources[0]?.id, source2Id);
      assert.equal(afterDelete.catalog.sources[0]?.priority, 0);

      const missingDeleteSource = await fetch(`${stack.base}/v1/sources/${MISSING_UUID}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(missingDeleteSource.status, 404);
    } finally {
      await stack.close();
    }
  });

  it("exige Bearer y rechaza la cookie HLS en todos los endpoints CRUD y de agenda", async () => {
    const stack = await startStack();
    try {
      const opened = await fetch(`${stack.base}/v1/sessions`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ aceId: ace("a") }),
      });
      const cookie = (opened.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

      for (const [method, urlPath] of [
        ["PATCH", `/v1/channels/${MISSING_UUID}`],
        ["POST", `/v1/channels/${MISSING_UUID}/sources`],
        ["PUT", `/v1/channels/${MISSING_UUID}/sources/order`],
        ["PATCH", `/v1/sources/${MISSING_UUID}`],
        ["DELETE", `/v1/sources/${MISSING_UUID}`],
        ["POST", `/v1/sources/${MISSING_UUID}/health`],
        ["GET", "/v1/events"],
        ["POST", "/v1/events"],
        ["POST", "/v1/events/import"],
        ["DELETE", `/v1/events/${MISSING_UUID}`],
        ["PATCH", `/v1/devices/${MISSING_UUID}`],
      ] as const) {
        const noAuth = await fetch(`${stack.base}${urlPath}`, { method });
        assert.equal(noAuth.status, 401, `${method} ${urlPath} sin auth debe ser 401`);
        const cookieOnly = await fetch(`${stack.base}${urlPath}`, {
          method,
          headers: { cookie },
        });
        assert.equal(cookieOnly.status, 401, `${method} ${urlPath} con cookie HLS debe ser 401`);
      }
    } finally {
      await stack.close();
    }
  });
});

describe("salud real de fuentes con debounce y cooldown", () => {
  it("coalesce escrituras en disco, registra éxito/fallo de open() y aplica cooldown ante fallos encadenados", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "bootleague-health-"));
    const catalogPath = path.join(dir, "catalog.json");
    const clock = manualClock(Date.parse("2026-12-22T18:00:00.000Z"));
    const underlying = createCatalogStore(catalogPath);
    let writes = 0;
    const countingCatalog: CatalogStore = {
      read: () => underlying.read(),
      change: async (fn) => {
        writes += 1;
        return underlying.change(fn);
      },
    };

    const failSet = new Set<string>([ace("b")]);
    const fakeEngine: Engine = {
      async open(aceId) {
        if (failSet.has(aceId)) {
          throw new HttpError(503, "El motor ha rechazado el canal.");
        }
        return {
          aceId,
          infohash: aceId,
          playbackPath: `/ace/m/${aceId}/tok.m3u8`,
          commandPath: `/ace/cmd/${aceId}/tok`,
          statPath: null,
        };
      },
      async stop() {},
      async stat() {
        return { ok: false, reason: "no_stat_url" };
      },
      async fetch() {
        throw new Error("no usado");
      },
      async probe() {
        return { ok: true, version: "fake-1" };
      },
    };

    const config = loadConfig({
      BOOTLEAGUE_TOKEN: TOKEN,
      ACE_BASE: "http://engine.local:6878",
      CATALOG_PATH: catalogPath,
      NODE_ENV: "test",
    }, clock);
    const app = createApp(config, {
      engine: fakeEngine,
      catalog: countingCatalog,
      healthReportThrottleMs: 0,
      healthOptions: {
        debounceMs: 2_000,
        failureCooldownMs: 30_000,
        failureCooldownThreshold: 2,
      },
    });
    await new Promise<void>((resolve) => app.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;

    try {
      const chA = await (await fetch(`${base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal A", acestreamId: ace("a") }),
      })).json() as { source: Source };
      const chB = await (await fetch(`${base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal B", acestreamId: ace("b") }),
      })).json() as { source: Source };
      writes = 0;

      const openA = await openSession(base, ace("a"));
      assert.equal(openA.response.status, 201);
      const afterOpenA = await (await fetch(`${base}/v1/catalog`, { headers: headers() })).json() as Catalog;
      assert.equal(afterOpenA.sources.find((s) => s.id === chA.source.id)?.health.checks, 0);
      assert.equal(afterOpenA.sources.find((s) => s.id === chA.source.id)?.health.ok, 0);

      const openBFail1 = await openSession(base, ace("b"));
      assert.equal(openBFail1.response.status, 503);

      const reportA = await fetch(`${base}/v1/sources/${chA.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: true, at: "2026-12-22T18:00:01.000Z" }),
      });
      assert.equal(reportA.status, 200);
      const reportABody = await reportA.json() as { catalog: Catalog; source: Source };
      // open() exitoso no suma ok: true; solo cuenta el reporte explícito del cliente.
      assert.equal(reportABody.source.health.checks, 1);
      assert.equal(reportABody.source.health.ok, 1);
      assert.equal(reportABody.source.health.lastOkAt, "2026-12-22T18:00:00.000Z");

      // Antes del debounce: lectura proyectada consistente y 0 escrituras en disco.
      assert.equal(writes, 0);
      const projected = await (await fetch(`${base}/v1/catalog`, { headers: headers() })).json() as Catalog;
      assert.equal(projected.sources.find((s) => s.id === chA.source.id)?.health.checks, 1);
      assert.equal(projected.sources.find((s) => s.id === chB.source.id)?.health.checks, 1);
      assert.equal(projected.sources.find((s) => s.id === chB.source.id)?.health.ok, 0);

      // Al vencer el debounce, las 2 actualizaciones se vuelcan en una única escritura atómica.
      await clock.advance(2_000);
      assert.equal(writes, 1);
      const onDisk = await underlying.read();
      assert.equal(onDisk.sources.find((s) => s.id === chA.source.id)?.health.checks, 1);
      assert.equal(onDisk.sources.find((s) => s.id === chB.source.id)?.health.checks, 1);

      // Cooldown de fallos encadenados en Canal B: segundo fallo entra y activa cooldown de 30 s.
      const fail2 = await fetch(`${base}/v1/sources/${chB.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: false }),
      });
      assert.equal(fail2.status, 200);
      assert.equal(((await fail2.json()) as { source: Source }).source.health.checks, 2);

      // Tercer fallo dentro del cooldown (5 s después): ignorado, no incrementa checks ni escribe disco.
      await clock.advance(5_000);
      assert.equal(writes, 2);
      const fail3 = await fetch(`${base}/v1/sources/${chB.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: false }),
      });
      assert.equal(fail3.status, 200);
      assert.equal(((await fail3.json()) as { source: Source }).source.health.checks, 2);
      await clock.advance(3_000);
      assert.equal(writes, 2);

      // Un ok: true rompe el cooldown inmediatamente.
      const recoveredB = await fetch(`${base}/v1/sources/${chB.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(recoveredB.status, 200);
      const recBody = await recoveredB.json() as { source: Source };
      assert.equal(recBody.source.health.checks, 3);
      assert.equal(recBody.source.health.ok, 1);

      // Errores 400 y 404 en el endpoint de salud.
      const badOk = await fetch(`${base}/v1/sources/${chA.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: "si" }),
      });
      assert.equal(badOk.status, 400);

      const badAt = await fetch(`${base}/v1/sources/${chA.source.id}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: true, at: "no-es-fecha" }),
      });
      assert.equal(badAt.status, 200);
      const badAtBody = await badAt.json() as { source: Source };
      assert.equal(badAtBody.source.health.lastOkAt, "2026-12-22T18:00:10.000Z");

      const missingSource = await fetch(`${base}/v1/sources/${MISSING_UUID}/health`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ ok: true }),
      });
      assert.equal(missingSource.status, 404);
    } finally {
      await app.shutdown();
      const persistedAfterShutdown = await underlying.read();
      assert.equal(persistedAfterShutdown.sources.find((s) => s.acestreamId === ace("b"))?.health.ok, 1);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("API de Agenda /v1/events", () => {
  it("crea, filtra por from/to/sport, importa idempotente por source y borra eventos", async () => {
    const stack = await startStack();
    try {
      const chRes = await fetch(`${stack.base}/v1/channels`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ name: "Canal Base", acestreamId: ace("a") }),
      });
      assert.equal(chRes.status, 201);

      const create1 = await fetch(`${stack.base}/v1/events`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          id: "22222222-2222-4222-8222-222222222222",
          sport: "f1",
          competition: "Fórmula 1",
          title: "GP de prueba",
          startsAt: "2026-12-22T18:00:00.000Z",
          timeKnown: true,
          durationEstMin: 120,
          broadcasters: ["DAZN F1"],
          source: "manual",
        }),
      });
      assert.equal(create1.status, 201);

      const duplicate = await fetch(`${stack.base}/v1/events`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          id: "22222222-2222-4222-8222-222222222222",
          sport: "f1",
          competition: "Fórmula 1",
          title: "Duplicado",
          startsAt: "2026-12-22T18:00:00.000Z",
          timeKnown: true,
        }),
      });
      assert.equal(duplicate.status, 409);

      const badEvent = await fetch(`${stack.base}/v1/events`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          sport: "cricket",
          competition: "X",
          title: "Mal deporte",
          startsAt: "2026-12-22",
          timeKnown: false,
        }),
      });
      assert.equal(badEvent.status, 400);

      const importPayload = {
        source: "feed-nfl",
        events: [
          {
            id: "33333333-3333-4333-8333-333333333333",
            sport: "nfl",
            competition: "NFL",
            title: "Partido noche",
            home: "Equipo A",
            away: "Equipo B",
            startsAt: "2026-12-23T01:15:00.000Z",
            timeKnown: true,
            broadcasters: ["DAZN"],
          },
          {
            id: "44444444-4444-4444-8444-444444444444",
            sport: "nfl",
            competition: "NFL",
            title: "Partido sin hora",
            startsAt: "2026-12-25",
            timeKnown: false,
            confidence: "tentative",
          },
        ],
      };

      const import1 = await fetch(`${stack.base}/v1/events/import`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify(importPayload),
      });
      assert.equal(import1.status, 200);
      const import1Body = await import1.json() as { catalog: Catalog; source: string; count: number };
      assert.equal(import1Body.source, "feed-nfl");
      assert.equal(import1Body.count, 2);
      assert.equal(import1Body.catalog.events.length, 3);
      assert.equal(import1Body.catalog.channels.length, 1);

      const import2 = await fetch(`${stack.base}/v1/events/import`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify(importPayload),
      });
      assert.equal(import2.status, 200);
      assert.equal(((await import2.json()) as { catalog: Catalog }).catalog.events.length, 3);

      const allEvents = await (await fetch(`${stack.base}/v1/events`, { headers: headers() })).json() as {
        events: { id: string }[];
      };
      assert.deepEqual(
        allEvents.events.map((e) => e.id),
        [
          "22222222-2222-4222-8222-222222222222",
          "33333333-3333-4333-8333-333333333333",
          "44444444-4444-4444-8444-444444444444",
        ],
      );

      const onlyNfl = await (await fetch(`${stack.base}/v1/events?sport=nfl`, { headers: headers() })).json() as {
        events: { id: string }[];
      };
      assert.equal(onlyNfl.events.length, 2);

      const windowed = await (
        await fetch(
          `${stack.base}/v1/events?from=2026-12-23T00:00:00.000Z&to=2026-12-24T00:00:00.000Z`,
          { headers: headers() },
        )
      ).json() as { events: { id: string }[] };
      assert.deepEqual(windowed.events.map((e) => e.id), ["33333333-3333-4333-8333-333333333333"]);

      const dateOnlyWindow = await (
        await fetch(`${stack.base}/v1/events?from=2026-12-25&to=2026-12-25`, { headers: headers() })
      ).json() as { events: { id: string }[] };
      assert.deepEqual(dateOnlyWindow.events.map((e) => e.id), ["44444444-4444-4444-8444-444444444444"]);

      const badSportQuery = await fetch(`${stack.base}/v1/events?sport=invalido`, { headers: headers() });
      assert.equal(badSportQuery.status, 400);

      const badFromQuery = await fetch(`${stack.base}/v1/events?from=ayer`, { headers: headers() });
      assert.equal(badFromQuery.status, 400);

      const badImport = await fetch(`${stack.base}/v1/events/import`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({ source: "feed-nfl", events: "no-lista" }),
      });
      assert.equal(badImport.status, 400);

      const deleted = await fetch(`${stack.base}/v1/events/22222222-2222-4222-8222-222222222222`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(deleted.status, 200);
      const afterDelete = await deleted.json() as { catalog: Catalog };
      assert.equal(afterDelete.catalog.events.length, 2);
      assert.equal(afterDelete.catalog.channels.length, 1);

      const deleteMissing = await fetch(`${stack.base}/v1/events/${MISSING_UUID}`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(deleteMissing.status, 404);

      const deleteBadUuid = await fetch(`${stack.base}/v1/events/mal-id`, {
        method: "DELETE",
        headers: headers(),
      });
      assert.equal(deleteBadUuid.status, 400);
    } finally {
      await stack.close();
    }
  });

  it("genera id si falta, persiste tras recarga y deja GET al lector con 403 en mutaciones", async () => {
    const stack = await startStack();
    try {
      const created = await fetch(`${stack.base}/v1/events`, {
        method: "POST",
        headers: headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          sport: "football",
          competition: "Liga",
          title: "Jornada de prueba",
          startsAt: "2026-12-22T20:00:00.000Z",
          timeKnown: true,
          broadcasters: ["Canal Base"],
        }),
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json() as { event: { id: string; title: string; source: string } };
      assert.match(createdBody.event.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
      assert.equal(createdBody.event.title, "Jornada de prueba");
      assert.equal(createdBody.event.source, "manual");

      const readerToken = await redeemReader(stack.base);
      const readerGet = await fetch(`${stack.base}/v1/events`, {
        headers: { authorization: `Bearer ${readerToken}` },
      });
      assert.equal(readerGet.status, 200);
      const readerEvents = await readerGet.json() as { events: { id: string }[] };
      assert.equal(readerEvents.events.some((event) => event.id === createdBody.event.id), true);

      const readerPost = await fetch(`${stack.base}/v1/events`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${readerToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          sport: "nba",
          competition: "NBA",
          title: "No permitido",
          startsAt: "2026-12-23T01:00:00.000Z",
          timeKnown: true,
        }),
      });
      assert.equal(readerPost.status, 403);

      const readerDelete = await fetch(`${stack.base}/v1/events/${createdBody.event.id}`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${readerToken}` },
      });
      assert.equal(readerDelete.status, 403);

      await stack.shutdown();
      const config = loadConfig({
        BOOTLEAGUE_TOKEN: TOKEN,
        ACE_BASE: stack.mock.url,
        CATALOG_PATH: stack.catalogPath,
        BOOTLEAGUE_AUTH_DB: stack.authDbPath,
        SESSION_TTL_MS: "300000",
        NODE_ENV: "test",
      }, stack.clock);
      const server2 = createApp(config);
      await new Promise<void>((resolve) => server2.listen(0, "127.0.0.1", resolve));
      const port = (server2.address() as import("node:net").AddressInfo).port;
      const base2 = `http://127.0.0.1:${port}`;
      try {
        const listed = await fetch(`${base2}/v1/events`, { headers: headers() });
        assert.equal(listed.status, 200);
        const listedBody = await listed.json() as { events: { id: string; title: string }[] };
        assert.equal(listedBody.events.some((event) => event.id === createdBody.event.id), true);

        const deleted = await fetch(`${base2}/v1/events/${createdBody.event.id}`, {
          method: "DELETE",
          headers: headers(),
        });
        assert.equal(deleted.status, 200);
      } finally {
        await server2.shutdown();
      }

      const server3 = createApp(config);
      await new Promise<void>((resolve) => server3.listen(0, "127.0.0.1", resolve));
      const port3 = (server3.address() as import("node:net").AddressInfo).port;
      const base3 = `http://127.0.0.1:${port3}`;
      try {
        const afterDelete = await fetch(`${base3}/v1/events`, { headers: headers() });
        const afterBody = await afterDelete.json() as { events: { id: string }[] };
        assert.equal(afterBody.events.some((event) => event.id === createdBody.event.id), false);
      } finally {
        await server3.shutdown();
      }
    } finally {
      await stack.close();
    }
  });
});

async function redeemReader(base: string): Promise<string> {
  const issuedRes = await fetch(`${base}/v1/pairing`, {
    method: "POST",
    headers: headers(),
  });
  assert.equal(issuedRes.status, 201);
  const issued = await issuedRes.json() as { code: string };
  const redeemRes = await fetch(`${base}/v1/pairing/redeem`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: issued.code, name: "Lector" }),
  });
  assert.equal(redeemRes.status, 201);
  return ((await redeemRes.json()) as { token: string }).token;
}
