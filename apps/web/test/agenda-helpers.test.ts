import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatDial,
  formatSourceChipLabel,
  formatSourceHealth,
  madridDateTimeToUtcIso,
  parseAgendaImportPayload,
  parseCsvList,
  signalBarSegments,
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
    assert.deepEqual(parseCsvList("Red Alfa, Red Beta , , "), ["Red Alfa", "Red Beta"]);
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
    assert.equal(sourceHealthTierLabel("failing"), "Alternativa");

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
      "Fuente 3 · Alternativa · Backup · 0/2 ok",
    );
  });

  it("calcula barras de señal honestas y diales de dos dígitos", () => {
    assert.deepEqual(
      signalBarSegments({ checks: 0, ok: 0, lastOkAt: null }),
      ["unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked"],
    );
    assert.deepEqual(
      signalBarSegments({ checks: 1, ok: 1, lastOkAt: "2026-12-23T12:00:00.000Z" }),
      ["ok", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked"],
    );
    assert.deepEqual(
      signalBarSegments({ checks: 2, ok: 0, lastOkAt: null }),
      ["fail", "fail", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked", "unchecked"],
    );
    assert.deepEqual(
      signalBarSegments({ checks: 10, ok: 5, lastOkAt: "2026-12-23T12:00:00.000Z" }),
      ["ok", "ok", "ok", "ok", "fail", "fail", "fail", "fail"],
    );
    assert.equal(formatDial(0), "01");
    assert.equal(formatDial(8), "09");
    assert.equal(formatDial(9), "10");
  });

  it("genera etiquetas accesibles y tooltips honestos para las 8 barras de señal", async () => {
    const { signalBarAriaLabel, signalBarTooltip } = await import("../src/agenda-helpers.ts");
    assert.equal(
      signalBarAriaLabel({ checks: 0, ok: 0, lastOkAt: null }),
      "Disponibilidad sin pruebas registradas",
    );
    assert.equal(
      signalBarAriaLabel({ checks: 4, ok: 3, lastOkAt: "2026-12-23T12:00:00.000Z" }),
      "Disponibilidad observada: 3 de 4 comprobaciones correctas",
    );
    assert.match(
      signalBarTooltip({ checks: 0, ok: 0, lastOkAt: null }),
      /Sin pruebas.*comprobación real/i,
    );
    assert.match(
      signalBarTooltip({ checks: 4, ok: 3, lastOkAt: "2026-12-23T12:00:00.000Z" }),
      /3 de 4 comprobaciones correctas/i,
    );
  });
});
