import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatSourceHealth,
  madridDateTimeToUtcIso,
  parseAgendaImportPayload,
  parseCsvList,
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
});
