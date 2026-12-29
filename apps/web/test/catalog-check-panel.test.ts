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

function setupDom(withModeSelect = false) {
  activeWindow = new HappyWindow();
  globalThis.document = activeWindow.document as unknown as Document;
  globalThis.window = activeWindow as unknown as Window & typeof globalThis;

  const button = document.createElement("button");
  button.type = "button";
  const statusEl = document.createElement("p");
  const summaryEl = document.createElement("p");
  summaryEl.hidden = true;
  const listEl = document.createElement("ul");

  let modeSelect: HTMLSelectElement | undefined;
  if (withModeSelect) {
    modeSelect = document.createElement("select");
    const optMeta = document.createElement("option");
    optMeta.value = "metadata";
    optMeta.textContent = "Metadatos";
    const optReal = document.createElement("option");
    optReal.value = "real";
    optReal.textContent = "Real";
    modeSelect.append(optMeta, optReal);
    document.body.append(modeSelect);
  }

  document.body.append(button, statusEl, summaryEl, listEl);
  return { button, modeSelect, statusEl, summaryEl, listEl };
}

function makeResponse(overrides: Partial<CatalogCheckResponse> = {}): CatalogCheckResponse {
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
            kind: "acestream",
            status: "ok",
            latencyMs: 12,
            httpStatus: null,
            reason: "Motor alcanzable y hash válido (sin abrir sesión).",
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
});

