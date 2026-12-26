import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatMadrid,
  groupEventsByMadridServiceDay,
  madridServiceDayInfo,
} from "../src/time.ts";

describe("día de servicio Europe/Madrid (08:00-07:59)", () => {
  it("clasifica medianoche y límites 07:59 / 08:00 en horario de invierno (CET, UTC+1)", () => {
    // 2026-01-15 00:00 Madrid = 2026-01-14T23:00:00Z -> madrugada del 14
    const midnight = madridServiceDayInfo({ startsAt: "2026-01-14T23:00:00.000Z", timeKnown: true });
    assert.equal(midnight.serviceDay, "2026-01-14");
    assert.equal(midnight.isMadrugada, true);

    // 2026-01-15 07:59 Madrid = 2026-01-15T06:59:00Z -> madrugada del 14
    const beforeCutoff = madridServiceDayInfo({ startsAt: "2026-01-15T06:59:00.000Z", timeKnown: true });
    assert.equal(beforeCutoff.serviceDay, "2026-01-14");
    assert.equal(beforeCutoff.isMadrugada, true);

    // 2026-01-15 08:00 Madrid = 2026-01-15T07:00:00Z -> día 15 diurno
    const atCutoff = madridServiceDayInfo({ startsAt: "2026-01-15T07:00:00.000Z", timeKnown: true });
    assert.equal(atCutoff.serviceDay, "2026-01-15");
    assert.equal(atCutoff.isMadrugada, false);
  });

  it("respeta los cambios de horario de verano e invierno (DST) en Europe/Madrid", () => {
    // Cambio a verano (2026-03-29): tras las 01:00Z son las 03:00 CEST (UTC+2)
    const springMadrugada = madridServiceDayInfo({ startsAt: "2026-03-29T05:59:00.000Z", timeKnown: true });
    assert.equal(springMadrugada.serviceDay, "2026-03-28");
    assert.equal(springMadrugada.isMadrugada, true);

    const springMorning = madridServiceDayInfo({ startsAt: "2026-03-29T06:00:00.000Z", timeKnown: true });
    assert.equal(springMorning.serviceDay, "2026-03-29");
    assert.equal(springMorning.isMadrugada, false);

    // Cambio a invierno (2026-10-25): tras las 01:00Z son las 02:00 CET (UTC+1)
    const autumnMadrugada = madridServiceDayInfo({ startsAt: "2026-10-25T06:59:00.000Z", timeKnown: true });
    assert.equal(autumnMadrugada.serviceDay, "2026-10-24");
    assert.equal(autumnMadrugada.isMadrugada, true);

    const autumnMorning = madridServiceDayInfo({ startsAt: "2026-10-25T07:00:00.000Z", timeKnown: true });
    assert.equal(autumnMorning.serviceDay, "2026-10-25");
    assert.equal(autumnMorning.isMadrugada, false);
  });

  it("agrupa varios días consecutivos con orden 08:00-23:59 y luego Madrugada 00:00-07:59", () => {
    const events = [
      { id: "d1-mad-late", startsAt: "2026-11-11T01:30:00.000Z", timeKnown: true }, // 02:30 Madrid -> día 10 madrugada
      { id: "d1-night", startsAt: "2026-11-10T20:00:00.000Z", timeKnown: true },    // 21:00 Madrid -> día 10 diurno
      { id: "d1-mad-early", startsAt: "2026-11-10T23:15:00.000Z", timeKnown: true }, // 00:15 Madrid -> día 10 madrugada
      { id: "d1-morning", startsAt: "2026-11-10T10:00:00.000Z", timeKnown: true },  // 11:00 Madrid -> día 10 diurno
      { id: "d2-day", startsAt: "2026-11-11T15:00:00.000Z", timeKnown: true },      // 16:00 Madrid -> día 11 diurno
    ];

    const groups = groupEventsByMadridServiceDay(events);
    assert.equal(groups.length, 2);

    assert.equal(groups[0]?.serviceDay, "2026-11-10");
    assert.deepEqual(groups[0]?.daytime.map((e) => e.id), ["d1-morning", "d1-night"]);
    assert.deepEqual(groups[0]?.madrugada.map((e) => e.id), ["d1-mad-early", "d1-mad-late"]);

    assert.equal(groups[1]?.serviceDay, "2026-11-11");
    assert.deepEqual(groups[1]?.daytime.map((e) => e.id), ["d2-day"]);
    assert.deepEqual(groups[1]?.madrugada, []);
  });

  it("nunca mete eventos con timeKnown=false en Madrugada y mantiene hora por confirmar", () => {
    const events = [
      { id: "untimed", startsAt: "2026-11-10", timeKnown: false },
      { id: "timed", startsAt: "2026-11-10T17:00:00.000Z", timeKnown: true },
    ];
    const groups = groupEventsByMadridServiceDay(events);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0]?.madrugada, []);
    assert.deepEqual(groups[0]?.untimed.map((e) => e.id), ["untimed"]);
    assert.deepEqual(groups[0]?.daytime.map((e) => e.id), ["timed"]);
    assert.match(formatMadrid(events[0]!), /hora por confirmar/);
  });
});
