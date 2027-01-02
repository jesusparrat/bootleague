import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Window as HappyWindow } from "happy-dom";
import type { AgendaEvent } from "@bootleague/domain";
import type { Api } from "../src/api.ts";
import type { AppState } from "../src/app-state.ts";
import type { SessionRole } from "../src/session-role.ts";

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
  FormData: typeof FormData;
};

let saved: Partial<DomGlobals> = {};
let happyWindow: HappyWindow | undefined;

/** El handler de Agenda lee el formulario con FormData. */
class FormDataFromForm {
  private readonly data = new Map<string, string>();

  constructor(form?: HTMLFormElement) {
    if (!form) return;
    for (const field of form.querySelectorAll("input, select, textarea")) {
      const name = field.getAttribute("name");
      if (!name) continue;
      const input = field as HTMLInputElement;
      if ((input.type === "checkbox" || input.type === "radio") && !input.checked) continue;
      this.data.set(name, String(input.value ?? ""));
    }
  }

  get(name: string): string | null {
    return this.data.has(name) ? this.data.get(name)! : null;
  }
}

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
    FormData: globalThis.FormData,
  };
  globalThis.document = document as unknown as Document;
  globalThis.window = happyWindow as unknown as Window & typeof globalThis;
  globalThis.HTMLElement = HTMLElement as unknown as typeof HTMLElement;
  globalThis.HTMLButtonElement = HTMLButtonElement as unknown as typeof HTMLButtonElement;
  globalThis.HTMLDetailsElement = HTMLDetailsElement as unknown as typeof HTMLDetailsElement;
  globalThis.HTMLFormElement = HTMLFormElement as unknown as typeof HTMLFormElement;
  globalThis.customElements = happyWindow.customElements as unknown as CustomElementRegistry;
  globalThis.Event = happyWindow.Event as unknown as typeof Event;
  globalThis.FormData = FormDataFromForm as unknown as typeof FormData;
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

const FUTURE_STARTS_AT = new Date(Date.now() + 60 * 60 * 1000).toISOString();

const SAMPLE_EVENT: AgendaEvent = {
  id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
  sport: "football",
  competition: "Liga",
  title: "Partido de prueba",
  home: null,
  away: null,
  startsAt: FUTURE_STARTS_AT,
  timeKnown: true,
  durationEstMin: null,
  broadcasters: ["Red Norte"],
  source: "manual",
  confidence: "confirmed",
};

let createAppState: typeof import("../src/app-state.ts").createAppState;
let initAgenda: typeof import("../src/render-agenda.ts").initAgenda;
let applyAdminChrome: typeof import("../src/session-role.ts").applyAdminChrome;
let applyAgendaAddWrap: typeof import("../src/session-role.ts").applyAgendaAddWrap;
let agendaDeskTabVisible: typeof import("../src/session-role.ts").agendaDeskTabVisible;
let dom: typeof import("../src/dom.ts").dom;

let state: AppState;
let agenda: { refresh(): Promise<void>; render(): void; setVisible(visible: boolean): void; dispose(): void };
let writes: string[];

function stubApi(): Api {
  return {
    listEvents: async () => ({ events: state.agendaEvents }),
    createEvent: async () => {
      writes.push("create");
      return { catalog: state.catalog, event: SAMPLE_EVENT };
    },
    importEvents: async () => {
      writes.push("import");
      return { catalog: state.catalog, count: 1, source: "manual" };
    },
    removeEvent: async () => {
      writes.push("remove");
      return { catalog: state.catalog };
    },
  } as unknown as Api;
}

function setFieldValue(field: Element, value: string) {
  try {
    (field as HTMLInputElement).value = value;
  } catch {
    Object.defineProperty(field, "value", {
      configurable: true,
      writable: true,
      value,
    });
  }
}

