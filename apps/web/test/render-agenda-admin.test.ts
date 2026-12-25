import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { parseHTML } from "linkedom";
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
};

let saved: Partial<DomGlobals> = {};

function installDom() {
  const { document, window, HTMLElement, HTMLButtonElement, HTMLDetailsElement, HTMLFormElement } = parseHTML(html);
  saved = {
    document: globalThis.document,
    window: globalThis.window,
    HTMLElement: globalThis.HTMLElement,
    HTMLButtonElement: globalThis.HTMLButtonElement,
    HTMLDetailsElement: globalThis.HTMLDetailsElement,
    HTMLFormElement: globalThis.HTMLFormElement,
    customElements: globalThis.customElements,
  };
  globalThis.document = document as unknown as Document;
  globalThis.window = window as unknown as Window & typeof globalThis;
  globalThis.HTMLElement = HTMLElement;
  globalThis.HTMLButtonElement = HTMLButtonElement;
  globalThis.HTMLDetailsElement = HTMLDetailsElement;
  globalThis.HTMLFormElement = HTMLFormElement;
  globalThis.customElements = window.customElements as CustomElementRegistry;
}

function restoreDom() {
  for (const key of Object.keys(saved) as (keyof DomGlobals)[]) {
    const value = saved[key];
    if (value !== undefined) {
      (globalThis as unknown as DomGlobals)[key] = value;
    }
  }
  saved = {};
}

const SAMPLE_EVENT: AgendaEvent = {
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  sport: "football",
  competition: "Liga",
  title: "Partido de prueba",
  startsAt: "2026-06-01T18:00:00.000Z",
  timeKnown: true,
  broadcasters: ["Movistar"],
  source: "manual",
  confidence: "confirmed",
};

let createAppState: typeof import("../src/app-state.ts").createAppState;
let initAgenda: typeof import("../src/render-agenda.ts").initAgenda;
let applyAdminChrome: typeof import("../src/session-role.ts").applyAdminChrome;
let dom: typeof import("../src/dom.ts").dom;

function renderForRole(role: "admin" | "lector" | null) {
  const state = createAppState();
  state.sessionRole = role;
  state.activeDeskTab = "agenda";
  state.agendaEvents = [SAMPLE_EVENT];
  state.catalog = { version: 1, channels: [], sources: [], events: [SAMPLE_EVENT] };

  applyAdminChrome(role, {
    addForm: dom.addForm,
    importSection: dom.importSection,
    manageSection: dom.manageChannelsSection,
    pairOpen: dom.pairOpen,
    agendaCreateDetails: dom.agendaCreateDetails,
    agendaImportDetails: dom.agendaImportDetails,
  });

  for (const field of [dom.agendaFilterSport, dom.agendaFilterFrom, dom.agendaFilterTo]) {
    Object.defineProperty(field, "value", {
      configurable: true,
      writable: true,
      value: "",
    });
  }

  const agenda = initAgenda(state, {
    onPlayChannel() {},
    onCatalogUpdated() {},
  });
  agenda.render();
  return state;
}

describe("Agenda y rol de sesión", () => {
  before(async () => {
    installDom();
    ({ createAppState } = await import("../src/app-state.ts"));
    ({ initAgenda } = await import("../src/render-agenda.ts"));
    ({ applyAdminChrome } = await import("../src/session-role.ts"));
    ({ dom } = await import("../src/dom.ts"));
  });

  after(() => {
    restoreDom();
  });

  it("admin ve controles de agenda y el botón Borrar en cada evento", () => {
    renderForRole("admin");
    assert.equal(dom.agendaCreateDetails.hidden, false);
    assert.equal(dom.agendaImportDetails.hidden, false);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 1);
    assert.ok(dom.agendaCreateDetails.querySelector("summary")?.textContent?.includes("Añadir evento"));
    assert.ok(dom.agendaImportDetails.querySelector("summary")?.textContent?.includes("Importar agenda JSON"));
  });

  it("lector no ve formularios ni Borrar en la lista", () => {
    renderForRole("lector");
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(dom.agendaImportDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);
    assert.ok(dom.agendaList.querySelector(".agenda-title")?.textContent?.includes("Partido"));
  });

  it("rol sin resolver oculta administración (fail-closed)", () => {
    renderForRole(null);
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(dom.agendaImportDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);
  });
});