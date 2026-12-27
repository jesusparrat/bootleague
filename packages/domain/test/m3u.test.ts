import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addChannel,
  emptyCatalog,
  importM3u,
  parseM3u,
} from "../src/index.ts";

const ID_A = "a".repeat(40);
const ID_B = "b".repeat(40);
const ID_C = "c".repeat(40);
const ID_D = "d".repeat(40);

describe("parseM3u dual y filtros", () => {
  it("acepta acestream:// y http(s)://.../ace/getstream?id= normalizando a minúsculas", () => {
    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Deportes",Canal Uno FHD',
      `acestream://${ID_A.toUpperCase()}`,
      '#EXTINF:-1 group-title="Motor",Canal Dos HD',
      `http://engine.example.test:6878/ace/getstream?id=${ID_B.toUpperCase()}`,
      '#EXTINF:-1 group-title="Cine",Canal Tres',
      `https://proxy.example.test/sub/ace/getstream?foo=1&id=${ID_C.slice(0, 20).toUpperCase()}${ID_C.slice(20)}&bar=2`,
    ].join("\n");

    const parsed = parseM3u(list);
    assert.equal(parsed.skipped, 0);
    assert.equal(parsed.entries.length, 3);
    assert.equal(parsed.entries[0]?.aceId, ID_A);
    assert.equal(parsed.entries[1]?.aceId, ID_B);
    assert.equal(parsed.entries[2]?.aceId, ID_C);
  });

  it("descarta URLs getstream mal formadas o sin id hex de 40 caracteres", () => {
    const list = [
      "#EXTM3U",
      "#EXTINF:-1,Invalido corto",
      "http://engine.example.test/ace/getstream?id=1234",
      "#EXTINF:-1,Sin id",
      "http://engine.example.test/ace/getstream?foo=bar",
      "#EXTINF:-1,Ruta distinta",
      `http://engine.example.test/other/path?id=${ID_A}`,
      "#EXTINF:-1,Protocolo no permitido",
      `ftp://engine.example.test/ace/getstream?id=${ID_B}`,
      "#EXTINF:-1,Valido",
      `http://engine.example.test/ace/getstream?id=${ID_D}`,
    ].join("\n");

    const parsed = parseM3u(list);
    assert.equal(parsed.entries.length, 1);
    assert.equal(parsed.entries[0]?.aceId, ID_D);
    assert.equal(parsed.skipped, 4);
  });

  it("mantiene soporte HLS directo solo con allowHls=true", () => {
    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Noticias",Canal HLS',
      "https://cdn.example.test/live/index.m3u8",
      '#EXTINF:-1 group-title="Deportes",Canal Ace',
      `acestream://${ID_A}`,
    ].join("\n");

    const aceOnly = parseM3u(list);
    assert.equal(aceOnly.entries.length, 1);
    assert.equal(aceOnly.skipped, 1);

    const withHls = parseM3u(list, { allowHls: true });
    assert.equal(withHls.entries.length, 2);
    assert.equal(withHls.skipped, 0);
    assert.equal(withHls.entries[0]?.kind, "hls");
    assert.equal(withHls.entries[0]?.hlsUrl, "https://cdn.example.test/live/index.m3u8");
    assert.equal(withHls.entries[1]?.aceId, ID_A);
  });

  it("deduplica entradas repetidas entre formatos y mayúsculas en la misma lista", () => {
    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Deportes",Canal A',
      `acestream://${ID_A}`,
      '#EXTINF:-1 group-title="Otros",Canal A Repetido',
      `http://engine.example.test:6878/ace/getstream?id=${ID_A.toUpperCase()}`,
      '#EXTINF:-1 group-title="Noticias",HLS Uno',
      "https://cdn.example.test/live/uno.m3u8",
      '#EXTINF:-1 group-title="General",HLS Uno Repetido',
      "https://cdn.example.test/live/uno.m3u8",
    ].join("\n");

    const parsed = parseM3u(list, { allowHls: true });
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.skipped, 2);
    assert.equal(parsed.entries[0]?.aceId, ID_A);
    assert.equal(parsed.entries[1]?.hlsUrl, "https://cdn.example.test/live/uno.m3u8");
  });

  it("aplica filtro de group-title sin distinguir mayúsculas y con trim", () => {
    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="  Deportes  ",Canal Deportes',
      `acestream://${ID_A}`,
      '#EXTINF:-1 group-title="Cine",Canal Cine',
      `acestream://${ID_B}`,
      '#EXTINF:-1 group-title="MOTOR",Canal Motor',
      `http://engine.example.test/ace/getstream?id=${ID_C}`,
      "#EXTINF:-1,Sin Grupo",
      `acestream://${ID_D}`,
    ].join("\n");

    const filtered = parseM3u(list, { groups: ["  deportes ", "motor"] });
    assert.equal(filtered.entries.length, 2);
    assert.equal(filtered.skipped, 2);
    assert.deepEqual(
      filtered.entries.map((entry) => entry.aceId),
      [ID_A, ID_C],
    );

    const noFilter = parseM3u(list, { groups: ["   ", ""] });
    assert.equal(noFilter.entries.length, 4);
    assert.equal(noFilter.skipped, 0);
  });
});

describe("importM3u deduplicación global y filtro de grupos", () => {
  it("no duplica un hash que ya existe en el catálogo bajo otro nombre o grupo", () => {
    const initial = addChannel(emptyCatalog(), {
      name: "Canal Original",
      group: "General",
      acestreamId: ID_A,
    }).catalog;

    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Deportes",Canal Renombrado',
      `http://engine.example.test:6878/ace/getstream?id=${ID_A.toUpperCase()}`,
      '#EXTINF:-1 group-title="Deportes",Canal Nuevo',
      `acestream://${ID_B}`,
    ].join("\n");

    const first = importM3u(initial, list);
    assert.equal(first.addedChannels, 1);
    assert.equal(first.addedSources, 1);
    assert.equal(first.skipped, 1);
    assert.equal(first.catalog.sources.length, 2);

    const second = importM3u(first.catalog, list);
    assert.equal(second.addedChannels, 0);
    assert.equal(second.addedSources, 0);
    assert.equal(second.skipped, 2);
    assert.equal(second.catalog.sources.length, 2);
  });

  it("aplica filtro de grupos al importar", () => {
    const list = [
      "#EXTM3U",
      '#EXTINF:-1 group-title="Deportes",Canal Uno',
      `acestream://${ID_A}`,
      '#EXTINF:-1 group-title="Cine",Canal Dos',
      `acestream://${ID_B}`,
    ].join("\n");

    const imported = importM3u(emptyCatalog(), list, { groups: ["Deportes"] });
    assert.equal(imported.addedChannels, 1);
    assert.equal(imported.addedSources, 1);
    assert.equal(imported.skipped, 1);
    assert.equal(imported.catalog.channels[0]?.name, "Canal Uno");
  });
});