describe("initCatalogCheckPanel", () => {
  it("muestra semántica explícita en modo metadata (incluidas respuestas legacy sin mode) y renderiza con textContent", async () => {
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

    assert.equal(dom.button.textContent, "Comprobar catálogo");
    assert.equal(dom.button.disabled, false);

    dom.button.click();
    assert.equal(dom.button.disabled, true);
    assert.equal(dom.statusEl.textContent, "Comprobando metadatos del catálogo...");

    // Doble clic mientras está en curso no debe disparar segunda llamada
    dom.button.click();
    assert.equal(calls, 1);

    pending.resolve(makeResponse());
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(dom.button.disabled, false);
    assert.equal(dom.summaryEl.hidden, false);
    assert.equal(dom.summaryEl.dataset.checkMode, "metadata");
    assert.ok(dom.summaryEl.textContent?.includes("Motor accesible, hash válido: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("No disponibles: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("Omitidos: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("No confirma reproducción real, peers ni estabilidad."));
    assert.equal(dom.summaryEl.textContent?.includes("Manifiesto OK"), false);
    assert.equal(dom.summaryEl.textContent?.includes("Disponibles:"), false);

    assert.equal(dom.listEl.children.length, 2);
    const firstRow = dom.listEl.children[0] as HTMLElement;
    assert.equal(firstRow.dataset.checkMode, "metadata");
    assert.equal(firstRow.querySelector(".catalog-check-badge")?.textContent, "Motor accesible, hash válido");
    assert.equal(firstRow.querySelector(".catalog-check-mode-tag")?.textContent, "Metadatos (sin abrir sesión)");

    // El payload HTML debe renderizarse como texto plano, nunca como elemento <img>
    assert.equal(dom.listEl.querySelector("img"), null);
    assert.ok(dom.listEl.textContent?.includes("<img src=x onerror=alert(1)>"));

    // Sin cadenas concatenadas con separadores " | " ni " / " y monoespaciada solo en valores técnicos literales
    assert.equal(dom.summaryEl.textContent?.includes(" | "), false);
    assert.equal(dom.listEl.textContent?.includes(" | "), false);
    assert.equal(dom.listEl.textContent?.includes(" / "), false);
    const secondRow = dom.listEl.children[1] as HTMLElement;
    const srcItem = secondRow.querySelector(".catalog-check-source-item");
    assert.ok(srcItem);
    assert.equal(srcItem.querySelector(".catalog-check-source-kind")?.textContent, "HLS");
    assert.equal(srcItem.querySelector(".catalog-check-source-status")?.textContent, "No disponible");
    const httpNode = srcItem.querySelector(".catalog-check-source-http");
    const latencyNode = srcItem.querySelector(".catalog-check-source-latency");
    assert.equal(httpNode?.textContent, "HTTP 503");
    assert.equal(httpNode?.classList.contains("catalog-check-mono"), true);
    assert.equal(latencyNode?.textContent, "30 ms");
    assert.equal(latencyNode?.classList.contains("catalog-check-mono"), true);
    assert.equal(srcItem.querySelector(".catalog-check-source-kind")?.classList.contains("catalog-check-mono"), false);
    assert.equal(srcItem.querySelector(".catalog-check-source-status")?.classList.contains("catalog-check-mono"), false);
  });

  it("muestra 'Manifiesto OK' en modo real, mantiene el orden de la API y llama onCatalogReordered si reordered=true", async () => {
    const dom = setupDom(true);
    dom.modeSelect!.value = "real";
    let receivedMode: string | undefined;
    let reorderedNotified = 0;

    const fakeApi = {
      checkCatalog: async (input?: { mode?: string }) => {
        receivedMode = input?.mode;
        return makeResponse({
          mode: "real",
          reordered: true,
          channels: [
            {
              channelId: "ch-1",
              name: "Canal Mixto",
              status: "ok",
              finalSourceIds: ["src-B", "src-A", "src-C", "src-G"],
              sources: [
                {
                  sourceId: "src-B",
                  channelId: "ch-1",
                  kind: "acestream",
                  status: "ok",
                  latencyMs: 11,
                  httpStatus: 200,
                  reason: null,
                },
                {
                  sourceId: "src-A",
                  channelId: "ch-1",
                  kind: "acestream",
                  status: "unreachable",
                  latencyMs: 22,
                  httpStatus: 503,
                  reason: "HTTP 503.",
                },
                {
                  sourceId: "src-C",
                  channelId: "ch-1",
                  kind: "hls",
                  status: "timeout",
                  latencyMs: 8000,
                  httpStatus: null,
                  reason: "Tiempo de espera agotado.",
                },
              ],
            },
          ],
          summary: {
            totalChannels: 1,
            checkedChannels: 1,
            skippedChannels: 0,
            totalSources: 3,
            checkedSources: 3,
            skippedSources: 0,
            ok: 1,
            unreachable: 1,
            timeout: 1,
            unsupported: 0,
          },
        });
      },
    } as unknown as Api;

    const panel = initCatalogCheckPanel({
      button: dom.button,
      modeSelect: dom.modeSelect,
      statusEl: dom.statusEl,
      summaryEl: dom.summaryEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
      onCatalogReordered: () => {
        reorderedNotified += 1;
      },
    });

    await panel.run();

    assert.equal(receivedMode, "real");
    assert.equal(reorderedNotified, 1);
    assert.equal(dom.summaryEl.dataset.checkMode, "real");
    assert.ok(dom.summaryEl.textContent?.includes("Manifiesto OK: 1"));
    assert.ok(dom.summaryEl.textContent?.includes("Solo confirma HTTP 200 y #EXTM3U; no confirma reproducción real, peers ni estabilidad."));
    assert.ok(dom.summaryEl.textContent?.includes("Fuentes reordenadas: las verificadas primero."));
    assert.equal(dom.summaryEl.textContent?.includes("Motor accesible, hash válido"), false);

    const row = dom.listEl.children[0] as HTMLElement;
    assert.equal(row.dataset.checkMode, "real");
    assert.equal(row.querySelector(".catalog-check-badge")?.textContent, "Manifiesto OK");
    assert.equal(row.querySelector(".catalog-check-mode-tag")?.textContent, "Real (HTTP 200 + #EXTM3U)");

    const sourceItems = [...row.querySelectorAll(".catalog-check-source-item")];
    assert.equal(sourceItems.length, 4);
    assert.equal(sourceItems[0]?.querySelector(".catalog-check-source-status")?.textContent, "Manifiesto OK");
    assert.equal(sourceItems[0]?.querySelector(".catalog-check-source-http")?.textContent, "HTTP 200");
    assert.equal(sourceItems[1]?.querySelector(".catalog-check-source-status")?.textContent, "No disponible");
    assert.equal(sourceItems[2]?.querySelector(".catalog-check-source-status")?.textContent, "Tiempo agotado");
    assert.equal(sourceItems[3]?.textContent, "Sin comprobar en esta ejecución");
    assert.equal(row.textContent?.includes(" | "), false);
    assert.equal(row.textContent?.includes(" / "), false);
    // La fuente añadida durante el vuelo (G) no recibe un "Manifiesto OK" ficticio
    const metaText = row.querySelector(".catalog-check-meta")?.textContent ?? "";
    assert.equal(metaText.split("Manifiesto OK").length - 1, 1);
  });

  it("marca todas las fuentes comprobadas como eliminadas cuando finalSourceIds es []", async () => {
    const dom = setupDom(true);
    dom.modeSelect!.value = "real";

    const fakeApi = {
      checkCatalog: async () => makeResponse({
        mode: "real",
        reordered: false,
        channels: [
          {
            channelId: "ch-1",
            name: "Canal Vaciado",
            status: "ok",
            finalSourceIds: [],
            sources: [
              {
                sourceId: "src-1",
                channelId: "ch-1",
                kind: "acestream",
                status: "ok",
                latencyMs: 10,
                httpStatus: 200,
                reason: null,
              },
              {
                sourceId: "src-2",
                channelId: "ch-1",
                kind: "hls",
                status: "unreachable",
                latencyMs: 20,
                httpStatus: 503,
                reason: "HTTP 503.",
              },
            ],
          },
        ],
        summary: {
          totalChannels: 1,
          checkedChannels: 1,
          skippedChannels: 0,
          totalSources: 2,
          checkedSources: 2,
          skippedSources: 0,
          ok: 1,
          unreachable: 1,
          timeout: 0,
          unsupported: 0,
        },
      }),
    } as unknown as Api;

    const panel = initCatalogCheckPanel({
      button: dom.button,
      modeSelect: dom.modeSelect,
      statusEl: dom.statusEl,
      summaryEl: dom.summaryEl,
      listEl: dom.listEl,
      getApi: () => fakeApi,
    });

    await panel.run();

    const metaText = dom.listEl.querySelector(".catalog-check-meta")?.textContent ?? "";
    assert.equal(metaText.split("(eliminada durante la comprobación)").length - 1, 2);
  });

  it("maneja 403, 409 (en curso vs reproducción activa), 429 y otros errores con mensajes legibles", async () => {
    const dom = setupDom();
    let scenario: "403" | "conflict" | "playback" | "rate" | "net" = "403";
    const fakeApi = {
      checkCatalog: async () => {
        if (scenario === "403") throw new ApiError("Permiso denegado.", 403);
        if (scenario === "conflict") throw new ApiError("En curso", 409, "catalog_check_in_progress");
        if (scenario === "playback") {
          throw new ApiError(
            "No se puede ejecutar la comprobación real mientras haya sesiones de reproducción activas.",
            409,
            "catalog_check_playback_active",
          );
        }
        if (scenario === "rate") {
          throw new ApiError(
            "Demasiadas comprobaciones reales del catálogo. Espera un momento.",
            429,
            "catalog_check_real_rate_limit",
          );
        }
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
    assert.equal(dom.statusEl.textContent, "Solo un administrador puede comprobar el catálogo.");
    assert.equal(dom.summaryEl.hidden, true);

    scenario = "conflict";
    await panel.run();
    assert.equal(dom.statusEl.textContent, "Ya hay una comprobación en curso. Espera a que termine.");

    scenario = "playback";
    await panel.run();
    assert.equal(
      dom.statusEl.textContent,
      "No se puede ejecutar la comprobación real mientras haya sesiones de reproducción activas.",
    );

    scenario = "rate";
    await panel.run();
    assert.equal(
      dom.statusEl.textContent,
      "Demasiadas comprobaciones reales del catálogo. Espera un momento.",
    );

    scenario = "net";
    await panel.run();
    assert.equal(dom.statusEl.textContent, "Fallo de red");

    panel.clear();
    assert.equal(dom.statusEl.textContent, "");
    assert.equal(dom.summaryEl.hidden, true);
    assert.equal(dom.listEl.children.length, 0);
  });
});
