import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window as HappyWindow } from "happy-dom";
import type { AgendaEvent } from "@bootleague/domain";
import type { Api } from "../src/api.ts";

const testDir = dirname(fileURLToPath(import.meta.url));
const html = readFileSync(join(testDir, "../index.html"), "utf8");

type DomGlobals = {
  document: Document;
  window: Window & typeof globalThis;
  HTMLElement: typeof HTMLElement;
  HTMLButtonElement: typeof HTMLButtonElement;
  HTMLDetailsElement: typeof HTMLDetailsElement;
  HTMLFormElement: typeof HTMLFormElement;
  customElements: CustomElementRegistry;
  Event: typeof Event;
};

let saved: Partial<DomGlobals> = {};
let happyWindow: HappyWindow | undefined;

function installDom() {
  happyWindow = new HappyWindow({ url: "http://127.0.0.1/" });
  happyWindow.document.write(html);
  const { document, HTMLElement, HTMLButtonElement, HTMLDetailsElement, HTMLFormElement } = happyWindow;
  saved = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLDetailsElement: globalThis.HTMLDetailsElement,
    HTMLFormElement: globalThis.HTMLFormElement,
    customElements: globalThis.customElements,
    Event: globalThis.Event,
  };
  globalThis.document = document as unknown as Document;
  globalThis.window = happyWindow as unknown as Window & typeof globalThis;
  globalThis.HTMLElement = HTMLElement as unknown as typeof HTMLElement;
  globalThis.HTMLButtonElement = HTMLButtonElement as unknown as typeof HTMLButtonElement;
  globalThis.HTMLDetailsElement = HTMLDetailsElement as unknown as typeof HTMLDetailsElement;
  globalThis.HTMLFormElement = HTMLFormElement as unknown as typeof HTMLFormElement;
  globalThis.customElements = happyWindow.customElements as unknown as CustomElementRegistry;
  globalThis.Event = happyWindow.Event as unknown as typeof Event;
}

function restoreDom() {
  for (const key of Object.keys(saved) as (keyof DomGlobals)[]) {
    const value = saved[key];
    if (value !== undefined) {
      (globalThis as unknown as DomGlobals)[key] = value;
    }
  }
  saved = {};
  happyWindow?.happyDOM.close();
  happyWindow = undefined;
}

function makeEvent(id: string, title: string, startsAt: string, timeKnown = true): AgendaEvent {
  return {
    id,
    sport: "football",
    competition: "Liga",
    title,
    home: null,
    away: null,
    startsAt,
    timeKnown,
    durationEstMin: null,
    broadcasters: [],
    source: "manual",
    confidence: "confirmed",
  };
}

