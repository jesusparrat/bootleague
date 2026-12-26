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

  it("oculta eventos terminados por defecto, conserva sin hora y los muestra al activar Ver terminados", () => {
    const clockMs = Date.parse("2026-11-10T14:30:00.000Z"); // 15:30 Madrid
    const state = createAppState();
    state.activeDeskTab = "agenda";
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

    agenda.render();
    let titles = [...dom.agendaList.querySelectorAll(".agenda-title")].map((el) => el.textContent);
    assert.deepEqual(titles, ["Partido sin hora", "Partido 14:00"]);
    assert.equal(dom.channelCount.textContent, "2 eventos");

    // Activar "Ver terminados" muestra el evento de las 13:00 sin pedir nada al gateway.
    dom.agendaShowFinished.checked = true;
    dom.agendaShowFinished.dispatchEvent(new Event("change", { bubbles: true }));
    titles = [...dom.agendaList.querySelectorAll(".agenda-title")].map((el) => el.textContent);
    assert.deepEqual(titles, ["Partido sin hora", "Partido 13:00", "Partido 14:00"]);
    assert.equal(dom.channelCount.textContent, "3 eventos");
    assert.equal(apiCalls, 0);

    // Desactivar vuelve a ocultarlo.
    dom.agendaShowFinished.checked = false;
    dom.agendaShowFinished.dispatchEvent(new Event("change", { bubbles: true }));
    titles = [...dom.agendaList.querySelectorAll(".agenda-title")].map((el) => el.textContent);
    assert.deepEqual(titles, ["Partido sin hora", "Partido 14:00"]);
    assert.equal(apiCalls, 0);

    agenda.dispose();
  });

  it("refresca el reloj periódicamente mientras la pestaña Agenda está visible sin pedir al gateway", async () => {
    let clockMs = Date.parse("2026-11-10T14:29:00.000Z"); // 15:29 Madrid -> 13:00 sigue en directo
    const state = createAppState();
    state.activeDeskTab = "agenda";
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
});
