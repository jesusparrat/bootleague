import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AGENDA_TIME_SLOT_LABELS,
  agendaEventTemporalStatus,
  agendaTimeSlot,
  currentMadridServiceDay,
  EVENT_RETENTION_AFTER_START_MS,
  filterVisibleAgendaEvents,
  formatMadrid,
  formatMadridServiceDay,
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

describe("caducidad temporal de Agenda (150 min)", () => {
  it("define EVENT_RETENTION_AFTER_START_MS en 150 minutos exactos", () => {
    assert.equal(EVENT_RETENTION_AFTER_START_MS, 150 * 60 * 1000);
  });

  it("evalúa 13:00 Madrid frente a 12:59, 13:00, 13:30, 15:29, 15:30 y 23:00 y respeta el toggle", () => {
    // 2026-11-10 en invierno (CET = UTC+1): 13:00 Madrid = 12:00Z
    const match1300 = { id: "m-1300", startsAt: "2026-11-10T12:00:00.000Z", timeKnown: true };
    const untimed = { id: "sin-hora", startsAt: "2026-11-01", timeKnown: false };
    const list = [match1300, untimed];

    const at1259 = new Date("2026-11-10T11:59:00.000Z");
    const at1300 = new Date("2026-11-10T12:00:00.000Z");
    const at1330 = new Date("2026-11-10T12:30:00.000Z");
    const at1529 = new Date("2026-11-10T14:29:00.000Z");
    const at1530 = new Date("2026-11-10T14:30:00.000Z");
    const at2300 = new Date("2026-11-10T22:00:00.000Z");

    assert.equal(agendaEventTemporalStatus(match1300, at1259), "upcoming");
    assert.equal(agendaEventTemporalStatus(match1300, at1300), "live");
    assert.equal(agendaEventTemporalStatus(match1300, at1330), "live");
    assert.equal(agendaEventTemporalStatus(match1300, at1529), "live");
    assert.equal(agendaEventTemporalStatus(match1300, at1530), "finished");
    assert.equal(agendaEventTemporalStatus(match1300, at2300), "finished");
    assert.equal(agendaEventTemporalStatus(untimed, at2300), "unknown");

    assert.deepEqual(filterVisibleAgendaEvents(list, at1259, false).map((e) => e.id), ["m-1300", "sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at1330, false).map((e) => e.id), ["m-1300", "sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at1529, false).map((e) => e.id), ["m-1300", "sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at1530, false).map((e) => e.id), ["sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at2300, false).map((e) => e.id), ["sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at1530, true).map((e) => e.id), ["m-1300", "sin-hora"]);
    assert.deepEqual(filterVisibleAgendaEvents(list, at2300, true).map((e) => e.id), ["m-1300", "sin-hora"]);
  });

  it("gestiona eventos de madrugada y cambios de hora DST verano e invierno en tiempo real transcurrido", () => {
    // Madrugada CET: 01:00 Madrid del 11 nov = 2026-11-11T00:00:00Z -> termina a las 03:30 Madrid (02:30Z)
    const madrugada = { id: "mad", startsAt: "2026-11-11T00:00:00.000Z", timeKnown: true };
    assert.equal(agendaEventTemporalStatus(madrugada, new Date("2026-11-11T02:29:00.000Z")), "live");
    assert.equal(agendaEventTemporalStatus(madrugada, new Date("2026-11-11T02:30:00.000Z")), "finished");
    assert.deepEqual(filterVisibleAgendaEvents([madrugada], new Date("2026-11-11T02:29:00.000Z"), false).map((e) => e.id), ["mad"]);
    assert.deepEqual(filterVisibleAgendaEvents([madrugada], new Date("2026-11-11T02:30:00.000Z"), false), []);

    // DST verano (2026-03-29, salto 02:00 -> 03:00): inicio 01:00 CET (00:00Z), 150 min reales = 02:30Z (04:30 CEST)
    const springDst = { id: "dst-verano", startsAt: "2026-03-29T00:00:00.000Z", timeKnown: true };
    assert.equal(agendaEventTemporalStatus(springDst, new Date("2026-03-29T02:29:00.000Z")), "live");
    assert.equal(agendaEventTemporalStatus(springDst, new Date("2026-03-29T02:30:00.000Z")), "finished");
    assert.deepEqual(filterVisibleAgendaEvents([springDst], new Date("2026-03-29T02:29:00.000Z"), false).map((e) => e.id), ["dst-verano"]);
    assert.deepEqual(filterVisibleAgendaEvents([springDst], new Date("2026-03-29T02:30:00.000Z"), false), []);

    // DST invierno (2026-10-25, atraso 03:00 -> 02:00): inicio 02:00 CEST (00:00Z), 150 min reales = 02:30Z (03:30 CET)
    const autumnDst = { id: "dst-invierno", startsAt: "2026-10-25T00:00:00.000Z", timeKnown: true };
    assert.equal(agendaEventTemporalStatus(autumnDst, new Date("2026-10-25T02:29:00.000Z")), "live");
    assert.equal(agendaEventTemporalStatus(autumnDst, new Date("2026-10-25T02:30:00.000Z")), "finished");
    assert.deepEqual(filterVisibleAgendaEvents([autumnDst], new Date("2026-10-25T02:29:00.000Z"), false).map((e) => e.id), ["dst-invierno"]);
    assert.deepEqual(filterVisibleAgendaEvents([autumnDst], new Date("2026-10-25T02:30:00.000Z"), false), []);
  });
});

describe("paridad temporal Agenda: franjas (Tarde/Noche/Madrugada) y cabeceras relativas", () => {
  it("clasifica límites de franja 08:00-19:59 Tarde, 20:00-23:59 Noche, 00:00-07:59 Madrugada y sin hora null", () => {
    // Invierno CET (UTC+1):
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26T07:00:00.000Z", timeKnown: true }), "tarde"); // 08:00 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26T18:59:00.000Z", timeKnown: true }), "tarde"); // 19:59 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26T19:00:00.000Z", timeKnown: true }), "noche"); // 20:00 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26T22:59:00.000Z", timeKnown: true }), "noche"); // 23:59 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26T23:00:00.000Z", timeKnown: true }), "madrugada"); // 00:00 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-27T06:59:00.000Z", timeKnown: true }), "madrugada"); // 07:59 Madrid
    assert.equal(agendaTimeSlot({ startsAt: "2026-12-26", timeKnown: false }), null);
    assert.equal(agendaTimeSlot({ startsAt: "invalida", timeKnown: true }), null);

    assert.deepEqual(AGENDA_TIME_SLOT_LABELS, {
      tarde: "Tarde",
      noche: "Noche",
      madrugada: "Madrugada",
    });
  });

  it("calcula currentMadridServiceDay en el límite 07:59 / 08:00 y formatea Hoy, Mañana, Ayer y fecha abreviada", () => {
    // 2026-12-26 07:59 CET = 06:59Z -> día de servicio 2026-12-25
    assert.equal(currentMadridServiceDay(Date.parse("2026-12-26T06:59:00.000Z")), "2026-12-25");
    // 2026-12-26 08:00 CET = 07:00Z -> día de servicio 2026-12-26
    assert.equal(currentMadridServiceDay(Date.parse("2026-12-26T07:00:00.000Z")), "2026-12-26");

    assert.equal(formatMadridServiceDay("2026-12-26", "2026-12-26"), "Hoy");
    assert.equal(formatMadridServiceDay("2026-12-27", "2026-12-26"), "Mañana");
    assert.equal(formatMadridServiceDay("2026-12-25", "2026-12-26"), "Ayer");
    assert.equal(formatMadridServiceDay("sin-fecha", "2026-12-26"), "Fecha por confirmar");

    const other = formatMadridServiceDay("2026-12-30", "2026-12-26");
    assert.match(other, /^Miércoles/i);
    assert.ok(!other.endsWith("."), "La fecha abreviada no debe terminar en punto");
  });

  it("agrupa por Tarde, Noche, Madrugada, untimed al final y respeta DST de octubre en orden real", () => {
    const now = Date.parse("2026-10-24T14:00:00.000Z"); // 16:00 CEST -> service day 2026-10-24
    const events = [
      { id: "ayer", startsAt: "2026-10-23T18:00:00.000Z", timeKnown: true }, // 20:00 CEST -> ayer noche
      { id: "hoy-tarde", startsAt: "2026-10-24T15:00:00.000Z", timeKnown: true }, // 17:00 CEST
      { id: "hoy-noche", startsAt: "2026-10-24T19:00:00.000Z", timeKnown: true }, // 21:00 CEST
      // Cambio a invierno 25 oct: 02:30+02:00 (00:30Z) ocurre ANTES que 02:15+01:00 (01:15Z)
      { id: "mad-cet", startsAt: "2026-10-25T02:15:00+01:00", timeKnown: true },
      { id: "mad-cest", startsAt: "2026-10-25T02:30:00+02:00", timeKnown: true },
      { id: "hoy-sin-hora", startsAt: "2026-10-24", timeKnown: false },
      { id: "manana-tarde", startsAt: "2026-10-25T16:00:00.000Z", timeKnown: true }, // 17:00 CET
      { id: "sin-fecha", startsAt: "fecha-rota", timeKnown: true },
    ];

    const groups = groupEventsByMadridServiceDay(events, now);
    assert.deepEqual(
      groups.map((g) => ({ day: g.serviceDay, label: g.label })),
      [
        { day: "2026-10-23", label: "Ayer" },
        { day: "2026-10-24", label: "Hoy" },
        { day: "2026-10-25", label: "Mañana" },
        { day: "sin-fecha", label: "Fecha por confirmar" },
      ],
    );

    const hoy = groups[1]!;
    assert.deepEqual(hoy.tarde.map((e) => e.id), ["hoy-tarde"]);
    assert.deepEqual(hoy.noche.map((e) => e.id), ["hoy-noche"]);
    assert.deepEqual(hoy.madrugada.map((e) => e.id), ["mad-cest", "mad-cet"]);
    assert.deepEqual(hoy.untimed.map((e) => e.id), ["hoy-sin-hora"]);
  });
});
