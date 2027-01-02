import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window as HappyWindow } from "happy-dom";
import type { AgendaEvent } from "@bootleague/domain";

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

describe("Web Agenda: paridad de cabeceras relativas (Hoy/Mañana/Ayer) y franjas (Tarde/Noche/Madrugada)", () => {
  let createAppState: typeof import("../src/app-state.ts").createAppState;
  let initAgenda: typeof import("../src/render-agenda.ts").initAgenda;
  let dom: typeof import("../src/dom.ts").dom;

  before(async () => {
    installDom();
    ({ createAppState } = await import("../src/app-state.ts"));
    ({ initAgenda } = await import("../src/render-agenda.ts"));
    ({ dom } = await import("../src/dom.ts"));
  });

  after(() => {
    restoreDom();
  });

  it("pinta Hoy, Mañana, Ayer, Fecha por confirmar y las franjas Tarde, Noche y Madrugada con sin hora al final", () => {
    // 2026-12-26 12:00 CET (11:00Z) -> día de servicio 2026-12-26
    const nowMs = Date.parse("2026-12-26T11:00:00.000Z");
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "all";
    state.sessionRole = "lector";
    state.agendaShowFinished = true;
    state.agendaEvents = [
      makeEvent({
        id: "ev-ayer",
        title: "Partido Ayer",
        startsAt: "2026-12-25T19:00:00.000Z", // 20:00 CET -> Ayer Noche
      }),
      makeEvent({
        id: "ev-tarde",
        title: "Partido Tarde",
        startsAt: "2026-12-26T15:00:00.000Z", // 16:00 CET -> Hoy Tarde
        broadcasters: ["Red Arena"],
        confidence: "tentative",
      }),
      makeEvent({
        id: "ev-noche",
        title: "Partido Noche",
        startsAt: "2026-12-26T20:00:00.000Z", // 21:00 CET -> Hoy Noche
      }),
      makeEvent({
        id: "ev-madrugada",
        sport: "nba",
        competition: "NBA",
        title: "Partido Madrugada",
        startsAt: "2026-12-27T01:00:00.000Z", // 02:00 CET -> Hoy Madrugada
      }),
      makeEvent({
        id: "ev-sin-hora",
        title: "Partido Sin Hora",
        startsAt: "2026-12-26",
        timeKnown: false,
      }),
      makeEvent({
        id: "ev-manana",
        title: "Partido Mañana",
        startsAt: "2026-12-27T17:00:00.000Z", // 18:00 CET -> Mañana Tarde
      }),
      makeEvent({
        id: "ev-sin-fecha",
        title: "Partido Sin Fecha",
        startsAt: "sin-fecha",
        timeKnown: false,
      }),
    ];

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => nowMs },
    );
    agenda.render();

    const dayHeadings = [...dom.agendaList.querySelectorAll(".agenda-day-heading")].map((el) => el.textContent);
    assert.deepEqual(dayHeadings, ["Ayer", "Hoy", "Mañana", "Fecha por confirmar"]);

    const items = [...dom.agendaList.children].map((el) => {
      if (el.classList.contains("agenda-day-heading")) return `DAY:${el.textContent}`;
      if (el.classList.contains("agenda-slot-heading")) return `SLOT:${el.textContent}`;
      return `EVENT:${el.querySelector(".agenda-title")?.textContent}`;
    });

    assert.deepEqual(items, [
      "DAY:Ayer",
      "SLOT:Noche",
      "EVENT:Partido Ayer",
      "DAY:Hoy",
      "SLOT:Tarde",
      "EVENT:Partido Tarde",
      "SLOT:Noche",
      "EVENT:Partido Noche",
      "SLOT:Madrugada",
      "EVENT:Partido Madrugada",
      "EVENT:Partido Sin Hora",
      "DAY:Mañana",
      "SLOT:Tarde",
      "EVENT:Partido Mañana",
      "DAY:Fecha por confirmar",
      "EVENT:Partido Sin Fecha",
    ]);

    const provisionalMeta = dom.agendaList.querySelector('li[data-event-id="ev-tarde"] .agenda-meta')?.textContent ?? "";
    assert.match(provisionalMeta, /provisional/);

    agenda.dispose();
  });

  it("actualiza las cabeceras relativas cuando el reloj cruza las 08:00 Europe/Madrid", async () => {
    // 2026-12-26 07:59 CET = 06:59Z -> service day 2026-12-25 (evento del 26 es Mañana)
    let clockMs = Date.parse("2026-12-26T06:59:00.000Z");
    const state = createAppState();
    state.activeDeskTab = "agenda";
    state.agendaDay = "all";
    state.sessionRole = "lector";
    state.agendaEvents = [
      makeEvent({
        id: "ev-cutoff",
        title: "Partido 12:00",
        startsAt: "2026-12-26T11:00:00.000Z", // 12:00 CET -> service day 2026-12-26
      }),
    ];

    const agenda = initAgenda(
      state,
      { onPlayChannel() {}, onCatalogUpdated() {} },
      { now: () => clockMs, tickIntervalMs: 20 },
    );
    agenda.render();
    assert.equal(dom.agendaList.querySelector(".agenda-day-heading")?.textContent, "Mañana");

    // Cruza 08:00 CET (07:00Z): pasa a ser Hoy sin llamadas de red.
    agenda.setVisible(true);
    clockMs = Date.parse("2026-12-26T07:00:00.000Z");
    await new Promise((resolve) => setTimeout(resolve, 60));

    assert.equal(dom.agendaList.querySelector(".agenda-day-heading")?.textContent, "Hoy");

    agenda.setVisible(false);
    agenda.dispose();
  });
});