function fillCreateForm() {
  const form = dom.agendaCreateForm;
  setFieldValue(form.querySelector('[name="sport"]')!, "football");
  setFieldValue(form.querySelector('[name="competition"]')!, "Liga");
  setFieldValue(form.querySelector('[name="title"]')!, "Partido nuevo");
  setFieldValue(form.querySelector('[name="date"]')!, "2026-06-01");
  setFieldValue(form.querySelector('[name="time"]')!, "");
  setFieldValue(form.querySelector('[name="broadcasters"]')!, "");
}

function fillImportForm() {
  const form = dom.agendaImportForm;
  (form.querySelector('[name="source"]') as HTMLInputElement).value = "manual";
  (form.querySelector('[name="eventsJson"]') as HTMLTextAreaElement).value = JSON.stringify([
    {
      sport: "football",
      competition: "Liga",
      title: "Importado",
      startsAt: "2026-06-01T18:00:00.000Z",
      timeKnown: true,
      broadcasters: [],
      confidence: "confirmed",
    },
  ]);
}

function dispatchSubmit(form: HTMLFormElement) {
  form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
}

function applyAgendaChrome(role: SessionRole | null) {
  state.sessionRole = role;
  applyAdminChrome(role, {
    addForm: dom.addForm,
    importSection: dom.importSection,
    manageSection: dom.manageChannelsSection,
    agendaCreateDetails: dom.agendaCreateDetails,
    agendaImportDetails: dom.agendaImportDetails,
  });
  const showTab = agendaDeskTabVisible({
    hasEvents: state.catalog.events.length > 0,
    agendaForced: false,
    activeDeskTab: state.activeDeskTab,
  });
  applyAgendaAddWrap(role, dom.agendaAddWrap, dom.agendaAddFirst, showTab);
  agenda.render();
}

function setupState(role: SessionRole | null, events: AgendaEvent[]) {
  state.sessionRole = role;
  state.activeDeskTab = events.length > 0 ? "agenda" : "channels";
  state.agendaDay = "all";
  state.agendaEvents = events;
  state.catalog = { version: 1, channels: [], sources: [], events };
  state.api = stubApi();
  writes = [];
  applyAgendaChrome(role);
}

