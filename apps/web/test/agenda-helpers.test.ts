import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  channelMonogram,
  formatChannelListMeta,
  formatSourceChipLabel,
  formatSourceHealth,
  madridDateTimeToUtcIso,
  parseAgendaImportPayload,
  parseCsvList,
  sourceHealthTierLabel,
  sportLabel,
} from "../src/agenda-helpers.ts";

describe("helpers de agenda y salud", () => {
  it("formatea salud real sin inventar porcentajes", () => {
    assert.equal(formatSourceHealth({ checks: 0, ok: 0, lastOkAt: null }, false), "sin pruebas");
    assert.equal(formatSourceHealth({ checks: 0, ok: 0, lastOkAt: null }, true), "");
    assert.equal(formatSourceHealth({ checks: 4, ok: 3, lastOkAt: "2026-12-22T18:00:00.000Z" }, false), "3/4 ok");
    assert.equal(formatSourceHealth({ checks: 4, ok: 3, lastOkAt: "2026-12-22T18:00:00.000Z" }, true), "3/4 ok");
  });

  it("convierte fecha y hora de Madrid a UTC respetando invierno y verano", () => {
    assert.equal(madridDateTimeToUtcIso("2026-01-15", "19:00"), "2026-01-15T18:00:00.000Z");
    assert.equal(madridDateTimeToUtcIso("2026-07-15", "20:00"), "2026-07-15T18:00:00.000Z");
    assert.throws(() => madridDateTimeToUtcIso("mal", "19:00"));
  });

  it("parsea listas CSV y JSON de importación de agenda", () => {
    assert.deepEqual(parseCsvList("DAZN, Movistar , , "), ["DAZN", "Movistar"]);
    assert.equal(sportLabel("f1"), "Fórmula 1");

    const fromArray = parseAgendaImportPayload(
      JSON.stringify([{ sport: "nfl", competition: "NFL", title: "Partido", startsAt: "2026-12-22", timeKnown: false }]),
      "feed-nfl",
    );
    assert.equal(fromArray.source, "feed-nfl");
    assert.equal(fromArray.events.length, 1);

    const fromObject = parseAgendaImportPayload(
      JSON.stringify({ source: "feed-f1", events: [] }),
      "manual",
    );
    assert.equal(fromObject.source, "feed-f1");
    assert.deepEqual(fromObject.events, []);

    assert.throws(() => parseAgendaImportPayload("{roto", "manual"));
    assert.throws(() => parseAgendaImportPayload("[]", "   "));
  });

  it("formatea la etiqueta y el contenido compacto del chip de fuente", () => {
    assert.equal(sourceHealthTierLabel("reliable"), "Fiable");
    assert.equal(sourceHealthTierLabel("untested"), "Sin probar");
    assert.equal(sourceHealthTierLabel("flaky"), "Dudosa");
    assert.equal(sourceHealthTierLabel("failing"), "Fallback");

    assert.equal(
      formatSourceChipLabel(
        {
          quality: "FHD",
          label: "Principal",
          health: { checks: 4, ok: 3, lastOkAt: "2026-12-23T10:00:00.000Z" },
        },
        0,
      ),
      "Fuente 1 · Fiable · FHD · Principal · 3/4 ok",
    );

    assert.equal(
      formatSourceChipLabel(
        {
          quality: "HD",
          label: null,
          health: { checks: 0, ok: 0, lastOkAt: null },
        },
        1,
      ),
      "Fuente 2 · Sin probar · HD",
    );

    assert.equal(
      formatSourceChipLabel(
        {
          quality: null,
          label: "Backup",
          health: { checks: 2, ok: 0, lastOkAt: null },
        },
        2,
      ),
      "Fuente 3 · Fallback · Backup · 0/2 ok",
    );
  });

  it("deriva monogramas y meta honesta para la lista de canales", () => {
    assert.equal(channelMonogram("DAZN LaLiga"), "DL");
    assert.equal(channelMonogram("F1 TV"), "FT");
    assert.equal(channelMonogram("La1"), "LA");
    assert.equal(channelMonogram("🏀 Basket"), "🏀B");
    assert.equal(channelMonogram("🏀X"), "🏀X");
    assert.equal(channelMonogram("   "), "?");

    assert.equal(
      formatChannelListMeta("Deportes", [
        { health: { checks: 0, ok: 0, lastOkAt: null } },
        { health: { checks: 0, ok: 0, lastOkAt: null } },
      ]),
      "Deportes · 2 fuentes",
    );

    assert.equal(
      formatChannelListMeta("", [
        { health: { checks: 1, ok: 1, lastOkAt: "2026-12-23T12:00:00.000Z" } },
      ]),
      "1 fuente · 1 con historial favorable",
    );

    assert.equal(
      formatChannelListMeta("Motor", [
        { health: { checks: 2, ok: 0, lastOkAt: null } },
        { health: { checks: 3, ok: 1, lastOkAt: "2026-12-23T11:00:00.000Z" } },
      ]),
      "Motor · 2 fuentes · sin historial favorable",
    );
  });
});
