import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import type { Catalog, M3uSourceRecord } from "@bootleague/domain";
import type { Api } from "../src/api.ts";
import { initM3uSourcesPanel } from "../src/m3u-sources-panel.ts";

let activeWindow: HappyWindow | null = null;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;
const prevFormData = globalThis.FormData;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupPanelDom() {
  activeWindow = new HappyWindow();
  globalThis.document = activeWindow.document as unknown as Document;
  globalThis.window = activeWindow as unknown as Window & typeof globalThis;
  globalThis.FormData = activeWindow.FormData as unknown as typeof FormData;

  const form = document.createElement("form");
  const nameInput = document.createElement("input");
  nameInput.name = "name";
  nameInput.value = "Lista Deportes";
  const urlInput = document.createElement("input");
  urlInput.name = "url";
  urlInput.value = "https://lists.example.test/deportes.m3u";
  const groupsInput = document.createElement("input");
  groupsInput.name = "groups";
  groupsInput.value = "Deportes";
  const intervalInput = document.createElement("input");
  intervalInput.name = "refreshIntervalMinutes";
  intervalInput.value = "60";
  const submitBtn = document.createElement("button");
  submitBtn.type = "submit";
  submitBtn.textContent = "Guardar";
  form.append(nameInput, urlInput, groupsInput, intervalInput, submitBtn);

  const statusEl = document.createElement("p");
  const emptyEl = document.createElement("p");
  const listEl = document.createElement("ul");
  document.body.append(form, statusEl, emptyEl, listEl);

  return { form, submitBtn, statusEl, emptyEl, listEl, nameInput, urlInput };
}

function makeSource(overrides: Partial<M3uSourceRecord> = {}): M3uSourceRecord {
  return {
    id: "src-1",
    name: "Lista Deportes",
    url: "https://lists.example.test/deportes.m3u",
    groups: ["Deportes"],
    refreshIntervalMinutes: 60,
    lastRefreshedAt: null,
    lastStatus: "never",
    lastError: null,
    lastAddedChannels: 0,
    lastAddedSources: 0,
    lastSkipped: 0,
    createdAt: "2026-12-27T12:00:00.000Z",
    updatedAt: "2026-12-27T12:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => {
  if (activeWindow) {
    activeWindow.close();
    activeWindow = null;
  }
  globalThis.document = prevDocument;
  globalThis.window = prevWindow;
  globalThis.FormData = prevFormData;
});

describe("initM3uSourcesPanel", () => {
  it("evita envíos duplicados al hacer doble submit en crear y reactiva el botón tras éxito o error", async () => {
    const dom = setupPanelDom();
    const createCall1 = deferred<{ source: M3uSourceRecord }>();
    const createCall2 = deferred<{ source: M3uSourceRecord }>();
    let createCalls = 0;

    const fakeApi = {
      listM3uSources: async () => ({ sources: [] }),
      createM3uSource: async () => {
        createCalls += 1;
        return createCalls === 1 ? createCall1.promise : createCall2.promise;
      },
      refreshM3uSource: async () => {
        throw new Error("no esperado");
      },
      removeM3uSource: async () => ({ ok: true as const }),
    } as unknown as Api;

    initM3uSourcesPanel({
      form: dom.form,
      statusEl: dom.statusEl,
      emptyEl: dom.emptyEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
      onCatalogUpdated: (_catalog: Catalog) => undefined,
    });

    // Dos submits seguidos mientras la primera petición está en vuelo
    dom.form.dispatchEvent(new activeWindow!.Event("submit", { cancelable: true }));
    assert.equal(dom.submitBtn.disabled, true);
    dom.form.dispatchEvent(new activeWindow!.Event("submit", { cancelable: true }));
    assert.equal(createCalls, 1);

    // Resuelve la primera petición: se reactiva el botón y aparece la fuente
    createCall1.resolve({ source: makeSource() });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(dom.submitBtn.disabled, false);
    assert.ok(dom.listEl.textContent?.includes("Lista Deportes"));

    // Segunda petición falla: también debe reactivar el botón
    dom.nameInput.value = "Lista Fallo";
    dom.urlInput.value = "https://lists.example.test/fallo.m3u";
    dom.form.dispatchEvent(new activeWindow!.Event("submit", { cancelable: true }));
    assert.equal(dom.submitBtn.disabled, true);
    assert.equal(createCalls, 2);

    createCall2.reject(new Error("error de red"));
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(dom.submitBtn.disabled, false);
    assert.equal(dom.statusEl.textContent, "error de red");
  });

  it("ignora una respuesta lenta de listM3uSources si ya hubo un alta posterior", async () => {
    const dom = setupPanelDom();
    const slowList = deferred<{ sources: M3uSourceRecord[] }>();

    const fakeApi = {
      listM3uSources: async () => slowList.promise,
      createM3uSource: async () => ({ source: makeSource({ id: "src-new", name: "Nueva Lista" }) }),
      refreshM3uSource: async () => {
        throw new Error("no esperado");
      },
      removeM3uSource: async () => ({ ok: true as const }),
    } as unknown as Api;

    const panel = initM3uSourcesPanel({
      form: dom.form,
      statusEl: dom.statusEl,
      emptyEl: dom.emptyEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
      onCatalogUpdated: (_catalog: Catalog) => undefined,
    });

    // Inicia refresh lento
    const refreshPromise = panel.refresh();

    // Crea una fuente antes de que el listado inicial termine
    dom.form.dispatchEvent(new activeWindow!.Event("submit", { cancelable: true }));
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(dom.listEl.textContent?.includes("Nueva Lista"));

    // Ahora resuelve el listado antiguo vacío: no debe pisar la fuente recién creada
    slowList.resolve({ sources: [] });
    await refreshPromise;
    assert.ok(dom.listEl.textContent?.includes("Nueva Lista"));
  });
});