describe("Agenda y rol de sesión", () => {
  before(async () => {
    installDom();
    ({ createAppState } = await import("../src/app-state.ts"));
    ({ initAgenda } = await import("../src/render-agenda.ts"));
    ({ applyAdminChrome, applyAgendaAddWrap, agendaDeskTabVisible } = await import("../src/session-role.ts"));
    ({ dom } = await import("../src/dom.ts"));

    state = createAppState();
    writes = [];
    state.api = stubApi();
    agenda = initAgenda(state, {
      onPlayChannel() {},
      onCatalogUpdated() {},
    });
  });

  after(() => {
    restoreDom();
  });

  it("admin ve controles de agenda, botón Borrar con confirmación en 2 clics e icono SVG propio sin emoji", async () => {
    setupState("admin", [SAMPLE_EVENT]);
    assert.equal(dom.agendaCreateDetails.hidden, false);
    assert.equal(dom.agendaImportDetails.hidden, false);
    const deleteButtons = document.querySelectorAll<HTMLButtonElement>(".agenda-delete");
    assert.equal(deleteButtons.length, 1);
    const delBtn = deleteButtons[0]!;
    assert.equal(delBtn.dataset.confirm, "false");
    assert.equal(delBtn.textContent, "×");

    // 1er clic pide confirmación inline sin llamar todavía a removeEvent
    delBtn.click();
    await flush();
    assert.equal(delBtn.dataset.confirm, "true");
    assert.equal(delBtn.textContent, "¿Borrar?");
    assert.deepEqual(writes, []);

    // 2º clic confirma y borra el evento
    delBtn.click();
    await flush();
    assert.deepEqual(writes, ["remove"]);

    // Botones de reproducción usan <svg> propio y nunca carácter Unicode ▶
    for (const playBtn of document.querySelectorAll(".agenda-play")) {
      assert.equal(playBtn.textContent?.includes("▶"), false);
      assert.ok(playBtn.querySelector("svg.agenda-play-icon"));
    }

    assert.ok(dom.agendaCreateDetails.querySelector("summary")?.textContent?.includes("Añadir evento"));
    assert.ok(dom.agendaImportDetails.querySelector("summary")?.textContent?.includes("Importar agenda JSON"));
  });

  it("lector no ve formularios ni Borrar en la lista", () => {
    setupState("lector", [SAMPLE_EVENT]);
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(dom.agendaImportDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);
    assert.ok(dom.agendaList.querySelector(".agenda-title")?.textContent?.includes("Partido"));
  });

  it("rol sin resolver oculta administración (fail-closed)", () => {
    setupState(null, [SAMPLE_EVENT]);
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(dom.agendaImportDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);
  });

  it("#agenda-add-wrap queda oculto y bloqueado para lector", () => {
    setupState("lector", []);
    assert.equal(dom.agendaAddWrap.hidden, true);
    assert.equal(dom.agendaAddFirst.disabled, true);
  });

  it("#agenda-add-wrap queda visible y habilitado para admin sin eventos", () => {
    setupState("admin", []);
    assert.equal(state.activeDeskTab, "channels");
    assert.equal(dom.agendaAddWrap.hidden, false);
    assert.equal(dom.agendaAddFirst.disabled, false);
  });

  it("el envío de crear evento no llama a la API si el rol es lector", async () => {
    setupState("lector", [SAMPLE_EVENT]);
    fillCreateForm();
    dispatchSubmit(dom.agendaCreateForm);
    await flush();
    assert.deepEqual(writes, []);
  });

  it("el envío de importar agenda no llama a la API si el rol es lector", async () => {
    setupState("lector", [SAMPLE_EVENT]);
    fillImportForm();
    dispatchSubmit(dom.agendaImportForm);
    await flush();
    assert.deepEqual(writes, []);
  });

  it("admin sí puede crear e importar desde el formulario", async () => {
    setupState("admin", [SAMPLE_EVENT]);
    fillCreateForm();
    dispatchSubmit(dom.agendaCreateForm);
    await flush();
    fillImportForm();
    dispatchSubmit(dom.agendaImportForm);
    await flush();
    assert.deepEqual(writes, ["create", "import"]);
  });

  it("lector a admin y vuelta muestra u oculta controles sin botones fantasma ni envíos duplicados", async () => {
    setupState("lector", [SAMPLE_EVENT]);
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);

    applyAgendaChrome("admin");
    agenda.render();
    assert.equal(dom.agendaCreateDetails.hidden, false);
    assert.equal(dom.agendaImportDetails.hidden, false);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 1);

    fillCreateForm();
    dispatchSubmit(dom.agendaCreateForm);
    await flush();
    assert.deepEqual(writes, ["create"]);

    applyAgendaChrome("lector");
    agenda.render();
    assert.equal(dom.agendaCreateDetails.hidden, true);
    assert.equal(dom.agendaImportDetails.hidden, true);
    assert.equal(document.querySelectorAll(".agenda-delete").length, 0);
    assert.equal(dom.agendaAddWrap.hidden, true);
    assert.equal(dom.agendaAddFirst.disabled, true);

    fillCreateForm();
    dispatchSubmit(dom.agendaCreateForm);
    fillImportForm();
    dispatchSubmit(dom.agendaImportForm);
    await flush();
    assert.deepEqual(writes, ["create"]);

    setupState("admin", []);
    applyAgendaChrome("admin");
    assert.equal(dom.agendaAddWrap.hidden, false);
    assert.equal(dom.agendaAddFirst.disabled, false);
    applyAgendaChrome("lector");
    assert.equal(dom.agendaAddWrap.hidden, true);
    assert.equal(dom.agendaAddFirst.disabled, true);
  });
});