describe("Agenda: caducidad 150 min, toggle Ver terminados y refresco local cada 60 s", () => {
  let createAppState: typeof import("../src/app-state.ts").createAppState;
  let initAgenda: typeof import("../src/render-agenda.ts").initAgenda;
  let AGENDA_CLOCK_REFRESH_MS: number;
  let dom: typeof import("../src/dom.ts").dom;

  before(async () => {
    installDom();
    ({ createAppState } = await import("../src/app-state.ts"));
    ({ initAgenda, AGENDA_CLOCK_REFRESH_MS } = await import("../src/render-agenda.ts"));
    ({ dom } = await import("../src/dom.ts"));
  });

  after(() => {
    restoreDom();
  });

  it("oculta eventos terminados por defecto, conserva sin hora y mantiene la barra sin Ver terminados ni Limpiar", () => {
    const clockMs = Date.parse("2026-11-10T14:30:00.000Z"); // 15:30 Madrid
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "all";
    state.sessionRole = "lector";
    state.agendaEvents = [
      makeEvent("11111111-1111-4111-8111-111111111111", "Partido 13:00", "2026-11-10T12:00:00.000Z", true),
      makeEvent("22222222-2222-4222-8222-222222222222", "Partido 14:00", "2026-11-10T13:00:00.000Z", true),
      makeEvent("33333333-3333-4333-8333-333333333333", "Partido sin hora", "2026-11-01", false),
    ];

    let apiCalls = 0;
    state.api = {
      listEvents: async () => {
        apiCalls += 1;
        return { events: state.agendaEvents };
      },
      catalog: async () => {
        apiCalls += 1;
        return state.catalog;
      },
    } as unknown as Api;

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => clockMs, tickIntervalMs: 25 },
    );

    assert.equal(AGENDA_CLOCK_REFRESH_MS, 60_000);
    assert.equal(state.agendaShowFinished, false);
    assert.equal(document.querySelector("#agenda-show-finished"), null);
    assert.equal(document.querySelector("#agenda-filter-clear"), null);

    agenda.render();
    const titles = [...dom.agendaList.querySelectorAll(".agenda-title")].map((el) => el.textContent);
    assert.deepEqual(titles, ["Partido sin hora", "Partido 14:00"]);
    assert.equal(dom.channelCount.textContent, "2 eventos");
    assert.equal(apiCalls, 0);

    // Días en UI: solo Hoy y Mañana (sin chip Todos).
    const dayIds = [...dom.agendaDayChips.querySelectorAll<HTMLButtonElement>("button")].map((b) => b.dataset.day);
    assert.deepEqual(dayIds, ["today", "tomorrow"]);

    agenda.dispose();
  });

  it("refresca el reloj periódicamente mientras la pestaña Agenda está visible sin pedir al gateway", async () => {
    let clockMs = Date.parse("2026-11-10T14:29:00.000Z"); // 15:29 Madrid -> 13:00 sigue en directo
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "all";
    state.sessionRole = "lector";
    state.agendaEvents = [
      makeEvent("11111111-1111-4111-8111-111111111111", "Partido 13:00", "2026-11-10T12:00:00.000Z", true),
    ];

    let apiCalls = 0;
    state.api = {
      listEvents: async () => {
        apiCalls += 1;
        return { events: state.agendaEvents };
      },
      catalog: async () => {
        apiCalls += 1;
        return state.catalog;
      },
    } as unknown as Api;

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => clockMs, tickIntervalMs: 20 },
    );

    agenda.render();
    assert.equal(dom.agendaList.querySelectorAll(".agenda-item").length, 1);

    // Al activar el ticker y avanzar el reloj a las 15:30 Madrid, el evento caduca sin llamar al gateway.
    agenda.setVisible(true);
    clockMs = Date.parse("2026-11-10T14:30:00.000Z");
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(dom.agendaList.querySelectorAll(".agenda-item").length, 0);
    assert.equal(dom.agendaEmpty.hidden, false);
    assert.equal(apiCalls, 0);

    // Al salir de la pestaña Agenda se detiene el ticker.
    agenda.setVisible(false);
    agenda.dispose();
  });

  it("un tick sin cambios no repinta el DOM y conserva foco y <details> abierto; si caduca un evento, actualiza y restaura ambos", async () => {
    let clockMs = Date.parse("2026-11-10T14:28:00.000Z"); // 15:28 Madrid
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "all";
    state.sessionRole = "lector";

    const channels = [
      { id: "c1", name: "Canal Uno", aliases: [], group: "Deportes", broadcaster: "Red Arena", sports: ["football" as const] },
      { id: "c2", name: "Canal Dos", aliases: [], group: "Deportes", broadcaster: "Red Arena", sports: ["football" as const] },
      { id: "c3", name: "Canal Tres", aliases: [], group: "Deportes", broadcaster: "Red Arena", sports: ["football" as const] },
    ];
    const sources = channels.map((ch) => ({
      id: `src-${ch.id}`,
      channelId: ch.id,
      acestreamId: `sintetico-${ch.id}`,
      quality: "FHD" as const,
      label: null,
      priority: 0,
      health: { checks: 0, ok: 0, lastOkAt: null },
    }));
    const expiringEvent: AgendaEvent = {
      ...makeEvent("11111111-1111-4111-8111-111111111111", "Partido 13:00", "2026-11-10T12:00:00.000Z", true),
      broadcasters: ["Red Arena"],
    };
    const survivingEvent: AgendaEvent = {
      ...makeEvent("22222222-2222-4222-8222-222222222222", "Partido 16:00", "2026-11-10T15:00:00.000Z", true),
      broadcasters: ["Red Arena"],
    };

    state.catalog = { version: 1, channels, sources, events: [expiringEvent, survivingEvent] };
    state.agendaEvents = [expiringEvent, survivingEvent];

    let apiCalls = 0;
    state.api = {
      listEvents: async () => {
        apiCalls += 1;
        return { events: state.agendaEvents };
      },
      catalog: async () => {
        apiCalls += 1;
        return state.catalog;
      },
    } as unknown as Api;

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => clockMs, tickIntervalMs: 20 },
    );

    agenda.render();
    const survivingRowBefore = dom.agendaList.querySelector<HTMLLIElement>(`li[data-event-id="${survivingEvent.id}"]`);
    assert.ok(survivingRowBefore);
    const playBtnBefore = survivingRowBefore.querySelector<HTMLButtonElement>(".agenda-play");
    const detailsBefore = survivingRowBefore.querySelector<HTMLDetailsElement>("details.agenda-more-sources");
    assert.ok(playBtnBefore);
    assert.ok(detailsBefore);

    detailsBefore.open = true;
    playBtnBefore.focus();
    assert.equal(document.activeElement, playBtnBefore);
    assert.equal(detailsBefore.open, true);

    // Tick sin cambios de firma (15:29 Madrid: 13:00 sigue live y 16:00 sigue upcoming): NO repinta el DOM.
    agenda.setVisible(true);
    clockMs = Date.parse("2026-11-10T14:29:00.000Z");
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(dom.agendaList.querySelectorAll(".agenda-item").length, 2);
    assert.equal(
      dom.agendaList.querySelector(`li[data-event-id="${survivingEvent.id}"]`),
      survivingRowBefore,
      "Un tick sin cambios no debe destruir ni reconstruir el DOM",
    );
    assert.equal(document.activeElement, playBtnBefore);
    assert.equal(detailsBefore.open, true);
    assert.equal(apiCalls, 0);

    // Tick donde caduca el partido de las 13:00 (15:30 Madrid): sí actualiza la lista y conserva foco y <details>.
    clockMs = Date.parse("2026-11-10T14:30:00.000Z");
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(dom.agendaList.querySelectorAll(".agenda-item").length, 1);
    const survivingRowAfter = dom.agendaList.querySelector<HTMLLIElement>(`li[data-event-id="${survivingEvent.id}"]`);
    assert.ok(survivingRowAfter);
    const playBtnAfter = survivingRowAfter.querySelector<HTMLButtonElement>(".agenda-play");
    const detailsAfter = survivingRowAfter.querySelector<HTMLDetailsElement>("details.agenda-more-sources");
    assert.ok(playBtnAfter);
    assert.ok(detailsAfter);
    assert.equal(detailsAfter.open, true);
    assert.equal(document.activeElement, playBtnAfter);
    assert.equal(apiCalls, 0);

    agenda.setVisible(false);
    agenda.dispose();
  });

  it("oculta sub-chips con < 2 competiciones y limpia filtros de competición obsoletos sincronizando la URL", () => {
    const clockMs = Date.parse("2026-11-10T14:00:00.000Z");
    const filterModes: Array<"push" | "replace" | undefined> = [];
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "today";
    state.sessionRole = "lector";

    const agenda = initAgenda(
      state,
      {
        onPlayChannel() {},
        onCatalogUpdated() {},
        onFilterChange(mode) {
          filterModes.push(mode);
        },
      },
      { now: () => clockMs },
    );

    // Caso 1: deporte con 1 sola competición aunque venga competition en estado/URL -> oculta barra y limpia estado + URL.
    state.agendaSportGroup = "football";
    state.agendaCompetition = "premier-league";
    state.agendaEvents = [
      {
        ...makeEvent("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "Partido único", "2026-11-10T18:00:00.000Z", true),
        competition: "Premier League",
      },
    ];
    agenda.render();

    assert.equal(dom.agendaCompetitionChips.hidden, true);
    assert.equal(dom.agendaCompetitionChips.children.length, 0);
    assert.equal(state.agendaCompetition, "");
    assert.deepEqual(filterModes, ["replace"]);

    // Caso 2: deporte con 2 competiciones pero competición obsoleta en URL -> muestra las 2 válidas sin botón huérfano y limpia estado + URL.
    filterModes.length = 0;
    state.agendaSportGroup = "basketball";
    state.agendaCompetition = "competicion-obsoleta";
    state.agendaEvents = [
      {
        ...makeEvent("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Partido NBA", "2026-11-10T19:00:00.000Z", true),
        sport: "nba",
        competition: "NBA",
      },
      {
        ...makeEvent("cccccccc-cccc-4ccc-8ccc-cccccccccccc", "Partido Euroliga", "2026-11-10T20:00:00.000Z", true),
        sport: "other",
        competition: "Euroliga",
      },
    ];
    agenda.render();

    assert.equal(dom.agendaCompetitionChips.hidden, false);
    assert.equal(state.agendaCompetition, "");
    assert.deepEqual(filterModes, ["replace"]);
    const compKeys = [...dom.agendaCompetitionChips.querySelectorAll<HTMLButtonElement>("button")].map(
      (b) => b.dataset.competition,
    );
    assert.deepEqual(compKeys, ["euroliga", "nba"]);

    // Toggle en sub-chip: pulsar activa, volver a pulsar limpia sin botón "Todas" redundante.
    const nbaBtn = dom.agendaCompetitionChips.querySelector<HTMLButtonElement>('button[data-competition="nba"]');
    assert.ok(nbaBtn);
    nbaBtn.click();
    assert.equal(state.agendaCompetition, "nba");
    const nbaBtnActive = dom.agendaCompetitionChips.querySelector<HTMLButtonElement>('button[data-competition="nba"]');
    assert.equal(nbaBtnActive?.getAttribute("aria-pressed"), "true");
    nbaBtnActive?.click();
    assert.equal(state.agendaCompetition, "");

    agenda.dispose();
  });

  it("popover +N se abre hacia arriba cerca del borde inferior, cierra otros abiertos y responde a Escape y clic fuera", () => {
    const clockMs = Date.parse("2026-11-10T14:00:00.000Z");
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "today";
    state.sessionRole = "lector";
    state.catalog = {
      version: 1,
      channels: [
        { id: "c1", name: "Red Alfa 1", aliases: [], group: "Deportes", broadcaster: "Red Alfa", sports: ["football"] },
        { id: "c2", name: "Red Alfa 2", aliases: [], group: "Deportes", broadcaster: "Red Alfa", sports: ["football"] },
      ],
      sources: [
        { id: "s1", channelId: "c1", acestreamId: "1111111111111111111111111111111111111111", kind: "acestream", label: "HD", quality: "HD", health: { ok: 0, fail: 0, lastOkAt: null, lastFailAt: null, avgConnectMs: null } },
        { id: "s2", channelId: "c2", acestreamId: "2222222222222222222222222222222222222222", kind: "acestream", label: "HD", quality: "HD", health: { ok: 0, fail: 0, lastOkAt: null, lastFailAt: null, avgConnectMs: null } },
      ],
      events: [],
    };
    state.agendaEvents = [
      { ...makeEvent("dddddddd-dddd-4ddd-8ddd-dddddddddddd", "Evento 1", "2026-11-10T18:00:00.000Z", true), broadcasters: ["Red Alfa 1", "Red Alfa 2"] },
      { ...makeEvent("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee", "Evento 2", "2026-11-10T19:00:00.000Z", true), broadcasters: ["Red Alfa 1", "Red Alfa 2"] },
    ];

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => clockMs },
    );
    agenda.render();

    const detailsList = [...dom.agendaList.querySelectorAll<HTMLDetailsElement>("details.agenda-more-sources")];
    assert.equal(detailsList.length, 2);
    const [first, second] = detailsList as [HTMLDetailsElement, HTMLDetailsElement];
    const firstSummary = first.querySelector("summary")!;
    const secondSummary = second.querySelector("summary")!;

    // Simular primer evento arriba (abre hacia abajo) y segundo cerca del borde inferior (abre hacia arriba)
    const prevInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
    firstSummary.getBoundingClientRect = () => ({ top: 150, bottom: 186, left: 0, right: 32, width: 32, height: 36, x: 0, y: 150, toJSON: () => ({}) });
    secondSummary.getBoundingClientRect = () => ({ top: 760, bottom: 796, left: 0, right: 32, width: 32, height: 36, x: 0, y: 760, toJSON: () => ({}) });

    first.open = true;
    first.dispatchEvent(new Event("toggle"));
    assert.equal(first.dataset.drop, "down");

    // Abrir el segundo cierra el primero y decide apertura hacia arriba
    second.open = true;
    second.dispatchEvent(new Event("toggle"));
    assert.equal(first.open, false);
    assert.equal(second.dataset.drop, "up");

    // Escape cierra el popover abierto
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    assert.equal(second.open, false);

    // Clic fuera cierra el popover abierto
    second.open = true;
    second.dispatchEvent(new Event("toggle"));
    document.body.click();
    assert.equal(second.open, false);

    Object.defineProperty(window, "innerHeight", { value: prevInnerHeight, configurable: true });
    agenda.dispose();
  });
});
