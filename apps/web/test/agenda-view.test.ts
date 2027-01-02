import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { currentMadridServiceDay, type AgendaEvent, type Channel } from "@bootleague/domain";
import {
  canonicalCompetitionDisplay,
  classifyAgendaSportGroup,
  countTodayEventsByChannel,
  extractCompetitionOptions,
  filterAgendaEventsForView,
  formatCompactChannelLabel,
  formatHumanAgendaTime,
  isValidIsoCalendarDay,
  matchesAgendaSearch,
  shiftIsoCalendarDay,
} from "../src/agenda-view.ts";

function makeEvent(partial: Partial<AgendaEvent> & Pick<AgendaEvent, "id" | "title" | "startsAt">): AgendaEvent {
  return {
    sport: "football",
    competition: "Liga Nacional",
    home: null,
    away: null,
    timeKnown: true,
    durationEstMin: null,
    broadcasters: [],
    source: "manual",
    confidence: "confirmed",
    ...partial,
  };
}

describe("agenda-view (día de servicio Madrid, grupos visuales, competiciones y horas humanas)", () => {
  it("shiftIsoCalendarDay y validación de fechas cubren cambio de mes, año bisiesto y rechazo de inválidas", () => {
    assert.equal(shiftIsoCalendarDay("2026-12-31", 1), "2027-01-01");
    assert.equal(shiftIsoCalendarDay("2024-02-28", 1), "2024-02-29");
    assert.equal(shiftIsoCalendarDay("2025-02-28", 1), "2025-03-01");
    assert.equal(isValidIsoCalendarDay("2026-12-30"), true);
    assert.equal(isValidIsoCalendarDay("2026-02-30"), false);
    assert.equal(isValidIsoCalendarDay("2026-13-01"), false);
    assert.equal(isValidIsoCalendarDay("not-a-date"), false);
  });

  it("clasifica visualmente Baloncesto (NBA/Euroliga/ACB) y Motor (F1/MotoGP) sin cambiar SPORTS", () => {
    assert.equal(classifyAgendaSportGroup({ sport: "nba", competition: "NBA" }), "basketball");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "Euroliga · J20" }), "basketball");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "EuroLeague" }), "basketball");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "Liga Endesa" }), "basketball");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "ACB" }), "basketball");
    assert.equal(classifyAgendaSportGroup({ sport: "f1", competition: "Fórmula 1" }), "motor");
    assert.equal(classifyAgendaSportGroup({ sport: "motogp", competition: "MotoGP" }), "motor");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "Moto GP" }), "motor");
    assert.equal(classifyAgendaSportGroup({ sport: "tennis", competition: "ATP 1000" }), "tennis");
    assert.equal(classifyAgendaSportGroup({ sport: "nfl", competition: "NFL" }), "nfl");
    assert.equal(classifyAgendaSportGroup({ sport: "other", competition: "Saltos de esquí" }), "other");
  });

  it("normaliza competiciones sin duplicados ni colisiones parciales, usando solo event.competition", () => {
    assert.deepEqual(canonicalCompetitionDisplay("ACB"), { key: "liga-endesa", label: "Liga Endesa" });
    assert.deepEqual(canonicalCompetitionDisplay("Liga Endesa · J14"), { key: "liga-endesa", label: "Liga Endesa" });
    assert.deepEqual(canonicalCompetitionDisplay("EuroLeague"), { key: "euroliga", label: "Euroliga" });
    assert.deepEqual(canonicalCompetitionDisplay("Euroliga · J20"), { key: "euroliga", label: "Euroliga" });
    assert.deepEqual(canonicalCompetitionDisplay("Formula 1"), { key: "f1", label: "Fórmula 1" });
    assert.deepEqual(canonicalCompetitionDisplay("Premier League · J18"), { key: "premier-league", label: "Premier League" });

    const events = [
      makeEvent({ id: "1", sport: "other", competition: "ACB", title: "Real Madrid - Barça", startsAt: "2026-12-30T19:00:00Z" }),
      makeEvent({ id: "2", sport: "other", competition: "Liga Endesa · J14", title: "Unicaja - Valencia", startsAt: "2026-12-30T20:00:00Z" }),
      makeEvent({ id: "3", sport: "other", competition: "EuroLeague", title: "Baskonia - Efes", startsAt: "2026-12-30T19:30:00Z" }),
      makeEvent({ id: "4", sport: "nba", competition: "NBA", title: "Celtics - Lakers", startsAt: "2026-12-31T01:00:00Z" }),
    ];
    const comps = extractCompetitionOptions(events, "basketball");
    assert.deepEqual(comps, [
      { key: "liga-endesa", label: "Liga Endesa", count: 2 },
      { key: "euroliga", label: "Euroliga", count: 1 },
      { key: "nba", label: "NBA", count: 1 },
    ]);
  });

  it("filtra Hoy / Mañana / Todos respetando frontera 07:59-08:00 Madrid y cambios de horario verano/invierno", () => {
    // Invierno (CET, UTC+1): 2026-12-30 07:59 CET = 06:59Z -> día de servicio 2026-12-29
    const beforeCutoff = Date.parse("2026-12-30T06:59:00.000Z");
    const afterCutoff = Date.parse("2026-12-30T07:00:00.000Z");
    assert.equal(currentMadridServiceDay(beforeCutoff), "2026-12-29");
    assert.equal(currentMadridServiceDay(afterCutoff), "2026-12-30");

    // Verano (CEST, UTC+2): 2026-07-15 07:59 CEST = 05:59Z -> 2026-07-14; 08:00 CEST = 06:00Z -> 2026-07-15
    assert.equal(currentMadridServiceDay(Date.parse("2026-07-15T05:59:00.000Z")), "2026-07-14");
    assert.equal(currentMadridServiceDay(Date.parse("2026-07-15T06:00:00.000Z")), "2026-07-15");

    const nowMs = Date.parse("2026-12-30T15:00:00.000Z"); // 16:00 CET -> Hoy = 2026-12-30, Mañana = 2026-12-31
    const events: AgendaEvent[] = [
      makeEvent({ id: "today-eve", title: "Evento Hoy Noche", startsAt: "2026-12-30T19:30:00.000Z" }), // 20:30 CET
      makeEvent({ id: "today-madrugada", sport: "nba", competition: "NBA", title: "NBA Madrugada", startsAt: "2026-12-31T01:00:00.000Z" }), // 02:00 CET -> servicio 30 dic
      makeEvent({ id: "tomorrow-eve", sport: "f1", competition: "Fórmula 1", title: "GP Mañana", startsAt: "2026-12-31T14:00:00.000Z" }), // 15:00 CET -> servicio 31 dic
      makeEvent({ id: "untimed-tomorrow", sport: "tennis", competition: "ATP", title: "Sin hora", startsAt: "2026-12-31", timeKnown: false }),
    ];

    const todayOnly = filterAgendaEventsForView(
      events,
      { day: "today", sportGroup: "", competition: "", from: "", to: "", showFinished: false },
      nowMs,
    );
    assert.deepEqual(todayOnly.map((e) => e.id), ["today-eve", "today-madrugada"]);

    const tomorrowOnly = filterAgendaEventsForView(
      events,
      { day: "tomorrow", sportGroup: "", competition: "", from: "", to: "", showFinished: false },
      nowMs,
    );
    assert.deepEqual(tomorrowOnly.map((e) => e.id), ["tomorrow-eve", "untimed-tomorrow"]);

    const allWithRange = filterAgendaEventsForView(
      events,
      { day: "all", sportGroup: "", competition: "", from: "2026-12-31", to: "2026-12-31", showFinished: false },
      nowMs,
    );
    assert.deepEqual(allWithRange.map((e) => e.id), ["tomorrow-eve", "untimed-tomorrow"]);
  });

  it("formatea horas humanas HH:MM sin fecha ni (Madrid) y mantiene Hora por confirmar", () => {
    assert.equal(formatHumanAgendaTime({ startsAt: "2026-12-30T19:30:00.000Z", timeKnown: true }), "20:30");
    assert.equal(formatHumanAgendaTime({ startsAt: "2026-07-15T19:30:00.000Z", timeKnown: true }), "21:30");
    assert.equal(formatHumanAgendaTime({ startsAt: "2026-12-30T23:00:00.000Z", timeKnown: true }), "00:00");
    assert.equal(formatHumanAgendaTime({ startsAt: "2026-12-30", timeKnown: false }), "Hora por confirmar");
  });

  it("formatCompactChannelLabel abrevia nombres largos preservando siempre el número final de canal", () => {
    assert.equal(formatCompactChannelLabel("Red Alfa 1"), "Red Alfa 1");
    assert.equal(formatCompactChannelLabel("NBA TV"), "NBA TV");
    assert.equal(formatCompactChannelLabel("Canal Sur 4K"), "Canal Sur 4K");
    assert.equal(formatCompactChannelLabel("Alfa Baloncesto"), "Alfa Bal.");
    assert.equal(formatCompactChannelLabel("Alfa Baloncesto 2"), "Alfa Bal. 2");
    assert.equal(formatCompactChannelLabel("Red Liga De Campeones 2"), "Red Camp. 2");
    assert.equal(formatCompactChannelLabel("Red Liga De Campeones 3"), "Red Camp. 3");
    assert.equal(formatCompactChannelLabel("A+ Deportes 3"), "A+ Deportes 3");
    assert.equal(formatCompactChannelLabel("Red Deportes 10"), "Red Dep. 10");
    assert.equal(formatCompactChannelLabel("Canal Deporte 10"), "Canal Depo… 10");
    const longGeneric = formatCompactChannelLabel("Canal Deportivo Super Largo 7");
    assert.equal(longGeneric.endsWith(" 7"), true);
    assert.ok(longGeneric.length <= 14);
  });

  it("busca en Agenda por equipo, competición, emisora o canal del catálogo y cuenta eventos de hoy por canal", () => {
    const nowMs = Date.parse("2026-12-30T15:00:00.000Z");
    const channels: Channel[] = [
      {
        id: "ch-basket-1",
        name: "Red Baloncesto",
        aliases: ["Red Basket"],
        group: "Baloncesto",
        broadcaster: "Red Baloncesto",
        sports: ["nba"],
      },
      {
        id: "ch-basket-2",
        name: "Red Baloncesto 2",
        aliases: [],
        group: "Baloncesto",
        broadcaster: "Red Baloncesto 2",
        sports: ["nba"],
      },
      {
        id: "ch-liga",
        name: "Estadio Liga",
        aliases: ["Liga Canal"],
        group: "Fútbol",
        broadcaster: "Estadio Liga",
        sports: ["football"],
      },
    ];
    const events: AgendaEvent[] = [
      makeEvent({
        id: "ev-1",
        sport: "football",
        competition: "LaLiga",
        title: "Atlético Norte - Deportivo Sur",
        startsAt: "2026-12-30T19:00:00.000Z",
        broadcasters: ["Liga Canal"],
      }),
      makeEvent({
        id: "ev-2",
        sport: "other",
        competition: "ACB",
        title: "Club Málaga - Club Valencia",
        startsAt: "2026-12-30T20:00:00.000Z",
        broadcasters: ["Red Baloncesto"],
      }),
      makeEvent({
        id: "ev-3",
        sport: "nba",
        competition: "NBA",
        title: "Boston - Miami",
        startsAt: "2026-12-30T21:00:00.000Z",
        broadcasters: ["Red Baloncesto 2"],
      }),
      makeEvent({
        id: "ev-tomorrow",
        sport: "football",
        competition: "LaLiga",
        title: "Evento Mañana",
        startsAt: "2026-12-31T19:00:00.000Z",
        broadcasters: ["Liga Canal"],
      }),
    ];

    // Búsqueda por equipo (sin tildes / insensible a mayúsculas)
    assert.equal(matchesAgendaSearch(events[0]!, "atletico", channels), true);
    assert.equal(matchesAgendaSearch(events[1]!, "atletico", channels), false);

    // Búsqueda por competición canónica ("Liga Endesa" aunque el evento ponga "ACB")
    const byComp = filterAgendaEventsForView(
      events,
      { day: "today", sportGroup: "", competition: "", from: "", to: "", showFinished: false, query: "Liga Endesa" },
      nowMs,
      channels,
    );
    assert.deepEqual(byComp.map((e) => e.id), ["ev-2"]);

    // Búsqueda por nombre del canal emisor (aunque broadcaster sea un alias)
    const byChannelName = filterAgendaEventsForView(
      events,
      { day: "today", sportGroup: "", competition: "", from: "", to: "", showFinished: false, query: "Estadio Liga" },
      nowMs,
      channels,
    );
    assert.deepEqual(byChannelName.map((e) => e.id), ["ev-1"]);

    // Filtro exacto por channelId separa "Red Baloncesto" de "Red Baloncesto 2"
    const exactChannel = filterAgendaEventsForView(
      events,
      { day: "today", sportGroup: "", competition: "", from: "", to: "", showFinished: false, channelId: "ch-basket-1" },
      nowMs,
      channels,
    );
    assert.deepEqual(exactChannel.map((e) => e.id), ["ev-2"]);

    // countTodayEventsByChannel solo cuenta eventos de hoy
    const counts = countTodayEventsByChannel(events, channels, nowMs);
    assert.equal(counts.get("ch-liga"), 1);
    assert.equal(counts.get("ch-basket-1"), 1);
    assert.equal(counts.get("ch-basket-2"), 1);
  });
});
