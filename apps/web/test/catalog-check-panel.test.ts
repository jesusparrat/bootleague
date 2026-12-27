import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Window as HappyWindow } from "happy-dom";
import type { CatalogCheckResponse } from "@bootleague/domain";
import { ApiError, type Api } from "../src/api.ts";
import { initCatalogCheckPanel } from "../src/catalog-check-panel.ts";

let activeWindow: HappyWindow | null = null;
const prevDocument = globalThis.document;
const prevWindow = globalThis.window;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setupDom() {
  activeWindow = new HappyWindow();
  globalThis.document = activeWindow.document as unknown as Document;
  globalThis.window = activeWindow as unknown as Window & typeof globalThis;

  const button = document.createElement("button");
  button.type = "button";
  const statusEl = document.createElement("p");
  const summaryEl = document.createElement("p");
  summaryEl.hidden = true;
  const listEl = document.createElement("ul");
  document.body.append(button, statusEl, summaryEl, listEl);
  return { button, statusEl, summaryEl, listEl };
}

function makeResponse(): CatalogCheckResponse {
  return {
    checkedAt: "2026-12-27T13:00:00.000Z",
    durationMs: 42,
    channels: [
      {
        channelId: "ch-1",
        name: "Canal Seguro <img src=x onerror=alert(1)>",
        status: "ok",
        sources: [
          {
            sourceId: "src-1",
            channelId: "ch-1",
            kind: "hls",
            status: "ok",
            latencyMs: 12,
            httpStatus: 200,
            reason: null,
          },
        ],
      },
      {
        channelId: "ch-2",
        name: "Canal Caido",
        status: "unreachable",
        sources: [
          {
            sourceId: "src-2",
            channelId: "ch-2",
            kind: "hls",
            status: "unreachable",
            latencyMs: 30,
            httpStatus: 503,
            reason: "HTTP 503.",
          },
        ],
      },
    ],
    summary: {
      totalChannels: 3,
      checkedChannels: 2,
      skippedChannels: 1,
      totalSources: 2,
      checkedSources: 2,
      skippedSources: 0,
      ok: 1,
      unreachable: 1,
      timeout: 0,
      unsupported: 0,
    },
  };
}

afterEach(() => {
  if (activeWindow) {
    activeWindow.close();
    activeWindow = null;
  }
  globalThis.document = prevDocument;
  globalThis.window = prevWindow;
});

describe("initCatalogCheckPanel", () => {
  it("dispara la comprobación, deshabilita el botón durante el vuelo y renderiza resumen y lista con textContent", async () => {
    const dom = setupDom();
    const pending = deferred<CatalogCheckResponse>();
    let calls = 0;

    const fakeApi = {
      checkCatalog: async () => {
        calls += 1;
        return pending.promise;
      },
    } as unknown as Api;

    initCatalogCheckPanel({
      button: dom.button,
      statusEl: dom.statusEl,
      summaryEl: dom.summaryEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
    });

    assert.equal(dom.button.textContent, "Comprobar disponibilidad del catálogo");
    assert.equal(dom.button.disabled, false);

    dom.button.click();
    assert.equal(dom.button.disabled, true);
    assert.equal(dom.statusEl.textContent, "Comprobando disponibilidad del catálogo...");

    // Doble clic mientras está en curso no debe disparar segunda llamada
    dom.button.click();
    assert.equal(calls, 1);

    pending.resolve(makeResponse());
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(dom.button.disabled, false);
    assert.equal(dom.summaryEl.hidden, false);
    assert.ok(dom.summaryEl.textContent?.includes("Disponibles: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("No disponibles: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("Omitidos: 1"));
    assert.equal(dom.listEl.children.length, 2);
    // El payload HTML debe renderizarse como texto plano, nunca como elemento <img>
    assert.equal(dom.listEl.querySelector("img"), null);
    assert.ok(dom.listEl.textContent?.includes("<img src=x onerror=alert(1)>"));
  });

  it("maneja 403 limpiamente para usuarios no admin", async () => {
    const dom = setupDom();
    const fakeApi = {
      checkCatalog: async () => {
        throw new ApiError("Permiso denegado.", 403);
      },
    } as unknown as Api;

    const panel = initCatalogCheckPanel({
      button: dom.button,
      statusEl: dom.statusEl,
      summaryEl: dom.summaryEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
    });

    await panel.run();
    assert.equal(dom.button.disabled, false);
    assert.equal(dom.summaryEl.hidden, true);
    assert.equal(
      dom.statusEl.textContent,
      "Solo un administrador puede comprobar la disponibilidad del catálogo.",
    );
  });

  it("maneja 409 y otros errores con mensajes legibles", async () => {
    const dom = setupDom();
    let mode: "conflict" | "net" = "conflict";
    const fakeApi = {
      checkCatalog: async () => {
        if (mode === "conflict") throw new ApiError("En curso", 409);
        throw new Error("Fallo de red");
      },
    } as unknown as Api;

    const panel = initCatalogCheckPanel({
      button: dom.button,
      statusEl: dom.statusEl,
      summaryEl: dom.summaryEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
    });

    await panel.run();
    assert.equal(dom.statusEl.textContent, "Ya hay una comprobación en curso. Espera a que termine.");
    assert.equal(dom.button.disabled, false);

    mode = "net";
    await panel.run();
    assert.equal(dom.statusEl.textContent, "Fallo de red");
    assert.equal(dom.button.disabled, false);

    panel.clear();
    assert.equal(dom.statusEl.textContent, "");
    assert.equal(dom.summaryEl.hidden, true);
    assert.equal(dom.listEl.children.length, 0);
  });
});
